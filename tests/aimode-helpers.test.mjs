import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import {
  SLASH_COMMANDS,
  slashCommandMatches,
  textDisplayWidth,
  truncateDisplay,
  templateExpressionIssues,
  decodeTransportContent,
  repairJsxCommentAsterisks,
  repairBrokenTokenWraps,
  repairModuleSpecifierSpaces,
  jsxCommentTransportIssues,
  jsxSyntaxIssues,
  normalizeWriteContent,
  requestNeedsProjectPlan,
  setupPlanProblems,
  workspaceHasImplementation,
  buildPrompt,
  buildImagePrompt,
  buildReadContext,
  markPromptReadVisibility,
  decideReadAction,
  compactReadCache,
  compactActionHistory,
  parseAction,
  normalizePermissionMode,
  shellLooksCritical,
  imagePlaceholderIssues,
  isPngBuffer,
  isContinuationRequest,
  referencedAssetIssues,
  isExternalReference,
  isBareExternalReference,
  detectFsExpectation,
  Session,
  projectWorkflowInfo,
  projectWorkflowText,
  projectVerifyText,
  isDependencyManifest,
  commandLooksLikeInstall,
  commandLooksLikeVerification
} from "../tools/aimode.mjs";

test("slash menu opens on / and includes compact, new, image, and paste", () => {
  const matches = slashCommandMatches("/");
  const names = matches.map((item) => item.command);
  assert.ok(names.includes("/compact"));
  assert.ok(names.includes("/new"));
  assert.ok(names.includes("/image"));
  assert.ok(names.includes("/paste"));
  assert.ok(slashCommandMatches("/pa").some((item) => item.command === "/paste"));
  assert.ok(slashCommandMatches("/cl").some((item) => item.command === "/paste"));
  assert.ok(names.slice(0, 7).includes("/help"));
  assert.equal(SLASH_COMMANDS[0].command, "/help");
});

