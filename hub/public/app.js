"use strict";

// app.js - the chat console for the local hub.
// Everything rendered here is local data; the only network calls go to the
// hub on this origin. No external scripts, no HTML from stored answers.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const els = {
  connection: $("#connection"),
  queue: $("#queue"),
  rail: $("#rail"),
  count: $("#count"),
  chatList: $("#chat-list"),
  chatEmpty: $("#chat-empty"),
  chatEmptyText: $("#chat-empty-text"),
  clearSearch: $("#clear-search"),
  search: $("#search"),
  searchToggle: $("#search-toggle"),
  newChat: $("#new-chat"),
  chatTitle: $("#chat-title"),
  chatMeta: $("#chat-meta"),
  chatLive: $("#chat-live"),
  thread: $("#thread"),
  threadInner: $("#thread-inner"),
  form: $("#f"),
  q: $("#q"),
  pro: $("#pro"),
  go: $("#go"),
  attach: $("#attach"),
  files: $("#files"),
  attachments: $("#attachments"),
  formNote: $("#form-note"),
  live: $("#live")
};

const state = {
  chats: [],
  totalChats: 0,
  matchedChats: 0,
  activeChatId: new URLSearchParams(location.search).get("chat") || "",
  chat: null,
  pending: 0,
  connected: false,
  loaded: false,
  hubError: "",
  chatError: "",
  chatMissing: false,
  search: new URLSearchParams(location.search).get("q") || "",
  files: [],
  sending: false,
  polling: false,
  reloadQueued: false,
  pollTimer: 0,
  searchTimer: 0,
  lastRailSig: "",
  lastThreadSig: "",
  forceScroll: false,
  forceAnswerTop: false,
  lastAssistantId: "",
  pendingSeen: false,
  pendingWaitChatId: "",
  railScrolledTo: "",
  drafts: new Map()
};

const JUNK_URL = /(policies\.google\.com|support\.google\.com\/legal|google\.[a-z.]+\/aclk)/i;
const DISCLAIMER =
  /^(AI can make mistakes.*|Generative AI is experimental.*|Google can make mistakes.*|Learn more( about.*)?)$/i;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const MAX_FILES = 6;
const SUPPORTED = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm",
  ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".rb",
  ".go", ".rs", ".java", ".kt", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".cs", ".php", ".sh", ".ps1", ".bat", ".cmd", ".xml", ".yml", ".yaml",
  ".toml", ".ini", ".cfg", ".log", ".sql", ".tex", ".pdf", ".docx",
  ".xlsx", ".pptx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
  ".avif", ".heic", ".heif", ".tif", ".tiff"
]);
const SUPPORTED_LABEL = "text, image, pdf, word, excel or powerpoint";

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

function extOf(name) {
  const value = String(name || "").toLowerCase();
  const index = value.lastIndexOf(".");
  return index >= 0 ? value.slice(index) : "";
}

function clip(value, limit) {
  const text = String(value || "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function stamp(ms) {
  const value = Number(ms);
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, { day: "2-digit", month: "short" });
  }
  return date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

function isoStamp(ms) {
  const value = Number(ms);
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function shortSize(bytes) {
  const value = Number(bytes) || 0;
  if (!value) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) {
    const kb = value / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function sourceHost(url) {
  try {
    return new URL(String(url || "")).hostname.replace(/^www\./i, "");
  } catch {
    return String(url || "");
  }
}

function sourceTitle(value, url) {
  return clip(String(value || "").replace(/\s+/g, " ").trim() || sourceHost(url), 180);
}

function realSources(item) {
  const seen = new Set();
  const out = [];
  for (const source of Array.isArray(item?.sources) ? item.sources : []) {
    const url = String(source?.url || "").trim();
    if (!/^https?:/i.test(url) || JUNK_URL.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: sourceTitle(source?.title, url) });
    if (out.length >= 16) break;
  }
  return out;
}

function failureText(message) {
  const reason = String(message?.error || "").toLowerCase();
  let text = "The capture failed.";
  if (/stalled|captcha|verify|\/sorry|sign in/.test(reason)) {
    text = "Google asked for a sign-in or verification, so the capture stopped.";
  } else if (/timeout|timed out/.test(reason)) {
    text = "The capture timed out.";
  } else if (/hub|network|fetch/.test(reason)) {
    text = "The answer could not be stored locally.";
  } else if (/no answer|empty|malformed/.test(reason)) {
    text = "The page loaded, but no answer was found in it.";
  }
  return `${text} Your question is still here; use it again to retry.`;
}

/* ---------- inline rendering ---------- */

function inline(text) {
  const fragment = document.createDocumentFragment();
  const pattern =
    /\[([^\]]{1,180})\]\((https?:\/\/[^)\s]+)\)|(\*\*[^*\n]+\*\*)|(`[^`\n]+`)|(https?:\/\/[^\s<>"'`]+)/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) fragment.append(text.slice(last, match.index));
    if (match[1] && match[2]) {
      const anchor = document.createElement("a");
      anchor.href = match[2];
      anchor.target = "_blank";
      anchor.rel = "noreferrer noopener";
      anchor.textContent = match[1];
      fragment.append(anchor);
    } else if (match[3]) {
      const strong = document.createElement("strong");
      strong.textContent = match[3].slice(2, -2);
      fragment.append(strong);
    } else if (match[4]) {
      const code = document.createElement("code");
      code.textContent = match[4].slice(1, -1);
      fragment.append(code);
    } else if (match[5]) {
      let url = match[5];
      let suffix = "";
      const trailing = url.match(/[).,;:!?]+$/);
      if (trailing) {
        suffix = trailing[0];
        url = url.slice(0, -suffix.length);
      }
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.target = "_blank";
      anchor.rel = "noreferrer noopener";
      anchor.textContent = url;
      fragment.append(anchor);
      if (suffix) fragment.append(suffix);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) fragment.append(text.slice(last));
  return fragment;
}

