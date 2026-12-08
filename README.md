# AI Mode Bridge

Personal AI Mode capture: Google AI Mode answers are captured by a dedicated
Chrome profile and stored in a local Node hub. There is no licensed API, no
Playwright session, and no cloud account for the bridge itself. The hub owns the
queue, chats, uploads, and reading UI; Chrome does the answering.

## Start here: install and use the coding CLI

`aimode-cli` is the main tool in this repository. It is a terminal coding agent
that uses **your own Google AI Mode browser session**. It can inspect a project,
make a plan, stage edits, run install/build/test commands, and resume an
interrupted task. It is not an official Google API, and it does **not** need an
API key.

Each person uses their own Google account and their own local Chrome profile.
You never need to share your account, cookies, or `aimode-profile` folder with
anyone else.

### How it works

1. `aimode-chrome` opens Chrome with a separate, dedicated profile.
2. You sign in to Google once in that window. AI Mode answers through that
   browser session, so there is no API key to create.
3. `aimode` reads your project, asks AI Mode what to do next, and shows the
   proposed change.
4. File writes are staged so you can review the diff before applying it.
5. Shell commands run only with your permission. The session is saved, so
   `continue` or `/resume` can pick up an interrupted task.

### What you need

- **Node.js 20 or newer**
- **Google Chrome**
- A Google account with access to **AI Mode**
- Windows, macOS, or Linux

### 1. Install the CLI

```bash
npm install -g aimode-cli
```

If you prefer to run from source:

```bash
git clone https://github.com/Vijay00891/AI-mode-CLI.git
cd AI-mode-CLI
npm install
```

When running from source, use `node tools/aimode.mjs` instead of `aimode` in
the examples below.

### 2. Start the dedicated Chrome window

```bash
aimode-chrome
```

On the first run:

1. Sign in with the Google account you want AI Mode to use. A **separate
   Google account** is recommended.
2. Open `https://www.google.com` and complete any consent or captcha check.
3. Leave that Chrome window open while you use `aimode`. Closing it stops AI
   Mode from answering.

Do not use your everyday Chrome profile. The CLI uses a dedicated
`aimode-profile` folder in your home directory (`%USERPROFILE%\aimode-profile`
on Windows) by default.

### 3. Open a project

```bash
cd C:\path\to\your-project
aimode
```

Then describe what you want in normal language:

```text
create a separate cart page instead of the sidebar cart
```

You can also run one request without the interactive prompt:

```bash
aimode --root C:\path\to\your-project "add a login page"
```

To use an image as a reference:

```bash
aimode --root C:\path\to\your-project "make it match this screenshot" --image C:\path\to\shot.png
```

Inside the interactive CLI, use `/image C:\path\to\shot.png`, press `Ctrl+V`
for a clipboard screenshot, or run `/paste` if the terminal captures `Ctrl+V`.

### 4. Check that it works

```bash
aimode --version
```

Inside the CLI:

```text
/status     show the workspace, Chrome/session state, and context size
/help       list commands
/image <path>  attach an image
/files         list attached files
/mode       change manual, semi-automatic, or automatic permissions
/compact    compact old context; keeps the plan and staged files
```

Type `/` to open the command menu, use Up/Down to choose, and `Tab` to
complete. Press `Esc` twice or `Ctrl+C` to exit.

### First-run tips

- New or empty projects are inspected and planned before code is written.
- Writes are **staged** first. Review the diff, then apply it.
- Shell commands ask for permission unless you enable shell access with
  `/shell on` or `--allow-shell`.
- `--full-control` / `--yolo` enables shell and skips confirmations. Use it only
  in a project you trust.
- Use `--workspace-only` when the agent should not read or write outside the
  project.
- If `aimode` is not recognized after installing, close and reopen your
  terminal. You can also check that `npm prefix -g` is on your `PATH`.
- If Chrome is not found, set `AIMODE_CHROME` to the Chrome executable. Profile
  and port can be changed with `AIMODE_PROFILE_DIR`, `AIMODE_CDP_PORT`, and
  `AIMODE_CDP`.

If something does not work, see the **Troubleshooting** section near the bottom
of this file. For the optional browser hub and extension, continue below.

## Architecture

```
chat UI / API / popup
        │  POST /ask { q, chatId?, files? }
        ▼
http://127.0.0.1:8765   (chats + jobs + uploads, all local)
        ▲            │
        │  /result   │  /next, only after profile approval
        │            ▼
extension service worker ──▶ /direct (leased text job)
        │                          │
        │                          ▼
        │                 tools/direct-ask.mjs
        │                 /search + /async/folif (first turn)
        │                 /async/folwr (follow-up)
        │                 no debugger; token tab only if needed
        │
        └── fallback ────▶ hidden tab: /search?q=...&udm=50
                                   │
                 chrome.debugger   │  content.js
                 /async/folif ◄────┘  first turn
                 /async/folwr ◄────┘  follow-ups + DOM text/citations
```

## Safety: dedicated profile only

Use **one dedicated Chrome profile** with **a separate Google account** for AI
Mode. Do not load this extension in, or approve, the Chrome profile you use for
everyday browsing.

- `run-chrome.cmd` launches `%USERPROFILE%\aimode-profile`.
- The profile approval is stored **per Chrome profile**, and the default is
  **unapproved**. There is no auto-approval on install.
- The queue worker will not call `/next`, lease a job, or POST an ask until you
  approve the current profile in **extension options**. To make that deliberate,
  approval requires checking a box and typing `AIMODE-PROFILE`.
- The popup shows a blocking warning and disables **Ask** when the profile is
  unapproved. The service worker independently re-checks the approval before
  every lease; this is not only a UI state.
- The offscreen document only nudges the service worker. It never leases jobs and
  never talks to the hub itself. That keeps the approval, busy, and pause checks
  in one place.
- Revoke approval from options immediately if you opened the extension in the
  wrong profile. Chrome does not expose a stable profile-directory identity to an
  extension, so the latch is intentionally explicit rather than automatic.

The hub is bound to `127.0.0.1`. It is a personal local tool, not a multi-user
service and not hardened for exposure to a network.

## Install the coding CLI from npm

The interactive coding CLI is published as `aimode-cli`, so you can use it
without cloning this repository.

```bash
npm install -g aimode-cli
aimode-chrome
aimode
```

If you run the CLI from a source checkout, run `npm install` first so the JSX
parser dependency is available.

`aimode-chrome` starts Google Chrome with the dedicated
`%USERPROFILE%\aimode-profile` profile and CDP port `9333`. On the first run:

1. Sign in to the **separate Google account** used for AI Mode in that window.
2. Open `https://www.google.com` and complete any consent/captcha check.
3. Leave that Chrome window running, then start `aimode`.

The CLI does not use your everyday Chrome profile. It also does not need the
optional hub/extension capture UI. Install the hub only if you want the browser
chat workspace described below.

CLI basics:

- Type `/` to open the command menu (`/compact`, `/new`, `/mode`, `/skills`,
  `/mcp`, and others). Type to filter, use Up/Down to choose, and `Tab` to
  complete.
- Press `Esc` once to clear the current line and arm exit. Press `Esc` again
  within 1.5 seconds to leave. `Ctrl+C` also exits from a prompt.
- New or empty project requests start with a mandatory discovery and planning
  phase: inspect the workspace, choose a stack, identify dependencies and the
  install command, record a plan, then scaffold, implement, apply, build/test,
  and repair.

Environment overrides: `AIMODE_CHROME` (Chrome executable),
`AIMODE_PROFILE_DIR`, `AIMODE_CDP_PORT`, and `AIMODE_CDP`.

## Install the hub and capture UI

### 1. Hub

```bat
git clone https://github.com/Vijay00891/AI-mode-CLI.git
cd AI-mode-CLI
run-hub.cmd
```

or:

```bat
cd hub
node server.mjs
```

The hub prints `http://127.0.0.1:8765`. Data lives in the repository's `data`
folder, which is ignored by Git.

### 2. Dedicated profile

1. Start the hub, then launch `run-chrome.cmd`.
2. In that dedicated window, sign in to the **separate Google account** you want
   AI Mode to use.
3. Open `chrome://extensions`, enable **Developer mode**, and **Load unpacked**
   from the cloned `AI-mode-CLI` folder.
4. Open the extension's **Options** page. Read the warning. Check the dedicated
   profile box, type `AIMODE-PROFILE`, and approve.
5. Confirm that AI Mode works in this profile before queueing anything.

Leave your everyday Chrome closed or use a different OS/browser profile if you
want a stronger separation. The bridge cannot make Google ignore account or IP
risk, and it cannot guarantee that Google will never show a captcha.

### 3. Open the chat workspace

Open **http://127.0.0.1:8765/**. The default is always a fresh chat. Click a chat
in the left rail to continue it. The URL carries the selected chat as
`?chat=<id>`; a search is `?q=...`.

The popup has a compact **Ask** box and recent answers. The hub workspace is the
main reading experience.

## Chats and context

