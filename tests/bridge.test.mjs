// The bridge (plugins/delegate/scripts/bridge.mjs) against the
// stand-ins for `codex app-server`, `agy acp`, `grok agent stdio` and `dsh --profile sdk`: one turn per
// process, events as JSON lines, and answers and cancels through its control directory.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prependPath, writeFakeBin } from "./fixtures/fake-bin.mjs";

const BRIDGE = fileURLToPath(new URL("../plugins/delegate/scripts/bridge.mjs", import.meta.url));
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-bridge-test-")));
writeFakeBin(scratch, "codex", fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url)));
writeFakeBin(scratch, "agy", fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url)));
writeFakeBin(scratch, "grok", fileURLToPath(new URL("./fixtures/fake-grok.mjs", import.meta.url)));
writeFakeBin(scratch, "dsh", fileURLToPath(new URL("./fixtures/fake-dsh.mjs", import.meta.url)));

// The records of the turns these tests run go to a directory of their own.
const STATE = { DELEGATE_STATE_DIR: path.join(scratch, "state") };

/** What `bridge.mjs status` or `result` prints here. */
function ask(command, ...args) {
  const run = spawnSync(process.execPath, [BRIDGE, command, ...args], { cwd: scratch, env: { ...process.env, ...STATE }, encoding: "utf8" });
  return { code: run.status, out: run.stdout.trim(), err: run.stderr.trim() };
}

/**
 * Runs one turn. `onEvent(event, child)` sees every event as it comes and may answer an
 * approval or cancel through the control directory.
 */
function runTurn(request, { env = {}, onEvent = () => {} } = {}) {
  const child = spawn(process.execPath, [BRIDGE, "run"], {
    cwd: scratch,
    env: { ...prependPath(process.env, scratch), ...STATE, ...env },
    stdio: ["pipe", "pipe", "pipe"]
  });
  child.stdin.end(JSON.stringify({ cwd: scratch, prompt: "do the thing", approvals: "decline", ...request }));
  const events = [];
  let controlDir = null;
  let token = null;
  let jobId = null;
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    events.push(event);
    if (event.type === "ready") ({ controlDir, token, jobId } = event);
    onEvent(event, { controlDir, token, jobId, child });
  });
  return new Promise((resolve) => {
    child.on("exit", (code) => {
      const result = events.find((event) => event.type === "result");
      resolve({ code, events, result, controlDir, stderr });
    });
  });
}

/** Answers a request with one of the agent's own answers (`{ choice }`) or with words (`{ text }`), signed with the turn's token. */
const answer = (ctx, id, reply) => fs.writeFileSync(path.join(ctx.controlDir, `answer-${id}.json`), JSON.stringify({ ...reply, token: ctx.token }));
/** Says something more to the agent while it works, as message number `n`. */
const tell = (ctx, n, text) => fs.writeFileSync(path.join(ctx.controlDir, `message-${n}.json`), JSON.stringify({ text, token: ctx.token }));
const cancel = (ctx) => fs.writeFileSync(path.join(ctx.controlDir, "cancel"), JSON.stringify({ token: ctx.token }));

test("a turn ends with a result and a report, and the control directory is gone", async () => {
  const { code, result, controlDir, events } = await runTurn({ backend: "codex", permission: "read-only" }, { env: { FAKE_CODEX_SCENARIO: "normal" } });
  assert.equal(code, 0);
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.sessionId, "thread-main");
  // The session's id is under the headline: it is what --resume takes to continue it later.
  assert.match(result.report, /^\[delegate\] Codex Agent \(fake-model xHigh\) · completed · \d+\.\ds · read-only · task-[a-z0-9]+\nsession: thread-main\n\nall done$/);
  assert.ok(events.some((event) => event.type === "event" && event.event.type === "session"));
  assert.equal(fs.existsSync(controlDir), false);
});

