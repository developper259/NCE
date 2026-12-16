const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { loadGlobal, loadGlobals } = require("./helpers/runtime");
const { FakeElement, createDocument, createWindow, fileNode } = require("./helpers/execution-dom");
const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");

/**
 * Argument parsing, the Run with Arguments dialog, and Run in Terminal.
 *
 * The security property these tests protect is simple and absolute: user text
 * never becomes a command. It becomes an argv array, and it is quoted for the
 * shell only at the moment it is typed into a terminal.
 */

const RUN_SCRIPTS = [
  "src/js/run/RunController.js",
  "src/js/run/RunPanel.js",
  "src/js/run/RunAction.js",
  "src/js/run/ExecutionManager.js",
  "src/js/run/RunArgumentsDialog.js",
  "src/js/run/RunTerminalLauncher.js",
];

function loadRun(exportName) {
  const document = createDocument();
  const window = createWindow();
  return loadGlobals(RUN_SCRIPTS, exportName, { document, window, NCEPath });
}

// ---- the dialog -----------------------------------------------------------

function makeDialog() {
  const RunArgumentsDialog = loadRun("RunArgumentsDialog");
  const document = createDocument();
  const window = createWindow();
  const Dialog = loadGlobals(RUN_SCRIPTS, "RunArgumentsDialog", { document, window });

  const editor = {
    tabManager: { activeFile: fileNode() },
    executionManager: {
      argumentsFor: () => ["--port", "3000"],
    },
  };
  const dialog = new Dialog(editor);
  return { dialog, editor };
}

test("the dialog opens with the last arguments for the file", async () => {
  const { dialog } = makeDialog();
  const pending = dialog.open();
  assert.equal(dialog.overlay.hidden, false);
  assert.equal(dialog.input.value, "--port 3000");
  assert.equal(dialog.dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.dialog.getAttribute("aria-modal"), "true");

  dialog.close(null);
  assert.equal(await pending, null);
});

test("ExecutionManager rebases live run identity and remembered args when paths move", () => {
  const ExecutionManager = loadRun("ExecutionManager");
  const record = {
    path: "/project/src/task.js",
    runId: "run-1",
    state: "running",
    args: ["--watch"],
  };
  const notifications = [];
  const manager = Object.assign(Object.create(ExecutionManager.prototype), {
    records: new Map([[record.path, record]]),
    lastArguments: new Map([[record.path, ["--watch"]]]),
    notify() { notifications.push(true); },
  });

  assert.equal(manager.rebasePath("/project/src", "/project/common/src"), true);
  assert.equal(manager.records.has("/project/src/task.js"), false);
  assert.equal(manager.records.get("/project/common/src/task.js"), record);
  assert.equal(record.path, "/project/common/src/task.js");
  assert.deepEqual(manager.argumentsFor("/project/common/src/task.js"), ["--watch"]);
  assert.equal(notifications.length, 1);
});

test("ExecutionManager forgets every per-file record when the workspace changes", () => {
  const ExecutionManager = loadRun("ExecutionManager");
  const notifications = [];
  const manager = Object.assign(Object.create(ExecutionManager.prototype), {
    records: new Map([["/a/main.py", { path: "/a/main.py", runId: "run-1", state: "success" }]]),
    lastArguments: new Map([["/a/main.py", ["--watch"]]]),
    notify() { notifications.push(true); },
  });

  assert.equal(manager.resetWorkspace(), true);
  assert.equal(manager.records.size, 0);
  assert.deepEqual(manager.argumentsFor("/a/main.py"), []);
  assert.equal(notifications.length, 1);
  assert.equal(manager.resetWorkspace(), false, "an empty manager has nothing to notify about");
});

test("Run resolves with the typed text, untouched", async () => {
  const { dialog } = makeDialog();
  const pending = dialog.open();
  dialog.input.value = '--name "Ada Lovelace" --verbose';
  dialog.submit();

  assert.equal(await pending, '--name "Ada Lovelace" --verbose');
  assert.equal(dialog.overlay.hidden, true);
});

