"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const pty = require("node-pty");
const { serializeWindowsNativeArguments } = require("../dist/ts/run/ShellCommand.js");

test("node-pty delivers Run arguments verbatim without executing shell syntax", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nce-run-argv-"));
  const marker = path.join(directory, "secondary-command-ran");
  const script = path.join(directory, "argv-json.cjs");
  const resultFile = path.join(directory, "argv.json");
  const args = [
    "",
    "two words",
    "it's",
    'say "hello"',
    '"quoted phrase"',
    "\\",
    "many\\\\slashes",
    `C:\\work with spaces\\`,
    `C:\\quoted\\ending\\`,
    "雪と🙂",
    process.platform === "win32" ? `& echo NCE_PWN > "${marker}"` : `; touch "${marker}"`,
    "&|<>^()%PATH%!HOME!$HOME",
    "line one\nline two\tend\u0001",
  ];

  try {
    // ConPTY can add terminal control sequences even when the child prints nothing.
    fs.writeFileSync(script,
      `require("node:fs").writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(process.argv.slice(2)));\n`,
      "utf8",
    );
    const processArgs = [script, ...args];
    const child = pty.spawn(
      process.execPath,
      process.platform === "win32" ? serializeWindowsNativeArguments(processArgs) : processArgs,
      {
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: directory,
        env: { ...process.env, TERM: "xterm-256color" },
      },
    );
    await new Promise((resolve, reject) => {
      let diagnostics = "";
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        reject(new Error("The direct PTY child did not exit."));
      }, 10_000);
      child.onData((data) => { diagnostics += data; });
      child.onExit(({ exitCode, signal }) => {
        clearTimeout(timer);
        if (exitCode !== 0 || signal)
          return reject(new Error(`Direct PTY child exited with ${exitCode} (signal ${signal}): ${diagnostics}`));
        resolve();
      });
    });

    assert.deepEqual(JSON.parse(fs.readFileSync(resultFile, "utf8")), args);
    assert.equal(fs.existsSync(marker), false, "shell-looking arguments must not run a secondary command");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