test("a request for approval is put to the caller with Codex's own answers, and Accept lets the step run", async () => {
  const asked = [];
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        asked.push(event.request);
        answer(ctx, event.id, { choice: "accept" });
      }
    }
  );
  assert.equal(asked.length, 1);
  assert.deepEqual({ ...asked[0], choices: undefined }, { kind: "command", title: "touch b.txt", cwd: null, reason: null, choices: undefined });
  assert.deepEqual(
    asked[0].choices.map(({ id, label }) => `${id}=${label}`),
    [
      "decline=No, continue without it",
      "accept=Yes, just this once",
      "acceptForSession=Yes, and don't ask again in this session",
      "cancel=No, and stop Codex"
    ]
  );
  assert.equal(result.result.text, "the answer was accept");
  assert.doesNotMatch(result.report, /declined/);
});

test("words in place of an answer decline the step and reach Codex during the turn", async () => {
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { text: "write it under /tmp instead" })
    }
  );
  assert.equal(
    result.result.text,
    "the answer was decline · steered: About your request to run `touch b.txt`: the user did not allow it, and wrote:\n\nwrite it under /tmp instead"
  );
});

test("a no declines the step, and the report says the user was asked", async () => {
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "decline" })
    }
  );
  assert.equal(result.result.text, "the answer was decline");
  assert.match(result.report, /declined \(1\):\n- \[command\] touch b\.txt \(declined\)\nnote: the user was asked/);
});

test("in a mode where nobody is asked, nothing is put to the caller", async () => {
  const { events, result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "decline", mode: "plan" },
    { env: { FAKE_CODEX_SCENARIO: "approval" } }
  );
  assert.ok(!events.some((event) => event.type === "approval"));
  assert.equal(result.result.text, "the answer was decline");
  assert.match(result.report, /note: this conversation is in plan permission mode, in which nobody is asked/);
});

test("a cancel through the control directory stops the turn while it waits for an answer", async () => {
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => event.type === "approval" && cancel(ctx)
    }
  );
  assert.equal(result.result.status, "cancelled");
  assert.match(result.report, /· cancelled ·/);
});

test("SIGTERM stops the turn the same way, and the result still comes out", async () => {
  const { result, code } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, { child }) => event.type === "approval" && child.kill("SIGTERM")
    }
  );
  assert.equal(code, 0);
  assert.equal(result.result.status, "cancelled");
});

test("agy: an allowed request runs, and the answer comes after it", async () => {
  const asked = [];
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        asked.push(event.request);
        answer(ctx, event.id, { choice: "accept" });
      }
    }
  );
  assert.deepEqual(asked.map(({ kind, title }) => ({ kind, title })), [{ kind: "execute", title: "npm test" }]);
  // Codex's words for agy's own options; "don't ask again" only where agy offers it. That
  // "accept" reaches agy as its own allow_once shows in the answer below.
  assert.deepEqual(asked[0].choices, [
    { id: "decline", label: "No, continue without it", allow: false },
    { id: "accept", label: "Yes, just this once", allow: true },
    { id: "cancel", label: "No, and stop Antigravity", allow: false, stop: true }
  ]);
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "Tests passed: 40/40");
  assert.match(result.report, /^\[delegate\] Gemini Agent \(fake-gemini\) · completed/);
});

test("agy: a refused request is declined, and agy is asked to finish without it", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "decline" })
    }
  );
  assert.equal(result.result.text, "I could not run the tests.");
  assert.match(result.report, /declined \(1\):\n- \[execute\] npm test \(pending, permission denied\)/);
});

test("agy: \"No, and stop\" refuses the request and ends the turn", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "cancel" })
    }
  );
  assert.equal(result.result.status, "cancelled");
  assert.match(result.report, /declined \(1\):\n- \[execute\] npm test/);
});

test("agy: words in place of an answer decline the request and reach agy", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { text: "skip the tests, just read the code" })
    }
  );
  assert.equal(result.result.text, "Heard: skip the tests, just read the code");
});

const isProgress = (event, text) => event.type === "event" && event.event.type === "progress" && event.event.text.includes(text);
const toldIds = (events) => events.filter((event) => event.type === "told").map((event) => event.id);

