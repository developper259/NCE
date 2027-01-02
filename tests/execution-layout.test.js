const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { loadGlobals } = require("./helpers/runtime");
const { createDocument, createWindow, fileNode } = require("./helpers/execution-dom");

/**
 * The Run control's place in the tab bar, and the per-file state behind it.
 *
 * Two separate promises are checked here. The layout one is structural: the
 * control is a sibling of the scrollable tab list, never a child of it and never
 * positioned over it, so tabs cannot pass under it. The state one is that the
 * control follows the active file's run rather than a global "something is
 * running", and that two files can be live at once.
 */

const ROOT = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8");

const SCRIPTS = [
  "src/js/run/RunController.js",
  "src/js/run/RunPanel.js",
  "src/js/run/RunAction.js",
  "src/js/run/ExecutionManager.js",
  "src/js/run/ExecutionMenu.js",
  "src/js/run/ExecutionButton.js",
];

// ---- layout ----------------------------------------------------------------

test("the action zone is a sibling of the tab list, not a child of it", () => {
  const html = read("src/html/index.html");
  const strip = html.match(/<div class="file-manager[^"]*">([\s\S]*?)<\/div>/);
  assert.ok(strip, "the tab bar is in the markup");

  const inner = strip[1];
  const listIndex = inner.indexOf('class="files-ul"');
  const actionsIndex = inner.indexOf('class="tab-strip-actions"');

  assert.ok(listIndex >= 0, "the tab list is in the tab bar");
  assert.ok(actionsIndex >= 0, "the action zone is in the tab bar");
  assert.ok(actionsIndex > listIndex, "the action zone comes after the tabs");

  // The action zone must not be nested inside the list: a child of the
  // scrollable list would scroll away with the tabs and sit over them.
  const listOpen = inner.lastIndexOf("<ul", actionsIndex);
  assert.ok(listOpen >= 0, "the list opens before the actions");
  assert.equal(
    inner.slice(listOpen, actionsIndex).includes("</ul>"),
    true,
    "the list is closed before the actions, so the actions are its sibling",
  );
});

test("the tab list takes the free space and the action zone never shrinks", () => {
  const css = read("src/css/tabManager.css");

  const bar = css.match(/\.file-manager\s*\{([^}]*)\}/s)?.[1] || "";
  assert.match(bar, /display:\s*flex/, "the tab bar is a flex row");
  assert.match(bar, /min-width:\s*0/, "the bar can shrink below its content");

  const list = css.match(/\.file-manager \.files-ul\s*\{([^}]*)\}/s)?.[1] || "";
  assert.match(list, /min-width:\s*0/, "the list may shrink below its content width");
  assert.match(list, /flex:\s*1 1 auto/, "the list takes the remaining space");
  assert.match(list, /overflow-x:\s*auto/, "the list scrolls horizontally");

  const actions = css.match(/\.file-manager \.tab-strip-actions\s*\{([^}]*)\}/s)?.[1] || "";
  assert.match(actions, /flex:\s*0 0 auto/, "the action zone keeps its size");
});

test("the control is not positioned over the tabs", () => {
  const css = read("src/css/execution.css");
  const button = css.match(/\.execution-button\s*\{([^}]*)\}/s)?.[1] || "";

  assert.equal(/position:\s*absolute/.test(button), false, "no absolute positioning");
  assert.equal(/position:\s*fixed/.test(button), false, "no fixed positioning");
  assert.equal(/z-index/.test(button), false, "no stacking above the tabs");
});

test("the trigger has no permanent background, border or label", () => {
  const css = read("src/css/execution.css");
  const button = css.match(/\.execution-button\s*\{([^}]*)\}/s)?.[1] || "";
  const main = css.match(/\.execution-button-main,\s*\.execution-button-toggle\s*\{([^}]*)\}/s)?.[1] || "";

  assert.equal(/background:\s*(?!transparent)/.test(button), false, "the group has no fill");
  assert.equal(/border:/i.test(button), false, "the group has no border");
  assert.match(main, /background:\s*transparent/, "the buttons are transparent at rest");
  assert.match(main, /border:\s*0/, "the buttons have no border");

  // Hover is the only fill, and it is on the hovered button only.
  const hover = css.match(/\n\.execution-button-main:hover:not\(:disabled\),\s*\n\.execution-button-toggle:hover\s*\{([^}]*)\}/s)?.[1] || "";
  assert.match(hover, /background:/, "hover shows a fill");
  assert.match(main, /transition:/, "the fill is transitioned");
});

