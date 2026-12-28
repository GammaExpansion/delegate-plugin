// What a delegate may do follows the permission mode of the conversation that started it.
// Each mode is matched to the backend option that comes closest, and to whether the
// requests that option does not settle by itself are put to the user:
//
//   mode               Codex             Antigravity       Grok            DeepSeek            a request beyond it
//   plan               read-only         plan              plan            plan                declined
//   default            read-only         default           default         read-only           the user is asked
//   acceptEdits        ask-for-approval  accept-edits      accept-edits    workspace-write     the user is asked
//   auto               approve-for-me    auto              auto            workspace-write     declined
//   bypassPermissions  full-access       skip-permissions  always-approve  danger-full-access  (nothing is asked)
//   dontAsk            read-only         default           default         read-only           declined
//
// In auto mode the backend's own reviewer stands in for Claude Code's classifier. DeepSeek
// Harness has one only as an experiment, which runs what it lets through with no sandbox, so
// there its sandbox stands in instead.
//
// A mode this table does not know is taken as default. Where agy does not offer its auto
// mode, the backend runs the turn with accept-edits and says so in the report.
//
// A task may ask for another option, or another sandbox, on its prompt's first line
// (options.ts). What asks for less than the mode gives is taken as it is; what asks for more
// is put to the user first (register.tsx): for that one turn, or, if they say so, for the
// rest of the conversation with that delegate.

import { PRODUCT } from './agents'

export type Backend = 'codex' | 'agy' | 'grok' | 'dsh'
export type Approvals = 'ask' | 'decline'

type Row = Record<Backend, string> & { approvals: Approvals }

const MODES: Record<string, Row> = {
  plan: { codex: 'read-only', agy: 'plan', grok: 'plan', dsh: 'plan', approvals: 'decline' },
  default: { codex: 'read-only', agy: 'default', grok: 'default', dsh: 'read-only', approvals: 'ask' },
  acceptEdits: { codex: 'ask-for-approval', agy: 'accept-edits', grok: 'accept-edits', dsh: 'workspace-write', approvals: 'ask' },
  auto: { codex: 'approve-for-me', agy: 'auto', grok: 'auto', dsh: 'workspace-write', approvals: 'decline' },
  bypassPermissions: { codex: 'full-access', agy: 'skip-permissions', grok: 'always-approve', dsh: 'danger-full-access', approvals: 'decline' },
  dontAsk: { codex: 'read-only', agy: 'default', grok: 'default', dsh: 'read-only', approvals: 'decline' },
}

export type Grant = {
  /** The mode the grant was made for, after an unknown one is taken as default. */
  mode: string
  /** The backend's own permission option. */
  permission: string
  approvals: Approvals
  /** "disabled" to run without the option's sandbox, "enabled" to add one; null for the option's own. */
  sandbox: Sandbox
}

export type Sandbox = 'enabled' | 'disabled' | null

export function grantFor(backend: Backend, mode: string | undefined): Grant {
  const known = mode !== undefined && Object.hasOwn(MODES, mode) ? mode : 'default'
  const row = MODES[known] ?? { codex: 'read-only', agy: 'default', grok: 'default', dsh: 'read-only', approvals: 'ask' }
  return { mode: known, permission: row[backend], approvals: row.approvals, sandbox: null }
}

// Each backend's options, from the one that may do least. Plan ranks with the next one:
// neither edits nor runs a command that changes something without asking.
const RANK: Record<Backend, Record<string, number>> = {
  codex: { 'read-only': 0, 'ask-for-approval': 1, 'approve-for-me': 2, 'full-access': 3 },
  agy: { plan: 0, default: 0, 'accept-edits': 1, auto: 2, 'skip-permissions': 3 },
  grok: { plan: 0, default: 0, 'accept-edits': 1, auto: 2, 'always-approve': 3 },
  dsh: { plan: 0, 'read-only': 0, 'workspace-write': 1, 'danger-full-access': 3 },
}

const optionsOf = (backend: Backend): string[] => Object.keys(RANK[backend])

