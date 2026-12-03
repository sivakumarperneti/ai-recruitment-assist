const VALID_STAGES = [
  "sourced",
  "screened",
  "submitted_to_client",
  "l1_interview",
  "l2_interview",
  "offer_stage",
  "joined",
  "backup",
  "rejected",
  "withdrawn",
];

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

function authorized(request, env) {
  const expected = env.APP_TOKEN || "";
  const got = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

function encodeCursor(row) {
  const value = JSON.stringify({ updatedAt: row.updated_at, id: row.application_id });
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeCursor(value) {
  if (!value) return null;
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid pagination cursor.");
  }
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(base64));
    if (
      !parsed ||
      typeof parsed.updatedAt !== "string" ||
      typeof parsed.id !== "string" ||
      !parsed.updatedAt ||
      !parsed.id ||
      parsed.updatedAt.length > 40 ||
      parsed.id.length > 100
    ) {
      throw new Error("Invalid cursor fields.");
    }
    return parsed;
  } catch {
    throw new Error("Invalid pagination cursor.");
  }
}

function formatListRow(row) {
  const score = row.human_score_override ?? row.ai_score ?? 0;
  return {
    id: row.application_id,
    applicationId: row.application_id,
    candidateId: row.candidate_id,
    jobId: row.job_id,
    reqCode: row.req_code || "",
    jobTitle: row.job_title || "",
    clientName: row.client_name || "",
    name: row.full_name || "",
    stage: row.stage || "screened",
    score: Number(score) || 0,
    aiScore: row.ai_score,
    humanScoreOverride: row.human_score_override,
    humanDecision: row.human_decision || "",
    verdict: row.ai_verdict || "Not scored",
    verdictLabel: row.ai_verdict_label || row.ai_verdict || "Not scored",
    recruiterNotes: row.recruiter_notes || "",
    rejectionReason: row.rejection_reason || "",
    provider: row.ai_provider || "",
    details: {
      location: row.current_location || "",
      company: row.current_employer || "",
      totalExperience:
        row.total_exp_years !== null && row.total_exp_years !== undefined
          ? `${row.total_exp_years} yrs`
          : "",
    },
    stageUpdatedAt: row.stage_updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function onRequestGet({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }
  if (!env.DB) {
    return json({ error: "D1 binding DB is not configured." }, 500);
  }

  try {
    const url = new URL(request.url);
    const jobId = (url.searchParams.get("jobId") || "").trim().slice(0, 100);
    const requestedStage = (url.searchParams.get("stage") || "").trim().toLowerCase();
    const stage = VALID_STAGES.includes(requestedStage) ? requestedStage : "";
    const requestedLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isInteger(requestedLimit)
      ? Math.max(1, Math.min(MAX_PAGE_SIZE, requestedLimit))
      : DEFAULT_PAGE_SIZE;
    const cursor = decodeCursor(url.searchParams.get("cursor") || "");

    const where = [];
    const params = [];
    if (jobId) {
      where.push("app.job_id = ?");
      params.push(jobId);
    }
    if (stage) {
      where.push("app.stage = ?");
      params.push(stage);
    }
    if (cursor) {
      where.push("(app.updated_at < ? OR (app.updated_at = ? AND app.id < ?))");
      params.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const { results = [] } = await env.DB.prepare(`
      SELECT
        app.id AS application_id,
        app.job_id,
        app.candidate_id,
        app.stage,
        app.ai_provider,
        app.ai_score,
        app.ai_verdict,
        app.ai_verdict_label,
        app.human_score_override,
        app.human_decision,
        app.recruiter_notes,
        app.rejection_reason,
        app.stage_updated_at,
        app.created_at,
        app.updated_at,
        c.full_name,
        c.current_location,
        c.current_employer,
        c.total_exp_years,
        j.req_code,
        j.title AS job_title,
        j.client_name
      FROM candidate_applications app
      INNER JOIN candidates c ON c.id = app.candidate_id
      INNER JOIN job_requisitions j ON j.id = app.job_id
      ${whereSql}
      ORDER BY app.updated_at DESC, app.id DESC
      LIMIT ?
    `).bind(...params, limit + 1).all();

    const hasMore = results.length > limit;
    const pageRows = hasMore ? results.slice(0, limit) : results;
    const candidates = pageRows.map(formatListRow);
    const nextCursor = hasMore && pageRows.length ? encodeCursor(pageRows[pageRows.length - 1]) : null;

    return json({
      candidates,
      page: { limit, hasMore, nextCursor },
    });
  } catch (err) {
    const status = err?.message === "Invalid pagination cursor." ? 400 : 500;
    return json({ error: err?.message || "Failed to load candidate pipeline." }, status);
  }
}
