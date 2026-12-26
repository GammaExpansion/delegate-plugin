// The Grok backend against a stand-in for `grok agent stdio`.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeFakeBin } from "./fixtures/fake-bin.mjs";

const FAKE = fileURLToPath(new URL("./fixtures/fake-grok.mjs", import.meta.url));
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-grok-test-")));
writeFakeBin(scratch, "grok", FAKE);
process.env.PATH = `${scratch}${path.delimiter}${process.env.PATH}`;
const { grokBackend } = await import("../plugins/delegate/scripts/lib/backends/grok.mjs");

/** Runs one turn. `options.onEvent` sees each event as it comes, besides the list returned. */
async function runScenario(scenario, { env = {}, onEvent = () => {}, ...options } = {}) {
  Object.assign(process.env, { FAKE_GROK_SCENARIO: scenario, ...env });
  const events = [];
  try {
    const result = await grokBackend.run({
      cwd: scratch,
      prompt: "do the thing",
      ...options,
      onEvent: (event) => {
        events.push(event);
        onEvent(event);
      }
    });
    return { result, events, messages: events.filter((event) => event.type === "message").map((event) => event.text) };
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

test("each permission is one of Grok's own modes, and both of its switches are always said", async () => {
  const started = async (options) => JSON.parse((await runScenario("echo", options)).result.text);
  const off = { yoloMode: false, autoMode: false };
  const [plain, plan, edits, auto, yolo, boxed] = await Promise.all([
    started({}),
    started({ permission: "plan" }),
    started({ permission: "accept-edits" }),
    started({ permission: "auto" }),
    started({ permission: "always-approve", sandbox: "disabled" }),
    started({ permission: "accept-edits", sandbox: "enabled" })
  ]);
  // Left out, a session would start in the mode the user has set for their own Grok.
  assert.deepEqual([plain.args, plain.meta, plain.mode], [["agent", "stdio"], off, "default"]);
  assert.deepEqual([plan.meta, plan.mode], [off, "plan"]);
  assert.deepEqual([edits.args, edits.meta], [["--permission-mode", "acceptEdits", "agent", "stdio"], off]);
  assert.deepEqual(auto.meta, { yoloMode: false, autoMode: true });
  assert.deepEqual([yolo.args, yolo.meta], [["--sandbox", "disabled", "agent", "stdio"], { yoloMode: true, autoMode: false }]);
  assert.deepEqual(boxed.args, ["--permission-mode", "acceptEdits", "--sandbox", "enabled", "agent", "stdio"]);
});

test("a resumed session leaves the plan mode of its last turn, and takes the model and effort asked for", async () => {
  const { result, events } = await runScenario("echo", { resumeSessionId: "grok-session", model: "grok-fake-mini", effort: "LOW" });
  const { mode, model, reasoning_effort } = JSON.parse(result.text);
  assert.deepEqual([mode, model, reasoning_effort], ["default", "grok-fake-mini", "low"]);
  assert.deepEqual(events[0], { type: "session", sessionId: "grok-session", model: "grok-fake-mini", effort: "low" });
});

test("a session that is gone, a model it lacks and a missing login each fail with Grok's reason", async () => {
  await assert.rejects(runScenario("echo", { resumeSessionId: "gone" }), /could not resume session gone: Path not found: No such file or directory.*no new session was started/s);
  await assert.rejects(runScenario("echo", { model: "nope" }), /Grok rejected model "nope": Invalid params: Cannot use this model: nope\. Available models: grok-fake, grok-fake-mini/);
  await assert.rejects(runScenario("echo", { env: { FAKE_GROK_SIGNED_OUT: "1" } }), /Grok is not signed in/);
});

test("a declined request tells Grok to go on without it, and is in the result", async () => {
  const { result } = await runScenario("ask");
  assert.equal(result.status, "completed");
  assert.match(result.text, /^reject-once: This was declined, and nobody can approve it now\./);
  assert.deepEqual(result.actions, [{ kind: "execute", title: "npm test", status: "failed", permission: "denied" }]);
});

test("the user is offered Grok's answers in the plugin's words; yes runs it, words go to Grok, and stop ends the turn", async () => {
  const asked = [];
  const answering = (reply) => ({
    onApproval: async (request) => {
      asked.push(request);
      return reply;
    }
  });
  const yes = await runScenario("ask", answering("accept"));
  assert.deepEqual(asked[0], {
    kind: "command",
    title: "npm test",
    cwd: null,
    reason: null,
    choices: [
      { id: "decline", label: "No, continue without it", allow: false },
      { id: "accept", label: "Yes, just this once", allow: true },
      { id: "acceptAlways", label: "Yes, and always allow this command here", allow: true },
      { id: "cancel", label: "No, and stop Grok", allow: false, stop: true }
    ]
  });
  assert.equal(yes.result.text, "Tests passed: 40/40");
  assert.deepEqual(yes.result.actions, [{ kind: "execute", title: "npm test", status: "completed", permission: "allowed", exitCode: 0 }]);

  const words = await runScenario("ask", answering({ text: "just read the code" }));
  assert.equal(words.result.text, "reject-once: just read the code");

  const stop = await runScenario("ask", answering("cancel"));
  assert.equal(stop.result.status, "cancelled");
});

test("a turn that ends with a command still running is waited out, and Grok's next turn is part of it", async () => {
  const { result, events, messages } = await runScenario("background");
  assert.equal(result.status, "completed");
  assert.equal(result.text, "Started the tests.\n\nOne test failed.");
  assert.deepEqual(messages, ["Started the tests."]);
  assert.equal(result.ending, "One test failed.");
  assert.deepEqual(result.actions, [{ kind: "execute", title: "npm test", status: "completed", exitCode: 1 }]);
  // Reported once, when it has ended, and not as it goes to the background.
  const ended = events.filter((event) => event.type === "action");
  assert.deepEqual(ended.map((event) => event.output), ["1 failed"]);
  assert.equal(result.usage.totalTokens, 220);
});

test("a command that never ends is given up on: the answer stands, with a note", async () => {
  const { result } = await runScenario("server", { env: { DELEGATE_GROK_BACKGROUND_WAIT_SEC: "1" } });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "The server is up.");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /had not finished this 1s after its last words, so it was stopped along with the turn: npm run dev/);
});

