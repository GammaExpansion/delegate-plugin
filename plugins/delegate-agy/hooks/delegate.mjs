#!/usr/bin/env node
// The hooks that make the `codex` subagent a conversation with Codex.
//
// Antigravity has no hook that answers a model request in the model's place, so one short
// model call per turn is left; everything around it is done here:
//
//   the caller      PreToolUse    invoke_subagent / send_message to a delegate: checks the
//                                 first-line options, and has agy ask the user before Codex
//                                 gets more than read-only.
//                   PostToolUse   the same call once it ran: its result names the subagent's
//                                 conversation, and its arguments are the task. Both are kept.
//   the subagent    PreInvocation runs the turn on Codex before its model is called, however
//                                 long that takes, then tells the model that the report is ready.
//                   PreToolUse    the model's send_message: REPORT-READY is replaced by the
//                                 report, so no model copies it. Any other tool is refused.
//                   PreInvocation once more: the report is out, so the loop is ended.
//
// The turn itself is run by scripts/bridge.mjs, the same one the Claude Code plugin uses.
// It runs in a process group of its own and is held by a lease: agy kills a hook's whole
// group when the subagent is stopped, and the bridge then still interrupts Codex properly
// and closes the turn's record.
//
// What is kept, in the plugin's data folder:
//   delegates/<conversation>/delegate.json   { parent, sessionId }
//   delegates/<conversation>/inbox/*.json    what the caller sent and no turn has taken yet
//   delegates/<conversation>/report.txt      a report the model has still to hand over
//   launching/<root conversation>-<call>     an invoke_subagent call that has not returned yet
//   granted/<call>                           a call that asked for more, and was put to the user
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readPrompt } from "./options.mjs";

const AGENT = "codex";
const LEASE_SEC = Number(process.env.DELEGATE_LEASE_SEC) || 8;
const BRIDGE = fileURLToPath(new URL("../scripts/bridge.mjs", import.meta.url));
const DATA = process.env.PLUGIN_DATA || path.join(os.tmpdir(), "delegate-agy");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** An id as a file name: ids come from agy, but are never trusted to be a plain word. */
const safe = (id) => String(id ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
const dirOf = (conversation) => path.join(DATA, "delegates", safe(conversation));

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Written beside and renamed, so that a reader never sees half a file. */
function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(draft, typeof content === "string" ? content : JSON.stringify(content));
  fs.renameSync(draft, file);
}

const delegateOf = (conversation) => readJson(path.join(dirOf(conversation), "delegate.json"));
const saveDelegate = (conversation, record) => writeFile(path.join(dirOf(conversation), "delegate.json"), record);

function putInInbox(conversation, message) {
  const name = `${String(Date.now()).padStart(15, "0")}-${process.pid}.json`;
  writeFile(path.join(dirOf(conversation), "inbox", name), message);
}

function inboxOf(conversation) {
  const dir = path.join(dirOf(conversation), "inbox");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return names.map((name) => ({ file: path.join(dir, name), ...readJson(path.join(dir, name)) })).filter((message) => typeof message.text === "string");
}

const reportFile = (conversation) => path.join(dirOf(conversation), "report.txt");
const launchFile = (input) => path.join(DATA, "launching", `${safe(input.rootConversationId)}-${safe(input.toolCall?.id)}`);
const grantFile = (input) => path.join(DATA, "granted", safe(input.toolCall?.id));

/** The prompt a tool call carries to a delegate, or null when it is not such a call. */
function promptOf(call) {
  if (call?.name === "invoke_subagent" && call.args?.TypeName === AGENT) return String(call.args.Prompt ?? "");
  if (call?.name === "send_message" && delegateOf(call.args?.Recipient)) return String(call.args.Message ?? "");
  return null;
}

