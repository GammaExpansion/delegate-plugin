# Architecture

## How it works

The plugin is a mod: its hooks are a TypeScript module that runs inside Claude Code.

```mermaid
sequenceDiagram
    participant C as Claude
    participant S as delegate subagent
    participant H as turn.step hook
    participant B as bridge.mjs
    participant A as codex app-server or agy acp
    C->>S: Agent or SendMessage, with the brief
    S->>H: model request
    H->>B: start the turn
    B->>A: prompt
    loop while the turn runs
        A-->>B: events and approval requests
        H-->>S: a row, which waits on the turn's record
    end
    A-->>B: answer
    H-->>S: the report
    S-->>C: the report
```

- `delegate:codex` and `delegate:agy` are registered as agent types, but their model does none of the work. A `turn.step` hook answers the model requests of their loops. The first of a turn reads the latest message sent to the subagent and starts the turn on the backend; while the turn runs, each request is answered with a row (a Bash call the plugin writes, which runs the bridge's `wait` on the turn's record; a `tool.check` hook allows that command and refuses any other), with whatever the delegate has said since the last one as text before it; the one after the turn has ended is answered with the backend's answer, as the subagent's report. Outside auto mode the report is the subagent's last words. In auto mode it goes through Claude Code's hand-back tool, by a call the agent type's own model (Sonnet) makes: see [A report by way of a notice](#a-report-by-way-of-a-notice).
- The module cannot run Node, so each turn starts `scripts/bridge.mjs`. The request goes in on stdin, events come back as JSON lines, and answers to the backend's requests go back as files in a control directory the bridge makes for the turn. That directory is in the system temp directory, where a backend's sandbox can write, so every file the bridge reads must carry a random token it sent to the module on stdout alone: a delegate cannot answer its own request. When the subagent is stopped, the bridge is stopped, and it interrupts the backend.
- A message that reaches the subagent while its turn runs is seen by a `session.receive` hook, or, where a person typed it in the subagent's own view, by a `session.append` hook, since that kind raises only the row it becomes. Either writes it to the control directory, once. The bridge says it to the backend: Codex takes it with `turn/steer`, and agy as a second `session/prompt`, on which it ends the first one and goes on with the same work. A message that comes just as Codex ends its turn opens another one in the same run. One that reaches the subagent once the backend's turn has completed is taken by the hook that answers the loop: it runs the bridge again on the same session before it hands the report back.
- The permission mode comes with every spawn of the subagent, the first and each continuation, so a delegate follows a mode you switch to between turns.
- Each subagent's backend session id is kept in the plugin's store, so a continued conversation resumes the same backend session. A session that can no longer be resumed fails the turn, and nothing is started in its place: a delegate that has lost what it knew does not carry on as if it had not.
- What a reload of the plugin must not lose (each subagent's mode, each turn taken on, the progress line) is in Claude Code's session state, and a turn is never run twice.

```text
plugins/delegate/
├── .claude-plugin/plugin.json
├── .codex-plugin/plugin.json   the same plugin in Codex: names codex/, and keeps Codex from hooks/ and commands/
├── codex/                      the Codex half: MCP server, its turns, sandbox → option, skill
├── hooks/
│   ├── register.tsx     the hooks: agent types, turn.step, questions, progress, tools
│   ├── agents.ts        the two agent types as Claude sees them
│   ├── answer.ts        answering a model request in place of the model
│   ├── bridge.ts        running a turn through the bridge
│   ├── permissions.ts   mode → option, and what a task may ask for
│   └── options.ts       the options on a prompt's first line
├── scripts/
│   ├── bridge.mjs       one turn per process; status, result, models and setup
│   └── lib/             JSON-RPC client, the backends, the hosts, the records of turns, the report
├── commands/            run, status, result, setup, models
├── skills/              delegating-tasks
├── types/index.d.ts     the progress value the hooks keep in $.state
└── tests/               the mod's own tests (claude plugin test)
```

To see what a backend really sent, set `DELEGATE_TRACE=1` where Claude Code starts: every JSON-RPC message of a turn goes to a new `delegate-trace-…` directory in the system temp directory, which the report names. The trace holds the prompt and everything the delegate read or wrote.

## In Codex

Codex starts `codex/server.mjs` as an MCP server with a session, and that takes the place of the hooks: it runs each turn through the same `bridge.mjs`, answers through the same control directory, and reads the same kind of records (kept under `$CODEX_HOME/plugins/data/delegate/`). `DELEGATE_HOST=codex` tells the shared code which agents to offer and how to word its texts (`scripts/lib/host.mjs`).

- `start` returns once the bridge has given the turn an id. `wait` only watches: when it times out or is cancelled, the turn goes on.
- The session's directory and sandbox come in the `_meta` of every tool call, because the server declares the capability `codex/sandbox-state-meta`. Nothing the model writes can raise what a delegate may do: `permission` beyond the session's goes to the user first.
- A question to the user is an MCP elicitation, one at a time. Codex shows it whether or not a call is in progress, and declines it by itself where nobody can be asked.
- When Codex closes the server's stdin, the server stops its bridges, which interrupt their agents. Were it killed, the lease ends them within a minute.

Why not a native subagent, as in Claude Code? Codex's custom agents ignore a `model_provider` of their own, so there is no place for the plugin to answer in the model's stead.

## Design decisions

### A delegate is a native subagent

Earlier versions had a forwarding subagent run a script in a loop: start a job, wait on it in short calls, read the answer from a file. Every step was a model call, and background runs, follow-ups, stopping and worktrees each needed machinery of their own. Now Claude Code's own subagent does all of that, and the plugin answers for the subagent's model. No model sits between Claude and the delegate while it works.

### A turn is many short steps

Claude Code ends a background subagent whose model request has been silent for ten minutes, and a delegate's turn can be silent for much longer: one long command, or a question waiting for you. So the plugin does not hold one request open for the whole turn. The turn runs on by itself, and each request of the subagent's loop is answered at once with a row: a tool call the plugin writes, which waits and returns when the delegate has done something more. The last request is answered with the report. A turn can take as long as the backend takes, and what it did on the way can be read row by row.

### A report by way of a notice

In auto mode Claude Code reviews what a subagent did before its report reaches the conversation, and it does so through the reply of the subagent's model that hands the report back. A report the plugin handed back itself had no such reply behind it, and arrived under a note that the review was unavailable. So in auto mode the agent type's model is called once per turn, at the end. In front of it, as the result of the last row, is a notice: the report's headline, its session, and where the full report is on record; a report of up to 1,000 characters is its own notice. The model's only instruction is to hand that back unchanged. The plugin holds the model's reply until it is whole and lets it through only if it is the notice, to the character. Anything else is dropped, and the plugin hands the report back itself, under the note.

As the notice is delivered, an `agent.report` hook puts the full report in its place. Up to 1.4.1 the model copied the whole report instead. That took half a minute for 18,000 characters, cost as many tokens as the report had, and did not work for a report over 20,000 characters, which arrived under the note. Now the call takes a second or two whatever the report's length.

The price is that Claude Code's review reads the notice and not the text of a longer report. What the delegate may do was settled before that: by the permission it takes from the conversation's mode, and by the backend's own review of its actions where that option has one. Claude Code still marks the report as another agent's words and not the user's, and still scans its full text for what looks like instructions.

### Permissions follow the mode, and more needs your pick

Earlier versions had Claude write the permission option on every request, and nothing in code held it to the conversation. Now the mode decides, from what Claude Code reports at each spawn. A task can still ask for something else, but more than the mode gives takes your answer in a question, and only "Allow" counts: a dismissed question, text of your own, or a session where nobody can be asked keeps the mode's option.

### The backend's own answers, and your words when you have them

The question offers the backend's own answers rather than a yes and a no, so that "stop" and "don't ask again" mean what they mean to the backend. Claude Code's question dialog always takes text as well; rather than ignore it, the plugin declines the request and hands your words to the delegate.
