(() => {
  "use strict";

  const HISTORY_KEY = "talentlens-extension-profile-history-v1";
  const MAX_HISTORY_PER_JD = 10;
  const $ = (id) => document.getElementById(id);
  let renderRequest = 0;
  let saveQueue = Promise.resolve();

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  async function jdKey(value) {
    const normalized = value.trim().replace(/\r\n?/g, "\n");
    if (!normalized) return "";
    const bytes = new TextEncoder().encode(normalized);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function candidateName(title) {
    const clean = String(title || "Naukri candidate").trim();
    const first = clean.split(/\s*[|–—]\s*/)[0].trim();
    return (first.replace(/\s*-\s*Naukri(?:\.com)?\s*$/i, "").trim() || clean || "Naukri candidate").slice(0, 160);
  }

  function safeProfileUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && (url.hostname === "naukri.com" || url.hostname.endsWith(".naukri.com"))) return url.href;
    } catch { /* Ignore invalid or non-Naukri URLs. */ }
    return "";
  }

  function sameProfile(first, second) {
    if (first.sourceUrl && second.sourceUrl) return first.sourceUrl === second.sourceUrl;
    return !first.sourceUrl && !second.sourceUrl &&
      String(first.name || "").trim().toLocaleLowerCase() === String(second.name || "").trim().toLocaleLowerCase();
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
  }

  async function renderHistory() {
    const request = ++renderRequest;
    const jd = $("jd").value.trim();
    const list = $("profileHistoryList");
    const hint = $("profileHistoryHint");
    list.replaceChildren();

    if (!jd) {
      hint.textContent = "Paste a job description to view its recent evaluations.";
      return;
    }

    hint.textContent = "Loading recent evaluations…";
    const key = await jdKey(jd);
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    if (request !== renderRequest) return;

    const entries = Array.isArray(stored[HISTORY_KEY]?.[key]) ? stored[HISTORY_KEY][key] : [];
    if (!entries.length) {
      hint.textContent = "No profiles have been evaluated for this job description yet.";
      return;
    }

    hint.textContent = `Showing the ${entries.length} most recent ${entries.length === 1 ? "profile" : "profiles"} for this job description.`;
    list.innerHTML = entries.map((entry) => {
      const source = safeProfileUrl(entry.sourceUrl);
      const date = formatDate(entry.evaluatedAt);
      return `<li class="profile-history-item">
        <div class="history-main"><strong>${escapeHtml(entry.name || "Naukri candidate")}</strong>
          <span class="history-score">${escapeHtml(entry.score)} / 100</span></div>
        <div class="history-meta"><span>${escapeHtml(entry.verdict || "Review")}</span>
          ${source ? `<a href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer">Open profile</a>` : "<span>Source unavailable</span>"}</div>
        ${date ? `<time class="history-date">${escapeHtml(date)}</time>` : ""}
      </li>`;
    }).join("");
  }

  async function saveCurrentResult() {
    const result = $("result");
    const jd = $("jd").value.trim();
    const scoreNode = result.querySelector(".score");
    const verdictNode = result.querySelector(".verdict");
    if (result.hidden || !jd || !scoreNode || !verdictNode) return;

    const score = scoreNode.textContent.replace(/\s*\/\s*100\s*$/, "").trim();
    if (!score) return;
    const evaluatedAt = new Date().toISOString();
    let sourceUrl = "";
    let name = "Naukri candidate";
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      name = candidateName(tab?.title);
      sourceUrl = safeProfileUrl(tab?.url || "");
    } catch { /* Keep a usable history record even if tab metadata is unavailable. */ }

    const entry = {
      name,
      score,
      verdict: verdictNode.textContent.trim(),
      sourceUrl,
      evaluatedAt,
    };
    const key = await jdKey(jd);

    saveQueue = saveQueue.then(async () => {
      const stored = await chrome.storage.local.get(HISTORY_KEY);
      const history = stored[HISTORY_KEY] && typeof stored[HISTORY_KEY] === "object" ? stored[HISTORY_KEY] : {};
      const entries = Array.isArray(history[key]) ? history[key] : [];
      // A reopened/re-rendered side panel may observe the same result more than
      // once. Update that profile's history row instead of adding duplicates.
      const withoutSameProfile = entries.filter((existing) => !sameProfile(existing, entry));
      history[key] = [entry, ...withoutSameProfile].slice(0, MAX_HISTORY_PER_JD);
      await chrome.storage.local.set({ [HISTORY_KEY]: history });
      if (await jdKey($("jd").value.trim()) === key) await renderHistory();
    });
    await saveQueue;
  }

  const style = document.createElement("style");
  style.textContent = `
    #profileHistory{margin-top:18px;border-top:1px solid #dce3eb;padding-top:14px}
    #profileHistory h2{font-size:15px;margin:0 0 5px}
    .history-hint,.history-date{color:#667586;font-size:12px}
    .history-hint{margin:0 0 9px}
    .profile-history-list{list-style:none;padding:0;margin:0;max-height:230px;overflow:auto}
    .profile-history-item{padding:9px 0;border-top:1px solid #e3e8ee}
    .history-main,.history-meta{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .history-main strong{overflow-wrap:anywhere}
    .history-score{font-weight:700;white-space:nowrap;color:#176b54}
    .history-meta{font-size:12px;margin-top:3px}
    .history-meta a{color:#245a9b}
    .history-date{display:block;margin-top:3px}
  `;
  document.head.append(style);

  $("jd").addEventListener("input", () => { renderHistory().catch(() => {}); });
  $("jd").addEventListener("change", () => { renderHistory().catch(() => {}); });

  const result = $("result");
  new MutationObserver(() => {
    if (!result.hidden && result.querySelector(".score") && result.querySelector(".verdict")) {
      saveCurrentResult().catch(() => {});
    }
  }).observe(result, { childList: true, subtree: true });

  renderHistory().catch(() => {
    $("profileHistoryHint").textContent = "Could not load profile history from extension storage.";
  });
})();
