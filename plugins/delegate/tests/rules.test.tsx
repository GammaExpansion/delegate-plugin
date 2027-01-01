import { expect, test } from 'claude-code/testing'

import { titleOf } from '../hooks/agents'
import { deliveredText, isInApp, noticeOf, saidByClaude } from '../hooks/answer'
import { takeOptions } from '../hooks/options'
import { askedFor, covers, describe, grantFor } from '../hooks/permissions'

test('each permission mode gives each backend its closest option', async () => {
  expect(grantFor('codex', 'plan')).toEqual({ mode: 'plan', permission: 'read-only', approvals: 'decline', sandbox: null })
  expect(grantFor('agy', 'plan')).toEqual({ mode: 'plan', permission: 'plan', approvals: 'decline', sandbox: null })
  expect(grantFor('codex', 'default')).toEqual({ mode: 'default', permission: 'read-only', approvals: 'ask', sandbox: null })
  expect(grantFor('agy', 'acceptEdits')).toEqual({ mode: 'acceptEdits', permission: 'accept-edits', approvals: 'ask', sandbox: null })
  expect(grantFor('codex', 'auto')).toEqual({ mode: 'auto', permission: 'approve-for-me', approvals: 'decline', sandbox: null })
  expect(grantFor('agy', 'bypassPermissions').permission).toBe('skip-permissions')
  expect(grantFor('codex', 'dontAsk').approvals).toBe('decline')
  expect(['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions', 'dontAsk'].map(mode => grantFor('grok', mode).permission)).toEqual([
    'plan', 'default', 'accept-edits', 'auto', 'always-approve', 'default',
  ])
})

test('a mode that is missing or unknown is taken as default', async () => {
  expect(grantFor('codex', undefined)).toEqual({ mode: 'default', permission: 'read-only', approvals: 'ask', sandbox: null })
  expect(grantFor('agy', 'somethingNew').mode).toBe('default')
  expect(grantFor('agy', 'constructor').mode).toBe('default')
})

/** The options of a prompt whose first line is one the plugin accepts. */
function accepted(text: string) {
  const taken = takeOptions(text)
  if ('error' in taken) throw new Error(taken.error)
  return taken
}

test('the options come off the first line, and the task is left as it was', async () => {
  const taken = accepted('--model gpt-6.2-astra --effort=high --permission full-access --sandbox disabled --resume 841a14cd-0000\nReview src/auth.ts\n--model inside the task stays')
  expect(taken.resume).toBe('841a14cd-0000')
  expect(taken.model).toBe('gpt-6.2-astra')
  expect(taken.effort).toBe('high')
  expect(taken.permission).toBe('full-access')
  expect(taken.sandbox).toBe('disabled')
  expect(taken.task).toBe('Review src/auth.ts\n--model inside the task stays')

  // Only the first line is read: an option on a later line is part of the task.
  const later = accepted('Fix the flag parsing\n--model is ignored here\n--unknown thing')
  expect(later.model).toBe(null)
  expect(later.resume).toBe(null)
  expect(later.task).toBe('Fix the flag parsing\n--model is ignored here\n--unknown thing')
})

test('an option the plugin does not know on the first line is refused, not handed to the delegate', async () => {
  expect(takeOptions('--verbose please explain math.js')).toEqual({
    error: "unknown option --verbose on the prompt's first line. The options are --model, --effort, --permission, --sandbox, --resume. A task that itself begins with two dashes should begin with a word instead.",
  })
  // An option of an earlier version, and misspelt ones, after options that are known.
  expect('error' in takeOptions('--brief-file /tmp/brief.md\nDo what the brief says')).toBe(true)
  expect('error' in takeOptions('--model gpt-6.2-astra --resum 841a14cd\nGo on')).toBe(true)
  expect('error' in takeOptions('--permision default\nReview it')).toBe(true)
  // Two dashes with no value after them are not an option.
  expect(accepted('--\nReview it').task).toBe('--\nReview it')
})

