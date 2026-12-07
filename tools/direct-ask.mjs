// tools/direct-ask.mjs - direct AI Mode client.
//
// Usage:
//   node tools/direct-ask.mjs "What is 12 + 9? Answer in one short sentence."
//   node tools/direct-ask.mjs "..." --json
//   node tools/direct-ask.mjs "..." --pro
//   node tools/direct-ask.mjs --prompt-file prompt.txt --json --no-heading-check
//   node tools/direct-ask.mjs "..." --image-context image-context.json
//   node tools/direct-ask.mjs "..." --follow-up
//
// The bare /async/folif or /async/folwr URL does not work on its own. AI Mode
// requires:
//   1. a Google search page fetched with the dedicated profile's cookies
//   2. short-lived tokens parsed from that page
//   3. a second request to /async/folif (first turn) or /async/folwr (follow-up)
//      with those tokens
//
// The first turn uses /async/folif, matching AI Mode's own initial request. A
// call with --image-context is automatically a follow-up because the browser
// upload that created the context already submitted a first turn. --first-turn
// and --follow-up override that choice explicitly.
//
// --image-context reuses the vsrid/gsessionid pair that the real browser upload
// produced. The search page and follow-up endpoint then carry that image
// context, so later questions do not upload the image again. Creating that
// context still requires one real browser upload; browser-ask.mjs owns that step.
//
// This script needs the dedicated Chrome on 9333 (aimode-chrome or run-chrome.cmd). It does not
// use the answer-capture tab or chrome.debugger; it may briefly open one
// background tab to refresh tokens when the HTTP page lacks them.

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CDP = process.env.AIMODE_CDP || "http://127.0.0.1:9333";
const args = process.argv.slice(2);
const jsonMode = args.includes("--json");
const pro = args.includes("--pro");
const noHeadingCheck = args.includes("--no-heading-check");
const diagnose = args.includes("--diagnose");
const forceBrowserTokens =
  args.includes("--browser-tokens") || process.env.AIMODE_FORCE_BROWSER_TOKENS === "1";
const forceFollowUp = args.includes("--follow-up");
const forceFirstTurn = args.includes("--first-turn");
const DEFAULT_RLZ = process.env.AIMODE_RLZ || "1C1YTUH_enIN1182IN1182";
let promptFile = "";
let imageContextFile = "";
let vsrid = "";
let gsessionid = "";
let help = false;
const positionals = [];

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--") {
    positionals.push(...args.slice(i + 1));
    break;
  }
  if (
    arg === "--json" ||
    arg === "--pro" ||
    arg === "--no-heading-check" ||
    arg === "--diagnose" ||
    arg === "--browser-tokens" ||
    arg === "--follow-up" ||
    arg === "--first-turn"
  ) continue;
  if (arg === "--help" || arg === "-h") {
    help = true;
    continue;
  }
  if (arg === "--prompt-file" || arg.startsWith("--prompt-file=")) {
    const inline = arg.includes("=");
    const value = inline ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!value || (!inline && value.startsWith("-"))) {
      usage("--prompt-file requires a path.");
    }
    if (promptFile) usage("--prompt-file may be supplied only once.");
    promptFile = value;
    continue;
  }
  if (arg === "--image-context" || arg.startsWith("--image-context=")) {
    const inline = arg.includes("=");
    const value = inline ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!value || (!inline && value.startsWith("-"))) {
      usage("--image-context requires a JSON file.");
    }
    if (imageContextFile) usage("--image-context may be supplied only once.");
    imageContextFile = value;
    continue;
  }
  if (arg === "--vsrid" || arg.startsWith("--vsrid=")) {
    const inline = arg.includes("=");
    const value = inline ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!value || (!inline && value.startsWith("-"))) usage("--vsrid requires a value.");
    vsrid = value;
    continue;
  }
  if (arg === "--gsessionid" || arg.startsWith("--gsessionid=")) {
    const inline = arg.includes("=");
    const value = inline ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!value || (!inline && value.startsWith("-"))) usage("--gsessionid requires a value.");
    gsessionid = value;
    continue;
  }
  if (arg.startsWith("-")) usage(`Unknown option: ${arg}`);
  positionals.push(arg);
}

if (help) {
  console.log(
    'Usage: node tools/direct-ask.mjs "question" [--json] [--pro] [--browser-tokens] [--follow-up]\n' +
      "       node tools/direct-ask.mjs --prompt-file <file> [--json] [--pro] [--no-heading-check] [--browser-tokens]\n" +
      '       node tools/direct-ask.mjs "question" --image-context <file> [--json] [--no-heading-check]\n' +
      '       node tools/direct-ask.mjs "question" --vsrid <value> --gsessionid <value> [--json]\n' +
      '       node tools/direct-ask.mjs "question" --first-turn | --follow-up\n' +
      '       node tools/direct-ask.mjs "question" --diagnose\n' +
      "  /async/folif is the first-turn endpoint; /async/folwr is used for follow-ups."
  );
  process.exit(0);
}

if (promptFile && positionals.length) {
  usage("Use either a question argument or --prompt-file, not both.");
}

let query = positionals.join(" ").trim();
if (promptFile) {
  try {
    query = readFileSync(promptFile, "utf8").trim();
  } catch (error) {
    usage(`Could not read prompt file: ${error.message}`);
  }
}

if (!query) {
  usage("No question supplied.");
}

