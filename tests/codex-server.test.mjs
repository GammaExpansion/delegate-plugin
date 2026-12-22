// The plugin in Codex: its MCP server (plugins/delegate/codex/server.mjs), talked to as Codex
// does, over a real bridge and a stand-in for `claude`.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prependPath, writeFakeBin } from "./fixtures/fake-bin.mjs";

const PLUGIN = fileURLToPath(new URL("../plugins/delegate/", import.meta.url));
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-codex-server-test-")));
const work = path.join(scratch, "work");
fs.mkdirSync(path.join(work, "inner"), { recursive: true });
writeFakeBin(scratch, "claude", fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url)));

/** An MCP client that stands for Codex. `answers` are given to the questions put to the user, in turn. */
function connect({ elicitation = true } = {}) {
  const child = spawn(process.execPath, [path.join(PLUGIN, "codex", "server.mjs")], {
    cwd: PLUGIN,
    env: { ...prependPath(process.env, scratch), DELEGATE_STATE_DIR: path.join(scratch, "state") },
    stdio: ["pipe", "pipe", "inherit"]
  });
  const pending = new Map();
  const client = { child, questions: [], answers: [], progress: [], nextId: 1 };
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === "elicitation/create") {
      client.questions.push(message.params);
      const answer = client.answers.shift();
      send({ id: message.id, result: answer ? { action: "accept", content: { answer } } : { action: "decline" } });
    } else if (message.method === "notifications/progress") client.progress.push(message.params.message);
    else pending.get(message.id)?.(message);
  });
  client.request = (method, params) => {
    const id = client.nextId++;
    send({ id, method, params });
    return new Promise((resolve) => pending.set(id, resolve));
  };
  client.notify = (method, params) => send({ method, params });
  client.call = async (name, args = {}, { sandbox = "read-only", review = false, cwd = work } = {}) => {
    const _meta = {
      progressToken: client.nextId,
      threadId: "thread-1",
      "x-codex-turn-metadata": { sandbox_mode: sandbox, auto_review_enabled: review },
      "codex/sandbox-state-meta": { sandboxCwd: pathToFileURL(cwd).href }
    };
    const { result } = await client.request("tools/call", { name, arguments: args, _meta });
    return { text: result.content[0].text, isError: result.isError === true };
  };
  client.start = async (args, session) => {
    const { text, isError } = await client.call("start", { agent: "claude", ...args }, session);
    assert.equal(isError, false, text);
    return /turn (task-\w+)/.exec(text)[1];
  };
  client.close = () => new Promise((resolve) => (child.on("exit", resolve), child.stdin.end()));
  client.ready = client.request("initialize", { protocolVersion: "2025-06-18", capabilities: elicitation ? { elicitation: { form: {} } } : {} });
  return client;
}

const codex = connect();
await codex.ready;
after(() => codex.close());

test("it asks Codex for the session's sandbox, and marks which tools only read", async () => {
  const { result } = await codex.ready;
  assert.ok("codex/sandbox-state-meta" in result.capabilities.experimental);
  const { tools } = (await codex.request("tools/list", {})).result;
  const reads = tools.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name);
  assert.deepEqual(reads, ["wait", "status", "result", "models", "setup"]);
});

test("a delegate gets the permission that matches the session", async () => {
  const sessions = [
    [{ sandbox: "read-only" }, "default"],
    [{ sandbox: "workspace-write" }, "acceptEdits"],
    [{ sandbox: "workspace-write", review: true }, "auto"],
    [{ sandbox: "danger-full-access" }, "bypassPermissions"],
    [{ sandbox: "something new" }, "default"]
  ];
  await Promise.all(
    sessions.map(async ([session, mode]) => {
      const turn = await codex.start({ prompt: "do it" }, session);
      const { text } = await codex.call("wait", { turns: [turn] });
      assert.match(text, new RegExp(`all done \\(${mode}\\)`));
    })
  );
});

test("a delegate's request is put to the user, and declined where nobody is asked", async () => {
  codex.answers.push("accept");
  const before = codex.questions.length;
  const turn = await codex.start({ prompt: "approval" });
  assert.match((await codex.call("wait", { turns: [turn] })).text, /\nallow: /);
  assert.match(codex.questions[before].message, /^Claude \(claude-fake-1\) asks to run a command:\s+touch b\.txt/);

  const reviewed = await codex.start({ prompt: "approval" }, { sandbox: "workspace-write", review: true });
  assert.match((await codex.call("wait", { turns: [reviewed] })).text, /declined \(1\):[^]*automatic review[^]*deny: Nobody can be asked/);
  assert.equal(codex.questions.length, before + 1);
});

