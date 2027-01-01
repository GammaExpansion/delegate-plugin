// delegate: Codex, Antigravity, Grok and DeepSeek as Claude Code subagents.
//
// The agent types delegate:codex, delegate:agy, delegate:grok and delegate:dsh are ordinary subagents:
// Claude starts them with the Agent tool, continues them with SendMessage, runs them in
// the background or in a worktree, and stops them, all as it does any subagent. Their
// model does none of the work. The model requests of their loops are answered here: the
// turn goes to the backend through scripts/bridge.mjs, and the backend's answer comes back
// as the subagent's report. In auto mode the model is asked once per turn, to make the call
// that hands the turn back: Claude Code's review of a subagent's work wants a call of the
// model's. It hands back a notice, and the report is delivered in the notice's place.
//
// A turn runs on between the steps of its subagent's loop (Run, below). While it does,
// each step is answered with a row: a Bash call written here that runs the bridge's `wait`
// and so returns when the delegate has done something more. The rows are what the user
// sees the delegate do, they are listed among the agent's tasks, and they keep every step
// short. Where the command cannot be run, the row is answered here and runs nothing.
//
// What a delegate may do follows the permission mode of the conversation that started or
// continued it (permissions.ts), read from the spawn on every turn.
//
// What must outlive a reload of this module is in $.state: each delegate's latest spawn,
// each turn taken on, and the progress drawn under the Agent row. A turn in flight does
// not outlive one: its bridge ends with the module, and the turn's record says so.

