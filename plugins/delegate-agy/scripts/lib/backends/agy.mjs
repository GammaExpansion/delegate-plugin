// Antigravity backend: drives `agy acp` (Agent Client Protocol over stdio).
//
// Permissions: a turn runs under one of agy's own permission options (see PERMISSIONS),
// which is a session mode or the flag that switches its checks off. What agy asks about
// goes to `onApproval` with agy's own options to choose from; without it, or without a
// choice, it is declined and listed in the result. Reading inside the workspace is
// allowed without asking anyone.
import { execCommandSync } from "../command.mjs";
import fs from "node:fs";
import path from "node:path";
import { afterAbort, CANCEL_GRACE_MS } from "../abort.mjs";
import { StdioRpcClient } from "../rpc.mjs";
import { clipHead, clipTail, oneLine } from "../text.mjs";
import { CLIENT_INFO, addUsage, pickPermission, pickSandbox, refuseUnknownRequest, toUsage } from "./shared.mjs";

const READ_KINDS = new Set(["read", "search", "think"]);

// agy's own permission options, and what each one stands for. Nothing is translated: a
// caller names one of these. The first four are its session modes (`agy --mode`).
//   - plan             -> it researches and writes a plan into its own data directory,
//                         not into the workspace. It asks before edits and commands.
//   - default          -> it asks before every edit and every command.
//   - accept-edits     -> it edits files in the workspace without asking, and asks before
//                         commands and before touching anything outside the workspace.
//   - auto             -> it edits and runs commands without asking, and asks only about
//                         what it judges risky. Its commands run in agy's terminal sandbox,
//                         which cannot be left out; where agy does not offer the mode, the
//                         turn runs with accept-edits instead (see AUTO_FALLBACK).
//   - skip-permissions -> `agy --dangerously-skip-permissions` (Turbo in its desktop app):
//                         its permission checks are off, so it does not ask at all.
//                         Should it ask anyway, the answer is yes.
// `--sandbox enabled` adds agy's own `--sandbox` flag, which restricts its terminal. There
// is no flag to take a sandbox away: agy has none unless asked, except in auto.
const PERMISSIONS = {
  plan: { mode: "plan" },
  default: { mode: "default" },
  "accept-edits": { mode: "accept-edits" },
  auto: { mode: "auto" },
  "skip-permissions": { mode: "default", args: ["--dangerously-skip-permissions"], allowAll: true }
};

// The option a turn runs with where agy refuses its auto mode, which it does where its
// terminal sandbox cannot run or the account is not offered the mode.
const AUTO_FALLBACK = "accept-edits";

function settingsFor({ permission, sandbox }) {
  const name = pickPermission(agyBackend, permission);
  const choice = pickSandbox(sandbox);
  if (name === "auto" && choice === "disabled") {
    throw new Error('Antigravity\'s "auto" runs its commands in agy\'s sandbox, so it cannot run with --sandbox disabled. Pick another --permission.');
  }
  const option = PERMISSIONS[name];
  return {
    permission: name,
    sandbox: choice,
    settings: { ...option, args: [...(option.args ?? []), ...(choice === "enabled" ? ["--sandbox"] : [])] }
  };
}

// agy tends to end its turn at a declined request without saying anything. It is then
// told, at most this many times, that nobody can approve and asked to finish without.
const MAX_NUDGES = 2;

/** The user's own words about a request they did not allow, as agy is told them. */
const relayWords = (what, words) => `About your request (${what}): the user did not allow it, and wrote:\n\n${words}`;

/** What agy is told after requests of its were declined and it stopped without a word. */
function nudgeAfterDeclines(declined) {
  return [
    "These requests were declined:",
    ...declined.map((entry) => `- ${entry}`),
    "Do not ask for them again. Finish what you can without them, then say plainly what you could not do and what it would have needed."
  ].join("\n");
}

/**
 * Whether `target` lies inside `root`, going by where it really is: `..` cannot step out
 * and neither can a symbolic link. A path that does not exist yet is taken as written.
 */
