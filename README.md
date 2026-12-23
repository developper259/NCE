<p align="center">
  <img src="./assets/logo/NCE/dark-logo.png" alt="NCE" width="96">
</p>

<h1 align="center">NCE</h1>

<p align="center">
  <strong>A lightweight and fast desktop code editor built from scratch.</strong>
</p>

<p align="center">
  Built with Electron · macOS · Windows · Linux
</p>

---

<p align="center">
  <img src="./assets/screenshots/editor-overview.png" alt="NCE editing the Trail Atlas Node.js API with JavaScript completions, the Run button, the integrated terminal and five Agent sessions" width="100%">
</p>

## About

**NCE (NDL Code Editor)** is a lightweight desktop code editor built from the ground up with a strong focus on:

- **Performance**
- **Simplicity**
- **Full control over the editor architecture**

NCE's own editor engine handles text rendering, multi-cursor editing and undo history. Use workspace search to find code, review diffs and commit history in Source Control, or work with the AI coding agent alongside the editor.

**Current version** · `0.0.1-beta.7`

## Beta 7 highlights

- **Editor** — Fold nested blocks and follow the active scope with indentation guides. Local folding works in supported languages even without a language server.
- **Language intelligence** — Get suggestions as you type, hover for documentation and jump to definitions. Compatible servers also provide inlay hints, symbol highlighting and signature help. Filter diagnostics by severity in the Problems panel.
- **Version Manager** — Install or repair Python with Pyright, or the TypeScript SDK and language server for JavaScript and TypeScript. Check the active file’s runtime and server status from the status bar.
- **Execution** — Run Python or JavaScript in the Run panel or integrated terminal. Pass quoted arguments, inspect output and restart a file without interrupting other runs.
- **File explorer** — Select multiple items, drag to move or copy them, and choose how to handle name conflicts. Drop external files onto the editor to open them or into the explorer to import them.
- **AI agent** — Search sessions by title, browse recent conversations by date and rename or reopen a session from the sidebar.

## Getting Started

Download a build from [GitHub Releases](https://github.com/developper259/NCE/releases). Beta builds are marked as pre-releases.

| Platform | Packages |
| --- | --- |
| macOS | DMG and ZIP for Intel and Apple Silicon |
| Windows | NSIS installer (`.exe`) for x64 |
| Linux | AppImage and Debian package (`.deb`) for x64 |

Open a folder, then choose **Version Manager** in the sidebar to set up language tools or Git. To try **Run**, open a saved `.py`, `.js`, `.mjs` or `.cjs` file and use the play button beside the tabs. For TypeScript, compile to JavaScript first or use your project’s command in the terminal.

## Development

Use Node.js 22.12 or later, npm, Git and the native build tools for your platform. The development and packaging scripts download the bundled Node.js runtime and rebuild `node-pty` for Electron.

```bash
git clone https://github.com/developper259/NCE.git
cd NCE
npm ci
npm start
```

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript without emitting files |
| `npm test` | Build the main process and renderer, then run unit and integration tests |
| `npm run test:electron` | Run Electron smoke and UI tests in a graphical session |

See the guides to [language servers](docs/lsp.md), [runtimes and execution](docs/runtime.md) and the [package installer](docs/installer.md).

## Build

| Command | Output |
| --- | --- |
| `npm run build` | Packages for the host platform and architecture |
| `npm run build:mac` | Intel and Apple Silicon packages on macOS |
| `npm run dist` | Unpacked application for the host platform |

Builds go to `release/`. Run `npm run test:packaged` after packaging to check the application resources, bundled runtime and terminal integration.

## License

NCE is licensed under the [ISC License](LICENSE).
