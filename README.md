# Sidenote

A desktop document reader with an integrated AI chat panel. Select text or snip any region on the page to ask questions in context.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.webp">
  <img src="docs/light.webp" alt="A PDF open in Sidenote with a question about a proof answered beside the page">
</picture>

<p>
  <img src="docs/snip.webp" width="49%" alt="Snipping a figure from a page">
  <img src="docs/models.webp" width="49%" alt="Choosing a model and its effort level">
</p>

- Reads PDF, Office documents, spreadsheets, EPUB, Markdown, Jupyter notebooks, images, and source code
- Connects to installed AI CLIs, local model servers, and OpenAI-compatible APIs
- Supports region snipping, inline page citations, and persistent per-file chat history
- Annotates PDFs with highlights, underlines, freehand ink, and notes without altering the source file

## Installation

Download the latest build from [Releases](../../releases):

- **macOS 14+**: Extract `Sidenote-macOS.zip` and move `Sidenote.app` to `Applications`. If blocked on first launch, allow it in System Settings > Privacy & Security.
- **Windows 10/11**: Extract `Sidenote-Windows.zip` and run `Sidenote.exe`.

## Build

Requires Rust and Node.js 20+ (plus Xcode on macOS):

- macOS: `./build.sh`
- Windows: `.\build.ps1`
