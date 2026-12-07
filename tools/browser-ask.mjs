// tools/browser-ask.mjs - upload images to Google AI Mode once, then reuse the
// resulting vsrid/gsessionid with direct /async/folwr follow-ups.
//
// AI Mode registers uploads through its real browser composer, and that browser
// answer is the thread's first turn. Later questions for the same image use
// direct-ask.mjs with --follow-up, so the image is not uploaded again and the
// composer is not driven for every step. If the direct context expires, this
// client deletes it and falls back to a fresh browser upload.
//
// Usage:
//   node tools/browser-ask.mjs --prompt-file prompt.txt --image shot.png --json
//   node tools/browser-ask.mjs "what is in this screenshot?" --image shot.png
//
// Environment:
//   AIMODE_CDP          default http://127.0.0.1:9333
//   AIMODE_DIRECT_ASK   override the direct-ask.mjs path
//   AIMODE_IMAGE_CONTEXT override the context cache directory

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const CDP = (process.env.AIMODE_CDP || "http://127.0.0.1:9333").replace(/\/+$/, "");
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DIRECT_ASK = process.env.AIMODE_DIRECT_ASK
  ? resolve(process.env.AIMODE_DIRECT_ASK)
  : join(SCRIPT_DIR, "direct-ask.mjs");
const CONTEXT_DIR = process.env.AIMODE_IMAGE_CONTEXT
  ? resolve(process.env.AIMODE_IMAGE_CONTEXT)
  : join(tmpdir(), "aimode-bridge-image-context");
const execFileAsync = promisify(execFile);
const IMAGE_EXT = new Set([
  ".avif", ".bmp", ".gif", ".heic", ".heif", ".jpeg", ".jpg",
  ".png", ".tif", ".tiff", ".webp"
]);
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGES = 6;
const MAX_PROMPT = 8192;
const VERSION = "1.2.1";

function clip(value, limit) {
  const text = String(value || "");
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}\u2026` : text;
}

function fail(error, hint = "", exitCode = 2) {
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ ok: false, error: String(error), hint: String(hint || "") }, null, 2));
  } else {
    console.error(`error: ${error}${hint ? `\n${hint}` : ""}`);
  }
  process.exitCode = exitCode;
}

function usage() {
  return `browser-ask ${VERSION} - upload images to AI Mode through Chrome

Usage:
  node tools/browser-ask.mjs "question" --image <path> [--image <path> ...]
  node tools/browser-ask.mjs --prompt-file <path> --image <path> --json

Options:
  --image <path>       Image to attach (repeatable, up to ${MAX_IMAGES})
  --prompt-file <path> Read the prompt from a UTF-8 file
  --prompt <text>      Prompt text (alternative to a positional prompt)
  --context <path>     Override the per-image upload-context cache file
  --json               Print one JSON result
  --timeout <ms>       Answer timeout (default 180000)
  --pro                Accepted for compatibility; AI Mode Pro is selected in Chrome
  --help               Show this help
  --version            Show the version

