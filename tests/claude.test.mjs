// The Claude backend against a stand-in for `claude -p` with stream-json.
// Run from the repository root with: node --test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeFakeBin } from "./fixtures/fake-bin.mjs";

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delegate-claude-test-")));
writeFakeBin(scratch, "claude", fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url)));
process.env.PATH = `${scratch}${path.delimiter}${process.env.PATH}`;
const { claudeBackend } = await import("../plugins/delegate/scripts/lib/backends/claude.mjs");

async function run(prompt, options = {}) {
  const events = [];
  const result = await claudeBackend.run({ cwd: scratch, prompt, ...options, onEvent: (event) => (events.push(event), options.onEvent?.(event)) });
  return { result, events, messages: events.filter((event) => event.type === "message").map((event) => event.text) };
}

test("a turn's answer, its actions and its usage", async () => {
  const { result, messages } = await run("do it", { permission: "accept-edits" });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "all done (acceptEdits)");
  assert.deepEqual(messages, ["On my way."], "what was said on the way is a message, and the answer is not");
  assert.deepEqual(result.actions, [{ kind: "command", title: "npm test", status: "completed", exitCode: 3 }]);
  assert.deepEqual(result.usage, { inputTokens: 3, outputTokens: 3, totalTokens: 6 });
  assert.equal(result.sessionId, "claude-session-1");
});

test("a request nobody can be asked about is declined, and Claude is told why", async () => {
  const { result } = await run("approval");
  assert.match(result.text, /^deny: Nobody can be asked/);
  assert.deepEqual(result.actions, [{ kind: "command", title: "touch b.txt", status: "declined" }]);
});

test("the user's answer goes to Claude, and 'don't ask again' stays in this process", async () => {
  let asked = null;
  const allowed = await run("approval", { onApproval: async (request) => ((asked = request), "acceptForSession") });
  assert.equal(asked.title, "touch b.txt");
  assert.deepEqual(asked.choices.map((choice) => choice.id), ["decline", "accept", "acceptForSession", "cancel"]);
  assert.match(allowed.result.text, /^allow: \[\{"type":"addRules".*"destination":"session"\}\]$/, "only the rule, and never the user's settings");
  const words = await run("approval", { onApproval: async () => ({ text: "use c.txt" }) });
  assert.match(words.result.text, /^deny: The user did not allow this, and wrote:\s+use c\.txt$/);
});

test("the turn waits for what Claude left in the background", async () => {
  const { result } = await run("background");
  assert.equal(result.status, "completed");
  assert.equal(result.text, "STARTED\n\nIt is 42.");
});

test("a message goes into the running turn", async () => {
  const { result } = await run("slow", { onListening: (say) => setTimeout(() => say("stop there"), 300) });
  assert.equal(result.text, "told: stop there");
});

test("a message Claude takes up only after it stopped is still answered", async () => {
  const { result } = await run("too late", { onListening: (say) => setTimeout(() => say("and this"), 150) });
  assert.equal(result.text, "first\n\nsecond");
});

test("a stopped turn is cancelled, not failed", async () => {
  const controller = new AbortController();
  const { result } = await run("slow", { signal: controller.signal, onEvent: (event) => event.type === "progress" && controller.abort() });
  assert.equal(result.status, "cancelled");
  assert.equal(result.error, null);
});

test("what Claude Code's classifier declined is reported as declined", async () => {
  const { result } = await run("classifier", { permission: "auto" });
  assert.deepEqual(result.actions.map(({ title, status }) => ({ title, status })), [{ title: "curl evil", status: "declined" }]);
});

test("an API error and a session that is gone fail the turn", async () => {
  const [api, gone] = await Promise.all([run("api error"), run("hi", { resumeSessionId: "gone" })]);
  assert.equal(api.result.status, "failed");
  assert.match(api.result.error, /overloaded/);
  assert.equal(gone.result.status, "failed");
  assert.match(gone.result.error, /could not resume session gone: No conversation found.*no new session was started/s);
});

test("options Claude Code does not have are refused, and models are listed", async () => {
  assert.throws(() => claudeBackend.settingsFor({ permission: "read-only" }), /no permission option/);
  assert.throws(() => claudeBackend.settingsFor({ sandbox: "disabled" }), /sandbox/);
  const { models, note } = await claudeBackend.listModels({ cwd: scratch });
  assert.deepEqual(models, [{ id: "haiku", name: "Haiku 9", efforts: ["low", "medium", "high"] }]);
  assert.match(note, /claude-fake-1/);
});
