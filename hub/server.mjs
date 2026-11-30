// server.mjs - local hub for AI Mode Bridge.
// Node 18+. Python 3 is optional, and only used to read PDF/DOCX/XLSX/PPTX
// attachments. Everything else is zero-dependency.
//
//   POST /ask      { q, pro?, chatId?, files? }  append a turn and queue it
//   GET  /chats?q=                               chat summaries
//   GET  /chats/<id>                              one chat with messages
//   GET  /files/<chatId>/<fileId>                 an uploaded file
//   GET  /next                                    lease one job
//   POST /direct   { id }                          try the direct text transport for a leased job
//   POST /result   { id, ...answer }               store an answer in its chat
//   POST /release  { id }                          return a leased job to the queue
//   GET  /answers?limit=20                        flat compatibility feed
//   GET  /health                                  queue and chat counts
//
// Storage: data/chats.json, data/uploads/<chat>/, data/answers.jsonl,
//          data/raw/<job>.html, data/jobs.json. Existing answers are migrated
//          into one chat per answer, without editing answers.jsonl.

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, writeFile, appendFile, mkdir, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, extname, basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.AIMODE_DATA
  ? resolve(process.env.AIMODE_DATA)
  : join(ROOT, "..", "data");
const RAW = join(DATA, "raw");
const CHATS = join(DATA, "chats.json");
const UPLOADS = join(DATA, "uploads");
const ANSWERS = join(DATA, "answers.jsonl");
const JOBS = join(DATA, "jobs.json");
const PORT = Number(process.env.PORT || 8765);
const LEASE_MS = 5 * 60 * 1000;
const MAX_BODY = 20 * 1024 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_FILES_TOTAL = 12 * 1024 * 1024;
const MAX_FILES = 6;
const MAX_PROMPT = 6000;
const DIRECT_SCRIPT = process.env.AIMODE_DIRECT_SCRIPT
  ? resolve(process.env.AIMODE_DIRECT_SCRIPT)
  : join(ROOT, "..", "tools", "direct-ask.mjs");
const BROWSER_SCRIPT = process.env.AIMODE_BROWSER_ASK
  ? resolve(process.env.AIMODE_BROWSER_ASK)
  : join(ROOT, "..", "tools", "browser-ask.mjs");
const DIRECT_ENABLED = process.env.AIMODE_DIRECT !== "0";
const DIRECT_TIMEOUT_MS = 45_000;
const DIRECT_RETRY_TIMEOUT_MS = 20_000;
const IMAGE_TIMEOUT_MS = 360_000;
const DIRECT_COOLDOWN_MS = 15 * 60 * 1000;
let directCooldownUntil = 0;
const PUBLIC = join(ROOT, "public");
const EXTRACTOR = join(ROOT, "extract_file.py");
const PUBLIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.css", "app.css"],
  ["/tokens.css", "tokens.css"],
  ["/base.css", "base.css"],
  ["/app.js", "app.js"]
]);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8"
};
const FILE_MIME = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".rb": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".kt": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cc": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".hpp": "text/plain; charset=utf-8",
  ".cs": "text/plain; charset=utf-8",
  ".php": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".ps1": "text/plain; charset=utf-8",
  ".bat": "text/plain; charset=utf-8",
  ".cmd": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".cfg": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".tex": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff"
};
const IMAGE_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif",
  ".heic", ".heif", ".tif", ".tiff"
]);
const TEXT_EXT = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm",
  ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".rb",
  ".go", ".rs", ".java", ".kt", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".cs", ".php", ".sh", ".ps1", ".bat", ".cmd", ".xml", ".yml", ".yaml",
  ".toml", ".ini", ".cfg", ".log", ".sql", ".tex"
]);
const DOC_EXT = new Set([".pdf", ".docx", ".xlsx", ".pptx"]);
const SUPPORTED_HINT = "text, image, PDF, DOCX, XLSX or PPTX";

await mkdir(RAW, { recursive: true });
await mkdir(UPLOADS, { recursive: true });

/** @type {Array<{id:string,q:string,userText?:string,pro:boolean,chatId?:string,userMessageId?:string,turn?:number,contextTurns?:number,historyTurns?:number,images?:string[],created:number,lease:number|null,done:boolean,error?:string}>} */
let jobs = [];
if (existsSync(JOBS)) {
  try {
    jobs = JSON.parse(await readFile(JOBS, "utf8")).filter((job) => !job.done);
  } catch {
    jobs = [];
  }
}

/** @type {Array<{id:string,title:string,created:number,updated:number,pro?:boolean,messages:Array<any>}>} */
let chats = [];

