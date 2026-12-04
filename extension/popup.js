const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "talentlens-extension-settings-v1";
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

async function getProfileText() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) throw new Error("Open a Naukri candidate profile tab first.");
  const current = new URL(tab.url);
  if (current.hostname !== "naukri.com" && !current.hostname.endsWith(".naukri.com")) {
    throw new Error("For privacy, this extension only reads pages on naukri.com.");
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      // Use the browser's rendered-text implementation. A hand-written DOM walker
      // can lose text from dynamically-rendered profile components and alter the
      // resume wording/structure that the analyzer uses as evidence.
      const limit = 60000;
      const preferred = [...document.querySelectorAll("main, article, [role='main']")]
        .map((node) => node.innerText || "")
        .sort((a, b) => b.length - a.length)[0];
      const text = (preferred && preferred.trim().length > 250 ? preferred : document.body?.innerText || "").trim();
      return { title: document.title || "Naukri candidate", text: text.slice(0, limit) };
    },
  });
  const profile = result?.text?.trim();
  if (!profile || profile.length < 100) throw new Error("Could not find enough visible profile text. Open the full profile and try again.");
  return { ...result, text: profile.slice(0, MAX_PROFILE_TEXT) };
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
  const response = await fetch(`${base.origin}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode: "candidate", jd, resume: profile.text }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `TalentLens API returned HTTP ${response.status}.`);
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