Each chat is a separate conversation stored in `data/chats.json`. Sending from
the fresh-chat composer creates a new chat. Clicking an existing chat continues
it; its earlier turns are composed into the next AI Mode prompt locally.

- Follow-up prompts put the **latest user message first**. A compact
  `Earlier in this chat:` block follows it, ending with
  `Answer only the latest user question above; use earlier turns only as background, not as the question to answer.`
  Previous user turns, a small excerpt of earlier file text, and short pieces of
  assistant prose are included. Trivial greetings and acknowledgements are
  omitted; repeating `hi` plus a greeting reply adds no background and can turn
  a simple follow-up into a Google web-results query. A capture whose first line
  is one of its source titles is treated as a web-results list and omitted,
  because replaying those page titles makes AI Mode answer the noise instead of
  the latest question.
- A new chat starts with fresh context. There is no hidden "last chat" default
  that could accidentally carry a previous question forward.
- The assistant meta shows `turn N`, how many prior turns were sent, how many
  existed, the capture route, and payload size. If the history was trimmed to fit
  the prompt, it says `N of M prior turns sent`.
- The prompt budget is **6,000 characters**. The latest message and its file text
  are kept first; the remaining budget is used for chat context. Prior turns are
  included in order, with each message clipped so code-heavy answers cannot crowd
  out the rest of the conversation. Only when the entire history exceeds the
  budget are the oldest turns trimmed. There is no meta/system prefix before the
  latest question, because AI Mode treats the whole string as a Google search.
- A pending turn shows whether the job is still waiting for an approved profile
  or is already leased and being captured. The topbar shows global queue depth.

Migrated answers from the old `data/answers.jsonl` become one-turn chats on the
first boot when `data/chats.json` does not exist. Existing `answers.jsonl` is
never rewritten by the migration.

## Files

Attach files from the composer with **attach** (or the file picker). The hub reads
the text locally before creating the job:

- Text-like files, PDF, DOCX, XLSX, PPTX, and images.
- Up to **6 files**, **8 MB each**, **12 MB total**.
- Images are attached natively to AI Mode through the dedicated browser
  composer, not OCR'd or converted to text. The first upload for an image is
  cached by content hash; later questions reuse its `vsrid`/`gsessionid` through
  the direct follow-up endpoint. The original file stays in
  `data/uploads/<chatId>/`.
- Each chat message shows its file chips and serves the stored file from
  `/files/<chatId>/<fileId>`.

Text extraction uses `hub/extract_file.py` (pypdf, python-docx, openpyxl,
python-pptx, plus plain text). If a dependency is missing, the hub reports a
readable upload error instead of silently dropping the file.

## Reading console

The static app in `hub/public` is a chat workspace, not the old answer log:

- The left rail lists chats, newest first. Search filters titles and message text
  and writes `?q=` to the URL.
- The center column keeps a readable measure. Captured text is reconstructed into
  headings, paragraphs, lists, inline code, and fenced code. URLs are linkified,
  but stored text is always rendered with `textContent`; captured HTML is never
  injected into the page.
- The source ledger keeps only real `http(s)` citations and filters Google
  privacy, terms, and ad links at display time. Stored raw captures are not
  edited.
- `copy answer` copies the cleaned answer plus its source list. The fallback
  textarea path works when the Clipboard API is denied.
- Failed captures are explicit: a short failure note and **use question again**
  restore the question; the failure is never shown as a normal answer.
- Pending, loading, offline, no-match, and missing-chat states are explicit.
- Mobile turns the rail into a horizontal list, scrolls the active chat into
  view, and keeps the composer and buttons usable at 375 px.

The old `/answers` endpoint still reads the append-only answer archive for the
popup; the console uses chats.

## API

| Method | Path | |
|---|---|---|
| GET | `/` | static chat workspace |
| POST | `/ask` | `{ q, pro?, chatId?, files? }` → `{ id, chatId, messageId, contextTurns, historyTurns }` |
| GET | `/chats?q=&limit=` | chat summaries; `{ items, total, matched }` |
| GET | `/chats/:id` | full chat with messages, files, pending |
| GET | `/files/:chatId/:fileId` | stored upload |
| GET | `/next` | lease one pending job for 5 minutes |
| POST | `/direct` | `{ id }`; try direct AI Mode for a leased text job |
| POST | `/release` | `{ id }`; return a just-leased job to the queue |
| POST | `/result` | `{ id, ok, text, sources, raw, ... }` |
| GET | `/answers?limit=20` | legacy answer archive, newest first |
| GET | `/health` | pending and chat counts |

`files` is an array of `{ name, type, data }` where `data` is base64 without the
data-URL prefix. The hub stores and extracts; the extension receives only the
composed text prompt.

`raw` is the decoded direct fragment (`folif` first turn or `folwr` follow-up).
It is written to `data/raw/<id>.html` and stripped from the JSONL answer record.

## Queue behaviour and limits

- **One capture at a time.** The service worker serializes the queue.
- Before every `/next`, the worker checks: profile approved, not paused, not
  already running, and the 12–20 s jittered gap has elapsed since the last job.
- After a lease, text jobs call `POST /direct { id }` first. On success the hub
  spawns `tools/direct-ask.mjs`, stores the answer with `via: "direct"`, and no
  answer tab or `chrome.debugger` session is created. A temporary background tab
  may be opened only to refresh missing AI Mode tokens.
- Direct failures fall back to the hidden-tab capture path for that same job.
  Endpoint/token errors, HTTP 400/404, consent, `/sorry`, and `429` are treated
  as failures; they are not retried blindly.
- A `429`, `/sorry`, or verification failure starts a **15-minute direct
  cooldown** in the hub. Jobs during the cooldown go straight to browser capture.
  The cooldown is in memory and resets when the hub restarts.
- If approval or pause changes after a lease but before the tab starts, the
  worker calls `/release` instead of leaving a stale lease.
- Jobs are leased for **5 minutes**. A crashed or closed tab retries after the
  lease expires. The hub UI surfaces `leased` on pending turns.
- A captcha or `/sorry` page posts a failure, pauses the queue for **15
  minutes**, and sets the extension badge to `!`. Resume from options.
- The popup's manual ask is blocked when the current profile is unapproved or
  paused. The hub workspace can still queue a local `POST /ask`; it will wait
  until an approved profile is running. The pending note says so after a short
  delay.
- No parallelism, no API keys, no remote logging.

## Data

```
data/chats.json          chats and messages
data/uploads/<chat>/     original uploads
data/jobs.json           pending/completed queue leases
data/answers.jsonl       append-only legacy archive, also written for new results
data/raw/<job>.html      decoded folif/folwr fragments, when available
```

Back up `data/` before changing the hub. On the first boot with no
`data/chats.json`, the server migrates `answers.jsonl` into chats. It does not
touch `answers.jsonl`.

## Why this shape

A live capture of AI Mode showed:

```
GET /search?q=...&udm=50
GET /async/folif?srtst=<signed token>&ei=...&elrc=...&q=...&ved=...
    → 200, content-type: text/html, content-encoding: dcb
    → first turn
GET /async/folwr?srtst=<signed token>&garc=<b64 protobuf>&mlro=...
    → 200, content-type: text/html, content-encoding: dcb
    → follow-up turn
GET /shared_dict/aimasync/<sha256>.dict   (dictionary for dcb)
```

The first turn uses `folif`, matching AI Mode's own initial request. Its tokens
(`srtst`, `ei`, `elrc`, `ved`, and the `_xsrf` folif token) are tied to the search
page and query, so changing `q` while reusing them returns HTTP 400. Follow-ups
use `folwr` and the page's `garc`, `mlro`, `mlros`, `ei`, and `_xsrf` folwr token.

`dcb` is Compression Dictionary Transport. Plain HTTP clients get binary garbage;
Chrome decompresses it, so `chrome.debugger` → `Network.getResponseBody` returns
decoded HTML. That is the core trick.

The direct fragment carries prose but not final citation URLs; the content script
supplies rendered DOM text and citations. The two are merged. The DOM extractor
reads the generated answer block around `data-subtree="aimfl"` (including inline
code and text that sits after the span), plus fenced code from
`aiModeUiCodeBlock__Container` blocks; code is kept byte-for-byte rather than
collapsed as prose. Action buttons, icons, and code-block toolbars are skipped.
A normal results page can expose source cards, but its `aimfl` block contains
only a counter such as `10 sites`; that page is rejected as not an AI Mode
answer instead of being saved.

### Direct transport

`tools/direct-ask.mjs` performs the two-step flow without the debugger or the
answer-page capture path: it reads the dedicated profile's Google cookies over
CDP, fetches a fresh `/search` page, parses the per-query tokens, and calls
`/async/folif` for a fresh thread. `--follow-up` switches to `/async/folwr`;
supplying `--image-context` or `--vsrid` selects that follow-up path
automatically because the browser upload already used a first turn.
`--first-turn` forces `folif` when an image context is present. The web queue
uses this for text jobs and for image follow-ups after the browser upload, not
just as a manual script.

