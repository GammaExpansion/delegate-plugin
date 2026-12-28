// For the agents that can end their turn with work of their own still going on (Grok and
// DeepSeek Harness). Such an agent is woken when that work ends, and takes another turn by
// itself. A message that comes just after the end of a turn starts one as well. So a
// delegate's turn is over when its agent runs nothing any more, and nothing is left that
// could wake it.
const TICK_MS = 100;
/** How long the agent must have been quiet by then. */
const SETTLE_MS = 1000;
/** At most this long in all after the first turn has ended. */
const BACKGROUND_MAX_MS = 2 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * How long a command may go on after the agent's latest turn has ended: 10 minutes, or the
 * number of seconds in the environment variable `name`. Neither agent says which of its
 * commands are servers, meant to run for good.
 */
export function backgroundWaitMs(name) {
  const seconds = Number(process.env[name]);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 10 * 60) * 1000;
}

/**
 * Waits out what an agent goes on with by itself. Resolves to a note when that was cut
 * short, and to null otherwise.
 * @param {object} options
 * @param {string} options.product           The agent's name, for the note.
 * @param {number} options.waitMs            See backgroundWaitMs.
 * @param {() => boolean} options.over       Whether to stop waiting: the turn was stopped, or the agent is gone.
 * @param {() => { busy: boolean, left: string[], quietSince: number, idleSince: number }} options.look
 *           Whether the agent is at work, what goes on in the background, when it was last
 *           heard of, and since when it has run nothing.
 * @param {(left: string[]) => void} options.onWaiting   Called once, when there is something to wait for.
 * @returns {Promise<string | null>}
 */
export async function waitOut({ product, waitMs, over, look, onWaiting }) {
  const startedAt = Date.now();
  let waiting = false;
  while (!over()) {
    const now = Date.now();
    const { busy, left, quietSince, idleSince } = look();
    if (!busy && !left.length && now - quietSince >= SETTLE_MS) return null;
    if (!busy && left.length) {
      if (!waiting) onWaiting(left);
      waiting = true;
      if (now - idleSince >= waitMs || now - startedAt >= BACKGROUND_MAX_MS) {
        return `${product} had not finished this ${Math.round((now - idleSince) / 1000)}s after its last words, so it was stopped along with the turn: ${left.join("; ")}`;
      }
    }
    await sleep(TICK_MS);
  }
  return null;
}