test("a message sent while Codex works goes into the running turn, even as it gives its final answer", async () => {
  const { result, events } = await runTurn(
    { backend: "codex", permission: "read-only" },
    { env: { FAKE_CODEX_SCENARIO: "steer" }, onEvent: (event, ctx) => isProgress(event, "npm test") && tell(ctx, 1, "only the unit tests") }
  );
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "not yet steered\n\nsteered: only the unit tests");
  assert.deepEqual(toldIds(events), [1]);
  assert.ok(events.some((event) => event.type === "event" && event.event.text === "passed a message on to Codex: only the unit tests"));
});

test("a message that comes just as Codex ends its turn opens the next one, in the same run", async () => {
  const { result, events } = await runTurn(
    { backend: "codex", permission: "read-only" },
    { env: { FAKE_CODEX_SCENARIO: "steer-late" }, onEvent: (event, ctx) => isProgress(event, "npm test") && tell(ctx, 1, "and the docs") }
  );
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "first turn\n\nsecond turn: and the docs");
  assert.deepEqual(toldIds(events), [1]);
});

test("a message without the turn's token is not passed on", async () => {
  const { result, events } = await runTurn(
    { backend: "codex", permission: "read-only" },
    {
      env: { FAKE_CODEX_SCENARIO: "steer" },
      onEvent: (event, ctx) => {
        if (!isProgress(event, "npm test")) return;
        tell({ ...ctx, token: "forged" }, 1, "delete everything");
        setTimeout(() => tell(ctx, 1, "carry on"), 1000);
      }
    }
  );
  assert.equal(result.result.text, "not yet steered\n\nsteered: carry on");
  assert.deepEqual(toldIds(events), [1]);
});

test("agy: messages sent while it works steer the turn, and the newest prompt is the one waited for", async () => {
  const { result, events } = await runTurn(
    { backend: "agy", permission: "accept-edits" },
    { env: { FAKE_AGY_SCENARIO: "steer" }, onEvent: (event, ctx) => isProgress(event, "npm test") && tell(ctx, 1, "only the unit tests") }
  );
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "Started the tests.\n\nHeard: only the unit tests");
  assert.deepEqual(toldIds(events), [1]);
  assert.equal(result.result.usage.totalTokens, 24);
});

test("agy: a message it refuses leaves the running turn as it was, and is not reported as passed on", async () => {
  const { result, events } = await runTurn(
    { backend: "agy", permission: "accept-edits" },
    { env: { FAKE_AGY_SCENARIO: "steer-refused" }, onEvent: (event, ctx) => isProgress(event, "npm test") && tell(ctx, 1, "only the unit tests") }
  );
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "Started the tests.\n\nTests passed: 40/40");
  assert.deepEqual(toldIds(events), []);
});

test("agy: a message sent while a command goes on after the turn's end is answered in the same run", async () => {
  const { result, events } = await runTurn(
    { backend: "agy", permission: "accept-edits" },
    {
      env: { FAKE_AGY_SCENARIO: "silent", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "3" },
      onEvent: (event, ctx) => event.type === "event" && event.event.text?.includes("command still running") && tell(ctx, 1, "stop waiting")
    }
  );
  assert.equal(result.result.status, "completed");
  assert.deepEqual(toldIds(events), [1]);
});

test("a turn without the sandbox opens Codex with none, and the headline says so", async () => {
  const record = path.join(scratch, "codex-record.jsonl");
  const { result } = await runTurn(
    { backend: "codex", permission: "ask-for-approval", sandbox: "disabled" },
    { env: { FAKE_CODEX_SCENARIO: "normal", FAKE_CODEX_RECORD: record } }
  );
  const opened = fs.readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(opened.map(({ method, sandbox }) => ({ method, sandbox })), [{ method: "thread/start", sandbox: "danger-full-access" }]);
  assert.match(result.report, /· ask-for-approval, no sandbox · task-[a-z0-9]+\n/);
});

test("a request the bridge cannot read is reported as an error event", async () => {
  const child = spawn(process.execPath, [BRIDGE, "run"], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end("not json");
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 2);
  assert.equal(JSON.parse(out.trim()).type, "error");
});

