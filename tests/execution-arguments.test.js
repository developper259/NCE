const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { loadGlobal, loadGlobals } = require("./helpers/runtime");
const { FakeElement, createDocument, createWindow, fileNode } = require("./helpers/execution-dom");
const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");

/**
 * Argument parsing, the Run with Arguments dialog, and Run in Terminal.
 *
 * User text stays in argv form all the way to the process launcher. Run in
 * Terminal never types a generated command into an interactive shell.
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
    pendingTerminalExits: new Map([["old-session", { exitCode: 0, signal: null }]]),
    notify() { notifications.push(true); },
  });

  assert.equal(manager.resetWorkspace(), true);
  assert.equal(manager.records.size, 0);
  assert.deepEqual(manager.argumentsFor("/a/main.py"), []);
  assert.equal(manager.pendingTerminalExits.size, 0);
  assert.equal(notifications.length, 1);
  assert.equal(manager.resetWorkspace(), false, "an empty manager has nothing to notify about");
});

test("ExecutionManager preserves a terminal exit that arrives before the session id is adopted", () => {
  const ExecutionManager = loadRun("ExecutionManager");
  const manager = Object.assign(Object.create(ExecutionManager.prototype), {
    records: new Map(),
    lastArguments: new Map(),
    pendingTerminalExits: new Map(),
    notify() {},
  });
  const path = "/project/fast.js";
  const record = manager.claim(path, {
    mode: ExecutionManager.MODES.TERMINAL,
    args: [],
  });

  assert.equal(manager.handleTerminalExit({ sessionId: "fast-session", exitCode: 0 }), false);
  assert.equal(manager.pendingTerminalExits.has("fast-session"), true);
  assert.equal(manager.adoptRunId(path, "fast-session"), true);
  assert.equal(record.state, ExecutionManager.STATES.SUCCESS);
  assert.equal(record.exit.exitCode, 0);
  assert.equal(manager.markRunning(path), false);
  assert.equal(record.state, ExecutionManager.STATES.SUCCESS);
  assert.equal(manager.pendingTerminalExits.size, 0);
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

function makeLauncher({ start } = {}) {
  const document = createDocument();
  const window = createWindow();
  const Launcher = loadGlobals(RUN_SCRIPTS, "RunTerminalLauncher", { document, window });

  const calls = [];
  const session = { id: "t1", workspaceKey: "ws-1", shell: "Run" };

  const editor = {
    tabManager: { activeFile: fileNode() },
    fileExplorer: { rootPath: "/project" },
    runPanel: {
      prepareTerminalTask() { return "output-request"; },
      forgetTerminalTask(id) { calls.push(["output.release", id]); },
    },
    api: {
      async startTerminalRun(request, size, workspaceKey) {
        calls.push(["start", request, size, workspaceKey]);
        if (start) return start(request, size, workspaceKey);
        return { success: true, ...session, cwd: "/project" };
      },
      async writeTerminalSession(sessionId, workspaceKey, data) {
        calls.push(["write", sessionId, workspaceKey, data]);
        return { success: true };
      },
    },
    bottomPanelManager: {
      async openPanel(id, options) {
        calls.push(["openPanel", id, options]);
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
      async closeSession(id) {
        calls.push(["close", id]);
        return true;
      },
      async createTerminal(options) {
        calls.push(["createTerminal", options]);
        const result = await options.createSession({ cols: 80, rows: 24, workspaceKey: "ws-1" });
        if (!result?.success) {
          this.currentState = {
            lastErrorCode: result?.error?.code || "TERMINAL_START_FAILED",
            lastError: result?.error?.message || "The program could not be started.",
          };
          return false;
        }
        return { ...session, ...result };
      },
    },
  };

  return { launcher: new Launcher(editor), editor, calls };
}

test("Run in Terminal sends a structured run request to the main process", async () => {
  const { launcher, calls } = makeLauncher();
  const result = await launcher.launch({ args: ["--port", "3000"] });

  assert.equal(result.success, true);
  const start = calls.find(([name]) => name === "start");
  assert.ok(start);
  assert.equal(start[1].target, "/project/main.py");
  assert.equal(start[1].requestId, "output-request");
  assert.ok(calls.some(([name, id]) => name === "output.release" && id === "output-request"));
  assert.deepEqual(start[1].args, ["--port", "3000"]);
  assert.equal(start[1].executable, undefined);
  assert.deepEqual(start[2], { cols: 80, rows: 24 });
  assert.equal(start[3], "ws-1");
  const opened = calls.find(([name]) => name === "openPanel");
  assert.deepEqual(opened[2], { focus: false, createIfEmpty: false });
  assert.ok(calls.indexOf(opened) < calls.indexOf(start), "the panel is ready before the direct PTY is created");
});

test("Run in Terminal creates a dedicated PTY process session without writing shell text", async () => {
  const { launcher, calls } = makeLauncher();
  const result = await launcher.launch();

  assert.equal(result.success, true);
  assert.equal(calls.some(([name]) => name === "createTerminal"), true);
  assert.equal(calls.some(([name]) => name === "write"), false);
  assert.equal(calls.some(([name]) => name === "start"), true);
});

test("Run in Terminal never writes when the main process refuses the structured run", async () => {
  const { launcher, calls } = makeLauncher({
    start: async () => ({
      success: false,
      error: { code: "INVALID_ARGUMENT", message: "The program argument is not valid." },
    }),
  });
  const result = await launcher.launch();
  assert.equal(result.success, false);
  assert.equal(result.code, "INVALID_ARGUMENT");
  assert.equal(calls.some(([name]) => name === "write"), false);
});

test("Run in Terminal refuses a missing or failed main-process IPC without fallback", async () => {
  const missing = makeLauncher();
  delete missing.editor.api.startTerminalRun;
  const refused = await missing.launcher.launch();
  assert.equal(refused.success, false);
  assert.equal(refused.code, "UNAVAILABLE");
  assert.equal(missing.calls.some(([name]) => name === "write"), false);

  const unavailable = makeLauncher({ start: async () => { throw new Error("IPC disconnected"); } });
  const failed = await unavailable.launcher.launch();
  assert.equal(failed.success, false);
  assert.equal(failed.code, "IPC_UNAVAILABLE");
  assert.equal(unavailable.calls.some(([name]) => name === "write"), false);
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
    start: () => ({ success: false, error: { code: "RUNTIME_UNAVAILABLE", message: "Python was not found." } }),
  });

  const result = await launcher.launch();
  assert.equal(result.success, false);
  assert.equal(result.code, "RUNTIME_UNAVAILABLE");
  assert.equal(result.reason, "Python was not found.");
  assert.equal(calls.some(([name]) => name === "write"), false);
});

test("Run in Terminal creates a dedicated PTY session when the panel has none", async () => {
  const { launcher, editor, calls } = makeLauncher();
  editor.terminalPanel.activeSessionId = null;
  editor.terminalPanel.createTerminal = async () => {
    calls.push(["createTerminal"]);
    return { id: "t1", workspaceKey: "ws-1" };
  };

  const result = await launcher.launch();
  assert.equal(result.success, true);
  assert.equal(calls.some(([name]) => name === "createTerminal"), true);
  assert.equal(calls.some(([name]) => name === "write"), false);
});

test("Run in Terminal does not create a PTY if the terminal panel cannot open", async () => {
  const { launcher, editor, calls } = makeLauncher();
  editor.bottomPanelManager.openPanel = async () => false;

  const result = await launcher.launch();
  assert.equal(result.success, false);
  assert.equal(result.code, "TERMINAL_UNAVAILABLE");
  assert.equal(calls.some(([name]) => name === "start"), false);
  assert.equal(calls.some(([name]) => name === "createTerminal"), false);
  assert.equal(calls.some(([name]) => name === "activate"), false);
});
