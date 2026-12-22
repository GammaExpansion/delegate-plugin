#!/usr/bin/env node
// A stand-in for `codex app-server`, for tests. It speaks just enough of the protocol to
// open a thread and play out one scripted turn, chosen by FAKE_CODEX_SCENARIO:
//
//   silent-end      a subagent works, the main thread gives its final answer, and the
//                   turn is never reported as finished
//   busy-subagent   the same, but the subagent is still at work when the final answer
//                   arrives and finishes a second later
//   normal          the turn is reported as finished right after the final answer
//   approval        Codex asks to run a command, and says in its answer what it was told,
//                   and any message it was sent with turn/steer while it waited after a no
//   steer           a command runs until a message comes with turn/steer, and the final
//                   answer repeats it; the turn is slow to be reported as finished
//   steer-late      turn/steer is refused, because the turn has just ended; the message
//                   then opens a second turn, whose answer repeats it
//   permissions     Codex asks for more permissions (item/permissions/requestApproval), and
//                   says in its answer what it was granted
//
// With FAKE_CODEX_RESUME_FAILS=1, thread/resume fails, as for a session that is gone.
// FAKE_CODEX_PROJECTS holds, as JSON, the projects project/list answers with; without it
// the request is refused, as by a Codex that has none.
//
// It also records the settings each thread was opened with, in FAKE_CODEX_RECORD if set.
import fs from "node:fs";
import readline from "node:readline";

const MAIN = "thread-main";
const SUB = "thread-sub";
const TURN = "turn-1";
const scenario = process.env.FAKE_CODEX_SCENARIO ?? "normal";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const APPROVAL_ID = 900;

function askApproval() {
  notify("item/started", { threadId: MAIN, turnId: TURN, item: { id: "x1", type: "commandExecution", command: "touch b.txt", status: "inProgress" } });
  send({ id: APPROVAL_ID, method: "item/commandExecution/requestApproval", params: { threadId: MAIN, turnId: TURN, itemId: "x1", command: "touch b.txt" } });
}

const steered = [];
let turns = 0;

const finalAnswer = (text) => notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: `f${text.length}`, type: "agentMessage", phase: "final_answer", text } });
const endTurn = () => notify("turn/completed", { threadId: MAIN, turn: { id: `turn-${turns}`, status: "completed" } });

async function afterApproval(decision) {
  // After a no, a message may follow with turn/steer: give it time to arrive.
  if (decision !== "accept") await later(200);
  const status = decision === "accept" ? "completed" : "declined";
  notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: "x1", type: "commandExecution", command: "touch b.txt", status, exitCode: decision === "accept" ? 0 : null } });
  const heard = steered.length ? ` · steered: ${steered.join(" | ")}` : "";
  notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: "m2", type: "agentMessage", phase: "final_answer", text: `the answer was ${decision}${heard}` } });
  notify("turn/completed", { threadId: MAIN, turn: { id: TURN, status: "completed" } });
}

const record = (entry) => {
  if (process.env.FAKE_CODEX_RECORD) fs.appendFileSync(process.env.FAKE_CODEX_RECORD, `${JSON.stringify(entry)}\n`);
};

const PERMISSIONS_ID = 901;