test("Cancel resolves with null and starts nothing", async () => {
  const { dialog } = makeDialog();
  const pending = dialog.open();
  dialog.input.value = "--verbose";
  dialog.cancelButton.click();

  assert.equal(await pending, null);
});

test("Escape cancels the dialog", async () => {
  const { dialog } = makeDialog();
  const pending = dialog.open();
  dialog.onKeyDown({ key: "Escape", preventDefault() {} });
  assert.equal(await pending, null);
});

test("Enter submits the dialog", async () => {
  const { dialog } = makeDialog();
  const pending = dialog.open();
  dialog.input.value = "--fast";
  dialog.input.dispatch("keydown", { key: "Enter" });
  assert.equal(await pending, "--fast");
});

test("the dialog refuses to open with no file", async () => {
  const { dialog, editor } = makeDialog();
  editor.tabManager.activeFile = null;
  assert.equal(await dialog.open(), null);
});

// ---- Run in Terminal ------------------------------------------------------

function makeLauncher({ shell = "bash", describe } = {}) {
  const document = createDocument();
  const window = createWindow();
  const Launcher = loadGlobals(RUN_SCRIPTS, "RunTerminalLauncher", { document, window });

  const calls = [];
  const session = { id: "t1", workspaceKey: "ws-1", shell };

  const editor = {
    tabManager: { activeFile: fileNode() },
    fileExplorer: { rootPath: "/project" },
    api: {
      async describeTerminalRun(request) {
        calls.push(["describe", request]);
        if (describe) return describe(request);
        return {
          ok: true,
          executable: "python",
          args: ["main.py", "--port", "3000"],
          cwd: "/project",
        };
      },
      async writeTerminalSession(sessionId, workspaceKey, data) {
        calls.push(["write", sessionId, workspaceKey, data]);
        return { success: true };
      },
    },
    bottomPanelManager: {
      async openPanel(id) {
        calls.push(["openPanel", id]);
        return true;
      },
    },
    terminalPanel: {
      activeSessionId: "t1",
      getSession(id) {
        return id === "t1" ? session : null;
      },
      activateSession(id, options) {
        calls.push(["activate", id, options]);
      },
      async createTerminal() {
        calls.push(["createTerminal"]);
      },
    },
  };

  return { launcher: new Launcher(editor), editor, calls };
}

test("Run in Terminal asks the main process for the command, not the shell", async () => {
  const { launcher, calls } = makeLauncher();
  const result = await launcher.launch({ args: ["--port", "3000"] });

  assert.equal(result.success, true);
  const describe = calls.find(([name]) => name === "describe");
  assert.ok(describe);
  // The renderer sends a path and arguments; it never sends a command line.
  assert.equal(describe[1].target, "/project/main.py");
  assert.deepEqual(describe[1].args, ["--port", "3000"]);
  assert.equal(describe[1].command, undefined);
});

test("Run in Terminal writes the command into the existing session", async () => {
  const { launcher, calls } = makeLauncher();
  await launcher.launch();

  assert.equal(calls.some(([name]) => name === "openPanel" && arguments), true);
  const write = calls.find(([name]) => name === "write");
  assert.ok(write, "the command must be typed into the terminal");
  assert.equal(write[1], "t1");
  assert.equal(write[2], "ws-1");
  assert.match(write[3], /python/);
  assert.match(write[3], /main\.py/);
  // A trailing carriage return is what actually runs it.
  assert.equal(write[3].endsWith("\r"), true);
  // No second terminal was created for the same run.
  assert.equal(calls.some(([name]) => name === "createTerminal"), false);
});

test("a path with spaces survives being typed into a POSIX shell", () => {
  const { launcher } = makeLauncher();
  const line = launcher.buildCommandLine(
    { executable: "python", args: ["my script.py"], cwd: "/home/me/My Files" },
    "bash",
  );
  assert.equal(line, `cd '/home/me/My Files' && 'python' 'my script.py'`);
});

