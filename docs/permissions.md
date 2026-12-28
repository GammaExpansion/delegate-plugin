# Permissions

A delegate runs under one of its backend's own permission options, picked from the permission mode your conversation is in when the delegate starts or is continued:

| Your conversation's mode | Codex              | Antigravity        | Grok             | DeepSeek             | A request beyond the option |
| ------------------------ | ------------------ | ------------------ | ---------------- | -------------------- | --------------------------- |
| plan                     | `read-only`        | `plan`             | `plan`           | `plan`               | declined                    |
| default                  | `read-only`        | `default`          | `default`        | `read-only`          | you are asked               |
| accept edits             | `ask-for-approval` | `accept-edits`     | `accept-edits`   | `workspace-write`    | you are asked               |
| auto                     | `approve-for-me`   | `auto`             | `auto`           | `workspace-write`    | declined                    |
| bypass permissions       | `full-access`      | `skip-permissions` | `always-approve` | `danger-full-access` | (nothing is asked)          |
| don't ask                | `read-only`        | `default`          | `default`        | `read-only`          | declined                    |

In auto mode Claude Code asks you nothing and leaves it to its classifier; a delegate there leaves it to its backend's own reviewer, and declines what that leaves over. DeepSeek has no such reviewer the plugin would rely on (see below), so there its sandbox is the limit. What was declined is in the report.

## What each option means

**Codex**

| Option             | Sandbox                                                          | When Codex asks                                       |
| ------------------ | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `read-only`        | Cannot write, no network. Commands that only read still run.     | Before anything more.                                 |
| `ask-for-approval` | Can write to the workspace and temp directories. No network.     | Before stepping outside the sandbox.                  |
| `approve-for-me`   | The same.                                                        | The same, but its own automatic reviewer answers.     |
| `full-access`      | None. Network included.                                          | Never.                                                |

**Antigravity**

| Option             | What agy does without asking                                     | What it asks about                                   |
| ------------------ | ---------------------------------------------------------------- | ---------------------------------------------------- |
| `plan`             | Reads and searches, and writes a plan into its own data directory. | Edits and commands.                                |
| `default`          | Reads and searches.                                              | Every edit and every command.                        |
| `accept-edits`     | Edits files in the workspace.                                    | Every command, and anything outside the workspace.   |
| `auto`             | Edits files and runs commands.                                   | What it judges risky.                                |
| `skip-permissions` | Everything (`--dangerously-skip-permissions`).                   | Nothing.                                             |

agy has a sandbox of its own, off unless asked for: `--sandbox enabled` restricts its terminal. Its `auto` always runs commands in that sandbox, so `auto` cannot go with `--sandbox disabled`. Where agy does not offer `auto` (its sandbox cannot run on the machine, or the account is not offered the mode), the turn runs with `accept-edits` instead, and the report says so.

**Grok**

| Option           | What Grok does without asking                                          | What it asks about                                             |
| ---------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| `plan`           | Reads, searches and runs read-only commands, and writes a plan into its own data directory. | Other commands. Edits in the workspace are refused. |
| `default`        | Reads, searches and runs read-only commands.                           | Every edit, every other command, and starting a subagent.      |
| `accept-edits`   | The same, and edits and deletes files in the workspace.                | Other commands, files outside the workspace, and protected files such as Git hooks. |
| `auto`           | What its own reviewer lets through (Grok calls this Auto-review).      | What the reviewer does not let through.                        |
| `always-approve` | Everything.                                                            | Only what a rule you wrote for Grok yourself tells it to ask.  |

Each turn names its mode to Grok, so a `permission_mode` you set for your own Grok sessions does not reach a delegate. Your allow and deny rules do. Grok's sandbox follows your own Grok settings, and is off unless you set one up: `--sandbox enabled` runs the turn in its workspace sandbox, which on Linux needs bubblewrap, and `--sandbox disabled` runs it without one, which you are asked about.

**DeepSeek**