function isInside(root, target) {
  let real = path.resolve(root, target);
  try {
    real = fs.realpathSync(real);
  } catch {
    // Not there (yet): nothing to follow.
  }
  const relative = path.relative(root, real);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
const FINISHED = new Set(["completed", "failed"]);
const FLUSH_INTERVAL_MS = 4000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// agy runs a command that takes a while in the background: it ends its turn with the
// command still going, and carries on by itself once the command has finished, with no
// new prompt. So a turn that ends with a tool call still open is not over. It is over
// when nothing is open any more and agy has taken the model step that follows a
// command's end (which closes with a usage update) without starting anything new.
//
// A command agy started to keep running (a server, an emulator) is another matter: it
// never ends, and agy is not waiting for it. agy's terminal tool marks such a call with
// `IsDaemon` in its input, and a call so marked is not waited for.
const OPEN = new Set(["pending", "in_progress"]);
const BACKGROUND_TICK_MS = 500;
// After that closing step, how long to listen for anything that still trickles in.
const BACKGROUND_SETTLE_MS = 3000;
// How long to wait for that step once the last command has ended.
const BACKGROUND_WAKE_MS = 90_000;
// The same, for a command that ended so close to the end of the turn that it cannot be
// told whether agy had taken its result in. Usually it had, so this wait is short.
const LATE_CLOSE_WAKE_MS = 20_000;

// A resumed session replays its history as updates, and agy answers `session/load` while
// a long history is still on its way. It marks neither the replayed updates nor their
// end, so the history is taken to be over once no update has come for this long (they
// come less than 10 ms apart). The prompt waits for that: agy drops a prompt that
// reaches it during the replay, and reports a finished turn.
const REPLAY_QUIET_MS = 1000;
// At most this long in all, for a history that never goes quiet.
const REPLAY_MAX_MS = 30_000;
const REPLAY_TICK_MS = 50;

const secondsFromEnv = (name, fallback) => {
  const seconds = Number(process.env[name]);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : fallback) * 1000;
};
/** How long a background command may run without a sign of life from agy. */
const backgroundSilenceMs = () => secondsFromEnv("DELEGATE_AGY_BACKGROUND_WAIT_SEC", 30 * 60);
/** How long background work may go on in all after a turn has ended, however lively. */
const backgroundLimitMs = () => secondsFromEnv("DELEGATE_AGY_BACKGROUND_MAX_SEC", 2 * 60 * 60);

/** Text a finished tool call reported, if any (ACP puts it in `content`). */
function toolOutputText(update) {
  const parts = [];
  for (const entry of update.content ?? []) {
    const inner = entry?.content ?? entry;
    if (inner?.type === "text" && typeof inner.text === "string") parts.push(inner.text);
  }
  // agy prefixes command results with timestamps that say nothing about the outcome.
  return parts
    .join("\n")
    .split("\n")
    .filter((line) => !/^(Created At|Completed At):/.test(line))
    .join("\n");
}

// agy has no separate effort setting in its model list: each thinking level of a model
// is an id of its own, such as gemini-4-neon-high. The level is the id's last part.
const LEVEL_IN_ID = /^(.+)-(minimal|low|medium|high|xhigh|max|ultra)$/;

/** Mark a model with the family it belongs to and its level, when its id carries one. */
function withFamily(model) {
  const match = model.id.match(LEVEL_IN_ID);
  if (!match) return model;
  return { ...model, family: match[1], familyName: model.name.replace(/\s*\([^)]*\)\s*$/, ""), level: match[2] };
}