function blocksFor(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let paragraph = [];
  let list = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const joined = paragraph.join(" ").replace(/\s+/g, " ").trim();
    paragraph = [];
    if (joined && !DISCLAIMER.test(joined)) blocks.push(joined);
  };

  const flushList = () => {
    if (list && list.items.length) blocks.push(list);
    list = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = raw.trim();

    if (/^```/.test(line)) {
      flushParagraph();
      flushList();
      const code = [];
      index += 1;
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index]);
        index += 1;
      }
      blocks.push({ type: "code", text: code.join("\n").replace(/\s+$/, "") });
      continue;
    }

    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^[-*_]{3,}$/.test(line)) {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ type: "heading", text: heading[1].trim() });
      continue;
    }

    const listMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (listMatch) {
      flushParagraph();
      const ordered = /^\d/.test(line);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { type: "list", ordered, items: [] };
      }
      list.items.push(listMatch[1].trim());
      continue;
    }

    if (list) {
      if (/^\s{2,}\S/.test(raw)) {
        list.items[list.items.length - 1] += ` ${line}`;
        continue;
      }
      flushList();
    }

    paragraph.push(line);
  }

  flushParagraph();
  flushList();
  return blocks;
}

function answerBodyNode(text) {
  const body = document.createElement("div");
  body.className = "answer__body";
  const blocks = blocksFor(text);
  if (!blocks.length) {
    const empty = document.createElement("p");
    empty.textContent = "The capture is empty.";
    body.append(empty);
    return body;
  }

  for (const block of blocks) {
    if (typeof block === "string") {
      const p = document.createElement("p");
      p.append(inline(block));
      body.append(p);
    } else if (block.type === "heading") {
      const heading = document.createElement("h3");
      heading.append(inline(block.text));
      body.append(heading);
    } else if (block.type === "list") {
      const list = document.createElement(block.ordered ? "ol" : "ul");
      for (const item of block.items) {
        const li = document.createElement("li");
        li.append(inline(item));
        list.append(li);
      }
      body.append(list);
    } else if (block.type === "code") {
      const wrap = document.createElement("div");
      wrap.className = "code";
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = block.text;
      pre.append(code);
      wrap.append(pre);
      body.append(wrap);
    }
  }
  return body;
}

function plainFor(item) {
  const chunks = [];
  for (const block of blocksFor(item?.text)) {
    if (typeof block === "string") chunks.push(block);
    else if (block.type === "heading") chunks.push(block.text);
    else if (block.type === "list") {
      chunks.push(
        block.items
          .map((entry, index) => `${block.ordered ? `${index + 1}. ` : "- "}${entry}`)
          .join("\n")
      );
    } else if (block.type === "code") {
      chunks.push(`\`\`\`\n${block.text}\n\`\`\``);
    }
  }
  const sources = realSources(item);
  if (sources.length) {
    chunks.push(
      `Sources\n${sources
        .map((source, index) => `${index + 1}. ${source.title}\n${source.url}`)
        .join("\n")}`
    );
  }
  return chunks.join("\n\n").trim();
}

function metaFor(message) {
  const parts = [];
  if (message.turn) parts.push(`turn ${message.turn}`);
  if (message.historyTurns > 0) {
    if (message.contextTurns >= message.historyTurns) {
      parts.push(`${plural(message.contextTurns, "prior turn")} sent`);
    } else if (message.contextTurns > 0) {
      parts.push(`${message.contextTurns} of ${message.historyTurns} prior turns sent`);
    } else {
      parts.push("no prior context fit");
    }
  } else {
    parts.push("fresh context");
  }
  if (message.via) parts.push(message.via);
  if (message.bytes) parts.push(shortSize(message.bytes));
  return parts.join(" · ");
}

/* ---------- DOM builders ---------- */

function sourceListNode(message) {
  const sources = realSources(message);
  if (!sources.length) return null;
  const section = document.createElement("section");
  section.className = "sources";
  section.setAttribute("aria-label", "Sources for this answer");

  const title = document.createElement("h3");
  title.className = "sources__title";
  title.textContent = `sources · ${sources.length}`;
  section.append(title);

  const list = document.createElement("ol");
  list.className = "sources__list";
  for (const source of sources) {
    const item = document.createElement("li");
    item.className = "sources__item";
    const anchor = document.createElement("a");
    anchor.className = "sources__link";
    anchor.href = source.url;
    anchor.target = "_blank";
    anchor.rel = "noreferrer noopener";
    anchor.textContent = source.title;

    const domain = document.createElement("span");
    domain.className = "sources__domain";
    domain.textContent = sourceHost(source.url);
    item.append(anchor, domain);
    list.append(item);
  }
  section.append(list);
  return section;
}

