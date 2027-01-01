<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/media/hero-mobile.zh-CN.svg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.zh-CN.svg">
    <img src="docs/media/hero-light.zh-CN.svg" width="840" alt="delegate — 把其他编程 agent 当成 Claude Code 原生子代理来用。不用离开 Claude Code，把手里的其他订阅也用起来。Claude 定方案，DeepSeek 写代码，Codex 和 Antigravity 做 review。或者把同一个问题丢给它们，看看分歧在哪儿。">
  </picture>
</p>
<p align="center">支持 <b>Codex</b> · <b>Antigravity</b> · <b>Grok</b>&nbsp;·&nbsp;<b>DeepSeek&nbsp;Harness</b></p>
<p align="center">
  <a href="#安装"><b>安装</b></a> · <a href="#常见用法">常见用法</a> · <a href="docs/usage.md">文档</a> · <a href="README.md">English</a> · 简体中文
</p>

<p align="center">
  <img src="docs/media/demo.zh-CN.svg" width="800" alt="Codex 和 Antigravity 作为 Claude Code 的子代理，在后台各自检查同一个文件。中途用户让 Codex 把 signOut() 也查一下。最后 Claude 对比了两份报告：两边都确认，如果刷新还没完成就调用 signOut()，请求一返回，token 又会被写回去；另外两个问题上，两边判断不同。">
</p>
<details>
<summary><b>桌面版</b></summary>
<br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/demo-desktop-dark.zh-CN.svg">
  <img src="docs/media/demo-desktop-light.zh-CN.svg" width="1280" alt="Claude Code 桌面版。Codex 和 Antigravity 作为子代理，在后台各自检查同一个文件，对话旁边的面板里能看到它们。中途用户让 Codex 把 signOut() 也查一下，这条消息随后出现在 Codex 自己的界面里。最后 Claude 用表格对比两份报告。">
</picture>
</details>

Claude 写好任务说明，等 agent 做完再看报告。读代码、跑测试、调试，走的都是 agent 自己的账号，中间不经过 Claude 模型。

