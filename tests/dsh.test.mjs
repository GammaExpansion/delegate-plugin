// The DeepSeek backend against a stand-in for `dsh --profile sdk`, and the module it loads
// into DeepSeek Harness.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { apply } from "../plugins/delegate/scripts/lib/backends/dsh/addon.mjs";
import { writeFakeBin } from "./fixtures/fake-bin.mjs";

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-dsh-test-")));
writeFakeBin(scratch, "dsh", fileURLToPath(new URL("./fixtures/fake-dsh.mjs", import.meta.url)));
process.env.PATH = `${scratch}${path.delimiter}${process.env.PATH}`;
const { dshBackend } = await import("../plugins/delegate/scripts/lib/backends/dsh.mjs");

/** With these in the environment, `body` runs, and then without them. */
async function withEnv(env, body) {
  Object.assign(process.env, env);
  try {
    return await body();
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

/** Runs one turn. `options.onEvent` sees each event as it comes, besides the list returned. */
async function runScenario(scenario, { env = {}, onEvent = () => {}, ...options } = {}) {
  const events = [];
  return withEnv({ FAKE_DSH_SCENARIO: scenario, ...env }, async () => {
    const result = await dshBackend.run({
      cwd: scratch,
      prompt: "do the thing",
      ...options,
      onEvent: (event) => {
        events.push(event);
        onEvent(event);
      }
    });
    return { result, events, messages: events.filter((event) => event.type === "message").map((event) => event.text) };
  });
}

const started = async (options) => JSON.parse((await runScenario("echo", options)).result.text);

test("a turn starts under one of the harness's own presets, and plan mode is said only where it matters", async () => {
  const [plain, plan, write, full] = await Promise.all([
    started({}),
    started({ permission: "plan" }),
    started({ permission: "workspace write", sandbox: "enabled" }),
    started({ permission: "danger-full-access", sandbox: "disabled" })
  ]);
  assert.deepEqual(plain.args, ["--profile", "sdk", "--patch", "patch.yml"]);
  assert.deepEqual([plain.preset, plain.plan, plain.started], ["read-only", null, { provider: "deepseek-official", model: "deepseek-flash" }]);
  assert.deepEqual([plan.preset, plan.plan], ["read-only", "on"]);
  assert.deepEqual([write.preset, full.preset], ["workspace-write", "danger-full-access"]);
});

test("a sandbox its option does not have is refused", () => {
  assert.throws(() => dshBackend.settingsFor({ permission: "read-only", sandbox: "disabled" }), /no sandbox setting of its own: read-only comes with the sandbox enabled/);
  assert.throws(() => dshBackend.settingsFor({ permission: "danger-full-access", sandbox: "enabled" }), /danger-full-access comes with the sandbox disabled/);
});

test("a model is one of the default provider, unless it names another", async () => {
  const [own, other] = await Promise.all([started({ model: "deepseek-pro", effort: "HIGH" }), started({ model: "gateway/deepseek/deepseek-pro" })]);
  assert.deepEqual(own.started, { provider: "deepseek-official", model: "deepseek-pro", reasoningEffort: "high" });
  assert.deepEqual(other.started, { provider: "gateway", model: "deepseek/deepseek-pro" });
  const { events } = await runScenario("echo", { model: "gateway/deepseek/deepseek-pro", resumeSessionId: "s1" });
  assert.deepEqual(events[0], { type: "session", sessionId: "s1", model: "deepseek-pro", effort: null });
});

test("a resumed session takes this turn's permission, leaves plan mode, and keeps its model unless one is named", async () => {
  const kept = await started({ resumeSessionId: "s1", permission: "read-only", effort: "max" });
  assert.deepEqual([kept.preset, kept.plan, kept.keep, kept.effort], ["read-only", "off", "1", "max"]);
  const moved = await started({ resumeSessionId: "s1", model: "deepseek-pro" });
  assert.deepEqual([moved.keep, moved.started.model], [null, "deepseek-pro"]);
});

test("a session that is gone, a model it lacks and a harness that cannot start each fail with the reason", async () => {
  await assert.rejects(runScenario("echo", { resumeSessionId: "gone" }), /could not resume session gone: session "gone" not found.*no new session was started/s);
  await assert.rejects(runScenario("echo", { model: "nope" }), /rejected the model or effort \(nope\): provider "deepseek-official" has no model "nope"/);
  await assert.rejects(runScenario("echo", { env: { FAKE_DSH_BAD_PATCH: "1" } }), { message: "DeepSeek Harness did not start: Error: cannot find entry llm-nope" });
});

test("a start that trips over another one's is made again, and not for ever", async () => {
  const count = path.join(scratch, "broken");
  fs.writeFileSync(count, "2");
  const { result } = await runScenario("echo", { env: { FAKE_DSH_BROKEN_STARTS: count } });
  assert.equal(result.status, "completed");
  fs.writeFileSync(count, "99");
  await assert.rejects(runScenario("echo", { env: { FAKE_DSH_BROKEN_STARTS: count } }), /did not start: ConfigFileError: failed to validate config file.*must be a top-level array/);
});

test("a request nobody can answer is declined, and is in the result", async () => {
  const { result, events, messages } = await runScenario("ask");
  assert.equal(result.status, "completed");
  assert.equal(result.text, "rejected");
  assert.deepEqual(messages, ["I'll run the tests."]);
  assert.deepEqual(result.actions, [{ kind: "command", title: "npm test", permission: "denied", status: "failed" }]);
  assert.ok(events.some((event) => event.text === "thinking: Which tests?"));
});

test("the user is asked with the model's reason; yes runs it, words go to DeepSeek, and stop ends the turn", async () => {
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
    reason: "with danger-full-access, no sandbox: it writes a cache",
    choices: [
      { id: "decline", label: "No, continue without it", allow: false },
      { id: "accept", label: "Yes, just this once", allow: true },
      { id: "cancel", label: "No, and stop DeepSeek", allow: false, stop: true }
    ]
  });
  assert.equal(yes.result.text, "allowed-once");
  assert.deepEqual(yes.result.actions, [{ kind: "command", title: "npm test", permission: "allowed", status: "completed", exitCode: 0 }]);

  const words = await runScenario("ask", answering({ text: "just read the code" }));
  assert.match(words.result.text, /^rejected: The user did not allow what you just asked for, and wrote:\n\njust read the code$/);

  const stop = await runScenario("ask", answering("cancel"));
  assert.equal(stop.result.status, "cancelled");
});

