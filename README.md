<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/media/hero-mobile.svg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
    <img src="docs/media/hero-light.svg" width="840" alt="delegate — Run your coding agents as native Claude Code subagents. Stay in Claude Code. Put your other subscriptions to work. Claude plans, DeepSeek builds, Codex and Antigravity review. Or hand them the same problem and see where they disagree.">
  </picture>
</p>
<p align="center">Runs <b>Codex</b> · <b>Antigravity</b> · <b>Grok</b>&nbsp;·&nbsp;<b>DeepSeek&nbsp;Harness</b></p>
<p align="center">
  <a href="#install"><b>Install</b></a> · <a href="#recipes">Recipes</a> · <a href="docs/usage.md">Docs</a> · English · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/media/demo.svg" width="800" alt="Codex and Antigravity review the same file in the background as Claude Code subagents. Halfway through, the user tells Codex to check signOut() too. Claude then compares the two reports: both confirm that a refresh in flight restores the token after signOut(), and they differ on two other findings.">
</p>
<details>
<summary><b>Desktop App</b></summary>
<br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/demo-desktop-dark.svg">
  <img src="docs/media/demo-desktop-light.svg" width="1280" alt="The Claude Code desktop app. Codex and Antigravity review the same file in the background as subagents, listed in a pane beside the chat. Halfway through, the user tells Codex to check signOut() too, and the message shows up in Codex’s own view. Claude then compares the two reports in a table.">
</picture>
</details>

The other agent does the reading, testing, and debugging through its own account. Claude writes the brief and reads the report, and no Claude model sits in between while it works.

Every delegate is a native subagent: watch it work, [change its mind halfway](#change-its-mind-while-it-works), run several in parallel, give each its own worktree, or [pick the conversation up tomorrow](#pick-the-conversation-up-tomorrow). No new API keys: each agent uses the CLI login or provider you already set up.

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**Available now** · OpenAI Codex (GPT) · Google Antigravity (Gemini) · Grok Build (Grok) · DeepSeek Harness (DeepSeek)<br>
**On the roadmap** · OpenCode · [add your own](CONTRIBUTING.md#adding-a-backend)

*Works with Claude Code 2.1.354 or later and any one of the four agents. [What you need](#install).*

## Recipes

Ask in plain language, and Claude picks the subagent.

### Let DeepSeek do the legwork

```text
Plan how to add retries to src/api.ts, then have DeepSeek build it in its own worktree.
Review its diff before you show it to me.
```

Your conversation stays with Claude, which makes the plan and has the last look. Reading the code, writing it and running the tests all go through your DeepSeek account. Codex, Gemini or Grok can take the job just as well.

### Put two reviewers on the same diff

```text
Have Codex and Gemini each review my diff in the background.
Compare their findings and tell me what to fix first.
```

What both of them find goes to the top of your list. Where they differ, you know where to look. Swap in Grok or DeepSeek Harness, or ask all four.

### Change its mind while it works

No need to stop a delegate and start over. Say so:

```text
Tell Codex to check signOut() too
```

In the run above, that reached Codex five seconds into its review. You can also open the subagent and type to it yourself. Either way, one report answers it all.

### Hand off the long job

Send the time-consuming part to a subscription you barely touch, and keep working:

```text
Have Codex find out why tests/session.test.ts fails intermittently, in the background
Have Gemini fix the bug in math.js in its own worktree
Have DeepSeek write the missing tests for src/auth.ts in another worktree
```

### Pick the conversation up tomorrow

A delegate remembers its whole conversation. Follow up in the same session:

```text
Ask the same reviewer for the smallest test that would catch it
```

Or in another one: a report names its `session:`, and `--resume <id>` brings back the reviewer that read your code last week.

Want a certain model? Name it: "on gemini-4-neon-high". `/delegate:models` lists what your CLIs offer. Prefer a command? `/delegate:run codex <task>`. The options are in [docs/usage.md](docs/usage.md).

## Install

You need Node.js 18.18 or later, Claude Code 2.1.354 or later (`claude --version` tells, `claude update` updates), and one of these, installed and signed in:

- **Codex**: `npm install -g @openai/codex`, then `codex login`. A model provider with an API key in `~/.codex/config.toml` works too.
- **Antigravity**: [install the CLI](https://antigravity.google/docs/getting-started/?tab=cli), then run `agy` once and sign in. Its Gemini API key or gateway setup works too. (This is `agy`, not the Gemini CLI.)
- **Grok**: `curl -fsSL https://x.ai/cli/install.sh | bash`, then run `grok` once and sign in. A model with an API key in `~/.grok/config.toml` works too.
- **DeepSeek Harness**: `npm install -g @deepseek-ai/dsh`, then run `dsh web` once and sign in or save an API key. Its other model providers, such as OpenRouter, work too. (It is a developer preview.)

Then, in Claude Code:

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` says which agents are ready, and what to do about one that is not. Then give it something real:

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

## What you see

- **The work, as it happens.** Open the subagent to read what the delegate says and follow the steps it takes.
- **A report that names its source.** The model, the time, the permission and the session id come first, then the delegate's own words.
- **Its questions, in Claude Code.** When a delegate needs permission, you get the agent's own answers to pick from. Or type what it should do instead.
- **Every turn on record.** `/delegate:status` lists the turns, and `/delegate:result` shows what one answered and did. Or ask: "how far is the Codex review?"

## Permissions

A delegate follows your conversation's permission mode. In plan mode it cannot change your code, in default mode it asks you before it changes anything, and when you switch modes between turns, it follows.

Need more for one task? Say so: "use a full-access Codex for this, it needs adb". A delegate gets more than your mode gives only once you have allowed it. What each mode gives each agent is in [docs/permissions.md](docs/permissions.md).

## Things to know

- Tested on Linux; Windows and `claude -p` were not tested with this version. The plugin is a [mod](https://code.claude.com/docs/en/plugins/mods/overview.md): code that runs inside Claude Code, on an API that still changes between releases.
- A delegate sees the brief Claude writes, not your conversation.
- The subagent's panel says Sonnet, but the agent's own model does the work, and the report names it. The plugin calls Sonnet only in auto mode, once at the end of each turn, to send a short notice. When the report is over 1,000 characters, Claude Code reviews that notice, not the report's text.
- Antigravity asks before every command below `auto`, and in plan or don't-ask mode it runs none.
- Codex has no network in its sandbox, and below `full-access` it cannot commit inside a worktree.
- A Grok or DeepSeek Harness turn that starts a server waits 10 minutes for it to end, then stops it.

The full list is in [docs/limitations.md](docs/limitations.md). How the plugin works, and why it is built this way, is in [docs/architecture.md](docs/architecture.md).

Built with itself: Claude, GPT and Gemini argued this README out over six rounds in one Claude Code session. They disagreed about the headline. DeepSeek reviewed the code that connects DeepSeek Harness.

If delegate put an idle subscription to work, give it a star.

## License

MIT. See [LICENSE](LICENSE).
