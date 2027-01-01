// How the plugin answers a model request of a delegate's loop in place of the model.
//
// A subagent hands its report to its caller in one of two ways. Where Claude Code offers it
// the SubagentHandback tool (in auto mode), by calling that tool with { message }, which
// ends its run; elsewhere its last words are its report. In the first case the message is a
// notice, and the report takes its place as it is delivered. register.tsx picks the way for
// each run; should a hand-back call come back as an error all the same, the step after it
// says the report as words.
//
// A turn takes many steps. While the backend works, each step is a row: a call of the Bash
// tool that this plugin writes. It runs one command, the bridge's `wait`, which returns
// when the delegate has done something more; where that command cannot be run, the plugin
// answers the call itself. Claude Code shows such a call by its description and lists it
// among the agent's tasks, so the rows read as what the delegate did, one after the other,
// and no step is long enough to be taken for a stalled agent. What the delegate says on the
// way goes before the next row, as text.

import type { EngineInterface, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'

type Step = AsyncGenerator<TurnStepChunk, TurnStepResult>

const HANDBACK = 'SubagentHandback'

function newToolUseId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return `toolu_dlg${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`
}

/** The report as a call of the hand-back tool. Returns the call's id, to check its result. */
export async function* handBack(e: TurnStepInput, report: string, onId: (id: string) => void): Step {
  const id = newToolUseId()
  onId(id)
  const input = { message: report }
  yield { kind: 'tool', index: 0, id, name: HANDBACK }
  yield { kind: 'input', index: 0, json: JSON.stringify(input) }
  yield { kind: 'stop', stopReason: 'tool_use', usage: null }
  return { turnId: e.turnId, index: e.index, answer: '', toolUses: [{ name: HANDBACK, input }], stopReason: 'tool_use', usage: null }
}

/** The report as the turn's last words. */
export async function* say(e: TurnStepInput, text: string): Step {
  yield { kind: 'text', index: 0, text }
  yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: 'end_turn', usage: null }
}

/** What a row carries as its command when the plugin answers it itself: a shell no-op, should anything ever run it. */
const HELD_ROW = ': progress of the delegate - this row runs no command'

/**
 * A stretch of the delegate's work as a row, titled with what it did last. `words` is what
 * the delegate has said since the last row: it goes before this one, as a model's words go
 * before its call. `command` is what the row runs; left out, the row runs nothing and is
 * answered by the plugin. Returns the call's id through `onId`.
 */
export async function* row(e: TurnStepInput, words: string, title: string, onId: (id: string) => void, command?: string): Step {
  const id = newToolUseId()
  onId(id)
  const index = words === '' ? 0 : 1
  if (words !== '') yield { kind: 'text', index: 0, text: words }
  const input = command === undefined ? { command: HELD_ROW, description: title } : { command, description: title, timeout: 150_000 }
  yield { kind: 'tool', index, id, name: 'Bash' }
  yield { kind: 'input', index, json: JSON.stringify(input) }
  yield { kind: 'stop', stopReason: 'tool_use', usage: null }
  return { turnId: e.turnId, index: e.index, answer: words, toolUses: [{ name: 'Bash', input }], stopReason: 'tool_use', usage: null }
}

const NOTICE_AT_MOST = 1000

/**
 * What the model hands back for a report: the report itself where it is short, else its
 * headline and where the rest is kept. The caller is given the report in its place; should
 * that ever fail, this says how to get it.
 */
export function noticeOf(report: string): string {
  const [headline = '', second = ''] = report.split('\n')
  const id = /\btask-[a-z0-9]+$/.exec(headline)?.[0]
  if (report.length <= NOTICE_AT_MOST || id === undefined) return report
  return [headline, ...(second.startsWith('session: ') ? [second] : []), '', `The turn has ended. Its full report is on record: the delegate plugin's result tool prints it for ${id}.`].join('\n')
}

/** Nothing more to say: the report went through the hand-back tool. */
export async function* endTurn(e: TurnStepInput): Step {
  yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
}

/**
 * Whether the hand-back call `id` came back as an error (no such tool, or refused). Where
 * the conversation cannot be read, it is taken as failed: the report is then said once
 * more, rather than lost.
 */
