// The options a prompt may carry on its first line, and what Codex may do with them. The
// parsing is that of the Claude Code plugin (plugins/delegate/hooks/options.ts), which is a
// module Node cannot load here.
import { codexBackend } from "../scripts/lib/backends/codex.mjs";

const OPTION_AT_START = /^[ \t]*--([a-z][a-z-]*)(?:=|[ \t]+)(?:"([^"\n]*)"|'([^'\n]*)'|(\S+))/;
const NAMES = ["model", "effort", "permission", "sandbox", "resume"];

export function takeOptions(text) {
  const taken = { model: null, effort: null, permission: null, sandbox: null, resume: null, task: "" };
  const body = String(text ?? "").replace(/^\s+/, "");
  const end = body.indexOf("\n");
  let line = end === -1 ? body : body.slice(0, end);
  const rest = end === -1 ? "" : body.slice(end + 1);
  for (;;) {
    const match = OPTION_AT_START.exec(line);
    if (match === null) break;
    if (!NAMES.includes(match[1])) {
      return { error: `unknown option --${match[1]} on the prompt's first line. The options are ${NAMES.map((name) => `--${name}`).join(", ")}. A task that itself begins with two dashes should begin with a word instead.` };
    }
    taken[match[1]] = match[2] ?? match[3] ?? match[4] ?? "";
    line = line.slice(match[0].length);
  }
  taken.task = (line.trim() === "" ? rest : `${line.trim()}\n${rest}`).trim();
  return taken;
}

/** What a turn gets when its prompt asks for nothing: a hook is not told agy's own mode, so it is the least. */
export const DEFAULT_PERMISSION = "read-only";

/**
 * The options of a prompt, checked: { ...options, permission, sandbox, wider } or { error }.
 * `wider` says whether they let Codex do more than read, which the user has to allow.
 */
export function readPrompt(text) {
  const options = takeOptions(text);
  if (options.error) return options;
  if (!options.task) return { error: "the prompt has no task after its options." };
  try {
    codexBackend.settingsFor({ permission: options.permission ?? DEFAULT_PERMISSION, sandbox: options.sandbox ?? undefined });
  } catch (error) {
    return { error: error?.message ?? String(error) };
  }
  const permission = (options.permission ?? DEFAULT_PERMISSION).trim().toLowerCase().replace(/[\s_]+/g, "-");
  return { ...options, permission, wider: permission !== DEFAULT_PERMISSION };
}