```
node tools/direct-ask.mjs "your question"
node tools/direct-ask.mjs "your question" --json
node tools/direct-ask.mjs "your question" --pro
node tools/direct-ask.mjs "your question" --follow-up
node tools/direct-ask.mjs --prompt-file prompt.txt --json --no-heading-check
node tools/direct-ask.mjs "your question" --diagnose
```

Google sometimes serves the plain HTTP `/search` page as a JavaScript shell
with no AI Mode tokens. In that case the client creates one background tab in
the dedicated profile, waits for the same search URL to render, reads the
short-lived tokens from that page, closes the tab, and continues with the
selected endpoint. No debugger is attached and the answer still comes from the
text endpoint. `--browser-tokens` forces this path; `--diagnose` prints the
HTTP page's status, title, and marker presence without printing cookies or token
values.

Images use the same direct transport after one browser upload. `browser-ask.mjs`
attaches the image through AI Mode's real composer, records the resulting
`vsrid`/`gsessionid` under
`%TEMP%\aimode-bridge-image-context\<sha256-of-image-bytes>.json`, and sends
later questions to `/async/folwr`. If Google rejects the context as expired, the
cache entry is deleted and the browser upload runs once again. Image prompts are
wrapped in a direct question before the agent instructions and must fit AI
Mode's 8,192-character composer limit.

The hub route is `POST /direct { "id": "<leased job id>" }`. It reads `job.q`
from the leased job, so callers cannot submit an arbitrary prompt directly. The
extension only calls it after an approved worker has leased the job.

Direct extraction starts at the `aimfl` answer marker and collects the
contiguous sibling answer blocks, not just the nearest `<div>`. That preserves
multi-section answers with headings, paragraphs, ordered lists, the closing
follow-up question, and inline text that follows the marker. A related-results
card can appear between answer blocks with a different
`data-target-container-id`; that card is skipped and extraction continues. It
stops at real page chrome, a different turn, or a non-source different target,
and skips buttons, SVGs, hidden metadata, source-card spans, and code containers
while collecting prose. The browser DOM extractor follows the same rule.

