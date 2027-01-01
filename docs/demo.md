# delegate at work

Two reviewers in the background, a change of mind halfway, and DeepSeek to fix what they found.

[README](../README.md) · English · [简体中文](demo.zh-CN.md)

## Desktop app

Every delegate is listed under Background tasks. Open one to watch it work, or to type to it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/demo-desktop-dark.svg">
    <img src="media/demo-desktop-light.svg" width="1280" alt="The Claude Code desktop app. Codex and Antigravity review the same file in the background as subagents, listed in a pane beside the chat. Halfway through, the user tells Codex to check signOut() too, and the message shows up in Codex’s own view. Claude then compares the two reports in a table. The user has DeepSeek fix what they found in its own worktree, and the pane shows it running.">
  </picture>
</p>

## Terminal

The delegates that are running are listed under the prompt, each with its time. Press ↓ to manage them.

<p align="center">
  <img src="media/demo-terminal.svg" width="800" alt="Codex and Antigravity review the same file in the background as Claude Code subagents. Halfway through, the user tells Codex to check signOut() too. Claude then compares the two reports: both confirm that a refresh in flight restores the token after signOut(), and Antigravity alone raises a third finding. The user then has DeepSeek fix them in its own worktree, and Claude will review the diff.">
</p>
