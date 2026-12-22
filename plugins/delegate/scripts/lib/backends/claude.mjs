// Claude Code backend: drives `claude -p` with its stream-json messages on stdin and stdout.
//
// Permissions: a turn runs under one of Claude Code's own permission modes (PERMISSIONS). A
// request that the mode does not settle reaches this client as a `can_use_tool` request and
// goes to `onApproval`; without it, or without a choice, it is declined, and Claude is told.
//
// A turn is not over with the first `result` message. Claude Code sends one each time Claude
// stops, and goes on by itself when a subagent or a command it left in the background is
// done, or when something was said to it too late for the turn it was in. So stdin stays
// open, which is also the way answers to its requests go, until nothing of that is left.
import { randomUUID } from "node:crypto";

import { execCommandSync } from "../command.mjs";
import { afterAbort, CANCEL_GRACE_MS } from "../abort.mjs";
import { StdioJsonClient } from "../rpc.mjs";
import { clipHead, clipTail, oneLine } from "../text.mjs";
import { pickPermission, pickSandbox } from "./shared.mjs";

// Claude Code's own permission modes, under the names its interface shows.
//   - default            Reads, searches, and commands that only read. It asks before the rest.
//   - accept-edits       Edits files in the working directory too. It asks before other commands.
//   - auto               Edits and runs commands; its own classifier declines what is risky.
//   - bypass-permissions Everything, without asking.
const PERMISSIONS = {
  default: { mode: "default" },
  "accept-edits": { mode: "acceptEdits" },
  auto: { mode: "auto" },
  "bypass-permissions": { mode: "bypassPermissions" }
};

function settingsFor({ permission, sandbox }) {
  const name = pickPermission(claudeBackend, permission);
  if (pickSandbox(sandbox) !== null) {
    throw new Error("Claude Code's sandbox is set in its own settings, so --sandbox cannot be used with it.");
  }
  return { permission: name, sandbox: null, settings: PERMISSIONS[name] };
}

/** How long a turn waits for what Claude left running in the background, once Claude has stopped. */
const backgroundWaitMs = () => (Number(process.env.DELEGATE_CLAUDE_BACKGROUND_WAIT_SEC) || 1800) * 1000;

// Tools that put a question or a plan to a person in Claude Code's interface. Nobody is there:
// a delegate asks in its answer, and the conversation goes on from that.
const NOT_FOR_A_DELEGATE = ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"];

// After a result with nothing left to do, Claude may still be about to go on: a subagent ended
// in the same moment, or something was said to it. It starts again at once when it does.
const QUIET_MS = 500;
const UNREAD_MS = 10_000;

const COMMON_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];

/** What Claude does with a tool, as an action's kind and title. */
function describeTool(name, input = {}) {
  switch (name) {
    case "Bash":
    case "PowerShell":
      return { kind: "command", title: input.command ?? name };
    case "Edit":
    case "Write":
      return { kind: "edit", title: input.file_path ?? name };
    case "NotebookEdit":
      return { kind: "edit", title: input.notebook_path ?? name };
    case "Read":
      return { kind: "read", title: input.file_path ?? name };
    case "Glob":
    case "Grep":
      return { kind: "search", title: [input.pattern, input.path].filter(Boolean).join(" in ") || name };
    case "WebSearch":
      return { kind: "search", title: input.query ?? name };
    case "WebFetch":
      return { kind: "fetch", title: input.url ?? name };
    case "Agent":
    case "Task":
      return { kind: "subagent", title: input.description ?? name };
    default:
      return { kind: "tool", title: Object.keys(input).length ? `${name} ${oneLine(JSON.stringify(input), 200)}` : name };
  }
}

/** The text of a tool's result, which is a string or a list of content blocks. */
const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).filter((block) => block?.type === "text").map((block) => block.text).join("\n");

const CHOICES = [
  { id: "decline", label: "No, continue without it", allow: false },
  { id: "accept", label: "Yes, just this once", allow: true },
  { id: "acceptForSession", label: "Yes, and don't ask again in this turn", allow: true },
  { id: "cancel", label: "No, and stop Claude", allow: false, stop: true }
];

/** The rules Claude Code suggests for "don't ask again", kept to this process: nothing is saved in the user's settings. */
const rulesOf = (request) =>
  (request.permission_suggestions ?? []).filter((update) => update?.type === "addRules").map((update) => ({ ...update, destination: "session" }));