test("a command is reported once, with its output and exit code", async () => {
  const { result, events } = await runScenario("failing-command");
  assert.deepEqual(result.actions, [{ kind: "command", title: "npm test", status: "completed", exitCode: 1 }]);
  assert.deepEqual(events.filter((event) => event.type === "action").map((event) => event.output), ["1 failed\n[exit code: 1]"]);
});

test("a command that was killed did not succeed, and one that ended at once is reported as it ended", async () => {
  assert.deepEqual((await runScenario("killed")).result.actions, [
    { kind: "command", title: "npm test", status: "failed" },
    { kind: "command", title: "npm run slow", status: "failed" }
  ]);
  const { result, events } = await runScenario("quick");
  assert.deepEqual(result.actions, [{ kind: "command", title: "npm test", status: "failed", exitCode: 2 }]);
  assert.equal(events.filter((event) => event.type === "action").length, 1);
});

test("a subagent that is announced and never heard of does not hold up the turn for ever", async () => {
  const { result } = await runScenario("lost-subagent", { env: { DELEGATE_DSH_BACKGROUND_WAIT_SEC: "1" } });
  assert.deepEqual([result.status, result.text], ["completed", "It did not start."]);
  assert.match(result.notes[0], /stopped along with the turn: a subagent$/);
});

test("a turn that ends with a command still running is waited out, and DeepSeek's next turn is part of it", async () => {
  const { result, events, messages } = await runScenario("background");
  assert.equal(result.status, "completed");
  assert.equal(result.text, "Started the tests.\n\nAll passed.");
  assert.deepEqual(messages, ["Started the tests."]);
  assert.equal(result.ending, "All passed.");
  assert.deepEqual(result.actions, [{ kind: "command", title: "npm test", status: "completed", exitCode: 0 }]);
  assert.equal(events.filter((event) => event.type === "action").length, 1);
  assert.equal(result.usage.totalTokens, 220);
});

test("a command that never ends is given up on, and a message sent meanwhile is answered in the same run", async () => {
  let say = null;
  let told = null;
  const { result } = await runScenario("server", {
    env: { DELEGATE_DSH_BACKGROUND_WAIT_SEC: "1" },
    onListening: (speak) => (say = speak),
    onEvent: (event) => /waiting for it/.test(event.text) && (told = say("and the port?"))
  });
  assert.equal(await told, true);
  assert.equal(result.status, "completed");
  assert.equal(result.text, "The server is up.\n\nHeard: and the port?");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /^DeepSeek had not finished this 1s after its last words, so it was stopped along with the turn: npm run dev$/);
});

test("a message goes into the running turn, and none is taken after it", async () => {
  let say = null;
  let told = null;
  const { result, messages } = await runScenario("steer", {
    onListening: (speak) => (say = speak),
    onEvent: (event) => event.text?.startsWith("starting") && (told = say("skip the slow ones"))
  });
  assert.equal(await told, true);
  assert.equal(result.text, "Heard: skip the slow ones");
  assert.deepEqual(messages, ["Tests are running."]);
  assert.equal(await say("too late"), false);
});

