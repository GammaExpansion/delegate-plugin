# delegate — Run your coding agents as native Claude Code subagents

**Stay in Claude Code. Put your other subscriptions to work.**

Claude plans. Codex builds. Gemini reviews.<br>
Or hand them the same problem and see where they disagree.

> Have Codex and Gemini each review my diff in the background.
> Compare their findings and tell me what to fix first.

The other agent does the reading, testing, and debugging through its own account. Claude writes the brief and reads the report.

Every delegate is a native subagent: watch it work, [change its mind halfway](#change-its-mind-while-it-works), run several in parallel, give each its own worktree, or [pick the conversation up tomorrow](#pick-a-conversation-up-tomorrow). No new API keys: each agent uses the CLI login or provider you already set up.

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**Available now** · OpenAI Codex (GPT) · Google Antigravity (Gemini)<br>
**On the roadmap** · Grok · OpenCode · a DeepSeek harness · [add your own](#add-your-own-agent)

*Requires Claude Code with mods (early access), Node.js 18.18+, and a configured `codex` or `agy` CLI.*

> **Built with itself.** This README was argued out over six rounds by Claude, GPT and Gemini in one Claude Code session, the other two as delegates. They disagreed about the headline.
>
> ```text
> [delegate] Codex Agent (gpt-6.3-astra max) · completed · 1m 38s · approve-for-me · task-mxmtzp94e19a
> [delegate] Gemini Agent (gemini-4-neon-xhigh) · completed · 2m 17s · accept-edits · task-mxmtzp982222
> ```

## Install

You need:

- Claude Code with mods (plugins with a hooks module). This version was tested with Claude Code 2.1.354.
- Node.js 18.18 or later on `PATH`.
- At least one agent CLI, installed and signed in (or set up with an API key):

| Agent       | Install                                                             | Sign in                                                                      |
| ----------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Codex       | `npm install -g @openai/codex`                                      | `codex login`, or a model provider with an API key in `~/.codex/config.toml` |
| Antigravity | the Antigravity CLI, so that `agy` is on `PATH` (not the Gemini CLI) | run `agy` once and sign in, or its Gemini API key or gateway setup           |

Add the plugin with the two commands above, or from a terminal:

```bash
claude plugin marketplace add GammaExpansion/delegate-plugin
claude plugin install delegate@delegate-marketplace
```

Then check that everything is ready:

```text
/delegate:setup
```

```text
node: 22.23.5 (ok)
codex: ready · codex-cli 0.171.0
agy: ready · 1.5.15
```

An agent that is not ready has a line under it that says what to do. `ready (custom provider)` means Codex runs on a model provider of your own, which needs no OpenAI login. Now try it:

```text
Ask Codex what this repository does, in three sentences
```

## Make the most of your subscriptions

Already paying for more than one coding agent? Choose where the work goes.

| Keep with Claude       | Send to a delegate                |
| ---------------------- | --------------------------------- |
| Architecture decisions | Investigating a failing test      |
| Planning a migration   | Implementing an alternative       |
| Evaluating trade-offs  | Reviewing the entire diff         |
| Coordinating the work  | Exploring an unfamiliar codebase  |

Each agent runs on its own CLI account or configured provider, and you choose which one gets each task. The plugin answers for the subagent itself, so no Claude model sits between Claude and the delegate while it works.

## Recipes

Ask in plain language and Claude picks the subagent, or use `/delegate:run`.

### Bring another model into the conversation

Live in Claude Code? Your other models are one sentence away.

```text
Ask Codex whether the token refresh logic in src/auth.ts has a race condition
Have Gemini look at the same question, on gemini-4-neon-high
```

`/delegate:models` lists every model each agent accepts.

### Give an idle subscription your next code review

Paying for a subscription you barely touch? Put two reviewers on the same diff and let Claude sort out where they differ.

```text
Have Codex and Gemini each review my diff in the background.
Compare their findings and tell me what to fix first.
```

### Hand off the long investigation

Running low on Claude usage? Send the time-consuming part away and keep working.

```text
/delegate:run codex find out why tests/session.test.ts fails intermittently
```

### Change its mind while it works

Spotted it heading the wrong way? No need to stop it and start over. Say so:

```text
Tell Codex to leave the tests alone and only fix src/session.ts
```

Claude passes that on to a delegate working in the background within seconds. Or open the subagent and type to it yourself. The delegate finishes the step it is on, goes on from what you said, and answers it all in one report.

### Try another implementation in a worktree

Already love subagents? These have the same controls: background, worktrees, follow-ups, stop.

```text
/delegate:run agy --worktree fix the bug in math.js
```

### Pick a conversation up tomorrow

A delegate remembers its whole conversation. Follow up in the same session, and it answers with everything it already knows:

```text
Ask the same reviewer for the smallest test that would catch it
```

Every report prints a `session:` id. In a later Claude session, start a delegate with `--resume <id>` and the reviewer that read your code last week reads this week's changes with that history.

### Options and commands

| On the prompt's first line        | Effect                                                              |
| --------------------------------- | ------------------------------------------------------------------- |
| `--model <id>`, `--effort <level>` | The model, and Codex's reasoning effort.                            |
| `--permission <option>`           | Another permission option than your mode gives, for this turn.      |
| `--sandbox enabled` or `disabled` | Another sandbox than the option has, for this turn.                 |
| `--resume <session id>`           | Continue an earlier conversation from a new subagent.               |

Claude writes these when you ask for them. The commands are `/delegate:run`, `/delegate:models`, `/delegate:status`, `/delegate:result` and `/delegate:setup`. More in [docs/usage.md](docs/usage.md).

## What a native subagent gives you

Claude starts a delegate with its own Agent tool and continues it with SendMessage. Background runs, worktrees and stopping are Claude Code's own.

**Live progress.** The line under the Agent row says who is working and what it did last, and the subagent opens into what the delegate says, as it says it, with one row per stretch of work in between:

```text
● I'll run the tests, then read the three latest commits.
  Codex (gpt-6.2-astra) · 4s · running command: npm test
  Codex (gpt-6.2-astra) · 34s · command completed (exit 0): npm test
```

A row in which a step failed is shown as failed, like a failed command of Claude's own.

**A report that names its source.** The model, the outcome, the time, the permission it ran with, and the conversation's id, then the delegate's answer as it gave it. This one closed the review of this README:

```text
[delegate] Codex Agent (gpt-6.3-astra max) · completed · 15.2s · approve-for-me · task-mxmvanco9914
session: 01a27305-501d-7bc1-99e1-854218d774ce

**Sign-off with two small edits. No veto.**

Keep **native** in the H1. It earns its place as both a differentiator and a search term.
…
```

**Steering at any point.** What you say to a working delegate goes into the turn it is running. When it asks for permission, the question opens in Claude Code with the agent's own answers; type instead of picking one, and your words go to the delegate too.

**Turns on record.** The last 50 turns of each repository are kept. `/delegate:status` lists them, `/delegate:result` prints one in full, and you can simply ask: "how far is the Codex review?"

## Permissions

A delegate follows your conversation's permission mode. Switch modes between turns and it follows.

| Your conversation's mode | Codex              | Antigravity        | A request beyond the option |
| ------------------------ | ------------------ | ------------------ | --------------------------- |
| plan                     | `read-only`        | `plan`             | declined                    |
| default                  | `read-only`        | `default`          | you are asked               |
| accept edits             | `ask-for-approval` | `accept-edits`     | you are asked               |
| auto                     | `approve-for-me`   | `auto`             | declined                    |
| bypass permissions       | `full-access`      | `skip-permissions` | (nothing is asked)          |
| don't ask                | `read-only`        | `default`          | declined                    |

Need more for one task? Say so ("use a full-access Codex for this, it needs adb") and you are asked before it gets more than your mode gives. What each option means, and what the questions look like, is in [docs/permissions.md](docs/permissions.md).

## Add your own agent

Codex and Antigravity are the first two. A backend is one file in `plugins/delegate/scripts/lib/backends/` that checks the CLI, lists its models and runs one turn, plus its agent type and its permission options. [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-backend) has the interface.

## Things to know

- Mods are an early-access part of Claude Code, and their API may change between releases. Tested on Linux with Claude Code 2.1.354, codex-cli 0.171.0 and agy 1.5.15; Windows and `claude -p` were not tested with this version.
- A delegate sees the brief Claude writes, not your conversation.
- In auto mode each turn makes one call of the agent type's model (Sonnet) to report that it has finished. In other modes no model is called.
- Also in auto mode, Claude Code's review of a subagent's report covers a short notice, not the text of a delegate's report over 1,000 characters. Treat the report as another model's work.
- The subagent's panel names that model (Sonnet), not the agent's own. The progress line and the report's headline name the real one.
- Antigravity asks before every command below `auto`, and in plan or don't-ask mode it runs none. For a review, have Claude put the diff in the brief.
- Codex has no network in its sandbox, and below `full-access` it cannot commit inside a worktree. A worktree isolates files; it does not widen permissions.
- Stopping a subagent, reloading the plugin or quitting Claude Code ends the turn in flight. The conversation stays: send a follow-up, or use `--resume`.

All of them are in [docs/limitations.md](docs/limitations.md). How the plugin works, and why it is built this way, is in [docs/architecture.md](docs/architecture.md).

If delegate put an idle subscription to work, give it a star.

## License

MIT. See [LICENSE](LICENSE).