function makeId(prefix = "") {
  return `${prefix}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function norm(value) {
  return String(value || "").toLowerCase().replace(/\uFFFD/g, "").replace(/\s+/g, " ").trim();
}

function clip(value, limit) {
  const text = String(value || "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function titleFor(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return clip(value || "untitled chat", 90);
}

function chatSummary(chat) {
  const turns = chat.messages.filter((message) => message.role === "user").length;
  const last = chat.messages[chat.messages.length - 1];
  const pending = jobs.find((job) => !job.done && job.chatId === chat.id);
  return {
    id: chat.id,
    title: chat.title,
    created: chat.created,
    updated: chat.updated,
    turns,
    count: chat.messages.length,
    pending: !!pending,
    failed: last?.role === "assistant" && last.ok === false,
    lastRole: last?.role || "",
    lastText: clip(last?.text || "", 160)
  };
}

function publicFile(chatId, file) {
  return {
    id: file.id,
    name: file.name,
    type: file.type || FILE_MIME[extname(file.name).toLowerCase()] || "application/octet-stream",
    size: Number(file.size) || 0,
    kind: file.kind || "text",
    chars: Number(file.chars) || 0,
    url: `/files/${encodeURIComponent(chatId)}/${encodeURIComponent(file.id)}`
  };
}

function publicMessage(chatId, message) {
  const out = {
    id: message.id,
    role: message.role,
    text: message.text || "",
    at: Number(message.at) || 0
  };
  if (message.role === "assistant") {
    out.ok = message.ok !== false;
    if (message.error) out.error = message.error;
    out.sources = Array.isArray(message.sources) ? message.sources : [];
    out.via = message.via || "";
    out.bytes = Number(message.bytes) || 0;
    out.encoding = message.encoding || "";
    out.query = message.query || "";
    out.title = message.title || "";
    out.url = message.url || "";
    out.turn = Number(message.turn) || 1;
    out.contextTurns = Number(message.contextTurns) || 0;
    out.historyTurns = Number(message.historyTurns) || 0;
    out.jobId = message.jobId || "";
  } else {
    out.files = (Array.isArray(message.files) ? message.files : []).map((file) => publicFile(chatId, file));
  }
  return out;
}

function chatView(chat) {
  const pending = jobs.find((job) => !job.done && job.chatId === chat.id);
  return {
    id: chat.id,
    title: chat.title,
    created: chat.created,
    updated: chat.updated,
    pro: !!chat.pro,
    turns: chat.messages.filter((message) => message.role === "user").length,
    messages: chat.messages.map((message) => publicMessage(chat.id, message)),
    pending: pending
      ? {
          id: pending.id,
          since: pending.lease || pending.created,
          created: pending.created,
          leased: !!pending.lease,
          turn: pending.turn || chat.messages.filter((message) => message.role === "user").length,
          userMessageId: pending.userMessageId || ""
        }
      : null
  };
}

function safeName(name) {
  return basename(String(name || "file"))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "file";
}

function kindOf(name) {
  const extension = extname(String(name || "")).toLowerCase();
  if (TEXT_EXT.has(extension)) return "text";
  if (IMAGE_EXT.has(extension)) return "image";
  if (DOC_EXT.has(extension)) return extension.slice(1);
  return "";
}

async function migrateAnswers() {
  if (!existsSync(ANSWERS)) return [];
  const lines = (await readFile(ANSWERS, "utf8")).split("\n").filter(Boolean);
  const migrated = [];
  const used = new Set();
  for (const line of lines) {
    let answer;
    try {
      answer = JSON.parse(line);
    } catch {
      continue;
    }
    if (!answer || typeof answer !== "object") continue;
    const stamp = Number(answer.received || answer.at) || Date.now();
    const userText = String(answer.q || answer.query || "").trim() || "untitled question";
    let id = `c-${String(answer.id || makeId("")).replace(/[^a-z0-9-]/gi, "").slice(0, 16) || makeId("")}`;
    while (used.has(id)) id = `c-${makeId("")}`;
    used.add(id);
    const ok = answer.ok !== false && (answer.text || !answer.error);
    const userAt = stamp - 1;
    const assistantText = String(answer.text || "");
    const messages = [
      {
        id: makeId("m-"),
        role: "user",
        text: userText,
        at: userAt,
        files: []
      },
      {
        id: makeId("m-"),
        role: "assistant",
        text: assistantText,
        at: stamp,
        ok,
        error: answer.error || "",
        sources: Array.isArray(answer.sources) ? answer.sources : [],
        via: answer.via || "",
        bytes: Number(answer.bytes) || 0,
        encoding: answer.encoding || "",
        query: answer.query || "",
        title: answer.title || "",
        url: answer.url || "",
        jobId: answer.id || "",
        turn: 1,
        contextTurns: 0,
        historyTurns: 0
      }
    ];
    migrated.push({
      id,
      title: titleFor(userText),
      created: userAt,
      updated: stamp,
      messages
    });
  }
  return migrated;
}

async function loadChats() {
  if (!existsSync(CHATS)) {
    chats = await migrateAnswers();
    await saveChatsNow();
    if (chats.length) console.log(`migrated ${chats.length} answers into chats`);
    return;
  }
  try {
    const parsed = JSON.parse(await readFile(CHATS, "utf8"));
    chats = Array.isArray(parsed) ? parsed : Array.isArray(parsed.chats) ? parsed.chats : [];
  } catch (error) {
    const broken = `${CHATS}.broken-${Date.now()}`;
    await rename(CHATS, broken).catch(() => {});
    console.warn(`chats.json was unreadable; moved to ${broken}`, error.message);
    chats = await migrateAnswers();
    await saveChatsNow();
  }
}

let saveTimer = null;
function saveJobs() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveJobsNow().catch(() => {});
  }, 100);
}

let jobsWrite = Promise.resolve();
function saveJobsNow() {
  const snapshot = JSON.stringify(jobs, null, 2);
  jobsWrite = jobsWrite
    .then(async () => {
      const tmp = `${JOBS}.tmp`;
      await writeFile(tmp, snapshot, "utf8");
      await rename(tmp, JOBS).catch(async () => {
        await writeFile(JOBS, snapshot, "utf8");
      });
    })
    .catch((error) => console.error("save jobs failed", error.message));
  return jobsWrite;
}

let chatsWrite = Promise.resolve();
function saveChatsNow() {
  const snapshot = JSON.stringify({ version: 1, chats }, null, 2);
  chatsWrite = chatsWrite
    .then(async () => {
      const tmp = `${CHATS}.tmp`;
      await writeFile(tmp, snapshot, "utf8");
      await rename(tmp, CHATS).catch(async () => {
        await writeFile(CHATS, snapshot, "utf8");
      });
    })
    .catch((error) => console.error("save chats failed", error.message));
  return chatsWrite;
}

function send(res, code, object) {
  const body = JSON.stringify(object);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        const error = new Error("body too large");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        const error = new Error("invalid json");
        error.status = 400;
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function errorStatus(error) {
  return Number(error?.status) || 400;
}

async function runPythonExtractor(filePath) {
  const candidates = [];
  if (process.env.PYTHON) candidates.push({ command: process.env.PYTHON, prefix: [] });
  if (process.platform === "win32") {
    candidates.push({ command: "py", prefix: ["-3"] });
    candidates.push({ command: "python", prefix: [] });
  } else {
    candidates.push({ command: "python3", prefix: [] });
    candidates.push({ command: "python", prefix: [] });
  }
  let missing = null;
  for (const candidate of candidates) {
    try {
      const result = await execFileAsync(
        candidate.command,
        [...candidate.prefix, EXTRACTOR, filePath],
        { encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
      );
      return String(result.stdout || "");
    } catch (error) {
      if (error.code === "ENOENT") {
        missing = error;
        continue;
      }
      const reason = String(error.stderr || error.message || error).trim();
      throw new Error(reason.slice(0, 500) || "text extraction failed");
    }
  }
  if (missing) {
    throw new Error(`Python 3 is required to read this file. Install it, or upload a ${SUPPORTED_HINT.split(" or ")[0]} file.`);
  }
  throw new Error("text extraction failed");
}

async function extractText(filePath, name) {
  const extension = extname(name).toLowerCase();
  if (TEXT_EXT.has(extension)) {
    let text = await readFile(filePath, "utf8");
    if (text.includes("\u0000")) throw new Error("This looks like a binary file, not text.");
    text = text.replace(/\r\n?/g, "\n").trim();
    if (extension === ".html" || extension === ".htm") {
      text = text
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    return clip(text, 200_000);
  }
  if (DOC_EXT.has(extension)) {
    const text = (await runPythonExtractor(filePath)).trim();
    return clip(text, 200_000);
  }
  throw new Error(`Unsupported file type. Use ${SUPPORTED_HINT}.`);
}

async function storeUploads(chatId, files) {
  if (files == null) return [];
  if (!Array.isArray(files)) throw Object.assign(new Error("files must be an array"), { status: 400 });
  if (!files.length) return [];
  if (files.length > MAX_FILES) throw Object.assign(new Error(`Attach at most ${MAX_FILES} files.`), { status: 400 });
  let total = 0;
  const records = [];
  const directory = join(UPLOADS, chatId);
  const directoryExisted = existsSync(directory);
  const created = [];
  await mkdir(directory, { recursive: true });
  try {
    for (const item of files) {
      if (!item || typeof item !== "object") throw new Error("invalid file");
      const originalName = safeName(item.name);
      const kind = kindOf(originalName);
      if (!kind) {
        throw new Error(`${originalName}: unsupported file type. Use ${SUPPORTED_HINT}.`);
      }
      const encoded = String(item.data || "").replace(/^data:[^,]*,/, "");
      if (!encoded) throw new Error(`${originalName}: empty file.`);
      const bytes = Buffer.from(encoded, "base64");
      if (!bytes.length) throw new Error(`${originalName}: empty file.`);
      if (bytes.length > MAX_FILE) throw new Error(`${originalName}: larger than 8 MB.`);
      total += bytes.length;
      if (total > MAX_FILES_TOTAL) throw new Error("Attachments are larger than 12 MB in total.");
      const id = makeId("f-");
      const diskName = `${id}-${originalName}`;
      const filePath = join(directory, diskName);
      const textPath = join(directory, `${id}.txt`);
      created.push(filePath);
      try {
        await writeFile(filePath, bytes);
        if (kind === "image") {
          records.push({
            id,
            name: originalName,
            type: item.type || FILE_MIME[extname(originalName).toLowerCase()] || "application/octet-stream",
            size: bytes.length,
            kind,
            chars: 0,
            path: filePath,
            textPath: null
          });
        } else {
          created.push(textPath);
          const text = await extractText(filePath, originalName);
          if (!text.trim()) {
            throw new Error("No text could be extracted. If this is a scan, upload a text-based file.");
          }
          await writeFile(textPath, text, "utf8");
          records.push({
            id,
            name: originalName,
            type: item.type || FILE_MIME[extname(originalName).toLowerCase()] || "application/octet-stream",
            size: bytes.length,
            kind,
            chars: text.length,
            path: filePath,
            textPath
          });
        }
      } catch (error) {
        const reason = String(error.message || error).trim();
        throw new Error(`${originalName}: ${reason}`);
      }
    }
    return records;
  } catch (error) {
    await Promise.all(created.map((filePath) => rm(filePath, { force: true }).catch(() => {})));
    if (!directoryExisted) await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function readFileText(file) {
  if (!file?.textPath || !Number(file.chars)) return "";
  try {
    return clip(await readFile(file.textPath, "utf8"), 200_000);
  } catch {
    return "";
  }
}

const CONTEXT_HEADING = "Earlier in this chat:";
const LATEST_ONLY =
  "Answer only the latest user question above; use earlier turns only as background, not as the question to answer.";
const CONTEXT_USER_MAX = 320;
const CONTEXT_ASSISTANT_MAX = 420;
const TRIVIAL_CHATTER =
  /^(?:hi|hello|hey|yo|hiya|howdy|sup|thanks|thank you|thx|ok|okay|k|cool|nice|great|got it|sounds good|good morning|good afternoon|good evening|good night|bye|goodbye|see you|see ya)[\s!.,?]*$/i;

function isTrivialChatter(message) {
  return (
    message?.role === "user" &&
    !(Array.isArray(message.files) && message.files.length) &&
    TRIVIAL_CHATTER.test(String(message.text || "").trim())
  );
}

// Greetings and acknowledgements add no usable background, and repeating them
// in the prompt can turn a simple follow-up into a Google web-results query.
// Drop the trivial user message and the reply that follows it.
function substantiveMessages(messages) {
  const skip = new Set();
  for (let index = 0; index < messages.length; index += 1) {
    if (!isTrivialChatter(messages[index])) continue;
    skip.add(messages[index].id);
    let next = index + 1;
    while (next < messages.length && messages[next].role !== "user") {
      skip.add(messages[next].id);
      next += 1;
    }
  }
  return messages.filter((message) => !skip.has(message.id));
}

// A short, clean assistant answer is useful context. A captured web-results
// list is not: those cards are full of unrelated page titles, and feeding them
// back into the next query makes Google chase the cards instead of the user's
// question. Keep generated prose; drop captures whose first line is one of the
// page titles already recorded as a source.
function startsWithSourceTitle(text, sources) {
  const head = norm(text.slice(0, 180));
  return sources.some((source) => {
    const title = norm(source?.title);
    return title.length >= 12 && (head.startsWith(title) || title.startsWith(head));
  });
}

function looksLikeSourceDump(text, sources) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length < 3) return false;
  const lines = String(text || "")
    .split("\n")
    .map((line) => norm(line))
    .filter(Boolean);
  let hits = 0;
  for (const source of list) {
    const title = norm(source?.title);
    if (title.length < 12) continue;
    if (lines.some((line) => line.startsWith(title) || title.startsWith(line.slice(0, title.length)))) {
      hits += 1;
    }
  }
  return hits >= 3 && hits >= Math.ceil(list.length / 2);
}

function looksLikeWebResultsAnswer(text, sources) {
  const value = String(text || "");
  if (/(^|\n)\s*(?:\d+\s+sites?|here are top web results|related results)\b/i.test(value)) {
    return true;
  }
  return looksLikeSourceDump(value, sources);
}

function assistantContext(message) {
  if (!message || message.role !== "assistant" || message.ok === false) return "";
  const text = String(message.text || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const sources = Array.isArray(message.sources) ? message.sources : [];
  if (/(^|\n)\s*(?:\d+\s+sites?|here are top web results|related results)\b/i.test(text)) return "";
  if (startsWithSourceTitle(text, sources)) return "";
  return text;
}

async function buildPrompt(chat, latestText, latestFiles) {
  const prior = substantiveMessages(
    chat.messages.filter(
      (message) =>
        (message.role === "user" && String(message.text || "").trim()) ||
        (message.role === "assistant" && message.ok !== false && String(message.text || "").trim())
    )
  );
  const historyTurns = prior.filter((message) => message.role === "user").length;
  const latest = clip(String(latestText || "").trim(), 2600);

  let fileText = "";
  const latestFileParts = [];
  let fileBudget = 3000;
  for (const file of latestFiles) {
    if (fileBudget <= 100) break;
    if (file.kind === "image") {
      const piece = `[Image attached natively for this message: ${file.name}]`;
      latestFileParts.push(piece);
      fileBudget -= piece.length + 2;
      continue;
    }
    const text = await readFileText(file);
    if (!text.trim()) continue;
    const piece = `--- ${file.name} ---\n${clip(text, Math.min(2200, fileBudget))}`;
    latestFileParts.push(piece);
    fileBudget -= piece.length + 2;
  }
  if (latestFileParts.length) {
    fileText = `\n\nAttached files for this message:\n${latestFileParts.join("\n\n")}`;
  }

  // AI Mode treats the whole query string as one search. Put the latest user
  // text first and never prefix it with meta instructions: "Continue the
  // conversation..." or "Answer the user's message..." dominates the actual
  // question and produces unrelated web results. Context comes afterwards,
  // followed by a short latest-only instruction so the model does not answer
  // an older turn by mistake. Use the remaining prompt budget instead of a
  // small fixed cap so all prior turns are represented; each message is still
  // clipped to keep code-heavy answers from crowding out the conversation.
  let prompt = `${latest}${fileText}`.trimEnd();

  const contextBudget = Math.max(
    0,
    MAX_PROMPT - prompt.length - CONTEXT_HEADING.length - LATEST_ONLY.length - 28
  );
  let remaining = contextBudget;
  const selected = [];
  let includedTurns = 0;

  for (let index = prior.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const message = prior[index];
    let block = "";
    if (message.role === "user") {
      const text = clip(
        String(message.text || "").replace(/\s+/g, " ").trim(),
        CONTEXT_USER_MAX
      );
      if (!text) continue;
      const userBlock = `User: ${text}`;
      block = userBlock;
      if (Array.isArray(message.files) && message.files.length) {
        let fileBudget = Math.max(0, Math.min(500, remaining - block.length - 2));
        for (const file of message.files) {
          if (fileBudget <= 100) break;
          const fileText = await readFileText(file);
          if (!fileText.trim()) continue;
          const piece = `\n[Earlier file: ${file.name}]\n${clip(fileText, Math.min(360, fileBudget - 20))}`;
          if (piece.length > fileBudget) continue;
          block += piece;
          fileBudget -= piece.length;
        }
      }
      if (block.length + 2 > remaining) block = userBlock;
    } else {
      const text = assistantContext(message);
      if (!text) continue;
      block = `Assistant: ${clip(text, Math.min(CONTEXT_ASSISTANT_MAX, remaining))}`;
    }
    if (block.length + 2 > remaining) break;
    selected.unshift(block);
    remaining -= block.length + 2;
    if (message.role === "user") includedTurns += 1;
  }

  if (selected.length) {
    prompt += `\n\n${CONTEXT_HEADING}\n${selected.join("\n\n")}\n\n${LATEST_ONLY}`;
  }
  if (prompt.length > MAX_PROMPT) prompt = prompt.slice(0, MAX_PROMPT);
  return { prompt, includedTurns, historyTurns };
}

function parseDirectJson(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function latestNeedsContext(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 240) return true;
  return /\b(?:i|me|my|mine|we|us|our|ours|this|that|these|those|above|earlier|previous|previously|before|attached|attachment|document|documents|file|files|image|images|photo|photos|screenshot|screenshots|conversation|chat)\b/i.test(
    value
  );
}

function shouldRetryWithoutContext(job, failure) {
  if (!job?.userText || job.userText === job.q) return false;
  if (!Number(job.contextTurns)) return false;
  if (latestNeedsContext(job.userText)) return false;
  const error = String(failure?.error || "");
  if (/HTTP 429|too many requests|rate limit|unusual traffic|\/sorry|verification/i.test(error)) {
    return false;
  }
  return /web results|web-results|no AI Mode answer|empty answer|no answer text/i.test(error);
}

async function runDirectOnce(query, pro, timeoutMs = DIRECT_TIMEOUT_MS, images = []) {
  let result;
  const args = images.length
    ? [
        BROWSER_SCRIPT,
        "--json",
        "--prompt",
        query,
        ...images.flatMap((image) => ["--image", image]),
        "--timeout",
        String(Math.max(30_000, timeoutMs - 15_000)),
        ...(pro ? ["--pro"] : [])
      ]
    : [DIRECT_SCRIPT, query, "--json", ...(pro ? ["--pro"] : [])];
  try {
    const { stdout } = await execFileAsync(process.execPath, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    });
    result = parseDirectJson(stdout);
  } catch (error) {
    result = parseDirectJson(error?.stdout) || {
      ok: false,
      error: String(error?.message || error)
    };
  }
  return result || { ok: false, error: "direct request failed" };
}

async function runDirect(job) {
  if (!DIRECT_ENABLED) {
    return { ok: false, error: "direct transport disabled" };
  }
  if (directCooldownUntil && Date.now() < directCooldownUntil) {
    return {
      ok: false,
      error: "direct transport cooling down",
      cooldownUntil: directCooldownUntil
    };
  }
  const images = Array.isArray(job.images) ? job.images.filter(Boolean) : [];
  if (!existsSync(images.length ? BROWSER_SCRIPT : DIRECT_SCRIPT)) {
    return {
      ok: false,
      error: images.length ? "browser image uploader script not found" : "direct client script not found"
    };
  }

  let result = await runDirectOnce(
    job.q,
    job.pro,
    images.length ? IMAGE_TIMEOUT_MS : DIRECT_TIMEOUT_MS,
    images
  );
  let retriedLatestOnly = false;

  // A long context prompt, especially one ending in a meta instruction, can make
  // Google return a normal web-results page instead of an AI Mode answer. If the
  // newest question stands on its own, retry it alone before opening a browser
  // tab. Context-dependent questions ("my", "this document", etc.) are left for
  // the browser fallback so they are not answered out of context.
  if (!images.length && !result?.ok && shouldRetryWithoutContext(job, result)) {
    console.log(`  direct latest-only retry for ${job.id}`);
    const retry = await runDirectOnce(job.userText, job.pro, DIRECT_RETRY_TIMEOUT_MS);
    if (retry?.ok) {
      result = retry;
      retriedLatestOnly = true;
    } else if (retry?.error) {
      result = retry;
    }
  }

  if (!result?.ok) {
    const error = String(result?.error || "direct request failed");
    if (/HTTP 429|too many requests|rate limit|unusual traffic|\/sorry|verification/i.test(error)) {
      directCooldownUntil = Date.now() + DIRECT_COOLDOWN_MS;
    }
    return {
      ok: false,
      error,
      hint: result?.hint || "",
      ...(directCooldownUntil ? { cooldownUntil: directCooldownUntil } : {})
    };
  }

  const text = String(result.answer || "").trim();
  if (!text) return { ok: false, error: "direct endpoint returned an empty answer" };

  return {
    ok: true,
    text,
    sources: [],
    query: String(result.query || result.heading || ""),
    title: String(result.title || "Google AI Mode"),
    url: String(result.url || "https://www.google.com/search?udm=50"),
    via: images.length ? "browser-image" : "direct",
    extraction: String(result.extraction || (images.length ? "browser-ui" : "aimfl")),
    bytes: Number(result.bytes) || 0,
    encoding: String(result.encoding || "utf-8"),
    ...(images.length ? { images: images.length } : {}),
    ...(retriedLatestOnly ? { retried: "latest-only" } : {})
  };
}

function findChat(id) {
  return chats.find((chat) => chat.id === id);
}

function findFile(chatId, fileId) {
  const chat = findChat(chatId);
  if (!chat) return null;
  for (const message of chat.messages) {
    for (const file of message.files || []) {
      if (file.id === fileId) return file;
    }
  }
  return null;
}

function findUserMessage(chat, id) {
  return chat.messages.find((message) => message.role === "user" && message.id === id) || null;
}

function findAssistantForJob(chat, jobId) {
  return chat.messages.find((message) => message.role === "assistant" && message.jobId === jobId) || null;
}

function addUserMessage(chat, q, files, turn) {
  const at = Date.now();
  const message = {
    id: makeId("m-"),
    role: "user",
    text: q,
    at,
    files,
    turn
  };
  chat.messages.push(message);
  chat.updated = at;
  if (chat.messages.filter((item) => item.role === "user").length === 1) {
    chat.title = titleFor(q);
  }
  return message;
}

function createChat(q) {
  const now = Date.now();
  return {
    id: makeId("c-"),
    title: titleFor(q),
    created: now,
    updated: now,
    messages: []
  };
}

async function sendFile(res, file) {
  const resolved = resolve(file.path || "");
  if (!resolved.startsWith(resolve(UPLOADS) + sep) || !existsSync(resolved)) {
    return send(res, 404, { error: "file not found" });
  }
  try {
    const body = await readFile(resolved);
    return sendFileBuffer(res, file, body);
  } catch {
    return send(res, 404, { error: "file not found" });
  }
}

function sendFileBuffer(res, file, body) {
  const extension = extname(file.name || "").toLowerCase();
  const type = file.type || FILE_MIME[extension] || "application/octet-stream";
  const ascii = String(file.name || "file").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.writeHead(200, {
    "content-type": type,
    "content-length": body.length,
    "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name || "file")}`,
    "cache-control": "no-store",
    "access-control-allow-origin": "*"
  });
  res.end(body);
}