function fileChip(file) {
  const anchor = document.createElement("a");
  anchor.className = "file-chip";
  anchor.href = file.url;
  anchor.target = "_blank";
  anchor.rel = "noreferrer noopener";
  anchor.title = `${file.name} · ${file.kind || "file"} · ${shortSize(file.size) || "stored"}`;

  const name = document.createElement("span");
  name.className = "file-chip__name";
  name.textContent = file.name;

  const meta = document.createElement("span");
  meta.className = "file-chip__meta";
  meta.textContent = `${file.kind || "file"} · ${shortSize(file.size) || "stored"}`;
  anchor.append(name, meta);
  return anchor;
}

function turnNode(message) {
  const article = document.createElement("article");
  article.className = `turn turn--${message.role}`;
  article.dataset.id = message.id;

  const role = document.createElement("div");
  role.className = "turn__role";
  const who = document.createElement("span");
  who.textContent = message.role === "user" ? "you" : "ai mode";
  const time = document.createElement("time");
  time.dateTime = isoStamp(message.at);
  time.textContent = stamp(message.at) || "";
  role.append(who, time);

  const content = document.createElement("div");
  content.className = "turn__content";

  if (message.role === "user") {
    const text = document.createElement("p");
    text.className = "turn__text";
    text.textContent = message.text || "";
    content.append(text);
    if (Array.isArray(message.files) && message.files.length) {
      const files = document.createElement("div");
      files.className = "files";
      for (const file of message.files) files.append(fileChip(file));
      content.append(files);
    }
  } else {
    const ok = message.ok !== false;
    if (ok) {
      content.append(answerBodyNode(message.text));
      const sources = sourceListNode(message);
      if (sources) content.append(sources);
    } else {
      const fail = document.createElement("p");
      fail.className = "turn__fail";
      fail.textContent = failureText(message);
      content.append(fail);
    }

    const meta = document.createElement("p");
    meta.className = "turn__meta";
    meta.textContent = metaFor(message);
    content.append(meta);

    const foot = document.createElement("div");
    foot.className = "turn__foot";
    if (ok) {
      const copy = document.createElement("button");
      copy.className = "btn btn--quiet btn--small";
      copy.type = "button";
      copy.dataset.copy = message.id;
      copy.textContent = "copy answer";
      foot.append(copy);
    } else {
      const retry = document.createElement("button");
      retry.className = "btn btn--quiet btn--small";
      retry.type = "button";
      retry.dataset.retry = message.id;
      retry.textContent = "use question again";
      foot.append(retry);
    }
    const status = document.createElement("span");
    status.className = "turn__status";
    status.setAttribute("aria-live", "polite");
    foot.append(status);
    content.append(foot);
  }

  article.append(role, content);
  return article;
}

function pendingNode() {
  const pending = state.chat?.pending;
  if (!pending) return null;
  const article = document.createElement("article");
  article.className = "turn turn--assistant turn--pending";

  const role = document.createElement("div");
  role.className = "turn__role";
  const who = document.createElement("span");
  who.textContent = "ai mode";
  const time = document.createElement("time");
  time.textContent = pending.leased ? "working" : "waiting";
  role.append(who, time);

  const content = document.createElement("div");
  content.className = "turn__content";
  const line = document.createElement("p");
  line.className = "pending__line";
  line.textContent = pending.leased
    ? "AI Mode is working in a background tab. The answer will land here."
    : "Queued. Waiting for the approved extension profile to pick this up.";
  const note = document.createElement("p");
  note.className = "pending__note";
  note.dataset.since = String(pending.since || pending.created || Date.now());
  note.dataset.leased = pending.leased ? "true" : "false";
  content.append(line, note);
  article.append(role, content);
  return article;
}

function welcomeNode() {
  const wrap = document.createElement("div");
  wrap.className = "welcome";
  const eyebrow = document.createElement("p");
  eyebrow.className = "welcome__eyebrow";
  eyebrow.textContent = "private · local · one conversation at a time";
  const title = document.createElement("h2");
  title.textContent = "A conversation, kept local.";
  const intro = document.createElement("p");
  intro.append(
    document.createTextNode("Every chat keeps its own history. Click a chat in the list to continue it; "),
    Object.assign(document.createElement("strong"), { textContent: "its earlier turns are sent with your next message" }),
    document.createTextNode(".")
  );
  const files = document.createElement("p");
  files.append(
    document.createTextNode("This composer starts a new chat. Attach "),
    Object.assign(document.createElement("strong"), { textContent: "text, PDF, Word, Excel or PowerPoint" }),
    document.createTextNode(" files and the hub extracts their text before queueing.")
  );
  wrap.append(eyebrow, title, intro, files);
  return wrap;
}

function loadingNode() {
  const box = document.createElement("div");
  box.className = "state";
  box.id = "loading";
  box.setAttribute("aria-hidden", "true");
  for (const className of ["skeleton skeleton--title", "skeleton", "skeleton skeleton--short"]) {
    const line = document.createElement("div");
    line.className = className;
    box.append(line);
  }
  return box;
}