/** @returns {import("./index.mjs").ApprovalRequest} */
function approvalRequest(request, cwd) {
  const { kind, title } = describeTool(request.tool_name, request.input);
  return {
    kind,
    title,
    cwd: kind === "command" ? cwd : null,
    reason: request.decision_reason ?? (kind === "command" ? request.input?.description : null) ?? null,
    choices: rulesOf(request).length ? CHOICES : CHOICES.filter((choice) => choice.id !== "acceptForSession")
  };
}

function toClaudeUsage(usage) {
  if (!usage) return null;
  const inputTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  const outputTokens = usage.output_tokens ?? 0;
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

const userMessage = (text, uuid = randomUUID()) => ({ type: "user", uuid, message: { role: "user", content: [{ type: "text", text }] } });

export const claudeBackend = {
  name: "claude",
  label: "Claude",
  agentName: "Claude Agent",
  permissions: PERMISSIONS,
  defaultPermission: "default",
  settingsFor,

  async check() {
    const info = { installed: false, version: null, auth: "unknown", hint: null };
    try {
      info.version = execCommandSync("claude", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      info.installed = true;
    } catch {
      info.hint = "Install with `npm install -g @anthropic-ai/claude-code`.";
      return info;
    }
    try {
      // Exit code only: the output names the account.
      execCommandSync("claude", ["auth", "status"], { stdio: "ignore", timeout: 15_000 });
      info.auth = "ok";
    } catch {
      info.auth = "missing";
      info.hint = "Run `claude` once in a terminal and sign in, or set ANTHROPIC_API_KEY.";
    }
    return info;
  },

  /**
   * Claude Code names its models in its answer to `initialize`, which calls no model.
   * @returns {Promise<import("./index.mjs").ModelList>}
   */
  async listModels({ cwd }) {
    const client = new StdioJsonClient({ command: "claude", args: COMMON_ARGS, cwd });
    const answered = new Promise((resolve, reject) => {
      client.onMessage = (message) => {
        if (message.type !== "control_response") return;
        if (message.response?.subtype === "success") resolve(message.response.response ?? {});
        else reject(new Error(message.response?.error ?? "Claude Code refused to initialize."));
      };
      setTimeout(() => reject(new Error("Claude Code did not answer in 30 seconds.")), 30_000).unref();
    });
    client.start();
    try {
      client.send({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });
      const { models = [] } = await Promise.race([answered, client.failure]);
      const standard = models.find((model) => model.value === "default");
      return {
        models: models
          .filter((model) => model.value !== "default")
          .map((model) => ({ id: model.value, name: model.displayName ?? "", efforts: model.supportedEffortLevels ?? [] })),
        defaultModel: null,
        defaultEffort: null,
        note: standard?.resolvedModel ? `Left out, Claude Code uses ${standard.resolvedModel}. A full model id is accepted too.` : null
      };
    } finally {
      await client.close();
    }
  },

  /**
   * @param {import("./index.mjs").RunOptions} options
   * @returns {Promise<import("./index.mjs").RunResult>}
   */
  async run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval, onListening }) {
    const { settings } = settingsFor({ permission, sandbox });
    const args = [
      ...COMMON_ARGS,
      "--replay-user-messages",
      "--permission-prompt-tool",
      "stdio",
      "--permission-mode",
      settings.mode,
      "--disallowedTools",
      NOT_FOR_A_DELEGATE.join(","),
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      ...(resumeSessionId ? ["--resume", resumeSessionId] : [])
    ];
    const client = new StdioJsonClient({ command: "claude", args, cwd, traceFile });

    const actions = [];
    const answers = [];
    const notes = [];
    // Tool calls that have started, by id: what each does, until its result is in.
    const open = new Map();
    const declined = new Set();
    // What was said to Claude and has not been taken up yet, by id.
    const unread = new Set();
    let background = [];
    let sessionId = null;
    let usedModel = model ?? null;
    let usage = null;
    let error = null;
    let cancelled = false;
    let closing = false;
    // The last thing Claude said. It was said on the way if Claude goes on; at a result it is the answer.
    let held = null;
    let stopGrace = () => {};
    // Whether Claude has stopped, and the turn waits to see if it goes on by itself.
    let stopped = false;
    let endTimer = null;

    let finish = () => {};
    const finished = new Promise((resolve) => (finish = resolve));

    const release = () => {
      if (held !== null) onEvent({ type: "message", text: held });
      held = null;
    };

    const onAssistant = (message) => {
      const nested = Boolean(message.parent_tool_use_id);
      for (const block of message.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          if (nested) onEvent({ type: "progress", text: `subagent: ${clipHead(block.text, 600)}` });
          else {
            release();
            held = block.text.trim();
          }
        } else if (block.type === "thinking" && block.thinking?.trim() && !nested) {
          onEvent({ type: "progress", text: `thinking: ${clipHead(block.thinking, 1200)}` });
        } else if (block.type === "tool_use") {
          const does = describeTool(block.name, block.input);
          open.set(block.id, { ...does, nested });
          if (!nested) release();
          const starting = does.kind === "command" ? "running command" : does.kind === "subagent" ? "starting subagent" : does.kind;
          onEvent({ type: "progress", text: `${nested ? "subagent: " : ""}${starting}: ${oneLine(does.title)}` });
        }
      }
    };

    const onToolResult = (block) => {
      const call = open.get(block.tool_use_id);
      if (!call) return;
      open.delete(block.tool_use_id);
      const output = textOf(block.content);
      const refused = declined.has(block.tool_use_id);
      const action = { kind: call.kind, title: call.title, status: refused ? "declined" : block.is_error ? "failed" : "completed" };
      if (call.kind === "command" && !refused) {
        const exit = block.is_error ? /^Exit code (\d+)/.exec(output) : null;
        if (exit) action.status = "completed";
        if (exit || !block.is_error) action.exitCode = exit ? Number(exit[1]) : 0;
      }
      // What a subagent of Claude's does is progress, unless it was not allowed to.
      if (!call.nested || refused) actions.push(action);
      onEvent({ type: "action", action: call.nested ? { ...action, title: `(subagent) ${action.title}` } : action, output: call.kind === "command" ? clipTail(output) : "" });
    };

    const end = () => {
      clearTimeout(endTimer);
      closing = true;
      finish();
    };
    const endIn = (ms, then = end) => {
      clearTimeout(endTimer);
      endTimer = setTimeout(then, ms);
    };
    const goesOn = () => {
      stopped = false;
      clearTimeout(endTimer);
    };
    const leftRunning = () => background.map((task) => oneLine(task.description ?? task.task_id, 80)).join("; ");

    /** Claude has stopped: ends the turn, once it is clear that it does not go on by itself. */
    const settle = () => {
      if (closing) return;
      if (cancelled || error) return end();
      stopped = true;
      if (!background.length) return endIn(unread.size ? UNREAD_MS : QUIET_MS);
      onEvent({ type: "note", text: `waiting for what Claude left running: ${leftRunning()}` });
      endIn(backgroundWaitMs(), () => {
        notes.push(`Claude left this running, and the turn did not wait for it any longer: ${leftRunning()}`);
        end();
      });
    };

    const onResult = (result) => {
      // Claude Code marks what its own classifier declined only here.
      for (const denial of result.permission_denials ?? []) {
        if (declined.has(denial.tool_use_id)) continue;
        declined.add(denial.tool_use_id);
        const { kind, title } = describeTool(denial.tool_name, denial.tool_input);
        const known = actions.find((action) => action.kind === kind && action.title === title && action.status === "failed");
        if (known) known.status = "declined";
        else actions.push({ kind, title, status: "declined" });
      }
      const seen = toClaudeUsage(result.usage);
      if (seen) {
        usage = usage
          ? { inputTokens: usage.inputTokens + seen.inputTokens, outputTokens: usage.outputTokens + seen.outputTokens, totalTokens: usage.totalTokens + seen.totalTokens }
          : seen;
      }
      if (result.is_error || result.subtype !== "success") {
        error = (result.errors ?? []).join("\n") || result.result || `Claude Code ended the turn with ${result.subtype}.`;
      } else {
        const text = result.result?.trim() || held || "";
        if (text) answers.push(text);
      }
      held = null;
      settle();
    };

    const answerRequest = async (id, request) => {
      const reply = (response) => client.send({ type: "control_response", response: { subtype: "success", request_id: id, response } });
      if (request.subtype !== "can_use_tool") {
        client.send({ type: "control_response", response: { subtype: "error", request_id: id, error: `The delegate plugin has no answer to ${request.subtype}.` } });
        return;
      }
      const ask = approvalRequest(request, cwd);
      const answer = onApproval && !signal?.aborted ? await onApproval(ask) : null;
      const choice = typeof answer === "string" ? ask.choices.find((option) => option.id === answer) : null;
      if (choice?.allow) {
        const updates = choice.id === "acceptForSession" ? { updatedPermissions: rulesOf(request) } : {};
        reply({ behavior: "allow", updatedInput: request.input, ...updates });
        return;
      }
      if (request.tool_use_id) declined.add(request.tool_use_id);
      const words = answer && typeof answer === "object" && typeof answer.text === "string" ? answer.text.trim() : "";
      const why = words
        ? `The user did not allow this, and wrote:\n\n${words}`
        : onApproval
          ? "This was not allowed. Do not try to reach the same result another way. Go on with what you can do without it, and say in your answer what was left undone."
          : "Nobody can be asked about this here, so it was declined. Do not try to reach the same result another way. Go on with what you can do without it, and say in your answer what was left undone.";
      reply({ behavior: "deny", message: why, ...(choice?.stop ? { interrupt: true } : {}) });
      if (choice?.stop) cancelled = true;
    };

    client.onMessage = (message) => {
      switch (message.type) {
        case "system":
          if (message.subtype === "init") {
            goesOn();
            usedModel = message.model ?? usedModel;
            if (sessionId === null) {
              sessionId = message.session_id;
              onEvent({ type: "session", sessionId, model: usedModel, effort: effort ?? null });
            }
          } else if (message.subtype === "background_tasks_changed") {
            background = message.tasks ?? [];
            // The last of them ended while the turn waited for it: Claude goes on with it, as a rule.
            if (stopped && !background.length) endIn(UNREAD_MS);
          }
          return;
        case "assistant":
          return onAssistant(message);
        case "user": {
          if (message.isReplay) {
            unread.delete(message.uuid);
            return;
          }
          const content = message.message?.content;
          if (Array.isArray(content)) for (const block of content) if (block?.type === "tool_result") onToolResult(block);
          return;
        }
        case "result":
          return onResult(message);
        case "control_request":
          void answerRequest(message.request_id, message.request ?? {});
          return;
        default:
      }
    };

    const say = async (text) => {
      if (cancelled || closing || client.exitError) return false;
      const message = userMessage(text);
      unread.add(message.uuid);
      if (stopped) endIn(UNREAD_MS);
      client.send(message);
      return true;
    };

    const interrupt = () => {
      cancelled = true;
      client.send({ type: "control_request", request_id: "interrupt", request: { subtype: "interrupt" } });
    };

    client.start();
    try {
      if (signal?.aborted) return { status: "cancelled", sessionId: resumeSessionId ?? null, model: usedModel, text: "", actions, usage, error: null };
      signal?.addEventListener("abort", interrupt, { once: true });
      stopGrace = afterAbort(signal, CANCEL_GRACE_MS, () => finish());
      client.send({ type: "control_request", request_id: "initialize", request: { subtype: "initialize" } });
      client.send(userMessage(prompt));
      onListening?.(say);
      await Promise.race([
        finished,
        client.failure.catch((failure) => {
          // A result that came first says better what went wrong than the exit after it.
          if (!closing) throw failure;
        })
      ]);

      if (resumeSessionId && error && sessionId === null) {
        error = `Claude Code could not resume session ${resumeSessionId}: ${error}. The turn was not run, and no new session was started in its place. A Claude session belongs to the directory it was started in.`;
      }
      const status = cancelled ? "cancelled" : error ? "failed" : "completed";
      // A stopped turn's last words were said on the way: they are in its log, and are not an answer.
      if (status !== "completed") release();
      return {
        status,
        sessionId: sessionId ?? resumeSessionId ?? null,
        model: usedModel,
        text: answers.join("\n\n"),
        ending: answers.at(-1) ?? "",
        actions,
        usage,
        error: status === "failed" ? error : null,
        notes
      };
    } finally {
      stopGrace();
      clearTimeout(endTimer);
      signal?.removeEventListener("abort", interrupt);
      await client.close();
    }
  }
};
