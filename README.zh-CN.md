# delegate — 把其他编程 agent 当成 Claude Code 原生 subagent 用

[English](README.md) · 简体中文

**不用离开 Claude Code，把手里的其他订阅也用起来。**

Claude 定方案，Codex 写代码，Gemini 做 review。<br>
或者把同一个问题丢给它们，看看分歧在哪儿。

<p align="center">
  <img src="docs/media/demo.zh-CN.svg" width="800" alt="Codex 和 Gemini 作为 Claude Code 的 subagent 在后台 review 同一个文件。中途用户让 Codex 把 signOut() 也查一下。最后 Claude 对比了两份报告：两边都确认未完成的刷新请求会在 signOut() 后把 token 写回去，另外两个问题上两家判断不同。">
</p>
<p align="center"><sub>来自真实运行记录（有删减），对话译自英文。</sub></p>

读代码、跑测试、调试全走对方自己的账号。Claude 只管派活和看报告，执行期间不经过任何 Claude 模型。

每个 delegate 都是原生 subagent：随时看它干活、[中途改需求](#干到一半也能改需求)、并行跑好几个、给每个配独立的 worktree，或者[明天接着聊](#明天接着聊)。不需要新配 API key，直接沿用你本机已经登录好的 CLI 或模型服务商。

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**现已支持** · OpenAI Codex (GPT) · Google Antigravity (Gemini)<br>
**后续计划** · Grok · OpenCode · DeepSeek harness · [接入自己的 agent](#接入自己的-agent)

*适用于 Claude Code 2.1.354 及以上版本，搭配上面任意一个 agent 即可。[查看环境要求](#安装)。*

## 常见用法

直接按平时说话的方式提需求，Claude 会自己选对应的 subagent。

### 一份 diff，两家一起 review

```text
让 Codex 和 Gemini 在后台各自 review 一下我的 diff，
对比一下两边找出的问题，告诉我该先修哪个。
```

两边都指出来的问题排在最前面修；结论不一样的地方，正好重点核对一下。

### 干到一半也能改需求

不用停掉重跑，直接补一句就行：

```text
让 Codex 把 signOut() 也查一下
```

上面那个例子里，这句话在 Codex 开始 review 第 5 秒就送过去了。你也可以直接点进 subagent，自己打字给它发消息；它会在手头这一步跑完时收到，最多等一分半钟。不管哪种方式，最后都会合并成一份报告一并回复。

### 把耗时的活丢出去

把费时间的部分交给平时很少用的那份订阅，自己继续干手头的活：

```text
让 Codex 在后台查一下 tests/session.test.ts 为什么偶发失败
让 Gemini 开个独立 worktree 把 math.js 里的 bug 修了
```

### 明天接着聊

delegate 会记住整段对话。在同一个 session 里可以接着追问：

```text
让刚才那个 reviewer 写个能测出这个问题的最小测试
```

换个 session 也行：报告里标着它的 `session:`，用 `--resume <id>` 就能把上周看过你代码的那个 reviewer 找回来。

想指定某个模型？直接点名就行，比如“用 gemini-4-neon-high”。`/delegate:models` 可以列出你本机 CLI 可用的模型。习惯敲命令的话，直接用 `/delegate:run codex <任务>`。完整选项见 [docs/usage.md](docs/usage.md)。

## 跑起来是什么样

**干活过程实时可见。** 点开 subagent，delegate 说的话直接显示为文本，中间穿插的每段操作各占一行；哪一段里有步骤失败，那一行就会标为失败。

```text
● I'll read `src/auth.ts` with line numbers and check nearby callers for evidence …
  Codex (gpt-6.3-astra) · 10s · command completed (exit 0): /bin/bash -lc 'nl -ba src/auth.ts; ls src'
  Codex (gpt-6.3-astra) · 15s · command completed (exit 0): /bin/bash -lc 'rg --files | head -40'
```

**标明来源的报告。** 开头写明模型、耗时、运行权限和对话 id，下面直接是 delegate 的原始回复：

```text
[delegate] Codex Agent (gpt-6.3-astra) · completed · 34.2s · read-only · task-my3b2aogff39
session: 01a2ae65-1a1b-7482-9c9a-404778fd8da4

### 1. In-flight refresh restores the token after sign-out

**Severity:** High
…
**Consequence:** Sign-out does not reliably clear authentication state. A pending
refresh can repopulate the cache and return credentials after sign-out. …
```

**需要确认时，就在 Claude Code 里答复。** delegate 请求权限时，会直接列出它自己的选项让你选。也可以直接打字告诉它改做别的，这样会拒绝原请求，并把你的指示发给它。

**每轮执行都有留档。** `/delegate:status` 可以列出当前仓库最近 50 轮记录，`/delegate:result` 用来查看具体某一轮的回复和执行过程。或者直接问：“Codex 那边 review 到哪儿了？”

## 安装

环境要求：Node.js 18.18 及以上、Claude Code 2.1.354 及以上（`claude --version` 查版本，`claude update` 升级），再加上下面任意一个已安装并登录的 agent：

- **Codex**：执行 `npm install -g @openai/codex`，然后 `codex login`。也可以在 `~/.codex/config.toml` 里配一个带 API key 的模型服务商。
- **Antigravity**：先[安装 CLI](https://antigravity.google/docs/getting-started/?tab=cli)，再运行一次 `agy` 完成登录。配好它的 Gemini API key 或网关同样可用。（注意是 `agy`，不是 Gemini CLI。）

接着在 Claude Code 里运行：

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` 会告诉你哪些 agent 已经就绪，没就绪的该怎么处理。如果显示 `ready (custom provider)`，说明 Codex 走的是你自己配的模型服务商，不需要登录 OpenAI。接着直接拿个真实任务试试手：

```text
让 Codex review 一下我最近一次 commit 有没有 bug，最重要的放最前面说
```

<details>
<summary>也可以通过终端安装</summary>

```bash
claude plugin marketplace add GammaExpansion/delegate-plugin
claude plugin install delegate@delegate-marketplace
```

</details>

## 权限

delegate 会跟随当前对话的权限模式；两轮之间切模式，它也会跟着切。

| 当前对话的权限模式 | Codex              | Antigravity        | 超出权限时的处理 |
| ------------------ | ------------------ | ------------------ | ---------------- |
| plan               | `read-only`        | `plan`             | 直接拒绝         |
| default            | `read-only`        | `default`          | 向你确认         |
| accept edits       | `ask-for-approval` | `accept-edits`     | 向你确认         |
| auto               | `approve-for-me`   | `auto`             | 直接拒绝         |
| bypass permissions | `full-access`      | `skip-permissions` | （不会询问）     |
| don't ask          | `read-only`        | `default`          | 直接拒绝         |

某个任务需要更大权限？直接说就行，比如“这个任务给 Codex 开 full-access，它要跑 adb”。超出当前模式的权限，必须经过你同意才会放行。各档权限的具体含义，以及请求确认时的界面样式，见 [docs/permissions.md](docs/permissions.md)。

## 接入自己的 agent

Codex 和 Antigravity 只是前两个。新增一个后端只需要写一个文件（负责检查 CLI、列出模型、执行一轮任务），再在声明 agent 名称的几处补上几行就行。接口说明见 [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-backend)。

## 注意事项

- 在 Linux 上用 Claude Code 2.1.354、codex-cli 0.171.0 和 agy 1.5.15 实测过；当前版本还没在 Windows 和 `claude -p` 下测试。本插件是一个 [mod](https://code.claude.com/docs/en/plugins/mods/overview.md)，代码直接运行在 Claude Code 内部，所依赖的 API 在各版本之间仍会变动。
- delegate 只看得到 Claude 写给它的任务说明，看不到你的完整对话。
- 在 auto 模式下，每轮会调用一次 Sonnet 汇报任务完成；此时 Claude Code 自身的审查只覆盖一条简短通知，不看超过 1,000 字符的报告正文。其他模式下，插件不会调用任何 Claude 模型。
- subagent 面板上显示的是 Sonnet，不是该 agent 实际跑的模型；真正用的模型以进度行和报告里写的为准。
- Antigravity 在低于 `auto` 的权限模式下，每执行一条命令都会先询问；在 plan 和 don't ask 模式下不会执行任何命令。
- Codex 的沙箱里没有网络；权限低于 `full-access` 时，也不能在 worktree 里 commit。worktree 只负责隔离文件，不会放宽权限。
- 停掉 subagent、重载插件或退出 Claude Code，都会中止正在跑的这一轮。不过对话还在，接着发消息或用 `--resume` 就能继续。

完整清单见 [docs/limitations.md](docs/limitations.md)，底层原理和设计取舍见 [docs/architecture.md](docs/architecture.md)（`docs/` 下的文档目前只有英文版）。

这份 README 本身就是用 delegate 写出来的：Claude、GPT 和 Gemini 在同一个 Claude Code session 里争了六轮。它们在标题上没谈拢。

要是 delegate 帮你把闲置的订阅派上了用场，顺手点个 star。

## 开源协议

MIT，详见 [LICENSE](LICENSE)。