function errorNode(title, message, options = {}) {
  const box = document.createElement("div");
  box.className = "state state--error";
  const heading = document.createElement("h2");
  heading.textContent = title;
  const copy = document.createElement("p");
  copy.textContent = message;
  box.append(heading, copy);
  if (options.retry !== false) {
    const retry = document.createElement("button");
    retry.className = "btn btn--quiet";
    retry.type = "button";
    retry.dataset.loadRetry = "true";
    retry.textContent = "try again";
    box.append(retry);
  }
  if (options.newChat) {
    const fresh = document.createElement("button");
    fresh.className = "btn btn--quiet";
    fresh.type = "button";
    fresh.dataset.newChat = "true";
    fresh.textContent = "start a new chat";
    box.append(fresh);
  }
  return box;
}

/* ---------- rendering ---------- */

function setNote(text, tone = "") {
  if (!els.formNote) return;
  els.formNote.textContent = text || "";
  if (tone) els.formNote.dataset.state = tone;
  else els.formNote.removeAttribute("data-state");
}

function renderStatus() {
  if (!state.loaded) {
    els.connection.textContent = "connecting";
    els.connection.dataset.state = "connecting";
  } else if (state.connected) {
    els.connection.textContent = "hub online";
    els.connection.dataset.state = "online";
  } else {
    els.connection.textContent = "hub offline";
    els.connection.dataset.state = "offline";
  }
  els.queue.textContent = `${state.pending} queued`;
}

function renderRail() {
  const signature = JSON.stringify({
    chats: state.chats.map((chat) => [
      chat.id,
      chat.title,
      chat.updated,
      chat.turns,
      chat.pending,
      chat.failed
    ]),
    active: state.activeChatId,
    search: state.search,
    total: state.totalChats,
    matched: state.matchedChats,
    loaded: state.loaded,
    error: state.hubError
  });
  if (signature === state.lastRailSig) return;
  state.lastRailSig = signature;

  if (!state.loaded) els.count.textContent = "—";
  else if (state.search) els.count.textContent = `${state.matchedChats} of ${state.totalChats}`;
  else els.count.textContent = String(state.totalChats);

  const fragment = document.createDocumentFragment();
  for (const chat of state.chats) {
    const anchor = document.createElement("a");
    anchor.className = "chat-item";
    anchor.dataset.chatId = chat.id;
    const params = new URLSearchParams();
    params.set("chat", chat.id);
    if (state.search) params.set("q", state.search);
    anchor.href = `?${params.toString()}`;
    if (chat.id === state.activeChatId) anchor.setAttribute("aria-current", "page");

    const title = document.createElement("span");
    title.className = "chat-item__title";
    title.textContent = chat.title || "untitled chat";

    const meta = document.createElement("span");
    meta.className = "chat-item__meta";
    const time = document.createElement("time");
    time.dateTime = isoStamp(chat.updated);
    time.textContent = stamp(chat.updated);
    const turns = document.createElement("span");
    turns.textContent = plural(chat.turns || 0, "turn");
    meta.append(time, turns);
    if (chat.pending) {
      const pending = document.createElement("span");
      pending.className = "chat-item__pending";
      pending.textContent = "queued";
      meta.append(pending);
    } else if (chat.failed) {
      const failed = document.createElement("span");
      failed.className = "chat-item__failed";
      failed.textContent = "failed";
      meta.append(failed);
    }

    anchor.append(title, meta);
    fragment.append(anchor);
  }
  els.chatList.replaceChildren(fragment);
  if (state.activeChatId && state.railScrolledTo !== state.activeChatId) {
    const active = els.chatList.querySelector('[aria-current="page"]');
    if (active) {
      active.scrollIntoView({ block: "nearest", inline: "center" });
      state.railScrolledTo = state.activeChatId;
    }
  }

  let empty = "";
  if (state.loaded && state.search && state.matchedChats === 0) {
    empty = state.totalChats ? "No chat matches that search." : "No chats yet.";
  } else if (state.loaded && !state.totalChats) {
    empty = state.hubError ? "No chats loaded." : "No chats yet. Send the first message below.";
  }
  els.chatEmpty.hidden = !empty;
  if (els.chatEmptyText) els.chatEmptyText.textContent = empty;
  if (els.clearSearch) els.clearSearch.hidden = !(state.loaded && state.search && state.matchedChats === 0);
}

function renderHeader() {
  let title = "ask ai mode";
  let meta = "A new chat starts fresh. Earlier chats keep their own context.";
  let placeholder = "what should ai mode answer?";

  if (state.activeChatId) {
    placeholder = "continue this chat…";
    if (state.chatError) {
      title = "conversation";
      meta = state.chatError;
      placeholder = "start a new chat to ask again";
    } else if (!state.chat) {
      title = "reading the chat…";
      meta = "Fetching this conversation from the local hub.";
      placeholder = "loading this chat…";
    } else {
      title = state.chat.title || "untitled chat";
      const turns = Number(state.chat.turns) || 0;
      const context =
        turns > 1
          ? `${plural(turns - 1, "prior turn")} are sent with each new message`
          : "no earlier turns are sent yet";
      meta = `${plural(turns, "turn")} here · ${context}`;
      if (state.chat.pending) meta += " · AI Mode is answering";
      placeholder = state.chat.pending ? "waiting for the current answer…" : "continue this chat…";
    }
  }

  els.chatTitle.textContent = title;
  els.chatTitle.title = title;
  els.chatMeta.textContent = meta;
  els.chatLive.hidden = !state.chat?.pending;
  els.q.placeholder = placeholder;
  document.title =
    state.activeChatId && state.chat ? `${state.chat.title || "chat"} · AI Mode Bridge` : "AI Mode Bridge: chats";
}

