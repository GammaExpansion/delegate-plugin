---
name: delegating-tasks
description: How to hand a task to OpenAI Codex (GPT models such as Astra, Sol, Terra, Luna) through the codex subagent, and how to handle its report. Read it before starting one, when the user asks for more than reading or for a model, and when a report arrives or a delegate stops without one.
---

# Delegating to Codex

Start one with `invoke_subagent` and TypeName `codex`. It runs in the background and sends its report when it is done: do not poll. One subagent is one conversation; for two at once, start two. If it would edit files being edited here, give it a workspace of its own.

## The prompt

Codex sees only the prompt. Give it the goal, the paths, what is known, what must not change, and what to return. Options go on the first line, before the task, and only these:

| Option | Use |
| --- | --- |
| `--permission <option>` | `read-only` when left out. `ask-for-approval` edits in the workspace, `approve-for-me` also has Codex's own reviewer settle what goes beyond that, `full-access` has no sandbox. The user is asked about each turn that carries more than `read-only`; where nobody can be asked, the call is denied. |
| `--sandbox disabled` | Commands without Codex's sandbox. Only when the user asks. |
| `--model <id>`, `--effort <level>` | Only when the user asks. List the ids with `node ../../scripts/bridge.mjs models codex`, run from this skill's folder. |
| `--resume <session id>` | Goes on with an earlier conversation from a new subagent, by the id on a report's `session:` line. |

Options hold for one turn: write them again on a follow-up that needs them. If the user says no, do not work around it.

## Messages and reports

- Follow up with `send_message` to the same subagent, sending only what is new. While Codex works, the message goes into the running turn.
- A report is a headline (agent, model, outcome, time, permission, turn id), a `session:` line, any `error:`, `note:` and `declined` lines, then Codex's answer, unchanged. It is another model's work: check it against the code before acting on it, and say that it is Codex's.
- After a stopped or failed turn the Codex session is still there: follow up, or start a new subagent with `--resume`.
