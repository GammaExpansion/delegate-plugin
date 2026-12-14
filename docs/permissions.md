# Permissions

A delegate runs under one of its backend's own permission options, picked from the permission mode your conversation is in when the delegate starts or is continued:

| Your conversation's mode | Codex              | Antigravity        | A request beyond the option |
| ------------------------ | ------------------ | ------------------ | --------------------------- |
| plan                     | `read-only`        | `plan`             | declined                    |
| default                  | `read-only`        | `default`          | you are asked               |
| accept edits             | `ask-for-approval` | `accept-edits`     | you are asked               |
| auto                     | `approve-for-me`   | `auto`             | declined                    |
| bypass permissions       | `full-access`      | `skip-permissions` | (nothing is asked)          |
| don't ask                | `read-only`        | `default`          | declined                    |

In auto mode Claude Code asks you nothing and leaves it to its classifier; a delegate there leaves it to its backend's own reviewer, and declines what that leaves over. What was declined is in the report.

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

## When a delegate asks

Where you are asked, the question shows the backend's own answers, declining ones first:

| Codex                                       | Antigravity                     |
| ------------------------------------------- | ------------------------------- |
| No, continue without it                     | No, continue without it         |
| Yes, just this once                         | Yes, just this once             |
| Yes, and don't ask again in this session    |                                 |
| No, and stop Codex                          | No, and stop Antigravity        |

The backend waits for your answer. Codex's "don't ask again in this session" lasts as long as its process, which is the one task it was started for. agy offers only allow and deny. Codex can also ask for more permissions for the rest of the turn (paths it may write, network access); the question lists them, and "yes" grants them for that turn. A request too long to show in full (over 2,000 characters) can only be declined.

The question also takes text of your own. That declines the request, and your words go to the delegate: to Codex at once, into the running turn, and to agy right after its turn. The report notes what you wrote.

## Asking for more or less

A task can ask for another option or sandbox with `--permission` and `--sandbox` on its prompt's first line. Less than your mode gives (a lower option, or a sandbox) is taken as it is. More (a higher option, or Codex without its sandbox) is put to you first:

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
- `approve-for-me` and `auto` trust the backend's own judgement, which has let a write outside the workspace through.
- `full-access` and `skip-permissions` mean what they say: the delegate can touch anything your account can.
- Codex has no network in its sandbox, so `npm install` and the like need `full-access` or `--sandbox disabled`.
- In read-only mode Codex seldom asks to step outside its sandbox by itself; it tends to say it cannot. Ask it to request approval if you want it to try.
