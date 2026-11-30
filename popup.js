// popup.js - manual ask box + recent results.

const $ = (sel) => document.querySelector(sel);
let hubUrl = "http://127.0.0.1:8765";
let asking = false;

async function status() {
  try {
    return await chrome.runtime.sendMessage({ type: "status" });
  } catch {
    return {
      running: false,
      pausedUntil: 0,
      hubUrl,
      profileApproved: false,
      unreachable: true
    };
  }
}

async function refreshStatus() {
  const s = await status();
  hubUrl = s.hubUrl || hubUrl;
  const approved = s.profileApproved === true;
  const paused = !!(s.pausedUntil && Date.now() < s.pausedUntil);
  const dot = $("#dot");
  dot.className = "";
  $("#guard").classList.toggle("show", !approved);

  if (s.unreachable) {
    dot.classList.add("guard");
    $("#status").textContent = "extension worker unreachable - reload the extension";
  } else if (!approved) {
    dot.classList.add("guard");
    $("#status").textContent = "profile not approved - queue blocked";
  } else if (paused) {
    dot.classList.add("paused");
    const mins = Math.ceil((s.pausedUntil - Date.now()) / 60000);
    $("#status").textContent = `paused (${mins} min) - captcha or manual stop`;
  } else if (asking || s.running) {
    dot.classList.add("busy");
    $("#status").textContent = asking ? "queued..." : "running...";
  } else {
    dot.classList.add("ok");
    $("#status").textContent = "idle";
  }
  $("#go").disabled = !approved || paused || asking;
}

async function fetchAnswers(limit = 8) {
  const res = await fetch(`${hubUrl}/answers?limit=${limit}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`hub ${res.status}`);
  const data = await res.json();
  return data.items || [];
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    /* fall through to the old selection path */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, area.value.length);
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("copy failed");
}

function render(items) {
  const list = $("#list");
  list.textContent = "";
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "item";
    empty.textContent = "No answers yet.";
    list.appendChild(empty);
    return;
  }
  for (const item of items) {
    const wrap = document.createElement("div");
    wrap.className = "item";

    const q = document.createElement("div");
    q.className = "q";
    q.textContent = item.q || item.query || "(untitled)";

    const a = document.createElement("div");
    a.className = "a";
    a.textContent = item.text || item.error || "";

    const meta = document.createElement("div");
    meta.className = "meta";
    const info = document.createElement("span");
    info.textContent = [
      item.ok === false ? "failed" : "",
      item.via || "",
      item.bytes ? `${Math.round(item.bytes / 1024)} KB` : "",
      item.encoding || ""
    ]
      .filter(Boolean)
      .join(" · ");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "copy";
    copy.addEventListener("click", async () => {
      try {
        await copyText(item.text || "");
        copy.textContent = "copied";
        setTimeout(() => (copy.textContent = "copy"), 1200);
      } catch {
        copy.textContent = "copy failed";
        setTimeout(() => (copy.textContent = "copy"), 1600);
      }
    });

    meta.append(info, copy);
    wrap.append(q, a, meta);
    list.appendChild(wrap);
  }
}

async function reload() {
  try {
    render(await fetchAnswers());
  } catch {
    $("#status").textContent = "hub unreachable - is server.mjs running?";
  }
}

$("#open-options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage().catch(() => {});
});

$("#go").addEventListener("click", async () => {
  const q = $("#q").value.trim();
  if (!q || asking) return;
  asking = true;
  await refreshStatus();
  $("#status").textContent = "queued...";
  try {
    const response = await chrome.runtime.sendMessage({ type: "ask", q, pro: $("#pro").checked });
    if (response && response.ok === false) throw new Error(response.error || "ask failed");
    $("#q").value = "";
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      await refreshStatus();
      const items = await fetchAnswers(8).catch(() => []);
      const hit = items.find((x) => x.q === q);
      if (hit) {
        render(items);
        break;
      }
    }
  } catch (err) {
    $("#status").textContent = String(err?.message || err);
  } finally {
    asking = false;
    await refreshStatus();
  }
});

refreshStatus();
reload();
setInterval(refreshStatus, 3000);
