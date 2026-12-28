# Sidenote

A document reader for Mac with an AI chat beside the page. Snip or select the part that is hard to follow and ask about it. Each file keeps its own chat.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/light.png" alt="A PDF open in Sidenote with a question about a proof answered beside the page">
</picture>

- Opens PDF, Word, PowerPoint, Excel, EPUB, Markdown, notebooks, images and code
- Works with Claude CLI, Gemini CLI, Antigravity CLI, Ollama and LM Studio
- Highlights, underlines, drawings and notes on PDFs, without changing the original file

## Install

Download `Sidenote.zip` from the releases page, unzip it and move the app to Applications. It needs macOS 14 or newer.

The app is not signed with an Apple developer account, so macOS blocks it the first time. Go to System Settings, Privacy & Security, and choose Open Anyway.

## Build

With Xcode, Rust and Node installed, run `./build.sh`.
