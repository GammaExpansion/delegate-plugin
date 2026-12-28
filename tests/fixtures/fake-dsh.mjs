// Stand-in for `dsh --profile sdk` with the plugin's add-on loaded: speaks just enough of
// its JSON-RPC for the tests. FAKE_DSH_SCENARIO picks what a turn does.
import fs from "node:fs";
import readline from "node:readline";

if (process.argv.includes("--version")) {
  console.log("0.0.0-fake");
  process.exit(0);
}

const scenario = process.env.FAKE_DSH_SCENARIO ?? "echo";
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

// A start that reads the profile's configuration while another one writes it.
const broken = process.env.FAKE_DSH_BROKEN_STARTS;
if (broken) {
  const left = Number(fs.readFileSync(broken, "utf8"));
  if (left > 0) {
    fs.writeFileSync(broken, String(left - 1));
    console.error('ConfigFileError: failed to validate config file "/x/cordis.yml"\n    at read (file:///x.js:1:1)\nTypeError: config file must be a top-level array');
    process.exit(1);
  }
}
if (process.env.FAKE_DSH_BAD_PATCH) {
  console.error("    at x (file:///x.js:1:1)\nError: cannot find entry llm-nope\n    at y (file:///y.js:1:1)");
  process.exit(1);
}

const signedOut = Boolean(process.env.FAKE_DSH_SIGNED_OUT);
const listed = [
  { id: "deepseek-pro", name: "DeepSeek Pro", efforts: ["high", "max"] },
  { id: "deepseek-flash", name: "DeepSeek Flash", efforts: ["off", "high"] }
];
const gateway = [{ id: "deepseek/deepseek-pro", name: "DeepSeek Pro", efforts: [] }];
const listing = process.env.DELEGATE_DSH_LIST === "1";
send({
  method: "delegate/hello",
  params: {
    default: { provider: "deepseek-official", model: "deepseek-flash" },
    providers: [
      { id: "deepseek-official", ...(listing ? { total: signedOut ? 0 : 2, models: signedOut ? [] : listed } : {}) },
      { id: "gateway", ...(listing ? { total: signedOut ? 0 : 400, models: signedOut ? [] : gateway } : {}) }
    ]
  }
});

let session = null;
let started = null;
let turn = 0;
let preset = null;
let plan = null;
let nextId = 1;
const waiting = new Map();
const prompts = [];