/** Runs `agy models`, which prints one "id<TAB>name" line per model. Throws if it cannot. */
function fetchModels() {
  let output;
  try {
    output = execCommandSync("agy", ["models"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("`agy` was not found on PATH.");
    const lastLine = String(error.stderr || error.message).trim().split("\n").pop();
    throw new Error(`\`agy models\` failed: ${lastLine}`);
  }
  const models = output
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((parts) => parts.length >= 2 && parts[0].trim())
    .map(([id, name]) => withFamily({ id: id.trim(), name: name.trim(), efforts: [] }));
  if (!models.length) throw new Error("`agy models` listed no models.");
  return models;
}

// agy offers its own options on a request (in practice "Allow" and "Deny": allow_once and
// reject_once). The user is offered them in the same words as Codex's: no, yes once, yes
// and don't ask again (only where agy itself offers allow_always), and no with the turn
// stopped. Without an allow_once and a reject_once to stand on, agy's own options are
// offered as they are, refusals first.
const KIND_ORDER = ["reject_once", "reject_always", "allow_once", "allow_always"];
const kindRank = (kind) => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : String(kind).startsWith("reject") ? 1.5 : 3.5);
const FILE_KINDS = new Set(["edit", "delete", "move"]);

/** @returns {{ id: string, label: string, allow: boolean, optionId: string | null, stop?: boolean }[]} */
function choicesOf(options, kind) {
  const usable = options.filter((option) => option?.optionId);
  const once = usable.find((option) => option.kind === "allow_once");
  const always = usable.find((option) => option.kind === "allow_always");
  const reject = usable.find((option) => option.kind === "reject_once");
  if (once && reject) {
    const what = kind === "execute" ? "for this command" : FILE_KINDS.has(kind) ? "for these files" : "for this";
    return [
      { id: "decline", label: "No, continue without it", allow: false, optionId: reject.optionId },
      { id: "accept", label: "Yes, just this once", allow: true, optionId: once.optionId },
      ...(always ? [{ id: "acceptAlways", label: `Yes, and don't ask again ${what}`, allow: true, optionId: always.optionId }] : []),
      { id: "cancel", label: "No, and stop Antigravity", allow: false, optionId: reject.optionId, stop: true }
    ];
  }
  const own = [...usable]
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind))
    .map((option) => ({ id: option.optionId, label: option.name || option.kind, allow: String(option.kind).startsWith("allow"), optionId: option.optionId }));
  // Without a refusal of agy's own, one is added in front: it answers "cancelled".
  if (!own.some((choice) => !choice.allow)) own.unshift({ id: "decline", label: "No, continue without it", allow: false, optionId: null });
  return own.slice(0, 4);
}

/**
 * The option that answers one request. An approval is only ever for this one request,
 * never a lasting one. A refusal may be any kind of "reject".
 */
function pickOption(options, allow) {
  if (allow) return options.find((option) => option.kind === "allow_once") ?? null;
  return (
    options.find((option) => option.kind === "reject_once") ??
    options.find((option) => typeof option.kind === "string" && option.kind.startsWith("reject")) ??
    null
  );
}

