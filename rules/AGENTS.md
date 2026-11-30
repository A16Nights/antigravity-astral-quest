# 星辉委托板（sweetquest）使用约定

- 当用户询问二游日常脚本状态、要求检测脚本的 GitHub 更新、查看二游活动日历、启动日常流水线或通过 SnowLuma 推送完工/日报播报时，优先调用 `sweetquest_sq` MCP 服务提供的工具（`sq_list_games`、`sq_check_updates`、`sq_run_pipeline`、`sq_calendar`、`sq_notify_qq`；使用 `call_mcp_tool` 时 `ServerName` 为 `"sweetquest_sq"`）。
- **按需展示侧栏**：仅在用户明确要求打开星辉委托板界面或需要可视化编排队列/日历时，再在回复中输出 `[星辉委托板](sidecar://sweetquest/board/)`（Antigravity 2.35.1+ 会自动展开侧栏，避免非必要输出打断聊天）。
- **独立数据与安全原则**：数据独立存储在 `~/.gemini/sweetquest/`；执行脚本升级前务必先留备份；严禁输出任何 GitHub Token 或 SnowLuma/QQ 鉴权凭据原文。