test("more than the session gives takes the user's word, for a turn or for the conversation", async () => {
  const before = codex.questions.length;
  const kept = await codex.start({ prompt: "do it", permission: "bypass-permissions" });
  assert.match((await codex.call("wait", { turns: [kept] })).text, /all done \(default\)/, "declined, so the session's option stands");

  codex.answers.push("always");
  const first = await codex.start({ prompt: "do it", permission: "auto" });
  assert.match((await codex.call("wait", { turns: [first] })).text, /all done \(auto\)/);
  const again = await codex.call("send", { turn: first, message: "do it", permission: "auto" });
  assert.match((await codex.call("wait", { turns: [/turn (task-\w+)/.exec(again.text)[1]] })).text, /all done \(auto, resumed claude-session-1\)/);
  assert.equal(codex.questions.length, before + 2, "'always' is not asked about again");

  const less = await codex.start({ prompt: "do it", permission: "default" }, { sandbox: "workspace-write" });
  assert.match((await codex.call("wait", { turns: [less] })).text, /all done \(default\)/);
  assert.equal(codex.questions.length, before + 2, "less is taken as it is");
});

test("wait gives up in time, a message goes into the running turn, and stop ends one", async () => {
  const [told, stopped] = [await codex.start({ prompt: "slow" }), await codex.start({ prompt: "slow" })];
  const early = await codex.call("wait", { turns: [told], timeout_seconds: 2 });
  assert.match(early.text, new RegExp(`Still at work after 2s:\\n- ${told} · Claude \\(claude-fake-1\\) · \\ds · running command: sleep 100`));
  assert.ok(codex.progress.some((line) => line.includes("running command: sleep 100")));
  assert.match((await codex.call("send", { turn: told, message: "enough" })).text, /in the middle of turn/);
  assert.match((await codex.call("wait", { turns: [told] })).text, /told: enough/);
  assert.match((await codex.call("stop", { turn: stopped })).text, /· cancelled ·/);
});

test("a cancelled wait leaves its turn running", async () => {
  const turn = await codex.start({ prompt: "slow" });
  const id = codex.nextId;
  void codex.call("wait", { turns: [turn] });
  codex.notify("notifications/cancelled", { requestId: id });
  assert.match((await codex.call("send", { turn, message: "still there" })).text, /in the middle of turn/);
  assert.match((await codex.call("wait", { turns: [turn] })).text, /told: still there/);
});

test("a delegate works inside the session's directory only", async () => {
  const outside = await codex.call("start", { agent: "claude", prompt: "do it", cwd: ".." });
  assert.ok(outside.isError);
  assert.match(outside.text, /outside this session's directory/);
  const turn = await codex.start({ prompt: "do it", cwd: "inner" });
  await codex.call("wait", { turns: [turn] });
  assert.match((await codex.call("status", { turn })).text, /directory: .*inner/);
});

test("a later session continues a conversation from its record, and turns end with their session", async () => {
  const first = connect();
  await first.ready;
  const turn = await first.start({ prompt: "do it", model: "haiku" });
  await first.call("wait", { turns: [turn] });
  const left = await first.start({ prompt: "slow" });
  await first.close();

  const second = connect({ elicitation: false });
  await second.ready;
  assert.match((await second.call("status", { turn: left })).text, /· cancelled ·/);
  const sent = await second.call("send", { turn, message: "do it" });
  const next = /turn (task-\w+)/.exec(sent.text)[1];
  assert.match((await second.call("wait")).text, /Claude Agent \(haiku\)[^]*resumed claude-session-1/, "the conversation keeps its model");
  assert.match((await second.call("result", { turn: next })).text, /`send` tool/);
  await second.close();
});

test("the two manifests agree on the version, and Codex is kept from Claude Code's half", () => {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(PLUGIN, file), "utf8"));
  const manifest = read(".codex-plugin/plugin.json");
  assert.equal(manifest.version, read(".claude-plugin/plugin.json").version);
  assert.deepEqual([manifest.commands, manifest.hooks], [[], {}]);
  for (const file of [manifest.mcpServers, manifest.skills]) assert.ok(fs.existsSync(path.join(PLUGIN, file)), file);
});
