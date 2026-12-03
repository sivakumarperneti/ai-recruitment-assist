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
      const limit = 60000;
      const ignored = "script, style, noscript, template, svg, nav, footer, button, input, select, textarea, [role='navigation'], [role='menu'], [role='toolbar'], [aria-hidden='true']";
      const blockTags = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DIV", "DL", "DT", "DD", "FIELDSET", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "MAIN", "OL", "P", "SECTION", "TABLE", "TR", "UL"]);
      const selector = "main, article, [role='main'], [class*='profile' i], [id*='profile' i]";
      const seenNodes = new Set();
      const candidates = [...document.querySelectorAll(selector)]
        .filter((node) => {
          if (seenNodes.has(node)) return false;
          seenNodes.add(node);
          return true;
        })
        .map((node) => ({ node, size: (node.innerText || "").trim().length }))
        .filter(({ size }) => size >= 100)
        .sort((a, b) => b.size - a.size)
        .slice(0, 8)
        .map(({ node }) => node);
      if (document.body) candidates.push(document.body);

      function extract(root) {
        let output = "";
        function add(value) {
          if (output.length < limit) output += value.slice(0, limit - output.length);
        }
        function visit(node) {
          if (output.length >= limit) return;
          if (node.nodeType === Node.TEXT_NODE) {
            add(`${node.nodeValue || ""} `);
            return;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          const element = node;
          if (element.matches(ignored) || element.hidden) return;
          const style = getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return;
          const block = blockTags.has(element.tagName);
          if (block) add("\n");
          for (const child of element.childNodes) visit(child);
          if (block || element.tagName === "BR") add("\n");
        }
        visit(root);
        const lines = output.split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
        const uniqueLines = [];
        const seenLines = new Set();
        for (const line of lines) {
          const key = line.toLocaleLowerCase();
          if (seenLines.has(key)) continue;
          seenLines.add(key);
          uniqueLines.push(line);
        }
        return uniqueLines.join("\n").slice(0, limit).trim();
      }

      const text = candidates.map(extract).sort((a, b) => b.length - a.length)[0] || "";
      return { title: document.title || "Naukri candidate", text };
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