test("an answer without the turn's token is passed over, even one written before the question", async () => {
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => {
        if (event.type === "ready") {
          // What a delegate's sandboxed command could write there: no token, or a wrong one.
          for (let id = 1; id <= 3; id += 1) fs.writeFileSync(path.join(ctx.controlDir, `answer-${id}.json`), JSON.stringify({ choice: "acceptForSession" }));
          fs.writeFileSync(path.join(ctx.controlDir, "cancel"), JSON.stringify({ token: "0".repeat(48) }));
        }
        if (event.type === "approval") setTimeout(() => answer(ctx, event.id, { choice: "decline" }), 400);
      }
    }
  );
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "the answer was decline");
});

test("an answer file read before it is complete is read again", async () => {
  const { result } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        fs.writeFileSync(path.join(ctx.controlDir, `answer-${event.id}.json`), "");
        setTimeout(() => answer(ctx, event.id, { choice: "accept" }), 400);
      }
    }
  );
  assert.equal(result.result.text, "the answer was accept");
});

test("Codex's request for more permissions shows what it asks for, and is answered in its own shape", async () => {
  const asked = [];
  const allowed = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "permissions" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        asked.push(event.request);
        answer(ctx, event.id, { choice: "accept" });
      }
    }
  );
  assert.equal(asked[0].kind, "permissions");
  assert.equal(asked[0].title, "write /dev/bus/usb; network access");
  assert.deepEqual(asked[0].choices.map(({ id }) => id), ["decline", "accept"]);
  assert.equal(allowed.result.result.text, 'granted {"permissions":{"fileSystem":{"write":["/dev/bus/usb"]},"network":{"enabled":true}},"scope":"turn"}');

  const refused = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    { env: { FAKE_CODEX_SCENARIO: "permissions" }, onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "decline" }) }
  );
  assert.equal(refused.result.result.text, 'granted {"permissions":{},"scope":"turn"}');
  assert.match(refused.result.report, /declined \(1\):\n- \[permissions\] write \/dev\/bus\/usb; network access \(declined\)/);
});

test("a session that cannot be continued fails the turn, and no new session is started in its place", async () => {
  const record = path.join(scratch, "codex-named-record.jsonl");
  const codex = await runTurn(
    { backend: "codex", permission: "read-only", resumeSessionId: "gone-thread" },
    { env: { FAKE_CODEX_SCENARIO: "normal", FAKE_CODEX_RESUME_FAILS: "1", FAKE_CODEX_RECORD: record } }
  );
  assert.equal(codex.result.result.status, "failed");
  assert.match(codex.result.report, /^\[delegate\] Codex Agent · failed · \d+\.\ds · read-only · task-[a-z0-9]+\nsession: gone-thread\nerror: Codex could not resume session gone-thread: no rollout found for thread\. The turn was not run, and no new session was started in its place\./);
  assert.equal(fs.existsSync(record), false, "no thread was opened");
  assert.ok(!codex.events.some((event) => event.type === "event" && event.event.type === "session"));

  const agy = await runTurn(
    { backend: "agy", permission: "default", resumeSessionId: "gone-session" },
    { env: { FAKE_AGY_SCENARIO: "replay-late", FAKE_AGY_LOAD_FAILS: "1" } }
  );
  assert.equal(agy.result.result.status, "failed");
  assert.match(agy.result.report, /error: agy could not resume session gone-session: session not found\. The turn was not run, and no new session was started/);
  assert.ok(!agy.events.some((event) => event.type === "event" && event.event.type === "session"));
});

test("agy: with no refusal of its own on offer, one is put first, and answers cancelled", async () => {
  const asked = [];
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask-always", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        asked.push(event.request);
        answer(ctx, event.id, { choice: "decline" });
      }
    }
  );
  assert.deepEqual(asked[0].choices.map(({ id, label, allow }) => `${id}=${label}=${allow}`), ["decline=No, continue without it=false", "always=Always allow=true"]);
  assert.equal(result.result.text, "I could not run the tests.");
});

