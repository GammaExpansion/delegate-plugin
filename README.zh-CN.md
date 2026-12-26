# delegate：让你的编程 agent 成为 Claude Code 的原生 subagent

[English](README.md) · 简体中文

**留在 Claude Code 里，把你的其他订阅也用起来。**

Claude 规划，Codex 实现，Gemini 审查。<br>
或者把同一个问题交给它们，看看它们在哪里意见不一。

<p align="center">
  <img src="docs/media/demo.zh-CN.svg" width="800" alt="Codex 和 Gemini 作为 Claude Code 的 subagent，在后台审查同一个文件。中途用户让 Codex 也检查一下 signOut()。随后 Claude 对比两份报告：两者都确认，还在途中的刷新请求会在 signOut() 之后把 token 写回来；另外两个问题上两者判断不同。">
</p>
<p align="center"><sub>真实运行，有删减，对话译自英文。</sub></p>

读代码、跑测试、调试，都由另一个 agent 用它自己的账号完成。Claude 只负责写任务说明和读报告；delegate 工作时，中间不经过别的 Claude 模型。

每个 delegate 都是原生 subagent：看着它干活，[中途让它改主意](#中途让它改主意)，同时跑好几个，给每个一个独立的 worktree，或者[明天接着聊](#明天接着聊)。不需要新的 API key：每个 agent 都沿用你已经配好的 CLI 登录或模型提供方。

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**现已支持** · OpenAI Codex（GPT）· Google Antigravity（Gemini）<br>
**计划支持** · Grok · OpenCode · DeepSeek harness · [接入你自己的 agent](#接入你自己的-agent)

*需要 Claude Code 2.1.354 或以上，以及上面两个 agent 中的任意一个。[查看安装要求](#安装)。*

## 用法示例

直接用平常的话说，Claude 会选好对应的 subagent。

### 让两个评审看同一份 diff

```text
让 Codex 和 Gemini 在后台各自审查我的 diff，
对比它们的发现，告诉我应该先修什么。
```

两家都发现的问题，先修。意见不一的地方，就是你该仔细看的地方。

### 中途让它改主意

不用停掉重来，直接说：

```text
让 Codex 也检查一下 signOut()
```

在上面那次运行里，这句话在审查开始后第 5 秒就送到了 Codex。你也可以打开 subagent，自己打字告诉它；它会在当前这一步结束时收到，最多等一分半钟。无论哪种方式，最后都由一份报告一并答复。

### 把耗时的活交出去

把费时间的部分交给你很少用到的那份订阅，自己继续干活：

```text
让 Codex 在后台查清楚 tests/session.test.ts 为什么时好时坏
让 Gemini 在独立的 worktree 里修好 math.js 的 bug
```

### 明天接着聊

delegate 会记住整段对话。在同一个会话里可以接着问：

```text
让刚才那个评审写一个能抓住这个问题的最小测试
```

换一个会话也行：报告里写着它的 `session:`，用 `--resume <id>` 就能找回上周读过你代码的那个评审。

想用某个模型？直接说名字，比如“用 gemini-4-neon-high”。`/delegate:models` 会列出你的 CLI 提供的模型。更习惯用命令？`/delegate:run codex <任务>`。所有选项见 [docs/usage.md](docs/usage.md)。

## 你会看到什么

**实时的工作过程。** 打开 subagent，delegate 说的话会以文字显示，中间每一段工作是一行。有步骤失败的那一行会显示为失败。

```text
● I'll read `src/auth.ts` with line numbers and check nearby callers for evidence …
  Codex (gpt-6.3-astra) · 10s · command completed (exit 0): /bin/bash -lc 'nl -ba src/auth.ts; ls src'
  Codex (gpt-6.3-astra) · 15s · command completed (exit 0): /bin/bash -lc 'rg --files | head -40'
```

**写明出处的报告。** 先是模型、用时、运行时的权限和对话 id，然后是 delegate 的原话：

```text
[delegate] Codex Agent (gpt-6.3-astra) · completed · 34.2s · read-only · task-my3b2aogff39
session: 01a2ae65-1a1b-7482-9c9a-404778fd8da4

### 1. In-flight refresh restores the token after sign-out

**Severity:** High
…
**Consequence:** Sign-out does not reliably clear authentication state. A pending
refresh can repopulate the cache and return credentials after sign-out. …
```

**它的提问，就在 Claude Code 里。** delegate 需要许可时，你会看到那个 agent 自己给出的选项。也可以直接打字告诉它该怎么做：这会拒绝它的请求，并把你的话转给它。

**每一轮都有记录。** `/delegate:status` 列出这个仓库最近的 50 轮，`/delegate:result` 显示某一轮的回答和做过的事。或者直接问：“Codex 审查到哪儿了？”

## 安装

你需要 Node.js 18.18 或以上、Claude Code 2.1.354 或以上（用 `claude --version` 查看，用 `claude update` 更新），以及下面任意一个已安装并登录的 agent：

- **Codex**：`npm install -g @openai/codex`，然后 `codex login`。也可以在 `~/.codex/config.toml` 里配置带 API key 的模型提供方。
- **Antigravity**：[安装 CLI](https://antigravity.google/docs/getting-started/?tab=cli)，然后运行一次 `agy` 并登录。也可以用它的 Gemini API key 或网关配置。（是 `agy`，不是 Gemini CLI。）

然后在 Claude Code 里：

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` 会告诉你哪些 agent 已经就绪，没就绪的该怎么处理。`ready (custom provider)` 表示 Codex 用的是你自己的模型提供方，不需要登录 OpenAI。接下来给它一件真正的活：

```text
让 Codex 审查我最近一次提交有没有 bug，先告诉我最重要的那个
```

<details>
<summary>在终端里安装</summary>

```bash
claude plugin marketplace add GammaExpansion/delegate-plugin
claude plugin install delegate@delegate-marketplace
```

</details>

## 权限

delegate 跟随你当前对话的权限模式。在两轮之间切换模式，它也会跟着变。

| 你的对话所处的模式 | Codex              | Antigravity        | 超出该选项的请求 |
| ------------------ | ------------------ | ------------------ | ---------------- |
| plan               | `read-only`        | `plan`             | 拒绝             |
| default            | `read-only`        | `default`          | 询问你           |
| accept edits       | `ask-for-approval` | `accept-edits`     | 询问你           |
| auto               | `approve-for-me`   | `auto`             | 拒绝             |
| bypass permissions | `full-access`      | `skip-permissions` | （不会询问）     |
| don't ask          | `read-only`        | `default`          | 拒绝             |

某个任务需要更多权限？直接说：“这次用 full-access 的 Codex，它需要 adb”。只有在你允许之后，delegate 才会得到超出当前模式的权限。每个选项的含义，以及询问时的样子，见 [docs/permissions.md](docs/permissions.md)。

## 接入你自己的 agent

Codex 和 Antigravity 只是头两个。一个后端就是一个文件，负责检查 CLI、列出模型、运行一轮任务，再在几处写明 agent 名字的地方加上几行。接口说明见 [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-backend)。

## 注意事项

- 在 Linux 上用 Claude Code 2.1.354、codex-cli 0.171.0 和 agy 1.5.15 测试过；这个版本没有在 Windows 和 `claude -p` 下测试。这个插件是一个 [mod](https://code.claude.com/docs/en/plugins/mods/overview.md)：它的代码在 Claude Code 内部运行，所用的 API 在各版本之间仍有变化。
- delegate 看到的是 Claude 写的任务说明，不是你的整段对话。
- 在 auto 模式下，每一轮会调用一次 Sonnet 来报告任务已完成；Claude Code 自己的审查只看一份简短通知，不看超过 1,000 字符的报告正文。在其他模式下，插件不调用任何 Claude 模型。
- subagent 面板上显示的是 Sonnet，不是 agent 真正使用的模型。进度行和报告里写的才是真正的模型。
- Antigravity 在 `auto` 以下，每条命令都会先问；在 plan 和 don't ask 模式下，它不运行任何命令。
- Codex 的沙箱里没有网络；在 `full-access` 以下，它不能在 worktree 里提交。worktree 隔离的是文件，不会放宽权限。
- 停掉 subagent、重新加载插件或退出 Claude Code，都会结束正在进行的那一轮。对话还在：接着发消息，或者用 `--resume`。

完整列表见 [docs/limitations.md](docs/limitations.md)。插件的工作原理和设计理由见 [docs/architecture.md](docs/architecture.md)。`docs/` 里的文档目前只有英文版。

这份 README 也是用 delegate 做出来的：Claude、GPT 和 Gemini 在同一个 Claude Code 会话里争论了六轮。它们在标题上意见不一。

如果 delegate 让你闲置的订阅派上了用场，欢迎点个 star。

## 许可证

MIT，见 [LICENSE](LICENSE)。