function renderThread() {
  const messageSignature = (state.chat?.messages || [])
    .map(
      (message) =>
        `${message.id}:${message.role}:${String(message.text || "").length}:${message.ok ? 1 : 0}:` +
        `${(message.sources || []).length}:${(message.files || []).length}`
    )
    .join(",");
  const signature = JSON.stringify({
    active: state.activeChatId,
    loaded: state.loaded,
    chatError: state.chatError,
    hubError: state.hubError,
    messages: messageSignature,
    pending: state.chat?.pending
      ? [state.chat.pending.id, state.chat.pending.since, state.chat.pending.leased]
      : null
  });
  if (signature === state.lastThreadSig) return;
  state.lastThreadSig = signature;

  const nearBottom =
    els.thread.scrollHeight - els.thread.scrollTop - els.thread.clientHeight < 140;
  const previousTop = els.thread.scrollTop;
  const fragment = document.createDocumentFragment();
  let lastAssistant = null;
  let lastAssistantNode = null;

  if (!state.activeChatId) {
    if (!state.loaded) fragment.append(loadingNode());
    else if (state.hubError) {
      fragment.append(
        errorNode(
          "The hub did not answer.",
          `${state.hubError} Start the local hub with run-hub.cmd, then try again.`
        )
      );
    } else fragment.append(welcomeNode());
  } else if (state.chatError) {
    fragment.append(
      errorNode("This chat could not be opened.", state.chatError, {
        retry: !state.chatMissing,
        newChat: state.chatMissing
      })
    );
  } else if (!state.chat) {
    if (state.hubError) {
      fragment.append(
        errorNode("The hub did not answer.", `${state.hubError} The last loaded copy is not available.`)
      );
    } else fragment.append(loadingNode());
  } else if (!state.chat.messages.length) {
    fragment.append(welcomeNode());
  } else {
    for (const message of state.chat.messages) {
      const node = turnNode(message);
      if (message.role === "assistant") {
        lastAssistant = message;
        lastAssistantNode = node;
      }
      fragment.append(node);
    }
    const pending = pendingNode();
    if (pending) fragment.append(pending);
    if (state.hubError) {
      const alert = document.createElement("p");
      alert.className = "thread__alert";
      alert.textContent = "The hub is offline. This is the last loaded copy.";
      fragment.append(alert);
    }
  }

  if (state.chat?.pending) state.pendingSeen = true;
  if (lastAssistant && state.pendingSeen && lastAssistant.id !== state.lastAssistantId) {
    announce(
      lastAssistant.ok === false
        ? `Capture failed in ${state.chat.title}.`
        : `New answer in ${state.chat.title}.`
    );
    state.pendingSeen = false;
  }
  if (lastAssistant) state.lastAssistantId = lastAssistant.id;

  els.threadInner.replaceChildren(fragment);

  requestAnimationFrame(() => {
    if (state.forceAnswerTop && lastAssistantNode) {
      // Opening a chat is a reading action, not a new-message action. Put the
      // start of the latest answer at the top of the thread instead of the
      // source list at its end.
      const answerTop =
        lastAssistantNode.getBoundingClientRect().top -
        els.thread.getBoundingClientRect().top +
        els.thread.scrollTop;
      els.thread.scrollTop = Math.max(0, answerTop - 8);
      state.forceAnswerTop = false;
    } else if (state.forceScroll || nearBottom) {
      els.thread.scrollTop = els.thread.scrollHeight;
      state.forceScroll = false;
    } else {
      els.thread.scrollTop = previousTop;
    }
    updatePendingNotes();
  });
}

function announce(text) {
  if (!els.live) return;
  els.live.textContent = "";
  requestAnimationFrame(() => {
    els.live.textContent = text;
  });
}

function updatePendingNotes() {
  const note = $(".pending__note", els.threadInner);
  if (!note) return;
  const since = Number(note.dataset.since) || Date.now();
  const elapsed = Math.max(0, Math.round((Date.now() - since) / 1000));
  const leased = note.dataset.leased === "true";
  if (leased) {
    note.textContent =
      elapsed > 90
        ? "Still working. A capture can take up to a minute; a stale lease retries after five minutes."
        : "Reading the page in the background. This stays in the same chat.";
  } else if (elapsed < 18) {
    note.textContent =
      "The dedicated profile will try the direct endpoint first; a background tab is used only if that fails.";
  } else if (elapsed < 60) {
    note.textContent = "Still queued. Check that the dedicated profile is approved in the extension options.";
  } else {
    note.textContent = "Still queued. Check the extension and hub; a stale lease retries after five minutes.";
  }
}