if (imageContextFile) {
  try {
    const context = JSON.parse(readFileSync(imageContextFile, "utf8"));
    vsrid = vsrid || String(context.vsrid || "");
    gsessionid = gsessionid || String(context.gsessionid || "");
  } catch (error) {
    fail(`Could not read the image context: ${error.message}`, {
      hint: "Delete the context file and let browser-ask.mjs create a fresh upload."
    });
  }
}
if (gsessionid && !vsrid) {
  fail("--gsessionid requires --vsrid or an --image-context with a vsrid.");
}
if (forceFollowUp && forceFirstTurn) {
  fail("Use either --follow-up or --first-turn, not both.");
}
// An image context was created by a real browser upload, which already used a
// first turn. Asking through that context is therefore a follow-up. Text-only
// calls start a fresh AI Mode thread and use the first-turn endpoint.
const useFollowUp = forceFollowUp || (!forceFirstTurn && Boolean(vsrid));
const endpointName = useFollowUp ? "folwr" : "folif";

function usage(error) {
  if (jsonMode) {
    console.log(JSON.stringify({ ok: false, error }));
  } else {
    console.error(error);
    console.error('Usage: node tools/direct-ask.mjs "question" [--json] [--pro] [--browser-tokens]');
    console.error("       node tools/direct-ask.mjs --prompt-file <file> [--json] [--pro] [--no-heading-check] [--browser-tokens]");
    console.error('       node tools/direct-ask.mjs "question" --image-context <file> [--json] [--no-heading-check]');
    console.error('       node tools/direct-ask.mjs "question" --vsrid <value> --gsessionid <value> [--json]');
    console.error('       node tools/direct-ask.mjs "question" --diagnose');
  }
  process.exit(1);
}

function fail(error, extra = {}) {
  if (jsonMode) {
    console.log(JSON.stringify({ ok: false, error, ...extra }, null, 2));
  } else {
    console.error(`ERROR: ${error}`);
    if (extra.hint) console.error(`HINT: ${extra.hint}`);
  }
  process.exit(1);
}

const RETRY_WAITS_MS = [4000, 10000, 25000];

function fetchFailureDetail(error) {
  const parts = [String(error?.message || error || "fetch failed")];
  const code = error?.cause?.code || error?.code;
  const cause = error?.cause?.message;
  if (code) parts.push(`[${code}]`);
  if (cause && cause !== error?.message) parts.push(`(${cause})`);
  return parts.join(" ");
}

function retryAfterMs(response) {
  const raw = response.headers.get("retry-after");
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 30000);
  }
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) {
    return Math.min(Math.max(0, date - Date.now()), 30000);
  }
  return 0;
}

// Retry transient throttling and server errors instead of surfacing a 429 as
// "profile blocked" on the first request. The caller still gets the last
// response when every attempt is exhausted.
async function fetchWithRetry(url, init, label) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      lastError = error;
      if (attempt >= RETRY_WAITS_MS.length) throw error;
      const wait = RETRY_WAITS_MS[attempt];
      process.stderr.write(
        `  ${label}: network error, retrying in ${Math.round(wait / 1000)}s ` +
          `(${attempt + 1}/${RETRY_WAITS_MS.length}; ${fetchFailureDetail(error)})...\n`
      );
      await sleep(wait);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt < RETRY_WAITS_MS.length) {
        const wait = Math.max(retryAfterMs(response), RETRY_WAITS_MS[attempt]);
        process.stderr.write(
          `  ${label}: HTTP ${response.status}, retrying in ${Math.round(wait / 1000)}s ` +
            `(${attempt + 1}/${RETRY_WAITS_MS.length})...\n`
        );
        await response.arrayBuffer().catch(() => {});
        await sleep(wait);
        continue;
      }
    }
    return response;
  }
  throw lastError || new Error(`${label} failed.`);
}

function attr(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`${escaped}="([^"]*)"`));
  return match ? match[1] : null;
}

// AI Mode emits several data-elrc variants; its own folif request takes the
// last plain data-elrc on the page.
function lastAttr(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...html.matchAll(new RegExp(`${escaped}="([^"]*)"`, "g"))];
  return matches.length ? matches[matches.length - 1][1] : null;
}

// The first-turn request needs the ved attached to the hidden folif loader.
// Picking the first data-ved on the page returns navigation-tracking values
// instead, and Google rejects those as HTTP 400.
function folifVedFromHtml(html) {
  const tagged = html.match(/<[^>]*\bid="folif_[^"]*"[^>]*>/i);
  const taggedVed = tagged ? attr(tagged[0], "data-ved") : null;
  if (taggedVed) return taggedVed;
  const asyncTagged = html.match(/<[^>]*\bdata-async-folif-xsrf-token="[^"]*"[^>]*>/i);
  return asyncTagged ? attr(asyncTagged[0], "data-ved") : null;
}

function tokensFromSearchHtml(html) {
  return {
    srtst: attr(html, "data-srtst"),
    garc: attr(html, "data-garc"),
    mlro: attr(html, "data-lro-token"),
    mlros: attr(html, "data-lro-signature"),
    ei: attr(html, "data-ei"),
    xsrfFolwr: attr(html, "data-xsrf-folwr-token"),
    xsrfFolif:
      attr(html, "data-async-folif-xsrf-token") || attr(html, "data-xsrf-folif-token"),
    elrc: lastAttr(html, "data-elrc"),
    ved: folifVedFromHtml(html)
  };
}