test("the menu keeps its own full design", () => {
  const css = read("src/css/execution.css");
  const menu = css.match(/\.execution-menu\s*\{([^}]*)\}/s)?.[1] || "";

  assert.match(menu, /border:\s*1px solid/, "the menu has a border");
  assert.match(menu, /background:\s*var\(--bg-secondary\)/, "the menu has its own background");
  assert.match(menu, /box-shadow/, "the menu is elevated");
  assert.match(css, /\.execution-menu-separator/, "the menu has separators");
});

// ---- per-file state --------------------------------------------------------

function makeEditor({ active = fileNode(), tabs = null } = {}) {
  const document = createDocument();
  const window = createWindow();
  const { ExecutionManager } = (() => ({
    ExecutionManager: loadGlobals(SCRIPTS, "ExecutionManager", { document, window }),
  }))();

  const calls = [];
  const tabListeners = new Set();
  const tabList = tabs || [active].filter(Boolean);

  const editor = {
    api: {
      async stopRun(runId) {
        calls.push(["stop.run", runId]);
        return true;
      },
    },
    tabManager: {
      tabs: tabList,
      activeFile: active,
      onActiveTabChange(callback) {
        tabListeners.add(callback);
        return () => tabListeners.delete(callback);
      },
      setActiveFile(file) {
        editor.tabManager.activeFile = file;
        for (const callback of tabListeners) callback(file);
      },
    },
    runAction: {
      runtimeAnswers: new Map([["key", { available: true }]]),
      runtimeKey: "key",
      render() {},
    },
    runPanel: {
      async run(options) {
        calls.push(["panel.run", options]);
        return { success: true };
      },
      async stop(options) {
        calls.push(["panel.stop", options]);
        return true;
      },
    },
    bottomPanelManager: { async openPanel(id, options) { calls.push(["openPanel", id, options]); } },
    runTerminalLauncher: {
      async launch(options) {
        calls.push(["terminal.launch", options]);
        return { success: true, sessionId: "session-1" };
      },
    },
    runArgumentsDialog: { open() { calls.push(["arguments.open"]); return true; } },
  };

  editor.executionManager = new ExecutionManager(editor);
  return { editor, calls, document, window };
}

const { ExecutionButton } = (() => {
  const document = createDocument();
  const window = createWindow();
  return { ExecutionButton: loadGlobals(SCRIPTS, "ExecutionButton", { document, window }) };
})();

test("two files can be live at once, and the button follows the active one", () => {
  const first = fileNode({ id: 1, name: "main.py", path: "/project/main.py", language: "python" });
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const { editor } = makeEditor({ active: first, tabs: [first, second] });

  const manager = editor.executionManager;
  manager.record(first.path).state = "running";
  manager.record(second.path).state = "running";
  manager.adoptRunId(first.path, "run-first");
  manager.adoptRunId(second.path, "run-second");

  const button = new ExecutionButton(editor);
  assert.equal(button.element.dataset.mode, "stop");

  editor.tabManager.setActiveFile(second);
  assert.equal(button.element.dataset.mode, "stop", "the second file is running too");

  // Both records survive: nothing was reset by the tab switch.
  assert.equal(manager.records.get(first.path).state, "running");
  assert.equal(manager.records.get(second.path).state, "running");
});

test("stopping acts on the active file's run, not on whichever run is live", async () => {
  const first = fileNode({ id: 1, name: "main.py", path: "/project/main.py", language: "python" });
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const { editor, calls } = makeEditor({ active: first, tabs: [first, second] });

  const manager = editor.executionManager;
  const firstRecord = manager.record(first.path);
  firstRecord.state = "running";
  firstRecord.runId = "run-first";
  const secondRecord = manager.record(second.path);
  secondRecord.state = "running";
  secondRecord.runId = "run-second";
  manager.notify();

  editor.tabManager.setActiveFile(second);
  const button = new ExecutionButton(editor);
  await button.runAction("stop");

  const stop = calls.find(([name]) => name === "stop.run");
  assert.deepEqual(stop, ["stop.run", "run-second"], "the stop names the active file's run");
});