test('a task that asks for more than the mode gives is told apart from one that asks for less', async () => {
  const auto = grantFor('codex', 'auto')
  const full = askedFor('codex', auto, 'full-access', null)
  expect(full).toEqual({ grant: { ...auto, permission: 'full-access', sandbox: null }, wider: true })
  // Without the sandbox is more, even at the same option.
  expect(askedFor('codex', auto, null, 'disabled')).toEqual({ grant: { ...auto, sandbox: 'disabled' }, wider: true })
  // Less, or the same, is not.
  expect(askedFor('codex', auto, 'read-only', null)).toEqual({ grant: { ...auto, permission: 'read-only' }, wider: false })
  expect(askedFor('codex', grantFor('codex', 'bypassPermissions'), 'full-access', 'enabled')).toEqual({
    grant: { ...grantFor('codex', 'bypassPermissions'), sandbox: 'enabled' },
    wider: false,
  })
  // agy has no sandbox unless asked: enabling one is less, never more.
  expect(askedFor('agy', grantFor('agy', 'acceptEdits'), null, 'enabled')).toEqual({
    grant: { ...grantFor('agy', 'acceptEdits'), sandbox: 'enabled' },
    wider: false,
  })
  expect(askedFor('agy', grantFor('agy', 'acceptEdits'), 'skip-permissions', null)).toEqual({
    grant: { ...grantFor('agy', 'acceptEdits'), permission: 'skip-permissions' },
    wider: true,
  })
  if ('grant' in full) expect(describe('codex', full.grant)).toBe('full-access, no sandbox')
  // Grok's sandbox is the user's own setting: turning it off is more, unless nothing is checked anyway.
  const grok = askedFor('grok', grantFor('grok', 'auto'), null, 'disabled')
  expect(grok).toEqual({ grant: { ...grantFor('grok', 'auto'), sandbox: 'disabled' }, wider: true })
  if ('grant' in grok) expect(describe('grok', grok.grant)).toBe('auto, no sandbox')
  // DeepSeek's options are its sandbox: naming the one an option has changes nothing, any other is an error.
  const deepseek = grantFor('dsh', 'auto')
  expect(deepseek).toEqual({ mode: 'auto', permission: 'workspace-write', approvals: 'decline', sandbox: null })
  expect(askedFor('dsh', deepseek, null, 'enabled')).toEqual({ grant: deepseek, wider: false })
  expect('error' in askedFor('dsh', deepseek, null, 'disabled')).toBe(true)
  expect('error' in askedFor('dsh', deepseek, 'danger-full-access', 'enabled')).toBe(true)
  expect(askedFor('dsh', deepseek, 'plan', null)).toEqual({ grant: { ...deepseek, permission: 'plan' }, wider: false })
  expect(askedFor('dsh', deepseek, 'danger full access', 'disabled')).toEqual({ grant: { ...deepseek, permission: 'danger-full-access' }, wider: true })
  expect(askedFor('grok', grantFor('grok', 'bypassPermissions'), null, 'disabled')).toEqual({
    grant: { ...grantFor('grok', 'bypassPermissions'), sandbox: 'disabled' },
    wider: false,
  })
})

test('an option the backend lacks, or Codex read-only without its sandbox, is refused', async () => {
  const base = grantFor('codex', 'default')
  expect(askedFor('codex', base, 'auto', null)).toEqual({
    error: 'Codex has no permission option "auto". Its options: read-only, ask-for-approval, approve-for-me, full-access.',
  })
  expect('error' in askedFor('codex', base, null, 'disabled')).toBe(true)
  expect('error' in askedFor('agy', grantFor('agy', 'default'), null, 'maybe')).toBe(true)
  // agy's auto has its sandbox built in, whether the mode gives it or the task asks for it.
  expect('error' in askedFor('agy', grantFor('agy', 'auto'), null, 'disabled')).toBe(true)
  expect('error' in askedFor('agy', grantFor('agy', 'default'), 'auto', 'disabled')).toBe(true)
  expect('error' in askedFor('agy', grantFor('agy', 'auto'), 'accept-edits', 'disabled')).toBe(false)
})

test('what the user allowed a conversation covers the same or less, and no more', async () => {
  const allowed = { permission: 'full-access', sandbox: null }
  expect(covers('codex', allowed, { permission: 'full-access', sandbox: null })).toBe(true)
  expect(covers('codex', allowed, { permission: 'approve-for-me', sandbox: 'disabled' })).toBe(true)
  expect(covers('codex', { permission: 'approve-for-me', sandbox: null }, { permission: 'full-access', sandbox: null })).toBe(false)
  // The same option without its sandbox is more than was allowed.
  expect(covers('codex', { permission: 'approve-for-me', sandbox: null }, { permission: 'approve-for-me', sandbox: 'disabled' })).toBe(false)
  expect(covers('agy', { permission: 'skip-permissions', sandbox: null }, { permission: 'auto', sandbox: null })).toBe(true)
  expect(covers('agy', { permission: 'auto', sandbox: null }, { permission: 'skip-permissions', sandbox: null })).toBe(false)
})

test("a delegate's title is its short name, the model its prompt asks for, and Claude's words", async () => {
  expect(titleOf('agy', 'Gemini Agent: Neon reviews BE-14', 'gemini-4-neon-xhigh', null)).toBe('Gemini (gemini-4-neon-xhigh): Neon reviews BE-14')
  expect(titleOf('codex', 'Codex: Astra BE-15 contract', 'gpt-6.2-astra', 'xhigh')).toBe('Codex (gpt-6.2-astra xHigh): Astra BE-15 contract')
  // A title that does not begin with the name gets it in front.
  expect(titleOf('codex', 'review token refresh', 'gpt-6.2-astra', 'low')).toBe('Codex (gpt-6.2-astra low): review token refresh')
  // No model asked for: the short name alone.
  expect(titleOf('codex', 'Codex Agent: review token refresh', null, 'high')).toBe('Codex: review token refresh')
  // A model Claude already wrote is not written twice.
  expect(titleOf('agy', 'Gemini Agent (gemini-4-carbon-high) - AND-5c', 'gemini-4-carbon-high', null)).toBe('Gemini (gemini-4-carbon-high) - AND-5c')
})