The dedicated Chrome must be running with --remote-debugging-port=9333
(aimode-chrome or run-chrome.cmd). The first use of an image performs the real browser upload
and first answer; later prompts reuse its vsrid/gsessionid through direct-ask.mjs
as `/async/folwr` follow-ups. Stale context is discarded and re-uploaded
automatically.`;
}

function parseArgs(argv) {
  const out = {
    prompt: "",
    promptFile: "",
    images: [],
    context: "",
    json: false,
    timeout: 180000,
    help: false,
    version: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--version" || arg === "-v") out.version = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--pro") continue;
    else if (arg === "--no-heading-check") continue;
    else if (arg === "--image" || arg.startsWith("--image=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) throw new Error("--image requires a path.");
      out.images.push(value);
    } else if (arg === "--context" || arg.startsWith("--context=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) throw new Error("--context requires a path.");
      out.context = value;
    } else if (arg === "--prompt-file" || arg.startsWith("--prompt-file=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) throw new Error("--prompt-file requires a path.");
      out.promptFile = value;
    } else if (arg === "--prompt" || arg.startsWith("--prompt=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!value) throw new Error("--prompt requires text.");
      out.prompt = out.prompt ? `${out.prompt} ${value}` : value;
    } else if (arg === "--timeout" || arg.startsWith("--timeout=")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 5000 || parsed > 900000) {
        throw new Error("--timeout must be between 5000 and 900000 ms.");
      }
      out.timeout = parsed;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      out.prompt = out.prompt ? `${out.prompt} ${arg}` : arg;
    }
  }
  if (out.help || out.version) return out;
  if (out.promptFile) out.prompt = "";
  if (!out.promptFile && !out.prompt.trim()) throw new Error("A prompt is required.");
  if (!out.images.length) throw new Error("At least one --image is required.");
  if (out.images.length > MAX_IMAGES) throw new Error(`Attach at most ${MAX_IMAGES} images.`);
  return out;
}

async function connect(wsUrl, { timeoutMs = 20000 } = {}) {
  const ws = new WebSocket(wsUrl);
  let sequence = 0;
  const pending = new Map();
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
    if (message.error) waiter.reject(new Error(`CDP ${waiter.method}: ${JSON.stringify(message.error)}`));
    else waiter.resolve(message.result);
  };
  ws.onerror = () => {
    for (const waiter of pending.values()) waiter.reject(new Error("CDP WebSocket error"));
    pending.clear();
  };
  await new Promise((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error("CDP connection timeout")), timeoutMs);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolveOpen();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        rejectOpen(new Error("CDP connection failed"));
      },
      { once: true }
    );
  });
  const send = (method, params = {}, commandTimeout = 30000) =>
    new Promise((resolveSend, rejectSend) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        if (pending.delete(id)) rejectSend(new Error(`CDP timeout: ${method}`));
      }, commandTimeout);
      pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolveSend(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          rejectSend(error);
        }
      });
      ws.send(JSON.stringify({ id, method, params }));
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

async function verifyImage(value) {
  const candidate = resolve(value);
  let info;
  try {
    info = await lstat(candidate);
  } catch (error) {
    throw new Error(`Image not found: ${value}\n${error.message}`);
  }
  if (info.isSymbolicLink()) throw new Error(`Refusing to upload a symbolic link: ${value}`);
  if (!info.isFile()) throw new Error(`Not a regular file: ${value}`);
  if (!IMAGE_EXT.has(extname(candidate).toLowerCase())) {
    throw new Error(`Unsupported image type: ${value}\nUse png, jpg, jpeg, webp, gif, bmp, avif, heic, heif, tif, or tiff.`);
  }
  if (info.size > MAX_IMAGE_BYTES) {
    throw new Error(`${basename(candidate)} is ${(info.size / 1024 / 1024).toFixed(1)} MB; the limit is 20 MB.`);
  }
  return await realpath(candidate);
}

async function imageFingerprint(imagePaths) {
  // Key the upload context by bytes, not by path: the hub may stage the same
  // image under a new temporary name for every job and still reuse one upload.
  const hash = createHash("sha256");
  for (const imagePath of imagePaths) {
    hash.update("image\0");
    for await (const chunk of createReadStream(imagePath)) hash.update(chunk);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function defaultContextPath(fingerprint) {
  return join(CONTEXT_DIR, `${fingerprint}.json`);
}

async function loadImageContext(contextPath, fingerprint) {
  let data;
  try {
    data = JSON.parse(await readFile(contextPath, "utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data.vsrid !== "string" || !data.vsrid) return null;
  if (data.imageHash && data.imageHash !== fingerprint) return null;
  return data;
}

async function saveImageContext(contextPath, data) {
  await mkdir(dirname(contextPath), { recursive: true });
  await writeFile(contextPath, JSON.stringify(data, null, 2), {
    encoding: "utf8",
    mode: 0o600
  });
}

function contextFromUrl(url) {
  try {
    const parsed = new URL(url);
    const vsrid = parsed.searchParams.get("vsrid") || "";
    const gsessionid = parsed.searchParams.get("gsessionid") || "";
    if (!vsrid) return null;
    return { vsrid, gsessionid };
  } catch {
    return null;
  }
}

async function askDirectImageContext(contextPath, prompt, timeoutMs) {
  const result = await execFileAsync(
    process.execPath,
    [
      DIRECT_ASK,
      "--image-context",
      contextPath,
      "--follow-up",
      "--json",
      "--no-heading-check",
      "--",
      prompt
    ],
    {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true
    }
  );
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("The direct image client returned invalid JSON.");
  }
  if (!parsed?.ok || typeof parsed.answer !== "string" || !parsed.answer.trim()) {
    throw new Error(parsed?.error || "The direct image client returned no answer.");
  }
  return parsed;
}

async function evaluate(page, expression) {
  const result = await page.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result?.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "page evaluation failed");
  }
  return result?.result?.value;
}

const PAGE_EXTRACTOR = `(() => {
  const clean = (value) => {
    const lines = String(value || "")
      .split("\\n")
      .map((line) => line.replace(/[\\u200B-\\u200F\\u2060\\uFEFF\\u00AD]/g, "").replace(/\\s+/g, " ").trim())
      .filter(Boolean)
      .filter((line) => !/^(copy|copied(?:\\s.*)?|share|shared|sources?|show more|show less|related searches|related results|people also ask|videos|images|see more|feedback|privacy policy|terms of service|\\d+\\s+sites?|0 files|good response|bad response|about this response|ai mode is experimental)$/i.test(line));
    return lines.join("\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
  };
  const turns = [...document.querySelectorAll('[data-scope-id="turn"]')];
  const turn = turns[turns.length - 1] || null;
  const body = turn?.querySelector('[data-subtree="aimfl"]') || null;
  const target = body?.closest("[data-target-container-id]") || body?.parentElement || body;
  const prose = clean(target?.innerText || "");
  const codes = [...(turn?.querySelectorAll(".aiModeUiCodeBlock__Container pre code") || [])].map((node) => {
    const container = node.closest(".aiModeUiCodeBlock__Container");
    const language = container?.querySelector(".GlO4G")?.innerText?.trim() || "";
    const text = String(node.innerText || node.textContent || "").replace(/\\r\\n?/g, "\\n").replace(/\\s+$/, "");
    if (!text.trim()) return "";
    const fence = "\\\`\\\`\\\`";
    return fence + language + "\\n" + text + "\\n" + fence;
  }).filter(Boolean);
  const text = [prose, ...codes].filter(Boolean).join("\\n\\n").trim();
  const stop = [...document.querySelectorAll("button")].some((el) => /stop|cancel/i.test(el.getAttribute("aria-label") || ""));
  const blocked = /\\/sorry/.test(location.pathname) || /unusual traffic|before you continue/i.test((document.body?.innerText || "").slice(0, 4000));
  return {
    text,
    turns: turns.length,
    stop,
    blocked,
    url: location.href,
    title: document.title,
    hasBody: !!body
  };
})()`;

async function openPage(browser) {
  const created = await browser.send("Target.createTarget", {
    url: "about:blank",
    background: true
  });
  const targetId = created?.targetId;
  if (!targetId) throw new Error("Chrome did not create a background tab.");
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  const target = targets.find((item) => item.id === targetId);
  if (!target?.webSocketDebuggerUrl) {
    throw new Error("Chrome did not expose a debugger endpoint for the image tab.");
  }
  const page = await connect(target.webSocketDebuggerUrl);
  await page.send("Page.enable");
  await page.send("DOM.enable");
  await page.send("Runtime.enable");
  await page.send("Page.navigate", {
    url: "https://www.google.com/search?udm=50&hl=en&gl=us&aep=1&ntc=1"
  });
  return { targetId, page };
}

async function waitForComposer(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(400);
    try {
      last = await evaluate(page, `(() => {
        const textarea = [...document.querySelectorAll('textarea[aria-label="Ask anything"]')].find((el) => el.offsetParent !== null);
        const add = [...document.querySelectorAll('button')].find((el) => /Add files, tools/i.test(el.getAttribute("aria-label") || "") && el.offsetParent !== null);
        const body = (document.body?.innerText || "").slice(0, 3000);
        return {
          href: location.href,
          title: document.title,
          textarea: !!textarea,
          add: !!add,
          blocked: /\\/sorry/.test(location.pathname) || /unusual traffic|before you continue/i.test(body),
          consent: /before you continue|accept all|reject all/i.test(body)
        };
      })()`);
    } catch {
      continue;
    }
    if (last?.blocked) {
      throw new Error("Google showed the /sorry verification page in the image tab.", "Open Google in the dedicated Chrome and clear the challenge, then retry.");
    }
    if (last?.consent) {
      throw new Error("Google showed a consent page in the image tab.", "Accept the consent prompt once in the dedicated Chrome, then retry.");
    }
    if (last?.textarea && last?.add) return last;
  }
  throw new Error(
    `AI Mode's image composer did not load within ${Math.round(timeoutMs / 1000)} seconds.`,
    `Last page: ${last?.title || "(no title)"} ${last?.href || ""}`.trim()
  );
}