| Option               | Sandbox                                                                          | When DeepSeek asks                   |
| -------------------- | -------------------------------------------------------------------------------- | ------------------------------------ |
| `plan`               | Cannot write. DeepSeek works out a plan, which comes in the report.              | Before anything more.                |
| `read-only`          | Cannot write. Commands that only read still run.                                 | Before anything more.                |
| `workspace-write`    | Can write to the workspace and temp directories.                                 | Before stepping outside the sandbox. |
| `danger-full-access` | None.                                                                            | Never.                               |

The sandbox is about files alone: commands have the network under every option. These options are DeepSeek Harness's own, and each is a sandbox, so there is no `--sandbox` to add. It also has an automatic reviewer, marked experimental, which runs what it lets through without any sandbox. In a test it let a write outside the workspace and a forced push through, so the plugin does not use it.

## When a delegate asks

Where you are asked, the question shows the backend's own answers, declining ones first:

| Codex                                       | Antigravity                     | Grok                                                                          | DeepSeek                |
| ------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------- | ----------------------- |
| No, continue without it                     | No, continue without it         | No, continue without it                                                       | No, continue without it |
| Yes, just this once                         | Yes, just this once             | Yes, just this once                                                           | Yes, just this once     |
| Yes, and don't ask again in this session    |                                 | Yes, and always allow this command here; or: Yes, and allow all edits in this folder |                  |
| No, and stop Codex                          | No, and stop Antigravity        | No, and stop Grok                                                             | No, and stop DeepSeek   |

The backend waits for your answer. Codex's "don't ask again in this session" lasts as long as its process, which is the one task it was started for. agy and DeepSeek offer only allow and deny. Grok saves an always-allowed command in its own settings for the project, so it holds for later delegates and for your own Grok sessions there. Codex can also ask for more permissions for the rest of the turn (paths it may write, network access); the question lists them, and "yes" grants them for that turn. A request too long to show in full (over 2,000 characters) can only be declined.

The question also takes text of your own. That declines the request, and your words go to the delegate: at once, into the running turn. The report notes what you wrote.

## Asking for more or less

A task can ask for another option or sandbox with `--permission` and `--sandbox` on its prompt's first line. Less than your mode gives (a lower option, or a sandbox) is taken as it is. More (a higher option, or Codex or Grok without its sandbox) is put to you first:

```text
This conversation is in auto mode, which gives Codex Agent approve-for-me. The task asks for full-access, no sandbox. Allow that?
  Keep approve-for-me
  Allow full-access, no sandbox for this turn
  Always allow full-access, no sandbox in this conversation with Codex Agent
```

"Allow … for this turn" takes it for that turn. "Always allow" takes it for the rest of that conversation with the delegate: later turns that ask for the same or less are not put to you again, and each such report says that it ran on your earlier answer. It goes by the backend's session, so it holds when the conversation is continued with `--resume` from a later Claude session, and a new conversation starts without it. A turn must still ask: with nothing on its first line it runs with what the mode gives. Any other answer, or none, keeps the mode's option. In don't-ask mode nobody is asked: the mode's option stands unless you allowed more for that conversation earlier. Claude is told to write these options only when you ask, for example "use a full-access Codex for this, it needs adb".

## Before relying on an option

- `plan` is not "writes nothing": agy writes its plan into its own data directory, without asking.
- agy runs no commands below `auto` without asking you. In plan or don't-ask mode it runs none at all, so it cannot run `git diff` or a test; put the diff in the brief.
- Grok's `plan` writes its plan into its own data directory too; the report holds the plan.
- `approve-for-me` and `auto` trust the backend's own judgement, which has let a write outside the workspace through.
- `full-access`, `skip-permissions`, `always-approve` and `danger-full-access` mean what they say: the delegate can touch anything your account can.
- Codex has no network in its sandbox, so `npm install` and the like need `full-access` or `--sandbox disabled`.
- In read-only mode Codex seldom asks to step outside its sandbox by itself; it tends to say it cannot. Ask it to request approval if you want it to try.