function renderAttachments() {
  const fragment = document.createDocumentFragment();
  for (const file of state.files) {
    const chip = document.createElement("span");
    chip.className = "attachment";
    const name = document.createElement("span");
    name.className = "attachment__name";
    name.textContent = file.name;
    const size = document.createElement("span");
    size.className = "attachment__size";
    size.textContent = shortSize(file.size);
    const remove = document.createElement("button");
    remove.className = "attachment__remove";
    remove.type = "button";
    remove.dataset.removeFile = file.key;
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.textContent = "×";
    chip.append(name, size, remove);
    fragment.append(chip);
  }
  els.attachments.replaceChildren(fragment);
  els.attachments.hidden = !state.files.length;
}

function renderComposer() {
  const waitingForChat = !!state.activeChatId && !state.chat && !state.chatError && !state.hubError;
  const blocked = state.sending || state.chatMissing || waitingForChat || !!state.chat?.pending;
  els.go.disabled = blocked;
  els.go.setAttribute("aria-busy", state.sending ? "true" : "false");
  els.attach.disabled = state.sending || state.chatMissing || waitingForChat;
  els.form.setAttribute("aria-busy", state.sending ? "true" : "false");
  els.go.textContent = state.sending ? "sending…" : "send";
  if (state.chat?.pending) {
    els.go.title = "Wait for the current answer, or start a new chat.";
    els.q.title = "This chat is waiting for an answer.";
  } else {
    els.go.removeAttribute("title");
    els.q.removeAttribute("title");
  }
}

function renderAll() {
  renderStatus();
  renderRail();
  renderHeader();
  renderThread();
  renderComposer();
}

/* ---------- data ---------- */

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { cache: "no-store", ...options });
  } catch {
    const error = new Error(
      "The local hub is not reachable. Start it with run-hub.cmd and try again."
    );
    error.offline = true;
    throw error;
  }
  const type = response.headers.get("content-type") || "";
  let data = null;
  if (type.includes("application/json")) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => "");
  }
  if (!response.ok) {
    const error = new Error(
      (data && typeof data === "object" && data.error) || `The hub returned ${response.status}.`
    );
    error.status = response.status;
    throw error;
  }
  return data;
}

function schedulePoll(delay) {
  clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(() => load(false), delay);
}

async function load(immediate = false) {
  if (state.polling) {
    if (immediate) state.reloadQueued = true;
    return;
  }
  if (document.hidden && !immediate) {
    schedulePoll(10000);
    return;
  }

  clearTimeout(state.pollTimer);
  state.polling = true;
  const requestedChatId = state.activeChatId;
  const params = new URLSearchParams({ limit: "200" });
  if (state.search.trim()) params.set("q", state.search.trim());

  try {
    const chatListPromise = request(`/chats?${params.toString()}`);
    const healthPromise = request("/health");
    const chatPromise = requestedChatId
      ? request(`/chats/${encodeURIComponent(requestedChatId)}`).then(
          (value) => ({ value }),
          (error) => ({ error })
        )
      : Promise.resolve(null);

    const [chatList, health, chatResult] = await Promise.all([
      chatListPromise,
      healthPromise,
      chatPromise
    ]);

    state.chats = Array.isArray(chatList?.items) ? chatList.items : [];
    state.totalChats = Number(chatList?.total) || state.chats.length;
    state.matchedChats = Number(chatList?.matched) || state.chats.length;
    state.pending = Number(health?.pending) || 0;
    state.connected = true;
    state.hubError = "";
    state.loaded = true;

    if (state.activeChatId !== requestedChatId) {
      state.reloadQueued = true;
    } else if (!requestedChatId) {
      state.chat = null;
      state.chatError = "";
      state.chatMissing = false;
    } else if (chatResult?.error) {
      state.chat = null;
      state.chatMissing = chatResult.error.status === 404;
      state.chatError = state.chatMissing
        ? "This chat is not in the hub. It may have been removed."
        : chatResult.error.message || "The hub could not load this chat.";
    } else {
      state.chat = chatResult?.value?.chat || null;
      state.chatError = state.chat ? "" : "The hub returned no chat.";
      state.chatMissing = false;
      if (state.pendingWaitChatId === state.activeChatId && state.chat && !state.chat.pending) {
        const last = [...(state.chat.messages || [])].reverse().find((message) => message.role === "assistant");
        if (last) {
          setNote(
            last.ok === false ? "Capture failed. See the answer above." : "Answer received.",
            last.ok === false ? "error" : "ok"
          );
        } else {
          setNote("The queued turn is no longer pending, but no answer was stored.", "error");
        }
        state.pendingWaitChatId = "";
      }
    }
  } catch (error) {
    state.connected = false;
    state.loaded = true;
    state.hubError = error.message || "The local hub is not reachable.";
    if (state.activeChatId === requestedChatId && !state.chat) state.chatError = "";
  } finally {
    state.polling = false;
    renderAll();
    if (state.reloadQueued) {
      state.reloadQueued = false;
      schedulePoll(30);
    } else {
      const delay = state.hubError
        ? 5000
        : state.sending
          ? 1100
          : state.chat?.pending
            ? 1500
            : 4000;
      schedulePoll(delay);
    }
  }
}

/* ---------- composer actions ---------- */

function draftKey() {
  return state.activeChatId || "__new";
}

function saveDraft() {
  if (!els.q) return;
  state.drafts.set(draftKey(), {
    text: els.q.value,
    pro: els.pro.checked,
    files: state.files.slice()
  });
}

