const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "talentlens-extension-settings-v1";
const EVALUATION_CACHE_KEY = "talentlens-extension-evaluation-cache-v1";
const MAX_CACHED_EVALUATIONS = 100;
const MAX_PROFILE_TEXT = 60000;

function setStatus(message, isError = false) {
  const node = $("status");
  node.textContent = message;
  node.className = isError ? "error" : "";
}

async function restoreSettings() {
  const { [SETTINGS_KEY]: saved = {} } = await chrome.storage.local.get(SETTINGS_KEY);
  $("jd").value = saved.jd || "";
  $("apiUrl").value = saved.apiUrl || "";
  $("token").value = saved.token || "";
}

function safeApiUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Enter a valid TalentLens API base URL."); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Use an HTTPS URL (HTTP is allowed only for localhost development).");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("The API URL must be a base URL without credentials, query, or fragment.");
  return url;
}

function normalizeForEvaluationCache(value) {
  return String(value || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\t ]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function evaluationCacheKey(apiOrigin, jd, resume) {
  const identity = JSON.stringify({
    apiOrigin,
    jd: normalizeForEvaluationCache(jd),
    resume: normalizeForEvaluationCache(resume),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function getCachedEvaluation(key) {
  try {
    const stored = await chrome.storage.local.get(EVALUATION_CACHE_KEY);
    const entry = stored[EVALUATION_CACHE_KEY]?.[key];
    return entry?.data && typeof entry.data === "object" ? entry.data : null;
  } catch {
    // Continue with a fresh evaluation if extension storage is unavailable.
    return null;
  }
}

async function cacheEvaluation(key, data) {
  try {
    const stored = await chrome.storage.local.get(EVALUATION_CACHE_KEY);
    const cache = stored[EVALUATION_CACHE_KEY] && typeof stored[EVALUATION_CACHE_KEY] === "object"
      ? stored[EVALUATION_CACHE_KEY]
      : {};
    cache[key] = { savedAt: Date.now(), data };

    const recentEntries = Object.entries(cache)
      .sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0))
      .slice(0, MAX_CACHED_EVALUATIONS);
    await chrome.storage.local.set({ [EVALUATION_CACHE_KEY]: Object.fromEntries(recentEntries) });
  } catch {
    // A storage failure should not prevent the current evaluation from being shown.
  }
}

async function getProfileText() {
  // In a side panel, currentWindow can refer to the panel's window context instead
  // of the browser window containing the candidate. Query the last focused window.
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  } catch {
    // Keep a fallback for browsers that do not support lastFocusedWindow.
  }
  if (!tabs[0]?.id || !tabs[0]?.url) {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  }

  const tab = tabs.find((item) => item?.id && item?.url);
  if (!tab) throw new Error("Open a Naukri candidate profile tab first.");

  let current;
  try {
    current = new URL(tab.url);
  } catch {
    throw new Error("Open a Naukri candidate profile tab first.");
  }
  if (current.protocol !== "https:" || (current.hostname !== "naukri.com" && !current.hostname.endsWith(".naukri.com"))) {
    throw new Error("For privacy, this extension only reads pages on naukri.com.");
  }

  // Naukri/Resdex can render the resume preview inside a same-origin or permitted
  // child frame. Collect rendered text from every accessible frame.
  const extractFrameText = () => {
    const limit = 60000;
    const selectors = "main, article, [role='main'], [class*='profile' i], [id*='profile' i]";
    const candidates = [];
    const addText = (element) => {
      if (!element || element.hidden) return;
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return;
      const text = (element.innerText || "").trim();
      if (text.length >= 100) candidates.push(text);
    };

    addText(document.body);
    for (const element of document.querySelectorAll(selectors)) addText(element);

    for (const frame of document.querySelectorAll("iframe")) {
      const rect = frame.getBoundingClientRect();
      const style = getComputedStyle(frame);
      if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") continue;
      try {
        const frameDocument = frame.contentDocument;
        if (frameDocument?.body) {
          addText(frameDocument.body);
          for (const element of frameDocument.querySelectorAll(selectors)) addText(element);
        }
      } catch { /* Cross-origin frames cannot be read from this document. */ }
    }

    const text = candidates.sort((a, b) => b.length - a.length)[0] || "";
    return { title: document.title || "Naukri candidate", text: text.slice(0, limit) };
  };

  let frameResults;
  try {
    frameResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: extractFrameText,
    });
  } catch {
    try {
      frameResults = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractFrameText,
      });
    } catch {
      throw new Error("Could not access the Naukri profile tab. Reload the extension and the profile page, then try again.");
    }
  }

  const results = (Array.isArray(frameResults) ? frameResults : [])
    .map((entry) => entry?.result)
    .filter((entry) => typeof entry?.text === "string" && entry.text.trim().length >= 100)
    .sort((a, b) => b.text.length - a.text.length);
  const primary = results[0];
  if (!primary) throw new Error("Could not find enough visible profile text. Open the full profile and try again.");

  const combined = [];
  const seen = new Set();
  for (const entry of results) {
    const text = entry.text.trim();
    const key = text.toLocaleLowerCase().replace(/\s+/g, " ");
    if (seen.has(key) || combined.some((existing) => existing.toLocaleLowerCase().includes(key))) continue;
    seen.add(key);
    combined.push(text);
  }
  const profile = combined.join("\n\n").slice(0, MAX_PROFILE_TEXT).trim();
  if (profile.length < 100) throw new Error("Could not find enough visible profile text. Open the full profile and try again.");
  return { title: primary.title, text: profile };
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function renderResult(data) {
  const matched = Array.isArray(data.matchedMustHave) ? data.matchedMustHave : [];
  const missing = Array.isArray(data.missingMustHave) ? data.missingMustHave : [];
  const matchedItems = matched.slice(0, 6).map((item) => `<li><strong>${escapeHtml(item.skill)}</strong>${item.evidence ? ` — ${escapeHtml(item.evidence)}` : ""}</li>`).join("");
  const missingItems = missing.slice(0, 6).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const result = $("result");
  result.innerHTML = `<div class="score-row"><span class="score">${escapeHtml(data.score)}<span class="small"> / 100</span></span><span class="verdict">${escapeHtml(data.verdictLabel || data.verdict || "Review")}</span></div>
    ${data.roleFit ? `<p><strong>Role fit:</strong> ${escapeHtml(data.roleFit)}</p>` : ""}
    ${data.rationale ? `<p>${escapeHtml(data.rationale)}</p>` : ""}
    ${matchedItems ? `<h2>Matched must-haves</h2><ul>${matchedItems}</ul>` : ""}
    ${missingItems ? `<h2>Missing must-haves</h2><ul>${missingItems}</ul>` : ""}
    <p class="small">${escapeHtml(data.provider || "TalentLens AI")} · AI-generated; verify profile claims manually.</p>`;
  result.hidden = false;
}

