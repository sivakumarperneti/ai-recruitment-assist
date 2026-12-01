const MAX_RESUME_TEXT = 60000;
const MAX_JD_TEXT = 40000;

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

const VALID_VERDICTS = ["Process", "Backup", "Reject", "Not scored"];
const VALID_DECISIONS = ["", "shortlist", "hold", "reject", "advance"];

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

function cleanText(val, maxLen) {
  return typeof val === "string" ? val.trim().slice(0, maxLen) : "";
}

function parseNumberFromText(val, { integer = false, min = 0, max = 500000000 } = {}) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val)) {
    const n = integer ? Math.round(val) : Math.round(val * 10) / 10;
    return n >= min && n <= max ? n : null;
  }
  const str = String(val).trim().toLowerCase();
  if (!str) return null;
  if (str.includes("immediate")) return 0;

  const match = str.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  let num = Number(match[1]);
  if (!Number.isFinite(num)) return null;

  if (str.includes("month") && !str.includes("day")) {
    num = num * 30;
  } else if ((str.includes("lpa") || str.includes("lac") || str.includes("lakh")) && num < 1000) {
    num = num * 100000;
  }

  const rounded = integer ? Math.round(num) : Math.round(num * 10) / 10;
  return rounded >= min && rounded <= max ? rounded : null;
}

