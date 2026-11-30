// offscreen.js - keeps a poll loop alive while the MV3 service worker sleeps.
// It never leases a job itself and never talks to the hub. Its only job is to
// nudge the service worker, which owns the profile guard, the serial queue,
// leases, releases, and the gap between captures.
//
// Do not gate this loop on storage read here. Offscreen documents can see a
// stale storage snapshot, and a missed nudge would stall the queue. The worker
// re-reads approval and pause state on every drain and refuses to lease.

let nudging = false;
let port = null;

function connect() {
  try {
    port = chrome.runtime.connect({ name: "keepalive" });
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 1000);
    });
  } catch {
    setTimeout(connect, 2000);
  }
}

connect();

// Keeps the service worker from being torn down while jobs are queued.
setInterval(() => {
  try {
    port?.postMessage({ type: "ping" });
  } catch {
    /* disconnected; reconnect handles it */
  }
}, 20000);

async function nudge() {
  if (nudging) return;
  nudging = true;
  try {
    await chrome.runtime.sendMessage({ type: "drain" });
  } catch {
    /* worker asleep or restarting; the next tick retries */
  } finally {
    nudging = false;
  }
}

setInterval(nudge, 5000);
nudge();
