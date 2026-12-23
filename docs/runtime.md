# Runtimes and execution

## Running a file

Open a folder and select a saved Python (`.py`) or JavaScript (`.js`, `.mjs`, `.cjs`) file. Use the play button beside the tabs or open **Execution options**.

- **Run** (`Mod+R`) streams output and errors to the Run panel. Each file has its own output, runtime information and exit status. Stop or restart a panel run from the tab bar.
- **Run in Terminal** (`Mod+Shift+R`) starts the program in a dedicated terminal session for interactive input.
- **Run with Arguments** passes values to the program. For example, `--name "Ada Lovelace" --verbose` supplies three arguments. The dialog offers the last arguments used for that file.

Use Command for `Mod` on macOS and Ctrl on Windows and Linux. For TypeScript, compile to JavaScript first or run the project's own command in the terminal. The Version Manager's TypeScript tools provide editor features. The **Build** and **Build & Run** menu items are disabled.

## Runtime selection

The Run panel and **Run in Terminal** share [RuntimeResolver](../src/ts/run/RuntimeResolver.ts). Check the status bar for the active file's runtime, version and source.

| Priority | Python | JavaScript |
| --- | --- | --- |
| 1. Configured executable in `settings.json` | `run.python.path` | `run.node.path` |
| 2. Project executable | `.venv`, then `venv` | `node_modules/.bin/node` (`node.exe` on Windows) |
| 3. NCE installation | CPython from the Version Manager | Bundled Node.js |
| 4. System fallback | `python3` or `python`. Windows tries `python`, `python3`, then `py -3` | `node` when no bundled runtime is provided |

Use an absolute executable path for an override. Leave it empty for automatic selection. An invalid configured path stops the run. If the bundled Node.js resolver reports a broken installation, NCE reports the error instead of silently switching to a system executable.

The main process checks the target and working directory against the open workspace. The argument parser supports quotes and empty values. It rejects unclosed quotes, null characters and oversized input. Backslashes escape the next character outside single quotes, so use single quotes to preserve Windows paths such as `'C:\My Files\input.txt'`.

The panel launches the executable with `shell: false`. Terminal runs start a direct child in a pseudo-terminal. Shell operators in program arguments are passed as data. Programs run with your account's permissions. Only run code and project executables you trust.

## Language environments

Open **Version Manager** from the sidebar to install, repair or remove an environment. NCE reuses installed components and checks dependencies when planning changes.

| Environment | Components |
| --- | --- |
| Python | CPython and Pyright |
| JavaScript & TypeScript | TypeScript SDK and TypeScript Language Server |

The [installer](installer.md) uses pinned distributions. Managed CPython is available for macOS x64 and arm64, Linux x64 and Windows x64. The Version Manager does not install a separate copy of Node.js or switch between arbitrary runtime versions.

## Bundled Node.js

NCE uses a standalone Node.js executable for managed [language servers](lsp.md) and as a runtime for JavaScript files. Changing `run.node.path` affects file execution only. Managed servers continue to use the bundled binary.

The build downloads the distribution pinned in [internal-node-config.cjs](../scripts/internal-node-config.cjs), verifies the archive's SHA-256 checksum and stages the executable outside `app.asar`. The available targets are macOS and Linux on x64 and arm64, plus Windows x64. Electron's `RunAsNode` fuse stays disabled.

## Tests

Run `npm test` for runtime selection, argument parsing, process supervision and managed server launch tests. Run `npm run test:electron` for the execution UI and `npm run test:packaged` after packaging to check the bundled runtime and terminal integration.
