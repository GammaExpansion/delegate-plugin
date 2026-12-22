// The delegate turns this Codex session runs, each through scripts/bridge.mjs: the request
// goes in on stdin, events come back as JSON lines, and answers and messages go back as files
// in the control directory the bridge names first. (hooks/bridge.ts does the same for Claude
// Code.) A turn runs on by itself; `wait` in server.mjs looks at it from here.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { oneLine } from "../scripts/lib/text.mjs";

export const BRIDGE = fileURLToPath(new URL("../scripts/bridge.mjs", import.meta.url));

// The bridge stops a turn that this server has not followed for so long: Codex was killed.
const LEASE_SEC = 60;
const FOLLOW_MS = 10_000;

/** The one line a backend event makes as progress, or null for none. */
function activityOf(event) {
  switch (event.type) {
    case "message":
      return `message: ${oneLine(event.text, 160)}`;
    case "action": {
      const { kind, title, status, exitCode } = event.action;
      const exit = exitCode === undefined || exitCode === null ? "" : ` (exit ${exitCode})`;
      return oneLine(`${kind}${status ? ` ${status}` : ""}${exit}: ${title}`, 160);
    }
    case "progress":
    case "note":
      return oneLine(event.text, 160);
    default:
      return null;
  }
}

export class Turn {
  /**
   * @param {object} request   The bridge's TurnRequest (see scripts/bridge.mjs).
   * @param {{ env: Record<string, string | undefined>, name: string, threadId: string | null,
   *   onChange: (turn: Turn) => void }} options
   */
  constructor(request, { env, name, threadId, onChange }) {
    this.agent = request.backend;
    this.name = name;
    this.threadId = threadId;
    this.cwd = request.cwd;
    this.startedAt = Date.now();
    this.id = null;
    this.sessionId = request.resumeSessionId ?? null;
    this.model = request.model ?? null;
    this.activity = "starting";
    /** The report for Codex once the turn is over. */
    this.report = null;
    this.reported = false;
    /** Requests for approval that nobody has been asked about yet. */
    this.questions = [];
    this.messages = 0;
    this.told = new Set();
    this.onChange = onChange;
    this.controlDir = null;
    this.token = null;

    /** Resolves once the turn has an id, or has failed before it got one. */
    this.ready = new Promise((resolve) => (this.markReady = resolve));
    this.child = spawn(process.execPath, [BRIDGE, "run"], { cwd: request.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.stdin.on("error", () => {});
    this.child.stdin.end(JSON.stringify({ ...request, leaseSec: LEASE_SEC }));
    let stderr = "";
    this.child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => this.#handle(line));
    this.exited = new Promise((resolve) => {
      const ended = (why) => {
        clearInterval(this.following);
        if (this.report === null) this.#end(`[delegate] ${this.name} · failed\nerror: ${why}`);
        this.markReady();
        resolve();
      };
      this.child.on("error", (error) => ended(`the bridge could not run: ${error.message}`));
      this.child.on("close", () => ended(`the bridge ended without a result.${stderr.trim() ? `\n${stderr.trim().split("\n").slice(-6).join("\n")}` : ""}`));
    });
    this.following = setInterval(() => this.#write("alive"), FOLLOW_MS);
  }

  get running() {
    return this.report === null;
  }

  /** "Claude (claude-opus-5-6) · 12s · running command: npm test" */
  get line() {
    return `${this.name}${this.model ? ` (${this.model})` : ""} · ${Math.round((Date.now() - this.startedAt) / 1000)}s · ${this.activity}`;
  }

  /** Says something more to the agent. Resolves to whether it was told before its turn ended. */
  async say(text) {
    const id = (this.messages += 1);
    this.#write(`message-${id}.json`, { text });
    while (this.running && !this.told.has(id)) await new Promise((resolve) => setTimeout(resolve, 100));
    return this.told.has(id);
  }

  answer(id, answer) {
    this.#write(`answer-${id}.json`, answer ?? {});
  }

  /** Interrupts the agent; the turn then ends with a report of how far it got. */
  stop() {
    this.#write("cancel");
  }

  kill() {
    if (this.child.exitCode === null) this.child.kill("SIGTERM");
  }

  #end(report) {
    this.report = report;
    this.questions = [];
    this.onChange(this);
  }

  #write(name, more = {}) {
    if (!this.controlDir || !this.running) return;
    // Written beside its place and moved in, so that the bridge never reads half a file.
    const file = path.join(this.controlDir, name);
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ token: this.token, ...more }), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch {
      // The turn has just ended, and its directory with it.
    }
  }

  #handle(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    switch (event.type) {
      case "ready":
        this.controlDir = event.controlDir;
        this.token = event.token;
        this.id = event.jobId;
        this.markReady();
        break;
      case "event":
        if (event.event.type === "session") {
          this.sessionId = event.event.sessionId;
          this.model = event.event.model ?? this.model;
        }
        this.activity = activityOf(event.event) ?? this.activity;
        break;
      case "approval":
        this.questions.push({ id: event.id, request: event.request });
        this.activity = `asks to go on with ${event.request.kind}: ${oneLine(event.request.title, 120)}`;
        break;
      case "told":
        this.told.add(event.id);
        break;
      case "result":
        this.sessionId = event.result.sessionId ?? this.sessionId;
        this.#end(event.report);
        return;
      case "error":
        this.#end(`[delegate] ${this.name} · failed\nerror: ${event.message}`);
        return;
      default:
        return;
    }
    this.onChange(this);
  }
}
