const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
function authorized(request, env) {
  const expected = env.APP_TOKEN || "";
  const got = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
const str = (v, n = 1000) => typeof v === "string" ? v.trim().slice(0, n) : "";
export async function onRequest({ request, env }) {
  if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
  if (!env.DB) return json({ error: "D1 binding DB is not configured." }, 503);
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  try {
    if (request.method === "GET") {
      if (id) {
        const row = await env.DB.prepare("SELECT * FROM candidates WHERE id = ?").bind(id).first();
        if (!row) return json({ error: "Candidate not found" }, 404);
        return json({ candidate: unpack(row) });
      }
      const { results = [] } = await env.DB.prepare("SELECT id, name, email, phone, current_ctc, expected_ctc, notice_period, location, total_experience, relevant_experience, company, profile_url, role_fit, score, verdict, rationale, jd, resume, analysis_json, created_at, updated_at FROM candidates ORDER BY created_at DESC LIMIT 500").all();
      return json({ candidates: results.map(unpack) });
    }
    if (request.method === "POST") {
      const body = await request.json();
      const name = str(body.name, 160);
      const resume = str(body.resume, 30000);
      const jd = str(body.jd, 30000);
      const a = body.analysis || {};
      if (!name || !resume || !jd) return json({ error: "Candidate name, resume, and JD are required." }, 400);
      if (resume.length < 20) return json({ error: "Resume text is too short to save." }, 400);
      const details = body.details && typeof body.details === "object" ? body.details : {};
      const idNew = crypto.randomUUID();
      const score = Math.max(0, Math.min(100, Math.round(Number(a.score) || 0)));
      const verdict = score >= 72 ? "Process" : score >= 48 ? "Backup" : "Reject";
      await env.DB.prepare(`INSERT INTO candidates (id,name,email,phone,current_ctc,expected_ctc,notice_period,location,total_experience,relevant_experience,company,profile_url,role_fit,score,verdict,rationale,jd,resume,analysis_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(idNew, name, str(details.email, 250), str(details.phone, 80), str(details.currentCtc, 100), str(details.expectedCtc, 100), str(details.noticePeriod, 100), str(details.location, 160), str(details.totalExperience, 80), str(details.relevantExperience, 80), str(details.company, 200), str(details.profileUrl, 1000), str(a.roleFit, 180), score, verdict, str(a.rationale, 1800), jd, resume, JSON.stringify(a).slice(0, 50000), new Date().toISOString(), new Date().toISOString()).run();
      return json({ id: idNew, saved: true }, 201);
    }
    if (request.method === "DELETE") {
      if (!id) return json({ error: "Candidate id is required" }, 400);
      const result = await env.DB.prepare("DELETE FROM candidates WHERE id = ?").bind(id).run();
      if (!result.meta?.changes) return json({ error: "Candidate not found" }, 404);
      return json({ deleted: true });
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    return json({ error: "Database request failed. Check D1 migration and binding." }, 500);
  }
}
function unpack(row) {
  let analysis = {};
  try { analysis = JSON.parse(row.analysis_json || "{}"); } catch { }
  return { id: row.id, name: row.name, email: row.email, phone: row.phone, score: row.score, verdict: row.verdict, verdictLabel: analysis.verdictLabel || row.verdict, roleFit: row.role_fit, rationale: row.rationale, details: { email: row.email, phone: row.phone, currentCtc: row.current_ctc, expectedCtc: row.expected_ctc, noticePeriod: row.notice_period, location: row.location, totalExperience: row.total_experience, relevantExperience: row.relevant_experience, company: row.company, profileUrl: row.profile_url }, jd: row.jd, resume: row.resume, analysis, createdAt: row.created_at, updatedAt: row.updated_at };
}
