// Grok backend: drives `grok agent stdio` (Agent Client Protocol over stdio, with xAI's own
// additions, whose methods start with `_x.ai/`).
//
// Permissions: a turn runs under one of Grok's own permission modes (see PERMISSIONS).
// What Grok asks about goes to `onApproval` with Grok's own options to choose from; without
// it, or without a choice, it is declined and listed in the result.
import { afterAbort, CANCEL_GRACE_MS } from "../abort.mjs";
import { execCommandSync } from "../command.mjs";
import { StdioRpcClient, notImplemented } from "../rpc.mjs";
import { clipHead, clipTail, oneLine } from "../text.mjs";
import { choicesOf, toolText } from "./acp.mjs";
import { CLIENT_INFO, addUsage, pickPermission, pickSandbox, refuseUnknownRequest, toUsage } from "./shared.mjs";

// Grok's own permission modes, under the names it uses for them, and how each is asked for.
//   - plan           -> it researches and writes a plan into its own data directory. Edits
//                       in the workspace are refused, and it asks before commands.
//   - default        -> it asks before every edit and every command that is not plainly
//                       read-only.
//   - accept-edits   -> it edits and deletes files in the workspace without asking, except
//                       protected ones such as Git hooks, and asks before commands.
//   - auto           -> Auto-review: a reviewer of Grok's own lets commands and edits through,
//                       and Grok asks about what it does not let through.
//   - always-approve -> its permission checks are off. Only rules the user wrote for Grok
//                       themselves, such as an `ask` rule, still lead to a question.
// `--sandbox enabled|disabled` is passed on as Grok's own flag. Without it Grok goes by the
// user's settings, which have no sandbox unless they set one up.
const PERMISSIONS = {
  plan: { mode: "plan" },
  default: {},
  "accept-edits": { args: ["--permission-mode", "acceptEdits"] },
  auto: { meta: { autoMode: true } },
  "always-approve": { meta: { yoloMode: true } }
};

function settingsFor({ permission, sandbox }) {
  const name = pickPermission(grokBackend, permission);
  const choice = pickSandbox(sandbox);
  const { mode = "default", args = [], meta = {} } = PERMISSIONS[name];
  return {
    permission: name,
    sandbox: choice,
    settings: {
      mode,
      args: [...args, ...(choice ? ["--sandbox", choice] : [])],
      // Both are always said: left out, a session starts in the mode the user has set for
      // their own Grok, and that may be always-approve.
      meta: { yoloMode: false, autoMode: false, ...meta }
    }
  };
}

// What Grok is told when a request of its is declined. It takes the text as the outcome of
// the call and goes on; a refusal without any ends its turn.
const DECLINED = "This was declined, and nobody can approve it now. Do not ask for it again: finish what you can without it, then say plainly what you could not do and what it would have needed.";
const relayWords = (words) => `The user did not allow this, and wrote:\n\n${words}`;

const FINISHED = new Set(["completed", "failed"]);
const FLUSH_INTERVAL_MS = 4000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Grok can end its turn with a command or a subagent of its own still at work. It is woken
// when that ends, and takes another turn by itself. A message that comes just after the end
// of a turn starts one as well. So a delegate's turn is over when Grok runs nothing any more
// (`_x.ai/queue/changed` says what it runs) and nothing is left that could wake it.
const TICK_MS = 100;
/** How long Grok must have been quiet after such a further turn. */
const SETTLE_MS = 1000;
/** At most this long in all after the first turn has ended. */
const BACKGROUND_MAX_MS = 2 * 60 * 60 * 1000;
/**
 * How long a command may go on after Grok's latest turn has ended: 10 minutes, as in Grok's
 * own headless mode. Grok does not say which commands are servers, meant to run for good.
 */
const backgroundWaitMs = () => {
  const seconds = Number(process.env.DELEGATE_GROK_BACKGROUND_WAIT_SEC);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 10 * 60) * 1000;
};

/** An error from Grok in full: its message is often a bare "Invalid params". */
function explain(error) {
  const detail = typeof error?.data === "string" ? error.data : error?.data?.message ?? error?.data?.detail;
  const message = String(error?.message ?? error);
  return detail && !message.includes(detail) ? `${message.replace(/\.$/, "")}: ${detail}` : message;
}

const NOT_SIGNED_IN = "Run `grok` once in a terminal and sign in, or set XAI_API_KEY.";

/** Introduces the plugin to a Grok that has just been started. */
const handshake = (client) =>
  client.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: CLIENT_INFO
  });

