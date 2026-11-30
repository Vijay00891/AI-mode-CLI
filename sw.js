// sw.js - queue consumer.
// For each text job:
//   1. ask the hub to run the direct /async/folif or /async/folwr client, no answer tab
//   2. if direct fails, open a background tab on /search?udm=50
//   3. attach chrome.debugger, wait for /async/folif or /async/folwr
//   4. Network.getResponseBody -> decoded HTML (Chrome already handled dcb)
//   5. ask content.js for text + citations from the rendered DOM
//   6. POST the result to the local hub
//
// Safety: this worker will not lease or run any job unless the current Chrome
// profile has been deliberately approved in options.html. Approval is stored
// locally per profile; a normal, everyday profile is unapproved by default.

const DEFAULT_HUB = "http://127.0.0.1:8765";
const PAUSE_ON_CAPTCHA_MS = 15 * 60 * 1000;
const CAPTURE_TIMEOUT_MS = 45000;
const MIN_GAP_MS = 12 * 1000;
const GAP_JITTER_MS = 8 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let hubUrl = DEFAULT_HUB;
let pausedUntil = 0;
let profileApproved = false;
let lastFinishedAt = 0;
let nextEligibleAt = 0;
let running = false;
let chain = Promise.resolve();
const handled = new Set();

const SETTINGS = {
  hubUrl: DEFAULT_HUB,
  pausedUntil: 0,
  profileApproved: false,
  lastFinishedAt: 0,
  nextEligibleAt: 0
};

async function refreshSettings() {
  try {
    const s = await chrome.storage.local.get(SETTINGS);
    hubUrl = s.hubUrl || DEFAULT_HUB;
    pausedUntil = Number(s.pausedUntil || 0);
    profileApproved = s.profileApproved === true;
    lastFinishedAt = Number(s.lastFinishedAt || 0);
    nextEligibleAt = Number(s.nextEligibleAt || 0);
    refreshBadge();
  } catch {
    profileApproved = false;
    pausedUntil = 0;
    refreshBadge();
  }
}

const ready = refreshSettings();

chrome.storage.onChanged.addListener((changes) => {
  if (changes.hubUrl) hubUrl = changes.hubUrl.newValue || DEFAULT_HUB;
  if (changes.pausedUntil) {
    pausedUntil = Number(changes.pausedUntil.newValue || 0);
    refreshBadge();
  }
  if (changes.lastFinishedAt) lastFinishedAt = Number(changes.lastFinishedAt.newValue || 0);
  if (changes.nextEligibleAt) nextEligibleAt = Number(changes.nextEligibleAt.newValue || 0);
  if (changes.profileApproved) {
    profileApproved = changes.profileApproved.newValue === true;
    refreshBadge();
    if (profileApproved) drain();
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.storage.local
      .get({ profileApproved: null })
      .then((s) => {
        if (s.profileApproved !== true) {
          return chrome.storage.local.set({ profileApproved: false });
        }
        return null;
      })
      .catch(() => {});
  }
  chrome.alarms.create("drain", { periodInMinutes: 1 });
  ensureOffscreen();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("drain", { periodInMinutes: 1 });
  ensureOffscreen();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "drain") drain();
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  handleMessage(msg)
    .then((result) => reply(result))
    .catch((err) => reply({ ok: false, error: String(err?.message || err) }));
  return true;
});

async function handleMessage(msg) {
  await ready;
  if (msg?.type === "drain") {
    await drain();
    return { ok: true, profileApproved };
  }
  if (msg?.type === "job") {
    await refreshSettings();
    if (!profileApproved) {
      await releaseJob(msg.job?.id);
      return { ok: false, error: "profile not approved" };
    }
    await runGiven(msg.job);
    return { ok: true };
  }
  if (msg?.type === "ask") {
    await ask(msg.q, msg.pro);
    return { ok: true };
  }
  if (msg?.type === "status") {
    await refreshSettings();
    return {
      running,
      pausedUntil,
      hubUrl,
      profileApproved,
      lastFinishedAt,
      nextEligibleAt
    };
  }
  if (msg?.type === "resume") {
    await setPause(0);
    drain();
    return { ok: true };
  }
  return { ok: false, error: "unknown message" };
}

async function ensureOffscreen() {
  try {
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["DOM_SCRAPING"],
      justification: "Keep the local job poller alive while the service worker sleeps."
    });
  } catch {
    /* document already exists */
  }
}

ready.then(ensureOffscreen).catch(() => {});

async function setPause(ts) {
  pausedUntil = ts;
  await chrome.storage.local.set({ pausedUntil: ts });
  refreshBadge();
}

function badge(text) {
  chrome.action.setBadgeText({ text });
  if (text) chrome.action.setBadgeBackgroundColor({ color: "#b3261e" });
}