export const agyBackend = {
  name: "agy",
  label: "Antigravity",
  agentName: "Gemini Agent",
  permissions: PERMISSIONS,
  defaultPermission: "default",
  settingsFor,

  check() {
    const info = { installed: false, version: null, auth: "unknown", hint: null };
    try {
      info.version = execCommandSync("agy", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      info.installed = true;
    } catch {
      info.hint = "Install the Antigravity CLI so that `agy` is on PATH.";
      return info;
    }
    // agy has no "am I logged in" command. Fetching the model list needs the account,
    // so a successful fetch is taken as proof of a working login.
    try {
      fetchModels();
      info.auth = "ok";
    } catch (error) {
      info.hint = `Could not confirm the login (${error.message}) If tasks fail, run \`agy\` once in a terminal and sign in.`;
    }
    return info;
  },

  /**
   * `agy models` prints one "id<TAB>name" line per model. It does not say which one is
   * the default; that is only known once a session opens.
   * @returns {Promise<import("./index.mjs").ModelList>}
   */
  async listModels() {
    return {
      models: fetchModels(),
      defaultModel: null,
      defaultEffort: null,
      note: "agy does not say here which model it uses by default. Every task result names the model it ran on."
    };
  },

  /**
   * @param {import("./index.mjs").RunOptions} options
   * @returns {Promise<import("./index.mjs").RunResult>}
   */
  async run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval, onListening }) {
    const { permission: askedPermission, settings: policy } = settingsFor({ permission, sandbox });
    // The option the turn really runs with: another one where agy refuses auto.
    let permissionName = askedPermission;
    const client = new StdioRpcClient({
      command: "agy",
      args: ["acp", ...policy.args],
      cwd,
      includeJsonRpcField: true,
      traceFile
    }).start();
    const tools = new Map();
    let text = "";
    let sessionId = null;
    let replaying = false;
    let cancelled = false;
    let stopGrace = () => {};
    // Requests declined since agy last said anything. If its turn ends with some still
    // here, it stopped at the refusal without a word (see MAX_NUDGES).
    const unanswered = [];
    // agy speaks in several stretches, with thinking and tool calls in between. They are
    // kept apart in the final message, or one stretch would run straight into the next.
    let messageBroken = false;
    // Set when agy is told something while it works: its next model step is a new stretch.
    let breaksAtNextStep = false;

    // A prompt sent while agy is still at work on another steers it: agy ends the earlier
    // one at once, goes on with what it was doing, and answers the later one when it is
    // done. So the turn is over when the newest prompt is.
    let newest = null;
    let closed = false;
    // Resolved once the user's words in place of an answer have been sent. agy can end its
    // turn at the refusal before that.
    let wordsSent = Promise.resolve();
    const post = (message) => {
      unanswered.length = 0;
      const sent = { over: false, outcome: null };
      sent.outcome = client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: message }] }).finally(() => (sent.over = true));
      sent.outcome.catch(() => {}); // Heard where it is waited for.
      newest = sent;
      return sent;
    };
    /** Says something to agy while it works. Resolves to whether agy took it. */
    const say = async (message) => {
      if (cancelled || closed || !newest) return false;
      const before = newest;
      if (before.over) messageBroken = true;
      else breaksAtNextStep = true;
      const sent = post(message);
      try {
        await Promise.race([before.outcome, sent.outcome]);
        return true;
      } catch {
        // Refused, with the turn it was meant for still going: that one goes on as it was.
        if (!before.over && newest === sent) newest = before;
        return false;
      }
    };

    const actionsList = () => [...tools.values()];

    // agy streams text in small chunks. Thinking is reported in readable pieces, every few
    // seconds. What it says is reported a stretch at a time, once it goes on to something
    // else: the stretch still open at the end of the turn is its answer.
    const pending = { message: "", thinking: "" };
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

    // When agy last sent an update: for telling when a replayed history has ended, and
    // when work that agy carries on in the background is over (see settleBackground).
    let lastActivityAt = Date.now();
    let stepEndedSinceLastClose = true;

    client.onNotification = (method, params) => {
      if (method !== "session/update") return;
      lastActivityAt = Date.now();
      // History of a resumed session (see REPLAY_QUIET_MS): none of it is this turn's.
      if (replaying) return;
      const update = params?.update ?? {};
      switch (update.sessionUpdate) {
        case "usage_update":
          // agy reports usage at the end of each model step.
          stepEndedSinceLastClose = true;
          if (breaksAtNextStep) messageBroken = true;
          breaksAtNextStep = false;
          return;
        case "agent_message_chunk":
          // After a cancel agy emits a "stream was interrupted, please continue" line.
          // It is not part of the answer and must not reach the caller.
          if (cancelled || update.content?.type !== "text") return;
          flush("thinking");
          if (update.content.text.trim()) unanswered.length = 0;
          let chunk = update.content.text;
          if (messageBroken && text.trim()) {
            // A new stretch: exactly one blank line between it and the one before.
            chunk = chunk.replace(/^\s+/, "");
            if (!chunk) return;
            flush("message");
            text = `${text.trimEnd()}\n\n`;
          }
          messageBroken = false;
          text += chunk;
          pending.message += chunk;
          return;
        case "agent_thought_chunk":
          if (cancelled || update.content?.type !== "text") return;
          flush("message");
          messageBroken = true;
          pending.thinking += update.content.text;
          return;
        case "tool_call":
        case "tool_call_update": {
          const known = tools.has(update.toolCallId);
          const previous = tools.get(update.toolCallId) ?? {};
          const action = {
            ...previous,
            kind: update.kind ?? previous.kind ?? "tool",
            title: update.title ?? update.name ?? previous.title ?? "tool call",
            status: update.status ?? previous.status
          };
          if (update.rawInput?.IsDaemon === true) action.daemon = true;
          if (typeof update.rawInput?.CommandLine === "string") action.command = update.rawInput.CommandLine;
          tools.set(update.toolCallId, action);
          if (!known) {
            flush("thinking");
            flush("message");
            messageBroken = true;
            onEvent({ type: "progress", text: `starting ${action.kind}: ${oneLine(action.title)}` });
          }
          // A call that has just stopped being open, however it ended: agy has a model
          // step to take on its result, and what it says next is a new stretch of text.
          if (action.status && !OPEN.has(action.status) && action.status !== previous.status && (OPEN.has(previous.status) || !known)) {
            stepEndedSinceLastClose = false;
            messageBroken = true;
          }
          if (FINISHED.has(action.status) && previous.status !== action.status) {
            onEvent({ type: "action", action, output: clipTail(toolOutputText(update)) });
          }
          return;
        }
        default:
      }
    };

    let workspace = cwd;
    try {
      workspace = fs.realpathSync(cwd);
    } catch {
      // Keep the path as given.
    }

    client.onRequest = async (method, params) => {
      if (method !== "session/request_permission") return refuseUnknownRequest(onEvent, method, params);
      const call = params?.toolCall ?? {};
      onEvent({
        type: "note",
        text: `permission request: ${call.kind ?? "?"} ${oneLine(call.title ?? call.name ?? "", 120)} options=${oneLine(JSON.stringify((params?.options ?? []).map((o) => `${o.kind}:${o.name}`)), 200)}`
      });
      const entry = tools.get(call.toolCallId) ?? { kind: call.kind ?? "tool", title: call.title ?? call.name ?? "tool call" };
      const paths = (call.locations ?? []).map((location) => location?.path).filter(Boolean);
      // "think" touches nothing. Any other read counts as inside only if it names its
      // paths and every one of them really is inside.
      const harmless =
        call.kind === "think" ||
        (READ_KINDS.has(call.kind) && paths.length > 0 && paths.every((target) => isInside(workspace, target)));

      let allow = Boolean(policy.allowAll || harmless);
      let asked = false;
      let option = null;
      let stop = false;
      const choices = choicesOf(params?.options ?? [], call.kind ?? entry.kind);
      if (!allow && onApproval && !signal?.aborted && choices.some((choice) => choice.allow)) {
        asked = true;
        // The command line itself where agy gives it, rather than its title for the call.
        const command = typeof call.rawInput?.CommandLine === "string" ? call.rawInput.CommandLine : tools.get(call.toolCallId)?.command;
        const shown = choices.map(({ optionId: _optionId, ...choice }) => choice);
        const answer = await onApproval({ kind: entry.kind ?? "tool", title: command ?? entry.title, cwd: null, reason: paths.length ? paths.join(", ") : null, choices: shown });
        if (signal?.aborted) {
          // The turn was stopped while the user was asked: ACP wants "cancelled" then.
          tools.set(call.toolCallId, { ...(tools.get(call.toolCallId) ?? entry), permission: "denied" });
          return { outcome: { outcome: "cancelled" } };
        }
        const words = answer && typeof answer === "object" && typeof answer.text === "string" ? answer.text.trim() : "";
        if (words) {
          onEvent({ type: "note", text: "passing the user's words on to agy" });
          const relayed = relayWords(`${entry.kind ?? "tool"} ${oneLine(entry.title, 160)}`, words);
          wordsSent = new Promise((sent) => setTimeout(() => sent(void say(relayed)), 0)); // after the refusal has gone out
        }
        const picked =
          typeof answer === "string" ? choices.find((choice) => choice.id === answer) : null;
        allow = Boolean(picked?.allow);
        stop = Boolean(picked?.stop);
        option = picked ? (params?.options ?? []).find((candidate) => candidate.optionId === picked.optionId) ?? null : null;
      }
      option ??= pickOption(params?.options ?? [], allow);
      const allowed = allow && Boolean(option);
      tools.set(call.toolCallId, { ...(tools.get(call.toolCallId) ?? entry), permission: allowed ? "allowed" : "denied" });
      if (!allowed) {
        const what = `${entry.kind} ${oneLine(entry.title, 160)}`;
        unanswered.push(what);
        onEvent({ type: "note", text: `declined (permission ${permissionName}, ${asked ? "the user said no" : "nobody to ask"}): ${what}` });
      }
      // "No, and stop": the turn counts as stopped from here, so nothing more is sent to agy
      // after the refusal; the cancel itself goes out once the refusal has.
      if (stop) {
        cancelled = true;
        setTimeout(cancel, 0);
      }
      if (!option) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: option.optionId } };
    };

    const cancel = () => {
      cancelled = true;
      if (sessionId) client.notify("session/cancel", { sessionId });
    };
    signal?.addEventListener("abort", cancel, { once: true });

    try {
      await client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: CLIENT_INFO
      });

      let opened = null;
      const startNotes = [];
      if (resumeSessionId) {
        // Stays set until the history has gone quiet, which is checked just before the prompt.
        replaying = true;
        try {
          opened = await client.request("session/load", { sessionId: resumeSessionId, cwd, mcpServers: [] });
          lastActivityAt = Date.now();
          sessionId = opened?.sessionId ?? resumeSessionId;
        } catch (error) {
          // A conversation whose session is gone is not gone on with in a new one: a
          // delegate that has lost what it knew, and works on as if it had not, is worse
          // than a turn that fails and says why.
          throw new Error(`agy could not resume session ${resumeSessionId}: ${error?.message ?? error}. The turn was not run, and no new session was started in its place. If another turn is still using that session, wait for it to end; if the session is gone, only a new delegate, with a new conversation, can go on.`);
        }
      }
      if (!opened) {
        opened = await client.request("session/new", { cwd, mcpServers: [] });
        sessionId = opened.sessionId;
      }

      let usedModel = opened?.models?.currentModelId ?? null;
      if (model) {
        try {
          await client.request("session/set_model", { sessionId, modelId: model });
          usedModel = model;
        } catch (error) {
          const available = (opened?.models?.availableModels ?? []).map((m) => m.modelId).join(", ");
          throw new Error(`agy rejected model "${model}": ${error.message}${available ? `\nAvailable: ${available}` : ""}`);
        }
      }
      // Set on every turn: a resumed session would otherwise keep the mode of its last turn,
      // and each turn may name a different one. If agy refuses the mode, the turn fails,
      // except for auto, which gives way to an option that may do less.
      try {
        await client.request("session/set_mode", { sessionId, modeId: policy.mode });
      } catch (error) {
        if (policy.mode !== "auto") throw error;
        await client.request("session/set_mode", { sessionId, modeId: PERMISSIONS[AUTO_FALLBACK].mode });
        permissionName = AUTO_FALLBACK;
        startNotes.push(`agy does not offer its auto mode here (${error?.message ?? error}), so this turn ran with ${AUTO_FALLBACK}, which edits files and asks before every command`);
      }
      if (effort) {
        try {
          await client.request("session/set_config_option", { sessionId, configId: "thought_level", value: effort });
        } catch (error) {
          onEvent({ type: "note", text: `could not set effort "${effort}": ${error.message}` });
        }
      }
      onEvent({ type: "session", sessionId, model: usedModel });

      if (signal?.aborted) {
        return { status: "cancelled", sessionId, model: usedModel, permission: permissionName, text: "", actions: actionsList(), usage: null, error: null, notes: startNotes };
      }

      // If agy never answers a cancel, stop waiting. Closing the client below ends agy.
      const gaveUp = new Promise((resolve) => {
        stopGrace = afterAbort(signal, CANCEL_GRACE_MS, () => resolve({ stopReason: "cancelled" }));
      });
      let stopWaiting = false;
      gaveUp.then(() => (stopWaiting = true));
      let failure = null;
      client.failure.catch((error) => (failure = error));
      // A call that was declined is not running, whatever status agy leaves it in.
      const stillOpen = (action) => OPEN.has(action.status) && action.permission !== "denied";
      const openTools = () => actionsList().filter((action) => stillOpen(action) && !action.daemon);
      const named = (actions) => actions.map((action) => oneLine(action.title, 80)).join("; ");

      /**
       * Wait out the work agy carries on with after ending its turn (see OPEN above).
       * Returns null when that work is over, or agy has been told something more and is
       * working on that. Otherwise it says what happened, and whether it is fatal: agy
       * going down is, a command that just never ends is not.
       */
      const settleBackground = async () => {
        // A command can also end just before the turn does, with agy's step on its result
        // still to come. Not after a refusal, though: there agy has simply stopped.
        const lateClose = !stepEndedSinceLastClose && !unanswered.length;
        if (!openTools().length && !lateClose) return null;
        if (openTools().length) {
          flush("message");
          onEvent({ type: "note", text: "agy ended its turn with a command still running; waiting for it to carry on" });
        }
        const startedAt = Date.now();
        const ended = newest;
        const silenceMs = backgroundSilenceMs();
        const limitMs = backgroundLimitMs();
        let wakeMs = openTools().length ? BACKGROUND_WAKE_MS : LATE_CLOSE_WAKE_MS;
        while (!cancelled && !stopWaiting && newest === ended) {
          if (failure) return { fatal: true, message: `agy stopped while it was still at work after ending its turn. ${failure.message}` };
          await sleep(BACKGROUND_TICK_MS);
          const now = Date.now();
          const quietMs = now - lastActivityAt;
          const open = openTools();
          if (open.length) {
            wakeMs = BACKGROUND_WAKE_MS;
            const stopped = (why) => ({ fatal: false, message: `${why}, so the turn stopped waiting: ${named(open)}` });
            if (quietMs >= silenceMs) return stopped(`agy left a command running and gave no sign of life for ${Math.round(silenceMs / 1000)}s`);
            if (now - startedAt >= limitMs) return stopped(`agy was still running a command ${Math.round(limitMs / 1000)}s after its turn ended`);
            continue;
          }
          if (stepEndedSinceLastClose) {
            if (quietMs >= BACKGROUND_SETTLE_MS) return null;
          } else if (quietMs >= wakeMs) {
            if (!lateClose) onEvent({ type: "note", text: "agy said nothing more after its command ended" });
            return null;
          }
        }
        return null;
      };
      let background = null;

      // agy reports token counts per message, so a turn that sends several adds them up.
      // What it spends on steps it takes after ending its turn is not in any of them.
      let usage = null;
      // agy reports token counts for every turn in which the model ran. A turn that
      // ends without any never reached the model: agy dropped the prompt.
      const dropped = (outcome) => outcome?.stopReason === "end_turn" && !outcome.usage;
      const send = async (message) => {
        let sent = post(message);
        onListening?.(say);
        for (;;) {
          const outcome = await Promise.race([sent.outcome, client.failure, gaveUp]);
          await wordsSent;
          usage = addUsage(usage, toUsage(outcome?.usage));
          if (sent === newest && outcome?.stopReason === "end_turn" && !dropped(outcome)) background ??= await settleBackground();
          if (sent === newest || stopWaiting) return outcome;
          sent = newest; // agy was told something more, and answers that.
        }
      };

      if (replaying) {
        const waitedFrom = Date.now();
        while (Date.now() - lastActivityAt < REPLAY_QUIET_MS && !cancelled && !failure) {
          if (Date.now() - waitedFrom >= REPLAY_MAX_MS) {
            onEvent({ type: "note", text: `agy was still replaying the session's history after ${REPLAY_MAX_MS / 1000}s; sending the prompt anyway` });
            break;
          }
          await sleep(REPLAY_TICK_MS);
        }
        replaying = false;
      }

      let result = await send(prompt);
      // Whatever came in around a prompt that was dropped is history, not an answer.
      const promptDropped = dropped(result) && usage === null;
      for (
        let nudges = 0;
        nudges < MAX_NUDGES && unanswered.length && !cancelled && !background && result?.stopReason === "end_turn";
        nudges += 1
      ) {
        messageBroken = true;
        onEvent({ type: "note", text: "agy stopped at a declined request without answering; asking it to finish without" });
        result = await send(nudgeAfterDeclines(unanswered.splice(0)));
      }
      closed = true;

      const stop = result?.stopReason;
      const answer = promptDropped ? "" : text.trim();
      const actions = promptDropped ? [] : actionsList();
      let status = "completed";
      let error = null;
      if (cancelled || stop === "cancelled") {
        status = "cancelled";
      } else if (stop !== "end_turn") {
        status = "failed";
        error = `agy stopped early (stopReason: ${stop ?? "unknown"}).`;
      } else if (promptDropped) {
        status = "failed";
        error = "agy ended the turn at once without calling the model, so the prompt was not answered. Send it again. If that fails too, start a new conversation.";
      } else if (background && (background.fatal || !answer)) {
        // What agy had said up to then is kept as the answer, under the error. A command
        // that never ended is a failure only without one: with an answer given, agy may
        // just have started a server without marking it as one.
        status = "failed";
        error = background.message;
      }

      // A command that outlives the turn is worth a word to whoever reads the result,
      // however the turn ended: it is still running on this machine.
      const notes = [...startNotes];
      if (background && background.message !== error) notes.push(background.message);
      const daemons = actions.filter((action) => stillOpen(action) && action.daemon);
      if (daemons.length) notes.push(`agy left a command running, as it meant to: ${named(daemons)}`);

      return { status, sessionId, model: usedModel, permission: permissionName, text: answer, ending: promptDropped ? "" : pending.message.trim(), actions, usage, error, notes };
    } finally {
      stopGrace();
      clearInterval(flushTimer);
      flush("thinking"); // Leftover answer text is not flushed: it is returned as the result.
      signal?.removeEventListener("abort", cancel);
      await client.close();
    }
  }
};