test("a message goes into the running turn, and what Grok says to it stands apart", async () => {
  let say = null;
  let told = null;
  const { result, messages } = await runScenario("steer", {
    onListening: (speak) => (say = speak),
    onEvent: (event) => event.text?.startsWith("starting") && (told = say("skip the slow ones"))
  });
  assert.equal(await told, true);
  assert.equal(result.text, "Tests are running.\n\nHeard: skip the slow ones");
  assert.deepEqual(messages, ["Tests are running."]);
  assert.equal(await say("too late"), false);
});

test("a message that comes after Grok's turn has ended is answered in the same run", async () => {
  let say = null;
  let told = null;
  const { result } = await runScenario("server", {
    env: { DELEGATE_GROK_BACKGROUND_WAIT_SEC: "1" },
    onListening: (speak) => (say = speak),
    onEvent: (event) => /waiting for it/.test(event.text) && (told = say("and the port?"))
  });
  assert.equal(await told, true);
  assert.equal(result.text, "The server is up.\n\nHeard: and the port?");
});

test("the plan Grok hands over is part of its answer", async () => {
  const { result } = await runScenario("plan", { permission: "plan" });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "I looked around.\n\n# Plan\n1. Read it");
  assert.equal(result.ending, result.text.split("\n\n").pop());
});

test("a subagent of Grok's own asks like Grok does, and its words are not taken for Grok's", async () => {
  const asked = [];
  const { result, events } = await runScenario("subagent", {
    onApproval: async (request) => {
      asked.push(request.title);
      return "accept";
    }
  });
  assert.deepEqual(asked, ["npm run child"]);
  assert.equal(result.text, "The subagent is done.");
  assert.ok(events.some((event) => event.text === "subagent completed: the child's answer"));
});

test("a turn whose model cannot be called fails with the reason, and names the command it takes down", async () => {
  const { result } = await runScenario("error");
  assert.equal(result.status, "failed");
  assert.equal(result.error, "Internal error: API error (status 400): no such model");
  assert.deepEqual(result.notes, ["Stopped along with the turn: npm run dev"]);
  assert.equal(result.sessionId, "grok-session");
});

test("stopping the turn cancels it, also while a command runs", async () => {
  const controller = new AbortController();
  const { result } = await runScenario("steer", {
    signal: controller.signal,
    onEvent: (event) => event.text?.startsWith("starting") && controller.abort()
  });
  assert.equal(result.status, "cancelled");
});

test("the model list has each model's efforts and the default, and setup tells a missing login", async () => {
  assert.deepEqual(await grokBackend.listModels({ cwd: scratch }), {
    models: [
      { id: "grok-fake", name: "grok-fake", efforts: ["low", "high"] },
      { id: "grok-fake-mini", name: "grok-fake-mini", efforts: [] }
    ],
    defaultModel: "grok-fake",
    defaultEffort: "high",
    note: null
  });
  assert.equal((await grokBackend.check()).auth, "ok");
  process.env.FAKE_GROK_SIGNED_OUT = "1";
  try {
    assert.equal((await grokBackend.check()).auth, "missing");
  } finally {
    delete process.env.FAKE_GROK_SIGNED_OUT;
  }
});

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