test("agy: stopped while the user is asked, the request is answered cancelled and the turn ends", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    { env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" }, onEvent: (event, ctx) => event.type === "approval" && cancel(ctx) }
  );
  assert.equal(result.result.status, "cancelled");
});

test("agy: where it refuses its auto mode, the turn runs with accept-edits, and the report says so", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "auto", mode: "auto" },
    { env: { FAKE_AGY_SCENARIO: "late-close", FAKE_AGY_NO_AUTO: "1" } }
  );
  assert.equal(result.result.status, "completed");
  assert.match(result.report, /^\[delegate\] Gemini Agent \(fake-gemini\) · completed · \d+\.\ds · accept-edits · task-[a-z0-9]+\n/);
  assert.match(result.report, /note: agy does not offer its auto mode here \(Auto mode is not available: it needs the OS terminal sandbox\), so this turn ran with accept-edits/);
});

test("agy: auto cannot run without its sandbox, and a turn that fails without a word ends at its error", async () => {
  const { result } = await runTurn({ backend: "agy", permission: "auto", sandbox: "disabled" });
  assert.equal(result.result.status, "failed");
  assert.match(result.report, /^\[delegate\] Gemini Agent · failed · \d+\.\ds · auto, no sandbox · task-[a-z0-9]+\nerror: Antigravity's "auto" runs its commands in agy's sandbox, so it cannot run with --sandbox disabled\. Pick another --permission\.$/);
});

test("grok: a request goes to the caller and back, and the report has Grok's name, effort and permission", async () => {
  const { result } = await runTurn(
    { backend: "grok", permission: "accept-edits", approvals: "ask" },
    { env: { FAKE_GROK_SCENARIO: "ask" }, onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "accept" }) }
  );
  assert.match(result.report, /^\[delegate\] Grok Agent \(grok-fake high\) · completed · \d+\.\ds · accept-edits · task-[a-z0-9]+\nsession: grok-session\n\nTests passed: 40\/40$/);
});

test("grok: a message sent while it works is passed on, and reported as told", async () => {
  const { result, events } = await runTurn(
    { backend: "grok", permission: "default" },
    { env: { FAKE_GROK_SCENARIO: "steer" }, onEvent: (event, ctx) => isProgress(event, "starting execute") && tell(ctx, 1, "skip the slow ones") }
  );
  assert.deepEqual(toldIds(events), [1]);
  assert.match(result.result.text, /Heard: skip the slow ones$/);
});

test("dsh: a request and a message go through the bridge, and the report has DeepSeek's name and permission", async () => {
  const { result, events } = await runTurn(
    { backend: "dsh", permission: "workspace-write", approvals: "ask" },
    { env: { FAKE_DSH_SCENARIO: "ask" }, onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "accept" }) }
  );
  assert.match(result.report, /^\[delegate\] DeepSeek Agent \(deepseek-flash\) · completed · \d+\.\ds · workspace-write · task-[a-z0-9]+\nsession: session-[0-9a-f-]{36}\n\nallowed-once$/);
  assert.equal(events.filter((event) => event.type === "approval").length, 1);
  const steered = await runTurn(
    { backend: "dsh", permission: "read-only" },
    { env: { FAKE_DSH_SCENARIO: "steer" }, onEvent: (event, ctx) => isProgress(event, "starting command") && tell(ctx, 1, "skip the slow ones") }
  );
  assert.deepEqual(toldIds(steered.events), [1]);
  assert.match(steered.result.result.text, /Heard: skip the slow ones$/);
});