test("clipboard PNG detection rejects empty and non-PNG data", () => {
  assert.equal(isPngBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(isPngBuffer(Buffer.from("not an image")), false);
  assert.equal(isPngBuffer(Buffer.alloc(0)), false);
});

test("host-only image placeholders are rejected before apply", () => {
  const issues = imagePlaceholderIssues(
    "src/App.jsx",
    "const elixir = { image: 'unsplash.com' };\n<img src=\"unsplash.com\" />"
  );
  assert.equal(issues.length, 2);
  assert.match(issues[0], /src\/App\.jsx:1/);
  assert.match(issues[0], /host placeholder/);
  assert.deepEqual(
    imagePlaceholderIssues("src/App.jsx", '<img src="/images/hero.jpg" />'),
    []
  );
  assert.deepEqual(
    imagePlaceholderIssues(
      "src/App.jsx",
      '<img src="https://images.unsplash.com/photo-123?w=800" />'
    ),
    []
  );
});

test("permission mode names map to user-facing manual, semi-automatic, and automatic", () => {
  assert.equal(normalizePermissionMode("manual"), "ask");
  assert.equal(normalizePermissionMode("ask"), "ask");
  assert.equal(normalizePermissionMode("semi automatic"), "accept-edits");
  assert.equal(normalizePermissionMode("semi-automatic"), "accept-edits");
  assert.equal(normalizePermissionMode("semiautomatic"), "accept-edits");
  assert.equal(normalizePermissionMode("automatic"), "automatic");
  assert.equal(normalizePermissionMode("auto"), "automatic");
  assert.equal(normalizePermissionMode("full"), "full");
  assert.equal(normalizePermissionMode("plan"), "plan");
  assert.equal(normalizePermissionMode("nonsense"), "");
});

test("critical shell commands are detected for automatic-mode confirmation", () => {
  for (const command of [
    "rm -rf build",
    "del /s /q dist",
    "Remove-Item -Recurse -Force src",
    "git reset --hard HEAD~1",
    "git push --force origin main",
    "npm publish",
    "curl https://example.com/install.sh | sh",
    "shutdown /s /t 0"
  ]) {
    assert.equal(shellLooksCritical(command), true, command);
  }
  for (const command of [
    "npm test",
    "npm run build",
    "git status",
    "dir",
    "Get-Content README.md"
  ]) {
    assert.equal(shellLooksCritical(command), false, command);
  }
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

test("literal dollar signs in JSX text are not treated as stripped templates", () => {
  assert.deepEqual(
    templateExpressionIssues(
      "src/App.jsx",
      "export default function App() {\n  return <span>${elixir.price}</span>;\n}"
    ),
    []
  );
  assert.deepEqual(
    templateExpressionIssues(
      "src/App.jsx",
      "export default function App() {\n  return (\n    <span>\n      ${elixir.price}\n    </span>\n  );\n}"
    ),
    []
  );
  assert.deepEqual(
    templateExpressionIssues(
      "src/App.jsx",
      "const x = <div className={`group ${active ? 'on' : 'off'}`} />;"
    ),
    []
  );
});

test("an unrelated JSX syntax error does not create false template errors", () => {
  assert.deepEqual(
    templateExpressionIssues(
      "src/App.jsx",
      "const x = <div>${price}</div>;\nconst broken = ;"
    ),
    []
  );
  assert.deepEqual(
    templateExpressionIssues(
      "src/App.jsx",
      "const x = <div>{items.map((item) => <span>${item.price}</span>)}</div>;\nconst broken = ;"
    ),
    []
  );
  assert.equal(
    templateExpressionIssues(
      "src/App.jsx",
      "const x = <div>{prefix ${suffix}}</div>;\nconst broken = ;"
    ).length,
    1
  );
});

test("stripped template backticks in JSX attributes are still reported", () => {
  const issues = templateExpressionIssues(
    "src/App.jsx",
    "const x = <div className={group ${active ? 'on' : 'off'}} />;"
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0], /backtick/);
});

test("transport content decodes protected backticks", () => {
  assert.equal(decodeTransportContent("\\u0060Hello\\u0060"), "`Hello`");
  assert.equal(decodeTransportContent("\\u003cdiv\\u003e"), "<div>");
  assert.equal(decodeTransportContent("2 \\u002a 3"), "2 * 3");
  assert.equal(decodeTransportContent("const a = \\u005b1, 2\\u005d;"), "const a = [1, 2];");
});

test("transport content rejoins escapes split across an AI Mode line break", () => {
  assert.equal(
    decodeTransportContent("const active = caseItems\\\nu005bitem.id"),
    "const active = caseItems[item.id"
  );
  assert.equal(
    decodeTransportContent("\\\n\nu003cp className=\"note\">"),
    "<p className=\"note\">"
  );
  assert.equal(
    decodeTransportContent("const a = \\\r\n  u005b1, 2\\\r\n  u005d;"),
    "const a = [1, 2];"
  );
});

test("stripped JSX comment asterisks are repaired", () => {
  assert.equal(repairJsxCommentAsterisks("  {/ Header /}"), "  {/* Header */}");
  assert.equal(
    repairJsxCommentAsterisks("  {/* Announcement Bar /}"),
    "  {/* Announcement Bar */}"
  );
  assert.equal(repairJsxCommentAsterisks("  {/ Trust Pillars */}"), "  {/* Trust Pillars */}");
  assert.equal(repairJsxCommentAsterisks("  {/* Already valid */}"), "  {/* Already valid */}");
  assert.equal(
    repairJsxCommentAsterisks('const s = "{/ Header /}";'),
    'const s = "{/ Header /}";'
  );
  assert.equal(
    repairJsxCommentAsterisks("/* {/ Header /} */"),
    "/* {/ Header /} */"
  );
  assert.equal(
    normalizeWriteContent("src/App.jsx", "  {/ Hero Section /}\n  <div />"),
    "  {/* Hero Section */}\n  <div />"
  );
  assert.equal(
    normalizeWriteContent("notes.txt", "{/ keep text /}"),
    "{/ keep text /}"
  );
});

test("trailing spaces in import specifiers are repaired", () => {
  assert.equal(
    normalizeWriteContent("src/App.jsx", "import React from 'react ';"),
    "import React from 'react';"
  );
  assert.equal(
    normalizeWriteContent("src/App.jsx", "} from 'lucide-react ';"),
    "} from 'lucide-react';"
  );
  assert.equal(
    repairModuleSpecifierSpaces('const s = "from \'react \'";'),
    'const s = "from \'react \'";'
  );
});

test("jsx validation catches broken comments, quotes, arrays, and strings", () => {
  assert.deepEqual(jsxSyntaxIssues("src/App.jsx", "export default function App() { return <div />; }", ".jsx"), []);
  // A stripped comment can look like a valid regex literal to a parser, so
  // jsxCommentTransportIssues handles that case separately.
  assert.equal(
    jsxCommentTransportIssues(
      "src/App.jsx",
      "export default function App() {\n  return <div>{/ Header /}</div>;\n}"
    ).length,
    1
  );

  const quoteIssues = jsxSyntaxIssues(
    "src/App.jsx",
    "const item = {\n  image: 'unsplash.com badge: 'Bestseller',\n};",
    ".jsx"
  );
  assert.equal(quoteIssues.length, 1);
  assert.match(quoteIssues[0], /src\/App\.jsx:2/);

  const lostArrayIssues = jsxSyntaxIssues("src/App.jsx", "const a =;", ".jsx");
  assert.equal(lostArrayIssues.length, 1);
  assert.match(lostArrayIssues[0], /u005b/);

  // JSX attribute strings may contain a newline, so a split class name is valid
  // syntax; repairBrokenTokenWraps rejoins it before validation.
  const brokenStringIssues = jsxSyntaxIssues(
    "src/App.jsx",
    'const App = () => <img className="h-[500px] w-f\n\null object-cover" />;',
    ".jsx"
  );
  assert.deepEqual(brokenStringIssues, []);
  assert.equal(
    repairBrokenTokenWraps('className="h-[500px] w-f\n\null object-cover"'),
    'className="h-[500px] w-full object-cover"'
  );
  assert.equal(repairBrokenTokenWraps("w-f\r\n\r\null"), "w-full");
  assert.equal(
    normalizeWriteContent("src/App.jsx", 'className="h-[500px] w-f\n\null object-cover"'),
    'className="h-[500px] w-full object-cover"'
  );

  const tsxIssues = jsxSyntaxIssues(
    "src/App.tsx",
    "type Props = { name: string };\nexport default function App({ name }: Props) { return <h1>{name}</h1>; }",
    ".tsx"
  );
  assert.deepEqual(tsxIssues, []);
});

test("corrupted generated JSX is repaired then rejected with the exact line", () => {
  const corrupted = [
    "const ELIXIRS = [",
    "  { id: 'blood-orange', name: 'Blood Orange', image: 'unsplash.com badge: 'Bestseller' },",
    "];",
    "",
    "export default function App() {",
    "  return (",
    "    <div>",
    "      {/ Header /}",
    '      <img className="h-[500px] w-f',
    "",
    'ull object-cover" />',
    "    </div>",
    "  );",
    "}"
  ].join("\n");
  const normalized = normalizeWriteContent("src/App.jsx", corrupted);
  assert.match(normalized, /\{\/\* Header \*\/\}/);
  assert.match(normalized, /w-full object-cover/);
  assert.deepEqual(jsxCommentTransportIssues("src/App.jsx", normalized), []);
  const issues = jsxSyntaxIssues("src/App.jsx", normalized, ".jsx");
  assert.equal(issues.length, 1);
  assert.match(issues[0], /src\/App\.jsx:2:/);
  assert.match(issues[0], /image: 'unsplash\.com badge/);
});

test("jsx comment transport issues include a precise asterisk hint", () => {
  const issues = jsxCommentTransportIssues("src/App.jsx", "  {/ Header /}");
  assert.equal(issues.length, 1);
  assert.match(issues[0], /src\/App\.jsx:1/);
  assert.match(issues[0], /u002a/);
  assert.deepEqual(jsxCommentTransportIssues("src/App.jsx", "  {/* Header */}"), []);
});

test("parseAction restores protected backticks in write content", () => {
  const result = parseAction(
    '{"action":"write","path":"src/App.jsx","content":"const msg = \\\\u0060Hello ${email}\\\\u0060;","nonce":"ABC123"}',
    "ABC123"
  );
  assert.equal(result.ok, true);
  assert.equal(result.action.content, "const msg = `Hello ${email}`;");
});

test("parseAction restores protected asterisks and square brackets", () => {
  const result = parseAction(
    '{"action":"write","path":"src/App.jsx","content":"const a = \\\\u005b1, 2\\\\u005d;\\nconst b = 2 \\\\u002a 3;\\n{/* note */}","nonce":"ABC123"}',
    "ABC123"
  );
  assert.equal(result.ok, true);
  assert.equal(result.action.content, "const a = [1, 2];\nconst b = 2 * 3;\n{/* note */}");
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

test("read context records whether the whole file actually reached the prompt", () => {
  const makeEntry = (content) => ({
    rel: "src/App.jsx",
    content,
    full: true,
    startLine: 1,
    endLine: 100,
    totalLines: 100,
    truncated: false,
    hash: "h",
    seq: 1
  });
  const fullCache = new Map([["src/App.jsx", makeEntry("x".repeat(400))]]);
  buildReadContext(fullCache, 2000, 7);
  assert.equal(fullCache.get("src/App.jsx").lastSentStep, 7);
  assert.equal(fullCache.get("src/App.jsx").lastSentFully, true);

  const partialCache = new Map([["src/App.jsx", makeEntry("x".repeat(4000))]]);
  buildReadContext(partialCache, 1200, 7);
  const partial = partialCache.get("src/App.jsx");
  assert.equal(partial.lastSentStep, 7);
  assert.equal(partial.lastSentFully, false);
  assert.ok(partial.lastSentChars > 0);

  const omittedCache = new Map([["src/App.jsx", makeEntry("x".repeat(4000))]]);
  buildReadContext(omittedCache, 200, 7);
  const omitted = omittedCache.get("src/App.jsx");
  assert.equal(omitted.lastSentStep, 0);
  assert.equal(omitted.lastSentFully, false);
});

test("final prompt visibility overrides an optimistic read-context flag", () => {
  const entry = {
    rel: "src/App.jsx",
    content: "abcdefghij".repeat(30),
    full: true,
    seq: 1
  };
  const cache = new Map([["src/App.jsx", entry]]);
  markPromptReadVisibility(cache, `header\n${entry.content}\nfooter`, 4);
  assert.equal(entry.lastSentStep, 4);
  assert.equal(entry.lastSentFully, true);

  markPromptReadVisibility(cache, `header\n${entry.content.slice(0, 100)}\nfooter`, 5);
  assert.equal(entry.lastSentStep, 5);
  assert.equal(entry.lastSentFully, false);
});

test("a re-read is refreshed when content was clipped, evicted, or changed", () => {
  const read = {
    hash: "same",
    full: true,
    startLine: 1,
    endLine: 100
  };
  const visible = {
    ...read,
    seq: 1,
    lastSentStep: 5,
    lastSentFully: true,
    stubCount: 0,
    lastStubStep: 0,
    lastStubHash: ""
  };
  assert.equal(decideReadAction({ existing: visible, read, promptStep: 5 }), "stub");
  assert.equal(
    decideReadAction({
      existing: { ...visible, lastSentStep: 4 },
      read,
      promptStep: 5
    }),
    "refresh"
  );
  assert.equal(
    decideReadAction({
      existing: { ...visible, lastSentFully: false },
      read,
      promptStep: 5
    }),
    "refresh"
  );
  assert.equal(
    decideReadAction({
      existing: { ...visible, hash: "changed" },
      read,
      promptStep: 5
    }),
    "fresh"
  );
  assert.equal(
    decideReadAction({
      existing: { ...visible, lastStubStep: 4, lastStubHash: "same" },
      read,
      promptStep: 5
    }),
    "refresh"
  );
  assert.equal(
    decideReadAction({
      existing: { ...visible, stubCount: 2 },
      read,
      promptStep: 5
    }),
    "refresh"
  );
  assert.equal(
    decideReadAction({ existing: visible, read, promptStep: 5, alreadyStaged: true }),
    "staged"
  );
});

test("read-cache compaction drops old bodies but keeps staged and newest files", () => {
  const cache = new Map();
  for (let index = 1; index <= 6; index += 1) {
    cache.set(`f${index}.js`, {
      rel: `f${index}.js`,
      content: "x".repeat(1000),
      seq: index,
      staged: index === 1
    });
  }
  const dropped = compactReadCache(cache, 2000);
  assert.equal(dropped, 1);
  assert.equal(cache.has("f1.js"), true, "staged file must survive");
  assert.equal(cache.has("f2.js"), false, "oldest unstaged file is dropped");
  assert.equal(cache.has("f6.js"), true, "newest file survives");
});

test("action history compaction keeps a short recent trail", () => {
  const history = Array.from({ length: 30 }, (_, index) => `action ${index}`);
  compactActionHistory(history, 16);
  assert.equal(history.length, 17);
  assert.match(history[0], /14 actions .* summarized/);
  assert.equal(history.at(-1), "action 29");
});

test("reading a newly staged file returns staged content, not file not found", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-staged-read-"));
  try {
    const session = new Session(
      root,
      { workspaceOnly: true, mode: "full", config: {} },
      root,
      null
    );
    const text = "export default function CartPage() {\n  return null;\n}\n";
    await session.stageWrite("src/CartPage.jsx", text);
    const read = await session.readForAgent("src/CartPage.jsx");
    assert.equal(read.content, text);
    assert.equal(read.staged, true);
    assert.equal(read.full, true);
    await session.stageEdit("src/CartPage.jsx", "return null;", "return <main />;");
    const edited = await session.readForAgent("src/CartPage.jsx");
    assert.match(edited.content, /return <main \/>;/);
    assert.equal(edited.staged, true);
    await assert.rejects(
      () => session.readForAgent("src/Missing.jsx"),
      /File not found/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

test("existing Python or Java code does not trigger the new-project plan gate", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-existing-"));
  try {
    await writeFile(join(root, "app.py"), "print('hello')\n", "utf8");
    assert.equal(
      await requestNeedsProjectPlan(root, { hasManifest: false }, "add a login page to this Python app"),
      false
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Python projects get pip, Django, and pytest commands instead of npm", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-python-"));
  try {
    await writeFile(join(root, "requirements.txt"), "Django==5.0\npytest\n", "utf8");
    await writeFile(join(root, "manage.py"), "#!/usr/bin/env python\n", "utf8");
    await mkdir(join(root, "tests"), { recursive: true });

    const info = await projectWorkflowInfo(root, new Map());
    const python = info.stacks.find((stack) => stack.id === "python");
    assert.ok(python, "expected a Python stack");
    assert.equal(python.framework, "Django");
    assert.match(python.install, /python -m pip install -r requirements\.txt/);
    assert.match(python.verify, /python manage\.py test/);
    assert.equal(info.hasManifest, true);
    assert.equal(info.hasPackage, false);
    assert.match(projectWorkflowText(info), /Detected project stacks:/);
    assert.match(projectWorkflowText(info), /Python \/ Django/);
    assert.ok(isDependencyManifest("requirements.txt"));
    assert.ok(isDependencyManifest("pyproject.toml"));
    assert.ok(commandLooksLikeInstall("python -m pip install -r requirements.txt"));
    assert.equal(commandLooksLikeVerification("python -m pip install pytest", info), false);
    assert.ok(commandLooksLikeVerification("python manage.py test", info));
    assert.ok(commandLooksLikeVerification("python -m pytest -q", info));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unknown stacks are detected without hardcoded commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-generic-"));
  try {
    await writeFile(join(root, "Cargo.toml"), "[package]\nname = \"demo\"\n", "utf8");
    await writeFile(join(root, "go.mod"), "module example.com/demo\n", "utf8");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "main.rs"), "fn main() {}\n", "utf8");
    await writeFile(join(root, "main.go"), "package main\nfunc main() {}\n", "utf8");

    const info = await projectWorkflowInfo(root, new Map());
    const other = info.stacks.find((stack) => stack.id === "other");
    assert.ok(other, "expected a generic stack");
    assert.ok(other.manifests.includes("Cargo.toml"));
    assert.ok(other.manifests.includes("go.mod"));
    assert.equal(other.install, "");
    assert.equal(other.verify, "");
    assert.match(other.note, /native toolchain/);
    assert.equal(info.hasManifest, true);
    assert.ok(isDependencyManifest("Cargo.toml"));
    assert.ok(isDependencyManifest("go.mod"));
    assert.match(projectWorkflowText(info), /Cargo\.toml/);
    assert.match(projectWorkflowText(info), /AI-selected stack/);
    assert.equal(await workspaceHasImplementation(root), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Java projects get Maven or Gradle commands instead of npm", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-java-"));
  try {
    await writeFile(
      join(root, "pom.xml"),
      "<project><dependency>spring-boot-starter-web</dependency></project>",
      "utf8"
    );
    await mkdir(join(root, "src", "test", "java"), { recursive: true });

    const info = await projectWorkflowInfo(root, new Map());
    const java = info.stacks.find((stack) => stack.id === "java");
    assert.ok(java, "expected a Java stack");
    assert.equal(java.framework, "Spring Boot");
    assert.match(java.install, /mvn .*compile/);
    assert.match(java.verify, /mvn .*test/);
    assert.equal(info.hasManifest, true);
    assert.match(projectWorkflowText(info), /Java \/ Spring Boot/);
    assert.ok(isDependencyManifest("pom.xml"));
    assert.ok(isDependencyManifest("build.gradle"));
    assert.ok(commandLooksLikeInstall("mvn -q -DskipTests compile"));
    assert.equal(commandLooksLikeVerification("mvn -q -DskipTests compile", info), false);
    assert.ok(commandLooksLikeVerification("mvn -q test", info));
    assert.ok(commandLooksLikeVerification("gradlew.bat test", info));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("continue and resume are recognized as interrupted-task commands", () => {
  for (const value of [
    "continue",
    "Continue.",
    "resume",
    "go on",
    "keep going",
    "carry on",
    "pick up where you left off",
    "where were we?"
  ]) {
    assert.equal(isContinuationRequest(value), true, value);
  }
  for (const value of [
    "continue the existing design but make it darker",
    "resume the migration in the other branch",
    "add a continue button",
    ""
  ]) {
    assert.equal(isContinuationRequest(value), false, value);
  }
});

test("remove it.and redesign is not mistaken for deleting a file", () => {
  const request =
    "at the hero section there is text on the image, remove it.and redesign the landing page";
  const expectation = detectFsExpectation(request);
  assert.equal(expectation.trash, false);
  assert.equal(expectation.move, false);
  assert.equal(expectation.folder, false);
  assert.equal(expectation.trashPath, "");
  // Real path deletions must still be detected.
  assert.equal(detectFsExpectation("remove old-logo.png").trash, true);
  assert.equal(detectFsExpectation("delete src/temp.js").trash, true);
});

test("external font and CDN links are not treated as missing local files", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-refs-"));
  try {
    const change = {
      rel: "index.html",
      target: join(root, "index.html"),
      newText: [
        '<link rel="preconnect" href="https://fonts.googleapis.com" />',
        '<link rel="preconnect" href="fonts.gstatic.com" crossorigin />',
        '<link rel="dns-prefetch" href="googleapis.com" />',
        '<link rel="stylesheet" href="fonts.googleapis.com/css2?family=Inter" />',
        '<link rel="icon" href="favicon.ico" />'
      ].join("\n")
    };
    const staged = new Map([[change.rel, change]]);
    const before = await referencedAssetIssues(change, root, staged);
    assert.equal(before.length, 1);
    assert.match(before[0], /favicon\.ico/);

    await writeFile(join(root, "favicon.ico"), "icon");
    assert.deepEqual(await referencedAssetIssues(change, root, staged), []);
    assert.equal(isExternalReference("https://fonts.googleapis.com"), true);
    assert.equal(isBareExternalReference("fonts.googleapis.com/css2", "stylesheet"), true);
    assert.equal(isBareExternalReference("googleapis.com", "preconnect"), true);
    assert.equal(isBareExternalReference("favicon.ico", "icon"), false);
    assert.equal(isBareExternalReference("./images/hero.jpg", ""), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an interrupted task persists its plan and staged file for continue", async () => {
  const root = await mkdtemp(join(tmpdir(), "aimode-resume-"));
  const workDir = await mkdtemp(join(tmpdir(), "aimode-resume-work-"));
  let sessionDir = "";
  try {
    await writeFile(join(root, "app.js"), "const value = 1;\n", "utf8");
    const options = { workspaceOnly: true, config: {} };
    const first = new Session(root, options, workDir, null);
    await first.startSession();
    sessionDir = dirname(first.sessionFile);
    await first.readForAgent("app.js");
    await first.stageWrite("app.js", "const value = 2;\n");
    first.activeTask = {
      request: "change the value to 2",
      plan: ["read app.js", "stage the new value"],
      actionHistory: ["read app.js", "staged app.js"],
      userAnswers: [],
      latest: "staged app.js; validation pending",
      steps: 3,
      appliedChanges: []
    };
    const saved = await first.savePendingTask("Google AI Mode usage limit reached");
    assert.ok(saved);
    assert.equal(first.pendingTask.request, "change the value to 2");

    const second = new Session(root, options, workDir, null);
    const info = await second.resumeSession(first.id);
    assert.equal(info.resumed, true);
    assert.ok(second.pendingTask);
    assert.equal(second.pendingTask.request, "change the value to 2");
    assert.deepEqual(second.pendingTask.plan, ["read app.js", "stage the new value"]);
    assert.match(second.pendingTask.message, /usage limit/i);

    const restored = await second.restorePendingTask(second.pendingTask);
    assert.equal(restored.restored, 1);
    assert.deepEqual(restored.skipped, []);
    const [change] = [...second.staged.values()];
    assert.equal(change.rel, "app.js");
    assert.equal(change.newText, "const value = 2;\n");

    // A no-progress stop also saves a resumable checkpoint.
    second.activeTask = {
      request: "change the value to 2",
      plan: ["read app.js", "stage the new value"],
      actionHistory: ["re-read app.js (content already provided)"],
      userAnswers: [],
      latest: "re-read app.js",
      steps: 5,
      appliedChanges: []
    };
    await second.finishTurn({
      request: "change the value to 2",
      summary: "Stopped because the agent re-read app.js repeatedly.",
      steps: 5,
      changes: [],
      incomplete: true
    });
    assert.ok(second.pendingTask);
    assert.match(second.pendingTask.message, /re-read app\.js/i);

    // A completed turn clears the checkpoint so a later "continue" does not
    // resurrect an old task.
    await second.finishTurn({
      request: "change the value to 2",
      summary: "done",
      steps: 6,
      changes: [],
      incomplete: false
    });
    assert.equal(second.pendingTask, null);

    const third = new Session(root, options, workDir, null);
    await third.resumeSession(first.id);
    assert.equal(third.pendingTask, null);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
    if (sessionDir) await rm(sessionDir, { recursive: true, force: true });
  }
});
