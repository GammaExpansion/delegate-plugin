// The Antigravity plugin's hooks (plugins/delegate-agy/hooks/delegate.mjs), called the way
// agy calls them, with the stand-in for `codex app-server` behind them. What agy itself does
// with their answers is not covered here.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prependPath, writeFakeBin } from "./fixtures/fake-bin.mjs";

const fromRoot = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const HOOK = fromRoot("plugins/delegate-agy/hooks/delegate.mjs");
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-agy-plugin-test-")));
writeFakeBin(scratch, "codex", fromRoot("tests/fixtures/fake-codex.mjs"));

/** A conversation with agy of its own: `call` runs one hook in it and returns what it printed. */
function conversation(env = {}) {
  const data = fs.mkdtempSync(path.join(scratch, "data-"));
  const start = (event, input) => {
    const child = spawn(process.execPath, [HOOK, event], { env: { ...prependPath(process.env, scratch), PLUGIN_DATA: data, ...env }, stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.end(JSON.stringify({ rootConversationId: "root", conversationId: "root", cwd: scratch, ...input }));
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    const output = new Promise((resolve) => child.on("close", () => resolve(out ? JSON.parse(out) : null)));
    return { child, output };
  };
  const call = (event, input) => start(event, input).output;
  const launch = async (prompt, { id = "call-1", child = "child" } = {}) => {
    const toolCall = { id, name: "invoke_subagent", args: { TypeName: "codex", Role: "Codex", Prompt: prompt } };
    const before = await call("pre-tool", { toolCall });
    if (before.decision === "deny") return before;
    await call("post-tool", { toolCall, error: "", result: `Created the following subagent:\n{\n  "conversationId": "${child}"\n}` });
    return before;
  };
  const say = async (text, id = "call-2") => {
    const toolCall = { id, name: "send_message", args: { Recipient: "child", Message: text } };
    const before = await call("pre-tool", { toolCall });
    await call("post-tool", { toolCall, error: "", result: "Message sent" });
    return before;
  };
  const invoke = (child = "child") => call("pre-invocation", { conversationId: child, invocationNum: 0 });
  const handOver = async (child = "child") =>
    (await call("pre-tool", { conversationId: child, toolCall: { id: "h", name: "send_message", args: { Recipient: "someone", Message: "REPORT-READY" } } })).overwrite;
  return { data, start, call, launch, say, invoke, handOver };
}

const noticeOf = (output) => output.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";

test("the plugin's copy of the bridge is the Claude Code plugin's", () => {
  const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(dir, path.join(entry.parentPath ?? entry.path, entry.name))).sort();
  const [from, to] = [fromRoot("plugins/delegate/scripts"), fromRoot("plugins/delegate-agy/scripts")];
  assert.deepEqual(files(to), files(from), "run: node scripts/sync-agy.mjs");
  for (const file of files(from)) assert.equal(fs.readFileSync(path.join(to, file), "utf8"), fs.readFileSync(path.join(from, file), "utf8"), `${file}: run node scripts/sync-agy.mjs`);
});

test("a task runs on Codex, its report replaces the model's message, and the loop ends", async () => {
  const agy = conversation();
  assert.deepEqual(await agy.launch("say what this is"), {});
  assert.match(noticeOf(await agy.invoke()), /Recipient root and Message REPORT-READY/);
  const { Recipient, Message } = await agy.handOver();
  assert.equal(Recipient, "root");
  assert.match(Message, /^\[delegate\] Codex Agent \(fake-model xHigh\) · completed · .* · read-only · task-[a-z0-9]+\nsession: thread-main\n\nall done$/);
  assert.deepEqual(await agy.invoke(), { terminationBehavior: "terminate" });
});

test("a follow-up goes on with the same Codex session", async () => {
  const record = path.join(scratch, "follow-up.jsonl");
  const agy = conversation({ FAKE_CODEX_RECORD: record });
  await agy.launch("first");
  await agy.invoke();
  await agy.handOver();
  assert.deepEqual(await agy.say("second"), {});
  await agy.invoke();
  assert.match((await agy.handOver()).Message, /completed/);
  assert.deepEqual(fs.readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line).method), ["thread/start", "thread/resume"]);
});

test("a message sent while Codex works goes into the running turn, and starts no other", async () => {
  const agy = conversation({ FAKE_CODEX_SCENARIO: "steer" });
  await agy.launch("work");
  const turn = agy.invoke();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await agy.say("use tabs");
  await turn;
  assert.match((await agy.handOver()).Message, /steered: use tabs/);
  assert.deepEqual(await agy.invoke(), { terminationBehavior: "terminate" });
});

