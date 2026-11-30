// tools/probe.mjs - standalone CDP probe for AI Mode.
// Usage: node tools/probe.mjs "define monad in one sentence" [pro]
//
// Requires a Chrome with --remote-debugging-port=9333 (run-chrome.cmd).
// Prints the /async/folwr headers + decoded body preview and saves the full
// HTML to samples/. This is the raw technique the extension automates.

import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "http://127.0.0.1:9333";
const query = process.argv[2] || "define monad in one sentence";
const pro = process.argv[3] === "pro";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "samples");

const url =
  "https://www.google.com/search?" +
  new URLSearchParams({
    q: query,
    udm: "50",
    hl: "en",
    gl: "us",
    aep: "1",
    ntc: "1",
    ...(pro ? { arv: "1" } : {})
  });

const targets = await (await fetch(`${BASE}/json/list`)).json();
const page =
  targets.find((t) => t.type === "page" && /google\.com/.test(t.url)) ||
  targets.find((t) => t.type === "page");
if (!page) {
  console.error("no page target on 9333");
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const captures = new Map();
let finish;
const done = new Promise((r) => (finish = r));

function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`timeout ${method}`));
    }, 20000);
  });
}

ws.onmessage = async (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    return msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  }
  const { method, params } = msg;

  if (method === "Network.responseReceived" && /\/async\/folwr/.test(params.response.url)) {
    captures.set(params.requestId, { response: params.response, body: null });
  }
  if (method === "Network.loadingFinished" && captures.has(params.requestId)) {
    const rec = captures.get(params.requestId);
    try {
      const b = await send("Network.getResponseBody", { requestId: params.requestId });
      rec.body = b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body;
    } catch (err) {
      rec.body = `ERR ${err.message}`;
    }
    finish();
  }
  if (method === "Page.loadEventFired") setTimeout(finish, 15000);
};

ws.onopen = async () => {
  await send("Network.enable");
  await send("Page.enable");
  await send("Page.navigate", { url });
  setTimeout(finish, 45000);
};

await done;
await new Promise((r) => setTimeout(r, 500));

const records = [...captures.values()];
const pick = (h, name) => {
  if (!h) return null;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name);
  return k ? h[k] : null;
};

console.log(
  JSON.stringify(
    records.map((r) => ({
      status: r.response.status,
      mime: r.response.mimeType,
      encoding: pick(r.response.headers, "content-encoding"),
      vary: pick(r.response.headers, "vary"),
      bytes: r.body ? r.body.length : 0,
      head: String(r.body || "").slice(0, 300)
    })),
    null,
    2
  )
);

await mkdir(OUT, { recursive: true });
for (const [i, r] of records.entries()) {
  if (r.body && !r.body.startsWith("ERR")) {
    const file = join(OUT, `folwr-${Date.now()}-${i}.html`);
    await writeFile(file, r.body, "utf8");
    console.log(`saved ${file}`);
  }
}
process.exit(0);