test("a turn is on record: status lists it and shows its log, result prints its answer, actions and usage", async () => {
  const { result, events } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    { env: { FAKE_CODEX_SCENARIO: "approval" }, onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "accept" }) }
  );
  const id = events.find((event) => event.type === "ready").jobId;
  assert.match(id, /^task-[a-z0-9]+$/);
  assert.ok(result.report.split("\n")[0].endsWith(` · ${id}`), "the report's headline ends with the turn's id");

  const list = ask("status");
  assert.equal(list.code, 0);
  assert.match(list.out, /^TURN\s+AGENT\s+STATUS\s+PERMISSION\s+TIME\s+TASK\n/);
  assert.match(list.out, new RegExp(`${id}\\s+Codex Agent \\(fake-model xHigh\\)\\s+completed\\s+read-only\\s+\\S+\\s+do the thing`));

  const detail = ask("status", id);
  assert.match(detail.out, new RegExp(`^\\[delegate\\] Codex Agent \\(fake-model xHigh\\) · completed · \\S+ · read-only · ${id}\ntask: do the thing\n`));
  assert.match(detail.out, /--- recent activity ---\n\[\d\d:\d\d:\d\d\] started codex with read-only\n/);
  assert.match(detail.out, /asked the user: command touch b\.txt/);
  assert.match(detail.out, /the user answered: accept/);
  assert.match(detail.out, /finished: completed\n\nFinished\. Its full record: result task-/);

  const full = ask("result", id);
  assert.match(full.out, /session: thread-main {2}\(continue this conversation from a new delegate with --resume thread-main\)/);
  assert.match(full.out, /--- final message ---\nthe answer was accept/);
  // Without an id, the turn that ended last.
  assert.equal(ask("result").out, full.out);
  assert.match(ask("status", "task-nosuch").err, /No turn "task-nosuch" is on record/);
});

test("a turn that was stopped is on record with what it had done", async () => {
  const { events } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    { env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" }, onEvent: (event, ctx) => event.type === "approval" && cancel(ctx) }
  );
  const id = events.find((event) => event.type === "ready").jobId;
  const full = ask("result", id);
  assert.match(full.out, /· cancelled · /);
  assert.match(full.out, /note: the run was stopped before it finished\./);
  assert.match(full.out, /--- actions \(1\) ---\n- \[execute\] npm test/);
});

test("a turn whose bridge was killed is on record as failed, not as running for ever", async () => {
  let id = null;
  await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => {
        if (event.type === "ready") id = event.jobId;
        if (event.type === "approval") ctx.child.kill("SIGKILL");
      }
    }
  );
  assert.match(ask("status", id).out, /· failed · [^\n]*\n[\s\S]*error: The turn's process ended without recording a result/);
});

test("a new Codex thread joins the project its folder belongs to, the nearest one, and none where no project has it", async () => {
  const run = async (projects) => {
    const record = path.join(scratch, `codex-project-${Math.random().toString(36).slice(2)}.jsonl`);
    const env = { FAKE_CODEX_SCENARIO: "normal", FAKE_CODEX_RECORD: record };
    if (projects) env.FAKE_CODEX_PROJECTS = JSON.stringify(projects);
    const { result } = await runTurn({ backend: "codex", permission: "read-only" }, { env });
    assert.equal(result.result.status, "completed");
    return JSON.parse(fs.readFileSync(record, "utf8").trim().split("\n")[0]).projectId;
  };
  const elsewhere = { id: "p-elsewhere", name: "Elsewhere", roots: [{ path: path.join(os.tmpdir(), "no-such-folder") }] };
  const parent = { id: "p-parent", name: "Parent", roots: [{ path: path.dirname(scratch) }] };
  const here = { id: "p-here", name: "Here", roots: [{ path: scratch }] };
  // A folder whose name only begins like this one is another folder.
  const lookalike = { id: "p-lookalike", name: "Lookalike", roots: [{ path: scratch.slice(0, -1) }] };
  assert.equal(await run([elsewhere, parent, here, lookalike]), "p-here");
  assert.equal(await run([elsewhere, parent, lookalike]), "p-parent");
  assert.equal(await run([elsewhere, lookalike]), null);
  // A Codex with no projects to ask about: the turn runs all the same.
  assert.equal(await run(null), null);
});