const FIRST_TURN_TOKENS = ["srtst", "ei", "xsrfFolif", "elrc", "ved"];
const FOLLOW_UP_TOKENS = ["srtst", "garc", "mlro", "mlros", "ei", "xsrfFolwr"];

function requiredTokens(useFollowUp) {
  return useFollowUp ? FOLLOW_UP_TOKENS : FIRST_TURN_TOKENS;
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&middot;/gi, "·")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"');
}

function stripHtml(html) {
  return decodeEntities(
    String(html)
      .replace(/<style[\s\S]*?<\/style>/gi, "\n")
      .replace(/<script[\s\S]*?<\/script>/gi, "\n")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "\n")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(
        /<\/(?:div|p|h[1-6]|li|ul|ol|section|header|footer|article|aside|main|nav|blockquote|pre|figure|figcaption|tr|td|th|table)>/gi,
        "\n"
      )
      .replace(
        /<\/(?:span|mark|u|a|b|strong|i|em|small|sup|sub|code|button|label|time)>/gi,
        " "
      )
      .replace(/<[^>]*>/g, "")
  );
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
    .filter(Boolean)
    .filter(
      (line) =>
        !/^(copy|copied(?:\s.*)?|share|sharing(?:\s.*)?|good response|bad response|more|sources?|show more|show less|related links|related results|\d+\s+sites?|here are top web results.*|expand|close|feedback|edit(?:\s.*)?|learn more|privacy policy|terms of service|shared|0 files|copied to clipboard|failed to copy to clipboard.*|failed to copy|about this response|ai can make mistakes.*|double-check responses?|answers?)$/i.test(
          line
        )
    );

  return lines
    .join("\n")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function plainText(html) {
  return cleanText(stripHtml(html));
}

function decodeCodeEntities(text) {
  // Decode &amp; last: code often contains literal entities such as &lt;.
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&middot;/gi, "·")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "…")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&amp;/gi, "&");
}

function spanInner(html, marker) {
  const start = html.lastIndexOf("<", marker);
  const openEnd = html.indexOf(">", marker);
  if (start < 0 || openEnd < 0) return "";
  let depth = 1;
  const tag = /<\/?span\b[^>]*>/gi;
  tag.lastIndex = openEnd + 1;
  let match;
  while ((match = tag.exec(html))) {
    if (/^<\/span/i.test(match[0])) depth -= 1;
    else depth += 1;
    if (depth === 0) return html.slice(openEnd + 1, match.index);
  }
  return html.slice(openEnd + 1);
}

function divStackAt(html, index) {
  const stack = [];
  const tag = /<\/?div\b[^>]*>/gi;
  let match;
  while ((match = tag.exec(html)) && match.index < index) {
    if (/^<\/div/i.test(match[0])) stack.pop();
    else stack.push({ start: match.index, open: match[0] });
  }
  return stack;
}

function divEnd(html, start) {
  const tag = /<\/?div\b[^>]*>/gi;
  tag.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = tag.exec(html))) {
    if (/^<\/div/i.test(match[0])) {
      depth -= 1;
      if (depth === 0) return match.index + match[0].length;
    } else {
      depth += 1;
    }
  }
  return html.length;
}

function collectSiblingDivs(html, start, limitEnd) {
  const tag = /<\/?div\b[^>]*>/gi;
  tag.lastIndex = start;
  const blocks = [];
  let current = null;
  let depth = 0;
  let match;
  while ((match = tag.exec(html)) && match.index < limitEnd) {
    if (/^<\/div/i.test(match[0])) {
      depth -= 1;
      if (depth === 0 && current) {
        current.end = match.index + match[0].length;
        blocks.push(current);
        current = null;
      }
      if (depth < 0) break;
    } else {
      if (depth === 0) current = { start: match.index, open: match[0], end: null };
      depth += 1;
    }
  }
  if (current) {
    current.end = limitEnd;
    blocks.push(current);
  }
  return blocks;
}

function visibleText(fragment) {
  const source = String(fragment).replace(/<!--[\s\S]*?-->/g, " ");
  const blockTags = new Set([
    "address", "article", "aside", "blockquote", "div", "dl", "dt", "dd", "fieldset",
    "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table",
    "tbody", "td", "tfoot", "th", "thead", "tr", "ul"
  ]);
  const inlineTags = new Set([
    "a", "abbr", "b", "bdi", "bdo", "cite", "code", "em", "i", "label", "mark",
    "q", "s", "small", "span", "strong", "sub", "sup", "time", "u"
  ]);
  const skipTags = new Set(["button", "svg", "style", "script", "noscript", "pre", "template"]);
  const voidTags = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr"
  ]);
  const tag = /<[^>]*>/g;
  let out = "";
  let last = 0;
  let skipTag = "";
  let skipDepth = 0;
  let match;

  while ((match = tag.exec(source))) {
    if (skipDepth === 0 && match.index > last) {
      out += decodeEntities(source.slice(last, match.index));
    }
    const raw = match[0];
    const closing = /^<\//.test(raw);
    const name = (raw.match(/^<\/?\s*([a-zA-Z0-9:-]+)/) || [])[1]?.toLowerCase() || "";
    const selfClosing = /\/>$/.test(raw) || voidTags.has(name);

    if (skipDepth > 0) {
      if (!closing && name === skipTag && !selfClosing) skipDepth += 1;
      else if (closing && name === skipTag) skipDepth -= 1;
      last = tag.lastIndex;
      continue;
    }

    if (closing) {
      if (blockTags.has(name)) out += "\n";
      else if (inlineTags.has(name)) out += " ";
    } else if (name === "br") {
      out += "\n";
    } else {
      if (blockTags.has(name)) out += "\n";
      const hidden =
        /style="[^"]*display\s*:\s*none[^"]*"/i.test(raw) ||
        /\baria-hidden="true"/i.test(raw) ||
        /\bdata-suuid="/i.test(raw);
      const codeContainer = name === "div" && /aiModeUiCodeBlock__Container/i.test(raw);
      if (skipTags.has(name) || hidden || codeContainer) {
        if (!selfClosing) {
          skipTag = name;
          skipDepth = 1;
        }
      }
    }
    last = tag.lastIndex;
  }

  if (skipDepth === 0) out += decodeEntities(source.slice(last));
  return out;
}