async function attachmentState(page, wanted, baselinePreviews = 0, names = []) {
  return evaluate(page, `(() => {
    const names = ${JSON.stringify(names)};
    const isVisible = (el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const images = [...document.querySelectorAll('img')].filter((el) => {
      const src = String(el.currentSrc || el.src || "");
      return /^data:image\\//.test(src) && el.naturalWidth > 2 && isVisible(el);
    });
    const named = new Set();
    for (const el of document.querySelectorAll("[aria-label]")) {
      const label = el.getAttribute("aria-label") || "";
      if (names.includes(label) && isVisible(el)) named.add(label);
    }
    const uploadLabels = [...document.querySelectorAll("[aria-label]")].filter((el) => {
      return /uploading|processing/i.test(el.getAttribute("aria-label") || "") && isVisible(el);
    });
    const text = (document.body?.innerText || "").slice(0, 3000);
    return {
      previews: images.length,
      baseline: ${Number(baselinePreviews)},
      added: Math.max(0, images.length - ${Number(baselinePreviews)}),
      namedPreviews: named.size,
      wanted: ${Number(wanted)},
      // Google shows the preview immediately, but keeps a visible "Uploading
      // file" indicator until the image is actually registered. Sending during
      // that window produces "you forgot to attach the screenshot".
      uploading: uploadLabels.length > 0,
      uploadLabels: uploadLabels.map((el) => el.getAttribute("aria-label") || "").slice(0, 4),
      blocked: /\\/sorry/.test(location.pathname) || /unusual traffic/i.test(text),
      error: /could not upload|upload failed|file is too large|unsupported/i.test(text)
    };
  })()`);
}

