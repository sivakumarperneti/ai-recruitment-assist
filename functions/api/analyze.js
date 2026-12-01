const MAX_JD = 40000;
const MAX_RESUME = 60000;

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

function cleanString(val, maxLen) {
  return typeof val === "string" ? val.trim().slice(0, maxLen) : "";
}

function getTimeoutMs(env) {
  const n = Number(env.AI_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 5000 && n <= 60000 ? n : 25000;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseModelText(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("AI provider returned an empty response.");
  }
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI provider returned non-object JSON.");
  }
  return parsed;
}

async function discoverGeminiModels(env, timeoutMs) {
  const preferred = cleanString(env.GEMINI_MODEL, 100);
  const defaults = [
    preferred,
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash",
  ].filter(Boolean);

  try {
    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    const res = await fetchWithTimeout(listUrl, { method: "GET" }, Math.min(timeoutMs, 6000));
    if (res.ok) {
      const data = await res.json();
      const liveModels = (Array.isArray(data.models) ? data.models : [])
        .filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes("generateContent") &&
            typeof m.name === "string" &&
            !m.name.includes("image") &&
            !m.name.includes("tts") &&
            !m.name.includes("live") &&
            !m.name.includes("embedding")
        )
        .map((m) => m.name.replace(/^models\//, ""));

      return [...new Set([...defaults, ...liveModels])].slice(0, 6);
    }
  } catch {
    // Fall back to static list
  }
  return [...new Set(defaults)];
}

async function gemini(prompt, env) {
  const totalTimeoutMs = getTimeoutMs(env);
  const perAttemptMs = Math.max(8000, Math.min(15000, Math.floor(totalTimeoutMs / 2)));
  const models = await discoverGeminiModels(env, totalTimeoutMs);
  const errors = [];

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
          }),
        },
        perAttemptMs
      );

      if (!response.ok) {
        errors.push(`${model}: HTTP ${response.status}`);
        continue;
      }
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
      return { result: parseModelText(text), provider: `Gemini (${model})` };
    } catch (err) {
      errors.push(`${model}: ${err?.message || "failed"}`);
    }
  }

  throw new Error(`Gemini failed (${errors.slice(0, 3).join("; ")})`);
}

async function openaiCompatible(prompt, env) {
  const timeoutMs = getTimeoutMs(env);
  const response = await fetchWithTimeout(
    env.OPENAI_API_URL || "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "Return only valid JSON matching the requested schema." },
          { role: "user", content: prompt },
        ],
      }),
    },
    timeoutMs
  );
  if (!response.ok) throw new Error(`Backup AI provider error ${response.status}`);
  const data = await response.json();
  return parseModelText(data.choices?.[0]?.message?.content);
}