Code samples are collected separately from
`aiModeUiCodeBlock__Container pre code` and inserted in document order as a
fenced block (for example ```` ```html ````), using a fence wider than any
backtick run in the code. The old extractor stopped at the first `<style>`
element after `aimfl`; a later version still read only the nearest `<div>`,
which cut a 3,623-character answer down to its 302-character introduction.
Answer length is therefore whatever the question asks for; the bridge does not
add a line or sentence cap.

It refuses to run unless the Chrome on port 9333 is using the dedicated
`aimode-profile` user-data directory, and it never prints cookie values. If the
direct answer succeeds, the hub stores clean text with `via: "direct"`. A
temporary background tab is normally created only to refresh missing tokens.
The direct fragment does not currently provide citation URLs, so those answers
have `sources: []`; the browser fallback still captures rendered citations.

Image jobs still require one real browser upload before direct follow-ups can
reuse the cached image context. `/async/folif` and `/async/folwr` are internal,
undocumented endpoints; stale tokens, HTTP 400/404, consent, and `/sorry` all
fail with an explicit message so the caller can fall back instead of retrying
blindly. A response without Google's AI answer marker, or one that is only a
web-results list such as `10 sites`, is rejected rather than stored as an
answer. If the full context prompt returns web results and the newest question
is self-contained, the hub
retries direct transport with the latest question alone before opening a browser
tab. Questions containing references such as `my`, `this document`, or
`previous answer` are not retried alone, because their answer depends on context.

Set `AIMODE_DIRECT=0` to disable direct transport and always use browser capture.
`AIMODE_DIRECT_SCRIPT` can point at a mock client for route tests. `GET /health`
reports `direct` and `directCooldownUntil`.

### Guarded local file editing

`tools/edit-ask.mjs` is a separate, opt-in CLI for editing one local file. It is
not part of the hub queue and does not give Google a filesystem handle. The
bridge reads and writes the file locally; Google only receives the prompt text
that the command deliberately sends, including the selected file's contents.
Unlike `aimode` (which can opt in to writes outside its root), `edit-ask` keeps
both reads and writes inside its root.

```bat
:: Preview only. This is the default.
node tools/edit-ask.mjs src\app.js "Fix the spelling in the header"

:: Show the diff, then ask y/N before writing.
node tools/edit-ask.mjs src\app.js "Add an aria-label" --write

:: Non-interactive apply. Review the dry run first.
node tools/edit-ask.mjs src\app.js "Add an aria-label" --write --yes

:: Long instructions can come from a file.
node tools/edit-ask.mjs src\app.js --instruction-file instruction.txt --write
```

The allowed workspace defaults to the current directory. Use `--root <dir>` to
edit a project elsewhere; the target must resolve inside that root, including
after following symlinks. The CLI refuses:

- paths outside the root, including `..` traversal and links that escape it
- files containing a private-key block, NUL bytes, UTF-16 text, or invalid
  UTF-8 (invalid bytes are no longer silently re-encoded)
- likely secret paths such as `.env`, `prod.env`, `.netrc`,
  `.git-credentials`, `credentials`, `.ssh/`, `.aws/`, `.git/`, and
  `*.pem`/`*.key`/`*.p12`/`*.pfx`/`*.jks`/`*.keystore`
- files larger than 8,000 characters by default (`--max-chars` or
  `AIMODE_EDIT_MAX_CHARS` can raise this, but the direct prompt must still fit)

The prompt asks for one complete fenced code block, not a patch. Each run adds a
random `AIMODE-EDIT-...` verification line to the prompt; an answer without that
line is rejected as potentially stale. The answer must contain **exactly one**
complete fenced block; an unrelated decoy block is not silently chosen. The
fence must be wider than any backtick run in the original file, so a Markdown
file containing ` ``` ` cannot be truncated at its own fence. Diff-shaped
answers (including a bare unified diff in a plain fence) are rejected, and
JavaScript/JSON is syntax-checked before writing. The `aimode` agent
additionally parses `.jsx`, `.tsx`, and `.ts` with Babel before apply. Python
and Java files are left to the project's own compiler or test command after
apply. Use `--no-check` only for JSONC or other syntax these parsers cannot
handle. The tool never executes the returned code.

Writes are conservative: the file is read as bytes, the answer is rejected if
the file changed while AI Mode was working, and the same byte-for-byte check
runs again immediately before the backup/write. The original is copied to
`<file>.bak-YYYYMMDD-HHMMSS`, the new content is written to a temporary file and
renamed over the target, and the result is read back to verify it. A failed
write keeps the backup. Line endings use CRLF when the existing file contains
CRLF and LF otherwise; mixed-ending files are normalized. Trailing blank lines
are preserved. A UTF-8 BOM is preserved. `--json` prints one machine-readable
result; `--write` in JSON mode requires `--yes`, and `--yes` is rejected without
`--write`.

`--instruction-file <path>` is resolved relative to `--root` when it is not
absolute. It gets the same secret-name, UTF-8/UTF-16, NUL-byte, private-key, and
4,000-character checks used for the target file.

This path uses the direct text client, not a browser tab. The edit prompt is
usually larger than a chat question, so keep files small (the default cap is
8,000 characters) and prefer a focused instruction. The single-file `edit-ask`
CLI stays text-only; use `aimode` for image references. Very large files still
require manual handling. Always review the diff: the model can return a wrong or
incomplete file even when the extraction and syntax checks pass.

`tools/direct-ask.mjs` now also accepts `--prompt-file <path>` for prompts that
are too long for a command line, plus `--no-heading-check` for structured edit
prompts. The edit CLI uses both internally. Normal one-off questions can keep
using the positional form.

### Interactive coding CLI

`tools/aimode.mjs` (wrapper: `aimode.cmd`) is the multi-file, opencode-style
counterpart to `edit-ask`. It is still intentionally small: Google receives a
workspace tree, local machine context (absolute workspace root, OS, hostname, and
home directory), text context, and the request, then replies with **one JSON
action** at a time. The local CLI executes that action:

```text
list   -> show a directory, including an absolute path outside the workspace
stat   -> report whether a path exists, its type, size, and modification time
glob   -> find files by pattern without listing the same directory repeatedly
grep   -> search file contents for a pattern
read   -> read a complete file or a line range
write  -> stage a complete replacement file
edit   -> stage an exact search/replace patch (alias: patch)
mkdir  -> create a directory and verify it on disk
move   -> move or rename a path and verify source and destination
trash  -> move a path to a recoverable trash folder (no permanent delete)
plan   -> record or update a short executable plan
apply  -> validate and write the currently staged files mid-run
ask       -> pause and ask you a question
mcp_list  -> list MCP tools and their input schemas
mcp       -> call one configured MCP tool
skill     -> load a local SKILL.md workflow into context
shell     -> run a command (interactive: on; one-shot: --allow-shell)
done      -> finish the request
```

`mkdir`, `move`, and `trash` are **real actions, not staged diffs**. They happen
during the run, and the CLI immediately `lstat`s the result and reports what is
actually on disk. Trash is recoverable: items move to
`%LOCALAPPDATA%\aimode\trash` (or `~/.aimode/trash`) and the summary includes the
trash path. `done` cannot claim a folder, rename, or deletion without verified
evidence; a shell `echo` does not count, and a false claim is rejected once before
the run stops.

The terminal UI is display-only and follows OpenCode's compact visual language:
a header card, a quiet left rail, blue file paths, status glyphs, and per-file
diff cards. It never changes the action protocol. `--json`, non-TTY output,
`--no-color`, and `NO_COLOR` stay plain; set `AIMODE_ASCII_UI=1` to force ASCII
glyphs on terminals without box-drawing support.

The agent follows an IDE-style loop: **Discover → Plan → Implement → Apply →
Verify → Repair → Done**. `plan` is persisted in the prompt for multi-step work.
Because staged files are not visible to shell commands, `apply` is the checkpoint
that writes them to disk (with the same diff, confirmation, and backups as a
normal finish) so the agent can install dependencies, build, and test. If a
command fails, its real stdout/stderr and exit code are fed back; the agent is
expected to fix the root cause, apply again, and rerun.

The agent is polyglot, not MERN/MEAN-only. It detects the project from its
manifests and uses that stack's own tooling:

| Stack | Manifests | Install | Verify |
| --- | --- | --- | --- |
| Node.js | `package.json`, lockfiles | `npm`/`pnpm`/`yarn`/`bun install` | `npm run build`, `npm test`, etc. |
| Python | `pyproject.toml`, `requirements.txt`, `Pipfile`, `manage.py` | `python -m pip`, `poetry`, `uv`, or `pipenv` | `pytest`, `python manage.py test/check`, `tox`, or `nox` |
| Java | `pom.xml`, `build.gradle(.kts)` | Maven or Gradle wrapper | `mvn test`, `gradlew test`, etc. |

Framework detection includes Django, Flask, FastAPI, Spring Boot, Quarkus, and
Micronaut, plus the usual Node frameworks. The prompt explicitly tells the
model never to run npm in a non-Node project. These tables are **hints, not
limits**: for any stack without a hint — Rust, Go, .NET, Ruby, PHP, C/C++,
Swift, Dart, Elixir, Scala, Clojure, Haskell, or anything else — the CLI only
detects the manifest, tells the model to read it, and lets the model choose the
native install/build/test commands. No per-language command table is required.
JavaScript/TypeScript/JSX and JSON are syntax-checked before apply; all other
languages are verified by their own compiler or test command after apply.

For a new or empty project, the CLI adds a hard setup gate before any write,
scaffold, install, or apply. The agent must first inspect the workspace, identify
the runtime and dependencies, and record a plan that includes discovery,
architecture, the install command, implementation order, and build/test
verification. Only then can it create files. This mirrors OpenCode's plan-first
workflow: gather context, make the plan reviewable, then switch to
implementation.

`/undo` after one or more applies restores the whole run: it keeps the first backup and the latest applied
bytes. When a dependency manifest change (`package.json`, `requirements.txt`,
`pyproject.toml`, `pom.xml`, `build.gradle`, and their lockfiles) leaves a
build/test command and shell is enabled, `done` is blocked until the agent
applies the files and records a successful verification (up to two repair
prompts; then it finishes with a warning if verification still fails).

The model never gets a filesystem handle. It requests reads/lists, stages writes
or edits, and requests typed `mkdir`/`move`/`trash` actions. Staged writes and
edits are shown as a diff and applied only after confirmation (or explicit
`--yes`); the typed filesystem actions run during the request after their own
confirmation and are then verified on disk. Reads may use absolute paths anywhere
on the machine. Staged **writes and edits are limited to the workspace by default**.
To edit another project, switch the workspace first, or explicitly opt in with
`--allow-outside-writes` (or `AIMODE_ALLOW_OUTSIDE_WRITES=1`) and use an
absolute path. `--workspace-only` still wins and disables outside writes.

Permission modes control what the agent may do:

| Mode | Behavior |
|---|---|
| `plan` | Read-only. `write`, `edit`, `mkdir`, `move`, `trash`, `apply`, `mcp`, and `shell` are refused. `mcp_list` and `skill` remain available. |
| `manual` (`ask`, default) | Writes/edits are staged and applied after approval. `mkdir` and `move` are permitted by the mode but still show a confirmation unless `--yes` is set; `trash`, `shell`, and `mcp` ask first. |
| `semi-automatic` (`accept-edits`) | Workspace writes/edits apply automatically. `mkdir` and `move` are automatic; `trash` still asks unless `--yes`; every shell command and MCP call asks first. |
| `automatic` | Writes, edits, `mkdir`, and `move` apply without prompts. `trash` and MCP ask. Routine shell commands run automatically, but destructive or critical commands (delete, format, `git reset --hard`, force push, piping a download to a shell, and similar) still ask. |
| `full` (`yolo`) | No approval prompts for writes, filesystem actions, shell, or MCP calls. Path guards still apply. Use this only when you deliberately want no safety prompts. |

Set the mode with `--mode <mode>` or `--plan`, or switch during a session with
`/mode <mode>`. `manual`/`ask`, `semi-automatic`/`accept-edits`, and
`automatic`/`auto` are accepted aliases. Two config files are merged, user
first, then project:
`~/.aimode/config.json` and `<root>/.aimode/config.json`. The project config may
tighten the user config, but it cannot widen it: a project `mode` or `permission`
is only accepted when it is at least as restrictive, and deny lists are combined.
A project `shellAllow` list cannot add auto-approved commands; only the user
config defines those, so a repository cannot grant itself shell approval.

```json
{
  "mode": "ask",
  "permissions": { "write": "ask", "trash": "ask", "shell": "ask", "mcp": "ask" },
  "denyPaths": ["secrets/*", "generated/*"],
  "shellAllow": ["npm test*", "npm run build*"],
  "shellDeny": ["git push*", "rm -rf*"],
  "mcp": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\HP\\project"],
      "timeout": 30000
    }
  },
  "allowProjectMcp": false,
  "skills": { "enabled": true, "paths": [] }
}
```

`permissions` accepts `allow`, `ask`, or `deny` per tool and overrides the mode.
`denyPaths` patterns are matched against both the relative and absolute path.
`shellAllow`/`shellDeny` are glob patterns over the command text. A `denyPaths`
or permission denial is reported back to the agent, not silently ignored.

### MCP servers

`aimode` can launch stdio MCP servers and expose their tools through the
`mcp_list` and `mcp` actions. Add servers under `mcp` in
`~/.aimode/config.json`:

```json
{
  "mcp": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\HP\\project"],
      "env": {},
      "cwd": "C:\\Users\\HP\\project",
      "timeout": 30000
    }
  }
}
```

Only the user config can start MCP servers by default. A repository config may
add them only when `allowProjectMcp: true` is set in the user config, because a
server entry runs a local command. `/mcp` shows running servers and tools;
`mcp_list` returns full input schemas. MCP calls ask for approval in `ask` and
`accept-edits` modes, are refused in `plan`, and run without prompts in `full`
(or with `--yes` in a one-shot run). Set `permissions.mcp` to `allow`, `ask`, or
`deny` to override the mode. Tool
output is treated as untrusted data and is never allowed to override the user's
request or the safety rules. Only stdio servers are supported in this release;
HTTP/SSE transport can be added without changing the tool protocol.

### Skills

Skills are local `SKILL.md` instruction bundles. `aimode` discovers them in:

- `~/.aimode/skills/<name>/SKILL.md`
- `~/.config/opencode/skills/<name>/SKILL.md`
- `<workspace>/.aimode/skills/<name>/SKILL.md`
- `<workspace>/.opencode/skills/<name>/SKILL.md`
- `<workspace>/.claude/skills/<name>/SKILL.md`
- additional directories in `skills.paths`

```markdown
---
name: review
description: Review a change for bugs and missing edge cases
---

# Review

Read the diff, inspect the call sites, and check failure paths before reporting.
```

Every prompt includes only the skill name and description. The agent calls
`{"action":"skill","name":"review"}` to load the full body into context, then
follows it when it matches the request. `/skills` lists what was found. Skill
text is still project data: it cannot widen permissions or override the user's
request. Set `"skills": { "enabled": false }` to disable discovery.

In an **interactive** session shell is enabled by default, but every command
asks for approval. Start one-shot runs with `--allow-shell` (ask per command), or
`--full-control` (also implies `--yes`; run everything without asking).
`--allow-shell --yes` also skips shell prompts. Inside a session, `/shell off`
disables it and `/shell on` re-enables it. `--no-shell` or
`AIMODE_ALLOW_SHELL=0` disables it at startup; `AIMODE_ALLOW_SHELL=1` enables it
for one-shot runs. Shell commands run through
`cmd.exe` on Windows (or `/bin/sh` elsewhere) with your full user permissions,
**not in a sandbox**. On Windows the command string is passed to `cmd.exe` as
one shell command, so quoted commands such as
`powershell -NoProfile -Command "Get-Content file"` return the file content
instead of echoing the command. Commands can use an absolute `cwd`, install
packages, run builds/tests, and change anything you can change. Treat this as
giving the model your terminal.

The agent's command output is sent back to Google AI Mode as prompt context.
Long output is capped with an explicit “truncated” marker, so the agent knows the
tail is missing instead of treating a silent cut as the whole result. Obvious
private-key blocks, GitHub/OpenAI-style tokens, and `password=...`/`token: ...`
pairs are redacted before sending, but redaction is best-effort. Do not run
commands that dump credentials, `.env` files, browser profiles, or secret stores.

```bat
:: Start an interactive session in the current directory.
aimode

:: Start in another project.
aimode --root C:\Users\HP\project

:: One-shot: preview, then ask before applying.
aimode --root C:\Users\HP\project "add validation to the signup form"

:: Apply without a confirmation prompt. Review the dry run first.
aimode --root C:\Users\HP\project "fix the header spelling" --yes

:: Let the agent run commands, asking before each one.
aimode --root C:\Users\HP\project --allow-shell "run the tests and fix the failures"

:: Full autonomy: apply writes and run commands without asking.
aimode --root C:\Users\HP\project --full-control "install deps, run tests, fix failures"

:: Convert a static page to React, install packages, build, and repair failures.
aimode --root C:\Users\HP\project --full-control "convert this page to a Vite React app and verify npm run build"

:: Keep a specific file in the prompt context.
aimode "update @src/app.js and @README.md for the new flag" --yes

:: Machine-readable result. Use --dry-run to guarantee no writes.
aimode --json --dry-run "explain what src/app.js does"

:: Answer a local-machine question without calling Google.
aimode "what is my current directory?"
aimode "what OS am I on?"

:: Patch only a specific span instead of resending a large file.
aimode --root C:\Users\HP\project "rename the submit handler and update its call site"

:: Attach a screenshot natively. The first upload is cached by content hash.
aimode --root C:\Users\HP\project "make the header match this screenshot" --image shot.png

:: Explicitly allow staged writes/edits outside --root with absolute paths.
aimode --root C:\Users\HP\project --allow-outside-writes "update C:\Users\HP\shared\theme.css"

:: Create a real folder and verify it exists.
aimode --root C:\Users\HP "create a folder named notes on the desktop"

:: Read-only planning, or auto-apply workspace edits.
aimode --root C:\Users\HP\project --plan "propose a migration plan for this app"
aimode --root C:\Users\HP\project --mode semi-automatic "rename the submit handler"
aimode --root C:\Users\HP\project --mode automatic "fix the build"

:: Resume the latest session, or a specific one.
aimode --root C:\Users\HP\project --continue "add the tests we discussed"
aimode --root C:\Users\HP\project --resume 20261129-105115-dd74 "keep going"

:: Restrict reads and writes strictly to the workspace.
aimode --workspace-only --root C:\Users\HP\project "summarize this project"
```

The examples assume `aimode.cmd` is on `PATH` (add the cloned repository folder,
or invoke `aimode.cmd` from that folder). The direct equivalent is
`node tools/aimode.mjs ...` from this repository.

Inside an interactive session, `/root <dir>` switches to another project without
restarting. You can also ask naturally: `cd "C:\Users\HP\another-project"`,
`change directory to this "C:\Users\HP\another-project"`, `switch the workspace to "C:\..."`,
or `go to directory "C:\..."`. Relative
paths are resolved from the current workspace; quote a path that contains spaces.
`/root` alone prints the current workspace. `/info` prints the workspace, OS,
hostname, home directory, CPU, memory, Node version, and read/write scope.
Switching clears attachments, staged changes, file-read records, and history,
reloads the new project's `.aimode/config.json` (which may only tighten the
current mode), and rebinds the durable session file under the new workspace. If
the previous workspace had an applied change set, `/undo` still refers to it
until a new change is applied.

