// DeepSeek backend: drives DeepSeek Harness (`dsh --profile sdk`: JSON-RPC over stdio, the
// interface its own SDKs use), with a small plugin of ours loaded into it for the three
// things that interface lacks (see dsh/addon.mjs).
//
// Its other interface, `dsh --profile acp`, will not do: a session resumed there keeps the
// permission of its last turn, with no way to change it, and a running turn takes no message.
//
// Permissions: a turn runs under one of the harness's own permission presets, each of which
// is a sandbox (see PERMISSIONS). A step the sandbox stops, the model may ask to repeat with
// more. That goes to `onApproval`; without it, or without a yes, it is declined and listed
// in the result.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execCommandSync } from "../command.mjs";
import { StdioRpcClient } from "../rpc.mjs";
import { clipHead, clipTail, oneLine } from "../text.mjs";
import { backgroundWaitMs, waitOut } from "./background.mjs";
import { addUsage, pickPermission, pickSandbox, refuseUnknownRequest, toUsage } from "./shared.mjs";

// The harness's own presets, under its own names, and its plan mode, which is only an
// instruction to the model and so goes with the read-only sandbox.
//   - read-only          -> commands and edits can read everything and change nothing.
//   - workspace-write    -> they can change files in the working directory, and temporary ones.
//   - danger-full-access -> no sandbox, and nothing is asked.
// The sandbox is about files: under each of them, commands have the network.
// Its automatic review is left out: it is marked experimental, and has every command that
// the model itself finds harmless run without a sandbox.
const PERMISSIONS = {
  plan: { preset: "read-only", plan: true },
  "read-only": { preset: "read-only" },
  "workspace-write": { preset: "workspace-write" },
  "danger-full-access": { preset: "danger-full-access" }
};

function settingsFor({ permission, sandbox }) {
  const name = pickPermission(dshBackend, permission);
  const choice = pickSandbox(sandbox);
  const { preset, plan = false } = PERMISSIONS[name];
  const has = preset === "danger-full-access" ? "disabled" : "enabled";
  if (choice && choice !== has) {
    throw new Error(`DeepSeek Harness has no sandbox setting of its own: ${name} comes with the sandbox ${has}. Its options: ${Object.keys(PERMISSIONS).join(", ")}, of which only danger-full-access has none.`);
  }
  return { permission: name, sandbox: choice, settings: { preset, plan } };
}

const PATCH = fileURLToPath(new URL("./dsh/patch.yml", import.meta.url));
const START_TIMEOUT_MS = 60_000;
const START_ATTEMPTS = 4;
const NOT_SIGNED_IN = "Run `dsh web` once and sign in or save an API key under Settings > Models, or set DEEPSEEK_API_KEY.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the harness says went wrong, out of the stack traces it prints when it cannot start. */
function startError(client, error) {
  const reasons = client.stderr.split("\n").filter((line) => /^\s*(?:\S*Error|dsh|delegate): /.test(line)).map((line) => line.trim());
  return new Error(reasons.length ? `DeepSeek Harness did not start: ${[...new Set(reasons)].slice(0, 3).join(" ")}` : error.message);
}

/**
 * Starts a harness and waits until it is up and has said which models it has. Every start
 * rewrites the profile's configuration file, and one that reads it at just that moment
 * fails. Nothing has been done by then, so it is simply started again.
 */
