---
name: sweetquest
description: 星辉委托板（AstralQuest）— 纯原生 Antigravity 多游戏日常管家。用于管理二游脚本清单、检测 GitHub Release 更新与上游参考版本、编排与执行日常流水线、查看二游活动日历倒计时、以及通过本机 SnowLuma 向 QQ 发送完工或异常播报。
---

# 星辉委托板（AstralQuest）

当用户需要管理二游日常脚本、检查更新、查看活动日历或一键跑日常队列时使用本技能。

## 可用工具（MCP 服务 `sq`）
- `sq_open_board`：打开星辉委托板全页 / 侧栏界面。
- `sq_list_games`：查看已配置的全部游戏脚本、本地版本、最新检测版本与当前运行状态。
- `sq_check_updates`：批量检测所有游戏脚本的 GitHub Releases 更新（可选同时检测上游参考项目 `haaahhhis/MultiGameAssistant` 更新）。
- `sq_run_pipeline`：按编排队列启动单个游戏或全部日常流水线，或查询/停止当前运行状态。
- `sq_calendar`：查询当前二游限时活动日历与剩余倒计时，支持触发 SRA 公共 API 实时刷新。
- `sq_notify_qq`：通过本机已运行的 SnowLuma OneBot v11 HTTP 接口向用户 QQ 发送精简的日常完工/异常播报（只探测连接，不部署 SnowLuma）。

## 运行纪律
1. 涉及管理员权限的桌面脚本，请确保对应脚本配置了 `requireAdmin: true`。
2. 不同游戏与不同第三方脚本框架（如 `ok-script`、`MaaFramework`、`BetterGI`、`OneDragon`、`MAA` 等）的启动参数、窗口模式与日志格式各不相同，首次使用前需结合本机环境自行调整并验证。
3. 如游戏存在开屏公告或前置弹窗，可通过巡航工坊自定义前置步骤或在 `preLaunchNote` 中备注。
4. 仅在用户需要可视化查看或操作时输出 `[星辉委托板](sidecar://sweetquest/board/)`。