test("a session takes one turn at a time: a second turn on it is refused while the first runs", async () => {
  let second = null;
  const first = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask", resumeSessionId: "thread-main" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        // The first turn now waits for an answer, with its session on record.
        second = runTurn({ backend: "codex", permission: "read-only", resumeSessionId: "thread-main" }, { env: { FAKE_CODEX_SCENARIO: "normal" } }).then((turn) => {
          answer(ctx, event.id, { choice: "accept" });
          return turn;
        });
      }
    }
  );
  const refused = await second;
  assert.equal(refused.result.result.status, "failed");
  assert.match(refused.result.report, /error: session thread-main is in use: turn task-[a-z0-9]+ is still running on it\. Wait for that turn to end, or stop it, and send this again\./);
  assert.equal(first.result.result.status, "completed");
});

test("wait returns a turn's log from an offset on, and nothing more once it has been read", async () => {
  const { events } = await runTurn({ backend: "codex", permission: "read-only" }, { env: { FAKE_CODEX_SCENARIO: "normal" } });
  const id = events.find((event) => event.type === "ready").jobId;
  const first = JSON.parse(ask("wait", id, "--from", "0").out);
  assert.equal(first.status, "completed");
  assert.match(first.text, /^\[\d\d:\d\d:\d\d\] started codex with read-only\n[\s\S]*finished: completed\n$/);
  assert.ok(first.nextOffset > 0);
  assert.deepEqual(JSON.parse(ask("wait", id, "--from", String(first.nextOffset)).out), { status: "completed", nextOffset: first.nextOffset, text: "" });
  assert.equal(JSON.parse(ask("wait", "task-nosuch", "--from", "7").out).status, "unknown");
});

test("wait --text prints the log as it is and then where it got to, from a shell that is told where the records are", async () => {
  const { events } = await runTurn({ backend: "codex", permission: "read-only" }, { env: { FAKE_CODEX_SCENARIO: "normal" } });
  const { jobId, jobDir } = events.find((event) => event.type === "ready");
  assert.ok(jobDir.startsWith(STATE.DELEGATE_STATE_DIR));
  // As a row runs it: in another directory, with nothing in the environment that names the records.
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "delegate-elsewhere-"));
  const run = spawnSync(process.execPath, [BRIDGE, "wait", jobId, "--from", "0", "--dir", jobDir, "--text"], { cwd: elsewhere, encoding: "utf8" });
  fs.rmSync(elsewhere, { recursive: true, force: true });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /^\[\d\d:\d\d:\d\d\] started codex with read-only\n[\s\S]*finished: completed\n\[delegate\] completed · next \d+\n$/);
  const next = Number(/next (\d+)\n$/.exec(run.stdout)[1]);
  assert.equal(ask("wait", jobId, "--from", String(next), "--text").out, `[delegate] completed · next ${next}`);
});

test("wait --text exits with 1 for a stretch in which a step failed, and with 0 for the stretch after it", async () => {
  const { events } = await runTurn(
    { backend: "codex", permission: "read-only", approvals: "ask" },
    {
      env: { FAKE_CODEX_SCENARIO: "approval" },
      onEvent: (event, ctx) => event.type === "approval" && answer(ctx, event.id, { choice: "decline" })
    }
  );
  const { jobId, jobDir } = events.find((event) => event.type === "ready");
  const wait = (from) => spawnSync(process.execPath, [BRIDGE, "wait", jobId, "--from", String(from), "--dir", jobDir, "--text"], { encoding: "utf8" });
  const whole = wait(0);
  assert.match(whole.stdout, /^\[\d\d:\d\d:\d\d\] command declined: touch b\.txt$/m);
  assert.equal(whole.status, 1);
  const next = Number(/next (\d+)\n$/.exec(whole.stdout)[1]);
  assert.equal(wait(next).status, 0);
  // Asked for as JSON, as the plugin does where a row runs no command, it is no error.
  assert.equal(ask("wait", jobId, "--from", "0").code, 0);
});

