<div align="center">

<p>🌐 &nbsp; <a href="README.md">简体中文</a> &nbsp;·&nbsp; <strong>English</strong></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-en-dark.svg">
  <img src="assets/readme/hero-en-light.svg" alt="AstralQuest — Multi-Game Daily Scheduler, Visual Workflow Studio &amp; Gacha Calendar" width="100%">
</picture>

<p>
  <a href="https://github.com/A16Nights/antigravity-astral-quest/releases"><img src="https://img.shields.io/github/v/release/A16Nights/antigravity-astral-quest?include_prereleases&style=flat-square&label=Beta%20Release&color=4cc9f0&labelColor=1e293b" alt="Release"></a>
  <img src="https://img.shields.io/badge/Stage-Beta-f5b95b?style=flat-square&labelColor=1e293b" alt="Beta">
  <img src="https://img.shields.io/badge/Google_Antigravity-Native_Plugin-818cf8?style=flat-square&labelColor=1e293b" alt="Antigravity">
  <img src="https://img.shields.io/badge/Platform-Windows-0ea5e9?style=flat-square&labelColor=1e293b" alt="Windows">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.0.0-10b981?style=flat-square&labelColor=1e293b" alt="Node.js">
  <img src="https://img.shields.io/badge/Dependencies-Zero-06b6d4?style=flat-square&labelColor=1e293b" alt="Zero Deps">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-6366f1?style=flat-square&labelColor=1e293b" alt="License"></a>
</p>

<p>
  <strong>Native Google Antigravity plugin for multi-game daily script scheduling, visual workflow composition, and gacha event calendars</strong>
</p>

</div>

> [!WARNING]
> **🧪 Early Beta Notice — Please Read Before Use**
>
> 1. **Under Active Iteration**: Features, engine adapters, and automation heuristics are still evolving and need further refinement.
> 2. **Not Plug-and-Play Across Different PCs**: Display resolutions, DPI scaling, emulator install paths, ADB ports, admin privileges, and client environments vary widely from machine to machine. Generic workflow blocks and presets are intended as starting points that you should adapt to your own setup rather than expecting them to work out of the box.
> 3. **Bring Your Own Script Knowledge**: AstralQuest **does not bundle any third-party game automation scripts**. Because different games and frameworks (`ok-script`, `MaaFramework / MFAAvalonia`, `MXU`, `BetterGI`, `OneDragon`, `MAA`, etc.) behave drastically differently, you will need to understand how each script works on your PC and tune its CLI arguments, completion/error log patterns, and scheduling accordingly.

---

## ✨ Key Features

- **📅 Gacha Event Calendar & Gantt Timeline**: Version banners, daily/weekly Gantt ticks, extended shop deadlines, inline todo checklists, orthogonal **"Pending First"** toggle, multi-source calendar/banner syncing, and custom web sources.
- **🧩 Visual Workflow Studio**:
  - **Cruise Overview**: Inspect your full pipeline stages, pre-launch cleanup guards, active steps, and completion/error patterns at a glance.
  - **Single-Game Step Builder**: 19 modular blocks across 6 categories (ADB/emulator, window/process, desktop input, visual template matching, sleep/control, core script & notifications) with live underlying command previews, single-step **`▶ Test`**, and JSON import/export.
  - **Zero-Dependency Screen Template Matcher**: Fullscreen capture, HTML5 Canvas drag-to-crop, and two-stage Windows .NET `Bitmap.LockBits` matching (no Python or OpenCV required).
  - **Editable Preset Library**: Clean, path-free starter presets that you can customize, duplicate, create from scratch, or save directly from any game's workflow.
- **📦 Script Library & 5-Engine Config Viewer**: Inspect and edit configs for `ok-script`, `MaaFramework/MFAAvalonia`, `MXU`, `BetterGI`, `OneDragon`, and `MAA` with automatic `.sweetquest.bak` backups and one-click restore, plus GitHub Release checks and multi-stage parallel/scheduled plans with **`▶ Start from Here`** mid-pipeline resume on every stage card.
- **📡 Run Monitor, Anti-Cascade Protection & Per-Scene Agent Models**:
  - Live per-run log streaming, smart adaptive stall detection (5-minute default, 2/3/4/6/8-minute presets, `2.5x` learned threshold with protected manual/Agent overrides), automatic screenshot + Antigravity Agent intervention, customizable Agent display name (defaults to `Agent`), and **independent model selectors for every Agent action button**.
  - **🛡️ Pipeline Anti-Cascade Guards (Wait + Cleanup)**: Multi-stage pipelines automatically pause before starting the next game while an auto-triggered `act` intervention session is running (default 5-minute cap with an in-panel **Skip Wait** banner), and clean up leftover game/script processes before advancing to prevent dual-3D-game VRAM and focus collisions (both configurable in Monitor Settings).
  - **🔍 Zero-Dependency Windows WinRT OCR Auto-Skip**: Automatically detects specific popups (such as Wuthering Waves temporary suspension notices), cleanly closes the game and script, marks the stage as cleanly `skipped` (no false incident or pipeline halt), and includes the detected note in the completion summary.
  - **🗂️ Resolved Incident Archive & Built-in Session Preview**: Filter and reopen archived resolved/ignored incidents with screenshots, batch-resolve open items, jump directly to sessions from the right-hand panel, or inspect live local `transcript.jsonl` logs via the built-in preview modal in the full-page MCP App view.
- **📰 Independent Personal & Multi-QQ-Group Daily Reports (Text or Zero-Dep PNG Cards)**: Zero-token local event summaries (with optional Agent polishing) supporting independent schedules, game scopes, section toggles, custom headers, config cloning, one-click SnowLuma QQ group discovery, and **zero-dependency GDI+ dark card PNG rendering** (auto 2-column masonry for many games) with live in-panel image preview for personal chat and each individual QQ group.
- **✨ First-Run Interactive Onboarding (`? 指南`)**: A 4-step walkthrough opens automatically on first launch with live UI spotlight buttons that switch tabs and pulse-highlight real controls, persisted to `~/.gemini/sweetquest/onboarding.json` and reopenable anytime from the top bar.

---

## 🚀 Quick Start

> **Requirements**: Windows + **Node.js >= 22.0.0** (zero third-party npm dependencies).

```powershell
git clone https://github.com/A16Nights/antigravity-astral-quest.git "$env:USERPROFILE\.gemini\config\plugins\sweetquest"
```

Reload Antigravity (`Ctrl+R`), enable **AstralQuest (星辉委托板)** in **Plugins**, and open it from the left sidebar or right-hand panel.

## 📂 Local Data & Privacy

All user data (script directories, calendars, custom workflows, cropped templates, run logs) is stored locally under `~/.gemini/sweetquest/` and kept completely separate from the plugin repository.

## 🙏 Acknowledgements

- **[MultiGameAssistant (`haaahhhis/MultiGameAssistant`)](https://github.com/haaahhhis/MultiGameAssistant)** (DSH Multi-Game Assistant): The event calendar Gantt timeline, per-game version banner layout, and run-monitor UI design in AstralQuest are heavily inspired by MultiGameAssistant. Sincere thanks to the author for the outstanding UI and interaction design!
- **[ok-script](https://ok-script.com/)**: The categorized action-block and visual template workflow design in Workflow Studio draws inspiration from the `ok-script` ecosystem.
- **Open-Source Automation Community**: Thanks to the public event data endpoints and the maintainers of MAA, MaaFramework, MXU, BetterGI, OneDragon, and `ok-script`.

## 📄 License

[MIT](./LICENSE) — Made by [A16Nights](https://github.com/A16Nights).