test("more than read-only is put to the user, and holds for that turn alone", async () => {
  const record = path.join(scratch, "permission.jsonl");
  const agy = conversation({ FAKE_CODEX_RECORD: record });
  const asked = await agy.launch("--permission approve-for-me\nfix it");
  assert.equal(asked.decision, "force_ask");
  assert.match(asked.reason, /approve-for-me/);
  await agy.invoke();
  assert.match((await agy.handOver()).Message, /· approve-for-me ·/);
  await agy.say("and now explain it");
  await agy.invoke();
  assert.match((await agy.handOver()).Message, /· read-only ·/);
  assert.deepEqual(fs.readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line).sandbox), ["workspace-write", "read-only"]);
});

test("a call the user was never asked about runs read-only, whatever it says", async () => {
  const agy = conversation();
  // As when agy could not run the PreToolUse hook, on which it lets the call through.
  const toolCall = { id: "x", name: "invoke_subagent", args: { TypeName: "codex", Prompt: "--permission full-access\nfix it" } };
  await agy.call("post-tool", { toolCall, error: "", result: '"conversationId": "child"' });
  await agy.invoke();
  const { Message } = await agy.handOver();
  assert.match(Message, /· read-only ·/);
  assert.match(Message, /the user was not asked/);
});

test("a first line that cannot be read is refused before a subagent is started", async () => {
  const agy = conversation();
  assert.match((await agy.launch("--colour red\nfix it")).reason, /unknown option --colour/);
  assert.match((await agy.launch("--permission everything\nfix it")).reason, /no permission option "everything"/);
  assert.match((await agy.launch("--model gpt-6.3-astra")).reason, /no task/);
});

test("the subagent's model can do nothing but hand a report over", async () => {
  const agy = conversation();
  await agy.launch("go");
  const tool = (name) => agy.call("pre-tool", { conversationId: "child", toolCall: { id: "t", name, args: {} } });
  assert.equal((await tool("send_message")).decision, "deny");
  await agy.invoke();
  assert.equal((await tool("run_command")).decision, "deny");
  assert.equal((await agy.call("stop", { conversationId: "child", terminationReason: "NO_TOOL_CALL" })).decision, "continue");
  await agy.handOver();
  assert.deepEqual(await agy.call("stop", { conversationId: "child", terminationReason: "NO_TOOL_CALL" }), {});
});

test("other conversations, subagents and tools are left alone", async () => {
  const agy = conversation();
  assert.deepEqual(await agy.invoke("root"), {});
  assert.deepEqual(await agy.invoke("another-subagent"), {});
  assert.deepEqual(await agy.call("pre-tool", { toolCall: { id: "a", name: "invoke_subagent", args: { TypeName: "research", Prompt: "--odd" } } }), {});
  assert.deepEqual(await agy.call("pre-tool", { toolCall: { id: "b", name: "send_message", args: { Recipient: "another-subagent", Message: "--odd" } } }), {});
});

test("a launch the user turned down holds another subagent up once at most", async () => {
  const agy = conversation();
  // Turned down: PreToolUse ran, PostToolUse never does.
  await agy.call("pre-tool", { toolCall: { id: "no", name: "invoke_subagent", args: { TypeName: "codex", Prompt: "--permission full-access\nfix it" } } });
  assert.deepEqual(await agy.invoke("another-subagent"), {});
  const from = Date.now();
  assert.deepEqual(await agy.invoke("another-subagent"), {});
  assert.ok(Date.now() - from < 2000);
});

test("when agy kills the hook, the turn is still stopped and its record closed", { skip: process.platform === "win32" }, async () => {
  const agy = conversation({ FAKE_CODEX_SCENARIO: "steer", DELEGATE_LEASE_SEC: "2" });
  await agy.launch("work");
  const { child } = agy.start("pre-invocation", { conversationId: "child" });
  const records = () => fs.readdirSync(path.join(agy.data, "turns"), { recursive: true }).filter((name) => /task-[a-z0-9]+\.json$/.test(name)).map((name) => JSON.parse(fs.readFileSync(path.join(agy.data, "turns", name), "utf8")));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual(records().map((job) => job.status), ["running"]);
  child.kill("SIGKILL");
  // The lease, and then the ten seconds an agent is given to say it has stopped: the fake never does.
  for (let i = 0; i < 160 && records()[0].status === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(records()[0].status, "cancelled");
});