import type { EngineInterface, Register, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'
import type { Progress, SpawnRecord, TurnRecord } from '../types'
import { AGENT_NAME, AGENT_SPECS, BACKENDS, PRODUCT, backendOfType, labelOf, titleOf } from './agents'
import { deliveredText, endTurn, handBack, handBackFailed, isInApp, latestMessage, noticeOf, row, saidByClaude, say } from './answer'
import { oneLine, runTurn, type ApprovalAnswer, type ApprovalRequest, type TurnControl } from './bridge'
import { takeOptions } from './options'
import { askedFor, covers, describe, grantFor, type Allowance, type Backend, type Grant } from './permissions'

/** A delegate conversation, kept across sessions so that a resumed one can go on. */
type Conversation = { backend: Backend; sessionId: string; model: string | null; effort: string | null; at: number }

/**
 * A delegate turn in flight, from the step that started it to the step that reports it.
 * It lives in this module alone: a reload ends it.
 */
type Run = {
  turnId: string
  spawn: SpawnRecord | undefined
  startedAt: number
  /** "Codex Agent (gpt-6.2-astra)", once the backend has named its model. */
  label: string
  /** What the delegate did last, for the next row's title. */
  line: string
  /** What the delegate has said since the last row, to be shown before the next one. */
  words: string[]
  /** The directory the bridge runs in, and so where its record is looked for. */
  cwd: string | null
  /** The bridge's handle on the turn, once it is up. */
  control: TurnControl | null
  /** How far into the turn's log the rows have shown. */
  offset: number
  /**
   * The row calls written for this turn, by id: one that runs the bridge's `wait`, or one
   * held here and answered by this module. No other Bash call of a delegate is let through.
   */
  rows: Map<string, 'run' | 'held'>
  /** Whether rows still run their command; false once one could not, for the rest of the turn. */
  runsRows: boolean
  /**
   * What was said to the subagent while the turn ran: as it came, what of it goes to the
   * backend, whether the backend has been told, and what the report should say if it has.
   */
  messages: { said: string; text: string; told: boolean; note: string | null }[]
  /** Messages that could not be passed on at all, as the report says it. */
  refused: string[]
  /** Messages seen at `session.receive` whose row in the conversation is still to come. */
  received: { kind: string; text: string }[]
  /** The delegate's last words, until they are shown between the rows; empty where they have been. */
  ending: string
  /** Goes on with the conversation once the backend's turn has completed, for what came as it ended. */
  goOn: ((task: string) => Promise<string | null>) | null
  /** The reports of the backend's turns before the last one, with what made it go on. */
  before: string[]
  /** The whole report, once it is on its way back. */
  report: string | null
  stopped: boolean
  /** Whether the report goes back through the hand-back tool (auto mode), once that is known. */
  viaTool: boolean | null
  /** The row whose result is the notice that the model hands back (noticeOf). */
  reportRow: string | null
  /** How the turn ended: its report, null for a stopped one, or what went wrong here. */
  settled: { text: string | null } | { error: unknown } | null
  done: Promise<void>
}

/** The turn each delegate has in flight, by agent. */
const runs = new Map<string, Run>()

/** What Claude said to a delegate that has no turn in flight, by agent: shown once the turn it starts is. */
const saidBefore = new Map<string, string[]>()

/** The report of each delegate whose notice is on its way back, by agent: it is delivered in the notice's place. */
const reports = new Map<string, string>()

/** Agents found not to be delegates, so that their steps are passed on without a lookup. */
const notOurs = new Set<string>()
/**
 * Whether a delegate's run was offered the hand-back tool, by agent, where Claude Code asked
 * about it. Outside auto mode the tool is not on a subagent's list at all, and nothing is
 * asked: its last words are its report. In auto mode the tool is offered, and may not be
 * asked about either. So a run nobody asked about hands back in auto mode only.
 */
const handBackOffered = new Map<string, boolean>()

const CONVERSATIONS_KEPT = 200
// A turn that nothing has followed for this long is stopped by its bridge. A row follows it
// when it starts, and no row lasts longer than a minute and a half.
const LEASE_SEC = 240
// How much of the log one row's result holds.
const ROW_TEXT_AT_MOST = 6000
const conversationKey = (agentId: string) => `conversation:${agentId}`
// What the user allowed a conversation for good goes by the backend's session, not by the
// subagent, so that it holds when the conversation is continued from a later Claude session.
const allowanceKey = (backend: Backend, sessionId: string) => `allowed:${backend}:${sessionId}`

/** How much of what a delegate asks to do is shown; anything longer can only be declined. */
const SHOWN_AT_MOST = 2000

const MODELS_TOOL = [
  'Lists the model ids and reasoning efforts that the delegate:codex (OpenAI Codex), delegate:agy (Google Antigravity), delegate:grok (Grok Build) and delegate:dsh (DeepSeek Harness) subagents accept.',
  'Use it before picking a model for a delegate with --model on the first line of its prompt, before guessing an id, and before saying that a model does not exist.',
].join(' ')

const failed = (backend: Backend, error: string) => `[delegate] ${AGENT_NAME[backend]} · failed\nerror: ${error}`

async function spawnOf($: EngineInterface, agentId: string): Promise<SpawnRecord | undefined> {
  return (await $.state.get({ plugin: 'delegate', key: 'spawn', id: agentId })).value
}

async function turnOf($: EngineInterface, turnId: string): Promise<TurnRecord | undefined> {
  return (await $.state.get({ plugin: 'delegate', key: 'turn', id: turnId })).value
}

async function setTurn($: EngineInterface, turnId: string, record: TurnRecord): Promise<void> {
  await $.state.set({ plugin: 'delegate', key: 'turn', id: turnId }, record)
}

async function delegateOf($: EngineInterface, agentId: string | undefined): Promise<Backend | undefined> {
  if (agentId === undefined || notOurs.has(agentId)) return undefined
  const known = await spawnOf($, agentId)
  if (known !== undefined) return known.backend
  const info = (await $.agent.list()).find(agent => agent.id === agentId)
  const backend = backendOfType(info?.type)
  if (backend === undefined && info !== undefined) notOurs.add(agentId)
  return backend
}

/**
 * The delegate's spawn record. Its first step can come before the agent.spawn hook has
 * written it, so it is waited for a little, and taken as unknown (default mode) after that.
 */
async function awaitSpawn($: EngineInterface, agentId: string): Promise<SpawnRecord | undefined> {
  for (let tries = 0; tries < 20; tries++) {
    const record = await spawnOf($, agentId)
    if (record !== undefined) return record
    await $.clock.sleep(100)
  }
  return undefined
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

async function loadConversation($: EngineInterface, agentId: string): Promise<Conversation | undefined> {
  const value = await $.store.get(conversationKey(agentId))
  return typeof value === 'object' && value !== null && 'sessionId' in value ? (value as Conversation) : undefined
}

/** Keeps the newest CONVERSATIONS_KEPT of the store's entries of one kind. */
async function prune($: EngineInterface, prefix: string): Promise<void> {
  const keys = (await $.store.keys()).filter(key => key.startsWith(prefix))
  if (keys.length <= CONVERSATIONS_KEPT + 20) return
  const dated = await Promise.all(keys.map(async key => ({ key, at: ((await $.store.get(key)) as { at?: number } | undefined)?.at ?? 0 })))
  dated.sort((a, b) => a.at - b.at)
  for (const { key } of dated.slice(0, dated.length - CONVERSATIONS_KEPT)) await $.store.delete(key)
}

async function saveConversation($: EngineInterface, agentId: string, conversation: Conversation): Promise<void> {
  await $.store.set(conversationKey(agentId), conversation)
  await prune($, 'conversation:')
}

async function loadAllowance($: EngineInterface, backend: Backend, sessionId: string): Promise<Allowance | undefined> {
  const value = await $.store.get(allowanceKey(backend, sessionId))
  return typeof value === 'object' && value !== null && 'permission' in value ? (value as Allowance) : undefined
}

async function saveAllowance($: EngineInterface, backend: Backend, sessionId: string, allowed: Allowance): Promise<void> {
  await $.store.set(allowanceKey(backend, sessionId), { permission: allowed.permission, sandbox: allowed.sandbox, at: Date.now() })
  await prune($, 'allowed:')
}

/** What a request asks for, in words that say what kind of thing it is. */
function wantsTo(request: ApprovalRequest, subject: string): string {
  switch (request.kind) {
    case 'command':
      return `run \`${subject}\`${request.cwd ? ` in ${request.cwd}` : ''}`
    case 'input':
      return `send input to the running command \`${subject}\``
    case 'network':
      return `reach ${subject}`
    case 'permissions':
      return `get more permissions: ${subject}`
    case 'edit':
      return `edit ${subject}`
    default:
      return `do this (${request.kind}): ${subject}`
  }
}

/**
 * Puts a delegate's request to the user in the engine's own question dialog, with the
 * agent's own answers to pick from (declining ones first, so that an answer the user did
 * not pick themselves never allows). A request too long to show in full can only be
 * declined. The dialog also takes free text, which no agent takes as an answer: it declines
 * the request, and the words are passed on to the agent. Words, and a dialog closed without
 * an answer, are noted for the report.
 */
async function askUser(
  $: EngineInterface,
  backend: Backend,
  request: ApprovalRequest,
  show: (line: string) => void,
  note: (line: string) => void,
): Promise<ApprovalAnswer> {
  const cut = request.title.length > SHOWN_AT_MOST
  const what = wantsTo(request, cut ? `${request.title.slice(0, SHOWN_AT_MOST)}…` : request.title)
  const short = oneLine(wantsTo(request, request.title), 300)
  const why = request.reason ? ` (${oneLine(request.reason, 300)})` : ''
  const choices = request.choices.slice(0, 4).filter(choice => !cut || !choice.allow)
  if (choices.length < 2) {
    note(`${AGENT_NAME[backend]} asked to ${short}, which could not be put to the user, so it was declined.`)
    return null
  }
  const ending = cut
    ? `It is too long to show in full, so it can only be declined.`
    : `Allow it? Or type what ${PRODUCT[backend]} should do instead.`
  show(`waiting for you: ${oneLine(what, 100)}`)
  try {
    const answer = await $.ui.ask(`${AGENT_NAME[backend]} wants to ${what}${why}. ${ending}`, {
      header: PRODUCT[backend],
      options: choices.map(choice => choice.label),
    })
    const picked = choices.find(choice => choice.label === answer)
    if (picked !== undefined) {
      if (picked.stop === true) note(`the user did not allow ${AGENT_NAME[backend]} to ${short}, and stopped it.`)
      return { choice: picked.id }
    }
    note(`the user did not allow ${AGENT_NAME[backend]} to ${short}, and wrote: "${oneLine(answer, 300)}". The words were passed on to ${PRODUCT[backend]}.`)
    return { text: answer }
  } catch {
    // Dismissed, or nobody to ask (claude -p).
    note(`asked whether ${AGENT_NAME[backend]} may ${short}, the question was closed without an answer, so it was declined.`)
    return null
  }
}

/**
 * Puts it to the user when a task asks for more than the conversation's mode gives: a
 * higher option, or commands run without the sandbox. Only their pick of Allow takes it,
 * for this one turn; anything else keeps the mode's grant. In dontAsk mode nobody is asked.
 */
async function confirmWider(
  $: EngineInterface,
  backend: Backend,
  task: string,
  base: Grant,
  wanted: Grant,
  note: (line: string) => void,
): Promise<{ grant: Grant; always: boolean }> {
  const from = describe(backend, base)
  const to = describe(backend, wanted)
  if (base.mode === 'dontAsk') {
    note(`the task asked for ${to}, more than ${base.mode} mode gives, and nobody is asked in that mode, so it ran with ${from}.`)
    return { grant: base, always: false }
  }
  const keep = `Keep ${from}`
  const allow = `Allow ${to} for this turn`
  const always = `Always allow ${to} in this conversation with ${AGENT_NAME[backend]}`
  try {
    const answer = await $.ui.ask(
      `This conversation is in ${base.mode} mode, which gives ${AGENT_NAME[backend]} ${from}. The task "${oneLine(task, 160)}" asks for ${to}. Allow that?`,
      // Keep first, so that an answer the user did not pick themselves never widens.
      { header: PRODUCT[backend], options: [keep, allow, always] },
    )
    if (answer === allow) {
      note(`ran with ${to}, which the task asked for and the user allowed for this turn (${base.mode} mode gives ${from}).`)
      return { grant: wanted, always: false }
    }
    if (answer === always) {
      note(`ran with ${to}, which the task asked for and the user allowed for the rest of this conversation with ${AGENT_NAME[backend]} (${base.mode} mode gives ${from}).`)
      return { grant: wanted, always: true }
    }
    note(
      answer === keep
        ? `the task asked for ${to}; the user kept ${from}.`
        : `the task asked for ${to}; the user answered "${oneLine(answer, 200)}", so it ran with ${from}.`,
    )
  } catch {
    note(`the task asked for ${to}; the question was closed without an answer, so it ran with ${from}.`)
  }
  return { grant: base, always: false }
}

/** The report with lines added under its headline and its session line. */
function withNotes(report: string, notes: string[]): string {
  if (notes.length === 0) return report
  const lines = report.split('\n')
  const at = lines[1]?.startsWith('session: ') ? 2 : 1
  return [...lines.slice(0, at), ...notes.map(line => `note: ${line}`), ...lines.slice(at)].join('\n')
}

/** Runs one turn of a delegate on its backend and returns the report, or null if it was stopped. */
async function runDelegate(
  $: EngineInterface,
  agentId: string,
  backend: Backend,
  run: Run,
): Promise<string | null> {
  const spawn = run.spawn
  const leading = takeOptions(await latestMessage($, agentId))
  if ('error' in leading) return failed(backend, leading.error)
  if (leading.task === '') return failed(backend, 'the prompt holds no task.')
  const before = await loadConversation($, agentId)
  if (leading.resume !== null && before !== undefined && before.sessionId !== leading.resume) {
    return failed(backend, `this delegate already has a conversation (session ${before.sessionId}), and one delegate is one conversation. Start a new delegate with --resume ${leading.resume} to continue that one.`)
  }
  const notes: string[] = []
  let grant = grantFor(backend, spawn?.mode ?? undefined)
  // The session this turn continues, where it is known before the backend opens it.
  const continued = leading.resume ?? before?.sessionId ?? null
  // What the user allowed for good in this turn, to be kept once the session has an id.
  let newlyAllowed: Allowance | null = null
  if (leading.permission !== null || leading.sandbox !== null) {
    const asked = askedFor(backend, grant, leading.permission, leading.sandbox)
    if ('error' in asked) return failed(backend, asked.error)
    const allowed = asked.wider && continued !== null ? await loadAllowance($, backend, continued) : undefined
    if (!asked.wider) {
      grant = asked.grant
    } else if (allowed !== undefined && covers(backend, allowed, asked.grant)) {
      notes.push(`ran with ${describe(backend, asked.grant)}, which the user allowed for this conversation earlier (${grant.mode} mode gives ${describe(backend, grant)}).`)
      grant = asked.grant
    } else {
      run.line = `asking you whether to allow ${describe(backend, asked.grant)}`
      const answer = await confirmWider($, backend, leading.task, grant, asked.grant, line => notes.push(line))
      grant = answer.grant
      if (answer.always) newlyAllowed = { permission: grant.permission, sandbox: grant.sandbox }
    }
  }
  if (newlyAllowed !== null && continued !== null) await saveAllowance($, backend, continued, newlyAllowed)

  const model = leading.model ?? before?.model ?? null
  const effort = leading.effort ?? before?.effort ?? null
  const info = (await $.agent.list()).find(agent => agent.id === agentId)
  const cwd = info?.cwd ?? (await $.session.cwd())
  if (!(await $.fs.exists(cwd))) {
    return failed(backend, `the directory this delegate works in is gone: ${cwd}. Claude Code removes a worktree a delegate left unchanged; start a new delegate.`)
  }

  const startedAt = run.startedAt
  run.cwd = cwd
  run.label = labelOf(backend, model, null)
  const show = (status: Progress['status'], line: string) => {
    run.line = line
    if (spawn === undefined) return
    const value: Progress = { agent: run.label, status, line, startedAt, endedAt: status === 'running' ? null : Date.now() }
    $.state.set({ plugin: 'delegate', key: 'progress', id: spawn.rowId }, value).catch(() => {})
  }
  show('running', 'starting')

  const turn = async (prompt: string, resumeSessionId: string | null): Promise<string | null> => {
    const outcome = await runTurn(
      $,
      {
        backend,
        cwd,
        prompt,
        permission: grant.permission,
        sandbox: grant.sandbox,
        approvals: grant.approvals,
        mode: grant.mode,
        model,
        effort,
        resumeSessionId,
        leaseSec: LEASE_SEC,
      },
      {
        onReady: control => {
          run.control = control
          if (run.stopped) void control.cancel()
          run.messages.forEach((message, at) => void control.tell(at + 1, message.text))
        },
        onTold: id => {
          const message = run.messages[id - 1]
          if (message !== undefined) message.told = true
        },
        onSession: async (sessionId, usedModel, usedEffort) => {
          run.label = labelOf(backend, usedModel ?? model, usedEffort)
          show('running', 'started')
          // The model and effort kept are the ones asked for, so that a conversation left
          // to the backend's default stays on it.
          await saveConversation($, agentId, { backend, sessionId, model, effort, at: Date.now() })
          // A conversation that began with this turn has its id only now.
          if (newlyAllowed !== null && continued === null) await saveAllowance($, backend, sessionId, newlyAllowed)
        },
        onActivity: line => show('running', line),
        onMessage: text => void run.words.push(text),
        onApproval: request =>
          grant.approvals === 'ask'
            ? askUser($, backend, request, line => show('running', line), line => notes.push(line))
            : Promise.resolve(null),
      },
    )

    if (run.stopped) {
      show('cancelled', 'stopped')
      return null
    }
    show(outcome.status ?? 'failed', outcome.error === null ? (outcome.status ?? 'done') : oneLine(outcome.error, 100))
    const { sessionId } = outcome
    run.ending = outcome.ending
    if (outcome.status === 'completed' && sessionId !== null) {
      run.goOn = task => {
        show('running', 'starting')
        return turn(task, sessionId)
      }
    }
    return withNotes(outcome.report ?? failed(backend, outcome.error ?? 'unknown'), notes.splice(0))
  }
  return turn(leading.task, continued)
}

/** Whether this run of the delegate hands its report back through the tool, or says it. */
function handsBack(agentId: string, spawn: SpawnRecord | undefined): boolean {
  const asked = handBackOffered.get(agentId)
  handBackOffered.delete(agentId)
  return asked ?? spawn?.mode === 'auto'
}

/** Gives the report: through the hand-back tool where the run is offered it, else as words. */
async function* report($: EngineInterface, e: TurnStepInput, agentId: string, spawn: SpawnRecord | undefined, text: string) {
  if (!handsBack(agentId, spawn)) {
    await setTurn($, e.turnId, { handBackId: null, report: text })
    return yield* say(e, text)
  }
  return yield* handBack(e, text, id => void setTurn($, e.turnId, { handBackId: id, report: text }).catch(() => {}))
}

/** Starts a delegate's turn. It runs on after the step that started it has been answered. */
function startRun($: EngineInterface, turnId: string, agentId: string, backend: Backend, spawn: SpawnRecord | undefined): Run {
  const run: Run = {
    turnId,
    spawn,
    startedAt: Date.now(),
    label: labelOf(backend, null, null),
    line: 'starting',
    words: saidBefore.get(agentId) ?? [],
    cwd: null,
    control: null,
    offset: 0,
    rows: new Map(),
    runsRows: true,
    messages: [],
    refused: [],
    received: [],
    ending: '',
    goOn: null,
    before: [],
    report: null,
    stopped: false,
    viaTool: null,
    reportRow: null,
    settled: null,
    done: Promise.resolve(),
  }
  saidBefore.delete(agentId)
  settle(run, runDelegate($, agentId, backend, run))
  return run
}

function settle(run: Run, turn: Promise<string | null>): void {
  run.settled = null
  run.done = turn.then(
    text => void (run.settled = { text }),
    (error: unknown) => void (run.settled = { error }),
  )
}

/**
 * Goes on, in the same conversation, with what came too late for the backend's turn: the
 * subagent has not ended, and whoever spoke to it waits for an answer.
 */
function goOnWithLate(run: Run, goOn: (task: string) => Promise<string | null>, report: string): void {
  const late = run.messages.filter(message => !message.told)
  run.messages = run.messages.filter(message => message.told)
  run.before.push(
    withNotes(report, messageNotes(run)),
    `As that turn ended, the delegate was told ${late.map(({ said }) => `"${oneLine(said, 200)}"`).join(' and ')}, and went on:`,
  )
  run.messages = []
  run.refused = late.flatMap(({ note }) => (note === null ? [] : [note]))
  run.goOn = null
  run.reportRow = null
  run.report = null
  run.control = null
  run.offset = 0
  settle(run, goOn(late.map(({ text }) => text).join('\n\n')))
}

/**
 * Gives a turn a moment to start: one that fails at once (a bad option, a session that is
 * gone) is then over, and one that starts has its bridge up, so that its first row can run.
 */
async function startSoon($: EngineInterface, run: Run): Promise<void> {
  for (let waited = 0; run.settled === null && run.control === null && waited < 2000; waited += 100) await $.clock.sleep(100)
}

/** Stops a turn in flight: its bridge interrupts the backend and records how far it got. */
function stopRun(run: Run): void {
  if (run.stopped) return
  run.stopped = true
  void run.control?.cancel()
}

/** A short wait that a hook's own time does not count: only a `$` call's wait is free. */
async function nap($: EngineInterface, ms: number): Promise<void> {
  await $.process.run(['node', '-e', `setTimeout(() => {}, ${ms})`], { timeoutMs: ms + 10_000 }).catch(() => {})
}

/** Gives the turn a moment to end, where it is about to. */
async function settleSoon($: EngineInterface, run: Run, ms: number): Promise<void> {
  for (let waited = 0; run.settled === null && waited < ms; waited += 500) await Promise.race([run.done, nap($, 500)])
}

/** Passes on what is said to the subagent while its turn runs: the backend goes on with it. */
function passOn(run: Run, said: string): void {
  const leading = takeOptions(said)
  if ('error' in leading) {
    run.refused.push(`a message sent to this delegate while it worked was not passed on to it: ${leading.error}`)
    return
  }
  const { task, ...options } = leading
  const given = Object.entries(options).flatMap(([name, value]) => (value === null ? [] : [`--${name}`]))
  const note = given.length === 0 ? null : `a message sent to this delegate while it worked carried ${given.join(' and ')}, which had no effect: options are read when a turn starts.`
  if (task === '') {
    if (note !== null) run.refused.push(note)
    return
  }
  const id = run.messages.push({ said, text: task, told: false, note })
  void run.control?.tell(id, task)
}

/** What the report says about messages sent during the turn: only what did not go as meant. */
function messageNotes(run: Run): string[] {
  const notes = run.messages.map(({ said, told, note }) =>
    told ? note : `a message sent to this delegate was not passed on to it: "${oneLine(said, 200)}"`,
  )
  return [...run.refused, ...notes.filter(note => note !== null)]
}

/**
 * One row's worth of the turn: waits until the delegate has done something more, or the
 * turn is over, and returns that stretch of its log. The waiting is done by `$` calls
 * (the bridge's `wait`, or a nap), which a hook's own ten seconds do not count.
 */
async function followRun($: EngineInterface, run: Run): Promise<string> {
  await run.control?.follow()
  // No record to follow yet: the turn is being set up, or the user is being asked about it.
  for (let waited = 0; run.settled === null && (run.control === null || run.cwd === null) && waited < 60_000; waited += 2000) await nap($, 2000)
  const jobId = run.control?.jobId ?? null
  if (run.settled !== null || jobId === null || run.cwd === null) {
    if (run.settled === null) await nap($, 30_000)
    return run.line
  }
  let text = ''
  try {
    const waited = await $.process.run(['node', `${$.plugin.root}/scripts/bridge.mjs`, 'wait', jobId, '--from', String(run.offset)], {
      cwd: run.cwd,
      env: await $.process.hookEnv().catch(() => ({})),
      timeoutMs: 150_000,
    })
    const news = JSON.parse(waited.stdout) as { status: string; nextOffset: number; text: string }
    run.offset = news.nextOffset
    text = news.text.trimEnd()
    if (news.status !== 'running') await settleSoon($, run, 5000)
  } catch {
    // The record could not be followed; the turn itself goes on.
    await nap($, 20_000)
  }
  return text.length > ROW_TEXT_AT_MOST ? `…\n${text.slice(-ROW_TEXT_AT_MOST)}` : text || run.line
}

/** Takes what the delegate has said since the last row. */
function wordsOf(run: Run): string {
  return run.words.splice(0).join('\n\n')
}

/** A path as an argument for the shell a row's command runs in. */
function quoted(path: string): string {
  const posix = /^[A-Za-z]:\\/.test(path) ? path.replaceAll('\\', '/') : path
  return `'${posix.replaceAll("'", `'\\''`)}'`
}

/** The command a row runs: the bridge's `wait` on this turn's record, from where the rows have got to. */
function waitCommand($: EngineInterface, run: Run): string | undefined {
  const control = run.control
  if (!run.runsRows || control === null || control.jobId === null || control.jobDir === null) return undefined
  return `node ${quoted(`${$.plugin.root}/scripts/bridge.mjs`)} wait ${control.jobId} --from ${run.offset} --dir ${quoted(control.jobDir)} --text`
}

/** What a row's command printed, from the Bash tool's result. */
function printed(result: unknown): string | null {
  const stdout = typeof result === 'object' && result !== null ? (result as { stdout?: unknown }).stdout : undefined
  return typeof stdout === 'string' ? stdout : null
}

/** Whether a row's command was left running in the background, from the Bash tool's result. */
function isMovedToBackground(result: unknown): boolean {
  return typeof result === 'object' && result !== null && typeof (result as { backgroundTaskId?: unknown }).backgroundTaskId === 'string'
}

type StepNext = ((e: TurnStepInput) => AsyncGenerator<TurnStepChunk, TurnStepResult>) & { readonly signal: AbortSignal }

/**
 * Hands the turn back by a call of the model's own. In auto mode Claude Code reviews a
 * subagent's work through the model's reply that hands it back; a call this plugin writes
 * has no such review, and arrives under a note that the review was unavailable. So the
 * placeholder model is asked once, at the end, to hand back a short notice, and the report
 * is delivered in the notice's place (the agent.report hook): the model need not copy it,
 * whatever its length. Its reply is held back until it is whole. Only the notice as it is
 * goes out; anything else is dropped, and the plugin hands the report back itself.
 */
async function* modelHandBack($: EngineInterface, e: TurnStepInput, agentId: string, next: StepNext, text: string) {
  try {
    // Copying needs no thought, so the least effort will do.
    const inner = next({ ...e, effort: 'low' })
    const chunks: TurnStepChunk[] = []
    let result: TurnStepResult
    for (;;) {
      const step = await inner.next()
      if (step.done) {
        result = step.value
        break
      }
      chunks.push(step.value)
    }
    const use = result.toolUses.length === 1 ? result.toolUses[0] : undefined
    const message = use?.name === 'SubagentHandback' ? (use.input as { message?: unknown } | null)?.message : undefined
    const call = chunks.find(chunk => chunk.kind === 'tool')
    if (typeof message === 'string' && message.trim() === noticeOf(text).trim() && call !== undefined && call.kind === 'tool') {
      reports.set(agentId, text)
      await setTurn($, e.turnId, { handBackId: call.id, report: text })
      for (const chunk of chunks) yield chunk
      return result
    }
  } catch {
    // The model could not be asked: the report goes back all the same.
  }
  return yield* handBack(e, text, id => void setTurn($, e.turnId, { handBackId: id, report: text }).catch(() => {}))
}

async function* delegateStep($: EngineInterface, e: TurnStepInput, agentId: string, backend: Backend, next: StepNext) {
  const signal = next.signal
  let run = runs.get(agentId)
  if (run !== undefined && run.turnId !== e.turnId) {
    // A turn left over from before: it has no step to report to any more.
    stopRun(run)
    runs.delete(agentId)
    run = undefined
  }
  if (run === undefined) {
    const taken = await turnOf($, e.turnId)
    if (taken !== undefined) {
      // This turn ran already: this is the step after its hand-back call, or a step after a
      // reload of the plugin. The backend is not asked again.
      if (taken.handBackId !== null && taken.report !== null) {
        return yield* (await handBackFailed($, agentId, taken.handBackId)) ? say(e, taken.report) : endTurn(e)
      }
      if (taken.report !== null) return yield* endTurn(e)
      return yield* say(e, failed(backend, 'the plugin was reloaded while this turn ran, so its report was lost. The delegate may have done part of the work: the `result` tool shows what is on record, and asking the delegate again goes on from there.'))
    }
    await setTurn($, e.turnId, { handBackId: null, report: null })
    run = startRun($, e.turnId, agentId, backend, await awaitSpawn($, agentId))
    runs.set(agentId, run)
    await startSoon($, run)
  }

  if (run.settled !== null && 'text' in run.settled && run.settled.text !== null) {
    run.viaTool ??= handsBack(agentId, run.spawn)
    const goOn = run.messages.some(message => !message.told) ? run.goOn : null
    // The hand-back tool gives the report to the caller only. The delegate's last words stand
    // in the subagent all the same, as they do where a report is said.
    if (run.ending !== '' && (run.viaTool || goOn !== null)) {
      run.words.push(run.ending)
      run.ending = ''
    }
    if (goOn !== null) {
      goOnWithLate(run, goOn, run.settled.text)
      await startSoon($, run)
    }
  }
  if (run.settled === null) {
    if (signal.aborted) {
      stopRun(run)
      return yield* endTurn(e)
    }
    const live = run
    const command = waitCommand($, live)
    const words = wordsOf(live)
    // What was just said stands above the row in full, so its title does not say it again.
    const title = words !== '' && live.line.startsWith('message: ') ? 'working' : oneLine(live.line, 120)
    return yield* row(
      e,
      words,
      `${live.label} · ${elapsed(Date.now() - live.startedAt)} · ${title}`,
      id => live.rows.set(id, command === undefined ? 'held' : 'run'),
      command,
    )
  }
  if ('error' in run.settled || run.settled.text === null) {
    runs.delete(agentId)
    if ('error' in run.settled) throw run.settled.error
    return yield* endTurn(e)
  }
  run.viaTool ??= handsBack(agentId, run.spawn)
  const text = run.report ?? [...run.before, withNotes(run.settled.text, messageNotes(run))].join('\n\n')
  if (run.words.length > 0 && !(run.viaTool && run.reportRow === null)) {
    // Said just before the end: shown on its own, or it would run into the report.
    const ended = run
    return yield* row(e, wordsOf(ended), `${ended.label} · ${elapsed(Date.now() - ended.startedAt)} · finished`, id => ended.rows.set(id, 'held'))
  }
  if (!run.viaTool) {
    runs.delete(agentId)
    await setTurn($, e.turnId, { handBackId: null, report: text })
    return yield* say(e, text)
  }
  if (run.reportRow === null) {
    // One last row, whose result is the notice: that is where the model reads it from.
    const done = run
    done.report = text
    return yield* row(e, wordsOf(done), `${done.label} · ${elapsed(Date.now() - done.startedAt)} · finished: handing the report back`, id => {
      done.rows.set(id, 'held')
      done.reportRow = id
    })
  }
  runs.delete(agentId)
  return yield* modelHandBack($, e, agentId, next, text)
}

/** Runs the bridge for a listing or a check, and returns what it printed. */
async function bridgeText($: EngineInterface, args: string[]): Promise<string> {
  try {
    const run = await $.process.run(['node', `${$.plugin.root}/scripts/bridge.mjs`, ...args], {
      cwd: await $.session.cwd(),
      env: await $.process.hookEnv().catch(() => ({})),
      timeoutMs: 120_000,
    })
    return run.stdout.trim() || run.stderr.trim() || `The bridge exited with code ${run.exitCode}.`
  } catch (error) {
    const message = String(error)
    const hint = /ENOENT|not found/i.test(message) ? ' It needs Node.js 18.18 or later on PATH.' : ''
    return `The delegate plugin's bridge did not finish: ${message}.${hint}`
  }
}

/** A turn's id as an argument for the bridge, or none: ids are letters, digits and dashes. */
const jobArg = (text: unknown): string[] => (typeof text === 'string' && /^[A-Za-z0-9-]+$/.test(text.trim()) ? [text.trim()] : [])

const backendArg = (text: unknown): string[] => {
  const word = typeof text === 'string' ? text.trim().toLowerCase() : ''
  return BACKENDS.some(backend => backend === word) ? [word] : []
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // The model of these agents is called for one thing: in auto mode, to hand a finished
    // turn back (modelHandBack). Their list holds Bash, because the rows a turn is
    // shown as are Bash calls, which this module writes and answers itself (the tool.call
    // hook below): no command of a delegate's ever runs, its own or one the model would
    // write. Glob, which lists file names, is there so that the list never comes to
    // nothing. The hand-back tool is added by Claude Code itself and cannot be listed.
    for (const backend of BACKENDS) {
      await $.agent.register({ ...AGENT_SPECS[backend], model: 'sonnet', omitClaudeMd: true, tools: ['Glob', 'Bash'] })
    }
    await $.tool.register({
      name: 'models',
      description: MODELS_TOOL,
      inputSchema: {
        type: 'object',
        properties: { backend: { type: 'string', enum: [...BACKENDS], description: 'One backend; all of them when left out.' } },
      },
    })
    // /delegate:setup and /delegate:models are markdown commands (commands/), which Claude
    // Code names with the plugin's prefix; they call this tool and the models tool.
    await $.tool.register({
      name: 'setup',
      description: 'Checks that Node and the Codex, Antigravity, Grok and DeepSeek Harness CLIs are installed and signed in for the delegate plugin. Takes no arguments.',
      inputSchema: { type: 'object', properties: {} },
    })
    await $.tool.register({
      name: 'status',
      description:
        "Lists the delegate turns on record for this workspace (id, agent, status, permission, time, task), newest first. With a turn's id, shows that turn and the last lines of its log: use it to see how far a running delegate has got, or what a stopped one did. The id is the last item of a report's headline.",
      inputSchema: { type: 'object', properties: { turn: { type: 'string', description: "A turn's id, as in task-mwu2k58b3d42. All turns when left out." } } },
    })
    await $.tool.register({
      name: 'result',
      description:
        "Prints the full record of a delegate turn: its answer, the session id, every action it took and its token usage. It works for a turn that was stopped or failed half-way, which handed back no report. Without an id, the turn that ended last in this workspace.",
      inputSchema: { type: 'object', properties: { turn: { type: 'string', description: "A turn's id, as in task-mwu2k58b3d42. The last turn that ended when left out." } } },
    })
    return next(e)
  })

  // Every spawn of a delegate, the first and each one SendMessage makes to continue it,
  // carries the permission mode of the conversation at that moment.
  // Its title names the model the prompt asks for, so that the list of running tasks says
  // which model each delegate is on.
  on('agent.spawn', async ($, e, next) => {
    const backend = backendOfType(e.subagentType)
    // A continued delegate keeps the title it started with: Claude Code ignores a rewrite then.
    const leading = backend === undefined || e.resume !== undefined ? null : takeOptions(e.prompt)
    const spawned = await next(
      backend === undefined || leading === null || 'error' in leading
        ? e
        : { ...e, description: titleOf(backend, e.description, leading.model, leading.effort) },
    )
    if (backend !== undefined && spawned.agentId !== undefined) {
      notOurs.delete(spawned.agentId)
      await $.state.set(
        { plugin: 'delegate', key: 'spawn', id: spawned.agentId },
        { backend, mode: e.permissionMode ?? null, rowId: e.tool_use_id },
      )
    }
    return spawned
  })

  // Learn, without changing it, whether a delegate's run is offered the hand-back tool, where asked.
  on('tool.offer', { tool: 'SubagentHandback' }, async ($, e, next) => {
    const offered = await next(e)
    if (e.agentId !== undefined && backendOfType(e.subagentType) !== undefined) handBackOffered.set(e.agentId, offered.isOffered)
    return offered
  }).catch(($, e, next) => next(e))

  // What is said to a delegate while its turn runs goes on to the backend. The message that
  // starts a turn does not come this way: the turn reads that one itself.
  // Claude Code keeps what Claude says to a subagent out of that subagent's own view, where
  // what a person types stands as typed. So it is shown there among the delegate's words,
  // under Claude's name.
  on('session.receive', async ($, e, next) => {
    const received = await next(e)
    const run = e.agentId === undefined ? undefined : runs.get(e.agentId)
    if (run !== undefined && e.origin.kind !== 'task-notification' && received.text !== undefined) {
      run.received.push({ kind: e.origin.kind, text: received.text })
      passOn(run, received.text)
      if (e.origin.kind === 'coordinator') run.words.push(saidByClaude(received.text, await isInApp($)))
    }
    return received
  }).catch(($, e, next) => next(e))

  // A message from Claude that starts a turn is the row the turn is made for. It is kept for
  // the turn to show, as one that comes while a turn runs is shown by the hook above. The
  // brief a delegate is started with is no such message: Claude Code shows that one itself.
  on('session.append', async ($, e, next) => {
    const appended = await next(e)
    if (e.agentId === undefined || e.origin.kind !== 'coordinator' || e.message.isMeta !== true || runs.has(e.agentId)) return appended
    if ((await delegateOf($, e.agentId)) === undefined) return appended
    const said = deliveredText(e.message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n'))
    if (said !== '') saidBefore.set(e.agentId, [...(saidBefore.get(e.agentId) ?? []), saidByClaude(said, await isInApp($))])
    return appended
  }).catch(($, e, next) => next(e))

  // What a person types to a delegate in its own view raises no session.receive: it is seen
  // only as the row it becomes. A message that did come that way becomes such a row too, and
  // is not passed on twice.
  on('session.append', { door: 'delivery' }, async ($, e, next) => {
    const appended = await next(e)
    const run = e.agentId === undefined ? undefined : runs.get(e.agentId)
    if (run === undefined || e.message.name !== 'queued_command' || e.origin.kind === 'task-notification') return appended
    const said = deliveredText(e.message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n'))
    const seen = run.received.findIndex(({ kind, text }) => kind === e.origin.kind || said.includes(text.trim()))
    if (seen >= 0) run.received.splice(seen, 1)
    else if (said !== '') passOn(run, said)
    return appended
  }).catch(($, e, next) => next(e))

  // The model hands a notice back; what the caller gets in its place is the report.
  on('agent.report', async ($, e, next) => {
    const answered = await next(e)
    const report = reports.get(e.agentId)
    reports.delete(e.agentId)
    return report === undefined || answered.consumed !== undefined ? answered : { ...answered, text: report }
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) return yield* next(e)
    const backend = await delegateOf($, e.agentId)
    if (backend === undefined) return yield* next(e)
    return yield* delegateStep($, e, e.agentId, backend, next)
  }).catch(async function* ($, e, next) {
    // Never let a delegate's step fall through to the placeholder model.
    const backend = await delegateOf($, e.agentId)
    if (backend === undefined || e.agentId === undefined) return yield* next(e)
    const left = runs.get(e.agentId)
    if (left !== undefined) {
      stopRun(left)
      runs.delete(e.agentId)
    }
    const why = next.error === undefined ? 'unknown' : `${next.error.kind}${next.error.message ? `: ${next.error.message}` : ''}`
    const taken = await turnOf($, e.turnId)
    if (taken?.handBackId) return yield* say(e, taken.report ?? failed(backend, `the plugin failed to run this turn (${why}).`))
    return yield* report($, e, e.agentId, await spawnOf($, e.agentId), failed(backend, `the plugin failed to run this turn (${why}).`))
  })

  // A Bash call of a delegate is a row of its turn, or it is refused. A row runs the
  // bridge's `wait` and nothing else, since this module wrote its command; one that cannot
  // run is answered here. Either way it returns when the delegate has done something more,
  // with that stretch of its log.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.agentId === undefined || (await delegateOf($, e.agentId)) === undefined) return next(e)
    const run = runs.get(e.agentId)
    const kind = run?.rows.get(e.tool_use_id)
    if (run === undefined || kind === undefined) return { deny: 'A delegate runs no commands of its own.' }
    if (run.reportRow === e.tool_use_id && run.report !== null) {
      return { result: { stdout: noticeOf(run.report), stderr: '', interrupted: false } as never }
    }
    const onStop = () => stopRun(run)
    next.signal.addEventListener('abort', onStop, { once: true })
    try {
      if (kind === 'run' && run.runsRows && !next.signal.aborted) {
        await run.control?.follow()
        const ran = await next(e)
        // The command exits with 1 for a stretch in which a step failed: the row is then an
        // error, whose text is read in place of a result.
        const mark = /\[delegate\] (\w+) · next (\d+)\s*$/m.exec(ran.isError === true ? (ran.text ?? '') : 'result' in ran ? (printed(ran.result) ?? '') : '')
        if (mark !== null) {
          run.offset = Number(mark[2])
          if (mark[1] !== 'running') await settleSoon($, run, 5000)
          return ran
        }
        // Claude Code moved the row to the background, to let a message for the delegate in:
        // it has been passed on (session.receive, above), and the next row goes on from here.
        if ('result' in ran && isMovedToBackground(ran.result)) return ran
        // Refused, or it did not run as meant (plan mode, no node in that shell): the
        // rows of this turn are answered here from now on.
        run.runsRows = false
      }
      const text = next.signal.aborted ? '' : await followRun($, run)
      return { result: { stdout: text, stderr: '', interrupted: false } as never }
    } finally {
      next.signal.removeEventListener('abort', onStop)
    }
  }).catch(async ($, e, next) => (e.agentId === undefined || (await delegateOf($, e.agentId)) === undefined ? next(e) : { deny: 'A delegate runs no commands of its own.' }))

  // A row's command is allowed without asking: it is this module's own, and only reads the
  // turn's record. Nothing else a delegate's loop might call Bash for is.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    if (e.agentId === undefined || (await delegateOf($, e.agentId)) === undefined) return next(e)
    const kind = e.tool_use_id === undefined ? undefined : runs.get(e.agentId)?.rows.get(e.tool_use_id)
    return kind === 'run'
      ? { decision: 'allow' as const, reason: "The delegate plugin's own command, which waits for the delegate's next step." }
      : { decision: 'deny' as const, reason: 'A delegate runs no commands of its own.' }
  }).catch(($, e, next) => next(e))

  // Under the Agent or SendMessage row that started a delegate turn: who, and what it did last.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== 'Agent' && e.props.tool !== 'SendMessage') return next(e)
    const { value } = await $.state.get({ plugin: 'delegate', key: 'progress', id: e.props.tool_use_id })
    if (value === undefined) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const row = await next(e)
    const line =
      value.status === 'running'
        ? `${value.agent} · ${elapsed(Date.now() - value.startedAt)} · ${value.line}`
        : `${value.agent} · ${value.status} · ${elapsed((value.endedAt ?? Date.now()) - value.startedAt)}`
    return (
      <Box flexDirection="column">
        {row}
        <Text dimColor>{`  ⎿ ${line}`}</Text>
      </Box>
    )
  })

  on('tool.call', { tool: 'mcp__delegate__models' }, async ($, e) => {
    const input = e as unknown as { backend?: unknown }
    return { result: await bridgeText($, ['models', ...backendArg(input.backend)]) }
  })

  on('tool.call', { tool: 'mcp__delegate__setup' }, async $ => ({ result: await bridgeText($, ['setup']) }))

  on('tool.call', { tool: 'mcp__delegate__status' }, async ($, e) => {
    const input = e as unknown as { turn?: unknown }
    return { result: await bridgeText($, ['status', ...jobArg(input.turn)]) }
  })

  on('tool.call', { tool: 'mcp__delegate__result' }, async ($, e) => {
    const input = e as unknown as { turn?: unknown }
    return { result: await bridgeText($, ['result', ...jobArg(input.turn)]) }
  })
}
