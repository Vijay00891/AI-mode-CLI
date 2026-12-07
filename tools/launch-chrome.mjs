#!/usr/bin/env node
// Launch a dedicated Chrome profile for the AI Mode CLI.
//
// The direct transport must never read cookies from the everyday browser
// profile. This helper finds Chrome, starts it with the aimode-profile user
// data directory on port 9333, and opens Google so the user can sign in.

import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CDP_PORT = Number(process.env.AIMODE_CDP_PORT) || 9333;
const PROFILE_DIR =
  process.env.AIMODE_PROFILE_DIR || join(homedir(), "aimode-profile");
const printOnly = process.argv.includes("--print") || process.argv.includes("--dry-run");

function firstExisting(paths) {
  return paths.filter(Boolean).find((candidate) => existsSync(candidate)) || "";
}

function findChrome() {
  if (process.env.AIMODE_CHROME) {
    return process.env.AIMODE_CHROME;
  }
  if (process.platform === "win32") {
    const roots = [
      process.env.PROGRAMFILES,
      process.env["PROGRAMFILES(X86)"],
      process.env.LOCALAPPDATA
    ];
    const found = firstExisting(
      roots.flatMap((root) =>
        root
          ? [
              join(root, "Google", "Chrome", "Application", "chrome.exe"),
              join(root, "Chromium", "Application", "chrome.exe")
            ]
          : []
      )
    );
    if (found) return found;
    return firstExisting([
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
    ]);
  }
  if (process.platform === "darwin") {
    return firstExisting([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    ]);
  }
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      const found = execFileSync("which", [name], { encoding: "utf8" }).trim();
      if (found) return found;
    } catch {}
  }
  return "";
}

const chrome = findChrome();
if (!chrome) {
  console.error(
    "Could not find Google Chrome. Set AIMODE_CHROME to the Chrome executable path."
  );
  process.exitCode = 1;
} else {
  const args = [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${CDP_PORT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--remote-allow-origins=*",
    "https://www.google.com/"
  ];

  if (printOnly) {
    console.log(
      JSON.stringify(
        {
          chrome,
          profile: PROFILE_DIR,
          cdp: `http://127.0.0.1:${CDP_PORT}`,
          command: [chrome, ...args]
        },
        null,
        2
      )
    );
  } else {
    const child = spawn(chrome, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: false
    });
    child.unref();
    console.log(`Started dedicated Chrome: ${chrome}`);
    console.log(`Profile: ${PROFILE_DIR}`);
    console.log(`CDP:     http://127.0.0.1:${CDP_PORT}`);
    console.log();
    console.log("Sign in to the separate Google account for AI Mode in that window.");
    console.log("Open Google AI Mode once, then run: aimode");
    console.log("Keep your everyday Chrome in a different profile.");
  }
}