function preTool(input) {
  const own = delegateOf(input.conversationId);
  if (own) {
    // The subagent's own model. It has one thing to do, and only once there is a report.
    let report = null;
    try {
      report = fs.readFileSync(reportFile(input.conversationId), "utf8");
    } catch {
      report = null;
    }
    if (input.toolCall?.name !== "send_message" || report === null) return { decision: "deny", reason: "This subagent only hands over a delegate's report." };
    fs.rmSync(reportFile(input.conversationId), { force: true });
    return { decision: "allow", overwrite: { Recipient: own.parent, Message: report } };
  }

  const prompt = promptOf(input.toolCall);
  if (prompt === null) return {};
  const asked = readPrompt(prompt);
  if (asked.error) return { decision: "deny", reason: `[delegate] ${asked.error}` };
  if (input.toolCall.name === "invoke_subagent") writeFile(launchFile(input), "");
  if (!asked.wider) return {};
  writeFile(grantFile(input), "");
  return {
    decision: "force_ask",
    reason: `Codex would run with ${asked.permission}${asked.sandbox ? `, sandbox ${asked.sandbox}` : ""} for this turn, instead of read-only.`
  };
}

function postTool(input) {
  const { toolCall, error, result } = input;
  const prompt = promptOf(toolCall);
  if (prompt === null || delegateOf(input.conversationId)) return {};
  // Hooks fail open: a call whose PreToolUse hook did not run was never put to the user, so
  // it gets no more than read-only, whatever its first line says.
  const granted = fs.existsSync(grantFile(input));
  fs.rmSync(grantFile(input), { force: true });
  const target = toolCall.name === "send_message" ? toolCall.args.Recipient : /"conversationId":\s*"([^"]+)"/.exec(String(result ?? ""))?.[1];
  if (!error && target) {
    if (toolCall.name === "invoke_subagent") saveDelegate(target, { parent: input.conversationId, sessionId: null });
    putInInbox(target, { text: prompt, granted });
  }
  if (toolCall.name === "invoke_subagent") fs.rmSync(launchFile(input), { force: true });
  return {};
}

/**
 * The delegate a subagent's first model call belongs to. That call can come before the
 * caller's PostToolUse hook has written it down, so while a launch is under way in this
 * conversation it is waited for; any other subagent goes on at once.
 */
async function findDelegate(input) {
  const dir = path.join(DATA, "launching");
  const launching = () => {
    try {
      return fs.readdirSync(dir).some((name) => name.startsWith(`${safe(input.rootConversationId)}-`));
    } catch {
      return false;
    }
  };
  for (let waited = 0; !delegateOf(input.conversationId) && launching(); waited += 100) {
    if (waited >= 5000) {
      // A launch the user turned down never gets to PostToolUse. Its mark must not hold up
      // every other subagent's calls from here on.
      for (const name of fs.readdirSync(dir)) if (name.startsWith(`${safe(input.rootConversationId)}-`)) fs.rmSync(path.join(dir, name), { force: true });
      break;
    }
    await sleep(100);
  }
  return delegateOf(input.conversationId);
}

