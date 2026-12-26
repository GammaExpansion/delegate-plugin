#!/usr/bin/env node
// A stand-in for `grok agent stdio`, for tests. The shapes and the order of its messages
// are those of Grok 2.0.25. It opens a session and plays out one scripted turn, chosen by
// FAKE_GROK_SCENARIO:
//
//   echo        answers with how it was started and what the session was set to
//   ask         asks to run a command; allowed, it runs it, and refused with a message, it
//               repeats the message; refused without one, its turn ends there, as Grok's does
//   background  a command goes on when the turn ends; when it is done Grok takes another turn
//   server      the same, but the command never ends
//   steer       a command runs until a message comes, which it answers in the same turn
//   plan        hands over a plan and ends its turn
//   subagent    a subagent of its own runs a command, for which it asks, and says something
//   error       a command goes on, and then the model cannot be called
//
// With FAKE_GROK_SIGNED_OUT=1 nobody is signed in.
import readline from "node:readline";

const SESSION = "grok-session";
const scenario = process.env.FAKE_GROK_SCENARIO ?? "echo";
const signedOut = process.env.FAKE_GROK_SIGNED_OUT === "1";
const PERMISSION_ID = "ask-1";
const PLAN_ID = "plan-1";

if (process.argv.includes("--version")) {
  console.log("grok 2.0.25 (fake)");
  process.exit(0);
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const notify = (method, params, sessionId = SESSION) => send({ method, params: { sessionId, ...params } });
const update = (fields, sessionId) => notify("session/update", { update: fields }, sessionId);
const notice = (fields) => notify("_x.ai/session_notification", { update: fields });
const say = (text, sessionId) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, sessionId);
const stepBegins = () => update({ sessionUpdate: "available_commands_update", availableCommands: [] });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const runs = (runningPromptId) => notify("_x.ai/queue/changed", { entries: [], ...(runningPromptId ? { runningPromptId, runningKind: "prompt" } : {}) });
const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
const turnOver = (prompt_id, stop_reason = "end_turn", more = {}) => {
  notice({ sessionUpdate: "turn_completed", prompt_id, stop_reason, usage, ...more });
  runs(null);
};
const endTurn = (stopReason = "end_turn") => {
  turnOver("prompt-1", stopReason);
  send({ id: promptId, result: { stopReason, _meta: { promptId: "prompt-1", usage, ...(stopReason === "cancelled" ? { cancellationCategory: "PermissionRejected" } : {}) } } });
};

const command = (toolCallId, line, sessionId) => {
  update({ sessionUpdate: "tool_call", toolCallId, title: "run_terminal_command", rawInput: { command: line } }, sessionId);
  update({ sessionUpdate: "tool_call_update", toolCallId, kind: "execute", title: `Execute \`${line}\``, locations: [], rawInput: { variant: "Bash", command: line } }, sessionId);
};
const commandEnds = (toolCallId, line, exit_code, output, sessionId) =>
  update({ sessionUpdate: "tool_call_update", toolCallId, kind: "execute", status: "completed", title: `Execute \`${line}\``, content: [{ type: "content", content: { type: "text", text: output } }], rawOutput: { type: "Bash", exit_code } }, sessionId);
const toBackground = (toolCallId, line) => {
  notify("_x.ai/task_backgrounded", { update: { sessionUpdate: "task_backgrounded", tool_call_id: toolCallId, task_id: toolCallId, command: line } });
  update({ sessionUpdate: "tool_call_update", toolCallId, kind: "execute", status: "completed", title: `[bg] ${line} (1234)`, content: [], rawOutput: { type: "BackgroundTaskStarted", task_id: toolCallId } });
};
const askFor = (toolCallId, line) =>
  send({
    id: PERMISSION_ID,
    method: "session/request_permission",
    params: {
      sessionId: SESSION,
      toolCall: { toolCallId, kind: "execute", title: `Execute \`${line}\``, rawInput: { variant: "Bash", command: line } },
      options: [
        { optionId: "always-allow", name: "Yes, and don't ask again for bash commands", kind: "allow_always" },
        { optionId: "allow-once", name: "Yes, proceed", kind: "allow_once" },
        { optionId: "reject-once", name: "No, and tell Grok what to do differently", kind: "reject_once" },
        { optionId: "reject-always", name: "No, and don't ask again for this command", kind: "reject_always" }
      ]
    }
  });

const MODELS = [
  { modelId: "grok-fake", name: "grok-fake", _meta: { supportsReasoningEffort: true, reasoningEffort: "high", reasoningEfforts: [{ id: "low" }, { id: "high", default: true }] } },
  { modelId: "grok-fake-mini", name: "grok-fake-mini", _meta: {} }
];
const settings = { model: "grok-fake", reasoning_effort: "high" };
let mode = "default";
let meta = null;
let promptId = null;

const configOptions = () => Object.entries(settings).map(([id, currentValue]) => ({ id, currentValue }));