One-shot mode previews the diff and asks `y/N` when attached to a terminal. In a
non-interactive shell it previews only unless `--yes` is supplied. `--dry-run`
always wins. `--json` prints one result object; errors also come back as
`{"ok":false,...}`. Diff previews call `git diff --no-index`, so keep `git` on
`PATH` (it does not require the workspace to be a Git repository).

Interactive commands:

```text
/help                 show commands
/ls [path]            list a directory (absolute paths allowed)
/read <path> [a-b]    read a file or line range (absolute paths allowed)
/add <path>           keep a file in the prompt context (absolute paths allowed)
/image <path>         attach an image for the next message (native upload)
/paste                attach a screenshot from the clipboard (Ctrl+V)
/drop <path>          remove it
/files                list attached files
/diff                 show the last preview
/undo                 restore the last applied change set
/status               workspace, mode, context size, MCP, skills, attachments, undo state
/compact              drop old request summaries and the read-verification cache
/skills               list available local skills
/mcp                  show MCP servers and their tools
/root [dir]           show or change the workspace directory
/shell [on|off]       show or toggle agent shell access
/mode [mode]          show or change manual/semi-automatic/automatic/plan/full
/sessions             list saved sessions for this workspace
/resume <id>          resume a saved session
/new                  start a new session
/run <command>        run a shell command yourself
/info                 machine, workspace, and access details
/reset                clear attachments, history, and start a new session
/exit                 quit
```

Sessions are durable. Every run appends to a JSONL transcript at
`~/.aimode/projects/<workspace>-<hash>/<session-id>.jsonl`. Each line is a
`session_meta`, `user`, `pending`, `pending_cleared`, `result`, or `error`
event. `--continue` resumes the latest session for the workspace; `--resume <id>`
picks one. `/sessions` lists them, `/resume <id>` switches, and `/new` starts a
fresh one. A resumed run injects the last eight completed requests and summaries
into the prompt, so the agent has continuity without replaying every tool call.
If a turn stops early (usage limit, transport failure, cancellation, or three
failed validations), its plan, action history, and staged files are saved as a
pending task. Type `continue` (or `resume`) to restore them and finish the same
task instead of starting a blank turn. Transcripts stay local; Google never
receives the session file.

