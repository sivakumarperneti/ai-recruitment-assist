const MAX_JD_TEXT = 40000;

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

function toOptionalInt(val, min = null, max = null) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (min !== null && rounded < min) return null;
  if (max !== null && rounded > max) return null;
  return rounded;
}

function toOptionalFloat(val, min = null, max = null) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  if (min !== null && num < min) return null;
  if (max !== null && num > max) return null;
  return Math.round(num * 10) / 10;
}

function normalizeEnum(val, allowed, fallback) {
  const normalized = typeof val === "string" ? val.trim().toLowerCase() : "";
  return allowed.includes(normalized) ? normalized : fallback;
}

function buildReqCode(title) {
  const prefix = (title || "ROLE")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, 4)
    .padEnd(4, "X");
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  return `REQ-${prefix}-${stamp}`;
}

function safeJsonString(val, fallback = "{}") {
  if (!val) return fallback;
  if (typeof val === "string") {
    try {
      JSON.parse(val);
      return val;
    } catch {
      return fallback;
    }
  }
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function formatJobRow(row) {
  let parsedJd = {};
  try {
    parsedJd = row.parsed_jd_json ? JSON.parse(row.parsed_jd_json) : {};
  } catch {
    parsedJd = {};
  }

  return {
    id: row.id,
    reqCode: row.req_code,
    title: row.title,
    clientName: row.client_name || "",
    department: row.department || "",
    location: row.location || "",
    workMode: row.work_mode,
    employmentType: row.employment_type,
    minExpYears: row.min_exp_years,
    maxExpYears: row.max_exp_years,
    maxNoticeDays: row.max_notice_days,
    budgetMin: row.budget_min,
    budgetMax: row.budget_max,
    currency: row.currency || "INR",
    status: row.status,
    rawJdText: row.raw_jd_text,
    parsedJd,
    weights: {
      mandatory: row.weight_mandatory,
      preferred: row.weight_preferred,
      experience: row.weight_experience,
      roleFit: row.weight_role_fit,
    },
    createdBy: row.created_by || "recruiter",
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
    const status = (url.searchParams.get("status") || "").trim().toLowerCase();
    const search = (url.searchParams.get("q") || "").trim().toLowerCase();
    const limit = Math.max(1, Math.min(100, toOptionalInt(url.searchParams.get("limit"), 1, 100) || 50));

    const where = [];
    const params = [];

    const validStatuses = ["draft", "open", "on_hold", "closed", "cancelled"];
    if (status && status !== "all" && validStatuses.includes(status)) {
      where.push("status = ?");
      params.push(status);
    }

    if (search) {
      where.push("(LOWER(title) LIKE ? OR LOWER(req_code) LIKE ? OR LOWER(client_name) LIKE ? OR LOWER(location) LIKE ?)");
      const pattern = `%${search}%`;
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const sql = `
      SELECT *
      FROM job_requisitions
      ${whereSql}
      ORDER BY created_at DESC
      LIMIT ?
    `;
    params.push(limit);

    const { results } = await env.DB.prepare(sql).bind(...params).all();
    const jobs = (results || []).map(formatJobRow);
    return json({ jobs });
  } catch (err) {
    return json({ error: err?.message || "Failed to load job requisitions." }, 500);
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

    const title = cleanText(safeBody.title, 180);
    const rawJdText = cleanText(safeBody.rawJdText ?? safeBody.jd ?? safeBody.raw_jd_text, MAX_JD_TEXT);

    if (!title || !rawJdText) {
      return json({ error: "Job title and job description text are required." }, 400);
    }

    const id = crypto.randomUUID();
    const reqCode = cleanText(safeBody.reqCode ?? safeBody.req_code, 40) || buildReqCode(title);
    const clientName = cleanText(safeBody.clientName ?? safeBody.client_name, 160);
    const department = cleanText(safeBody.department, 120) || "Engineering";
    const location = cleanText(safeBody.location, 160);
    const workMode = normalizeEnum(safeBody.workMode ?? safeBody.work_mode, ["remote", "hybrid", "onsite"], "hybrid");
    const employmentType = normalizeEnum(
      safeBody.employmentType ?? safeBody.employment_type,
      ["full_time", "contract", "c2h", "part_time"],
      "full_time"
    );
    const status = normalizeEnum(
      safeBody.status,
      ["draft", "open", "on_hold", "closed", "cancelled"],
      "open"
    );

    const minExpYears = toOptionalFloat(safeBody.minExpYears ?? safeBody.min_exp_years, 0, 50) ?? 0;
    const maxExpYears = toOptionalFloat(safeBody.maxExpYears ?? safeBody.max_exp_years, 0, 50);
    const maxNoticeDays = toOptionalInt(safeBody.maxNoticeDays ?? safeBody.max_notice_days, 0, 365);
    const budgetMin = toOptionalInt(safeBody.budgetMin ?? safeBody.budget_min, 0, 500000000);
    const budgetMax = toOptionalInt(safeBody.budgetMax ?? safeBody.budget_max, 0, 500000000);
    const currency = cleanText(safeBody.currency, 10).toUpperCase() || "INR";

    const weightsInput = safeBody.weights && typeof safeBody.weights === "object" ? safeBody.weights : {};
    const weightMandatory = toOptionalInt(weightsInput.mandatory ?? safeBody.weight_mandatory, 0, 100) ?? 50;
    const weightPreferred = toOptionalInt(weightsInput.preferred ?? safeBody.weight_preferred, 0, 100) ?? 15;
    const weightExperience = toOptionalInt(weightsInput.experience ?? safeBody.weight_experience, 0, 100) ?? 20;
    const weightRoleFit = toOptionalInt(weightsInput.roleFit ?? safeBody.weight_role_fit, 0, 100) ?? 15;

    const parsedJdJson = safeJsonString(safeBody.parsedJd ?? safeBody.parsed_jd_json, "{}");
    const createdBy = cleanText(safeBody.createdBy ?? safeBody.created_by, 120) || "recruiter";

    const insertStmt = env.DB.prepare(`
      INSERT INTO job_requisitions (
        id, req_code, title, client_name, department, location,
        work_mode, employment_type, min_exp_years, max_exp_years,
        max_notice_days, budget_min, budget_max, currency, status,
        raw_jd_text, parsed_jd_json,
        weight_mandatory, weight_preferred, weight_experience, weight_role_fit,
        created_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      reqCode,
      title,
      clientName,
      department,
      location,
      workMode,
      employmentType,
      minExpYears,
      maxExpYears,
      maxNoticeDays,
      budgetMin,
      budgetMax,
      currency,
      status,
      rawJdText,
      parsedJdJson,
      weightMandatory,
      weightPreferred,
      weightExperience,
      weightRoleFit,
      createdBy
    );

    const auditStmt = env.DB.prepare(`
      INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, metadata_json)
      VALUES (?, ?, ?, 'job', ?, ?)
    `).bind(
      crypto.randomUUID(),
      createdBy,
      "job_requisition_created",
      id,
      JSON.stringify({ reqCode, title, clientName, status })
    );

    await env.DB.batch([insertStmt, auditStmt]);

    const createdRow = await env.DB
      .prepare("SELECT * FROM job_requisitions WHERE id = ?")
      .bind(id)
      .first();

    return json({ job: formatJobRow(createdRow) }, 201);
  } catch (err) {
    const message = err?.message || "Failed to create job requisition.";
    if (message.includes("UNIQUE constraint failed: job_requisitions.req_code")) {
      return json({ error: "A requisition with that reqCode already exists." }, 409);
    }
    return json({ error: message }, 500);
  }
}
