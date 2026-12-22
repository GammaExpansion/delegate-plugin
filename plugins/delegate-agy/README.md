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
- Hooks are not told the permission mode, so a delegate does not follow it. It starts at `read-only`.
- Codex cannot ask you anything while it works. What it asks for beyond its option is declined and listed in the report.
- No live rows: the subagent shows nothing until the report is there.
- Only Codex so far. Claude Code would be the other one worth having here, and needs a new backend.

## What has been tried

With agy 1.6.2 on Linux, a trial plugin showed that a `PreInvocation` hook can hold a subagent back, that `PreToolUse` can replace the text of its `send_message`, and that the loop then ends. This plugin's own hooks were tested against a stand-in for Codex (`tests/agy-plugin.test.mjs`), called the way agy calls them. Not tried yet: this plugin inside agy with the real Codex, the permission question in the terminal UI, turns of more than a minute, and Windows.
