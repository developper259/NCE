"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

let pty = null;
try { pty = require("node-pty"); } catch {}
const { serializeWindowsNativeArguments } = require("../dist/ts/run/ShellCommand.js");

test("node-pty delivers Run arguments verbatim without executing shell syntax", {
  skip: !pty?.spawn,
}, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nce-run-argv-"));
  const marker = path.join(directory, "secondary-command-ran");
  const script = path.join(directory, "argv-json.js");
  fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n", "utf8");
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
    `; touch ${marker}`,
    "&|<>^()%PATH%!HOME!$HOME",
    "line one\nline two\tend\u0001",
  ];

  let child;
  try {
    const output = await new Promise((resolve, reject) => {
      let text = "";
      const timer = setTimeout(() => {
        try { child?.kill(); } catch {}
        reject(new Error("The direct PTY child did not exit."));
      }, 10_000);
      const processArgs = [script, ...args];
      child = pty.spawn(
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
      child.onData((data) => { text += data; });
      child.onExit(({ exitCode }) => {
        clearTimeout(timer);
        if (exitCode !== 0) return reject(new Error(`Direct PTY child exited with ${exitCode}: ${text}`));
        resolve(text.replace(/\r/g, "").trim());
      });
    });

    assert.deepEqual(JSON.parse(output), args);
    assert.equal(fs.existsSync(marker), false, "shell-looking arguments must not run a secondary command");
  } finally {
    try { child?.kill(); } catch {}
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
