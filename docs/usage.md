# Using delegate

The setup check, options, conversations, reports and records behind the [README](../README.md)'s recipes.

## Setup

`/delegate:setup` checks Node and the four CLIs, and says for each whether it is ready and what to do if it is not. `ready (custom provider)` means that Codex runs on a model provider of your own, set up in `~/.codex/config.toml`, with no OpenAI login needed.

## Options

A prompt may carry options on its first line, before the task. Claude writes them when you ask for them:

| Option                             | Effect                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `--model <id>`                     | The model. `/delegate:models` lists the ids. Left out, the backend's default; a continued conversation keeps its model. |
| `--effort <level>`                 | Codex's, Grok's or DeepSeek's reasoning effort, where the model has one. An Antigravity id carries its thinking level, as in `gemini-4-argon-high`. |
| `--permission <option>`            | Another permission option than the mode gives, for this turn. See [Asking for more or less](permissions.md#asking-for-more-or-less). |
| `--sandbox enabled` or `disabled`  | Another sandbox than the option has, for this turn.                                            |
| `--resume <session id>`            | Continue a backend session by its id, from a new subagent. See [Conversations](#conversations). |

An option on the first line that is not in this table is an error, and nothing is started: a misspelt option, or one from an earlier version such as `--brief-file`, is not handed to the delegate as part of its task.

DeepSeek Harness can run models of several providers. An id by itself, such as `deepseek-v4-pro`, is one of the provider set as its default; one of another provider starts with that provider, as in `openrouter/deepseek/deepseek-v4-pro`. The default is what `agent-default-model` says in `~/.dsh/cordis.patch.yml`, and a provider is turned on there too. What you pick in its web app is kept for the web app alone; only your login and API keys are shared.

`--worktree` on `/delegate:run` is for Claude: it starts the subagent with Claude Code's worktree isolation.

## Conversations

One subagent is one conversation with the backend. Claude continues it with SendMessage, and the backend remembers the whole conversation. Several can run side by side, in the foreground or the background. Each subagent's backend session is kept in the plugin's store, so continuing the subagent continues the same backend session.

A new Codex conversation is put into the Codex project its folder belongs to: the project, as Codex's own apps list them, with a folder that is the delegate's working directory or holds it. Codex does not go by a thread's directory, so without this every conversation the plugin starts lands in "Recents". Where no project has that folder, it still does; the plugin makes no project. This uses a part of Codex's app-server that is marked experimental.

Every report prints the backend's own id for the conversation, as `session: <id>` under the headline. That id outlives the Claude session: in a later one, start a new delegate with `--resume <id>` on the first line and it continues that conversation; follow-ups then go by SendMessage as usual. Keep the id if a conversation is meant to last, for example a reviewer that should remember earlier rounds. A session named this way must be there: if the backend cannot load it, the turn fails with the backend's own message and no new session is started. One subagent is one conversation, so a different `--resume` sent to a subagent that already has one is refused. With `--resume` and no `--model`, the backend picks the model.

### Talking to a delegate while it works

A message sent to a delegate that is still working goes into the turn it is running. [The demo](demo.md) shows it in the desktop app and in the terminal. There are two ways to send one:

- Tell Claude: "tell Codex to leave the tests alone". Claude sends it on with SendMessage, and it arrives within seconds.
- Open the subagent and type to it yourself. Claude Code delivers that when the row in progress ends: seconds in a young turn, up to about a minute in a long one, and a minute and a half while the delegate shows nothing new.

The delegate finishes the step it is on and goes on from what you said. If it answers you on the way, its answer stands in the subagent as text. A row's title shows that it has been told:

```text
Codex (gpt-6.2-astra) · 41s · passed a message on to Codex: leave the tests alone
```

A message that comes just as the delegate finishes is not lost: the delegate goes on with it in the same conversation before the subagent ends. One report answers it all, with a second headline for such an extra turn. The delegate's last words are shown in the subagent too, and not in the report alone.

Options on the message's first line have no effect, since they are read when a turn starts; the report says so.

## When a turn is cut off

A turn ends early when its subagent is stopped, when the plugin is reloaded or updated, and when Claude Code is closed or restarted. No report comes back, or the subagent says that its report was lost. The work the delegate did is not lost: the backend's session holds it, and the turn is on record. To take it up again:

1. Find the turn. `/delegate:status` lists the turns of the repository; the one that was cut off reads `cancelled`, `failed`, or `running` under a process that is gone.
2. Read what it did. `/delegate:result <turn id>` prints what the delegate said and did up to then, and the `session:` id of its conversation.
3. Continue the same conversation, and say what to go on with:
   - If the subagent is still there (the same Claude session), send it a message.
   - If it is not (a new Claude session), start a new delegate of the same backend with `--resume <session id>` on the prompt's first line.

   Write `--model` and `--permission` again if the turn needs them: only the conversation is carried over.

The delegate remembers its whole conversation, the turn that was cut off included. A command that was running when the turn ended was stopped with it, so ask the delegate to check what state it left things in before it goes on.

If the backend cannot load the session any more, the turn fails and says so. That conversation is over: a new one has to be started and told what it needs to know. A session takes one turn at a time: a turn sent while another is still running on the same session is refused, and names the turn that is in the way.

## Progress and reports

A delegate's task is listed under a title that names its model: with `--model` on the prompt's first line, Claude's "Codex: review the diff" is shown as "Codex (gpt-6.2-astra xHigh): review the diff". The title is set when the delegate starts, and Claude Code keeps it: a later turn on another model is named in the line under the row and in the report, not in the title. While it works, the line under its Agent row says who it is and what it did last:

```text
⎿ Codex (gpt-6.2-astra) · 12s · command completed (exit 0): cat src/auth.ts
```

Open the subagent and its turn reads like that of Claude's own: what the delegate says on the way stands as text, and between two such messages its work is a list of rows, one for each stretch, each with how long it took:

```text
  Codex · 0s · starting
● I'll run the tests, then read the three latest commits.
  Codex (gpt-6.2-astra) · 4s · running command: npm test
  Codex (gpt-6.2-astra) · 34s · command completed (exit 0): npm test
```

A row's title is what the delegate had just done when the row began, and what the row holds is the delegate's log for that stretch. A turn's first minute is shown step by step; a long turn makes about one row a minute. A row ends early when the delegate says something, so that you see it at once. Its last words are the answer, and come with the report. Each row is a shell command, which is the kind of row Claude Code titles with a description and lists among an agent's tasks. The command is the plugin's own: `bridge.mjs wait`, which waits until the delegate has done something more and prints that stretch of its log. It is allowed without a question, and it is the only command a delegate's subagent can run.

A row in whose stretch a step failed is shown as failed, as a failed command of Claude's own subagent is: a command that exited with another code than 0, a tool call that failed, a step that was declined. The row's title is still what came before it; the step that failed is in what the row holds.

Its report is a headline that ends with the turn's id, the backend's id for the conversation, any notes, what was declined, and then the delegate's answer as it gave it:

```text
[delegate] Codex Agent (gpt-6.2-astra) · completed · 17.1s · read-only · task-mwukx33s0450
session: 01a20c1b-54c6-7a83-a5a8-327fe26d1bc2
declined (1):
- [command] touch b.txt (declined)
note: the user was asked about these and did not allow them, or the delegate was stopped before an answer came.

I couldn't create b.txt because write permission was denied.
```

## Turns on record

Every turn is recorded as it runs: what it was asked, the option it ran with, its session, a log of what the delegate did, and at the end its answer, its actions and its token usage. The last 50 turns that ended are kept for each repository, in the plugin's data folder.

```text
/delegate:status
TURN                AGENT                         STATUS      PERMISSION   TIME    TASK
task-mwukx33s0450   Codex Agent (gpt-6.2-astra)   completed   read-only    24.5s   Run `git log --oneline -2` and report the two lines. Chan...
```

- `/delegate:status` lists the turns of this repository, newest first, turns that ran in its worktrees included. `/delegate:status <id>` shows one turn and the last lines of its log: how far a running delegate has got.
- `/delegate:result <id>` prints a turn's full record. Without an id, the turn that ended last.
- A turn that was stopped, or that failed half-way, hands back no report, but its record is kept: `result` shows what it had done and said by then, and its session id.

Claude can call both as tools, so you can ask "how far is the Codex review?" or "what did the stopped run change?".

## Update or remove

```bash
claude plugin marketplace update delegate-marketplace
```

```bash
claude plugin update delegate@delegate-marketplace
```

```bash
claude plugin uninstall delegate@delegate-marketplace
```
