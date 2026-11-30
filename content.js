// content.js - DOM extractor for AI Mode pages.
// Two jobs:
//   1. wait until the answer has finished streaming
//   2. return the answer text + citations (links only exist in the rendered DOM,
//      the /async/folwr fragment hydrates them client-side)

const UI_LINES =
  /^(copy|copied(\s.*)?|share|sharing(\s.*)?|good response|bad response|more|sources?|show more|show less|related links|related results|expand|close|feedback|edit(\s.*)?|learn more|privacy policy|terms of service|make a legal removal request|about this response|ai can make mistakes.*|double-check responses?|\d+\s+sites?|here are top web results.*)$/i;
const BARE_DOMAIN = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;
const CHROME_LINES = new Set([
  "copy", "copied", "share", "shared", "sources", "source cards", "show more",
  "show less", "related searches", "related results", "people also ask",
  "about this response", "search labs", "ai mode is experimental", "web results",
  "more results", "top stories", "videos", "images", "see more", "feedback",
  "privacy policy", "terms of service", "0 files"
]);

function isBareDomain(line) {
  return BARE_DOMAIN.test(line);
}

function cleanText(text) {
  const lines = String(text || "")
    .split("\n")
    .map((line) =>
      line
        .replace(/[\u200B-\u200F\u2060\uFEFF\u00AD]/g, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (UI_LINES.test(line) || line === "·" || line === "•" || isBareDomain(line)) continue;
    // Web-result cards are: source name, separator, domain. Keep the title
    // and snippet, not the card chrome.
    if (i + 2 < lines.length && /^[·•]$/.test(lines[i + 1]) && isBareDomain(lines[i + 2])) continue;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function newestTurn() {
  const turns = [...document.querySelectorAll('[data-scope-id="turn"]')];
  return turns.length ? turns[turns.length - 1] : null;
}

function answerHeading(turn) {
  if (!turn) return null;
  return (
    [...turn.querySelectorAll("h3")].find((h) =>
      /AI Mode reply/i.test(h.textContent || "")
    ) || null
  );
}

function answerBody(turn) {
  // The generated answer lives inside data-subtree="aimfl". Do not fall back
  // to the heading's next sibling: on a plain web-results page that sibling is
  // a "10 sites" counter followed by source cards, not an AI answer.
  if (!turn) return null;
  return turn.querySelector('[data-subtree="aimfl"]');
}

function collectSources(root) {
  if (!root) return [];
  const out = [];
  const unwrap = (href) => {
    try {
      const u = new URL(href, location.href);
      if (/(^|\.)google\.com$/.test(u.hostname) && u.pathname === "/url") {
        return u.searchParams.get("q") || u.href;
      }
      return u.href;
    } catch {
      return href;
    }
  };
  const push = (url, title) => {
    if (!url || !/^https?:/i.test(url)) return;
    const sourceTitle = String(title || "").trim();
    if (UI_LINES.test(sourceTitle)) return;
    if (/(?:policies\.google\.com|support\.google\.com\/(?:legal|websearch)|(?:^|\.)google\.com\/aclk)/i.test(url)) return;
    if (out.some((s) => s.url === url)) return;
    out.push({ url, title: sourceTitle.slice(0, 200) });
  };
  for (const a of root.querySelectorAll("a[href]")) {
    push(unwrap(a.href), a.innerText || a.getAttribute("aria-label"));
  }
  for (const el of root.querySelectorAll("[data-url^='http']")) {
    push(unwrap(el.getAttribute("data-url")), el.innerText);
  }
  return out.slice(0, 40);
}

function codeBlocks(turn) {
  if (!turn) return [];
  return Array.from(turn.querySelectorAll('.aiModeUiCodeBlock__Container pre code'))
    .map((code) => {
      const container = code.closest('.aiModeUiCodeBlock__Container');
      const language = container?.querySelector('.GlO4G')?.innerText?.trim() || "";
      const text = String(code.innerText || code.textContent || "")
        .replace(/\r\n?/g, "\n")
        .replace(/\s+$/, "");
      return { language, text };
    })
    .filter((block) => block.text.trim());
}

function answerBlock(turn) {
  const body = answerBody(turn);
  if (!body) return null;
  return (
    body.closest("[data-target-container-id]") ||
    body.closest("[data-sn-op]") ||
    body.closest("div")
  );
}

function isChromeText(text) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  return lines.length > 0 && lines.every((line) => CHROME_LINES.has(line));
}

function looksLikeSourceBlock(text) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return false;
  if (/\bshow all\b/i.test(text) && /\bshow less\b/i.test(text)) return true;
  const dated = lines.filter((line) =>
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2},\s+20\d{2}\b/i.test(
      line
    ) || /^\d+\s+(?:days?|weeks?|months?|years?)\s+ago\b/i.test(line)
  ).length;
  const domains = lines.filter((line) =>
    /(?:https?:\/\/|www\.)|\b[a-z0-9-]+\.(?:com|org|net|io|ai|dev|co)\b/i.test(line)
  ).length;
  return lines.length >= 3 && (dated >= 2 || domains >= 2);
}

