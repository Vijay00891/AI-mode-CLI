import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  SLASH_COMMANDS,
  slashCommandMatches,
  textDisplayWidth,
  truncateDisplay,
  templateExpressionIssues,
  decodeTransportContent,
  requestNeedsProjectPlan,
  setupPlanProblems,
  workspaceHasImplementation,
  buildPrompt,
  buildImagePrompt,
  parseAction
} from "../tools/aimode.mjs";

test("slash menu opens on / and includes compact and new", () => {
  const matches = slashCommandMatches("/");
  const names = matches.map((item) => item.command);
  assert.ok(names.includes("/compact"));
  assert.ok(names.includes("/new"));
  assert.ok(names.slice(0, 6).includes("/help"));
  assert.equal(SLASH_COMMANDS[0].command, "/help");
});

test("slash menu filters by prefix and aliases", () => {
  assert.deepEqual(
    slashCommandMatches("/co").map((item) => item.command),
    ["/compact"]
  );
  assert.deepEqual(
    slashCommandMatches("/n").map((item) => item.command),
    ["/new"]
  );
  assert.deepEqual(
    slashCommandMatches("/cd").map((item) => item.command),
    ["/root"]
  );
  assert.deepEqual(slashCommandMatches("/new "), []);
  assert.deepEqual(slashCommandMatches("hello /new"), []);
});

test("display width ignores ANSI and counts wide characters", () => {
  assert.equal(textDisplayWidth("\x1b[31mabc\x1b[0m"), 3);
  assert.equal(textDisplayWidth("日本"), 4);
  assert.equal(truncateDisplay("abcdef", 3), "abc");
  assert.equal(truncateDisplay("日本abc", 5), "日本a");
});

test("template expressions outside strings are detected", () => {
  assert.deepEqual(templateExpressionIssues("src/App.jsx", "const x = `Hi ${name}`;"), []);
  assert.deepEqual(templateExpressionIssues("src/App.jsx", "const x = 'Hi ${name}';"), []);
  assert.deepEqual(templateExpressionIssues("src/App.jsx", "// example ${name}\n/* ${other} */"), []);
  const issues = templateExpressionIssues(
    "src/App.jsx",
    "message: Credentials verified for ${email}. Done,"
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0], /src\/App\.jsx:1/);
  assert.match(issues[0], /backtick/);
});

test("transport content decodes protected backticks", () => {
  assert.equal(decodeTransportContent("\\u0060Hello\\u0060"), "`Hello`");
  assert.equal(decodeTransportContent("\\u003cdiv\\u003e"), "<div>");
});

test("parseAction restores protected backticks in write content", () => {
  const result = parseAction(
    '{"action":"write","path":"src/App.jsx","content":"const msg = \\\\u0060Hello ${email}\\\\u0060;","nonce":"ABC123"}',
    "ABC123"
  );
  assert.equal(result.ok, true);
  assert.equal(result.action.content, "const msg = `Hello ${email}`;");
});

test("setup plan must cover discovery, dependencies, and verification", () => {
  assert.deepEqual(
    setupPlanProblems([
      "Inspect the workspace and confirm requirements",
      "Choose Vite and React, then install dependencies with npm install",
      "Scaffold src/App.jsx and implement the login form",
      "Run npm run build, fix failures, and verify the result"
    ]),
    []
  );
  const problems = setupPlanProblems(["Create App.jsx"]);
  assert.ok(problems.some((item) => /at least 3/.test(item)));
  assert.ok(problems.some((item) => /discovery/.test(item)));
  assert.ok(problems.some((item) => /dependencies/.test(item)));
  assert.ok(problems.some((item) => /build\/test/.test(item)));
  assert.deepEqual(
    setupPlanProblems(
      [
        "Inspect the workspace and confirm requirements",
        "Choose Vite and React, then install dependencies with npm install",
        "Run npm run build and verify the result"
      ],
      { inspected: false }
    ),
    ["inspect the workspace before planning"]
  );
});

test("project setup rules appear in the prompt only while the plan is required", () => {
  const base = {
    request: "create a react login page",
    root: "C:\\workspace",
    tree: "(empty)",
    git: "",
    attachments: "",
    attachedNames: "",
    attachmentsProvided: true,
    readContext: "",
    userAnswers: [],
    completed: [],
    actionHistory: [],
    latest: "",
    step: 1,
    maxSteps: 10,
    staged: new Map(),
    plan: [],
    applied: [],
    nonce: "ABC123",
    maxPromptChars: 20000,
    allowShell: false
  };
  assert.match(buildPrompt({ ...base, projectSetup: true }), /NEW PROJECT \/ SETUP/);
  assert.doesNotMatch(buildPrompt({ ...base, projectSetup: false }), /NEW PROJECT \/ SETUP/);
  assert.match(
    buildImagePrompt({
      ...base,
      attachments: "(image)",
      attachedNames: "screen.png",
      projectSetup: true
    }),
    /NEW PROJECT \/ SETUP/
  );
});

test("new project detection distinguishes setup from edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-plan-"));
  try {
    assert.equal(
      await requestNeedsProjectPlan(root, { hasPackage: false }, "create a react login page"),
      true
    );
    assert.equal(
      await requestNeedsProjectPlan(root, { hasPackage: false }, "what is my current directory?"),
      false
    );

    await mkdir(join(root, "src"), { recursive: true });
    assert.equal(await workspaceHasImplementation(root), true);
    assert.equal(
      await requestNeedsProjectPlan(root, { hasPackage: true }, "add a button to the login form"),
      false
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