async function openSession(client, params) {
  try {
    return await client.request("session/new", params);
  } catch (error) {
    throw new Error(/authentication required/i.test(error?.message) ? `Grok is not signed in. ${NOT_SIGNED_IN}` : `Grok could not open a session: ${explain(error)}`);
  }
}

/** Grok says which efforts a model has only once a session is open. One left unused is not kept. */
async function fetchModels(cwd) {
  const client = new StdioRpcClient({ command: "grok", args: ["agent", "stdio"], cwd, includeJsonRpcField: true }).start();
  try {
    await handshake(client);
    const { availableModels = [], currentModelId = null } = (await openSession(client, { cwd, mcpServers: [] }))?.models ?? {};
    if (!availableModels.length) throw new Error("Grok listed no models.");
    return { models: availableModels, current: currentModelId };
  } finally {
    await client.close();
  }
}

const optionValue = (options, id) => (options ?? []).find((option) => option?.id === id)?.currentValue ?? null;

/** A plan without the block of settings Grok puts in front of it. */
const planText = (content) => String(content ?? "").replace(/^---\n[\s\S]*?\n---\n/, "").trim();

/** What a call is shown as: a command or an edited file as it is, and anything else by Grok's own title. */
function titleOf(update, previous) {
  const input = update.rawInput ?? {};
  if (typeof input.command === "string" && input.command) return input.command;
  if (typeof input.file_path === "string" && input.file_path) return input.file_path;
  if (input.variant === "Task") return `subagent: ${update.title ?? input.description ?? ""}`;
  return previous?.titled ? previous.title : update.title || previous?.title || "tool call";
}

/** What a yes for good is called: how far it goes is Grok's to say, and differs by kind. */
const alwaysLabel = (kind) =>
  kind === "execute" ? "Yes, and always allow this command here" : kind === "edit" ? "Yes, and allow all edits in this folder" : "Yes, and don't ask again for this";

