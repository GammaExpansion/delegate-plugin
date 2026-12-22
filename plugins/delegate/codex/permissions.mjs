// What a delegate may do follows the Codex session that starts it. Codex sends its sandbox
// with every tool call, and whether its automatic reviewer answers for the user:
//
//   Codex session                       Claude               Antigravity        a request beyond it
//   read-only                           default              default            the user is asked
//   workspace-write                     accept-edits         accept-edits       the user is asked
//   workspace-write, approve for me     auto                 auto               declined (the agent's own
//                                                                               reviewer stands in for Codex's)
//   danger-full-access                  bypass-permissions   skip-permissions   (nothing is asked)
//
// A session this cannot make out is taken as read-only. Whether anybody can be asked is
// Codex's to know: under approval policy "never", and in `codex exec`, it declines a
// question by itself.
import { fileURLToPath } from "node:url";

const LEVELS = [
  { mode: "a read-only sandbox", claude: "default", agy: "default", approvals: "ask" },
  { mode: "a workspace-write sandbox", claude: "accept-edits", agy: "accept-edits", approvals: "ask" },
  { mode: "a workspace-write sandbox and automatic review", claude: "auto", agy: "auto", approvals: "decline" },
  { mode: "full access", claude: "bypass-permissions", agy: "skip-permissions", approvals: "decline" }
];

/** Each agent's options, from the one that may do least. */
const RANK = {
  claude: { default: 0, "accept-edits": 1, auto: 2, "bypass-permissions": 3 },
  agy: { plan: 0, default: 0, "accept-edits": 1, auto: 2, "skip-permissions": 3 }
};

/** The kind of sandbox a permission profile makes, for a session that names no sandbox mode. */
function sandboxOf(profile) {
  if (profile?.type === "disabled") return "danger-full-access";
  if (profile?.type !== "managed") return "read-only";
  const files = profile.file_system ?? {};
  if (files.type === "unrestricted") return "danger-full-access";
  return (files.entries ?? []).some((entry) => entry?.access === "write") ? "workspace-write" : "read-only";
}

/**
 * The session a tool call came from, as Codex describes it in the call's `_meta`.
 * @returns {{ threadId: string | null, cwd: string | null, level: number }}
 */
export function sessionOf(meta = {}) {
  const turn = meta["x-codex-turn-metadata"] ?? {};
  const state = meta["codex/sandbox-state-meta"] ?? meta["codex/sandbox-state"] ?? {};
  let cwd = null;
  try {
    if (typeof state.sandboxCwd === "string") cwd = state.sandboxCwd.startsWith("file:") ? fileURLToPath(state.sandboxCwd) : state.sandboxCwd;
  } catch {
    cwd = null;
  }
  const known = ["read-only", "workspace-write", "danger-full-access"];
  const sandbox = known.includes(turn.sandbox_mode) ? turn.sandbox_mode : sandboxOf(state.permissionProfile);
  const level = sandbox === "danger-full-access" ? 3 : sandbox === "workspace-write" ? (turn.auto_review_enabled === true ? 2 : 1) : 0;
  return { threadId: meta.threadId ?? turn.thread_id ?? null, cwd, level };
}

/** What the session gives a delegate. */
export function grantFor(agent, level) {
  const row = LEVELS[level] ?? LEVELS[0];
  return { permission: row[agent], approvals: row.approvals, mode: row.mode };
}

/** The option asked for by name, and whether it lets the agent do more than `permission` does. */
export function askedFor(agent, permission, asked) {
  const name = String(asked).trim().toLowerCase().replace(/[\s_]+/g, "-");
  const rank = RANK[agent];
  if (!Object.hasOwn(rank, name)) throw new Error(`${agent} has no permission option "${asked}". Its options: ${Object.keys(rank).join(", ")}.`);
  return { permission: name, wider: rank[name] > rank[permission] };
}

/** Whether `allowed`, which the user gave a conversation, includes `wanted`. */
export const covers = (agent, allowed, wanted) => allowed !== undefined && RANK[agent][wanted] <= RANK[agent][allowed];
