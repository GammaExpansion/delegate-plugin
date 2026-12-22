# Contributing

## Working on the plugin

To work on the plugin, load it from a clone instead of installing it:

```bash
claude --plugin-dir /path/to/delegate-plugin/plugins/delegate
```

## Tests

```bash
node --test
```

```bash
claude plugin test plugins/delegate
```

`node --test` runs the bridge and both backends against stand-ins for `codex app-server` and `agy acp` (`tests/fixtures/`), so it needs neither CLI. `claude plugin test` runs the mod's own tests. The behaviour of the real backends, and of the hooks inside Claude Code, was checked by hand.

## The Antigravity plugin

`plugins/delegate-agy/` is an experimental plugin for Antigravity that hands tasks to Codex; [its README](plugins/delegate-agy/README.md) says how it works. It holds a copy of `plugins/delegate/scripts/`, because agy refuses links that lead out of a plugin. After a change there, run:

```bash
node scripts/sync-agy.mjs
```

`node --test` fails while the copy is out of date.

## Adding a backend

Paths in this section are relative to `plugins/delegate/`.

Add a file in `scripts/lib/backends/` and register it in `index.mjs`. It needs:

- `permissions`, keyed by the names `--permission` takes, and `defaultPermission`.
- `settingsFor({ permission, sandbox })`, which checks a choice and returns its settings, and throws on an option the backend lacks.
- `check()` (may be async): installed, version, and login state.
- `listModels({ cwd })`: `{ models, defaultModel, defaultEffort, note }`.
- `run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval })`, which runs one turn and returns `{ status, sessionId, model, text, actions, usage, error, notes? }`. When the agent asks for approval, call `onApproval` with the request and the answers to offer (`choices`, declining ones first, at most four); it resolves to a choice's id, or to `{ text }` (decline, and pass the words on), or to null (decline). When `signal` aborts, interrupt the turn and return within the grace period in `lib/abort.mjs`.

Then add it to `hooks/agents.ts` (its agent type), `hooks/permissions.ts` (its options per mode) and `hooks/register.tsx` where the backends are named.