export const grokBackend = {
  name: "grok",
  label: "Grok",
  agentName: "Grok Agent",
  permissions: PERMISSIONS,
  defaultPermission: "default",
  settingsFor,

  async check() {
    const info = { installed: false, version: null, auth: "unknown", hint: null };
    try {
      info.version = execCommandSync("grok", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      info.installed = true;
    } catch {
      info.hint = "Install Grok Build so that `grok` is on PATH.";
      return info;
    }
    try {
      await fetchModels(process.cwd());
      info.auth = "ok";
    } catch (error) {
      if (/not signed in/.test(error.message)) {
        info.auth = "missing";
        info.hint = NOT_SIGNED_IN;
      } else {
        info.hint = `Could not confirm the login (${error.message}).`;
      }
    }
    return info;
  },

  /** @returns {Promise<import("./index.mjs").ModelList>} */
  async listModels({ cwd }) {
    const { models, current } = await fetchModels(cwd);
    return {
      models: models.map(({ modelId, name, _meta }) => ({
        id: modelId,
        name: name ?? modelId,
        efforts: _meta?.supportsReasoningEffort ? (_meta.reasoningEfforts ?? []).map((effort) => effort?.id).filter(Boolean) : []
      })),
      defaultModel: current,
      defaultEffort: models.find((model) => model.modelId === current)?._meta?.reasoningEffort ?? null,
      note: null
    };
  },

  /**
   * @param {import("./index.mjs").RunOptions} options
   * @returns {Promise<import("./index.mjs").RunResult>}
   */
  async run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval, onListening }) {
    const { permission: permissionName, settings } = settingsFor({ permission, sandbox });
    const client = new StdioRpcClient({
      command: "grok",
      args: [...settings.args, "agent", "stdio"],
      cwd,
      includeJsonRpcField: true,
      traceFile
    }).start();
    const tools = new Map();
    const actionsList = () => [...tools.values()].map(({ titled: _titled, ...action }) => action);
    let sessionId = null;
    let cancelled = false;
    let closed = false;
    let stopGrace = () => {};
    let usage = null;
    let plan = "";

    // What Grok is running, and since when it has run nothing.
    let running = null;
    let idleSince = Date.now();
    let lastActivityAt = Date.now();
    /** Commands and subagents that go on by themselves, by id, and what each is shown as. */
    const background = new Map();
    /** How Grok's latest turn ended, by its own account. */
    let ended = null;

    // Grok streams its text in small chunks. Thinking is reported in readable pieces, every
    // few seconds. What it says is reported a stretch at a time, once it goes on to something
    // else: the stretch still open at the end of the turn is its answer.
    let text = "";
    const pending = { message: "", thinking: "" };
    let newStretch = false;
    // Set when Grok is told something: the model step that takes it in is a new stretch.
    let told = false;
    let writingShown = false;
    const flush = (kind) => {
      const value = pending[kind].trim();
      pending[kind] = "";
      if (kind === "message") writingShown = false;
      if (value) onEvent(kind === "message" ? { type: "message", text: value } : { type: "progress", text: `thinking: ${clipHead(value)}` });
    };
    const flushTimer = setInterval(() => {
      flush("thinking");
      if (!pending.message.trim() || writingShown) return;
      writingShown = true;
      onEvent({ type: "progress", text: "writing a message" });
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref();

    const onText = (chunk) => {
      flush("thinking");
      if (newStretch && text.trim()) {
        chunk = chunk.replace(/^\s+/, "");
        if (!chunk) return;
        flush("message");
        text = `${text.trimEnd()}\n\n`;
      }
      newStretch = false;
      text += chunk;
      pending.message += chunk;
    };

    const onTool = (update) => {
      const previous = tools.get(update.toolCallId);
      const action = {
        ...previous,
        kind: update.kind ?? previous?.kind ?? "tool",
        title: titleOf(update, previous),
        // A command that went to the background is "completed" for Grok as soon as it runs.
        status: background.has(update.toolCallId) ? "in_progress" : update.status ?? previous?.status,
        titled: previous?.titled || Boolean(update.kind && update.title)
      };
      newStretch = true;
      const over = FINISHED.has(action.status) && previous?.status !== action.status;
      const exitCode = update.rawOutput?.exit_code;
      if (over && action.kind === "execute" && Number.isFinite(exitCode)) action.exitCode = exitCode;
      tools.set(update.toolCallId, action);
      // The first word of a call gives only the tool's name; the next one says what it does.
      if (action.titled && !previous?.titled) {
        flush("thinking");
        flush("message");
        onEvent({ type: "progress", text: `starting ${action.kind}: ${oneLine(action.title)}` });
      }
      if (over) {
        const { titled: _titled, ...shown } = action;
        onEvent({ type: "action", action: shown, output: clipTail(toolText(update)) });
      }
    };

    const onSessionUpdate = (update) => {
      if (cancelled) return;
      switch (update.sessionUpdate) {
        case "agent_message_chunk":
          if (update.content?.type === "text") onText(update.content.text);
          return;
        case "agent_thought_chunk":
          if (update.content?.type !== "text") return;
          flush("message");
          newStretch = true;
          pending.thinking += update.content.text;
          return;
        case "available_commands_update":
          // Sent before each model step, and so the first sign of the one after a message.
          if (told) newStretch = true;
          told = false;
          return;
        case "tool_call":
        case "tool_call_update":
          return onTool(update);
        default:
      }
    };

    const onTaskEnd = (task) => {
      background.delete(task.task_id);
      const action = tools.get(task.task_id);
      if (!action) return;
      const done = { ...action, status: "completed", ...(Number.isFinite(task.exit_code) ? { exitCode: task.exit_code } : {}) };
      tools.set(task.task_id, done);
      const { titled: _titled, ...shown } = done;
      onEvent({ type: "action", action: shown, output: clipTail(task.output ?? "") });
    };

    const onNotice = (update) => {
      switch (update.sessionUpdate) {
        case "subagent_spawned":
          background.set(update.subagent_id, `subagent: ${oneLine(update.description ?? "", 80)}`);
          return;
        case "subagent_finished":
          background.delete(update.subagent_id);
          onEvent({ type: "progress", text: `subagent ${update.status ?? "finished"}${update.output ? `: ${clipHead(update.output)}` : ""}` });
          return;
        case "turn_completed":
          ended = update;
          usage = addUsage(usage, toUsage(update.usage));
          return;
        case "retry_state":
          // Grok tries for minutes when its model does not answer, and says nothing else.
          if (update.type === "retrying") onEvent({ type: "note", text: `Grok could not reach its model and tries again (${update.attempt} of ${update.max_retries}): ${oneLine(update.reason ?? "", 300)}` });
          return;
        default:
      }
    };

    client.onNotification = (method, params) => {
      // Grok's own subagents have sessions of their own, whose text is not the delegate's.
      if (!sessionId || params?.sessionId !== sessionId) return;
      lastActivityAt = Date.now();
      const update = params.update ?? {};
      switch (method) {
        case "session/update":
          return onSessionUpdate(update);
        case "_x.ai/session_notification":
          return onNotice(update);
        case "_x.ai/queue/changed":
          running = params.runningPromptId ?? null;
          if (running === null) idleSince = Date.now();
          newStretch = true;
          return;
        case "_x.ai/task_backgrounded":
          background.set(update.task_id, oneLine(update.command ?? update.description ?? "a command", 80));
          onEvent({ type: "progress", text: `running in the background: ${oneLine(update.command ?? update.description ?? "")}` });
          return;
        case "_x.ai/task_completed":
          return onTaskEnd(update.task_snapshot ?? {});
        default:
      }
    };

    // A message goes into the running turn, which takes it in at its next model step. Where
    // no turn is running any more, it starts one. Grok answers only once it is not waiting
    // for the user's word on a permission request.
    let telling = 0;
    const say = async (message) => {
      if (cancelled || closed) return false;
      telling += 1;
      told = true;
      try {
        await client.request("_x.ai/interject", { sessionId, text: message });
        return true;
      } catch {
        return false;
      } finally {
        telling -= 1;
      }
    };

    client.onRequest = async (method, params) => {
      if (method === "_x.ai/exit_plan_mode") {
        // The plan is ready. Nobody approves it here, so Grok stays in plan mode, and the
        // plan goes into the report.
        plan = planText(params?.planContent) || plan;
        throw notImplemented(method);
      }
      // Asked a second time, in Cursor's words, for a plan or a question refused above or below.
      if (method.startsWith("cursor/")) throw notImplemented(method);
      if (method !== "session/request_permission") return refuseUnknownRequest(onEvent, method, params);

      const call = params?.toolCall ?? {};
      const options = params?.options ?? [];
      const known = tools.get(call.toolCallId);
      const entry = { ...known, kind: call.kind ?? known?.kind ?? "tool", title: known?.titled ? known.title : titleOf(call) };
      tools.set(call.toolCallId, entry);
      const what = `${entry.kind} ${oneLine(entry.title, 160)}`;
      // What Grok says about the request: a protected file, or why its reviewer did not let it through.
      const reason = params?._meta?.autoReview?.explanation ?? params?._meta?.description ?? null;
      onEvent({ type: "note", text: `permission request: ${what}${reason ? ` (${oneLine(reason, 300)})` : ""}` });

      const choices = choicesOf(options, { product: "Grok", always: alwaysLabel(entry.kind) });
      let picked = null;
      let words = "";
      const asked = Boolean(onApproval) && !signal?.aborted && choices.some((choice) => choice.allow);
      if (asked) {
        const shown = choices.map(({ optionId: _optionId, ...choice }) => choice);
        const answer = await onApproval({ kind: entry.kind === "execute" ? "command" : entry.kind, title: entry.title, cwd: null, reason, choices: shown });
        if (typeof answer === "string") picked = choices.find((choice) => choice.id === answer) ?? null;
        else if (typeof answer?.text === "string") words = answer.text.trim();
      }
      const allowed = Boolean(picked?.allow) && !signal?.aborted;
      tools.set(call.toolCallId, { ...tools.get(call.toolCallId), permission: allowed ? "allowed" : "denied" });
      if (allowed) return { outcome: { outcome: "selected", optionId: picked.optionId } };

      onEvent({ type: "note", text: `declined (permission ${permissionName}, ${asked ? "the user said no" : "nobody to ask"}): ${what}` });
      // "No, and stop": the turn counts as stopped from here; the cancel goes out after the refusal.
      if (picked?.stop) {
        cancelled = true;
        setTimeout(cancel, 0);
      }
      // Never one that lasts: a "don't ask again" is the user's to give.
      const refusal = options.find((option) => option?.kind === "reject_once");
      if (cancelled || signal?.aborted || !refusal) return { outcome: { outcome: "cancelled" } };
      if (words) onEvent({ type: "note", text: "passing the user's words on to Grok" });
      return { outcome: { outcome: "selected", optionId: refusal.optionId }, _meta: { followup_message: words ? relayWords(words) : DECLINED } };
    };

    const cancel = () => {
      cancelled = true;
      if (sessionId) client.notify("session/cancel", { sessionId });
    };
    signal?.addEventListener("abort", cancel, { once: true });

    try {
      await handshake(client);
      const place = { cwd, mcpServers: [], _meta: settings.meta };
      let opened;
      if (resumeSessionId) {
        try {
          // Unlike session/load, this does not replay the conversation so far.
          opened = await client.request("session/resume", { sessionId: resumeSessionId, ...place });
        } catch (error) {
          throw new Error(`Grok could not resume session ${resumeSessionId}: ${explain(error)}. The turn was not run, and no new session was started in its place. If the session is gone, only a new delegate, with a new conversation, can go on.`);
        }
        sessionId = resumeSessionId;
      } else {
        opened = await openSession(client, place);
        sessionId = opened.sessionId;
      }

      let config = opened?.configOptions ?? [];
      const configure = async (configId, value, name) => {
        try {
          config = (await client.request("session/set_config_option", { sessionId, configId, value }))?.configOptions ?? config;
        } catch (error) {
          throw new Error(`Grok rejected ${name} "${value}": ${explain(error)}`);
        }
      };
      if (model) await configure("model", model, "model");
      if (effort) await configure("reasoning_effort", String(effort).toLowerCase(), "effort");
      // A resumed session keeps the plan mode of its last turn, and each turn may name another.
      if ((opened?.modes?.currentModeId ?? "default") !== settings.mode) {
        await client.request("session/set_mode", { sessionId, modeId: settings.mode });
      }
      const usedModel = optionValue(config, "model") ?? model ?? opened?.models?.currentModelId ?? null;
      onEvent({ type: "session", sessionId, model: usedModel, effort: optionValue(config, "reasoning_effort") });

      const finish = (status, error = null, notes = []) => ({
        status,
        sessionId,
        model: usedModel,
        permission: permissionName,
        text: text.trim(),
        ending: pending.message.trim(),
        actions: actionsList(),
        usage,
        error,
        // A turn that fails takes down what it left running, and says so.
        notes: status === "failed" && background.size && !notes.length ? [`Stopped along with the turn: ${[...background.values()].join("; ")}`] : notes
      });
      if (signal?.aborted) return finish("cancelled");

      // If Grok never answers a cancel, stop waiting. Closing the client below ends Grok.
      let stopWaiting = false;
      const gaveUp = new Promise((resolve) => {
        stopGrace = afterAbort(signal, CANCEL_GRACE_MS, () => resolve({ stopReason: "cancelled" }));
      });
      gaveUp.then(() => (stopWaiting = true));
      let failure = null;
      client.failure.catch((error) => (failure = error));

      const answered = client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
      onListening?.(say);
      let outcome;
      try {
        outcome = await Promise.race([answered, client.failure, gaveUp]);
      } catch (error) {
        if (cancelled) return finish("cancelled");
        return finish("failed", explain(error));
      }
      usage ??= toUsage(outcome?._meta?.usage);

      /** Waits out what Grok goes on with by itself. Resolves to a note when it was cut short. */
      const settle = async () => {
        const startedAt = Date.now();
        const waitMs = backgroundWaitMs();
        let waitingShown = false;
        while (!cancelled && !stopWaiting && !failure) {
          const now = Date.now();
          if (running === null && !telling) {
            if (!background.size) {
              if (now - lastActivityAt >= SETTLE_MS) return null;
            } else {
              if (!waitingShown) {
                waitingShown = true;
                flush("message");
                onEvent({ type: "note", text: `Grok ended its turn with work still going on; waiting for it: ${[...background.values()].join("; ")}` });
              }
              if (now - idleSince >= waitMs || now - startedAt >= BACKGROUND_MAX_MS) {
                return `Grok had not finished this ${Math.round((now - idleSince) / 1000)}s after its last words, so it was stopped along with the turn: ${[...background.values()].join("; ")}`;
              }
            }
          }
          await sleep(TICK_MS);
        }
        return null;
      };
      const notes = [];
      if (!cancelled && outcome?.stopReason === "end_turn" && (running !== null || telling || background.size)) {
        const cutShort = await settle();
        if (cutShort) notes.push(cutShort);
      }
      closed = true;

      if (plan && !text.includes(plan)) {
        newStretch = true;
        onText(plan);
      }
      if (cancelled) return finish("cancelled", null, notes);
      if (failure) return finish("failed", `Grok stopped while it was still at work after ending its turn. ${failure.message}`, notes);
      const stop = ended?.stop_reason ?? outcome?.stopReason;
      if (stop === "end_turn") return finish("completed", null, notes);
      if (ended?.error) return finish("failed", explain(ended.error), notes);
      const why = outcome?._meta?.cancellationCategory ? ` (${outcome._meta.cancellationCategory})` : "";
      return finish("failed", `Grok ended its turn before it was done: ${stop ?? "no reason given"}${why}.`, notes);
    } finally {
      stopGrace();
      clearInterval(flushTimer);
      flush("thinking"); // Leftover answer text is not flushed: it is returned as the result.
      signal?.removeEventListener("abort", cancel);
      await client.close();
    }
  }
};
