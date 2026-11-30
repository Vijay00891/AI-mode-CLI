// options.js
const DEFAULT_HUB = "http://127.0.0.1:8765";
const APPROVAL_PHRASE = "AIMODE-PROFILE";
const $ = (sel) => document.querySelector(sel);

function message(el, text, isError = false) {
  el.textContent = text || "";
  el.classList.toggle("error", !!isError);
}

function updateApproveButton() {
  const confirmed = $("#confirm").checked;
  const phrase = $("#phrase").value.trim() === APPROVAL_PHRASE;
  $("#approve").disabled = !(confirmed && phrase);
}

function renderApproval(approved, approvedAt) {
  const badge = $("#approval-badge");
  badge.textContent = approved ? "approved" : "not approved";
  badge.className = `badge ${approved ? "badge--ok" : "badge--warn"}`;
  $("#approval-detail").textContent = approved
    ? `Approved in this profile${approvedAt ? ` on ${new Date(approvedAt).toLocaleString()}` : ""}.`
    : "The queue is blocked in this profile.";
  $("#approval-copy").innerHTML = approved
    ? "This profile is approved. The queue consumer will only fetch jobs in this window. Keep <strong>aimode-profile</strong> dedicated to this task, and revoke approval before enabling the extension in your everyday profile."
    : "The queue consumer will not fetch jobs until this profile is approved. Open this page inside the dedicated <strong>aimode-profile</strong> window launched by <code>run-chrome.cmd</code>. Do not approve the Chrome profile you use for everyday browsing.";
  $("#approve-box").hidden = !!approved;
  $("#approved-box").hidden = !approved;
  if (!approved) updateApproveButton();
}

function renderPause(pausedUntil) {
  const el = $("#paused");
  const ts = Number(pausedUntil) || 0;
  if (ts && Date.now() < ts) {
    const mins = Math.max(1, Math.ceil((ts - Date.now()) / 60000));
    el.textContent = `Queue paused for about ${mins} more min.`;
    el.classList.add("paused");
  } else {
    el.textContent = "";
    el.classList.remove("paused");
  }
}

async function load() {
  const s = await chrome.storage.local.get({
    hubUrl: DEFAULT_HUB,
    profileApproved: false,
    profileApprovedAt: 0,
    pausedUntil: 0
  });
  $("#hub").value = s.hubUrl || DEFAULT_HUB;
  renderApproval(s.profileApproved === true, Number(s.profileApprovedAt) || 0);
  renderPause(s.pausedUntil);
}

$("#confirm").addEventListener("change", updateApproveButton);
$("#phrase").addEventListener("input", updateApproveButton);

$("#approve").addEventListener("click", async () => {
  if (!$("#confirm").checked || $("#phrase").value.trim() !== APPROVAL_PHRASE) {
    message($("#approval-msg"), "Confirm the dedicated profile and type the phrase exactly.", true);
    return;
  }
  $("#approve").disabled = true;
  try {
    await chrome.storage.local.set({
      profileApproved: true,
      profileApprovedAt: Date.now(),
      profileApprovalVersion: 1
    });
    $("#phrase").value = "";
    $("#confirm").checked = false;
    message($("#approval-msg"), "Approved. The queue consumer will only run in this profile.");
    renderApproval(true, Date.now());
    try {
      await chrome.runtime.sendMessage({ type: "drain" });
    } catch {
      /* the offscreen poller will nudge the worker */
    }
  } catch (error) {
    message($("#approval-msg"), String(error?.message || error), true);
    updateApproveButton();
  }
});

$("#revoke").addEventListener("click", async () => {
  try {
    await chrome.storage.local.set({ profileApproved: false, profileApprovedAt: 0 });
    message($("#approval-msg"), "Approval revoked for this profile.");
    renderApproval(false, 0);
  } catch (error) {
    message($("#approval-msg"), String(error?.message || error), true);
  }
});

$("#save").addEventListener("click", async () => {
  const raw = $("#hub").value.trim() || DEFAULT_HUB;
  const hubUrl = raw.replace(/\/+$/, "");
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(hubUrl)) {
    message($("#hub-msg"), "Use a local hub URL such as http://127.0.0.1:8765.", true);
    return;
  }
  try {
    await chrome.storage.local.set({ hubUrl });
    $("#hub").value = hubUrl;
    message($("#hub-msg"), "Saved.");
  } catch (error) {
    message($("#hub-msg"), String(error?.message || error), true);
  }
});

$("#resume").addEventListener("click", async () => {
  try {
    await chrome.storage.local.set({ pausedUntil: 0 });
    renderPause(0);
    try {
      await chrome.runtime.sendMessage({ type: "resume" });
      message($("#hub-msg"), "Queue resumed.");
    } catch {
      message($("#hub-msg"), "Pause cleared, but the extension worker was not reachable.", true);
    }
  } catch (error) {
    message($("#hub-msg"), String(error?.message || error), true);
  }
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.profileApproved || changes.profileApprovedAt) load();
  if (changes.pausedUntil) renderPause(changes.pausedUntil.newValue);
  if (changes.hubUrl) $("#hub").value = changes.hubUrl.newValue || DEFAULT_HUB;
});

load();
setInterval(async () => {
  const s = await chrome.storage.local.get({ pausedUntil: 0 });
  renderPause(s.pausedUntil);
}, 30000);