function restoreDraft() {
  const draft = state.drafts.get(draftKey());
  els.q.value = draft?.text || "";
  els.pro.checked = !!draft?.pro;
  state.files = Array.isArray(draft?.files) ? draft.files.slice() : [];
  renderAttachments();
  setNote("");
}

function updateUrl(push) {
  const url = new URL(location.href);
  if (state.activeChatId) url.searchParams.set("chat", state.activeChatId);
  else url.searchParams.delete("chat");
  if (state.search.trim()) url.searchParams.set("q", state.search.trim());
  else url.searchParams.delete("q");
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (push) history.pushState({ chat: state.activeChatId || "" }, "", href);
  else history.replaceState({ chat: state.activeChatId || "" }, "", href);
}

function openChat(id, push = true) {
  if (!id) return;
  if (state.activeChatId === id) {
    if (push) updateUrl(true);
    return;
  }
  saveDraft();
  state.activeChatId = id;
  state.chat = null;
  state.chatError = "";
  state.chatMissing = false;
  state.lastThreadSig = "";
  state.lastAssistantId = "";
  state.pendingSeen = false;
  state.forceScroll = false;
  state.forceAnswerTop = true;
  updateUrl(push);
  restoreDraft();
  renderAll();
  load(true);
}

function startNewChat() {
  saveDraft();
  state.activeChatId = "";
  state.chat = null;
  state.chatError = "";
  state.chatMissing = false;
  state.hubError = "";
  state.search = "";
  els.search.value = "";
  els.rail.dataset.search = "closed";
  els.searchToggle.setAttribute("aria-expanded", "false");
  state.lastThreadSig = "";
  state.lastAssistantId = "";
  state.pendingSeen = false;
  state.forceScroll = false;
  state.forceAnswerTop = false;
  updateUrl(true);
  restoreDraft();
  renderAll();
  load(true);
  els.q.focus();
}

function clearSearch() {
  state.search = "";
  els.search.value = "";
  els.rail.dataset.search = "closed";
  els.searchToggle.setAttribute("aria-expanded", "false");
  updateUrl(false);
  load(true);
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("could not read file"));
    reader.readAsDataURL(file);
  });
}

async function addFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  const errors = [];
  let total = state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

  for (const file of incoming) {
    const extension = extOf(file.name);
    if (!SUPPORTED.has(extension)) {
      errors.push(`${file.name}: unsupported. Use ${SUPPORTED_LABEL}.`);
      continue;
    }
    if (!file.size) {
      errors.push(`${file.name}: the file is empty.`);
      continue;
    }
    if (file.size > MAX_FILE) {
      errors.push(`${file.name}: larger than 8 MB.`);
      continue;
    }
    if (state.files.length >= MAX_FILES) {
      errors.push(`Attach at most ${MAX_FILES} files.`);
      break;
    }
    if (total + file.size > MAX_TOTAL) {
      errors.push("Attachments are larger than 12 MB in total.");
      break;
    }
    try {
      const dataUrl = await readAsDataURL(file);
      const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
      if (!data) throw new Error("empty data");
      state.files.push({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        size: file.size,
        type: file.type || "",
        data
      });
      total += file.size;
    } catch {
      errors.push(`${file.name}: could not be read.`);
    }
  }

  renderAttachments();
  saveDraft();
  if (errors.length) setNote(errors.join(" "), "error");
  else if (state.files.length) {
    setNote(
      `${plural(state.files.length, "file")} ready. The hub will extract the text when you send.`,
      "ok"
    );
  }
}

function removeFile(key) {
  state.files = state.files.filter((file) => file.key !== key);
  renderAttachments();
  saveDraft();
  setNote(state.files.length ? `${plural(state.files.length, "file")} ready.` : "");
  els.files.value = "";
}

