# delegate — Run your coding agents as native Claude Code subagents

English · [简体中文](README.zh-CN.md)

**Stay in Claude Code. Put your other subscriptions to work.**

Claude plans. Codex builds. Gemini reviews.<br>
Or hand them the same problem and see where they disagree.

<p align="center">
  <img src="docs/media/demo.svg" width="800" alt="Codex and Gemini review the same file in the background as Claude Code subagents. Halfway through, the user tells Codex to check signOut() too. Claude then compares the two reports: both confirm that a refresh in flight restores the token after signOut(), and they differ on two other findings.">
</p>
<p align="center"><sub>A real run, trimmed.</sub></p>

The other agent does the reading, testing, and debugging through its own account. Claude writes the brief and reads the report, and no Claude model sits in between while it works.

Every delegate is a native subagent: watch it work, [change its mind halfway](#change-its-mind-while-it-works), run several in parallel, give each its own worktree, or [pick the conversation up tomorrow](#pick-the-conversation-up-tomorrow). No new API keys: each agent uses the CLI login or provider you already set up.

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**Available now** · OpenAI Codex (GPT) · Google Antigravity (Gemini)<br>
**On the roadmap** · Grok · OpenCode · a DeepSeek harness · [add your own](#add-your-own-agent)

*Works with Claude Code 2.1.354 or later and either one of the two agents. [What you need](#install).*

## Recipes

Ask in plain language, and Claude picks the subagent.

### Put two reviewers on the same diff

```text
Have Codex and Gemini each review my diff in the background.
Compare their findings and tell me what to fix first.
```

What both of them find goes to the top of your list. Where they differ, you know where to look.

### Change its mind while it works

No need to stop a delegate and start over. Say so:

```text
Tell Codex to check signOut() too
```

In the run above, that reached Codex five seconds into its review. You can also open the subagent and type to it yourself; it gets that when the step in progress ends, a minute and a half later at most. Either way, one report answers it all.

### Hand off the long job

Send the time-consuming part to a subscription you barely touch, and keep working:

```text
Have Codex find out why tests/session.test.ts fails intermittently, in the background
Have Gemini fix the bug in math.js in its own worktree
```

### Pick the conversation up tomorrow

A delegate remembers its whole conversation. Follow up in the same session:

```text
Ask the same reviewer for the smallest test that would catch it
```

Or in another one: a report names its `session:`, and `--resume <id>` brings back the reviewer that read your code last week.

Want a certain model? Name it: "on gemini-4-neon-high". `/delegate:models` lists what your CLIs offer. Prefer a command? `/delegate:run codex <task>`. The options are in [docs/usage.md](docs/usage.md).

## What you see

**The work, as it happens.** Open the subagent, and what the delegate says stands there as text, with a row for each stretch of work in between. A row in which a step failed shows as failed.

```text
● I'll read `src/auth.ts` with line numbers and check nearby callers for evidence …
  Codex (gpt-6.3-astra) · 10s · command completed (exit 0): /bin/bash -lc 'nl -ba src/auth.ts; ls src'
  Codex (gpt-6.3-astra) · 15s · command completed (exit 0): /bin/bash -lc 'rg --files | head -40'
```

**A report that names its source.** The model, the time, the permission it ran with and the conversation's id, then the delegate's own words:

```text
[delegate] Codex Agent (gpt-6.3-astra) · completed · 34.2s · read-only · task-my3b2aogff39
session: 01a2ae65-1a1b-7482-9c9a-404778fd8da4

### 1. In-flight refresh restores the token after sign-out

**Severity:** High
…
**Consequence:** Sign-out does not reliably clear authentication state. A pending
refresh can repopulate the cache and return credentials after sign-out. …
```

**Its questions, in Claude Code.** When a delegate needs permission, you get the agent's own answers to pick from. Or type what it should do instead: that declines the request and sends it your words.

**Every turn on record.** `/delegate:status` lists the last 50 turns of the repository, and `/delegate:result` shows what one answered and did. Or ask: "how far is the Codex review?"

## Install

You need Node.js 18.18 or later, Claude Code 2.1.354 or later (`claude --version` tells, `claude update` updates), and one of these, installed and signed in:

- **Codex**: `npm install -g @openai/codex`, then `codex login`. A model provider with an API key in `~/.codex/config.toml` works too.
- **Antigravity**: [install the CLI](https://antigravity.google/docs/getting-started/?tab=cli), then run `agy` once and sign in. Its Gemini API key or gateway setup works too. (This is `agy`, not the Gemini CLI.)

Then, in Claude Code:

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` says which agents are ready, and what to do about one that is not. `ready (custom provider)` means that Codex runs on a model provider of your own and needs no OpenAI login. Then give it something real:

```text
Ask Codex to review my latest commit for bugs and show me the most important one first
```

<details>
<summary>Install from a terminal</summary>

```bash
claude plugin marketplace add GammaExpansion/delegate-plugin
claude plugin install delegate@delegate-marketplace
```

</details>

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

Need more for one task? Say so: "use a full-access Codex for this, it needs adb". A delegate gets more than your mode gives only once you have allowed it. What each option means, and what the questions look like, is in [docs/permissions.md](docs/permissions.md).

## Add your own agent

Codex and Antigravity are the first two. A backend is one file that checks the CLI, lists its models and runs one turn, and a few lines where the agents are named. [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-backend) has the interface.

## Things to know

- Tested on Linux with Claude Code 2.1.354, codex-cli 0.171.0 and agy 1.5.15; Windows and `claude -p` were not tested with this version. The plugin is a [mod](https://code.claude.com/docs/en/plugins/mods/overview.md): code that runs inside Claude Code, on an API that still changes between releases.
- A delegate sees the brief Claude writes, not your conversation.
- In auto mode the plugin calls Sonnet once at the end of each turn, to send a short notice that the turn has finished. When the report is over 1,000 characters, Claude Code reviews that notice and not the text of the report. In other modes the plugin calls no Claude model.
- The subagent's panel names Sonnet, not the agent's own model. The progress rows and the report name the real one.
- Antigravity asks before every command below `auto`, and in plan or don't-ask mode it runs none.
- Codex has no network in its sandbox, and below `full-access` it cannot commit inside a worktree. A worktree isolates files; it does not widen permissions.
- Stopping a subagent, reloading the plugin or quitting Claude Code ends the turn in flight. The conversation stays: send a follow-up, or use `--resume`.

All of them are in [docs/limitations.md](docs/limitations.md). How the plugin works, and why it is built this way, is in [docs/architecture.md](docs/architecture.md).

Built with itself: Claude, GPT and Gemini argued this README out over six rounds in one Claude Code session. They disagreed about the headline.

If delegate put an idle subscription to work, give it a star.

## License

MIT. See [LICENSE](LICENSE).