function normalizeVerdict(val) {
  const raw = cleanText(val, 40);
  if (VALID_VERDICTS.includes(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower.includes("process") || lower.includes("shortlist") || lower.includes("strong")) return "Process";
  if (lower.includes("backup") || lower.includes("hold") || lower.includes("borderline")) return "Backup";
  if (lower.includes("reject")) return "Reject";
  return "Not scored";
}

function safeParseJson(str, fallback = {}) {
  if (!str) return fallback;
  if (typeof str === "object") return str;
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function computeContactHash(email, phone, linkedinUrl) {
  const cleanEmail = (email || "").trim().toLowerCase();
  const cleanPhone = (phone || "").replace(/\D/g, "").slice(-10);
  const cleanLinkedin = (linkedinUrl || "").trim().toLowerCase().replace(/\/+$/, "");
  const seed = cleanEmail || cleanPhone || cleanLinkedin;
  if (!seed) return "";

  const bytes = new TextEncoder().encode(seed);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildAdhocReqCode(title) {
  const prefix = (title || "ROLE")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, 4)
    .padEnd(4, "X");
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  return `REQ-${prefix}-${stamp}`;
}

function formatApplicationRow(row, stageHistory = []) {
  const analysis = safeParseJson(row.analysis_json, {});
  const knockoutFlags = safeParseJson(row.knockout_flags_json, []);
  const timeline = safeParseJson(row.experience_timeline_json, []);

  const effectiveScore =
    row.human_score_override !== null && row.human_score_override !== undefined
      ? row.human_score_override
      : row.ai_score ?? analysis.score ?? 0;

  const details = {
    email: row.email || "",
    phone: row.phone || "",
    currentCtc: row.current_ctc ?? "",
    expectedCtc: row.expected_ctc ?? "",
    noticePeriod: row.notice_period_days !== null && row.notice_period_days !== undefined ? `${row.notice_period_days} days` : "",
    location: row.current_location || "",
    totalExperience: row.total_exp_years !== null && row.total_exp_years !== undefined ? `${row.total_exp_years} yrs` : "",
    relevantExperience: row.relevant_exp_years !== null && row.relevant_exp_years !== undefined ? `${row.relevant_exp_years} yrs` : "",
    company: row.current_employer || "",
    profileUrl: row.linkedin_url || "",
  };

  return {
    id: row.application_id,
    applicationId: row.application_id,
    candidateId: row.candidate_id,
    jobId: row.job_id,
    reqCode: row.req_code || "",
    jobTitle: row.job_title || "",
    clientName: row.client_name || "",
    name: row.full_name,
    stage: row.stage || "screened",
    score: Number(effectiveScore) || 0,
    aiScore: row.ai_score,
    humanScoreOverride: row.human_score_override,
    humanDecision: row.human_decision || "",
    verdict: row.ai_verdict || analysis.verdict || "Not scored",
    verdictLabel: row.ai_verdict_label || analysis.verdictLabel || row.ai_verdict || "Not scored",
    roleFit: analysis.roleFit || row.job_title || "",
    rationale: analysis.rationale || "",
    feedback: row.recruiter_notes || analysis.rationale || "",
    recruiterNotes: row.recruiter_notes || "",
    rejectionReason: row.rejection_reason || "",
    provider: row.ai_provider || analysis.provider || "",
    knockoutFlags,
    details,
    analysis,
    experienceTimeline: timeline,
    resume: row.resume_text || "",
    stageUpdatedAt: row.stage_updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    stageHistory,
  };
}

const BASE_SELECT = `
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
    app.knockout_flags_json,
    app.analysis_json,
    app.recruiter_notes,
    app.rejection_reason,
    app.stage_updated_at,
    app.created_at,
    app.updated_at,
    c.full_name,
    c.email,
    c.phone,
    c.linkedin_url,
    c.current_location,
    c.current_title,
    c.current_employer,
    c.total_exp_years,
    c.relevant_exp_years,
    c.notice_period_days,
    c.current_ctc,
    c.expected_ctc,
    c.resume_text,
    c.experience_timeline_json,
    j.req_code,
    j.title AS job_title,
    j.client_name
  FROM candidate_applications app
  INNER JOIN candidates c ON c.id = app.candidate_id
  INNER JOIN job_requisitions j ON j.id = app.job_id
`;

export async function onRequestGet({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }
  if (!env.DB) {
    return json({ error: "D1 binding DB is not configured." }, 500);
  }

  try {
    const url = new URL(request.url);
    const id = cleanText(url.searchParams.get("id"), 100);
    const jobId = cleanText(url.searchParams.get("jobId"), 100);
    const stage = cleanText(url.searchParams.get("stage"), 40).toLowerCase();

    if (id) {
      const row = await env.DB.prepare(`${BASE_SELECT} WHERE app.id = ? OR c.id = ? LIMIT 1`)
        .bind(id, id)
        .first();

      if (!row) {
        return json({ error: "Candidate record not found." }, 404);
      }

      const { results: historyRows } = await env.DB.prepare(`
        SELECT id, from_stage, to_stage, actor, notes, changed_at
        FROM application_stage_history
        WHERE application_id = ?
        ORDER BY changed_at DESC
      `)
        .bind(row.application_id)
        .all();

      const stageHistory = (historyRows || []).map((h) => ({
        id: h.id,
        fromStage: h.from_stage || "",
        toStage: h.to_stage,
        actor: h.actor || "recruiter",
        notes: h.notes || "",
        changedAt: h.changed_at,
      }));

      return json({ candidate: formatApplicationRow(row, stageHistory) });
    }

    const where = [];
    const params = [];

    if (jobId) {
      where.push("app.job_id = ?");
      params.push(jobId);
    }
    if (stage && stage !== "all" && VALID_STAGES.includes(stage)) {
      where.push("app.stage = ?");
      params.push(stage);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const sql = `
      ${BASE_SELECT}
      ${whereSql}
      ORDER BY app.updated_at DESC
      LIMIT 100
    `;

    const { results } = await env.DB.prepare(sql).bind(...params).all();
    const candidates = (results || []).map((row) => formatApplicationRow(row));
    return json({ candidates });
  } catch (err) {
    return json({ error: err?.message || "Database request failed. Check D1 migration and binding." }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }
  if (!env.DB) {
    return json({ error: "D1 binding DB is not configured." }, 500);
  }

  try {
    const body = await request.json();
    const safeBody = body && typeof body === "object" && !Array.isArray(body) ? body : {};

    const name = cleanText(safeBody.name ?? safeBody.fullName, 160);
    const resumeText = cleanText(safeBody.resume ?? safeBody.resumeText, MAX_RESUME_TEXT);
    const rawJdText = cleanText(safeBody.jd ?? safeBody.rawJdText, MAX_JD_TEXT);

    if (!name || !resumeText) {
      return json({ error: "Candidate name and resume text are required." }, 400);
    }

    const details = safeBody.details && typeof safeBody.details === "object" ? safeBody.details : {};
    const analysis = safeBody.analysis && typeof safeBody.analysis === "object" ? safeBody.analysis : {};

    const email = cleanText(details.email, 180).toLowerCase();
    const phone = cleanText(details.phone, 40);
    const linkedinUrl = cleanText(details.profileUrl ?? details.linkedinUrl, 300);
    const currentLocation = cleanText(details.location ?? details.currentLocation, 140);
    const currentEmployer = cleanText(details.company ?? details.currentEmployer, 160);
    const currentTitle = cleanText(analysis.roleFit ?? details.currentTitle, 160);

    const totalExpYears = parseNumberFromText(details.totalExperience ?? details.totalExpYears, { min: 0, max: 50 });
    const relevantExpYears = parseNumberFromText(details.relevantExperience ?? details.relevantExpYears, { min: 0, max: 50 });
    const noticePeriodDays = parseNumberFromText(details.noticePeriod ?? details.noticePeriodDays, { integer: true, min: 0, max: 365 });
    const currentCtc = parseNumberFromText(details.currentCtc, { integer: true, min: 0, max: 500000000 });
    const expectedCtc = parseNumberFromText(details.expectedCtc, { integer: true, min: 0, max: 500000000 });

    const contactHash = await computeContactHash(email, phone, linkedinUrl);
    const timelineJson = JSON.stringify(Array.isArray(analysis.experienceTimeline) ? analysis.experienceTimeline : []);

    // 1. Resolve or create Job Requisition
    let jobId = cleanText(safeBody.jobId, 100);
    if (jobId) {
      const existingJob = await env.DB.prepare("SELECT id FROM job_requisitions WHERE id = ?")
        .bind(jobId)
        .first();
      if (!existingJob) {
        jobId = "";
      }
    }

    if (!jobId) {
      const fallbackTitle = cleanText(analysis.roleFit || safeBody.roleTitle, 180) || "General IT Role";
      const existingByJd = rawJdText
        ? await env.DB.prepare("SELECT id FROM job_requisitions WHERE raw_jd_text = ? ORDER BY created_at DESC LIMIT 1")
            .bind(rawJdText)
            .first()
        : null;

      if (existingByJd?.id) {
        jobId = existingByJd.id;
      } else {
        jobId = crypto.randomUUID();
        const reqCode = buildAdhocReqCode(fallbackTitle);
        await env.DB.prepare(`
          INSERT INTO job_requisitions (
            id, req_code, title, status, raw_jd_text, created_by
          )
          VALUES (?, ?, ?, 'open', ?, 'recruiter')
        `)
          .bind(jobId, reqCode, fallbackTitle, rawJdText || "Ad-hoc screening requisition")
          .run();
      }
    }

    // 2. Deduplicate or create Master Candidate profile
    let candidateId = "";
    if (contactHash) {
      const existingCandidate = await env.DB.prepare("SELECT id FROM candidates WHERE contact_hash = ? LIMIT 1")
        .bind(contactHash)
        .first();
      if (existingCandidate?.id) candidateId = existingCandidate.id;
    }
    if (!candidateId && email) {
      const existingByEmail = await env.DB.prepare("SELECT id FROM candidates WHERE email = ? LIMIT 1")
        .bind(email)
        .first();
      if (existingByEmail?.id) candidateId = existingByEmail.id;
    }

    if (candidateId) {
      await env.DB.prepare(`
        UPDATE candidates
        SET
          full_name = ?,
          email = COALESCE(NULLIF(?, ''), email),
          phone = COALESCE(NULLIF(?, ''), phone),
          linkedin_url = COALESCE(NULLIF(?, ''), linkedin_url),
          contact_hash = COALESCE(NULLIF(?, ''), contact_hash),
          current_location = COALESCE(NULLIF(?, ''), current_location),
          current_title = COALESCE(NULLIF(?, ''), current_title),
          current_employer = COALESCE(NULLIF(?, ''), current_employer),
          total_exp_years = COALESCE(?, total_exp_years),
          relevant_exp_years = COALESCE(?, relevant_exp_years),
          notice_period_days = COALESCE(?, notice_period_days),
          current_ctc = COALESCE(?, current_ctc),
          expected_ctc = COALESCE(?, expected_ctc),
          resume_text = ?,
          experience_timeline_json = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = ?
      `)
        .bind(
          name,
          email,
          phone,
          linkedinUrl,
          contactHash,
          currentLocation,
          currentTitle,
          currentEmployer,
          totalExpYears,
          relevantExpYears,
          noticePeriodDays,
          currentCtc,
          expectedCtc,
          resumeText,
          timelineJson,
          candidateId
        )
        .run();
    } else {
      candidateId = crypto.randomUUID();
      await env.DB.prepare(`
        INSERT INTO candidates (
          id, full_name, email, phone, linkedin_url, contact_hash,
          current_location, current_title, current_employer,
          total_exp_years, relevant_exp_years, notice_period_days,
          current_ctc, expected_ctc, resume_text, experience_timeline_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
        .bind(
          candidateId,
          name,
          email,
          phone,
          linkedinUrl,
          contactHash,
          currentLocation,
          currentTitle,
          currentEmployer,
          totalExpYears,
          relevantExpYears,
          noticePeriodDays,
          currentCtc,
          expectedCtc,
          resumeText,
          timelineJson
        )
        .run();
    }

    // 3. Upsert Candidate Application for this Job Requisition
    const aiScoreRaw = Number(analysis.score);
    const aiScore = Number.isFinite(aiScoreRaw) ? Math.max(0, Math.min(100, Math.round(aiScoreRaw))) : null;
    const aiVerdict = normalizeVerdict(analysis.verdict);
    const aiVerdictLabel = cleanText(analysis.verdictLabel || aiVerdict, 80);
    const aiProvider = cleanText(analysis.provider, 100);
    const analysisJson = JSON.stringify(analysis);
    const recruiterNotes = cleanText(safeBody.recruiterNotes, 2000);

    const existingApp = await env.DB.prepare(
      "SELECT id, stage FROM candidate_applications WHERE job_id = ? AND candidate_id = ? LIMIT 1"
    )
      .bind(jobId, candidateId)
      .first();

    let applicationId = existingApp?.id || crypto.randomUUID();
    const batchStatements = [];

    if (existingApp?.id) {
      batchStatements.push(
        env.DB.prepare(`
          UPDATE candidate_applications
          SET
            ai_provider = ?,
            ai_score = ?,
            ai_verdict = ?,
            ai_verdict_label = ?,
            analysis_json = ?,
            recruiter_notes = COALESCE(NULLIF(?, ''), recruiter_notes),
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
          WHERE id = ?
        `).bind(aiProvider, aiScore, aiVerdict, aiVerdictLabel, analysisJson, recruiterNotes, applicationId)
      );
    } else {
      batchStatements.push(
        env.DB.prepare(`
          INSERT INTO candidate_applications (
            id, job_id, candidate_id, stage,
            ai_provider, ai_score, ai_verdict, ai_verdict_label,
            analysis_json, recruiter_notes
          )
          VALUES (?, ?, ?, 'screened', ?, ?, ?, ?, ?, ?)
        `).bind(
          applicationId,
          jobId,
          candidateId,
          aiProvider,
          aiScore,
          aiVerdict,
          aiVerdictLabel,
          analysisJson,
          recruiterNotes
        )
      );

      batchStatements.push(
        env.DB.prepare(`
          INSERT INTO application_stage_history (id, application_id, from_stage, to_stage, actor, notes)
          VALUES (?, ?, '', 'screened', 'recruiter', ?)
        `).bind(crypto.randomUUID(), applicationId, `AI screened (${aiScore ?? "N/A"}/100 · ${aiVerdict})`)
      );
    }

    batchStatements.push(
      env.DB.prepare(`
        INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, metadata_json)
        VALUES (?, 'recruiter', ?, 'application', ?, ?)
      `).bind(
        crypto.randomUUID(),
        existingApp?.id ? "candidate_rescreened" : "candidate_screened_saved",
        applicationId,
        JSON.stringify({ jobId, candidateId, aiScore, aiVerdict, aiProvider })
      )
    );

    await env.DB.batch(batchStatements);

    const savedRow = await env.DB.prepare(`${BASE_SELECT} WHERE app.id = ? LIMIT 1`)
      .bind(applicationId)
      .first();

    return json({ candidate: formatApplicationRow(savedRow) }, existingApp?.id ? 200 : 201);
  } catch (err) {
    return json({ error: err?.message || "Failed to save candidate to D1." }, 500);
  }
}

export async function onRequestPatch({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }
  if (!env.DB) {
    return json({ error: "D1 binding DB is not configured." }, 500);
  }

  try {
    const body = await request.json();
    const safeBody = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const applicationId = cleanText(safeBody.id ?? safeBody.applicationId, 100);

    if (!applicationId) {
      return json({ error: "Application id is required." }, 400);
    }

    const existing = await env.DB.prepare(
      "SELECT id, stage, human_score_override, human_decision, recruiter_notes, rejection_reason FROM candidate_applications WHERE id = ? LIMIT 1"
    )
      .bind(applicationId)
      .first();

    if (!existing) {
      return json({ error: "Candidate application not found." }, 404);
    }

    const requestedStage = cleanText(safeBody.stage, 40).toLowerCase();
    const nextStage = requestedStage && VALID_STAGES.includes(requestedStage) ? requestedStage : existing.stage;
    const stageChanged = nextStage !== existing.stage;

    let nextOverride = existing.human_score_override;
    if (safeBody.humanScoreOverride !== undefined) {
      if (safeBody.humanScoreOverride === null || safeBody.humanScoreOverride === "") {
        nextOverride = null;
      } else {
        const parsed = Number(safeBody.humanScoreOverride);
        if (Number.isFinite(parsed)) {
          nextOverride = Math.max(0, Math.min(100, Math.round(parsed)));
        }
      }
    }

    const requestedDecision = cleanText(safeBody.humanDecision, 30).toLowerCase();
    const nextDecision =
      safeBody.humanDecision !== undefined && VALID_DECISIONS.includes(requestedDecision)
        ? requestedDecision
        : existing.human_decision || "";

    const nextNotes =
      safeBody.recruiterNotes !== undefined
        ? cleanText(safeBody.recruiterNotes, 2000)
        : existing.recruiter_notes || "";

    const nextRejectionReason =
      safeBody.rejectionReason !== undefined
        ? cleanText(safeBody.rejectionReason, 500)
        : existing.rejection_reason || "";

    const batchStatements = [
      env.DB.prepare(`
        UPDATE candidate_applications
        SET
          stage = ?,
          human_score_override = ?,
          human_decision = ?,
          recruiter_notes = ?,
          rejection_reason = ?,
          stage_updated_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ELSE stage_updated_at END,
          updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = ?
      `).bind(
        nextStage,
        nextOverride,
        nextDecision,
        nextNotes,
        nextRejectionReason,
        stageChanged ? 1 : 0,
        applicationId
      ),
    ];

    if (stageChanged) {
      batchStatements.push(
        env.DB.prepare(`
          INSERT INTO application_stage_history (id, application_id, from_stage, to_stage, actor, notes)
          VALUES (?, ?, ?, ?, 'recruiter', ?)
        `).bind(crypto.randomUUID(), applicationId, existing.stage, nextStage, nextNotes || nextRejectionReason)
      );
    }

    batchStatements.push(
      env.DB.prepare(`
        INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, metadata_json)
        VALUES (?, 'recruiter', 'application_updated', 'application', ?, ?)
      `).bind(
        crypto.randomUUID(),
        applicationId,
        JSON.stringify({
          fromStage: existing.stage,
          toStage: nextStage,
          humanScoreOverride: nextOverride,
          humanDecision: nextDecision,
        })
      )
    );

    await env.DB.batch(batchStatements);

    const updatedRow = await env.DB.prepare(`${BASE_SELECT} WHERE app.id = ? LIMIT 1`)
      .bind(applicationId)
      .first();

    return json({ candidate: formatApplicationRow(updatedRow) });
  } catch (err) {
    return json({ error: err?.message || "Failed to update candidate application." }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }
  if (!env.DB) {
    return json({ error: "D1 binding DB is not configured." }, 500);
  }

  try {
    const url = new URL(request.url);
    const id = cleanText(url.searchParams.get("id"), 100);
    if (!id) {
      return json({ error: "Candidate application id is required." }, 400);
    }

    const appRow = await env.DB.prepare(
      "SELECT id, candidate_id, job_id FROM candidate_applications WHERE id = ? OR candidate_id = ? LIMIT 1"
    )
      .bind(id, id)
      .first();

    if (!appRow) {
      return json({ error: "Candidate record not found." }, 404);
    }

    await env.DB.batch([
      env.DB.prepare("DELETE FROM candidate_applications WHERE id = ?").bind(appRow.id),
      env.DB.prepare(`
        DELETE FROM candidates
        WHERE id = ?
          AND NOT EXISTS (SELECT 1 FROM candidate_applications WHERE candidate_id = ?)
      `).bind(appRow.candidate_id, appRow.candidate_id),
      env.DB.prepare(`
        INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, metadata_json)
        VALUES (?, 'recruiter', 'candidate_deleted', 'application', ?, ?)
      `).bind(
        crypto.randomUUID(),
        appRow.id,
        JSON.stringify({ candidateId: appRow.candidate_id, jobId: appRow.job_id })
      ),
    ]);

    return json({ deleted: true, id: appRow.id });
  } catch (err) {
    return json({ error: err?.message || "Failed to delete candidate record." }, 500);
  }
}