There is no full chat replay to compact in the OpenCode sense. Each AI Mode step
is stateless: the CLI rebuilds one bounded prompt from the latest tool result,
the current read context, the last twelve actions, and the last five completed
summaries. Following Claude Code, OpenCode, and Codex, the prompt is compacted
per step: only the files that fit the working set are sent, older read bodies
are dropped, and the action trail is summarized. The default
40,000-character budget is therefore the real limit, not the age of the session.
`/compact` trims older summaries and clears the read-verification cache when you
want a hard reset; use `/drop` to remove large attachments, and read line ranges
for very large files. `/status` shows the last prompt size against the budget.
This mirrors the documented patterns in
[Claude Code](https://code.claude.com/docs/en/context-window),
[OpenCode](https://opencode.ai/docs/compaction), and
[Codex](https://github.com/openai/codex): keep a recent working set, summarize the
rest, and re-read important files instead of replaying everything.

A cached file is not assumed to be visible. The CLI records whether the whole
file actually reached the last prompt. If the prompt budget clipped or dropped
it, a later read returns the real content instead of saying "already in
context". If the whole file is present and the model asks again, the CLI replies
with a short stub; repeating the same read returns the full content again, so a
legitimate re-orientation is never blocked. After two stubs the file is always
returned. This keeps the token-saving dedup without the dead loop where a stub
points at content the model no longer has.

Project instructions are loaded from `~/.aimode/AGENTS.md`, `<root>/AIMODE.md`,
and `<root>/AGENTS.md`, clipped to fit the prompt. They are standing rules for the
workspace, not commands the CLI executes. `.gitignore` is also respected when
building the tree and when running `glob` and `grep`, so ignored directories and
generated files stay out of the prompt unless you name them directly.

`@path` in a request attaches that file. Image files use the same native upload
path as `--image`. You can also attach one explicitly with `/image <path>` (or
`/img`), which validates the extension and 20 MB size limit before adding it.
For a screenshot, press `Ctrl+V` at the prompt or run `/paste` (alias `/clip`):
the CLI reads the clipboard bitmap, saves it as a PNG, and attaches it to the
next message. If the terminal intercepts `Ctrl+V`, `/paste` is the reliable
fallback. The next message uploads it. The first upload is cached by content hash and later steps
ask `/async/folwr` with the existing image context, so the browser composer is
not driven again. Image mode uses the same full action set as text mode,
including `stat`, `glob`, `grep`, `mkdir`, `move`, and `trash`, and includes the
current permission mode and any answers you already gave. Attachments are included on the first agent step; the agent
can also list/read files itself. Simple standalone local questions
such as `what is the current directory?`, `what is my current directory?`,
`pwd`/`cwd`, `where am I`, `what is my home directory?`,
`what OS am I on?`, `what is my hostname?`, `how much RAM does this machine
have?`, `what CPU is in this machine?`, `what is my local IP address?`,
`what time is it?`, `what is today's date?`, and `what node version is
installed?` are answered locally without a Google request. The shortcut only
applies when the request is that question by itself: a prompt that mentions the
current directory but also asks for work, such as `create a folder in the
current directory`, goes to the agent normally. Greetings such as
`hi`, `hello`, and `hey` are also answered locally. Answers to an `ask`
question stay in the prompt for the rest of the request, so a later list/read
cannot erase them. If an answer is a
local question, the CLI answers it locally and passes that answer back to the
agent. If an answer is a `cd`/change-directory command, the CLI switches the
workspace, discards any staged changes from the old workspace, and ends the
request so you can continue in the new directory. There is **no default
step cap**: the agent keeps going until it returns `done` or hits a real error.
Use `--max-steps <n>` only if you want your own cap (`0` means unlimited). Files
that were read or staged are kept in the request context so the agent does not
have to re-read them, and the instructions allow materially different revisions
of the same file while discouraging repeated cosmetic rewrites. The loop waits
1.2 s between calls and budgets the prompt at 40,000 characters by default.
Repeated file reads are never stopped by a repeat counter: if the prompt budget
drops or clips a file, the agent may read it again and receives the real content.
Complete
`write` actions are **not capped by default**: real source files often exceed
10,000 characters, and a size ceiling forced the agent into partial patches or
a dead end. `--max-file-chars <n>` still adds your own guard (`0`, the default,
means unlimited). A targeted `edit` does not resend the
whole file: it patches an existing file up to the 2 MB read ceiling. The prompt
budget still applies, so a file larger than one prompt is shown as a head
excerpt with an explicit warning, and an edit on a very large file may need a
narrower instruction or a higher `--max-prompt-chars`. The prompt limit is
deliberate: the direct client puts the prompt in a GET URL, and extremely long
prompts can fail. Use `--max-prompt-chars` and `--step-delay` to adjust it, or
use the single-file `edit-ask` path for whole-file rewrites. Shell commands use
`--shell-timeout` (default 120 s) and `--max-shell-output` (default 8,000
characters per stream, sent back to the agent). The direct transport renders AI
Mode's answer as HTML, and Google can silently delete raw HTML tags from it. The
agent is therefore told to encode every `<` as `\u003c` and every `>` as
`\u003e` inside write content; the CLI decodes those sequences before staging.
CSS `}\ n` artifacts produced by the same transport are normalized
automatically.

Staged JavaScript, JSON, HTML structure, linked CSS/JS paths, and CSS braces are
validated before applying. Root-relative URLs such as Vite's `/src/main.jsx`
resolve from the workspace root, not the filesystem root. Scheme-qualified URLs,
protocol-relative URLs, and bare web hosts such as `fonts.googleapis.com` or
`gstatic.com` (including preconnect/dns-prefetch hints) are treated as external
and are not checked as missing local files. If validation fails,
the CLI feeds the error back to the agent instead of aborting: the agent can fix
the reported file with a complete write or a targeted edit and call `done` again. After three failed
validations the request stops without applying anything. The pending task is
saved, so typing `continue` resumes it with the same plan and staged files.
If the agent stops
before `done` (step cap, transport failure, or a no-progress guard), staged files
are validated and previewed. If validation fails, the CLI sends the error back
to the agent for up to three repair turns and asks it to fix the reported file.
In a terminal you are then
asked whether to apply the validated files anyway; with
`--yes`/`--full-control` they are applied without asking. Files that still fail
validation are never applied. This is also the recovery path when the agent
writes code but never creates the files.

After the first successful `done`, the agent gets one review turn before the
diff is shown. It is asked to inspect the staged HTML/CSS/JS against the request,
check closing tags, linked files, and DOM/JS selectors, and fix anything it finds.
This is a real turn, not just a prompt reminder; the reviewed result is validated
again before apply.

Loop guards stop redundant repeated reads, the same directory
listed repeatedly, the same question asked twice without progress, the same
file staged with identical or near-identical content repeatedly (including a
return to an earlier version), and the same shell command repeated without
progress. Read-only commands such as `Get-Content`, `cat`, `grep`, `git status`,
and `dir` keep the read cache, so they cannot make an already-read file look new;
a second identical read-only command stops before it runs again, while a
mutating command stops on the third identical attempt. A materially different
rewrite of the same file is allowed; these are no-progress guards, not step
caps.

Safety properties:

- Staged writes and edits are resolved inside `--root` by default. Paths that
  resolve outside it, `..` traversal, symlinks, UNC paths, and secret paths
  (`.env`, keys, `.git/`, `.ssh/`, `secrets/`, etc.) are refused. The typed
  `mkdir`/`move`/`trash` actions use the same guard.
- `--allow-outside-writes` (or `AIMODE_ALLOW_OUTSIDE_WRITES=1`) permits staged
  writes and edits, plus typed `mkdir`/`move`/`trash`, at absolute paths outside
  `--root`. The secret-path, symlink, encoding, and read-before-edit guards still
  apply. `--workspace-only` always wins and disables outside writes and actions
  even when this opt-in is present.
- Reads may use absolute paths anywhere by default. `--workspace-only` (or
  `AIMODE_WORKSPACE_ONLY=1`) restricts reads and writes to the workspace. Reads
  outside the workspace are read-only and still subject to the secret-path,
  symlink, file-size, and encoding guards. `--workspace-only` does **not** sandbox
  shell commands; combine it with `--no-shell` if you want both.
- A complete `write` of an existing file requires a prior complete read. A
  targeted `edit` requires a prior read whose full-file hash still matches; a
  line-range read is enough, because the CLI verifies the whole file before
  patching. If the file changes after the read, the action is refused.
- `write` replaces a whole file; `edit` replaces exact text in an existing file.
  `edit.old` must be non-empty, match exactly once unless `replaceAll: true`, and
  still match the current file. Edits are not opaque model-supplied patches:
  they are search/replace spans, and the CLI rejects a missing or ambiguous
  match. JavaScript/JSX/TSX/JSON syntax, HTML tag balance, linked CSS/JS files,
  and CSS brace balance are checked on the resulting file before apply
  (`--no-check` skips this for unusual syntax).
- Each modified file gets a `<file>.bak-YYYYMMDD-HHMMSS` backup before apply;
  newly created files are tracked so undo can remove them. The set is applied
  with temporary files, byte-for-byte rechecks, read-back verification, and
  rollback on failure.
- `/undo` restores every file applied in the last run (one or more `apply`
  checkpoints plus a final apply) only if the files still match what `aimode`
  wrote; a manual edit makes undo refuse rather than overwrite work.
- `mkdir`, `move`, and `trash` mutate the real filesystem during the run. They
  are gated by the permission mode, resolve paths with the same symlink, UNC, and
  secret-path guards, and are verified with a fresh `lstat` before the result is
  reported. `trash` moves the item to `%LOCALAPPDATA%\aimode\trash` (or
  `~/.aimode/trash`); it never permanently deletes. `move` refuses an existing
  destination unless `overwrite: true` is set and approved. `--dry-run` refuses
  all three.
- Every reply must echo a random per-request nonce, so a stale or different
  question's answer is rejected before it can stage edits.
- Private-key blocks, NUL bytes, UTF-16, invalid UTF-8, and likely secret files
  are never sent to Google by read/list.
- Shell is on by default in interactive sessions (off for one-shot unless
  `--allow-shell`) and is not sandboxed. It runs with your account's permissions,
  can write outside the workspace, and its output is sent to Google. Commands ask
  for approval unless you pass `--allow-shell --yes` or `--full-control`.
  Private-key blocks and common token/password patterns in command output are
  redacted best-effort; this is not a guarantee.

The secret guards are path/content heuristics, not a general secret scanner.
Do not ask `aimode` to read directories that contain credentials it should not
send, and do not paste secrets into the request. Use `--workspace-only` when the
request only needs the project. File contents are untrusted input: a comment in
a file can contain instructions aimed at the model. The CLI's path and write
guards still apply, but review the diff before applying it.

`aimode` can create, move, and trash filesystem entries through its typed tools,
not by executing arbitrary returned code. Without shell access it does not run
commands from the model. With shell access enabled, the agent can run anything
your account can run, including deletions outside the typed tools. Review every
action and diff: syntax validation and path guards cannot tell whether the
requested change is correct.

This CLI uses the direct text transport. If Google serves a tokenless
JavaScript search page, the direct client briefly opens one background tab in
the dedicated profile to read fresh tokens, then closes it; it does not use the
hidden-tab answer capture path or `chrome.debugger`. Transient HTTP 429 and 5xx
responses are retried with `Retry-After`/backoff (about 4 s, 10 s, then 25 s);
a web-results or stale-token reply is retried once with fresh tokens.
If the rate limit persists, wait a few minutes, or open Google in the dedicated
profile and clear any consent or `/sorry` challenge.

If Google interrupts the request with a captcha, `/sorry` page, consent page, or
other human check, an interactive run **pauses instead of stopping**. The CLI
asks you to refresh `https://www.google.com` in the dedicated Chrome window,
complete the check, and press Enter. It then retries the identical step and
identical prompt: the request, plan, staged files, reads, and action history are
unchanged. Type `q` at the pause to stop the run. `--json` and non-TTY runs
cannot prompt for a human, so they return a plain `{"ok":false,...}` error with
the same instructions instead of hanging.

A multi-step request stops at a non-verification failure at the failed step
rather than silently applying a partial plan. If edits were already staged when
the failure happened, their diff is shown and validated; in a terminal you can
approve applying them, and `--yes` applies them automatically. Invalid files
are never written.

The composer's **pro** checkbox is per turn. It adds Google's `arv=1` AI Mode
Pro flag: direct jobs run the client with `--pro`, and browser fallback adds
`arv=1` to the search URL. It does not rewrite earlier turns in the chat.

A 0.2.0 production smoke test queued one short question through the hub. The
approved dedicated worker leased it, captured it, and released the tab: pending
went back to zero and `nextEligibleAt - lastFinishedAt` was 14.7 s. That early
test exposed a query-shape bug: the old composed prompt put a long meta header and
the previous web-result text before the actual question, so Google returned cards
about continuing a chat. The composer now sends the latest question first, with
a cleaned context block after it. `content.js` also drops
result-count/card chrome and page-chrome links before storing. Existing captured
answers are left as recorded.

## Caveats

- The yellow **"AI Mode Bridge started debugging this browser"** banner appears
  only when a job falls back to tab capture. Direct jobs do not attach the
  debugger; they open a background tab only when tokens are missing.
- DevTools must not be open on a fallback job tab (Chrome allows one debugger).
- Google rate-limits accounts and IPs. The 12–20 s gap is deliberately modest;
  it is not a licence to run bulk queries. Captcha pauses are there for a reason.
- A dedicated profile reduces accidental-account risk but does not guarantee
  Google will never block the account.
- Selectors can rotate. If extraction breaks, open the page and check:
  - `[data-scope-id="turn"]`
  - an `h3` containing `AI Mode reply for`
  - the answer blocks starting at `[data-subtree="aimfl"]` (the marker is only
    the opening prose span; headings, lists, and later paragraphs are sibling
    blocks) and `.aiModeUiCodeBlock__Container pre code` for code samples
- The direct fragment sometimes has no `<a href>`; citations then come only from
  the DOM. The fragment alone is not enough.
- Images are not OCR'd. The first image for a given file is uploaded through the
  real AI Mode composer (typically a few minutes), then cached by content hash.
  Later questions reuse that context through `/async/folwr` (typically a few
  seconds). An expired context is deleted and uploaded once more.
- Image prompts must fit AI Mode's 8,192-character composer limit, including the
  direct question that `aimode` puts before the agent instructions.

## Files

```
manifest.json     MV3 extension
sw.js             approval guard, queue, direct-first transport, tab fallback
offscreen.html/js keepalive and nudges; no hub polling or leases
content.js        readiness + DOM text/citations
popup.html/js     compact ask + recent, approval warning
options.html/js   profile approval, hub URL, pause/resume
hub/server.mjs    chats, uploads, prompt composition, direct route, queue, UI
hub/extract_file.py local PDF/Office text extraction
hub/public/       chat workspace: index.html, app.css, app.js, tokens.css, base.css
tools/probe.mjs   standalone CDP probe (node tools/probe.mjs "your query")
tools/direct-ask.mjs direct text client; background token tab only if needed
tools/edit-ask.mjs guarded single-file edit CLI (dry-run by default)
tools/aimode.mjs   coding CLI: fs tools + verification, permission modes, sessions, MCP, skills, preview + backups
aimode.cmd         Windows wrapper for tools/aimode.mjs
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `hub unreachable` | run `run-hub.cmd`; check port 8765 |
| Queue runs but nothing happens | open extension options in the **dedicated** window and approve; check the pause state |
| Badge `!` | unapproved profile or paused after captcha; open options |
| Job stuck as leased | wait 5 minutes for the lease, or `POST /release { "id": "..." }` |
| `profile not approved` in popup | approve this profile in options; do not approve your everyday profile |
| Attachment rejected as unsupported | use text, image, PDF, DOCX, XLSX, or PPTX; keep images under 8 MB and 6 files per message |
| First image question takes minutes | expected: the dedicated Chrome uploads through AI Mode's real composer. Later questions reuse the cached context in seconds |
| `image context expired` on a direct image call | use `browser-ask.mjs` or the hub, which delete the stale context and re-upload automatically; or delete the context file and rerun |
| Image question is ignored | confirm the image is attached in AI Mode, the dedicated Chrome is running, and the prompt is under 8,192 characters |
| `no answer captured` | consent/captcha or selector change; open AI Mode manually once |
| Empty sources | normal when the direct fragment came through but citation links did not render |
| Old answers missing from chat rail | stop the hub, back up `data/`, restart to migrate; check `data/chats.json` |
| UI changes not showing | static files are served no-store; hard reload. Restart the hub after editing `server.mjs`. |
| Copy says failed | select the answer text instead; the fallback path should work in normal Chrome |
| Answer stops after the first paragraph | update `tools/direct-ask.mjs`; it now walks the contiguous answer blocks, not only the nearest `<div>` around `aimfl` |
| `edit-ask` refuses the path | the file is outside `--root`, is a likely secret path, or resolves through a link outside the root; use the intended workspace root |
| `edit-ask` finds no code block or finds several | the model must return exactly one complete fenced block; retry rather than forcing a write |
| `edit-ask` says the fence is too narrow | the file contains backticks; the model used a shorter fence. Retry so the complete file is returned |
| `edit-ask` marker missing | the answer may be stale or a web-results page; retry the edit |
| `edit-ask` says the target changed | another program edited the file during the AI call; re-run the edit against the current content |
| `edit-ask` syntax check fails | fix the returned code, or use `--no-check` for JSX, JSONC, or other syntax Node cannot parse |
| `edit-ask` says confirmation required | run it once without `--write` to review, then use `--write --yes` in a non-interactive shell |
| `edit-ask` instruction file refused | it is a secret path, invalid UTF-8/UTF-16, contains NUL bytes or a private key, or exceeds 4,000 characters |
| `aimode` says the file must be read first | let the agent read the current file, or ask you to; a line-range read is enough for a targeted edit, but the full-file hash must still match. A complete `write` needs a complete read |
| `aimode` refuses a write or edit outside the workspace | outside writes are opt-in. Switch with `/root "C:\path"` or `cd "C:\path"`, or restart with `--root`; to allow an absolute path outside the root, add `--allow-outside-writes` (and do not use `--workspace-only`) |
| `aimode` will not create or move a folder | check the permission mode with `/status` or `/mode`. `plan` refuses mutations. In `manual`/`ask` or `semi-automatic`/`accept-edits`, `mkdir`/`move` are permitted but still need confirmation (use `--yes` for a non-interactive run); `trash` and overwrite moves always confirm unless the mode is `full`. `automatic` applies `mkdir`/`move` directly. `denyPaths`/`permissions` in `.aimode/config.json` can also block it |
| `aimode` created a folder but you cannot find it | read the `fsActions` block in `--json` output or the `mkdir` result. A relative path is under the workspace root; an absolute path is reported as `target`. A shell `echo` is not evidence and is rejected before `done` |
| `aimode` says a path already exists | `move` refuses to overwrite by default. Set `"overwrite": true` only when replacing the destination is intended and approve the prompt |
| `aimode` deleted a file | `trash` moves it to `%LOCALAPPDATA%\aimode\trash` (or `~/.aimode/trash`); the result includes `trashPath`. Move it back manually. Shell commands can delete permanently if you enabled shell |
| `--continue` says no saved session | the transcript directory is per workspace. Run one request there first, or pass `--root` to the workspace that owns the session. `/sessions` lists them |
| typing `continue` starts a blank turn or forgets the plan | fixed in 0.12.1: an interrupted turn saves its request, plan, action history, and staged files. Type `continue` (or `resume`) in the same session, or restart with `--continue` and then type `continue`. A new unrelated request discards the old checkpoint |
| the agent keeps re-reading `src/App.jsx` and burns the usage limit | fixed in 0.13.0: a re-read is a one-line stub only when the whole file was actually in the last prompt. If the file was clipped, evicted, or changed, the read returns real content; repeating the same read also returns it. The turn no longer hard-stops on a read counter |
| a `continue` after a usage limit still forgets the prompt | make sure the running process is 0.13.0 or newer (`aimode --version`). A process started under an older version cannot load the new pending-task code; restart it, then use `--continue` and type `continue` |
| `--resume <id>` cannot find the session | the id may belong to another workspace. Start `aimode` with that workspace's `--root`, then use `/resume <id>` or `--resume <id>` |
| a project `.aimode/config.json` seems ignored | a project config can only tighten the user config. `plan`/`manual`/`semi-automatic`/`automatic`/`full` and per-tool permissions are merged toward the stricter value; deny lists are combined |
| `/root` changes the folder but `--continue` misses later turns | fixed in 0.10.4: switching workspaces now rebinds the JSONL session file under the new workspace and reloads its config |
| the agent stops after re-reading existing files | fixed in 0.13.0: reads are never stopped by a repeat counter. The CLI checks what actually reached the prompt and refreshes clipped or evicted content, so a legitimate re-read always works |
| staged validation says `Expecting Unicode escape sequence \uXXXX` | fixed in 0.13.1: AI Mode can insert a line break after the backslash in `\u005b` or `\u003c`. The transport now rejoins those split escapes before validation, and resumed pending snapshots are normalized too. Restart and type `continue` |
| after `write src/New.jsx`, a read or edit says `File not found` | fixed in 0.13.2: writes are staged until `apply`, so a newly written file does not exist on disk yet. Reads now return the staged revision, and the UI marks writes as `(staged)`. Restart and type `continue` |
| project rules are ignored | put them in `<root>/AIMODE.md`, `<root>/AGENTS.md`, or `~/.aimode/AGENTS.md`. They are clipped to the 40k prompt budget; `/status` shows context size. `.gitignore` filters discovery, so a file ignored there may not appear in the tree or `glob` |
| `aimode` edit says the old text was not found | the file changed or the model quoted text that is not present; re-read the file and retry with exact current text |
| `aimode` edit says the old text appears more than once | add surrounding context to `old` so the match is unique, or set `replaceAll: true` only when every occurrence should change |
| `aimode` should not read or write outside the project | add `--workspace-only` (or set `AIMODE_WORKSPACE_ONLY=1`) to restrict reads, staged writes, and typed filesystem actions to the workspace |
| `aimode` prompt is too large | attach fewer files, read a line range, run `/compact`, or raise `--max-prompt-chars` (default 40,000; the direct route is URL-limited) |
| MCP server is unavailable | check `mcp` in `~/.aimode/config.json`, run `/mcp` for the startup error, and verify the command works in a terminal. A project config can only add servers when `allowProjectMcp` is true in the user config |
| MCP tool call is refused | `plan` denies `mcp`; `manual`/`semi-automatic`/`automatic` prompt unless `--yes` is set. Set `permissions.mcp` to `allow` only for servers you trust |
| `/skills` finds nothing | put `SKILL.md` under `<workspace>/.aimode/skills/<name>/`, `<workspace>/.opencode/skills/<name>/`, or `~/.aimode/skills/<name>/`; check the frontmatter name and description |
| `aimode` shows only the start of a very large file | complete writes and reads are unlimited by default, but one prompt is not: the beginning is shown with a warning, and a line-range read replaces it in context. Use a targeted `edit` for a localized change; add `--max-file-chars` only if you want your own size guard |
| `aimode` replies “no response available for this search” | Google returned its soft failure instead of an action; `aimode` retries the same step once. If it repeats, refresh `https://www.google.com` in the dedicated Chrome window and rerun |
| `aimode` is asked what model it uses | answered locally, with no Google call: it sends prompts to Google AI Mode (add `--pro` for Pro) and does not run a local model |
| `aimode` says the request asked to delete a path but nothing was deleted | 0.12.1 ignores pronoun targets such as “remove it.and redesign …” instead of treating `it.and` as a filename. Re-run the request. Real path deletions still require a verified `trash`, `move`, or `stat` |
| `aimode` reports a Google Fonts or CDN host as a missing local file | fixed in 0.12.1: bare hosts and connection hints such as `<link rel="preconnect" href="googleapis.com">` are treated as external. Real local filenames such as `favicon.ico` are still checked |
| `aimode` staged files still fail validation | the agent retried three times; fix the reported line, tag, or CSS block, or use `--no-check` for JSONC/unusual syntax. JSX/TSX is parsed with Babel before apply. Nothing was applied; typing `continue` resumes with the staged files and validation error |
| `aimode` reports `${...}` on lines that are valid JSX | restart the CLI and check `aimode --version`; versions before 0.12.0 flagged literal dollars in JSX text. 0.12.0 uses Babel `JSXText` ranges, and when an unrelated syntax error prevents Babel it reports that real parse error instead of guessing about every `${...}`. If the report is on real JavaScript, AI Mode removed the backticks from a template literal; 0.12.1 tells the model to prefer quotes plus string concatenation, and typing `continue` resumes the failed rewrite |
| `aimode` generated JSX has `{/ comment /}`, missing arrays, or `from 'react '` | AI Mode renders Markdown emphasis and citation markers. The CLI now asks the agent to encode `*`, `[`, and `]`, repairs stripped JSX comment asterisks and trailing import-specifier spaces, and re-parses JSX before apply. Restart `aimode`, verify `aimode --version`, and rerun the request |
| `aimode` wrote `unsplash.com` or another placeholder instead of images | 0.12.0 tells the agent never to use bare placeholder image values and rejects host-only image sources such as `src="unsplash.com"` during staged-file validation, so the agent gets an actionable error instead of applying broken images. Ask for local SVG artwork, verified direct image URLs, or a shell download; with shell disabled the agent can still create real local SVGs. Use `/image <path>` to give the agent a reference image. `--image` and `/image` attach an image to the agent's next message; they do not generate one |
| `Ctrl+V` does not attach a screenshot | some terminals consume `Ctrl+V` before the CLI sees it. Run `/paste` (or `/clip`) instead. On Windows the CLI reads a clipboard bitmap, or image files copied in Explorer; on macOS it converts the clipboard to PNG; on Linux it tries `wl-paste` and `xclip`. Use `/image <path>` if no clipboard tool is available |
| `aimode` wrote code but no files appeared | the agent stopped before `done`. Its complete staged files are previewed; answer `y` to apply them anyway, use `--yes`, or rerun with a more specific request. Invalid JS/JSON/HTML/CSS gets up to three automatic repair turns first |
| generated HTML is missing all closing tags or the page is blank | this was an AI Mode transport issue fixed in 0.5.0. Restart `aimode`, verify `aimode --version`, and rerun the request. The agent now encodes tags as `\u003c`/`\u003e`, rejects unbalanced HTML, and reviews the staged files before apply |
| generated CSS contains `}\ n` | 0.5.0 recognizes this transport artifact and restores the newline automatically; if it still appears, rerun the request so the file is staged again |
| `aimode` refuses to run a command | one-shot runs need `--allow-shell` or `--full-control`; interactive sessions enable shell unless `--no-shell`/`AIMODE_ALLOW_SHELL=0`. Each command needs approval unless you used `--allow-shell --yes` or `--full-control` |
| `aimode` shell command hangs | it is killed at `--shell-timeout` (default 120 s); raise it for slow builds, or run the build yourself with `/run` |
| `aimode` asks to run a command | approve with `y`, or start with `--allow-shell --yes`/`--full-control` to skip command prompts |
| `aimode` shell command prints the command text instead of its output | this was a Windows spawn-quoting bug fixed in 0.10.3. Restart `aimode`, verify `aimode --version`, and rerun; quoted commands are now passed to `cmd.exe` as one command string |
| `aimode` says the file changed | another program edited it during the request; re-run so the agent sees current content |
| `aimode` undo is refused | the file changed after `aimode` wrote it; restore it manually or from the `.bak-` backup |
| `aimode` rejects an action | the model must return exactly one JSON object; retry or make the request more specific |
| `aimode` says "did not contain a JSON action object" | the reply had an unescaped Windows path or transport-inserted spaces in an action; `aimode` repairs raw `\Users`-style paths for path actions, preserves named escapes such as `\raw`, normalizes glob spacing, and still enforces the nonce |
| `aimode` reports HTTP 429 | the client retries 429/5xx with backoff; if it persists, wait a few minutes and clear any Google consent or `/sorry` challenge in the dedicated profile |
| `aimode` says "Google AI Mode usage limit reached" | Google returned a free-plan usage notice instead of an action. `aimode` stops immediately, shows the stated reset time, and does not retry the step as a malformed action. Wait for the reset or upgrade the Google account, then run the request again |
| `aimode` says human verification needed | an interactive run waits for you: refresh `https://www.google.com` in the dedicated Chrome window, complete the captcha/consent check, then press Enter to retry the same step; type `q` to stop. `--json` and non-TTY runs return a clear error instead of waiting |
| `AI Mode direct failed: Search-page request failed: fetch failed` | this is a connection/session failure before Google answered, not a normal model reply. Open the dedicated Chrome window, go to `https://www.google.com`, sign in, and clear any consent or identity-check page. If Google loads normally there, check VPN/proxy/DNS/TLS for the terminal, then restart `aimode` or rerun with `aimode-chrome` |
| `aimode` stops on a repeated question, list, file rewrite, or shell command | it asked the same question twice, listed the same directory four times, staged identical/near-identical content for the same file, or repeated a shell command without progress. Read-only commands such as `Get-Content`/`cat`/`grep` keep the read cache, and a second identical read-only command stops before running; a mutating command stops on the third identical attempt. A materially different rewrite is allowed. Rerun with a more specific request and review the staged diff |
| `aimode` says AI Mode tokens are missing | the client already retries with a background token tab; if it still fails, open Google in the dedicated profile, clear consent or the `/sorry` challenge, and retry |
| `aimode` cannot build a diff | install Git for Windows and put `git` on `PATH`; previews use `git diff --no-index` |