test("a run claimed before the click resolves blocks a second start", async () => {
  const { editor, calls } = makeEditor();
  const manager = editor.executionManager;
  const button = new ExecutionButton(editor);

  // The first click claims the file synchronously, before any await.
  const first = button.startRun({ mode: "panel" });
  assert.equal(manager.records.get("/project/main.py").state, "resolving");

  // A second click in the same tick is refused, not queued.
  const second = await button.startRun({ mode: "panel" });
  assert.equal(second, false);

  await first;
  assert.equal(calls.filter(([name]) => name === "panel.run").length, 1);
});

test("a terminal run is claimed, marked running, and stopped by its session", async () => {
  const { editor, calls } = makeEditor();
  const manager = editor.executionManager;
  const button = new ExecutionButton(editor);

  const closed = [];
  editor.terminalPanel = {
    async closeSession(id) {
      closed.push(id);
      return true;
    },
  };

  await button.runAction("run-in-terminal");

  const record = manager.records.get("/project/main.py");
  assert.equal(record.mode, "terminal");
  assert.equal(record.state, "running", "the trigger shows Stop once the command is written");
  assert.equal(record.runId, "session-1", "the session id is the handle");
  assert.equal(calls.some(([name]) => name === "terminal.launch"), true);

  await button.runAction("stop");
  manager.handleEvent({ type: "state", runId: "session-1", state: "cancelled" });
  assert.deepEqual(closed, ["session-1"], "the session was closed");
});

test("a failed terminal launch returns the trigger to Play", async () => {
  const { editor } = makeEditor();
  editor.runTerminalLauncher = {
    async launch() {
      return { success: false, code: "LAUNCH_FAILED", reason: "No shell." };
    },
  };
  const manager = editor.executionManager;
  const button = new ExecutionButton(editor);

  await button.runAction("run-in-terminal");

  const record = manager.records.get("/project/main.py");
  assert.equal(record.state, "error");
  assert.equal(button.element.dataset.mode, "run");
});

test("the panel keeps one controller per file, so output is not overwritten", () => {
  const document = createDocument();
  const window = createWindow();
  const { RunPanel } = (() => ({
    RunPanel: loadGlobals(SCRIPTS, "RunPanel", { document, window }),
  }))();

  const first = fileNode({ id: 1, name: "main.py", path: "/project/main.py", language: "python" });
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const editor = {
    api: {},
    tabManager: { tabs: [first, second], activeFile: first },
    runAction: { refresh() {} },
  };

  const panel = new RunPanel(editor);
  const firstController = panel.controllerForPath(first.path);
  const secondController = panel.controllerForPath(second.path);

  assert.notEqual(firstController, secondController, "each file gets its own controller");

  // The visible controller follows the active file.
  assert.equal(panel.controller, firstController);
  editor.tabManager.activeFile = second;
  assert.equal(panel.controller, secondController);
});

test("an event is routed to the file that owns the run id", () => {
  const document = createDocument();
  const window = createWindow();
  const { RunPanel } = (() => ({
    RunPanel: loadGlobals(SCRIPTS, "RunPanel", { document, window }),
  }))();

  const first = fileNode({ id: 1, name: "main.py", path: "/project/main.py", language: "python" });
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const editor = {
    api: {},
    tabManager: { tabs: [first, second], activeFile: first },
    runAction: { refresh() {} },
  };

  const panel = new RunPanel(editor);
  const firstController = panel.controllerForPath(first.path);
  const secondController = panel.controllerForPath(second.path);
  firstController.adoptRunId("run-first");
  secondController.adoptRunId("run-second");

  // The user is looking at main.py while index.js reports progress.
  panel.handleEvent({ type: "state", runId: "run-second", state: "running" });

  assert.equal(secondController.state, "running", "the event reached its own file");
  assert.equal(firstController.state, "idle", "the visible file was not touched");
});
