# In Codex

The same plugin runs in Codex, the other way round: Codex plans and coordinates, and Claude Code or Antigravity does the task through its own CLI and account.

```text
Have Claude and Gemini each review my diff. Compare their findings and tell me what to fix first.
```

This half is new. It was tested on Linux with codex-cli 0.179.0, Claude Code 2.1.355 and agy 1.6.2, in the TUI, `codex exec` and `codex app-server`. The desktop app and Windows were not tested.

## Install

You need Node.js 18.18 or later on `PATH`, and `claude` or `agy` installed and signed in.

```bash
codex plugin marketplace add GammaExpansion/delegate-plugin
```

```bash
codex plugin add delegate@delegate-marketplace
```

Then ask Codex to "check the delegate setup".

## How it differs from Claude Code

In Claude Code a delegate is a native subagent, because a mod can answer for the subagent's model. Codex has nothing like that: a plugin can bring skills, MCP servers and hooks, and a custom agent runs on the session's own model provider, whatever its file says. So here a delegate is a turn with an id, worked with through the tools of an MCP server, much as Codex works with its own subagents:

| Tool | |
| --- | --- |
| `start` | Starts a task on `claude` or `agy`, and returns the turn's id at once. |
| `wait` | Returns the report of the first of the named turns to end. |
| `send` | Says something more: into the turn that is running, or as a new turn of the same conversation. Works for turns of earlier Codex sessions too. |
| `stop` | Interrupts a turn, and returns how far it got. |
| `status`, `result` | The turns on record for this repository. |
| `models`, `setup` | The models each agent accepts, and whether the agents are ready. |

A skill tells Codex how to use them, so you ask in plain language. Pressing Esc while Codex waits ends the waiting, not the delegate.

## Permissions

A delegate follows the session's sandbox, which Codex sends with every call:

| This session | Claude | Antigravity | A request beyond that |
| --- | --- | --- | --- |
| read-only | `default` | `default` | you are asked |
| workspace-write | `accept-edits` | `accept-edits` | you are asked |
| workspace-write, approve for me | `auto` | `auto` | declined |
| full access | `bypass-permissions` | `skip-permissions` | (nothing is asked) |

Two kinds of question come up:

- **Codex's own, before `start` and `send`.** They send your text to another vendor's agent and may change files, and they say so, so Codex asks as it does for any such tool. "Always allow" settles it.
- **The delegate's, while it works.** What its option does not cover is shown in Codex, with the agent's own answers: no, yes, yes for the rest of the turn, or stop.

A task can ask for more than the session gives ("use Claude with bypass-permissions for this"), and you are asked first.

The agent's processes run outside Codex's sandbox, since they need their own login and network. What holds a delegate is its own permission option, not Codex's sandbox: `accept-edits` keeps Claude's edits to the directory because Claude Code does, and what you allow in Claude Code's own settings applies on top.

### `codex exec`

`codex exec` cannot ask, so it refuses `start` unless you allow it beforehand, in `~/.codex/config.toml`:

```toml
[plugins."delegate@delegate-marketplace".mcp_servers.delegate]
default_tools_approval_mode = "approve"
```

A delegate's own requests are declined there, and listed in its report.

## Keys in environment variables

Codex starts an MCP server with only the environment variables its config names. The plugin names the usual ones for Claude Code, Bedrock, Vertex, Gemini and proxies (`plugins/delegate/codex/mcp.json`); a CLI that is signed in needs none of them. A key under a name of your own does not get through, and Codex has no setting to add one to a plugin's server. A server of your own with the same name takes the place of the plugin's:

```toml
[mcp_servers.delegate]
command = "node"
args = ["/path/to/delegate-plugin/plugins/delegate/codex/server.mjs"]
env_vars = ["CODEX_HOME", "MY_GATEWAY_KEY"]
tool_timeout_sec = 7200
```

Name every variable the agents need: this list replaces the plugin's.

## Known limitations

- Codex is not told when a delegate ends: it has to `wait`. If it ends its turn first, ask it for the report.
- The TUI shows "Working" while Codex waits, not what the delegate is doing. Ask for the status from another session of the same repository, or stop the waiting with Esc and ask.
- A turn lives inside its Codex session and ends with it. Its record and the agent's conversation stay, and `send` goes on with it.
- Your own words cannot be typed in place of an answer to a delegate's question, as they can in Claude Code. Decline, and have Codex `send` them.
- Codex does not tell the plugin when a session is in plan mode, so a delegate there gets what the sandbox gives, edits included. The skill has Codex ask for `default` then, which edits nothing without asking you; that rests on Codex doing so.
- A Claude conversation belongs to the directory it was started in, and can only be resumed there.
- Claude Code refuses `bypass-permissions` when it runs as root, unless `IS_SANDBOX=1` is set.
- A turn waits for a subagent or command Claude left in the background, up to 30 minutes (`DELEGATE_CLAUDE_BACKGROUND_WAIT_SEC`). A server Claude started counts as one: stop the turn if you have its answer.
- It relies on `codex/sandbox-state-meta`, which Codex does not document. A Codex that does not send it is taken as read-only, and `start` then needs a `cwd`.