/**
 * Whether commands run with no sandbox around them. agy has none unless one is asked for.
 * Grok goes by the user's own settings unless told, so only being told to do without one,
 * or to skip its checks altogether, counts.
 */
function unsandboxed(backend: Backend, permission: string, sandbox: Sandbox): boolean {
  if (backend === 'agy') return sandbox !== 'enabled'
  if (sandbox === 'disabled') return true
  if (sandbox === 'enabled') return false
  return permission === 'full-access' || permission === 'always-approve' || permission === 'danger-full-access'
}

/** "full-access, no sandbox", "approve-for-me", "auto, sandbox": a grant in a few words. */
export function describe(backend: Backend, grant: Pick<Grant, 'permission' | 'sandbox'>): string {
  if (backend === 'codex') return unsandboxed(backend, grant.permission, grant.sandbox) ? `${grant.permission}, no sandbox` : grant.permission
  if (grant.sandbox === 'enabled') return `${grant.permission}, sandbox`
  return backend === 'grok' && grant.sandbox === 'disabled' ? `${grant.permission}, no sandbox` : grant.permission
}

/** What the user allowed a conversation, for good: an option and its sandbox. */
export type Allowance = Pick<Grant, 'permission' | 'sandbox'>

/** Whether what a task asks for is within what the user allowed the conversation earlier. */
export function covers(backend: Backend, allowed: Allowance, wanted: Allowance): boolean {
  const rank = RANK[backend]
  if ((rank[wanted.permission] ?? 0) > (rank[allowed.permission] ?? 0)) return false
  return !unsandboxed(backend, wanted.permission, wanted.sandbox) || unsandboxed(backend, allowed.permission, allowed.sandbox)
}

export type Asked = { grant: Grant; wider: boolean } | { error: string }

/**
 * The grant a task asks for with --permission and --sandbox, in place of the mode's, and
 * whether it lets the delegate do more than the mode's: a higher option, or commands run
 * without the sandbox the mode's grant has. Approvals stay the mode's.
 */
export function askedFor(backend: Backend, base: Grant, permission: string | null, sandbox: string | null): Asked {
  let option = base.permission
  if (permission !== null) {
    const name = permission.trim().toLowerCase().replace(/[\s_]+/g, '-')
    if (!Object.hasOwn(RANK[backend], name)) {
      return { error: `${PRODUCT[backend]} has no permission option "${permission}". Its options: ${optionsOf(backend).join(', ')}.` }
    }
    option = name
  }
  let box: Sandbox = base.sandbox
  if (sandbox !== null) {
    const word = sandbox.trim().toLowerCase()
    if (word === 'enabled' || word === 'on') box = 'enabled'
    else if (word === 'disabled' || word === 'off') box = 'disabled'
    else return { error: `Unknown --sandbox "${sandbox}". Use enabled or disabled.` }
  }
  if (backend === 'codex' && option === 'read-only' && box === 'disabled') {
    return { error: "Codex's read-only is its sandbox, so it cannot run with --sandbox disabled. Pick another --permission." }
  }
  if (backend === 'agy' && option === 'auto' && box === 'disabled') {
    return { error: "Antigravity's auto runs its commands in agy's sandbox, so it cannot run with --sandbox disabled. Pick another --permission." }
  }
  if (backend === 'dsh' && box !== null) {
    // Each of its options is a sandbox, or none. Naming what the option has anyway changes nothing.
    const has = unsandboxed(backend, option, null) ? 'disabled' : 'enabled'
    if (box !== has) return { error: `DeepSeek's ${option} runs with its sandbox ${has}, which --sandbox cannot change. Pick another --permission: only danger-full-access has no sandbox.` }
    box = null
  }
  const rank = RANK[backend]
  const wider =
    (rank[option] ?? 0) > (rank[base.permission] ?? 0) ||
    (unsandboxed(backend, option, box) && !unsandboxed(backend, base.permission, base.sandbox))
  return { grant: { ...base, permission: option, sandbox: box }, wider }
}