async function evaluate() {
  const jd = $("jd").value.trim();
  const token = $("token").value.trim();
  const apiUrl = $("apiUrl").value.trim();
  if (!jd) throw new Error("Paste a job description first.");
  if (!token) throw new Error("Enter your TalentLens APP_TOKEN in connection settings.");
  const base = safeApiUrl(apiUrl);
  const originPattern = `${base.origin}/*`;

  // Request access only to the configured backend origin, following the user's click.
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) throw new Error("Allow access to your configured TalentLens server to continue.");

  const profile = await getProfileText();
  await chrome.storage.local.set({ [SETTINGS_KEY]: { jd, apiUrl: base.origin, token } });

  const cacheKey = await evaluationCacheKey(base.origin, jd, profile.text);
  const cached = await getCachedEvaluation(cacheKey);
  if (cached) {
    renderResult(cached);
    setStatus(`Using saved evaluation: ${profile.title}`);
    return;
  }

  const response = await fetch(`${base.origin}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode: "candidate", jd, resume: profile.text }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `TalentLens API returned HTTP ${response.status}.`);
  await cacheEvaluation(cacheKey, data);
  renderResult(data);
  setStatus(`Evaluated: ${profile.title}`);
}

$("evaluate").addEventListener("click", async () => {
  const button = $("evaluate");
  button.disabled = true;
  $("result").hidden = true;
  setStatus("Reading the visible profile and evaluating…");
  try {
    await evaluate();
  } catch (error) {
    setStatus(error?.message || "Evaluation failed. Check your connection and try again.", true);
  } finally {
    button.disabled = false;
  }
});

restoreSettings().catch(() => setStatus("Could not load extension settings.", true));