test('a message typed to a delegate is taken out of what Claude Code writes around it', async () => {
  const typed = (said: string) =>
    `<system-reminder>\nThe user sent a new message while you were working:\n${said}\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn. Address the message above as you continue this turn.\n</system-reminder>`
  expect(deliveredText(typed('Hi'))).toBe('Hi')
  expect(deliveredText(typed('Stop.\n\nThen say why.'))).toBe('Stop.\n\nThen say why.')
  expect(deliveredText('<system-reminder id="83">\nThe coordinator sent a message while you were working:\nHi\n\nAddress this before completing your current task.\n</system-reminder id="83">')).toBe('Hi')
  // Wording it does not know stays, with the message inside.
  expect(deliveredText('<system-reminder>\nA person says:\nHi\n</system-reminder>')).toBe('A person says:\nHi')
  expect(deliveredText('')).toBe('')
  // Tags in the message itself are the person's own words.
  expect(deliveredText(typed('Look for <system-reminder> in x.ts'))).toBe('Look for <system-reminder> in x.ts')
})

test('what Claude says to a delegate is shown under its name', async () => {
  expect(saidByClaude('Look at x.ts too.\n', false)).toBe('↳ **Claude:** Look at x.ts too.')
  expect(saidByClaude('Two things:\n\n- one\n- two', false)).toBe('↳ **Claude:** Two things:\n\n- one\n- two')
  // A list, a heading or a code block keeps a line of its own.
  expect(saidByClaude('- one\n- two', false)).toBe('↳ **Claude:**\n\n- one\n- two')
  expect(saidByClaude('2. two', false)).toBe('↳ **Claude:**\n\n2. two')
  expect(saidByClaude('--model x', false)).toBe('↳ **Claude:** --model x')
})

test('in an app, a message from Claude stands on the right, around its code blocks and tables', async () => {
  const right = (text: string) => `| |\n|---:|\n| ${text} |`
  expect(saidByClaude('Look at x.ts too.\n', true)).toBe(right('↳ **Claude:** Look at x.ts too.'))
  expect(saidByClaude('Two things:\n\n- one\n  - a | b', true)).toBe(right('↳ **Claude:** Two things:<br><br>- one<br>- a \\| b'))
  expect(saidByClaude('run `a \\| b`', true)).toBe(right('↳ **Claude:** run `a \\| b`'))
  const long = 'word '.repeat(200).trim()
  expect(saidByClaude(long, true)).toBe(right(`↳ **Claude:** ${long}`))
  expect(saidByClaude('Run:\n\n```sh\nls | wc\n\n  cd x\n```\n\nThen say why.', true)).toBe(
    `${right('↳ **Claude:** Run:')}\n\n\`\`\`sh\nls | wc\n\n  cd x\n\`\`\`\n\n${right('Then say why.')}`,
  )
  expect(saidByClaude('| a |\n|---|\n| b |', true)).toBe(`${right('↳ **Claude:**')}\n\n| a |\n|---|\n| b |`)
  // A longer fence holds a shorter one, and one left open is closed.
  expect(saidByClaude('````\n```\nx\n```\n````', true)).toBe(`${right('↳ **Claude:**')}\n\n\`\`\`\`\n\`\`\`\nx\n\`\`\`\n\`\`\`\``)
  expect(saidByClaude('See:\n```\nx', true)).toBe(`${right('↳ **Claude:** See:')}\n\n\`\`\`\nx\n\`\`\``)
})

test('only a terminal keeps messages from Claude on the left', async () => {
  const shownIn = (...surfaces: string[]) => isInApp({ session: { surfaces: async () => surfaces } } as never)
  expect(await shownIn('desktop')).toBe(true)
  expect(await shownIn('terminal')).toBe(false)
  expect(await shownIn('terminal', 'mobile')).toBe(false)
  // An app that is not connected just now.
  expect(await shownIn()).toBe(true)
})

test('a long report is handed back as a notice that says where it is, a short one as it is', async () => {
  const head = '[delegate] Codex Agent (gpt-6.2-astra low) · completed · 9s · read-only · task-abc123\nsession: 01a2'
  expect(noticeOf(`${head}\n\nDone.`)).toBe(`${head}\n\nDone.`)
  const notice = noticeOf(`${head}\nnote: something\n\n${'word '.repeat(400)}`)
  expect(notice).toBe(`${head}\n\nThe turn has ended. Its full report is on record: the delegate plugin's result tool prints it for task-abc123.`)
  // Without a record there is nowhere else to read it.
  const failed = `[delegate] Codex Agent · failed\nerror: ${'word '.repeat(400)}`
  expect(noticeOf(failed)).toBe(failed)
})