test("a path with spaces survives PowerShell quoting", () => {
  const { launcher } = makeLauncher();
  const line = launcher.buildCommandLine(
    { executable: "python.exe", args: ["C:\\My Files\\main.py"], cwd: "C:\\My Files" },
    "powershell",
  );
  // `&` is the call operator: without it PowerShell reads `'python.exe'` as a
  // string literal and fails with a ParserError instead of running anything.
  // `-LiteralPath` stops a bracket or wildcard in the directory being expanded.
  assert.equal(
    line,
    `Set-Location -LiteralPath 'C:\\My Files'; & 'python.exe' 'C:\\My Files\\main.py'`,
  );
});

test("a PowerShell command line is a real invocation, not a string literal", () => {
  const { launcher } = makeLauncher();
  const line = launcher.buildCommandLine(
    {
      executable: "C:\\Users\\me\\AppData\\Local\\NCE\\resources\\internal-node\\24.22.3\\node.exe",
      args: ["eyfge.js"],
      cwd: "C:\\Users\\me\\Documents\\test",
    },
    "pwsh.exe",
  );
  // The exact shape of the bug this replaces:
  //   Set-Location 'C:\...'; 'node' 'eyfge.js'
  // which PowerShell parses as two strings and a ParserError.
  assert.equal(
    line,
    "Set-Location -LiteralPath 'C:\\Users\\me\\Documents\\test'; & 'C:\\Users\\me\\AppData\\Local\\NCE\\resources\\internal-node\\24.22.3\\node.exe' 'eyfge.js'",
  );
});

test("a single quote in an argument cannot break out of PowerShell quoting", () => {
  const { launcher } = makeLauncher();
  const quoted = launcher.quoteArgument("it's; Remove-Item C:\\ /r", "pwsh");
  // PowerShell escapes a literal quote by doubling it, so the semicolon stays
  // inside the string and never becomes a statement separator.
  assert.equal(quoted, "'it''s; Remove-Item C:\\ /r'");
});

test("a single quote in an argument cannot break out of POSIX quoting", () => {
  const { launcher } = makeLauncher();
  const quoted = launcher.quoteArgument("it's; rm -rf /", "bash");
  assert.equal(quoted, `'it'\\''s; rm -rf /'`);
});

test("Run in Terminal refuses a file that cannot run", async () => {
  const { launcher, editor, calls } = makeLauncher();
  editor.tabManager.activeFile = fileNode({ language: "markdown", name: "notes.md" });

  const result = await launcher.launch();
  assert.equal(result.success, false);
  assert.equal(result.code, "NOT_RUNNABLE");
  assert.equal(calls.some(([name]) => name === "write"), false);
});

test("Run in Terminal reports a launch error instead of typing a broken command", async () => {
  const { launcher, calls } = makeLauncher({
    describe: () => ({ ok: false, error: { code: "RUNTIME_UNAVAILABLE", message: "Python was not found." } }),
  });

  const result = await launcher.launch();
  assert.equal(result.success, false);
  assert.equal(result.code, "RUNTIME_UNAVAILABLE");
  assert.equal(result.reason, "Python was not found.");
  assert.equal(calls.some(([name]) => name === "write"), false);
});

test("Run in Terminal creates a session when the panel has none", async () => {
  const { launcher, editor, calls } = makeLauncher();
  editor.terminalPanel.activeSessionId = null;
  editor.terminalPanel.createTerminal = async () => {
    calls.push(["createTerminal"]);
    editor.terminalPanel.activeSessionId = "t1";
  };

  const result = await launcher.launch();
  assert.equal(result.success, true);
  assert.equal(calls.some(([name]) => name === "createTerminal"), true);
  assert.equal(calls.some(([name]) => name === "write"), true);
});
