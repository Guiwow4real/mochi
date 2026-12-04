<div align="center">

# 🚧 WORK IN PROGRESS 🚧

**This project is under active development — expect breaking changes, missing features and rough edges.**

[![最新版本](https://img.shields.io/github/v/release/Guiwow4real/mochi?color=6C5CE7&label=最新版本)](https://github.com/Guiwow4real/mochi/releases/latest)
[![跨平台](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D4)](#running-it)
[![开源许可](https://img.shields.io/badge/License-MIT-3cbf91)](LICENSE)
[![技术栈](https://img.shields.io/badge/Tauri%202-Preact%2011-8b6ca8)](#stack)

</div>

---

# Mochi

A desktop workspace for an agent that runs on your machine.

Mochi is a Tauri 2 shell around the OMP ACP host: it shows sessions as a library, renders a run as
an event timeline (prompts, thoughts, tool calls, diffs, approvals), and keeps the details — model,
reasoning effort, mode, cost — in a right rail instead of inside the conversation.

## What it does

- **A workspace, not a chat box.** The first screen lists projects and the sessions inside them;
  the composer is the only thing at the bottom.
- **Reads the session store directly.** Opening a session paints from its JSONL transcript, so it
  is visible in milliseconds and costs nothing. The engine is attached only when you send.
- **Execution is a timeline.** A user prompt, an agent thought, a tool call, a diff and an approval
  are separate events with their own rendering, not one long markdown blob.
- **State is visible.** Running / approval / done live in the title bar; tools, duration, context
  and cost live in the inspector.
- **Light and dark, four accents**, system-following by default, all semantic tokens.

## Stack

| Layer | Choice |
| --- | --- |
| Shell | Tauri 2 (Rust) |
| UI | Preact 11 + hand-written CSS (no component library) |
| Agent protocol | ACP over stdio (`omp acp`) |
| Type | IBM Plex Sans + JetBrains Mono (bundled, OFL) |

## Running it

```sh
npm install
npm run dev            # vite on :5199
npm run tauri dev      # the desktop window
```

`npm run dev` alone renders the UI in a browser with demo sessions, which is enough to work on
layout and motion.

The app expects an `omp` binary on `PATH`; it talks to `omp acp` over stdio. Sessions are read from
`~/.omp/agent/sessions`.

## Checks

```sh
npm run build          # frontend
cd src-tauri && cargo build --release
npm run checks         # 54 DOM assertions against the fixture route (needs CHROME_PATH or Chrome)
cd src-tauri && cargo test --release --bin mochi
```

`npm run checks` drives `#/fixture` in headless Chromium and fails the build on any regression.

## Layout

```
src/app/          Shell, Workspace, Settings, stores, motion helpers
src/design/       tokens.css, chrome.css, workspace.css, palette.ts
src/assets/fonts/ bundled woff2 + OFL licence
src-tauri/src/    ACP host, session index, file follower
```

## Licence

MIT (see `LICENSE`). Bundled fonts are under the SIL Open Font License; see
`src/assets/fonts/OFL.txt`.