function attachmentReady(state) {
  return Boolean(
    state &&
    (state.namedPreviews >= state.wanted || state.added >= state.wanted) &&
    !state.uploading
  );
}

async function attachImagesViaDragAndDrop(page, imagePaths) {
  const names = imagePaths.map((item) => basename(item));
  const baseline = await attachmentState(page, 0, 0, names);
  const rect = await evaluate(page, `(() => {
    const textarea = [...document.querySelectorAll('textarea[aria-label="Ask anything"]')].find((el) => el.offsetParent !== null);
    if (!textarea) return null;
    const box = textarea.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  if (!rect) throw new Error("AI Mode's prompt box was not available for the image drop.");

  // The attachment menu is A/B tested and sometimes exposes no file input at
  // all. A real drag-and-drop uses the composer's native file path and works
  // regardless of whether that menu shows an image option.
  const data = { items: [], files: imagePaths, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await page.send("Input.dispatchDragEvent", { type, x: rect.x, y: rect.y, data });
    await sleep(300);
  }

  const deadline = Date.now() + 120000;
  let state = null;
  while (Date.now() < deadline) {
    await sleep(400);
    state = await attachmentState(page, imagePaths.length, baseline?.previews || 0, names);
    if (state?.blocked) {
      throw new Error("Google blocked the image upload with a verification page.", "Clear the challenge in the dedicated Chrome, then retry.");
    }
    if (state?.error) throw new Error("AI Mode rejected the image upload.");
    if (attachmentReady(state)) return state;
  }
  return state;
}

async function attachImagesViaMenu(page, imagePaths) {
  const names = imagePaths.map((item) => basename(item));
  const baseline = await attachmentState(page, 0, 0, names);
  const opened = await evaluate(page, `(() => {
    const add = [...document.querySelectorAll('button')].find((el) => /Add files, tools/i.test(el.getAttribute("aria-label") || "") && el.offsetParent !== null);
    if (!add) return false;
    add.click();
    return true;
  })()`);
  if (!opened) throw new Error("Could not open AI Mode's attachment menu.");
  await sleep(700);

  const doc = await page.send("DOM.getDocument", { depth: 0 });
  let query = await page.send("DOM.querySelector", {
    nodeId: doc.root.nodeId,
    selector: 'input[type=file][accept*="image"]'
  });
  if (!query?.nodeId) {
    await sleep(500);
    query = await page.send("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector: 'input[type=file][accept*="image"]'
    });
  }
  if (!query?.nodeId) return null;
  await page.send("DOM.setFileInputFiles", {
    nodeId: query.nodeId,
    files: imagePaths
  });

  const deadline = Date.now() + 120000;
  let state = null;
  while (Date.now() < deadline) {
    await sleep(500);
    state = await attachmentState(page, imagePaths.length, baseline?.previews || 0, names);
    if (state?.blocked) {
      throw new Error("Google blocked the image upload with a verification page.", "Clear the challenge in the dedicated Chrome, then retry.");
    }
    if (state?.error) throw new Error("AI Mode rejected the image upload.");
    if (attachmentReady(state)) return state;
  }
  return state;
}

async function attachImages(page, imagePaths) {
  const dragged = await attachImagesViaDragAndDrop(page, imagePaths);
  if (attachmentReady(dragged)) return;
  if (dragged?.added > 0 || dragged?.namedPreviews > 0) {
    if (dragged.added < imagePaths.length && dragged.namedPreviews < imagePaths.length) {
      throw new Error("AI Mode accepted only some of the attached images.");
    }
    throw new Error(
      "AI Mode uploaded a preview but did not finish registering the image.",
      "Retry the request; the upload indicator remained active."
    );
  }

  // Older/desktop variants keep a hidden file input behind the attachment
  // menu. Use it only when the native drop path produced no preview.
  const menuState = await attachImagesViaMenu(page, imagePaths);
  if (!menuState) {
    throw new Error(
      "AI Mode did not expose an image attachment path.",
      "The composer's file menu may be A/B tested. Retry once; the native drop path usually succeeds."
    );
  }
  if (attachmentReady(menuState)) return;
  throw new Error(
    "AI Mode did not finish uploading the image.",
    "Retry the request; the upload indicator remained active."
  );
}

async function typePrompt(page, prompt) {
  if (prompt.length > MAX_PROMPT) {
    throw new Error(
      `The image prompt is ${prompt.length} characters; AI Mode's composer accepts ${MAX_PROMPT}.`,
      "Shorten the request or use fewer attachments."
    );
  }
  const focused = await evaluate(page, `(() => {
    const textarea = [...document.querySelectorAll('textarea[aria-label="Ask anything"]')].find((el) => el.offsetParent !== null);
    if (!textarea) return false;
    textarea.focus();
    return true;
  })()`);
  if (!focused) throw new Error("AI Mode's prompt box was not available.");
  await page.send("Input.insertText", { text: prompt });
  await sleep(500);
  const state = await evaluate(page, `(() => {
    const textarea = [...document.querySelectorAll('textarea[aria-label="Ask anything"]')].find((el) => el.offsetParent !== null);
    const send = [...document.querySelectorAll('button[aria-label="Send"]')].find((el) => !el.disabled && el.offsetParent !== null);
    return {
      length: textarea?.value.length || 0,
      value: textarea?.value || "",
      send: !!send
    };
  })()`);
  if (state.length !== prompt.length || state.value !== prompt) {
    // Chrome enforces the textarea's maxlength during Input.insertText. Try a
    // direct native setter as a last resort for prompts just over the limit.
    const forced = await evaluate(page, `(() => {
      const textarea = [...document.querySelectorAll('textarea[aria-label="Ask anything"]')].find((el) => el.offsetParent !== null);
      if (!textarea) return null;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, ${JSON.stringify(prompt)});
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
      return { length: textarea.value.length, value: textarea.value };
    })()`);
    if (!forced || forced.length !== prompt.length || forced.value !== prompt) {
      throw new Error(
        `AI Mode accepted only ${state.length} of ${prompt.length} prompt characters.`,
        "Shorten the request or lower --max-prompt-chars."
      );
    }
  }
}