function refreshBadge() {
  if (!profileApproved) return badge("!");
  if (pausedUntil && Date.now() < pausedUntil) return badge("!");
  return badge("");
}

async function post(payload) {
  try {
    const res = await fetch(`${hubUrl}/result`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`hub ${res.status}`);
    return true;
  } catch (err) {
    console.warn("hub rejected result", err);
    return false;
  }
}

async function releaseJob(id) {
  if (!id) return;
  try {
    await fetch(`${hubUrl}/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id })
    });
  } catch {
    /* a lease can expire on its own if the hub is down */
  }
}

async function ask(q, pro = false) {
  await refreshSettings();
  if (!String(q || "").trim()) throw new Error("empty query");
  if (!profileApproved) {
    throw new Error("This Chrome profile is not approved. Open the extension options and approve the dedicated profile.");
  }
  if (pausedUntil && Date.now() < pausedUntil) {
    throw new Error("The queue is paused after a captcha. Resume it in the extension options.");
  }
  const res = await fetch(`${hubUrl}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ q: String(q).trim(), pro: !!pro })
  });
  if (!res.ok) throw new Error(`hub ${res.status}`);
  drain();
}

function drain() {
  chain = chain
    .then(async () => {
      await refreshSettings();
      await ensureOffscreen();
      if (!profileApproved || running) return;
      if (pausedUntil && Date.now() < pausedUntil) return;
      if (nextEligibleAt && Date.now() < nextEligibleAt) return;

      const job = await fetchNext();
      if (!job?.id) return;

      // Re-read after the round trip: approval, pause, or the gap may have
      // changed while the hub was leasing this job.
      await refreshSettings();
      if (
        !profileApproved ||
        Date.now() < pausedUntil ||
        running ||
        (nextEligibleAt && Date.now() < nextEligibleAt)
      ) {
        await releaseJob(job.id);
        return;
      }
      await execute(job);
    })
    .catch((err) => console.warn("drain failed", err));
  return chain;
}

function runGiven(job) {
  chain = chain
    .then(async () => {
      await refreshSettings();
      if (!job?.id) return;
      if (
        !profileApproved ||
        running ||
        (pausedUntil && Date.now() < pausedUntil) ||
        (nextEligibleAt && Date.now() < nextEligibleAt)
      ) {
        await releaseJob(job.id);
        return;
      }
      await execute(job);
    })
    .catch((err) => console.warn("job failed", err));
  return chain;
}

async function fetchNext() {
  if (!profileApproved) return null;
  try {
    const res = await fetch(`${hubUrl}/next`, { cache: "no-store" });
    if (!res.ok) return null;
    const job = await res.json();
    return job?.id ? job : null;
  } catch {
    return null;
  }
}

async function execute(job) {
  if (handled.has(job.id)) return;
  handled.add(job.id);
  running = true;
  try {
    const out = await runJob(job);
    if (out.blocked) out.error = out.error || out.reason || "blocked";
    const posted = await post({ ...out, id: job.id });
    if (!posted) badge("!");
    if (out.blocked) {
      await setPause(Date.now() + PAUSE_ON_CAPTCHA_MS);
      badge("!");
    }
  } catch (err) {
    const posted = await post({
      id: job.id,
      q: job.q,
      ok: false,
      error: String(err),
      at: Date.now()
    });
    if (!posted) badge("!");
  } finally {
    running = false;
    handled.delete(job.id);
    lastFinishedAt = Date.now();
    nextEligibleAt = lastFinishedAt + MIN_GAP_MS + Math.floor(Math.random() * GAP_JITTER_MS);
    await chrome.storage.local
      .set({ lastFinishedAt, nextEligibleAt })
      .catch(() => {});
    refreshBadge();
  }
}

function askUrl(q, pro) {
  const params = new URLSearchParams({
    q,
    udm: "50",
    hl: "en",
    gl: "us",
    aep: "1",
    ntc: "1"
  });
  if (pro) params.set("arv", "1");
  return `https://www.google.com/search?${params.toString()}`;
}

function headerValue(headers, name) {
  if (!headers) return null;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : null;
}

function decodeBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function cleanText(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}



async function askTab(tabId, message, attempts = 24) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      await sleep(500);
    }
  }
  return null;
}