test("the plan DeepSeek hands over is its answer, and a question form is answered with how to ask", async () => {
  const plan = await runScenario("plan", { permission: "plan" });
  assert.deepEqual([plan.result.status, plan.result.text, plan.result.ending], ["completed", "# Plan\n1. Read it", "# Plan\n1. Read it"]);
  const [answer] = JSON.parse((await runScenario("question")).result.text);
  assert.deepEqual([answer.id, answer.selected], ["drink", []]);
  assert.match(answer.custom, /^Nobody can answer this form\..*question in your final message/);
});

test("the steps and words of a subagent of DeepSeek's own are not taken for DeepSeek's", async () => {
  const { result, events, messages } = await runScenario("subagent");
  assert.equal(result.text, "The subagent is done.");
  assert.deepEqual([result.actions.map((action) => action.kind), messages], [["subagent"], []]);
  assert.equal(result.usage.totalTokens, 220);
  assert.ok(events.some((event) => event.text === "subagent completed: the child's answer"));
});

test("a turn that fails has the reason, names the command it takes down, and says how to sign in", async () => {
  const { result, events } = await runScenario("error");
  assert.deepEqual([result.status, result.error], ["failed", "402 out of balance"]);
  assert.deepEqual(result.notes, ["Stopped along with the turn: npm run dev"]);
  assert.ok(events.some((event) => event.type === "note" && event.text.endsWith("tries again: socket hang up")));
  assert.match((await runScenario("no-key")).result.error, /^no API key for provider route\. Run `dsh web` once/);
  const crash = await runScenario("crash");
  assert.equal(crash.result.status, "failed");
  assert.match(crash.result.error, /out of memory/);
});

test("stopping the turn cancels it, also while a command runs and before it has begun", async () => {
  const controller = new AbortController();
  const { result } = await runScenario("steer", {
    signal: controller.signal,
    onEvent: (event) => event.text?.startsWith("starting") && controller.abort()
  });
  assert.equal(result.status, "cancelled");
  assert.equal((await runScenario("steer", { signal: AbortSignal.abort() })).result.status, "cancelled");
});

test("the model list has other providers' models under their names, and setup tells a missing login", async () => {
  assert.deepEqual(await dshBackend.listModels({ cwd: scratch }), {
    models: [
      { id: "deepseek-pro", name: "DeepSeek Pro", efforts: ["high", "max"] },
      { id: "deepseek-flash", name: "DeepSeek Flash", efforts: ["off", "high"] },
      { id: "gateway/deepseek/deepseek-pro", name: "DeepSeek Pro", efforts: [] }
    ],
    defaultModel: "deepseek-flash",
    defaultEffort: null,
    note: "gateway has 400 models in all, of which DeepSeek's are listed. Any other works too, as <provider>/<model>."
  });
  assert.equal((await dshBackend.check()).auth, "ok");
  await withEnv({ FAKE_DSH_SIGNED_OUT: "1" }, async () => {
    assert.equal((await dshBackend.check()).auth, "missing");
    await assert.rejects(dshBackend.listModels({ cwd: scratch }), /listed no models\. Run `dsh web` once/);
  });
});

/** The module inside the harness: what it does to an agent that is created. */
async function created(source, env, header) {
  let hook = null;
  const done = [];
  const agent = {
    steer: (message) => done.push(["steer", message]),
    followup: () => done.push(["followup"]),
    model: { select: (choice) => done.push(["select", choice]) },
    session: { requestHeader: () => header }
  };
  const llm = { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: "low" }, { id: "high" }] } }) };
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    apply({ on: (_name, fn) => (hook = fn), llm, agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "m" }) }, get: () => undefined });
    await withEnv(env, () => hook({ agent, source }));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.stdout.write = write;
  }
  agent.followup("hi");
  return done;
}

test("inside the harness: messages steer, and a resumed session gets its own model back", async () => {
  const header = { config: { provider: "p", model: "old", reasoningEffort: "low" } };
  const keep = { DELEGATE_DSH_KEEP_MODEL: "1" };
  assert.deepEqual(await created("new", keep, header), [["steer", "hi"]]);
  assert.deepEqual(await created("resume", {}, header), [["steer", "hi"]]);
  assert.deepEqual(await created("resume", keep, header), [["select", { provider: "p", model: "old", reasoningEffort: "low" }], ["steer", "hi"]]);
  // An effort the model chose for itself is not pinned.
  assert.deepEqual((await created("resume", keep, { ...header, adapterDefaults: { reasoningEffort: true } }))[0], ["select", { provider: "p", model: "old" }]);
  assert.deepEqual((await created("resume", { ...keep, DELEGATE_DSH_EFFORT: "high" }, header))[0], ["select", { provider: "p", model: "old", reasoningEffort: "high" }]);
  assert.deepEqual((await created("resume", { ...keep, DELEGATE_DSH_EFFORT: "high" }, undefined))[0], ["select", { provider: "p", model: "m", reasoningEffort: "high" }]);
  await assert.rejects(created("resume", { ...keep, DELEGATE_DSH_EFFORT: "ultra" }, header), /old has no reasoning effort "ultra"\. Its efforts: low, high/);
});

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
