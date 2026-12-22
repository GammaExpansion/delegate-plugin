# delegate for Antigravity (experimental)

Codex as a native Antigravity subagent: ask for it in plain language, and it works in the background and reports back.

```bash
agy plugin install /path/to/delegate-plugin/plugins/delegate-agy
```

```text
Have Codex review src/auth.ts in the background
```

You need Node.js 18.18+ and a signed-in `codex` on `PATH`. Codex may only read unless a prompt asks for more, and then Antigravity asks you.

## How it works

It is the bridge of the Claude Code plugin (`scripts/`, copied by `node scripts/sync-agy.mjs` from the repository root) behind Antigravity's hooks (`hooks/delegate.mjs`):

1. `PostToolUse` on `invoke_subagent` and `send_message` keeps the task for the subagent.
2. `PreInvocation` in the subagent runs the whole Codex turn before its model is called.
3. The model makes one short call, `send_message` with `REPORT-READY`.
4. `PreToolUse` puts the report in that message's place, so no model copies it. The next `PreInvocation` ends the loop.

## How it differs from the Claude Code plugin

- One short call of the conversation's model per turn: Antigravity has no hook that answers in the model's place.
- Hooks are not told the permission mode, so a delegate does not follow it. Every turn is `read-only` unless its first line asks for more.
- Codex cannot ask you anything while it works. What it asks for beyond its option is declined and listed in the report.
- No live rows: the subagent shows nothing until the report is there.
- Only Codex so far. Claude Code would be the other one worth having here, and needs a new backend.

## What has been tried

With agy 1.6.2 (`gemini-4-neon-high`) and codex-cli 0.179.0 on Linux: a task and a follow-up in the same Codex session, two delegates at once, a message sent while Codex works, an edit the user allowed, one they turned down, and a subagent that was killed. The permission question was seen through `agy acp`, where it names the call (`Run invoke_subagent`) but not the option asked for. Where nobody can be asked (`agy -p`), the call is denied.

A killed subagent's Codex turn ends within about ten seconds, not at once: agy kills the hook, and the turn stops when its lease runs out.

Not tried: the question in agy's terminal UI, installing from GitHub, macOS and Windows.
