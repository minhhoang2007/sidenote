# Sidenote

An AI assistant for reading documents, papers or anything readable. Ask about any part of a file and get the answer right beside it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.webp">
  <img src="docs/light.webp" alt="A PDF open in Sidenote with a question about a proof answered beside the page">
</picture>

<p>
  <img src="docs/snip.webp" width="49%" alt="Snipping a figure from a page">
  <img src="docs/models.webp" width="49%" alt="Choosing a model and its effort level">
</p>

- Opens PDF, Word, PowerPoint, Excel, EPUB, Markdown, notebooks, images and code
- Works with Claude, GPT, Gemini, local models and any OpenAI-compatible API
- Snip a figure or select text to ask about it, and each file keeps its own chat
- Highlights, underlines, drawings and notes on PDFs, without changing the original file

## Install

Download `Sidenote.zip` from the releases page, unzip it and move the app to Applications. It needs macOS 14 or newer.

The app is not signed with an Apple developer account, so macOS blocks it the first time. Go to System Settings, Privacy & Security, and choose Open Anyway.

## Build

With Xcode, Rust and Node installed, run `./build.sh`.
