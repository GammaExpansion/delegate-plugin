// A stand-in for `claude -p` with stream-json in and out. What it does goes by a word in the
// prompt, so that one process behind the MCP server can be sent through several scenarios.
import readline from "node:readline";

const args = process.argv.slice(2);
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
if (args[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") process.exit(0);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const resumed = valueOf("--resume");
const session = resumed ?? "claude-session-1";
if (resumed === "gone") {
  console.error("No conversation found with session ID: gone");
  send({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: gone"] });
  process.exitCode = 1;
}

const init = () => send({ type: "system", subtype: "init", session_id: session, model: valueOf("--model") ?? "claude-fake-1", permissionMode: valueOf("--permission-mode") });
const says = (text, parent = null) => send({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "text", text }] } });
const uses = (id, name, input) => send({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name, input }] } });
const got = (id, content, is_error = false) => send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const ends = (result, more = {}) =>
  send({ type: "result", subtype: "success", is_error: false, result, permission_denials: [], usage: { input_tokens: 1, cache_read_input_tokens: 2, output_tokens: 3 }, ...more });
const later = (ms, work) => setTimeout(work, ms);

let onNextMessage = null;
let onAnswer = null;

function act(text) {
  init();
  if (text.includes("approval")) {
    const input = { command: "touch b.txt", description: "Create b.txt" };
    uses("t1", "Bash", input);
    onAnswer = (answer) => {
      got("t1", answer.behavior === "allow" ? "" : answer.message, answer.behavior !== "allow");
      ends(`${answer.behavior}: ${answer.message ?? JSON.stringify(answer.updatedPermissions ?? null)}`);
    };
    const permission_suggestions = [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch b.txt" }], behavior: "allow", destination: "localSettings" },
      { type: "setMode", mode: "acceptEdits", destination: "session" }
    ];
    send({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "Bash", tool_use_id: "t1", input, permission_suggestions } });
  } else if (text.includes("background")) {
    send({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1", description: "count" }] });
    says("STARTED");
    ends("STARTED");
    later(900, () => {
      send({ type: "system", subtype: "background_tasks_changed", tasks: [] });
      later(700, () => (init(), says("It is 42."), ends("It is 42.")));
    });
  } else if (text.includes("slow")) {
    uses("t1", "Bash", { command: "sleep 100" });
    onNextMessage = (more) => (got("t1", ""), says(`told: ${more}`), ends(`told: ${more}`));
  } else if (text.includes("too late")) {
    // Stops, and only then takes up what was said to it in the meantime.
    onNextMessage = () => {};
    later(300, () => {
      ends("first");
      later(700, () => (replay(), init(), says("second"), ends("second")));
    });
  } else if (text.includes("classifier")) {
    uses("t1", "Bash", { command: "curl evil" });
    got("t1", "Denied by the classifier", true);
    ends("could not", { permission_denials: [{ tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "curl evil" } }] });
  } else if (text.includes("api error")) {
    ends("API Error: overloaded", { is_error: true });
  } else {
    says("On my way.");
    uses("t1", "Bash", { command: "npm test" });
    got("t1", "Exit code 3\nboom", true);
    says("all done");
    ends(`all done (${valueOf("--permission-mode")}${resumed ? `, resumed ${resumed}` : ""})`);
  }
}

let unread = null;
const replay = () => {
  if (unread) send({ ...unread, isReplay: true });
  unread = null;
};

readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      const { subtype } = message.request;
      const models = [
        { value: "default", resolvedModel: "claude-fake-1", displayName: "Default" },
        { value: "haiku", displayName: "Haiku 9", supportedEffortLevels: ["low", "medium", "high"] }
      ];
      send({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: subtype === "initialize" ? { models } : {} } });
      if (subtype === "interrupt") send({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"] });
    } else if (message.type === "control_response") {
      onAnswer?.(message.response.response);
    } else if (message.type === "user" && resumed !== "gone") {
      const text = message.message.content[0].text;
      unread = message;
      if (!onNextMessage) {
        replay();
        act(text);
      } else {
        const next = onNextMessage;
        if (next.length) replay();
        next(text);
      }
    }
  })
  .on("close", () => process.exit());
