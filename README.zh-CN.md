# delegate — 把其他编程 agent 当成 Claude Code 原生 subagent 用

[English](README.md) · 简体中文

**不用离开 Claude Code，把手里的其他订阅也用起来。**

Claude 定方案，Codex 写代码，Gemini 做 review。<br>
或者把同一个问题丢给它们，看看分歧在哪儿。

<p align="center">
  <img src="docs/media/demo.zh-CN.svg" width="800" alt="Codex 和 Gemini 作为 Claude Code 的 subagent，在后台各自检查同一个文件。中途用户让 Codex 把 signOut() 也查一下。最后 Claude 对比了两份报告：两边都确认，如果刷新还没完成就调用 signOut()，请求一返回，token 又会被写回去；另外两个问题上，两边判断不同。">
</p>
<p align="center"><sub>来自真实运行记录（有删减），对话译自英文。</sub></p>

Claude 写好任务说明，等 agent 做完再看报告。读代码、跑测试、调试，走的都是 agent 自己的账号，中间不经过 Claude 模型。

delegate 启动的都是原生 subagent。你可以随时看进度、[中途改要求](#中途改要求)，也可以同时跑好几个，给它们各开一个 worktree。今天没聊完，[明天接着聊](#明天接着聊)。每个 agent 用的还是你在 CLI 里登录的账号或配好的模型服务商，不用另配 API key。

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**现已支持** · OpenAI Codex (GPT) · Google Antigravity (Gemini)<br>
**后续计划** · Grok · OpenCode · DeepSeek harness · [接入自己的 agent](#接入自己的-agent)

*需要 Claude Code 2.1.354 或更高版本，Codex 和 Antigravity 有一个就行。详见[安装要求](#安装)。*

## 常见用法

直接跟 Claude 说你想做什么，它会自己选 subagent。

### 一份 diff，两家一起 review

```text
让 Codex 和 Gemini 在后台各自 review 一下我的 diff。
对比一下两边发现的问题，告诉我先改哪儿。
```

两边都报的问题排在最前面。哪儿有分歧，你就重点看哪儿。

### 中途改要求

不用停掉重跑，直接补一句就行：

```text
让 Codex 把 signOut() 也查一下
```

上图那次，Codex 开始 review 才 5 秒就收到了这句话。你也可以点开 subagent 直接给它发消息，它做完手头这一步就会收到，最多等 1 分半。不管怎么发，它都会在同一份报告里回答你前后问的问题。

### 把耗时的活丢出去

哪家的订阅平时用得少，就把耗时的活交给哪家，你接着忙手头的事：

```text
让 Codex 在后台查一下 tests/session.test.ts 为什么偶发失败
让 Gemini 开个独立 worktree 把 math.js 里的 bug 修了
```

### 明天接着聊

delegate 会记住整段对话。在同一个 session 里可以接着追问：

```text
让刚才那个 reviewer 写个能测出这个问题的最小测试
```

换了 session 也能接着问上周帮你看代码的那个 agent。用 `--resume <id>`，ID 就在报告的 `session:` 那一行。

想指定模型，加一句“用 gemini-4-neon-high”就行。`/delegate:models` 会列出各个 CLI 能用的模型。习惯敲命令的话，可以直接用 `/delegate:run codex <task>`。所有选项见 [docs/usage.md](docs/usage.md)。`docs/` 下的文档只有英文版。

## 跑起来是什么样

**实时进度。** 点开 subagent，delegate 说的话会直接显示成文字，中间的操作分段列出来，一段一行。哪一段里有步骤失败，那一行就会标成失败。

```text
● I'll read `src/auth.ts` with line numbers and check nearby callers for evidence …
  Codex (gpt-6.3-astra) · 10s · command completed (exit 0): /bin/bash -lc 'nl -ba src/auth.ts; ls src'
  Codex (gpt-6.3-astra) · 15s · command completed (exit 0): /bin/bash -lc 'rg --files | head -40'
```

**报告会标明来源。** 开头列出模型、耗时、运行权限和 session ID，下面就是 delegate 的原话：

```text
[delegate] Codex Agent (gpt-6.3-astra) · completed · 34.2s · read-only · task-my3b2aogff39
session: 01a2ae65-1a1b-7482-9c9a-404778fd8da4

### 1. In-flight refresh restores the token after sign-out

**Severity:** High
…
**Consequence:** Sign-out does not reliably clear authentication state. A pending
refresh can repopulate the cache and return credentials after sign-out. …
```

**要你确认时，就在 Claude Code 里答复。** delegate 申请权限时，会列出它自己的选项给你选。你也可以打字让它换个做法：这次请求会被拒绝，你的话会转给它。

**每一轮都有记录。** 用 `/delegate:status` 查当前仓库最近 50 轮的记录，用 `/delegate:result` 看其中一轮答了什么、做了什么。直接问“Codex 那边 review 到哪儿了？”也行。

## 安装

需要 Node.js 18.18+ 和 Claude Code 2.1.354+（`claude --version` 查版本，`claude update` 升级）。下面两个 agent 至少装一个并登录：

- **Codex**：先运行 `npm install -g @openai/codex`，再运行 `codex login`。在 `~/.codex/config.toml` 里配好带 API key 的模型服务商也行。
- **Antigravity**：先[安装 CLI](https://antigravity.google/docs/getting-started/?tab=cli)，再运行一次 `agy` 并登录。用它的 Gemini API key 或网关配置也行。（是 `agy`，别和 Gemini CLI 搞混了。）

接着在 Claude Code 里运行：

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` 会告诉你哪些 agent 已经就绪，没就绪的该怎么处理。如果显示 `ready (custom provider)`，说明 Codex 走的是你自己配的模型服务商，不需要登录 OpenAI。接着直接拿个真实任务试试手：

```text
让 Codex 看看我最近一次提交有没有 bug，先说最要紧的那个
```

<details>
<summary>从终端安装</summary>

```bash
claude plugin marketplace add GammaExpansion/delegate-plugin
claude plugin install delegate@delegate-marketplace
```

</details>

## 权限

delegate 跟着当前对话的权限模式走。两轮之间切了模式，下一轮就按新模式跑。

| 当前对话的权限模式 | Codex              | Antigravity        | 超出权限时的处理 |
| ------------------ | ------------------ | ------------------ | ---------------- |
| plan               | `read-only`        | `plan`             | 直接拒绝         |
| default            | `read-only`        | `default`          | 向你确认         |
| accept edits       | `ask-for-approval` | `accept-edits`     | 向你确认         |
| auto               | `approve-for-me`   | `auto`             | 直接拒绝         |
| bypass permissions | `full-access`      | `skip-permissions` | （不会询问）     |
| don't ask          | `read-only`        | `default`          | 直接拒绝         |

某个任务临时需要更高的权限，可以直接说“这次要用 adb，给 Codex 开 full-access”。只有你同意了，delegate 才能拿到超出当前模式的权限。各个选项允许做什么、确认时会怎么问，见 [docs/permissions.md](docs/permissions.md)。

## 接入自己的 agent

Codex 和 Antigravity 是最先接入的两个 agent。每个后端就一个文件，负责检查 CLI、列出可用模型、跑一轮对话。要接入新的 agent，除了写这个文件，只需在定义 agent 名称的地方再加几行代码。接口见 [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-backend)。

## 注意事项

- 这版在 Linux 上测过，用的是 Claude Code 2.1.354、codex-cli 0.171.0 和 agy 1.5.15。没测 Windows，也没测 `claude -p`。delegate 是个 [mod](https://code.claude.com/docs/en/plugins/mods/overview.md)，代码直接跑在 Claude Code 里，用到的 API 还会随版本变化。
- delegate 只能看到 Claude 写给它的任务说明，看不到你和 Claude 的对话。
- auto 模式下，每轮结束时插件都会调用一次 Sonnet 来发完成通知。报告超过 1,000 个字符时，Claude Code 只审查那条简短的通知，不审查报告正文。其他模式下，插件不会调用任何 Claude 模型。
- subagent 面板上显示的是 Sonnet。agent 实际用的模型写在进度行和报告里。
- 权限低于 `auto` 时，Antigravity 每执行一条命令都要先问你。在 plan 和 don't ask 模式下，它一条命令也不会执行。
- Codex 在沙箱里不能联网。权限低于 `full-access` 时，它没法在 worktree 里提交。worktree 只隔离文件，不会给它额外的权限。
- 停掉 subagent、重新加载插件或退出 Claude Code，都会中断正在跑的这一轮。对话还在，直接追问或用 `--resume` 就能接着聊。

完整清单见 [docs/limitations.md](docs/limitations.md)。想了解插件是怎么实现的、为什么这么设计，可以看 [docs/architecture.md](docs/architecture.md)。

写这份 README 用的就是 delegate：Claude、GPT 和 Gemini 在同一个 Claude Code session 里争了六轮，连标题怎么写都有分歧。

要是 delegate 让你用上了原本闲着的订阅，给个 star 吧。

## 许可证

MIT，见 [LICENSE](LICENSE)。