async function playTurn() {
  runs("prompt-1");
  stepBegins();
  switch (scenario) {
    case "echo":
      say(JSON.stringify({ args: process.argv.slice(2), meta, mode, ...settings }));
      return endTurn();
    case "ask":
      command("t1", "npm test");
      return askFor("t1", "npm test");
    case "background":
    case "server": {
      const line = scenario === "server" ? "npm run dev" : "npm test";
      command("t1", line);
      toBackground("t1", line);
      stepBegins();
      say(scenario === "server" ? "The server is up." : "Started the tests.");
      endTurn();
      if (scenario === "server") return;
      await later(400);
      notify("_x.ai/task_completed", { update: { sessionUpdate: "task_completed", task_snapshot: { task_id: "t1", command: line, exit_code: 1, output: "1 failed\n" }, will_wake: true } });
      runs("remote-turn-1");
      await later(1300); // Longer than the quiet after which a turn is taken to be over.
      say("One test failed.");
      return turnOver("task-completed-t1");
    }
    case "steer":
      command("t1", "npm test");
      return;
    case "plan":
      say("I looked around.");
      return send({ id: PLAN_ID, method: "_x.ai/exit_plan_mode", params: { sessionId: SESSION, toolCallId: "t2", planContent: "---\nname: The plan\ntodos:\n  []\n---\n\n# Plan\n1. Read it" } });
    case "subagent":
      notice({ sessionUpdate: "subagent_spawned", subagent_id: "child", child_session_id: "child", description: "look it up" });
      say("CHILD TEXT", "child");
      command("c1", "npm run child", "child");
      return askFor("c1", "npm run child");
    case "error": {
      command("t1", "npm run dev");
      toBackground("t1", "npm run dev");
      const error = { code: -32603, message: "Internal error", data: { message: "API error (status 400): no such model", http_status: 400 } };
      notice({ sessionUpdate: "turn_completed", prompt_id: "prompt-1", stop_reason: "error", error });
      runs(null);
      return send({ id: promptId, error });
    }
    default:
      throw new Error(`no scenario ${scenario}`);
  }
}

/** The client's answer to a permission request. */
function answered({ outcome, _meta }) {
  if (scenario === "subagent") {
    commandEnds("c1", "npm run child", 0, "", "child");
    notice({ sessionUpdate: "subagent_finished", subagent_id: "child", status: "completed", output: "the child's answer" });
    say("The subagent is done.");
    return endTurn();
  }
  if (outcome?.optionId === "allow-once") {
    commandEnds("t1", "npm test", 0, "40/40");
    say("Tests passed: 40/40");
    return endTurn();
  }
  if (outcome?.outcome !== "selected" || !_meta?.followup_message) return endTurn("cancelled");
  update({ sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "execute", status: "failed", title: "Execute `npm test`", content: [{ type: "content", content: { type: "text", text: _meta.followup_message } }] });
  say(`${outcome.optionId}: ${_meta.followup_message.split("\n").pop()}`);
  endTurn();
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (value) => send({ id, result: value });
  if (!method) {
    if (id === PERMISSION_ID) answered(result ?? {});
    if (id === PLAN_ID) endTurn();
    return;
  }
  switch (method) {
    case "initialize":
      return reply({ protocolVersion: 1, _meta: { modelState: { currentModelId: "grok-fake", availableModels: MODELS.map(({ modelId, name }) => ({ modelId, name, _meta: {} })) } } });
    case "session/new":
      if (signedOut) return send({ id, error: { code: -32000, message: "Authentication required", data: "no auth method id provided" } });
      meta = params._meta;
      return reply({ sessionId: SESSION, modes: { currentModeId: mode }, models: { currentModelId: "grok-fake", availableModels: MODELS }, configOptions: configOptions() });
    case "session/resume":
      if (params.sessionId !== SESSION) return send({ id, error: { code: -32603, message: "Path not found.", data: { detail: "No such file or directory (os error 2)" } } });
      meta = params._meta;
      mode = "plan"; // Its last turn was in plan mode, which a session keeps.
      return reply({ modes: { currentModeId: mode }, configOptions: configOptions() });
    case "session/set_mode":
      mode = params.modeId;
      return reply({});
    case "session/set_config_option":
      if (params.value === "nope") return send({ id, error: { code: -32602, message: "Invalid params", data: `Cannot use this model: nope. Available models: ${MODELS.map((model) => model.modelId).join(", ")}` } });
      settings[params.configId] = params.value;
      return reply({ configOptions: configOptions() });
    case "session/prompt":
      promptId = id;
      return void playTurn();
    case "_x.ai/interject":
      notify("_x.ai/session/interjection", { text: params.text });
      if (scenario === "steer") {
        reply({ result: { status: "queued" } });
        say("Tests are running."); // Still the step in which the message came.
        stepBegins();
        say(`Heard: ${params.text}`);
        return endTurn();
      }
      runs("remote-turn-2");
      reply({ result: { status: "queued" } });
      return void later(300).then(() => {
        say(`Heard: ${params.text}`);
        turnOver("remote-turn-2", "end_turn", { usage: undefined });
      });
    case "session/cancel":
      return endTurn("cancelled");
    default:
      if (id !== undefined) reply({});
  }
});
process.stdin.on("end", () => process.exit(0));