async function tryDirect(job) {
  // Text-only jobs can be answered by the hub's direct /async/folif (first
  // turn) or /async/folwr (follow-up) client. Image jobs go through the hub's
  // browser-upload client; both use the same dedicated profile cookies, but the
  // image path opens a real AI Mode tab.
  const hasImages = Array.isArray(job.images) && job.images.length > 0;
  if (job.files?.length || job.attachments?.length) return null;
  try {
    const res = await fetch(`${hubUrl}/direct`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: job.id }),
      signal: AbortSignal.timeout(hasImages ? 360000 : 70000)
    });
    const out = await res.json().catch(() => null);
    if (!res.ok || !out?.ok || !String(out.text || "").trim()) {
      console.warn("direct unavailable", out?.error || `hub ${res.status}`);
      return hasImages
        ? {
            ok: false,
            q: job.q,
            error: String(out?.error || `image upload failed (hub ${res.status})`),
            hint: String(out?.hint || ""),
            at: Date.now()
          }
        : null;
    }
    return {
      ok: true,
      q: job.q,
      pro: !!job.pro,
      text: String(out.text),
      sources: Array.isArray(out.sources) ? out.sources : [],
      query: String(out.query || ""),
      title: String(out.title || "Google AI Mode"),
      url: String(out.url || askUrl(job.q, job.pro)),
      encoding: String(out.encoding || ""),
      bytes: Number(out.bytes) || 0,
      via: String(out.via || "direct"),
      extraction: String(out.extraction || ""),
      at: Date.now()
    };
  } catch (err) {
    console.warn("direct transport failed", String(err?.message || err));
    return hasImages
      ? {
          ok: false,
          q: job.q,
          error: String(err?.message || err),
          at: Date.now()
        }
      : null;
  }
}

async function runJob(job) {
  const direct = await tryDirect(job);
  if (direct?.ok) return direct;
  if (Array.isArray(job.images) && job.images.length) {
    return (
      direct || {
        ok: false,
        q: job.q,
        error: "image upload failed and no text-only fallback is allowed",
        at: Date.now()
      }
    );
  }

  const targetUrl = askUrl(job.q, job.pro);
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  const tabId = tab.id;

  const captured = { html: null, encoding: null };
  const waiting = new Map();
  let attached = false;

  const onEvent = (source, method, params) => {
    if (source.tabId !== tabId) return;

    if (
      method === "Network.responseReceived" &&
      /\/async\/(?:folif|folwr)(?:[?/]|$)/.test(String(params?.response?.url || ""))
    ) {
      waiting.set(params.requestId, params.response);
    }

    if (method === "Network.loadingFinished" && waiting.has(params.requestId)) {
      const meta = waiting.get(params.requestId);
      waiting.delete(params.requestId);
      chrome.debugger
        .sendCommand({ tabId }, "Network.getResponseBody", { requestId: params.requestId })
        .then((body) => {
          const html = body.base64Encoded ? decodeBase64(body.body) : body.body;
          // keep the largest capture; follow-up calls can be smaller
          if (!captured.html || html.length > captured.html.length) {
            captured.html = html;
            captured.encoding = headerValue(meta.headers, "content-encoding");
          }
        })
        .catch((err) => console.warn("getResponseBody", err.message));
    }
  };

  try {
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "Network.enable");
    chrome.debugger.onEvent.addListener(onEvent);
    await chrome.tabs.update(tabId, { url: targetUrl });

    const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
    while (!captured.html && Date.now() < deadline) {
      const current = await chrome.tabs.get(tabId).catch(() => null);
      if (!current) break;
      if (String(current.url || "").includes("/sorry/")) break;
      await sleep(300);
    }

    const dom = await askTab(tabId, { type: "extract", timeoutMs: 15000 });

    if (dom?.blocked) {
      return {
        ok: false,
        blocked: true,
        q: job.q,
        reason: dom.reason || "blocked",
        url: targetUrl
      };
    }

    if (!dom?.ok) {
      return {
        ok: false,
        q: job.q,
        error: dom?.error || "no AI Mode answer captured",
        url: targetUrl,
        at: Date.now()
      };
    }

    const text = cleanText(dom.text);
    if (!text) {
      return {
        ok: false,
        q: job.q,
        error: dom.error || "no answer captured",
        url: targetUrl,
        at: Date.now()
      };
    }

    const via = [captured.html ? "debugger" : null, dom?.ok ? "dom" : null]
      .filter(Boolean)
      .join("+");

    return {
      ok: true,
      q: job.q,
      pro: !!job.pro,
      text,
      sources: dom?.ok ? dom.sources || [] : [],
      query: dom?.query || "",
      title: dom?.title || "",
      url: dom?.url || targetUrl,
      encoding: captured.encoding,
      bytes: captured.html ? captured.html.length : 0,
      via,
      raw: captured.html || null,
      at: Date.now()
    };
  } finally {
    chrome.debugger.onEvent.removeListener(onEvent);
    if (attached) {
      try {
        await chrome.debugger.sendCommand({ tabId }, "Network.disable");
      } catch {
        /* tab may be gone */
      }
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        /* already detached */
      }
    }
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      /* already closed */
    }
  }
}