export async function handBackFailed($: EngineInterface, agentId: string, id: string): Promise<boolean> {
  const read = await $.session.messages({ agentId, last: 4 })
  if ('deny' in read) return true
  for (const message of read) {
    for (const result of message.toolResults ?? []) {
      if (result.tool_use_id === id) return result.isError
    }
  }
  return false
}

/** The newest thing said to the delegate: the task, or a follow-up sent with SendMessage. */
export async function latestMessage($: EngineInterface, agentId: string): Promise<string> {
  const read = await $.session.messages({ agentId, last: 6 })
  if ('deny' in read) return ''
  for (let i = read.length - 1; i >= 0; i--) {
    const message = read[i]
    // A row's result is a user message too, and is no word to the delegate.
    if (message !== undefined && message.role === 'user' && message.text.trim() !== '' && !message.toolResults?.length) {
      return message.text
    }
  }
  return ''
}

const WRAPPED = /^The [^\n]* while you were working:\n/

/**
 * What was said, out of the text Claude Code puts around a message that arrives while its
 * reader works. Where that wording is not the known one, the message stays inside it.
 */
export function deliveredText(row: string): string {
  const text = row
    .trim()
    .replace(/^<system-reminder\b[^>]*>/, '')
    .replace(/<\/system-reminder\b[^>]*>$/, '')
    .trim()
  if (!WRAPPED.test(text)) return text
  return text
    .replace(WRAPPED, '')
    .replace(/\n\n(?:This is how Claude Code surfaces|Address (?:this|the message above))[^\n]*$/, '')
    .trim()
}

const FROM_CLAUDE = '↳ **Claude:**'

/** A line that Markdown reads as the start of a block: nothing can stand before it. */
const STARTS_BLOCK = /^(?:[-*+]\s|[>|]|#{1,6}\s|\d+[.)]\s|```|~~~)/

/** Text on the right: Markdown has no words for that but a table whose only column is aligned right. */
function onTheRight(text: string): string {
  const cell = text
    .trim()
    .replaceAll(/\\?\|/g, '\\|')
    .replaceAll(/[^\S\n]*\n[^\S\n]*/g, '\n')
    .replaceAll(/\n{2,}/g, '<br><br>')
    .replaceAll('\n', '<br>')
  return `| |\n|---:|\n| ${cell} |`
}

/** A text cut where a code block or a table begins or ends, which no table's cell can hold. */
function cutAtBlocks(text: string): { text: string; isBlock: boolean }[] {
  const pieces: { text: string; isBlock: boolean }[] = []
  let fence = ''
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    const isBlock = fence !== '' || mark !== '' || /^\s*\|/.test(line)
    if (fence === '') fence = mark
    else if (mark.startsWith(fence) && line.trim() === mark) fence = ''
    const last = pieces.at(-1)
    if (last?.isBlock === isBlock) last.text += `\n${line}`
    else pieces.push({ text: line, isBlock })
  }
  // Left open, a code block would take in whatever is said next.
  const last = pieces.at(-1)
  if (fence !== '' && last !== undefined) last.text += `\n${fence}`
  return pieces.filter(piece => piece.text.trim() !== '')
}

/**
 * What Claude said to a delegate, as the subagent's own view shows it: under Claude's
 * name, since the delegate's words stand there too. Where that view is an app's, it stands
 * on the right, as what a person typed does in a chat, with its code blocks and tables as
 * they are, across the whole width. A terminal would draw the frame of the table that
 * takes, so there it stays on the left.
 */
export function saidByClaude(text: string, inApp: boolean): string {
  const said = text.trim()
  if (!inApp) return `${FROM_CLAUDE}${STARTS_BLOCK.test(said) ? '\n\n' : ' '}${said}`
  const pieces = cutAtBlocks(said)
  const named = pieces[0]?.isBlock === false ? [{ ...pieces[0], text: `${FROM_CLAUDE} ${pieces[0].text}` }, ...pieces.slice(1)] : [{ text: FROM_CLAUDE, isBlock: false }, ...pieces]
  return named.map(piece => (piece.isBlock ? piece.text : onTheRight(piece.text))).join('\n\n')
}

/**
 * Whether the session is shown in no terminal. Where nothing shows it at this moment, as
 * when an app has gone to the background, it is an app that will show it later.
 */
export async function isInApp($: Pick<EngineInterface, 'session'>): Promise<boolean> {
  return !(await $.session.surfaces()).includes('terminal')
}