delegate 启动的都是原生子代理。你可以随时看进度、[中途改要求](#中途改要求)，也可以同时跑好几个，给它们各开一个 worktree。今天没聊完，[明天接着聊](#明天接着聊)。每个 agent 用的还是你在 CLI 里登录的账号或配好的模型服务商，不用另配 API key。

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
```

**现已支持** · OpenAI Codex (GPT) · Google Antigravity (Gemini) · Grok Build (Grok) · DeepSeek Harness (DeepSeek)<br>
**后续计划** · OpenCode · [接入自己的 agent](CONTRIBUTING.md#adding-a-backend)

*需要 Claude Code 2.1.354 或更高版本，Codex、Antigravity、Grok 和 DeepSeek Harness 有一个就行。详见[安装要求](#安装)。*

## 常见用法

直接跟 Claude 说你想做什么，它会自己选子代理。

### DeepSeek 干活，Claude 把关

```text
给 src/api.ts 加上失败重试。你先定方案，再让 DeepSeek 开个独立 worktree 去写。
写完你先 review 一遍它的 diff，再给我看。
```

跟你对话的还是 Claude，方案由它定，最后也由它把关。读代码、写代码、跑测试这些耗 token 的活，走的都是你的 DeepSeek 账号。换成 Codex、Gemini 或 Grok 来干也一样。

### 一份 diff，两家一起 review

```text
让 Codex 和 Gemini 在后台各自 review 一下我的 diff。
对比一下两边发现的问题，告诉我先改哪儿。
```

两边都报的问题排在最前面。哪儿有分歧，你就重点看哪儿。换成 Grok 或 DeepSeek Harness 也行，四家一起上也行。

### 中途改要求

不用停掉重跑，直接补一句就行：

```text
让 Codex 把 signOut() 也查一下
```

上图那次，Codex 开始 review 才 5 秒就收到了这句话。你也可以点开子代理直接给它发消息。不管怎么发，它都会在同一份报告里回答你前后问的问题。

### 把耗时的活丢出去

哪家的订阅平时用得少，就把耗时的活交给哪家，你接着忙手头的事：

```text
让 Codex 在后台查一下 tests/session.test.ts 为什么偶发失败
让 Gemini 开个独立 worktree 把 math.js 里的 bug 修了
让 DeepSeek 在另一个 worktree 里给 src/auth.ts 补上缺的测试
```

### 明天接着聊

delegate 会记住整段对话。在同一个 session 里可以接着追问：

```text
让刚才那个 reviewer 写个能测出这个问题的最小测试
```

换了 session 也能接着问上周帮你看代码的那个 agent。用 `--resume <id>`，ID 就在报告的 `session:` 那一行。

想指定模型，加一句“用 gemini-4-neon-high”就行。`/delegate:models` 会列出各个 CLI 能用的模型。习惯敲命令的话，可以直接用 `/delegate:run codex <task>`。所有选项见 [docs/usage.md](docs/usage.md)。除了动图页，`docs/` 下的文档只有英文版。

## 安装

需要 Node.js 18.18+ 和 Claude Code 2.1.354+（`claude --version` 查版本，`claude update` 升级）。下面四个 agent 至少装一个并登录：

- **Codex**：先运行 `npm install -g @openai/codex`，再运行 `codex login`。在 `~/.codex/config.toml` 里配好带 API key 的模型服务商也行。
- **Antigravity**：先[安装 CLI](https://antigravity.google/docs/getting-started/?tab=cli)，再运行一次 `agy` 并登录。用它的 Gemini API key 或网关配置也行。（是 `agy`，别和 Gemini CLI 搞混了。）
- **Grok**：先运行 `curl -fsSL https://x.ai/cli/install.sh | bash`，再运行一次 `grok` 并登录。在 `~/.grok/config.toml` 里配好带 API key 的模型也行。
- **DeepSeek Harness**：先运行 `npm install -g @deepseek-ai/dsh`，再运行一次 `dsh web`，登录或保存 API key。用它支持的其他模型服务商（比如 OpenRouter）也行。（它目前还是开发者预览版。）

接着在 Claude Code 里运行：

```text
/plugin marketplace add GammaExpansion/delegate-plugin
/plugin install delegate@delegate-marketplace
/delegate:setup
```

`/delegate:setup` 会告诉你哪些 agent 已经就绪，没就绪的该怎么处理。然后直接拿个真实任务试试手：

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

## 跑起来是什么样

- **实时进度。** 点开子代理，就能看到 delegate 说了什么、正在做哪一步。
- **报告会标明来源。** 开头列出模型、耗时、运行权限和 session ID，下面就是 delegate 的原话。
- **要你确认时，就在 Claude Code 里答复。** delegate 申请权限时，会列出它自己的选项给你选。你也可以打字让它换个做法。
- **每一轮都有记录。** 用 `/delegate:status` 查有哪些记录，用 `/delegate:result` 看其中一轮答了什么、做了什么。直接问“Codex 那边 review 到哪儿了？”也行。

## 权限

delegate 跟着当前对话的权限模式走。plan 模式下它改不了你的代码，default 模式下它要改东西得先问你。两轮之间切了模式，下一轮就按新模式跑。

某个任务临时需要更高的权限，可以直接说“这次要用 adb，给 Codex 开 full-access”。只有你同意了，delegate 才能拿到超出当前模式的权限。每种模式下各个 agent 能做什么，见 [docs/permissions.md](docs/permissions.md)。

## 注意事项

- 这版只在 Linux 上测过，没测 Windows，也没测 `claude -p`。delegate 是个 [mod](https://code.claude.com/docs/en/plugins/mods/overview.md)，代码直接跑在 Claude Code 里，用到的 API 还会随版本变化。
- delegate 只能看到 Claude 写给它的任务说明，看不到你和 Claude 的对话。
- 子代理面板上显示的是 Sonnet，但干活的是 agent 自己的模型，报告里会写明是哪个。只有在 auto 模式下，插件才会在每轮结束时调用一次 Sonnet 发条简短的通知。报告超过 1,000 个字符时，Claude Code 只审查这条通知，不审查报告正文。
- 权限低于 `auto` 时，Antigravity 每执行一条命令都要先问你。在 plan 和 don't ask 模式下，它一条命令也不会执行。
- Codex 在沙箱里不能联网。权限低于 `full-access` 时，它没法在 worktree 里提交。
- Grok 或 DeepSeek Harness 如果在一轮里启动了服务器，会等它 10 分钟，然后把它停掉。

完整清单见 [docs/limitations.md](docs/limitations.md)。想了解插件是怎么实现的、为什么这么设计，可以看 [docs/architecture.md](docs/architecture.md)。

写这份 README 用的就是 delegate：Claude、GPT 和 Gemini 在同一个 Claude Code session 里争了六轮，连标题怎么写都有分歧。接入 DeepSeek Harness 的代码，也让 DeepSeek 自己 review 过。

要是 delegate 让你用上了原本闲着的订阅，给个 star 吧。

## 许可证

MIT，见 [LICENSE](LICENSE)。