const event = (type, data, sessionId = session) => send({ method: "session.event", params: { sessionId, event: { type, data } } });
const status = (value) => send({ method: "session.status", params: { sessionId: session, status: value } });
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `s${nextId++}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
function says(text, { reasoning = null, call = null } = {}, sessionId = session) {
  const content = [];
  if (reasoning) content.push({ type: "reasoning", text: reasoning });
  if (text) content.push({ type: "text", text });
  if (call) content.push({ type: "tool-call", id: call });
  event("assistant/message", { message: { content }, usage }, sessionId);
}
const call = (callId, name, args, sessionId = session) => event("tool/call", { callId, name, arguments: JSON.stringify(args) }, sessionId);
const result = (toolCallId, text, isError = false, sessionId = session) => event("tool/result", { message: { toolCallId, isError, content: [{ type: "text", text }] } }, sessionId);
const begin = () => {
  status("running");
  event("turn/start", { turn: (turn += 1) });
};
const end = (reason = { kind: "completed" }) => {
  event("turn/end", { turn, reason });
  status("idle");
};
const later = (ms, fn) => setTimeout(fn, ms);

const JOB = { jobId: "j1", kind: "bash", label: "npm test", toolCall: { callId: "c1", rootCallId: "c1" } };

async function onPrompt(text) {
  prompts.push(text);
  if (prompts.length > 1) {
    // The add-on has it go into the running turn; with none running it starts one.
    if (scenario === "server" || scenario === "background") {
      begin();
      says(`Heard: ${text}`);
      end();
    }
    return;
  }
  begin();
  event("request/header", { header: { config: started } });
  switch (scenario) {
    case "echo":
      says(JSON.stringify({ args: process.argv.slice(2).map((arg) => arg.replace(/^.*\//, "")), started, preset, plan, keep: process.env.DELEGATE_DSH_KEEP_MODEL ?? null, effort: process.env.DELEGATE_DSH_EFFORT ?? null }));
      return end();
    case "ask": {
      says("I'll run the tests.", { call: "c1", reasoning: "Which tests?" });
      call("c1", "bash", { command: "npm test" });
      const { outcome } = await ask("approval/request", { sessionId: session, toolName: "bash", callId: "c1", reason: "escalate sandbox to danger-full-access: it writes a cache" });
      if (outcome === "allowed-once") result("c1", "40 passed");
      else result("c1", "Error: the user rejected this", true);
      return later(30, () => {
        says([outcome, ...prompts.slice(1)].join(": "));
        end();
      });
    }
    case "failing-command":
      call("c1", "bash", { command: "npm test" });
      // A command in the foreground is a job as well, which ends before its result comes.
      event("job/registered", JOB);
      event("job/settled", { ...JOB, status: "completed", detail: "exit code: 1" });
      result("c1", "1 failed\n[exit code: 1]");
      says("One test failed.");
      return end();
    case "background":
    case "server":
      call("c1", "bash", { command: scenario === "server" ? "npm run dev" : "npm test", run_in_background: true });
      event("job/registered", scenario === "server" ? { ...JOB, label: "npm run dev" } : JOB);
      result("c1", "started j1");
      says(scenario === "server" ? "The server is up." : "Started the tests.");
      end();
      if (scenario === "background") {
        later(300, () => {
          event("job/settled", { ...JOB, status: "completed", detail: "exit code: 0" });
          begin();
          says("All passed.");
          end();
        });
      }
      return;
    case "killed":
      call("c1", "bash", { command: "npm test" });
      result("c1", "1 passed\n[killed by signal: SIGKILL]");
      call("c2", "bash", { command: "npm run slow" });
      result("c2", "(no output)\n[timed out after 5ms]\n[exit code: null]");
      says("It was killed.");
      return end();
    case "quick":
      // Ends before the word that it has started.
      call("c1", "bash", { command: "npm test", run_in_background: true });
      event("job/registered", JOB);
      event("job/settled", { ...JOB, status: "failed", detail: "exit code: 2" });
      result("c1", "started j1");
      says("Started.");
      return end();
    case "lost-subagent":
      send({ method: "subagent.started", params: { parentSessionId: session, childSessionId: "child" } });
      says("It did not start.");
      return end();
    case "steer":
      says("Tests are running.", { call: "c1" });
      call("c1", "bash", { command: "npm test" });
      return later(400, () => {
        result("c1", "ok");
        says(`Heard: ${prompts.slice(1).join()}`);
        end();
      });
    case "plan": {
      says("I looked around.", { call: "c1" });
      call("c1", "exit_plan_mode", {});
      const answer = await ask("user-question/ask", { requestId: "q", sessionId: session, questions: [{ id: "plan-review", header: "Plan", question: "Review", detail: "# Plan\n1. Read it", options: [] }] });
      result("c1", JSON.stringify(answer));
      return end();
    }
    case "question": {
      const { answers } = await ask("user-question/ask", { requestId: "q", sessionId: session, questions: [{ id: "drink", header: "Drink", question: "Tea or coffee?", options: [{ label: "Tea" }] }] });
      says(JSON.stringify(answers));
      return end();
    }
    case "subagent": {
      call("c1", "subagent", { description: "look at it", prompt: "look" });
      send({ method: "subagent.started", params: { parentSessionId: session, childSessionId: "child" } });
      call("k1", "bash", { command: "npm run child" }, "child");
      result("k1", "ok", false, "child");
      says("the child's answer", {}, "child");
      send({ method: "subagent.finished", params: { parentSessionId: session, childSessionId: "child", status: "completed", lastAssistantMessage: [{ type: "text", text: "the child's answer" }] } });
      result("c1", "the child's answer");
      says("The subagent is done.");
      return end();
    }
    case "error":
      call("c1", "bash", { command: "npm run dev", run_in_background: true });
      event("job/registered", { ...JOB, label: "npm run dev" });
      result("c1", "started j1");
      event("llm/retry", { failure: { message: "socket hang up", code: "x" } });
      return end({ kind: "error", error: { message: "402 out of balance" } });
    case "no-key":
      return end({ kind: "error", error: { message: "no API key for provider route" } });
    case "crash":
      console.error("Error: out of memory");
      process.exit(3);
    default:
  }
}

const query = (text) => {
  const [, name, rest] = /^\/(\S+)\s*(.*)$/.exec(text);
  if (name === "permission") preset = rest;
  else if (name === "plan") plan = rest === "off" ? "off" : "on";
  return { kind: "command", execution: { commandId: "c", result: { kind: "success", text: "ok" } } };
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result: answer } = JSON.parse(line);
  if (!method) return waiting.get(id)?.(answer);
  const text = params?.contentBlocks?.[0]?.text;
  const reply = (value) => send({ id, result: value });
  const fail = (message) => send({ id, error: { code: -32000, message } });
  switch (method) {
    case "initialize": {
      const { provider, model, reasoningEffort } = params;
      if (model === "nope") return fail(`provider "${provider}" has no model "nope"`);
      started = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
      return reply({});
    }
    case "session/resume":
      if (params.sessionId === "gone") return fail('session "gone" not found');
      session = params.sessionId;
      preset = params.permissionMode;
      return reply({});
    case "session/query":
      session = params.sessionId;
      return reply(query(text));
    case "session/prompt":
      reply({ messageId: "m" });
      return void onPrompt(text);
    default:
      return fail(`unknown method ${method}`);
  }
});
process.stdin.on("end", () => process.exit(0));