/** Runs one turn on Codex and returns { report, sessionId }. Messages that arrive meanwhile are passed on. */
function runTurn(input, delegate, first) {
  const conversation = input.conversationId;
  const asked = readPrompt(first.map((message) => message.text).join("\n\n"));
  if (asked.error) return Promise.resolve({ report: `[delegate] Codex Agent · failed\n\nerror: ${asked.error}`, sessionId: delegate.sessionId });
  const capped = asked.wider && !first[0].granted;
  const request = {
    backend: "codex",
    cwd: input.cwd,
    prompt: asked.task,
    permission: capped ? "read-only" : asked.permission,
    sandbox: capped ? null : asked.sandbox,
    approvals: "decline",
    model: asked.model,
    effort: asked.effort,
    resumeSessionId: delegate.sessionId ?? asked.resume,
    leaseSec: LEASE_SEC
  };

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BRIDGE, "run"], {
      cwd: input.cwd,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, DELEGATE_STATE_DIR: path.join(DATA, "turns") }
    });
    let ready = null;
    let sessionId = delegate.sessionId;
    let settled = false;
    let sent = 0;
    const passedOn = new Map();
    const control = (name, content) => {
      try {
        writeFile(path.join(ready.controlDir, name), { token: ready.token, ...content });
      } catch {
        // The turn has just ended and taken its directory with it.
      }
    };
    const finish = (report) => {
      if (settled) return;
      settled = true;
      clearInterval(follow);
      resolve({ report: capped ? `${report}\n\nnote: more than read-only was asked for, but the user was not asked, so the turn ran read-only.` : report, sessionId });
    };
    const follow = setInterval(() => {
      if (!ready || settled) return;
      control("alive", {});
      for (const message of inboxOf(conversation)) {
        if ([...passedOn.values()].includes(message.file)) continue;
        const { task } = readPrompt(message.text);
        passedOn.set(++sent, message.file);
        control(`message-${sent}.json`, { text: task ?? message.text });
      }
    }, 1000);
    process.on("SIGTERM", () => ready && control("cancel", {}));

    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "ready") ready = event;
        else if (event.type === "told" && passedOn.has(event.id)) fs.rmSync(passedOn.get(event.id), { force: true });
        else if (event.type === "event" && event.event.type === "session") {
          // Kept at once, so that a turn that is stopped can be gone on with.
          sessionId = event.event.sessionId;
          saveDelegate(conversation, { ...delegate, sessionId });
        } else if (event.type === "result") finish(event.report);
        else if (event.type === "error") finish(`[delegate] Codex Agent · failed\n\nerror: ${event.message}`);
      }
    });
    child.on("error", (error) => finish(`[delegate] Codex Agent · failed\n\nerror: ${error.message}`));
    child.on("close", () => finish("[delegate] Codex Agent · failed\n\nerror: the turn's process ended without a result."));
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(request));
  });
}

/** The bridge words a declined step for Claude Code's modes; here it is the first line that decides. */
const forAgy = (report) =>
  report.replace(/^note: this conversation is in .*$/m, "note: nobody is asked while Codex works, so these were declined. With --permission approve-for-me on the first line of a follow-up, Codex may do them once the user has allowed that turn.");

async function preInvocation(input) {
  if (!input.rootConversationId || input.conversationId === input.rootConversationId) return {};
  const delegate = await findDelegate(input);
  if (!delegate) return {};
  const tell = (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
  const notice = tell(`The report is ready. Call send_message with Recipient ${delegate.parent} and Message REPORT-READY.`);
  if (fs.existsSync(reportFile(input.conversationId))) return notice;
  const messages = inboxOf(input.conversationId);
  // Nothing new to do: the report is out, or what woke the subagent went into the last turn.
  if (!messages.length) return { terminationBehavior: "terminate" };
  for (const message of messages) fs.rmSync(message.file, { force: true });
  const { report, sessionId } = await runTurn(input, delegate, messages);
  saveDelegate(input.conversationId, { ...delegate, sessionId });
  writeFile(reportFile(input.conversationId), forAgy(report));
  return notice;
}

/** A model that ends its turn with the report still here is sent back for it, a few times at most (agy's own limit). */
function stop(input) {
  if (!delegateOf(input.conversationId) || !fs.existsSync(reportFile(input.conversationId))) return {};
  if (input.terminationReason === "USER_CANCELED" || input.terminationReason === "ERROR") return {};
  return { decision: "continue", reason: "The report has not been handed over. Call send_message with the Message REPORT-READY." };
}

const HOOKS = { "pre-tool": preTool, "post-tool": postTool, "pre-invocation": preInvocation, stop };

const output = await HOOKS[process.argv[2]](JSON.parse(fs.readFileSync(0, "utf8")));
process.stdout.write(JSON.stringify(output), () => process.exit(0));
