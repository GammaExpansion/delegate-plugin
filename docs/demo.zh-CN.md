# 看 delegate 怎么干活

两个子代理在后台各自 review，中途再补一个要求，最后让 DeepSeek 去修。

[README](../README.zh-CN.md) · [English](demo.md) · 简体中文

## 桌面版

所有 delegate 都列在 Background tasks 里。点开一个就能看它干活，也可以直接给它发消息。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/demo-desktop-dark.zh-CN.svg">
    <img src="media/demo-desktop-light.zh-CN.svg" width="1280" alt="Claude Code 桌面版。Codex 和 Antigravity 作为子代理，在后台各自检查同一个文件，对话旁边的面板里能看到它们。中途用户让 Codex 把 signOut() 也查一下，这条消息随后出现在 Codex 自己的界面里。Claude 用表格对比两份报告，接着用户让 DeepSeek 开个独立 worktree 去修，面板里能看到它正在跑。">
  </picture>
</p>

## 终端

正在跑的 delegate 会列在输入框下面，各自计时。按 ↓ 可以管理它们。

<p align="center">
  <img src="media/demo-terminal.zh-CN.svg" width="800" alt="Codex 和 Antigravity 作为 Claude Code 的子代理，在后台各自检查同一个文件。中途用户让 Codex 把 signOut() 也查一下。最后 Claude 对比了两份报告：两边都确认，如果刷新还没完成就调用 signOut()，请求一返回，token 又会被写回去；还有一个问题只有 Antigravity 提到。接着用户让 DeepSeek 开个独立 worktree 去修，改完由 Claude 先看 diff。">
</p>