function enclosingDiv(html, marker) {
  const start = html.lastIndexOf("<div", marker);
  if (start < 0) return null;
  const openEnd = html.indexOf(">", start);
  if (openEnd < 0) return null;
  let depth = 1;
  const tag = /<\/?div\b[^>]*>/gi;
  tag.lastIndex = openEnd + 1;
  let match;
  while ((match = tag.exec(html))) {
    if (/^<\/div/i.test(match[0])) depth -= 1;
    else depth += 1;
    if (depth === 0) {
      return { start, inner: html.slice(openEnd + 1, match.index) };
    }
  }
  return { start, inner: html.slice(openEnd + 1) };
}

function removeAnswerUi(fragment) {
  return String(fragment)
    .replace(/<button\b[^>]*>[\s\S]*?<\/button>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ");
}

const CHROME_LINE_RE =
  /^(?:related searches|people also ask|sources?|source cards?|share|shared|0 files|copy|copied|good response|bad response|show more|show less|learn more|about this response|search labs|ai mode is experimental|web results|more results|top stories|videos|images|see more|feedback|privacy policy|terms of service|\d+\s+sites?)$/i;

function looksLikeChromeText(text) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every((line) => CHROME_LINE_RE.test(line));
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

function longestBacktickRun(text) {
  let max = 0;
  for (const match of String(text).matchAll(/`+/g)) max = Math.max(max, match[0].length);
  return max;
}

function codeBlockText(block) {
  const pre = block.indexOf("<pre");
  if (pre < 0) return "";
  const code = block.indexOf("<code", pre);
  const close = code >= 0 ? block.indexOf("</code>", code) : -1;
  if (code < 0 || close < 0) return "";
  const openEnd = block.indexOf(">", code);
  if (openEnd < 0) return "";
  const raw = block
    .slice(openEnd + 1, close)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeCodeEntities(raw).replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
}

function extractAnswer(html) {
  // data-subtree="aimfl" marks the opening prose span, not the whole answer.
  // The rest of a multi-section answer is a contiguous run of sibling blocks
  // (data-target-container-id="6" in current Google fragments). Start at the
  // aimfl block and walk those direct siblings until a source/footer block or
  // a different target container. This preserves headings, lists, and prose
  // that the old nearest-div extraction discarded.
  const source = String(html);
  const segments = [];
  const covered = [];

  const proseMarker = /data-subtree="aimfl"/gi;
  let match;
  while ((match = proseMarker.exec(source))) {
    if (covered.some(([start, end]) => match.index >= start && match.index < end)) continue;

    const stack = divStackAt(source, match.index);
    if (!stack.length) {
      const text = cleanText(visibleText(spanInner(source, match.index)));
      if (text) segments.push({ index: match.index, text });
      continue;
    }

    let blockIndex = stack.length - 1;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (attr(stack[i].open, "data-target-container-id")) {
        blockIndex = i;
        break;
      }
    }
    const block = stack[blockIndex];
    const parent = blockIndex > 0 ? stack[blockIndex - 1] : null;
    const baseTarget = attr(block.open, "data-target-container-id");
    const parentEnd = parent ? divEnd(source, parent.start) : divEnd(source, block.start);
    const siblings = collectSiblingDivs(source, block.start, parentEnd);
    const accepted = [];

    for (const sibling of siblings) {
      const target = attr(sibling.open, "data-target-container-id");
      const text = cleanText(visibleText(source.slice(sibling.start, sibling.end)));
      if (accepted.length && baseTarget && target && target !== baseTarget) {
        // A "related results" card can sit between two answer blocks. Skip it
        // and keep walking; stop at real page chrome or another turn instead.
        if (text && looksLikeSourceBlock(text)) continue;
        break;
      }
      if (accepted.length && text && looksLikeChromeText(text)) break;
      if (!text) continue;
      accepted.push({ ...sibling, text });
    }

    if (!accepted.length) {
      const fallback = enclosingDiv(source, match.index);
      const text = cleanText(visibleText(fallback ? fallback.inner : spanInner(source, match.index)));
      if (text) {
        segments.push({ index: fallback?.start ?? match.index, text });
        if (fallback) covered.push([fallback.start, divEnd(source, fallback.start)]);
      }
      continue;
    }

    for (const item of accepted) segments.push({ index: item.start, text: item.text });
    covered.push([accepted[0].start, accepted[accepted.length - 1].end]);
  }

  const codeMarker = /class="[^"]*aiModeUiCodeBlock__Container[^"]*"/gi;
  while ((match = codeMarker.exec(source))) {
    const blockStart = match.index;
    const blockEnd = source.indexOf("</code></pre>", blockStart);
    if (blockEnd < 0) continue;
    const block = source.slice(blockStart, blockEnd + "</code></pre>".length);
    const code = codeBlockText(block);
    if (!code.trim()) continue;
    const language =
      block.slice(0, block.indexOf("<pre")).match(/class="GlO4G"[^>]*>([^<]*)</i)?.[1]?.trim() || "";
    const fence = "`".repeat(Math.max(3, longestBacktickRun(code) + 1));
    segments.push({
      index: blockStart,
      text: `${fence}${language}\n${code}\n${fence}`
    });
  }

  if (!segments.length) return null;
  segments.sort((a, b) => a.index - b.index);
  return segments.map((segment) => segment.text).join("\n\n").trim();
}

function looksLikeExpiredImage(text) {
  return /(?:the\s+)?uploaded file (?:has\s+)?expired|try uploading the file again|you don't have access to (?:it|the file)/i.test(
    String(text || "")
  );
}

function looksLikeWebResults(text) {
  if (/(^|\n)\s*(?:\d+\s+sites?|here are top web results|related results)\b/i.test(text)) {
    return true;
  }
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const sourceCards = lines.filter((line) =>
    /^[^·]{2,80}\s·\s(?:https?:\/\/|www\.)/i.test(line)
  );
  return sourceCards.length >= 2;
}

async function getProfileCookies() {
  let version;
  try {
    version = await (await fetch(`${CDP}/json/version`)).json();
  } catch {
    fail(`Dedicated Chrome is not reachable at ${CDP}.`, {
      hint: "Start it with aimode-chrome (installed by aimode-cli), or run-chrome.cmd from a source clone, then retry."
    });
  }

  if (!version.webSocketDebuggerUrl) {
    fail("Chrome did not expose a browser CDP WebSocket.", {
      hint: "Restart the dedicated Chrome."
    });
  }

  // Talk to the browser target, not a page target: SystemInfo is the only
  // place Chrome exposes the --user-data-dir used by the running process.
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  let sequence = 0;
  const pending = new Map();

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 10000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  ws.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message.id || !pending.has(message.id)) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  };

  ws.onerror = () => {
    for (const waiter of pending.values()) waiter.reject(new Error("CDP WebSocket error"));
    pending.clear();
  };

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    const timer = setTimeout(() => reject(new Error("CDP connection timeout")), 10000);
    ws.addEventListener("open", () => clearTimeout(timer), { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("CDP connection failed"));
    }, { once: true });
  }).catch((error) => fail(error.message));

  let info;
  let cookieResult;
  try {
    info = await send("SystemInfo.getInfo");
    cookieResult = await send("Storage.getCookies");
  } catch (error) {
    ws.close();
    fail(`Could not inspect the dedicated Chrome: ${error.message}`);
  }
  ws.close();

  const profileMatch = String(info?.commandLine || "").match(
    /--user-data-dir=(?:"([^"]+)"|'([^']+)'|(\S+))/i
  );
  const profileDir = (profileMatch?.[1] || profileMatch?.[2] || profileMatch?.[3] || "").replace(
    /[\\/]+$/,
    ""
  );
  if (!profileDir || basename(profileDir).toLowerCase() !== "aimode-profile") {
    fail("Refusing to use this Chrome: it is not running the dedicated aimode-profile.", {
      hint: "Close it and start aimode-chrome (or run-chrome.cmd from a source clone). The direct client must never read everyday-profile cookies."
    });
  }

  const cookies = (cookieResult?.cookies || []).filter((cookie) => {
    const domain = String(cookie.domain || "").replace(/^\./, "").toLowerCase();
    return domain === "google.com" || domain.endsWith(".google.com");
  });
  const names = new Set(cookies.map((cookie) => cookie.name));
  if (!names.has("NID") && !names.has("AEC") && !names.has("SEARCH_SAMESITE")) {
    fail("No usable Google cookies were found in the dedicated profile.", {
      hint: "Open https://www.google.com once in that profile so it can set cookies."
    });
  }

  return {
    cookieHeader: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
    userAgent:
      version["User-Agent"] ||
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
  };
}