function startChatTurn(chat, q, files, promptData, pro) {
  const userTurns = chat.messages.filter((message) => message.role === "user").length;
  const turn = userTurns + 1;
  const userMessage = addUserMessage(chat, q, files, turn);
  const job = {
    id: makeId(),
    q: promptData.prompt,
    userText: q,
    pro: !!pro,
    chatId: chat.id,
    userMessageId: userMessage.id,
    turn,
    contextTurns: promptData.includedTurns,
    historyTurns: promptData.historyTurns,
    images: files.filter((file) => file.kind === "image").map((file) => file.path),
    created: Date.now(),
    lease: null,
    done: false
  };
  jobs.push(job);
  return { userMessage, job };
}

// Avoid a stale leased job when a browser tab is closed mid-capture. The
// extension calls /release when it knows it cannot run a just-leased job.
async function loadEverything() {
  await loadChats();
  if (!existsSync(CHATS)) await saveChatsNow();
}

await loadEverything();

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type",
      "access-control-allow-methods": "GET,POST,OPTIONS"
    });
    return res.end();
  }

  try {
    if (req.method === "GET" && path === "/health") {
      return send(res, 200, {
        ok: true,
        pending: jobs.filter((job) => !job.done).length,
        chats: chats.length,
        direct: DIRECT_ENABLED,
        directCooldownUntil,
        version: "0.2.0"
      });
    }

    if (path === "/ask" && req.method === "GET") {
      res.writeHead(405, {
        "content-type": "application/json; charset=utf-8",
        allow: "POST"
      });
      return res.end(JSON.stringify({
        error: "POST only",
        hint: "open http://127.0.0.1:8765/ for chats, or POST JSON {\"q\":\"...\"}"
      }));
    }

    if (req.method === "POST" && path === "/ask") {
      const body = await readBody(req);
      const q = String(body.q || "").trim();
      if (!q) return send(res, 400, { error: "q required" });

      let chat = null;
      if (body.chatId) {
        chat = findChat(String(body.chatId));
        if (!chat) return send(res, 404, { error: "chat not found" });
      }
      const isNew = !chat;
      if (!chat) chat = createChat(q);
      let files = [];
      try {
        files = await storeUploads(chat.id, body.files);
      } catch (error) {
        if (isNew) await rm(join(UPLOADS, chat.id), { recursive: true, force: true }).catch(() => {});
        throw error;
      }

      const promptData = await buildPrompt(chat, q, files);
      const { userMessage, job } = startChatTurn(chat, q, files, promptData, body.pro);
      if (isNew) chats.push(chat);
      await Promise.all([saveChatsNow(), saveJobsNow()]);

      console.log(
        `+ ${job.id} ${chat.id} turn ${job.turn} ` +
        `(${files.length} file${files.length === 1 ? "" : "s"}, ${promptData.includedTurns} context) ${clip(q, 70)}`
      );
      return send(res, 200, {
        id: job.id,
        chatId: chat.id,
        messageId: userMessage.id,
        contextTurns: promptData.includedTurns,
        historyTurns: promptData.historyTurns
      });
    }

    if (req.method === "GET" && path === "/chats") {
      const query = norm(url.searchParams.get("q") || "");
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 200)));
      const filtered = query
        ? chats.filter((chat) =>
            norm(
              [chat.title, ...chat.messages.map((message) => message.text || "")]
                .join(" ")
            ).includes(query)
          )
        : chats;
      const items = filtered
        .slice()
        .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0))
        .slice(0, limit)
        .map(chatSummary);
      return send(res, 200, { items, total: chats.length, matched: filtered.length });
    }

    const chatMatch = path.match(/^\/chats\/([^/]+)$/);
    if (req.method === "GET" && chatMatch) {
      const chat = findChat(decodeURIComponent(chatMatch[1]));
      if (!chat) return send(res, 404, { error: "chat not found" });
      return send(res, 200, { chat: chatView(chat) });
    }

    const fileMatch = path.match(/^\/files\/([^/]+)\/([^/]+)$/);
    if (req.method === "GET" && fileMatch) {
      const chatId = decodeURIComponent(fileMatch[1]);
      const fileId = decodeURIComponent(fileMatch[2]);
      const file = findFile(chatId, fileId);
      if (!file) return send(res, 404, { error: "file not found" });
      return await sendFile(res, file);
    }

    if (req.method === "GET" && path === "/next") {
      const now = Date.now();
      const job = jobs.find((item) => !item.done && (!item.lease || now - item.lease > LEASE_MS));
      if (!job) return send(res, 200, {});
      job.lease = now;
      saveJobs();
      return send(res, 200, job);
    }

    if (req.method === "POST" && path === "/direct") {
      const body = await readBody(req);
      const job = jobs.find((item) => item.id === String(body.id || ""));
      if (!job) return send(res, 404, { ok: false, error: "job not found" });
      if (job.done) return send(res, 409, { ok: false, error: "job already finished" });
      if (!job.lease) return send(res, 409, { ok: false, error: "job is not leased" });
      return send(res, 200, await runDirect(job));
    }

    if (req.method === "POST" && path === "/release") {
      const body = await readBody(req);
      const job = jobs.find((item) => item.id === String(body.id || ""));
      if (!job || job.done) return send(res, 200, { ok: true, released: false });
      job.lease = null;
      await saveJobsNow();
      return send(res, 200, { ok: true, released: true });
    }

    if (req.method === "POST" && path === "/result") {
      const body = await readBody(req);
      const id = String(body.id || "");
      if (!id) return send(res, 400, { error: "id required" });

      const job = jobs.find((item) => item.id === id);
      let chat = job?.chatId ? findChat(job.chatId) : null;

      if (!chat) {
        const q = String(body.q || body.query || "").trim() || "untitled question";
        chat = createChat(q);
        const turn = 1;
        const userMessage = addUserMessage(chat, job?.userText || q, [], turn);
        job && (job.userMessageId = userMessage.id);
        chats.push(chat);
      }

      let assistant = findAssistantForJob(chat, id);
      if (assistant) {
        if (job) {
          job.done = true;
          job.error = body.ok === false ? String(body.error || "failed") : undefined;
          job.completed = Date.now();
        }
        await Promise.all([saveChatsNow(), saveJobsNow()]);
        return send(res, 200, { ok: true, chatId: chat.id, messageId: assistant.id, deduped: true });
      }

      const sourceList = Array.isArray(body.sources)
        ? body.sources
            .filter((source) => source && /^https?:/i.test(String(source.url || "")))
            .slice(0, 40)
            .map((source) => ({
              url: String(source.url),
              title: clip(String(source.title || ""), 200)
            }))
        : [];

      let resultOk = body.ok !== false;
      let resultText = String(body.text || "");
      let resultError = resultOk ? "" : String(body.error || "failed");

      // A plain Google results page can expose source cards that look like a
      // long answer. Do not persist that as an AI Mode reply.
      if (resultOk && looksLikeWebResultsAnswer(resultText, sourceList)) {
        resultOk = false;
        resultText = "";
        resultError = "web results page, not an AI Mode answer";
      }

      const turn = Number(job?.turn) || chat.messages.filter((message) => message.role === "user").length;
      assistant = {
        id: makeId("m-"),
        role: "assistant",
        text: resultText,
        at: Number(body.at) || Date.now(),
        ok: resultOk,
        error: resultError,
        sources: resultOk ? sourceList : [],
        via: String(body.via || ""),
        bytes: Number(body.bytes) || 0,
        encoding: String(body.encoding || ""),
        query: String(body.query || ""),
        title: String(body.title || ""),
        url: String(body.url || ""),
        jobId: id,
        turn,
        contextTurns: Number(job?.contextTurns) || 0,
        historyTurns: Number(job?.historyTurns) || 0
      };
      chat.messages.push(assistant);
      chat.updated = assistant.at;

      if (job) {
        job.done = true;
        job.error = resultOk ? undefined : resultError;
        job.completed = Date.now();
      }

      const originalQ =
        job?.userText ||
        findUserMessage(chat, job?.userMessageId || "")?.text ||
        chat.title;
      const { raw, ...rest } = body;
      const record = {
        ...rest,
        ok: resultOk,
        text: resultText,
        error: resultError,
        id,
        q: originalQ,
        query: originalQ,
        chatId: chat.id,
        messageId: assistant.id,
        turn: assistant.turn,
        contextTurns: assistant.contextTurns,
        received: Date.now()
      };
      await appendFile(ANSWERS, `${JSON.stringify(record)}\n`, "utf8");
      if (raw) {
        await writeFile(join(RAW, `${id}.html`), String(raw), "utf8").catch(() => {});
      }
      await Promise.all([saveChatsNow(), saveJobsNow()]);

      console.log(
        `= ${id} ${resultOk ? `${String(body.via || "")} ${Math.round(resultText.length / 1000)}k chars` : `FAIL ${resultError}`}`
      );
      return send(res, 200, { ok: true, chatId: chat.id, messageId: assistant.id });
    }

    if (req.method === "GET" && path === "/answers") {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 20)));
      const items = [];
      if (existsSync(ANSWERS)) {
        const lines = (await readFile(ANSWERS, "utf8")).split("\n").filter(Boolean);
        for (const line of lines.slice(-limit)) {
          try {
            items.push(JSON.parse(line));
          } catch {
            /* skip corrupt line */
          }
        }
      }
      return send(res, 200, { items: items.reverse() });
    }

    if (req.method === "GET" && PUBLIC_FILES.has(path)) {
      const file = join(PUBLIC, PUBLIC_FILES.get(path));
      if (!existsSync(file)) return send(res, 404, { error: "not found" });
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] || "application/octet-stream",
        "content-length": body.length,
        "cache-control": "no-store"
      });
      return res.end(body);
    }

    return send(res, 404, { error: "not found" });
  } catch (error) {
    console.error(error);
    return send(res, errorStatus(error), { error: String(error.message || error) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`AI Mode Bridge hub  http://127.0.0.1:${PORT}`);
  console.log(`data: ${DATA}`);
  console.log(`chats: ${chats.length}, pending: ${jobs.filter((job) => !job.done).length}`);
});