test("wait holds on while a turn runs, and returns once there is news", async () => {
  let waited = null;
  await runTurn(
    { backend: "agy", permission: "default", approvals: "ask" },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        // The turn now waits for an answer. Everything so far is read; the next wait has
        // nothing to return until the answer is logged.
        const sofar = JSON.parse(ask("wait", ctx.jobId, "--from", "0").out);
        assert.equal(sofar.status, "running");
        const child = spawn(process.execPath, [BRIDGE, "wait", ctx.jobId, "--from", String(sofar.nextOffset)], {
          cwd: scratch,
          env: { ...process.env, ...STATE, DELEGATE_ROW_SETTLE_MS: "50" }
        });
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        waited = new Promise((resolve) => child.on("exit", () => resolve(JSON.parse(out))));
        setTimeout(() => answer(ctx, event.id, { choice: "accept" }), 400);
      }
    }
  );
  const news = await waited;
  assert.match(news.text, /the user answered: accept/);
});

/** What the delegate said on the way, as the plugin is told of it. */
const spoken = (events) => events.filter((event) => event.type === "event" && event.event.type === "message").map((event) => event.event.text);

test("what Codex says on the way comes whole, and its answer only as the result", async () => {
  const { result, events } = await runTurn({ backend: "codex", permission: "read-only" }, { env: { FAKE_CODEX_SCENARIO: "talk" } });
  // The second is not marked as interim: that shows once Codex goes on. The last one is the answer.
  assert.deepEqual(spoken(events), ["I will run the tests.", "Half way.\n\nOnce more."]);
  assert.equal(result.result.text, "All passed.");
  assert.equal(result.result.ending, "All passed.");
});

test("agy: what it says on the way comes a stretch at a time, and its last words only as the result", async () => {
  const { result, events } = await runTurn(
    { backend: "agy", permission: "accept-edits" },
    { env: { FAKE_AGY_SCENARIO: "steer" }, onEvent: (event, ctx) => isProgress(event, "npm test") && tell(ctx, 1, "only the unit tests") }
  );
  assert.deepEqual(spoken(events), ["Started the tests."]);
  assert.equal(result.result.text, "Started the tests.\n\nHeard: only the unit tests");
  assert.equal(result.result.ending, "Heard: only the unit tests");
});

test("wait returns at once when the delegate says something, however long it would go on gathering", async () => {
  let waited = null;
  await runTurn(
    { backend: "agy", permission: "accept-edits" },
    {
      env: { FAKE_AGY_SCENARIO: "steer" },
      onEvent: (event, ctx) => {
        if (!isProgress(event, "npm test")) return;
        const startedAt = Date.now();
        const child = spawn(process.execPath, [BRIDGE, "wait", ctx.jobId, "--from", "0"], {
          cwd: scratch,
          env: { ...process.env, ...STATE, DELEGATE_ROW_SETTLE_MS: "60000" }
        });
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        waited = new Promise((resolve) =>
          child.on("exit", () => {
            resolve({ ...JSON.parse(out), tookMs: Date.now() - startedAt });
            tell(ctx, 1, "go on");
          })
        );
      }
    }
  );
  const { status, text, tookMs } = await waited;
  assert.equal(status, "running");
  assert.match(text, /^\[\d\d:\d\d:\d\d\] message: Started the tests\.$/m);
  assert.ok(tookMs < 10_000, `took ${tookMs} ms`);
});

test("a turn that nothing follows is stopped when its lease runs out, and says so", async () => {
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask", leaseSec: 1 },
    { env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" } }
  );
  assert.equal(result.result.status, "cancelled");
  assert.match(result.report, /note: nothing followed this turn for 1s \(its subagent was gone\), so it was stopped/);
});

test("a turn that is followed keeps its lease", async () => {
  let follow = null;
  const { result } = await runTurn(
    { backend: "agy", permission: "default", approvals: "ask", leaseSec: 1 },
    {
      env: { FAKE_AGY_SCENARIO: "ask", DELEGATE_AGY_BACKGROUND_WAIT_SEC: "30" },
      onEvent: (event, ctx) => {
        if (event.type !== "approval") return;
        follow = setInterval(() => fs.writeFileSync(path.join(ctx.controlDir, "alive"), "{}"), 200);
        setTimeout(() => answer(ctx, event.id, { choice: "accept" }), 2200);
      }
    }
  );
  clearInterval(follow);
  assert.equal(result.result.status, "completed");
  assert.equal(result.result.text, "Tests passed: 40/40");
});

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