async function connectCdp(wsUrl, { timeoutMs = 15000 } = {}) {
  const ws = new WebSocket(wsUrl);
  let sequence = 0;
  const pending = new Map();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  ws.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message.id || !pending.has(message.id)) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  };

  ws.onerror = () => {
    for (const waiter of pending.values()) waiter.reject(new Error("CDP WebSocket error"));
    pending.clear();
  };

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP connection timeout")), 10000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("CDP connection failed"));
    }, { once: true });
  });

  return {
    send,
    close: () => {
      try {
        ws.close();
      } catch {}
    }
  };
}

async function getTokensFromBrowser(searchUrl, required) {
  let version;
  try {
    version = await (await fetch(`${CDP}/json/version`)).json();
  } catch {
    return {
      error: `Dedicated Chrome is not reachable at ${CDP}.`,
      hint: "Start it with aimode-chrome (installed by aimode-cli), or run-chrome.cmd from a source clone, then retry."
    };
  }
  if (!version.webSocketDebuggerUrl) {
    return {
      error: "Chrome did not expose a browser CDP WebSocket.",
      hint: "Restart the dedicated Chrome."
    };
  }

  let browser;
  let page;
  let targetId;
  let lastTitle = "";
  let lastUrl = "";
  try {
    browser = await connectCdp(version.webSocketDebuggerUrl);
    let created;
    try {
      created = await browser.send("Target.createTarget", {
        url: "about:blank",
        background: true
      });
    } catch {
      created = await browser.send("Target.createTarget", { url: "about:blank" });
    }
    targetId = created?.targetId;
    if (!targetId) {
      return {
        error: "Chrome did not create a background tab for the token check.",
        hint: "Retry, or open AI Mode once in the dedicated profile."
      };
    }

    const targets = await (await fetch(`${CDP}/json/list`)).json();
    const target = targets.find((item) => item.id === targetId);
    if (!target?.webSocketDebuggerUrl) {
      return {
        error: "Chrome created a tab but did not expose its debugger endpoint.",
        hint: "Restart the dedicated Chrome."
      };
    }
    page = await connectCdp(target.webSocketDebuggerUrl);
    await page.send("Page.navigate", { url: searchUrl });

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await sleep(400);
      let value;
      try {
        const result = await page.send("Runtime.evaluate", {
          expression: `(() => {
            const attr = (name) => document.querySelector("[" + name + "]")?.getAttribute(name) || null;
            const lastAttr = (name) => {
              const nodes = document.querySelectorAll("[" + name + "]");
              return nodes.length ? nodes[nodes.length - 1].getAttribute(name) || null : null;
            };
            const folif = document.querySelector('[id^="folif_"][data-ved]');
            const values = {
              srtst: attr("data-srtst"),
              garc: attr("data-garc"),
              mlro: attr("data-lro-token"),
              mlros: attr("data-lro-signature"),
              ei: attr("data-ei"),
              xsrfFolwr: attr("data-xsrf-folwr-token"),
              xsrfFolif: attr("data-async-folif-xsrf-token") || attr("data-xsrf-folif-token"),
              elrc: lastAttr("data-elrc"),
              ved: folif?.getAttribute("data-ved") || attr("data-ved")
            };
            return {
              title: document.title || "",
              url: location.href,
              readyState: document.readyState,
              sorry: /\\/sorry\\//.test(location.href) || /unusual traffic/i.test(document.body?.innerText || ""),
              consent: /consent|before you continue/i.test((document.body?.innerText || "").slice(0, 5000)),
              values
            };
          })()`,
          returnByValue: true
        });
        value = result?.result?.value;
      } catch {
        continue;
      }
      if (!value) continue;
      lastTitle = value.title;
      lastUrl = value.url;
      if (value.sorry) {
        return {
          error: "Google returned the /sorry verification page in the background tab.",
          hint: "Open Google in the dedicated Chrome and clear the challenge first."
        };
      }
      if (value.consent) {
        return {
          error: "Google showed a consent page in the background tab.",
          hint: "Accept the consent prompt once in the dedicated Chrome, then retry."
        };
      }
      if (value.values && required.every((name) => value.values[name])) {
        return { tokens: value.values };
      }
    }
    return {
      error: `The background AI Mode tab did not expose ${required.join(", ")} within 25 seconds.`,
      hint: `Last page: ${lastTitle || "(no title)"} ${lastUrl || ""}`.trim()
    };
  } catch (error) {
    return {
      error: `Browser-assisted token fetch failed: ${error.message}`,
      hint: "Open AI Mode once in the dedicated Chrome and retry."
    };
  } finally {
    try {
      if (targetId) await browser?.send("Target.closeTarget", { targetId });
    } catch {}
    try {
      page?.close();
    } catch {}
    try {
      browser?.close();
    } catch {}
  }
}