function answerBlocks(turn) {
  const first = answerBlock(turn);
  if (!first) return [];
  const target = first.getAttribute("data-target-container-id");
  const blocks = [];
  for (let node = first; node; node = node.nextElementSibling) {
    const nodeTarget = node.getAttribute("data-target-container-id");
    const text = String(node.innerText || node.textContent || "").trim();
    if (blocks.length && target && nodeTarget && nodeTarget !== target) {
      // A related-results card can sit between two answer blocks. Skip it and
      // keep walking; stop only at page chrome or another turn.
      if (text && looksLikeSourceBlock(text)) continue;
      break;
    }
    if (blocks.length && text && isChromeText(text)) break;
    blocks.push(node);
  }
  return blocks;
}

function answerProse(turn) {
  const roots = answerBlocks(turn);
  if (!roots.length) return "";
  const skip = new Set(["BUTTON", "SVG", "STYLE", "SCRIPT", "NOSCRIPT", "PRE", "TEMPLATE"]);
  const block = new Set([
    "DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6",
    "SECTION", "ARTICLE", "BLOCKQUOTE", "TABLE", "TR"
  ]);
  const inline = new Set([
    "A", "ABBR", "B", "BDI", "BDO", "CITE", "CODE", "EM", "I", "LABEL",
    "MARK", "Q", "S", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U"
  ]);
  let out = "";
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.getAttribute?.("aria-hidden") === "true") return;
    if (node.hasAttribute?.("data-suuid")) return;
    if (/display\s*:\s*none/i.test(node.getAttribute?.("style") || "")) return;
    if (skip.has(node.tagName) || node.classList?.contains("aiModeUiCodeBlock__Container")) return;
    const boundary = block.has(node.tagName);
    if (boundary) out += "\n";
    for (const child of node.childNodes) walk(child);
    if (boundary) out += "\n";
    else if (inline.has(node.tagName)) out += " ";
  };
  for (const root of roots) walk(root);
  return cleanText(out);
}

function longestBacktickRun(text) {
  let max = 0;
  for (const match of String(text).matchAll(/`+/g)) max = Math.max(max, match[0].length);
  return max;
}

function answerText(turn) {
  const prose = answerProse(turn);
  const parts = [];
  if (prose) parts.push(prose);
  for (const block of codeBlocks(turn)) {
    const fence = "`".repeat(Math.max(3, longestBacktickRun(block.text) + 1));
    parts.push(`${fence}${block.language}\n${block.text}\n${fence}`);
  }
  return parts.join("\n\n").trim();
}

function looksLikeSourceDump(text, sources) {
  if (!Array.isArray(sources) || sources.length < 3) return false;
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  let hits = 0;
  for (const source of sources) {
    const title = String(source?.title || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (title.length < 12) continue;
    if (lines.some((line) => line.startsWith(title) || title.startsWith(line.slice(0, title.length)))) {
      hits += 1;
    }
  }
  return hits >= 3 && hits >= Math.ceil(sources.length / 2);
}

function interstitial() {
  if (location.pathname.startsWith("/sorry")) return "captcha";
  if (newestTurn()) return null;
  const text = (document.body?.innerText || "").slice(0, 6000);
  if (/before you continue|accept all|reject all/i.test(text)) return "consent";
  if (/unusual traffic/i.test(text)) return "captcha";
  return null;
}

async function extract(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastLen = -1;
  let stable = 0;
  let text = "";

  while (Date.now() < deadline) {
    const blocked = interstitial();
    if (blocked) {
      return { ok: false, blocked: true, reason: blocked, url: location.href };
    }

    const turn = newestTurn();
    const rawText = answerBody(turn)?.innerText || "";
    text = answerText(turn);

    // A web-results page can still render an "AI Mode reply" heading and an
    // aimfl block, but that block contains only a counter such as "10 sites".
    // Fail immediately instead of waiting for it to grow.
    if (/^\s*\d+\s+sites?\s*$/i.test(rawText)) {
      return { ok: false, error: "web results page, not an AI Mode answer", url: location.href };
    }

    const codeNodes = turn
      ? Array.from(turn.querySelectorAll(".aiModeUiCodeBlock__Container pre code"))
      : [];
    const hasCodeContainer = Boolean(turn?.querySelector(".aiModeUiCodeBlock__Container"));
    const codeReady =
      !hasCodeContainer ||
      codeNodes.some((node) => String(node.innerText || node.textContent || "").trim());
    const expectsCode =
      hasCodeContainer ||
      /\b(?:code|html|css|javascript|js|python|function|script|program|snippet)\b/i.test(text);
    const stableNeeded = expectsCode ? 8 : 3;

    if (text.length > 80) {
      if (text.length === lastLen) stable += 1;
      else stable = 0;
      lastLen = text.length;
      if (stable >= stableNeeded && codeReady) break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  const turn = newestTurn();
  const heading = answerHeading(turn);
  const finalText = answerText(turn);
  const sources = collectSources(heading?.parentElement || turn);

  if (!finalText) {
    return { ok: false, error: "no AI Mode answer text found", url: location.href };
  }

  if (looksLikeSourceDump(finalText, sources)) {
    return { ok: false, error: "web results page, not an AI Mode answer", url: location.href };
  }

  return {
    ok: true,
    text: finalText,
    sources,
    query: heading
      ? String(heading.textContent || "")
          .replace(/^AI Mode reply for\s*/i, "")
          .trim()
      : "",
    title: document.title,
    url: location.href
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== "extract") return;
  extract(msg.timeoutMs || 15000)
    .then(reply)
    .catch((err) => reply({ ok: false, error: String(err) }));
  return true; // keep the channel open for the async reply
});