async function submit(event) {
  event.preventDefault();
  if (state.sending) return;
  const text = els.q.value.trim();
  if (!text) {
    setNote("Type a message first.", "error");
    els.q.focus();
    return;
  }
  if (state.chatMissing) {
    setNote("Start a new chat; this conversation is not in the hub.", "error");
    return;
  }
  if (state.chat?.pending) {
    setNote("Wait for the current answer, or start a new chat.", "error");
    return;
  }
  if (state.activeChatId && !state.chat) {
    setNote(state.hubError || state.chatError || "This chat is still loading.", "error");
    return;
  }

  const oldKey = draftKey();
  state.sending = true;
  renderComposer();
  setNote(
    state.files.length
      ? `Reading ${plural(state.files.length, "file")} and queueing this turn…`
      : "Queueing this turn…"
  );

  const payload = { q: text, pro: els.pro.checked };
  if (state.activeChatId) payload.chatId = state.activeChatId;
  if (state.files.length) {
    payload.files = state.files.map((file) => ({
      name: file.name,
      type: file.type,
      data: file.data
    }));
  }

  try {
    const result = await request("/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    state.drafts.delete(oldKey);
    els.q.value = "";
    state.files = [];
    renderAttachments();
    state.sending = false;
    state.activeChatId = result.chatId;
    state.chat = null;
    state.chatError = "";
    state.chatMissing = false;
    state.lastThreadSig = "";
    state.lastAssistantId = "";
    state.pendingSeen = false;
    state.forceScroll = true;
    state.forceAnswerTop = false;
    state.pendingWaitChatId = result.chatId;
    updateUrl(true);
    setNote("Queued. The approved extension profile will answer in this chat.", "ok");
    renderAll();
    load(true);
  } catch (error) {
    setNote(`Could not queue this turn: ${error.message}`, "error");
    state.sending = false;
    renderComposer();
  } finally {
    state.sending = false;
    renderComposer();
  }
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Clipboard permission can be denied even on localhost. The textarea
      // fallback still works inside a click handler.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "1px";
  area.style.height = "1px";
  area.style.opacity = "0";
  document.body.append(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("copy failed");
}

async function copyAnswer(id, button) {
  const message = state.chat?.messages.find((item) => item.id === id);
  if (!message) return;
  const text = plainFor(message);
  if (!text) {
    setNote("There is no answer text to copy.", "error");
    return;
  }
  const status = button.closest(".turn")?.querySelector(".turn__status");
  try {
    await copyText(text);
    button.textContent = "copied";
    if (status) {
      status.textContent = "answer and sources copied.";
      status.removeAttribute("data-state");
    }
    setTimeout(() => {
      if (button.isConnected) button.textContent = "copy answer";
      if (status?.isConnected) status.textContent = "";
    }, 1800);
  } catch {
    if (status) {
      status.textContent = "copy failed. select the answer text instead.";
      status.dataset.state = "error";
    }
  }
}

function reuseQuestion(id) {
  const messages = state.chat?.messages || [];
  const index = messages.findIndex((message) => message.id === id);
  if (index < 0) return;
  const previous = messages
    .slice(0, index)
    .reverse()
    .find((message) => message.role === "user");
  if (!previous) {
    setNote("The question for this answer is not in the chat.", "error");
    return;
  }
  els.q.value = previous.text || "";
  saveDraft();
  els.q.focus();
  els.q.setSelectionRange(els.q.value.length, els.q.value.length);
  setNote(
    previous.files?.length
      ? "Question restored without its attachments. Add the files again if needed."
      : "Question restored. Send it again to retry.",
    "ok"
  );
}

/* ---------- events ---------- */

els.form.addEventListener("submit", submit);

els.attach.addEventListener("click", () => els.files.click());

els.files.addEventListener("change", () => {
  addFiles(els.files.files);
  els.files.value = "";
});

els.attachments.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-file]");
  if (!button) return;
  removeFile(button.dataset.removeFile);
});

els.chatList.addEventListener("click", (event) => {
  const anchor = event.target.closest("a[data-chat-id]");
  if (!anchor) return;
  if (event.button !== undefined && event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openChat(anchor.dataset.chatId);
});

els.newChat.addEventListener("click", startNewChat);

els.search.addEventListener("input", () => {
  state.search = els.search.value;
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    updateUrl(false);
    load(true);
  }, 260);
});

els.search.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    clearSearch();
  }
});

els.searchToggle.addEventListener("click", () => {
  const open = els.rail.dataset.search !== "open";
  els.rail.dataset.search = open ? "open" : "closed";
  els.searchToggle.setAttribute("aria-expanded", String(open));
  if (open) els.search.focus();
  else els.searchToggle.focus();
});

els.clearSearch?.addEventListener("click", () => {
  clearSearch();
  els.search.focus();
});

els.thread.addEventListener("click", (event) => {
  const copy = event.target.closest("[data-copy]");
  if (copy) {
    copyAnswer(copy.dataset.copy, copy);
    return;
  }
  const retry = event.target.closest("[data-retry]");
  if (retry) {
    reuseQuestion(retry.dataset.retry);
    return;
  }
  if (event.target.closest("[data-load-retry]")) {
    load(true);
    return;
  }
  if (event.target.closest("[data-new-chat]")) {
    startNewChat();
  }
});

window.addEventListener("popstate", () => {
  const params = new URLSearchParams(location.search);
  const nextChat = params.get("chat") || "";
  const nextSearch = params.get("q") || "";
  saveDraft();
  state.activeChatId = nextChat;
  state.search = nextSearch;
  els.search.value = nextSearch;
  if (nextSearch) els.rail.dataset.search = "open";
  els.searchToggle.setAttribute("aria-expanded", String(!!nextSearch));
  state.chat = null;
  state.chatError = "";
  state.chatMissing = false;
  state.lastThreadSig = "";
  state.lastAssistantId = "";
  state.pendingSeen = false;
  state.forceScroll = false;
  state.forceAnswerTop = true;
  restoreDraft();
  renderAll();
  load(true);
});

window.addEventListener("resize", () => {
  if (!state.activeChatId) return;
  const active = els.chatList.querySelector('[aria-current="page"]');
  active?.scrollIntoView({ block: "nearest", inline: "center" });
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load(true);
});

setInterval(updatePendingNotes, 5000);

function start() {
  els.search.value = state.search;
  if (state.search) {
    els.rail.dataset.search = "open";
    els.searchToggle.setAttribute("aria-expanded", "true");
  } else {
    els.rail.dataset.search = "closed";
    els.searchToggle.setAttribute("aria-expanded", "false");
  }
  if (state.activeChatId) state.forceAnswerTop = true;
  restoreDraft();
  renderAll();
  load(true);
}

start();