async function runAI(prompt, env) {
  const errors = [];
  if (env.GEMINI_API_KEY) {
    try {
      return await gemini(prompt, env);
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (env.OPENAI_API_KEY) {
    try {
      return { result: await openaiCompatible(prompt, env), provider: "Backup AI" };
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error(
    errors.length
      ? `AI providers unavailable. ${errors.join(" | ")}`
      : "No AI provider configured. Add GEMINI_API_KEY and optionally OPENAI_API_KEY as Cloudflare secrets."
  );
}

function jdPrompt(jd) {
  return `You are an expert IT recruitment analyst. Analyze this Job Description and return ONLY valid JSON matching this exact schema:
{
  "roleTitle": "string",
  "roleSummary": "string (2-3 sentences)",
  "mustHave": ["string"],
  "goodToHave": ["string"],
  "optionalSkills": ["string"],
  "alternativeGroups": [{ "label": "string", "options": ["string"] }],
  "booleanSearches": ["string (3 targeted Naukri/LinkedIn Boolean search strings)"]
}

Job Description:
${jd}`;
}

function candidatePrompt(jd, resume, jdAnalysis) {
  return `You are a senior technical recruiter evaluating a candidate against an IT Job Description.
Base your scoring strictly on verifiable evidence in the resume. Do not invent experience.
Return ONLY valid JSON matching this exact schema:
{
  "score": 0,
  "verdict": "Process | Backup | Reject",
  "verdictLabel": "string (e.g., Strong Shortlist — Process, Borderline — Backup, Reject — Missing Core Stack)",
  "roleFit": "string",
  "rationale": "string (concise recruiter assessment)",
  "candidateSummary": "string (3-4 sentences covering domain, core tech stack, scale/ownership, and seniority)",
  "matchedMustHave": [{ "skill": "string", "evidence": "string" }],
  "missingMustHave": ["string"],
  "matchedNiceToHave": [{ "skill": "string", "evidence": "string" }],
  "scoreBreakdown": {
    "Mandatory Skills": "string (e.g., 42/50 — strong Node.js & AWS, lacks Kubernetes)",
    "Relevant Experience": "string",
    "Domain & Ownership": "string",
    "Preferred Skills": "string"
  },
  "l1Questions": [
    {
      "focusArea": "string (missing skill, depth check, or timeline verification)",
      "question": "string (specific technical or scenario question to ask on an L1 recruiter/tech screen)",
      "goodAnswer": "string (what strong production experience sounds like)",
      "redFlag": "string (what shallow or textbook-only knowledge sounds like)"
    }
  ],
  "clientSubmittal": "string (crisp 5-7 line client submission pitch highlighting fit, core stack matches, years of experience, and why the hiring manager should interview this candidate)"
}

Generate exactly 5 tailored l1Questions targeting gaps, depth of hands-on ownership, or resume claims.

Parsed JD Criteria:
${JSON.stringify(jdAnalysis || {})}

Job Description:
${jd}

Candidate Resume / Profile:
${resume}`;
}

export async function onRequestPost({ request, env }) {
  if (!authorized(request, env)) {
    return json({ error: "Unauthorized. Enter the configured app access token." }, 401);
  }

  try {
    const body = await request.json();
    const safeBody = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const mode = cleanString(safeBody.mode, 30);
    const jd = cleanString(safeBody.jd, MAX_JD);

    if (!jd) {
      return json({ error: "Job description text is required." }, 400);
    }

    if (mode === "jd") {
      const { result, provider } = await runAI(jdPrompt(jd), env);
      return json({
        roleTitle: cleanString(result.roleTitle, 180),
        roleSummary: cleanString(result.roleSummary, 1500),
        mustHave: Array.isArray(result.mustHave) ? result.mustHave : [],
        goodToHave: Array.isArray(result.goodToHave) ? result.goodToHave : [],
        optionalSkills: Array.isArray(result.optionalSkills) ? result.optionalSkills : [],
        alternativeGroups: Array.isArray(result.alternativeGroups) ? result.alternativeGroups : [],
        booleanSearches: Array.isArray(result.booleanSearches) ? result.booleanSearches : [],
        provider,
      });
    }

    if (mode === "candidate") {
      const resume = cleanString(safeBody.resume, MAX_RESUME);
      if (!resume) {
        return json({ error: "Candidate resume text is required." }, 400);
      }

      const { result, provider } = await runAI(candidatePrompt(jd, resume, safeBody.jdAnalysis), env);
      const rawScore = Number(result.score);
      const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 0;
      const verdict = ["Process", "Backup", "Reject"].includes(result.verdict) ? result.verdict : "Backup";

      const l1Questions = Array.isArray(result.l1Questions)
        ? result.l1Questions.slice(0, 6).map((q) => ({
            focusArea: cleanString(q?.focusArea, 120),
            question: cleanString(q?.question, 600),
            goodAnswer: cleanString(q?.goodAnswer, 500),
            redFlag: cleanString(q?.redFlag, 500),
          }))
        : [];

      return json({
        score,
        verdict,
        verdictLabel: cleanString(result.verdictLabel, 100) || verdict,
        roleFit: cleanString(result.roleFit, 180),
        rationale: cleanString(result.rationale, 2000),
        candidateSummary: cleanString(result.candidateSummary, 2000),
        matchedMustHave: Array.isArray(result.matchedMustHave) ? result.matchedMustHave : [],
        missingMustHave: Array.isArray(result.missingMustHave) ? result.missingMustHave : [],
        matchedNiceToHave: Array.isArray(result.matchedNiceToHave) ? result.matchedNiceToHave : [],
        scoreBreakdown:
          result.scoreBreakdown && typeof result.scoreBreakdown === "object" && !Array.isArray(result.scoreBreakdown)
            ? result.scoreBreakdown
            : {},
        l1Questions,
        clientSubmittal: cleanString(result.clientSubmittal, 3000),
        provider,
      });
    }

    return json({ error: "Invalid mode. Expected 'jd' or 'candidate'." }, 400);
  } catch (err) {
    return json({ error: err?.message || "Analysis failed." }, 500);
  }
}
