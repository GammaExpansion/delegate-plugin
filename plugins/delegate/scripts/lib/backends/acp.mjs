// What the backends that speak the Agent Client Protocol (agy and Grok) share: the options
// an agent puts on a permission request, and the text a tool call reports.

const KIND_ORDER = ["reject_once", "reject_always", "allow_once", "allow_always"];
const kindRank = (kind) => (KIND_ORDER.includes(kind) ? KIND_ORDER.indexOf(kind) : String(kind).startsWith("reject") ? 1.5 : 3.5);

/**
 * The answers the user is offered for a request, in the same words as Codex's: no, yes
 * once, yes for good (only where the agent itself offers allow_always), and no with the
 * turn stopped. Without an allow_once and a reject_once to stand on, the agent's own
 * options are offered as they are, refusals first.
 * @param {{ optionId: string, kind: string, name?: string }[]} options
 * @param {{ product: string, always: string }} words   the agent's name, and what a yes for good is called
 * @returns {{ id: string, label: string, allow: boolean, optionId: string | null, stop?: boolean }[]}
 */
export function choicesOf(options, { product, always: alwaysLabel }) {
  const usable = options.filter((option) => option?.optionId);
  const once = usable.find((option) => option.kind === "allow_once");
  const always = usable.find((option) => option.kind === "allow_always");
  const reject = usable.find((option) => option.kind === "reject_once");
  if (once && reject) {
    return [
      { id: "decline", label: "No, continue without it", allow: false, optionId: reject.optionId },
      { id: "accept", label: "Yes, just this once", allow: true, optionId: once.optionId },
      ...(always ? [{ id: "acceptAlways", label: alwaysLabel, allow: true, optionId: always.optionId }] : []),
      { id: "cancel", label: `No, and stop ${product}`, allow: false, optionId: reject.optionId, stop: true }
    ];
  }
  const own = [...usable]
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind))
    .map((option) => ({ id: option.optionId, label: option.name || option.kind, allow: String(option.kind).startsWith("allow"), optionId: option.optionId }));
  // Without a refusal of the agent's own, one is added in front: it answers "cancelled".
  if (!own.some((choice) => !choice.allow)) own.unshift({ id: "decline", label: "No, continue without it", allow: false, optionId: null });
  return own.slice(0, 4);
}

/** The text a tool call reports, if any (ACP puts it in `content`). */
export function toolText(update) {
  const parts = [];
  for (const entry of update.content ?? []) {
    const inner = entry?.content ?? entry;
    if (inner?.type === "text" && typeof inner.text === "string") parts.push(inner.text);
  }
  return parts.join("\n");
}
