# Contributing

## Working on the plugin

To work on the plugin, load it from a clone instead of installing it:

```bash
claude --plugin-dir /path/to/delegate-plugin/plugins/delegate
```

## The two READMEs

`README.zh-CN.md` is a translation of `README.md`, `docs/demo.zh-CN.md` of `docs/demo.md`, and the pictures in `docs/media/` with `zh-CN` in their names are translations of the ones without. A change to one goes into the other as well. The title at the top is a picture (`hero-dark` and `hero-light`, for GitHub's two themes) with its words drawn as outlines, so its `alt` text in the README has to say the same. Each of the two has a ground in the colour of its theme's page: GitHub can show the one of the other theme for a while, as when the theme is changed in an open page, and its words have to stay readable then. Phones get a third one, `hero-mobile`, with the same words in larger type. It takes its colours from the theme by itself, and its `<source>` must not name a colour scheme: GitHub rewrites the ones that do for readers who have fixed their theme, and the phone's picture would then show on their computers too. The rest of the documentation is in English only.

## Tests

```bash
node --test
```

```bash
claude plugin test plugins/delegate
```

`node --test` runs the bridge and the backends against stand-ins for `codex app-server`, `agy acp`, `grok agent stdio` and `dsh --profile sdk` (`tests/fixtures/`), so it needs none of the CLIs. `claude plugin test` runs the mod's own tests. The behaviour of the real backends, and of the hooks inside Claude Code, was checked by hand.

## Adding a backend

Paths in this section are relative to `plugins/delegate/`.

Add a file in `scripts/lib/backends/` and register it in `index.mjs`. It needs:

- `permissions`, keyed by the names `--permission` takes, and `defaultPermission`.
- `settingsFor({ permission, sandbox })`, which checks a choice and returns its settings, and throws on an option the backend lacks.
- `check()` (may be async): installed, version, and login state.
- `listModels({ cwd })`: `{ models, defaultModel, defaultEffort, note }`.
- `run({ cwd, prompt, permission, sandbox, model, effort, resumeSessionId, signal, traceFile, onEvent, onApproval, onListening })`, which runs one turn and returns `{ status, sessionId, permission?, model, text, ending?, actions, usage, error, notes? }`. When the agent asks for approval, call `onApproval` with the request and the answers to offer (`choices`, declining ones first, at most four); it resolves to a choice's id, or to `{ text }` (decline, and pass the words on), or to null (decline). When `signal` aborts, interrupt the turn and return within the grace period in `lib/abort.mjs`.

Two parts of `run` make a delegate one that can be watched and talked to:

- Report what the agent says on the way as `onEvent({ type: "message", text })`, whole and without its final answer: it is shown in the subagent as text. `ending` is what it said last, where no such event has given it.
- Once the agent is at work, call `onListening(say)`. `say(text)` passes a message on into the running turn, or opens another where that one has just ended, and resolves to whether the agent was told.

The types of all of these are in `scripts/lib/backends/index.mjs`.

For an agent that speaks the Agent Client Protocol, `grok.mjs` is the simpler one to start from, and `acp.mjs` has what it shares with `agy.mjs`.

Then add it to `hooks/agents.ts` (its agent type), `hooks/permissions.ts` (its options per mode), `hooks/register.tsx` where the backends are named, and the texts that name them to Claude: `commands/run.md`, `commands/models.md` and `skills/delegating-tasks/SKILL.md`.