async function playTurn(input) {
  if (scenario === "approval") return askApproval();
  if (scenario === "talk") {
    const said = (id, text, more = {}) => notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id, type: "agentMessage", text, ...more } });
    const ran = (id) => {
      notify("item/started", { threadId: MAIN, turnId: TURN, item: { id, type: "commandExecution", command: "npm test", status: "inProgress" } });
      notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id, type: "commandExecution", command: "npm test", status: "completed", exitCode: 0 } });
    };
    said("t1", "I will run the tests.", { phase: "commentary" });
    ran("x1");
    said("t2", "Half way.\n\nOnce more.");
    ran("x2");
    said("t3", "All passed.");
    return endTurn();
  }
  if (scenario === "steer" || (scenario === "steer-late" && turns === 1)) {
    return notify("item/started", { threadId: MAIN, turnId: TURN, item: { id: "s1", type: "commandExecution", command: "npm test", status: "inProgress" } });
  }
  if (scenario === "steer-late") {
    finalAnswer(`second turn: ${input}`);
    return endTurn();
  }
  if (scenario === "permissions") {
    return send({
      id: PERMISSIONS_ID,
      method: "item/permissions/requestApproval",
      params: { threadId: MAIN, turnId: TURN, itemId: "p1", reason: "needs the device", permissions: { fileSystem: { write: ["/dev/bus/usb"] }, network: { enabled: true } } }
    });
  }
  notify("thread/started", { thread: { id: SUB, name: "explorer" } });
  notify("item/started", { threadId: MAIN, turnId: TURN, item: { id: "c1", type: "collabAgentToolCall", tool: "spawn_agent", status: "inProgress", receiverThreadIds: [SUB] } });
  notify("turn/started", { threadId: SUB, turn: { id: "turn-sub" } });
  notify("item/completed", { threadId: SUB, turnId: "turn-sub", item: { id: "m1", type: "agentMessage", text: "found it" } });
  notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: "c1", type: "collabAgentToolCall", tool: "spawn_agent", status: "completed", receiverThreadIds: [SUB] } });
  if (scenario !== "busy-subagent") notify("turn/completed", { threadId: SUB, turn: { id: "turn-sub", status: "completed" } });
  notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: "m2", type: "agentMessage", phase: "final_answer", text: "all done" } });
  if (scenario === "busy-subagent") {
    await later(1000);
    notify("turn/completed", { threadId: SUB, turn: { id: "turn-sub", status: "completed" } });
  }
  if (scenario === "normal") notify("turn/completed", { threadId: MAIN, turn: { id: TURN, status: "completed" } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  // A message with an id and no method is the client's reply to a request of ours.
  if (!message.method) {
    if (message.id === APPROVAL_ID) void afterApproval(message.result?.decision);
    if (message.id === PERMISSIONS_ID) {
      const granted = JSON.stringify(message.result);
      notify("item/completed", { threadId: MAIN, turnId: TURN, item: { id: "m3", type: "agentMessage", phase: "final_answer", text: `granted ${granted}` } });
      notify("turn/completed", { threadId: MAIN, turn: { id: TURN, status: "completed" } });
    }
    return;
  }
  switch (message.method) {
    case "thread/resume":
      if (process.env.FAKE_CODEX_RESUME_FAILS === "1") return send({ id: message.id, error: { code: -32600, message: "no rollout found for thread" } });
    // falls through
    case "thread/start":
      record({ method: message.method, sandbox: message.params.sandbox, approvalsReviewer: message.params.approvalsReviewer, projectId: message.params.projectId ?? null });
      return send({ id: message.id, result: { thread: { id: MAIN }, model: "fake-model", reasoningEffort: "xhigh" } });
    case "project/list":
      if (!process.env.FAKE_CODEX_PROJECTS) return send({ id: message.id, error: { code: -32601, message: "Method not found" } });
      return send({ id: message.id, result: { data: JSON.parse(process.env.FAKE_CODEX_PROJECTS), nextCursor: null } });
    case "turn/steer":
      if (scenario === "steer-late") {
        finalAnswer("first turn");
        endTurn();
        return send({ id: message.id, error: { code: -32600, message: "no active turn to steer" } });
      }
      steered.push(message.params.input?.[0]?.text ?? "");
      if (scenario === "steer") {
        // The final answer was on its way already; Codex takes the message in all the same.
        finalAnswer("not yet steered");
        send({ id: message.id, result: { turnId: TURN } });
        return void later(2000).then(() => {
          finalAnswer(`steered: ${steered.join(" | ")}`);
          endTurn();
        });
      }
      return send({ id: message.id, result: { turnId: TURN } });
    case "turn/start":
      turns += 1;
      send({ id: message.id, result: { turn: { id: `turn-${turns}` } } });
      return void playTurn(message.params.input?.[0]?.text ?? "");
    default:
      return send({ id: message.id, result: {} });
  }
});
process.stdin.on("end", () => process.exit(0));