async function waitForSend(page, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await evaluate(page, `(() => {
      const buttons = [...document.querySelectorAll('button[aria-label="Send"]')];
      const send = buttons.find((el) => !el.disabled && el.offsetParent !== null);
      return {
        ready: !!send,
        values: buttons.map((el) => ({ disabled: el.disabled, visible: el.offsetParent !== null }))
      };
    })()`);
    if (last?.ready) return last;
    await sleep(400);
  }
  throw new Error(
    "AI Mode's Send button did not become available after the image upload.",
    `Send buttons: ${JSON.stringify(last?.values || [])}`
  );
}

async function waitForAnswer(page, baselineTurns, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastText = "";
  let stable = 0;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(700);
    try {
      last = await evaluate(page, PAGE_EXTRACTOR);
    } catch {
      continue;
    }
    if (last?.blocked) {
      throw new Error("Google showed a verification page while reading the image answer.", "Clear the challenge in the dedicated Chrome, then retry.");
    }
    if (last?.turns > baselineTurns && last.text) {
      if (last.text === lastText) stable += 1;
      else {
        stable = 0;
        lastText = last.text;
      }
      // The Stop button is A/B tested and can linger after the answer is
      // complete. Wait for a clean stop when it clears, but do not hang for
      // minutes if it never does: stable text is the stronger signal.
      if (stable >= (last.stop ? 6 : 2)) {
        return last;
      }
    }
  }
  if (last?.text) return last;
  throw new Error(`AI Mode did not return an image answer within ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function main() {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (args.version) {
    console.log(`browser-ask ${VERSION}`);
    return;
  }

  const prompt = args.promptFile
    ? await readFile(resolve(args.promptFile), "utf8")
    : args.prompt;
  const images = [];
  for (const image of args.images) images.push(await verifyImage(image));
  const fingerprint = await imageFingerprint(images);
  const contextPath = args.context ? resolve(args.context) : defaultContextPath(fingerprint);
  let directError = "";

  const cachedContext = await loadImageContext(contextPath, fingerprint);
  if (cachedContext) {
    try {
      const direct = await askDirectImageContext(contextPath, prompt, args.timeout);
      if (args.json) {
        console.log(
          JSON.stringify(
            {
              ok: true,
              answer: direct.answer,
              query: clip(prompt, 300),
              title: direct.heading || "Google AI Mode",
              url: cachedContext.pageUrl || "",
              via: direct.via || "direct:/async/folwr",
              images: images.map((item) => basename(item)),
              imageContext: true,
              ms: Date.now() - started
            },
            null,
            2
          )
        );
      } else {
        console.log(direct.answer);
        console.log(`\nAI Mode image answer OK (direct context, ${Date.now() - started} ms)`);
      }
      return;
    } catch (error) {
      directError = String(error.stderr || error.message || error).trim().slice(0, 1200);
      await unlink(contextPath).catch(() => {});
    }
  }

  let browser;
  let pageInfo;
  try {
    let version;
    try {
      version = await (await fetch(`${CDP}/json/version`)).json();
    } catch {
      throw new Error(
        `Dedicated Chrome is not reachable at ${CDP}.`,
        "Start it with aimode-chrome (installed by aimode-cli), or run-chrome.cmd from a source clone, then retry."
      );
    }
    if (!version.webSocketDebuggerUrl) throw new Error("Chrome did not expose a browser CDP WebSocket.");
    browser = await connect(version.webSocketDebuggerUrl);
    pageInfo = await openPage(browser);
    await waitForComposer(pageInfo.page);
    await attachImages(pageInfo.page, images);
    await typePrompt(pageInfo.page, prompt);
    await waitForSend(pageInfo.page);
    const baseline = await evaluate(pageInfo.page, `document.querySelectorAll('[data-scope-id="turn"]').length`);
    const sent = await evaluate(pageInfo.page, `(() => {
      const send = [...document.querySelectorAll('button[aria-label="Send"]')].find((el) => !el.disabled && el.offsetParent !== null);
      if (!send) return false;
      send.click();
      return true;
    })()`);
    if (!sent) throw new Error("AI Mode's Send button did not become available.");
    const answer = await waitForAnswer(pageInfo.page, baseline, args.timeout);
    if (!answer.text) throw new Error("AI Mode returned an empty image answer.");

    const uploadedContext = contextFromUrl(answer.url);
    if (!uploadedContext?.vsrid) {
      throw new Error(
        "AI Mode answered without registering the image.",
        "The result URL did not contain vsrid, so the upload was not accepted. Retry the request."
      );
    }
    let contextSaved = false;
    let contextError = "";
    try {
      await saveImageContext(contextPath, {
        ...uploadedContext,
        imageHash: fingerprint,
        images: images.map((item) => basename(item)),
        pageUrl: answer.url || "",
        createdAt: new Date().toISOString()
      });
      contextSaved = true;
    } catch (error) {
      contextError = error.message;
    }

    if (args.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            answer: answer.text,
            query: clip(prompt, 300),
            title: answer.title || "Google AI Mode",
            url: answer.url || "",
            via: "browser-ui",
            images: images.map((item) => basename(item)),
            imageContext: contextSaved,
            ...(directError ? { directFallback: true } : {}),
            ...(contextError ? { contextError } : {}),
            ms: Date.now() - started
          },
          null,
          2
        )
      );
    } else {
      console.log(answer.text);
      console.log(`\nAI Mode image answer OK (${Date.now() - started} ms)`);
    }
  } catch (error) {
    const hint = [error.hint, directError ? `Direct image context failed: ${directError}` : ""]
      .filter(Boolean)
      .join("\n");
    fail(error.message || String(error), hint);
  } finally {
    try {
      if (pageInfo?.page) pageInfo.page.close();
    } catch {}
    try {
      if (browser && pageInfo?.targetId) {
        await browser.send("Target.closeTarget", { targetId: pageInfo.targetId });
      }
    } catch {}
    try {
      browser?.close();
    } catch {}
  }
}

main().catch((error) => fail(error.stack || String(error)));