async function main() {
  const started = Date.now();
  const { cookieHeader, userAgent } = await getProfileCookies();

  const baseHeaders = {
    "accept-language": "en-US,en;q=0.9",
    "cookie": cookieHeader,
    "referer": "https://www.google.com/",
    "user-agent": userAgent
  };

  const imageParams = vsrid
    ? {
        vsrid,
        ...(gsessionid ? { gsessionid } : {}),
        lns_mode: "cvst",
        vit: "img",
        csuir: "1"
      }
    : {};
  const searchParams = {
    q: query,
    udm: "50",
    hl: "en",
    gl: "us",
    aep: "1",
    ntc: "1",
    ...imageParams,
    ...(pro ? { arv: "1" } : {})
  };
  const searchUrl = `https://www.google.com/search?${new URLSearchParams(searchParams)}`;

  let searchResponse;
  let searchHtml;
  try {
    searchResponse = await fetchWithRetry(
      searchUrl,
      {
        headers: {
          ...baseHeaders,
          "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "sec-fetch-dest": "document",
          "sec-fetch-mode": "navigate",
          "sec-fetch-site": "none",
          "upgrade-insecure-requests": "1"
        },
        redirect: "follow"
      },
      "search page"
    );
    searchHtml = await searchResponse.text();
  } catch (error) {
    fail(`Search-page request failed: ${fetchFailureDetail(error)}`, {
      hint:
        "The request did not reach Google AI Mode. Open the dedicated Chrome window, " +
        "go to https://www.google.com, sign in, and clear any consent or identity check. " +
        "If Google loads normally there, check VPN/proxy/DNS/TLS for the terminal, then retry with aimode-chrome."
    });
  }

  if (searchResponse.status === 200 && /\/sorry\//.test(searchResponse.url)) {
    fail("Google returned the /sorry verification page.", {
      hint: "Open Google in the dedicated Chrome and clear the challenge first."
    });
  }

  if (diagnose) {
    const titleMatch = searchHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const visible = stripHtml(searchHtml).replace(/\s+/g, " ").trim();
    const markers = tokensFromSearchHtml(searchHtml);
    console.log(
      JSON.stringify(
        {
          ok: searchResponse.status === 200,
          diagnose: true,
          endpoint: endpointName,
          status: searchResponse.status,
          finalUrl: searchResponse.url,
          contentType: searchResponse.headers.get("content-type"),
          bytes: searchHtml.length,
          title: decodeEntities(titleMatch?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 300),
          markers: Object.fromEntries(
            Object.entries(markers).map(([name, value]) => [name, Boolean(value)])
          ),
          required: requiredTokens(useFollowUp),
          consent: /consent|before you continue/i.test(searchHtml),
          sorry:
            /\/sorry\//.test(searchResponse.url) ||
            /unusual traffic/i.test(visible.slice(0, 5000)),
          signIn: /\bsign in\b/i.test(visible.slice(0, 5000)),
          aiMode: /AI Mode|aimfl|udm=50/i.test(searchHtml),
          scriptCount: (searchHtml.match(/<script\b/gi) || []).length,
          textSample: visible.slice(0, 500)
        },
        null,
        2
      )
    );
    await sleep(50);
    return;
  }

  let tokens = {};
  let missing = [];
  let browserAssist = false;
  const required = requiredTokens(useFollowUp);

  if (searchResponse.status === 200) {
    tokens = tokensFromSearchHtml(searchHtml);
    missing = required.filter((name) => !tokens[name]);

    // Google sometimes serves the plain HTTP search page as a JavaScript shell
    // with no AI Mode tokens. A real background tab renders the same URL and
    // exposes them, so use that instead of failing the whole request.
    if (missing.length || forceBrowserTokens) {
      const assisted = await getTokensFromBrowser(searchUrl, required);
      if (!assisted.error && assisted.tokens) {
        Object.assign(tokens, assisted.tokens);
        browserAssist = true;
        missing = required.filter((name) => !tokens[name]);
      } else if (assisted.error) {
        fail(`AI Mode ${endpointName} tokens are missing from the search page: ${missing.join(", ") || "forced browser check"}. ${assisted.error}`, {
          hint: assisted.hint
        });
      }
    }
  } else {
    // A plain HTTP search page can be blocked (403) or throttled (429) while
    // the signed-in browser tab still has a valid session. Try the real tab
    // before giving up, since that is the profile the user can repair.
    const assisted = await getTokensFromBrowser(searchUrl, required);
    if (assisted.error || !assisted.tokens) {
      const detail = assisted.error
        ? `${assisted.error}${assisted.hint ? ` ${assisted.hint}` : ""}`
        : "the background tab returned no tokens";
      const prefix =
        searchResponse.status === 429
          ? "Google rate-limited the search request (HTTP 429) after retries"
          : searchResponse.status === 403
            ? "Search page returned HTTP 403 after retries"
            : `Search page returned HTTP ${searchResponse.status} after retries`;
      fail(`${prefix}, and the browser fallback failed: ${detail}`, {
        hint:
          "Wait a few minutes, then open https://www.google.com in the dedicated Chrome " +
          "profile and complete any verification."
      });
    }
    Object.assign(tokens, assisted.tokens);
    browserAssist = true;
    missing = required.filter((name) => !tokens[name]);
  }

  if (missing.length) {
    fail(`AI Mode ${endpointName} tokens are missing from the search page: ${missing.join(", ")}.`, {
      hint: "Google may have changed the page, shown consent, or blocked the profile."
    });
  }

  const answerUrl = new URL(`https://www.google.com/async/${endpointName}`);
  answerUrl.searchParams.set("srtst", tokens.srtst);
  if (useFollowUp) {
    answerUrl.searchParams.set("garc", tokens.garc);
    answerUrl.searchParams.set("mlro", tokens.mlro);
    answerUrl.searchParams.set("mlros", tokens.mlros);
    answerUrl.searchParams.set("ei", tokens.ei);
    answerUrl.searchParams.set("q", query);
    answerUrl.searchParams.set("yv", "3");
    answerUrl.searchParams.set("aep", "1");
    answerUrl.searchParams.set("gl", "us");
    answerUrl.searchParams.set("hl", "en");
    answerUrl.searchParams.set("udm", "50");
    answerUrl.searchParams.set("stkp", "0");
    answerUrl.searchParams.set("cs", "0");
    for (const [name, value] of Object.entries(imageParams)) {
      answerUrl.searchParams.set(name, value);
    }
    answerUrl.searchParams.set("async", `_fmt:adl,_xsrf:${tokens.xsrfFolwr}`);
  } else {
    // Mirror the request AI Mode's own page builds for its first answer. The
    // elrc and ved values are tied to this search page and query; reusing them
    // for another prompt is rejected with HTTP 400.
    answerUrl.searchParams.set("ei", tokens.ei);
    answerUrl.searchParams.set("yv", "3");
    answerUrl.searchParams.set("amc", "1");
    answerUrl.searchParams.set("rlz", DEFAULT_RLZ);
    answerUrl.searchParams.set("sourceid", "chrome");
    answerUrl.searchParams.set("udm", "50");
    answerUrl.searchParams.set("stkp", "0");
    answerUrl.searchParams.set("cs", "0");
    answerUrl.searchParams.set("csuir", "0");
    answerUrl.searchParams.set("elrc", tokens.elrc);
    answerUrl.searchParams.set("q", query);
    answerUrl.searchParams.set("ved", tokens.ved);
    for (const [name, value] of Object.entries(imageParams)) {
      answerUrl.searchParams.set(name, value);
    }
    answerUrl.searchParams.set("async", `_fmt:adl,_xsrf:${tokens.xsrfFolif}`);
  }
  if (pro) answerUrl.searchParams.set("arv", "1");

  let answerResponse;
  let answerHtml;
  try {
    answerResponse = await fetchWithRetry(
      answerUrl,
      {
        headers: {
          ...baseHeaders,
          "accept": "*/*",
          "sec-fetch-dest": "empty",
          "sec-fetch-mode": "cors",
          "sec-fetch-site": "same-origin"
        },
        redirect: "follow"
      },
      `${endpointName} answer request`
    );
    answerHtml = await answerResponse.text();
  } catch (error) {
    fail(`${endpointName} answer request failed: ${error.message}`);
  }

  if (process.env.AIMODE_DUMP_HTML) {
    try {
      await writeFile(process.env.AIMODE_DUMP_HTML, answerHtml, "utf8");
    } catch (error) {
      fail(`Could not write AIMODE_DUMP_HTML: ${error.message}`);
    }
  }

  if (answerResponse.status === 400) {
    fail(`${endpointName} returned HTTP 400 (missing/expired cookies or tokens).`, {
      hint:
        endpointName === "folif"
          ? "The first-turn tokens are tied to the search page and query. Retry, or reload AI Mode in the dedicated profile."
          : "Retry once; if it persists, reload Google in the dedicated profile."
    });
  }
  if (answerResponse.status === 429) {
    fail("Google rate-limited the answer request (HTTP 429) after retries.", {
      hint:
        "Wait 1-5 minutes, then retry. If it keeps happening, open https://www.google.com " +
        "in the dedicated Chrome profile and complete any verification."
    });
  }
  if (answerResponse.status === 403) {
    fail("Google returned HTTP 403 for the answer request.", {
      hint:
        "Open https://www.google.com in the dedicated Chrome profile, clear any consent or " +
        "/sorry challenge, then retry."
    });
  }
  if (answerResponse.status === 404) {
    fail(`${endpointName} returned HTTP 404 (token flow changed or request incomplete).`);
  }
  if (answerResponse.status !== 200) {
    fail(`${endpointName} returned HTTP ${answerResponse.status}.`);
  }
  if (/\/sorry\//.test(answerResponse.url) || /unusual traffic/i.test(answerHtml.slice(0, 5000))) {
    fail("Google blocked the answer request with a verification page.", {
      hint: "Open Google in the dedicated Chrome and complete the challenge."
    });
  }

  const headingMatch = answerHtml.match(/AI Mode reply for\s+([\s\S]*?)<\/h3>/i);
  if (!headingMatch && !noHeadingCheck) {
    fail("No AI Mode answer heading was found.", {
      hint: "The tokens may be stale, or Google changed its response format."
    });
  }

  const heading = headingMatch ? plainText(headingMatch[1]) : "";
  const normalize = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();
  const expected = normalize(query).replace(/[.?!]+$/, "");
  const actual = normalize(heading).replace(/[.?!]+$/, "");
  const prefix = expected.slice(0, 80);
  const sameQuestion =
    actual.includes(expected) ||
    expected.includes(actual) ||
    (prefix && actual.startsWith(prefix)) ||
    (actual.length >= 40 && expected.startsWith(actual));
  if (!noHeadingCheck && expected && actual && !sameQuestion) {
    fail("The endpoint returned a different question's answer (stale tokens).", {
      hint: "Retry, or reload Google in the dedicated profile to get fresh tokens."
    });
  }

  const extraction = "aimfl-siblings";
  const answer = extractAnswer(answerHtml);
  if (!answer) {
    fail("The endpoint returned web results instead of an AI Mode answer.", {
      hint: "The browser capture path can render and extract the answer instead."
    });
  }

  if (looksLikeExpiredImage(answer)) {
    fail("The image context expired or was rejected by AI Mode.", {
      hint: "Delete the image context; the browser upload will refresh it."
    });
  }

  if (looksLikeWebResults(answer)) {
    fail("The endpoint returned a web-results list instead of an AI answer.", {
      hint: "The browser capture path can render and extract the answer instead."
    });
  }

  if (jsonMode) {
    console.log(JSON.stringify({
      ok: true,
      q: query,
      heading,
      headingCheck: !noHeadingCheck,
      answer,
      extraction,
      source: "google-ai-mode",
      tokenSource: browserAssist ? "browser-tab" : "http",
      imageContext: Boolean(vsrid),
      endpoint: endpointName,
      via: `direct:/async/${endpointName}`,
      ms: Date.now() - started
    }, null, 2));
  } else {
    console.log(`Q: ${query}`);
    console.log(`A: ${answer}`);
    console.log(`\nDirect endpoint OK (${Date.now() - started} ms)`);
  }

  // Give fetch keep-alive sockets a moment to drain before the process exits.
  await sleep(50);
}

main().catch((error) => fail(error.stack || String(error)));