async function start({ cwd, env = {}, traceFile = null, signal }) {
  for (let attempt = 1; ; attempt += 1) {
    const client = new StdioRpcClient({ command: "dsh", args: ["--profile", "sdk", "--patch", PATCH], cwd, env, includeJsonRpcField: true, traceFile }).start();
    let timer;
    let onAbort;
    try {
      const hello = await Promise.race([
        new Promise((resolve) => {
          client.onNotification = (method, params) => {
            if (method === "delegate/hello") resolve(params);
          };
        }),
        client.failure,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`DeepSeek Harness was not ready after ${START_TIMEOUT_MS / 1000}s.`)), START_TIMEOUT_MS);
        }),
        new Promise((resolve) => {
          onAbort = () => resolve(null);
          if (signal?.aborted) onAbort();
          else signal?.addEventListener("abort", onAbort, { once: true });
        })
      ]);
      return { client, hello };
    } catch (error) {
      await client.close();
      if (attempt < START_ATTEMPTS && /failed to (?:validate|read|parse|load) config file/.test(client.stderr)) {
        await sleep(150 * attempt);
        continue;
      }
      throw startError(client, error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** `--model` as a provider and a model of its: "openrouter/deepseek/deepseek-v4-pro", or a bare id of the default provider's. */
function routeFor(asked, hello) {
  const set = hello.default;
  if (!asked) return set;
  const slash = asked.indexOf("/");
  const provider = asked.slice(0, Math.max(slash, 0));
  if (hello.providers.some(({ id }) => id === provider)) return { provider, model: asked.slice(slash + 1) };
  return { provider: set.provider, model: asked };
}

const OWN_PROVIDERS = new Set(["deepseek-official", "deepseek-account"]);
/** The id `--model` takes: with its provider, unless that is DeepSeek itself. */
const modelId = (provider, model) => (OWN_PROVIDERS.has(provider) ? model : `${provider}/${model}`);
/** What a model is shown as: "deepseek-v4-pro", also where a gateway has it as "deepseek/deepseek-v4-pro". */
const modelName = (model) => String(model).split("/").pop();

const KINDS = {
  bash: "command", pwsh: "command", read: "read", read_image: "read", glob: "search", grep: "search",
  write: "edit", edit: "edit", apply_patch: "edit", web_search: "search", web_fetch: "fetch", subagent: "subagent", subagent_fork: "subagent"
};

/** What a call is shown as: a command, a file or a pattern as it is. */
function titleOf(name, args) {
  if (name === "apply_patch") {
    const files = [...String(args.input ?? "").matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
    if (files.length) return files.join(", ");
  }
  const said = args.command ?? args.file_path ?? args.pattern ?? args.url ?? args.description ?? (Array.isArray(args.queries) ? args.queries.join("; ") : null);
  return typeof said === "string" && said ? said : name;
}

function parseArgs(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}

const textOf = (content, type = "text") => (content ?? []).filter((block) => block?.type === type).map((block) => block.text ?? "").join("");

const CHOICES = [
  { id: "decline", label: "No, continue without it", allow: false },
  { id: "accept", label: "Yes, just this once", allow: true },
  { id: "cancel", label: "No, and stop DeepSeek", allow: false, stop: true }
];

const relayWords = (words) => `The user did not allow what you just asked for, and wrote:\n\n${words}`;
const NOBODY_ANSWERS = "Nobody can answer this form. If you cannot go on without the answer, end your turn with the question in your final message; the answer will come as the next message. Otherwise go on with what is most likely, and say what you assumed.";

/** The harness's reason, "escalate sandbox to danger-full-access: ...": what a yes gives, and why the model wants it. */
function reasonOf(reason) {
  const [, preset, why] = /^escalate sandbox to (\S+): ([\s\S]*)$/.exec(reason ?? "") ?? [];
  if (!preset) return reason ?? null;
  return `with ${preset}${preset === "danger-full-access" ? ", no sandbox" : ""}: ${why}`;
}

/** How a command ended, by the marks the harness puts under its output. There is none for exit code 0. */
function endOf(output) {
  const [, broken, code] = /(\[(?:killed by signal|timed out|stopped)[^\]\n]*\]\n?)?(?:\[exit code: (-?\d+|null)\])?\s*$/.exec(output) ?? [];
  if (broken || code === "null") return { status: "failed", ...(/\d/.test(code ?? "") ? { exitCode: Number(code) } : {}) };
  return { status: "completed", exitCode: Number(code ?? 0) };
}

export const dshBackend = {
  name: "dsh",
  label: "DeepSeek Harness",
  agentName: "DeepSeek Agent",
  permissions: PERMISSIONS,
  defaultPermission: "read-only",
  settingsFor,

  async check() {
    const info = { installed: false, version: null, auth: "unknown", hint: null };
    try {
      info.version = execCommandSync("dsh", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      info.installed = true;
    } catch {
      info.hint = "Install DeepSeek Harness so that `dsh` is on PATH.";
      return info;
    }
    try {
      const { providers, default: set } = await fetchCatalogue(process.cwd());
      // Without a key or a login a provider lists nothing.
      if (providers.find(({ id }) => id === set.provider)?.total) {
        info.auth = "ok";
      } else {
        info.auth = "missing";
        info.hint = `No models from ${set.provider}, the provider set as the default. ${NOT_SIGNED_IN}`;
      }
    } catch (error) {
      info.hint = `Could not confirm the login (${error.message}).`;
    }
    return info;
  },

  /** @returns {Promise<import("./index.mjs").ModelList>} */
  async listModels({ cwd }) {
    const { providers, default: set } = await fetchCatalogue(cwd);
    const models = providers.flatMap(({ id, models: list }) => list.map((model) => ({ id: modelId(id, model.id), name: model.name ?? model.id, efforts: model.efforts })));
    if (!models.length) throw new Error(`DeepSeek Harness listed no models. ${NOT_SIGNED_IN}`);
    const cut = providers.filter(({ total, models: list }) => total > list.length);
    return {
      models,
      defaultModel: modelId(set.provider, set.model),
      defaultEffort: set.reasoningEffort ?? null,
      note: cut.length ? `${cut.map(({ id, total }) => `${id} has ${total} models in all, of which DeepSeek's are listed`).join("; ")}. Any other works too, as <provider>/<model>.` : null
    };
  },

  /**
   * @param {import("./index.mjs").RunOptions} options
   * @returns {Promise<import("./index.mjs").RunResult>}
   */
  async run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval, onListening }) {
    const { permission: permissionName, settings } = settingsFor({ permission, sandbox });
    const wantedEffort = effort ? String(effort).toLowerCase() : null;
    const keep = Boolean(resumeSessionId) && !model;
    const { client, hello } = await start({
      cwd,
      traceFile,
      signal,
      env: keep ? { DELEGATE_DSH_KEEP_MODEL: "1", ...(wantedEffort ? { DELEGATE_DSH_EFFORT: wantedEffort } : {}) } : {}
    });

    const sessionId = resumeSessionId ?? `session-${randomUUID()}`;
    let opened = false;
    let usedModel = null;
    let cancelled = false;
    let closed = false;
    let usage = null;
    let plan = "";
    const notes = [];

    /** Tool calls by id. Those of the harness's own subagents are left out: they are not told step by step, and cannot ask for permission. */
    const calls = new Map();
    /** Commands that have not ended yet, by the harness's id for them, and what each is shown as. */
    const jobs = new Map();
    const subagents = new Set();

    // What DeepSeek said without going on to a tool: its answer, or several where a message
    // or a finished command had it say more. The last one is reported with the result.
    const answers = [];
    let lastUntold = false;
    const tellLast = () => {
      if (lastUntold) onEvent({ type: "message", text: answers[answers.length - 1] });
      lastUntold = false;
    };

    let started = false; // whether the prompt has been taken up at all
    let running = false;
    let idleSince = Date.now();
    let lastActivityAt = Date.now();
    /** How the latest turn ended. */
    let ended = null;

    const onCall = ({ callId, name, arguments: raw }) => {
      const args = parseArgs(raw);
      const action = { kind: KINDS[name] ?? "tool", title: titleOf(name, args) };
      calls.set(callId, { ...action, background: args.run_in_background === true });
      onEvent({ type: "progress", text: `starting ${action.kind}: ${oneLine(action.title)}` });
    };

    /** A call as it is reported, without what is kept about it here. */
    const actionOf = ({ background: _background, outcome: _outcome, ...action }) => action;
    const report = (call, output) => onEvent({ type: "action", action: actionOf(call), output: clipTail(output) });

    const onResult = (message) => {
      const call = calls.get(message.toolCallId);
      if (!call) return;
      const output = textOf(message.content);
      // A command that goes on in the background is only over when its job is.
      if ([...jobs.values()].some((job) => job.callId === message.toolCallId)) {
        call.status = "in_progress";
        onEvent({ type: "progress", text: `running in the background: ${oneLine(call.title)}` });
        return;
      }
      if (message.isError) call.status = "failed";
      // A command sent to the background that has ended before this, the word that it has started.
      else if (call.background && call.outcome) Object.assign(call, call.outcome);
      else Object.assign(call, call.kind === "command" ? endOf(output) : { status: "completed" });
      report(call, output);
    };

    const onJobEnd = ({ jobId, status, detail }) => {
      const job = jobs.get(jobId);
      jobs.delete(jobId);
      const call = calls.get(job?.callId);
      if (!call) return;
      const exitCode = /exit code:? (-?\d+)/.exec(detail ?? "")?.[1];
      call.outcome = { status: status === "completed" ? "completed" : "failed", ...(exitCode === undefined ? {} : { exitCode: Number(exitCode) }) };
      if (call.status !== "in_progress") return; // The call's result is still to come.
      Object.assign(call, call.outcome);
      report(call, "");
    };

    const onSessionEvent = ({ type, data }, own) => {
      switch (type) {
        case "job/registered":
          jobs.set(data.jobId, { callId: data.toolCall?.callId ?? null, label: oneLine(data.label ?? "a command", 80) });
          return;
        case "job/settled":
          return onJobEnd(data);
        case "assistant/message": {
          usage = addUsage(usage, toUsage(data.usage));
          if (!own) return;
          const { content } = data.message;
          const thinking = textOf(content, "reasoning").trim();
          if (thinking) onEvent({ type: "progress", text: `thinking: ${clipHead(thinking)}` });
          const said = textOf(content).trim();
          if (!said) return;
          tellLast();
          if (content.some((block) => block?.type === "tool-call")) {
            onEvent({ type: "message", text: said });
          } else {
            answers.push(said);
            lastUntold = true;
          }
          return;
        }
        default:
      }
      if (!own) return;
      switch (type) {
        case "tool/call":
          return onCall(data);
        case "tool/result":
          return onResult(data.message);
        case "request/header": {
          const { provider, model: id, reasoningEffort } = data.header.config;
          const label = `${provider}/${id}/${reasoningEffort ?? ""}`;
          if (label === usedModel?.label) return;
          usedModel = { label, name: modelName(id) };
          // "off" is a level too: the model does not think first. Next to its name it would only puzzle.
          onEvent({ type: "session", sessionId, model: usedModel.name, effort: reasoningEffort && reasoningEffort !== "off" ? reasoningEffort : null });
          return;
        }
        case "llm/retry":
          onEvent({ type: "note", text: `DeepSeek Harness could not reach its model and tries again: ${oneLine(data.failure?.message ?? data.error?.message ?? "", 300)}` });
          return;
        case "compaction/start":
          onEvent({ type: "progress", text: "condensing the conversation so far" });
          return;
        case "turn/start":
          started = true;
          return;
        case "turn/end":
          ended = data.reason;
          return;
        default:
      }
    };

    client.onNotification = (method, params) => {
      if (closed) return;
      lastActivityAt = Date.now();
      switch (method) {
        case "session.event":
          // A subagent at work is not one that has gone missing.
          if (params.sessionId !== sessionId) idleSince = Date.now();
          return onSessionEvent(params.event, params.sessionId === sessionId);
        case "session.status":
          if (params.sessionId !== sessionId) return;
          running = params.status === "running";
          if (!running) idleSince = Date.now();
          return;
        case "subagent.started":
          subagents.add(params.childSessionId);
          return;
        case "subagent.finished":
          subagents.delete(params.childSessionId);
          if (params.parentSessionId === sessionId) onEvent({ type: "progress", text: `subagent ${params.status ?? "finished"}: ${clipHead(textOf(params.lastAssistantMessage), 600)}` });
          return;
        default:
      }
    };

    // The add-on puts it into the running turn, at its next step; with none running it starts one.
    let telling = 0;
    const say = async (message) => {
      if (cancelled || closed) return false;
      telling += 1;
      try {
        await client.request("session/prompt", { sessionId, contentBlocks: [{ type: "text", text: message }] });
        return true;
      } catch {
        return false;
      } finally {
        telling -= 1;
      }
    };

    let stop = () => {};
    const stopped = new Promise((resolve) => {
      stop = () => {
        cancelled = true;
        resolve();
      };
    });
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });

    client.onRequest = async (method, params) => {
      if (method === "user-question/ask") {
        const questions = params?.questions ?? [];
        const review = questions.find((question) => question.id === "plan-review");
        if (review) {
          // The plan is ready. Nobody approves it here: it goes into the report.
          plan = String(review.detail ?? "").trim() || plan;
          return { cancelled: true };
        }
        onEvent({ type: "note", text: `DeepSeek asked with a form, which nobody can answer here: ${oneLine(questions.map((question) => question.question).join(" "), 300)}` });
        return { answers: questions.map(({ id }) => ({ id, selected: [], custom: NOBODY_ANSWERS })) };
      }
      if (method !== "approval/request") return refuseUnknownRequest(onEvent, method, params);

      const call = calls.get(params?.callId) ?? { kind: "approval", title: params?.toolName ?? "a tool" };
      const what = `${call.kind} ${oneLine(call.title, 160)}`;
      const reason = reasonOf(params?.reason);
      onEvent({ type: "note", text: `permission request: ${what}${reason ? ` (${oneLine(reason, 300)})` : ""}` });
      let picked = null;
      let words = "";
      const asked = Boolean(onApproval) && !cancelled;
      if (asked) {
        const answer = await onApproval({ kind: call.kind, title: call.title, cwd: null, reason, choices: CHOICES });
        if (typeof answer === "string") picked = CHOICES.find((choice) => choice.id === answer) ?? null;
        else if (typeof answer?.text === "string") words = answer.text.trim();
      }
      const allowed = Boolean(picked?.allow) && !cancelled;
      call.permission = allowed ? "allowed" : "denied";
      if (allowed) return { outcome: "allowed-once" };

      onEvent({ type: "note", text: `declined (permission ${permissionName}, ${asked ? "the user said no" : "nobody to ask"}): ${what}` });
      if (picked?.stop) setTimeout(stop, 0);
      if (words) {
        onEvent({ type: "note", text: "passing the user's words on to DeepSeek" });
        // It takes them in at its next step, right after it has seen the refusal.
        await say(relayWords(words));
      }
      return { outcome: "rejected" };
    };

    const finish = (status, error = null) => ({
      status,
      sessionId: opened ? sessionId : resumeSessionId ?? null,
      model: usedModel?.name ?? null,
      permission: permissionName,
      text: [...answers, ...(plan ? [plan] : [])].join("\n\n"),
      ending: [...(lastUntold ? answers.slice(-1) : []), ...(plan ? [plan] : [])].join("\n\n"),
      actions: [...calls.values()].map(actionOf),
      usage,
      error,
      // A turn that fails takes down what it left running, and says so.
      notes: status === "failed" && jobs.size && !notes.length ? [`Stopped along with the turn: ${[...jobs.values()].map((job) => job.label).join("; ")}`] : notes
    });

    /** One of the harness's own slash commands. It answers with what became of it. */
    const command = async (line) => {
      const { execution } = (await client.request("session/query", { sessionId, contentBlocks: [{ type: "text", text: line }] })) ?? {};
      if (execution?.result?.kind !== "success") throw new Error(`DeepSeek Harness did not accept "${line}": ${execution?.result?.text ?? "it knows no such command"}`);
    };

    const work = async () => {
      const route = routeFor(model, hello);
      try {
        await client.request("initialize", {
          cwd,
          ...route,
          ...(wantedEffort && !keep ? { reasoningEffort: wantedEffort } : {}),
          approvalRequests: true,
          capabilities: { userQuestions: true }
        });
      } catch (error) {
        throw new Error(`DeepSeek Harness rejected the model or effort (${modelId(route.provider, route.model)}${wantedEffort ? ` ${wantedEffort}` : ""}): ${error.message}`);
      }
      if (resumeSessionId) {
        try {
          await client.request("session/resume", { sessionId, permissionMode: settings.preset });
        } catch (error) {
          throw new Error(`DeepSeek Harness could not resume session ${sessionId}: ${error.message}. The turn was not run, and no new session was started in its place. If the session is gone, only a new delegate, with a new conversation, can go on.`);
        }
      } else {
        await command(`/permission ${settings.preset}`);
      }
      opened = true;
      // A session keeps the plan mode of its last turn.
      if (settings.plan || resumeSessionId) await command(settings.plan ? "/plan" : "/plan off");
      if (cancelled) return finish("cancelled");

      onListening?.(say);
      await client.request("session/prompt", { sessionId, contentBlocks: [{ type: "text", text: prompt }] });
      let failure = null;
      client.failure.catch((error) => (failure = error));
      const cutShort = await waitOut({
        product: "DeepSeek",
        waitMs: backgroundWaitMs("DELEGATE_DSH_BACKGROUND_WAIT_SEC"),
        over: () => cancelled || Boolean(failure),
        look: () => ({
          busy: !started || running || telling > 0,
          // After a turn that failed there is nothing to wait for. A subagent that could not
          // be set up is announced and never heard of again, so they have a limit as well.
          left: ended?.kind === "completed" ? [...[...jobs.values()].map((job) => job.label), ...(subagents.size ? ["a subagent"] : [])] : [],
          quietSince: lastActivityAt,
          idleSince
        }),
        onWaiting: (left) => {
          tellLast();
          onEvent({ type: "note", text: `DeepSeek ended its turn with work still going on; waiting for it: ${left.join("; ")}` });
        }
      });
      if (cutShort) notes.push(cutShort);
      if (cancelled) return finish("cancelled");
      if (failure) return finish("failed", failure.message);
      if (ended?.kind === "completed") return finish("completed");
      const why = ended?.error?.message;
      if (/no API key|not signed in|sign-in/i.test(why ?? "")) return finish("failed", `${why.replace(/[.\s]*$/, ".")} ${NOT_SIGNED_IN}`);
      return finish("failed", why ?? `DeepSeek ended its turn before it was done: ${ended?.kind ?? "no reason given"}.`);
    };

    try {
      if (!hello) return finish("cancelled");
      // The interface has no way to stop a turn. Closing the harness, below, does.
      return await Promise.race([
        work().catch((error) => {
          if (cancelled) return finish("cancelled");
          if (opened) return finish("failed", error.message);
          throw error;
        }),
        stopped.then(() => finish("cancelled"))
      ]);
    } finally {
      closed = true;
      signal?.removeEventListener("abort", stop);
      await client.close();
    }
  }
};

async function fetchCatalogue(cwd) {
  const { client, hello } = await start({ cwd, env: { DELEGATE_DSH_LIST: "1" } });
  await client.close();
  return hello;
}
