# Known limitations

The short list is in the [README](../README.md#things-to-know). This is all of them.

- The plugin is a [mod](https://code.claude.com/docs/en/plugins/mods/overview.md), and the API of mods still changes between Claude Code releases: an update of Claude Code can break something here until the plugin follows.
- In auto mode the report goes through Claude Code's internal hand-back tool, which is not part of the documented API.
- A turn lives inside its subagent. Stopping the subagent, a reload or an update of the plugin, or quitting Claude Code ends the turn in flight, and a stopped turn hands back no report. The backend's session stays: continue it with SendMessage, or in a later Claude session with `--resume` and the id from an earlier report.
- The records of turns are for looking, not for running: `status` and `result` show a turn, but nothing can take a stopped turn up where it left off, other than continuing its conversation.
- In auto mode Claude Code reviews a subagent's report before Claude reads it. For a delegate it reviews a short notice, and the plugin delivers the full report in the notice's place, so the text of a report over 1,000 characters is not part of that review. Claude Code still marks it as another agent's words and scans it for instructions. Should the model not hand the notice back unchanged, the report arrives under a note that the classifier was unavailable. In other modes no such review runs.
- Claude Code saves a very long report to a file and shows Claude its beginning and the file's path, from which Claude reads the rest. A report of 64,000 characters was saved that way, one of 45,000 was not.
- In auto mode each turn makes one call of the agent type's model (Sonnet) to report that it has finished, which is billed like any subagent's call. In other modes no model is called.
- The subagent's panel names the model of the agent type (Sonnet), not the backend's model. The report's headline names the real one.
- A turn's rows are shell commands, and the agent types list the Bash tool for them. The only command a delegate's subagent runs is the plugin's own `wait`; any other Bash call of it is refused. Where that command cannot run (plan mode, or a shell without `node`), the plugin answers the rows itself: they still show in the subagent, but not among its tasks. Such a row is never shown as failed: that is done with the command's exit code.
- agy does not mark which of its words are its answer. What it says before it goes on to another step is shown in the subagent as it comes, and the report holds all of it once more, with its last words.
- A message sent to a delegate while its turn runs reaches the backend as soon as Claude Code delivers it to the subagent. Claude Code moves the row that is waiting to the background for that, so it takes seconds; where it does not (a message you type in the subagent's own view, `claude -p`, or rows that run no command) the message waits for the row to end, up to a minute and a half. A message that comes just as the backend finishes starts another turn of the same conversation in the same run, which has its own headline in the report. After a turn that failed, it is not passed on, and the report names it.
- Claude can send such a message only to a delegate in the background: while one runs in the foreground, Claude waits for it.
- A turn that nothing follows for four minutes is stopped by its bridge, with a note in its record. That is how a turn ends when its subagent went away between two steps; a machine that slept is not counted.
- Claude Code's question dialog always has a field for text; it cannot be left out.
- What you set up in a backend itself still applies on top of the mode's option: Codex's exec-policy rules and MCP approval settings, agy's allow-lists, Grok's permission rules and hooks. A mode is not a guarantee against them.
- A delegate's answer is passed on as it is, after the plugin's own lines, so it could imitate a `note:` line. Claude is told to treat it as another model's work.
- In Claude Code on the web, choosing "Accept edits" was seen to reach the plugin as default mode, so the delegate ran with the default mode's option.
- Codex's "don't ask again in this session" lasts one task, since each task starts a new Codex process.
- agy runs a slow command in the background and ends its turn before the command has finished. The turn waits for it to carry on, up to 30 minutes without a sign of life (`DELEGATE_AGY_BACKGROUND_WAIT_SEC`) or two hours in all (`DELEGATE_AGY_BACKGROUND_MAX_SEC`). What agy had said by then is the answer, with a note.
- A command agy starts to keep running (a server, an emulator) is not waited for, and keeps running after the turn. The report names it.
- agy answers a resumed session's `session/load` while it is still replaying the history, so a resumed turn waits for a second of quiet before it sends the prompt.
- Grok does not mark its answer either: its report, too, holds all it said on the way.
- Grok can end its turn with a command or a subagent of its own still at work, and goes on by itself when that ends. The turn waits for it, up to 10 minutes after Grok's last words (`DELEGATE_GROK_BACKGROUND_WAIT_SEC`). Grok does not say which commands are servers, so a turn that starts one takes those 10 minutes; then the command is stopped with the turn, and the report names it.
- Grok often makes several calls in one step. When one of them is declined, Grok drops the ones after it too, and makes them again if it still wants them. Only the declined ones are listed in the report.
- When its model cannot be reached, Grok tries again for minutes before it gives up. The subagent shows each try.
- A question Grok puts to you with its own question tool is not shown: Grok is told that it cannot ask, and usually puts the question in its answer.
- What Grok's own subagents do is not shown step by step, only that one started and what it answered. What they ask permission for is put to you like the delegate's own requests.
- DeepSeek Harness is a developer preview that changes often, sometimes in ways that break its users. The plugin drives it by the interface its SDKs use and loads a small module of its own into it, so an update of it can stop the backend until the plugin follows. It was tested with 0.4.0-rc.1.
- The harness has no way to stop a turn, so stopping a DeepSeek delegate ends its process. The conversation is kept and can be continued.
- When it is used with DeepSeek's own API, the harness uploads the log of each session to DeepSeek unless told not to. The plugin turns that off for a delegate's turns. Your own sessions follow your own settings.
- DeepSeek, too, is waited for when it ends its turn with work of its own still going on, up to 10 minutes after it was last at work (`DELEGATE_DSH_BACKGROUND_WAIT_SEC`), and is told that it cannot ask with its question tool.
- DeepSeek's own subagents cannot ask for more than its permission gives: the harness refuses such a step there and then. You are not asked, and the report does not list it. DeepSeek itself can ask.
- Where a provider lists more than 40 models, as OpenRouter does, `/delegate:models` shows its DeepSeek models alone. Any other id of it is taken as well.
- Below `full-access`, Codex cannot commit inside a worktree: its sandbox does not include the main repository's `.git` directory. A worktree isolates files; it does not widen permissions.
- agy's default model may not be available on every account or gateway; name one with `--model` if a task fails with "not found".
- Tested on Linux with Claude Code 2.1.354, codex-cli 0.171.0 and agy 1.5.15, with grok 2.0.25, and with dsh 0.4.0-rc.1. `codex app-server` is marked experimental upstream. Windows and `claude -p` were not tested with this version.
