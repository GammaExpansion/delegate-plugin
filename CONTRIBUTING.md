# Contributing

## Working on the plugin

To work on the plugin, load it from a clone instead of installing it:

```bash
claude --plugin-dir /path/to/delegate-plugin/plugins/delegate
```

Codex works from a copy it makes when the plugin is installed: after a change, run `codex plugin add delegate@delegate-marketplace` again, with the clone added as a marketplace. To run the clone itself, give Codex a server of the same name, as in [docs/codex.md](docs/codex.md#keys-in-environment-variables).

## Tests

```bash
node --test
```

```bash
claude plugin test plugins/delegate
```

`node --test` runs the bridge, the backends and the MCP server for Codex against stand-ins for `codex app-server`, `agy acp` and `claude -p` (`tests/fixtures/`), so it needs none of the CLIs. `claude plugin test` runs the mod's own tests. The behaviour of the real backends, and of the hooks inside Claude Code, was checked by hand.

## Adding a backend

Paths in this section are relative to `plugins/delegate/`.

Add a file in `scripts/lib/backends/`, register it in `index.mjs`, and name it in `scripts/lib/host.mjs` for each host that may use it. It needs:

- `permissions`, keyed by the names `--permission` takes, and `defaultPermission`.
- `settingsFor({ permission, sandbox })`, which checks a choice and returns its settings, and throws on an option the backend lacks.
- `check()` (may be async): installed, version, and login state.
- `listModels({ cwd })`: `{ models, defaultModel, defaultEffort, note }`.
- `run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval })`, which runs one turn and returns `{ status, sessionId, model, text, actions, usage, error, notes? }`. When the agent asks for approval, call `onApproval` with the request and the answers to offer (`choices`, declining ones first, at most four); it resolves to a choice's id, or to `{ text }` (decline, and pass the words on), or to null (decline). When `signal` aborts, interrupt the turn and return within the grace period in `lib/abort.mjs`.

Then add it to `hooks/agents.ts` (its agent type), `hooks/permissions.ts` (its options per mode) and `hooks/register.tsx` where the backends are named. For Codex, add it to `codex/permissions.mjs` (its options per sandbox), `codex/server.mjs` where the agents are named, and the skill in `codex/skills/`.
