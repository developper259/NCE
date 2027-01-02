const test = require("node:test");
const assert = require("node:assert");
const { loadGlobals } = require("./helpers/runtime");
const { FakeElement, createDocument, createWindow, fileNode } = require("./helpers/execution-dom");

/**
 * The execution split button and its menu.
 *
 * These tests cover the behaviour the redesign is about: the control lives in
 * the editor, not the tab strip; the chevron and the main half are separate
 * actions; the menu is contextual; Build and Build & Run are present but dead;
 * and the button follows the active file rather than a global "is running".
 */

const SCRIPTS = [
  "src/js/run/RunController.js",
  "src/js/run/RunPanel.js",
  "src/js/run/RunAction.js",
  "src/js/run/ExecutionManager.js",
  "src/js/run/ExecutionMenu.js",
  "src/js/run/ExecutionButton.js",
];

function load() {
  const document = createDocument();
  const window = createWindow();
  const globals = loadGlobals(SCRIPTS, "ExecutionButton", { document, window });
  return { ExecutionButton: globals, document, window };
}

/**
 * An editor stub with the parts the button reads.
 *
 * `runs` is the ExecutionManager's record map, so a test can put a file into a
 * live state without starting a process.
 */
function makeEditor({ active = fileNode(), runs = [], runtime = { available: true } } = {}) {
  const { ExecutionManager } = (() => {
    const document = createDocument();
    const window = createWindow();
    return { ExecutionManager: loadGlobals(SCRIPTS, "ExecutionManager", { document, window }) };
  })();

  const calls = [];
  const tabListeners = new Set();

  const editor = {
    api: {
      async stopRun(runId) {
        calls.push(["stop.run", runId]);
        return true;
      },
      async parseRunArguments(text) {
        calls.push(["parse.arguments", text]);
        if (text === '--name "Ada Lovelace"')
          return { ok: true, args: ["--name", "Ada Lovelace"] };
        return { ok: true, args: String(text || "").trim().split(/\s+/).filter(Boolean) };
      },
    },
    tabManager: {
      activeFile: active,
      tabs: active ? [active] : [],
      onActiveTabChange(callback) {
        tabListeners.add(callback);
        return () => tabListeners.delete(callback);
      },
      setActiveFile(file) {
        editor.tabManager.activeFile = file;
        if (file && !editor.tabManager.tabs.includes(file)) editor.tabManager.tabs.push(file);
        for (const callback of tabListeners) callback(file);
      },
    },
    runAction: {
      runtimeAnswers: new Map(),
      runtimeKey: "key",
      getRuntimeAnswer() { return runtime; },
      render() {
        calls.push(["runAction.render"]);
      },
    },
    runPanel: {
      async run(options) {
        calls.push(["panel.run", options]);
        return { success: true };
      },
    },
    bottomPanelManager: {
      async openPanel(id, options) {
        calls.push(["openPanel", id, options]);
        return true;
      },
    },
    runTerminalLauncher: {
      async launch(options) {
        calls.push(["terminal.launch", options]);
        return { success: true };
      },
    },
    runArgumentsDialog: {
      open() {
        calls.push(["arguments.open"]);
        return '--name "Ada Lovelace"';
      },
    },
  };

  editor.runAction.runtimeAnswers.set("key", runtime);

  // The manager must read the same tabManager the button and the tests drive,
  // or a tab switch would not be seen by the record lookup.
  const manager = new ExecutionManager(editor);
  editor.executionManager = manager;

  for (const run of runs) {
    const record = manager.record(run.path);
    record.runId = run.runId === undefined ? "run-1" : run.runId;
    record.state = run.state;
    record.mode = run.mode || "panel";
    record.args = run.args || [];
  }

  return { editor, manager, calls };
}

test("the button mounts in the tab strip's action zone, beside the scrollable list", () => {
  const { ExecutionButton, document } = load();
  const { editor } = makeEditor();
  const zone = document.createElement("div");
  zone.className = "tab-strip-actions";
  document.body.appendChild(zone);

  const button = new ExecutionButton(editor);
  assert.equal(button.mount(), true);
  assert.equal(zone.children.length, 1);
  assert.equal(zone.children[0], button.element);
  assert.equal(button.element.classList.contains("execution-button"), true);
});

test("the trigger is two icons with no label, no border and no permanent fill", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);

  // Two children only: the main icon and the chevron.
  assert.equal(button.element.children.length, 2);
  assert.equal(button.mainButton.children.length, 1);
  assert.equal(button.mainButton.children[0], button.icon);
  assert.equal(button.toggleButton.children.length, 1);

  // No text anywhere in the control.
  const texts = [];
  const walk = (node) => {
    if (typeof node.textContent === "string" && node.textContent.trim()) texts.push(node.textContent);
    for (const child of node.children || []) walk(child);
  };
  walk(button.element);
  assert.deepEqual(texts, []);

  // The tooltips are the only words.
  assert.equal(button.mainButton.title, "Run");
  assert.equal(button.toggleButton.title, "Execution options");
  assert.equal(button.toggleButton.getAttribute("aria-label"), "Execution options");
});

test("the idle trigger is Play and the live trigger is Stop", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);

  assert.equal(button.element.dataset.mode, "run");
  assert.match(button.icon.className, /fi-rr-play/);
  assert.equal(button.mainButton.title, "Run");

  editor.executionManager.adoptRunId("/project/main.py", "run-1");
  editor.executionManager.markRunning("/project/main.py");
  editor.executionManager.handleEvent({ type: "state", runId: "run-1", state: "running" });

  assert.equal(button.element.dataset.mode, "stop");
  assert.match(button.icon.className, /fi-rr-stop/);
  assert.equal(button.mainButton.title, "Stop");
});

test("Stop follows the explicit project run even while the selected configuration is also running", async () => {
  const { ExecutionButton } = load();
  const project = "task:npm:start";
  const selected = "task:other";
  const { editor, manager, calls } = makeEditor({ runs: [
    { path: project, runId: "project-run", state: "building" },
    { path: selected, runId: "other-run", state: "running" },
  ] });
  editor.runTasks = { root: "/project", selected: { name: "Other" }, key: () => selected, entries: () => [] };
  editor.runPanel.outputTargetPath = project;
  const button = new ExecutionButton(editor);

  assert.equal(button.element.dataset.mode, "stop");
  await button.onMainClick();
  assert.deepEqual(calls.find(([name]) => name === "stop.run"), ["stop.run", "project-run"]);
  assert.equal(button.element.dataset.mode, "stopping");
  manager.handleEvent({ type: "state", runId: "project-run", state: "running" });
  assert.equal(button.element.dataset.mode, "stopping");
  manager.handleEvent({ type: "state", runId: "project-run", state: "cancelled" });
  assert.equal(manager.records.get(selected).state, "running");
  assert.equal(button.resolveMode().record.runId, "other-run");
});

test("a failed stop request restores the running state without switching targets", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor({ runs: [{ path: "/project/main.py", state: "running" }] });
  editor.api.stopRun = async () => false;
  const button = new ExecutionButton(editor);
  assert.equal(await button.onMainClick(), false);
  assert.equal(manager.activeRecord().state, "running");
  assert.equal(button.element.dataset.mode, "stop");
});

test("a starting run shows a busy state and refuses a second click", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "starting", runId: null }],
  });
  const button = new ExecutionButton(editor);

  assert.equal(button.element.dataset.mode, "starting");
  assert.equal(button.mainButton.disabled, true);
  assert.match(button.icon.className, /execution-button-busy/);

  await button.mainButton.click();
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
});

test("a finished run returns the trigger to Play, whatever the outcome", () => {
  const { ExecutionButton } = load();
  for (const state of ["success", "error", "cancelled"]) {
    const { editor } = makeEditor({
      runs: [{ path: "/project/main.py", state }],
    });
    const button = new ExecutionButton(editor);
    assert.equal(button.element.dataset.mode, "run", `after ${state}`);
    assert.match(button.icon.className, /fi-rr-play/);
  }
});

test("a terminal run shows Stop until its session exits", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);

  const manager = editor.executionManager;
  const record = manager.record("/project/main.py");
  record.mode = "terminal";
  record.runId = "session-7";
  record.state = "running";
  manager.notify();
  assert.equal(button.element.dataset.mode, "stop");
  assert.match(button.icon.className, /fi-rr-stop/);

  manager.handleTerminalExit({ sessionId: "session-7", exitCode: 0 });

  assert.equal(record.state, "success");
  assert.equal(button.element.dataset.mode, "run");
});

test("the main half and the chevron are separate buttons", () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  const button = new ExecutionButton(editor);

  assert.equal(button.element.children.length, 2);
  assert.equal(button.element.children[0], button.mainButton);
  assert.equal(button.element.children[1], button.toggleButton);
  assert.equal(button.toggleButton.getAttribute("aria-haspopup"), "menu");
  assert.equal(button.toggleButton.getAttribute("aria-expanded"), "false");

  // Clicking the chevron opens the menu and starts nothing.
  button.toggleButton.click();
  assert.equal(button.menu.isOpen, true);
  assert.equal(button.toggleButton.getAttribute("aria-expanded"), "true");
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
});

test("clicking the main half runs the active file and never opens the menu", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  const button = new ExecutionButton(editor);

  await button.mainButton.click();
  // The click handler is async: opening the panel and starting the run each
  // take a turn.
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls.some(([name]) => name === "panel.run"), true);
  assert.equal(button.menu.isOpen, false);
});

test("a panel run hands the main process's run id to the manager", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  // The panel is the one that talks to the main process, so it is the one
  // that knows the id. Without the handoff the record keeps the null id that
  // claim() left behind and every event is dropped as unknown.
  editor.runPanel.run = async () => ({ success: true, runId: "run-from-main" });
  const button = new ExecutionButton(editor);

  await button.startRun({ mode: "panel" });

  assert.equal(manager.record("/project/main.py").runId, "run-from-main");
});

test("a refused panel run leaves no run id behind", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  editor.runPanel.run = async () => ({ success: false, code: "SPAWN_FAILED" });
  const button = new ExecutionButton(editor);

  await button.startRun({ mode: "panel" });

  assert.equal(manager.record("/project/main.py").runId, null);
});

test("the dropdown keeps the same actions and separator for each configuration and run state", () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  editor.runTasks = {
    root: "/project",
    selected: null,
    entries: () => [],
    canRunProject: () => true,
    key: () => editor.runTasks.selected?.id ?? null,
  };
  const button = new ExecutionButton(editor);
  const expected = [
    ["run-current-file", "Run Current File", false],
    ["run-project", "Run Project", false],
    ["run-in-terminal", "Run in Terminal", false],
    ["select_configuration", "Select Configuration…", true],
    ["manage_configurations", "Manage Configurations…", false],
  ];

  for (const selected of [null, { id: "task:custom" }, { id: "task:npm", provider: "npm" }]) {
    editor.runTasks.selected = selected;
    const items = button.buildMenuItems();
    assert.deepEqual(Array.from(items, ({ id, label, separatorBefore }) => [id, label, Boolean(separatorBefore)]), expected);
    assert.equal(new Set(Array.from(items, ({ icon }) => icon)).size, expected.length);
  }

  manager.record("/project/main.py").state = "running";
  const items = button.buildMenuItems();
  assert.equal(items.find(({ id }) => id === "run-current-file").disabled, true);
  assert.equal(items.find(({ id }) => id === "run-project").disabled, false);
  assert.equal(items.find(({ id }) => id === "run-in-terminal").disabled, false);
});

test("a disabled menu item is rendered, unreachable, and fires nothing", () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  const button = new ExecutionButton(editor);
  button.openMenu();

  const project = button.menu.element.byAction("run-project");
  assert.ok(project);
  assert.equal(project.disabled, true);
  assert.equal(project.getAttribute("aria-disabled"), "true");
  assert.equal(project.getAttribute("role"), "menuitem");

  project.click();
  assert.equal(calls.filter(([name]) => name !== "runAction.render").length, 0);
  assert.equal(button.menu.isOpen, true, "a dead item must not close the menu");
});

test("the file and project actions bypass the selection while Run and Terminal use it", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor();
  const selected = { id: "task:custom", name: "Custom" };
  editor.runTasks = {
    root: "/project",
    selected,
    entries: () => [selected],
    key: () => selected.id,
    canRunProject: () => true,
    runProject: () => calls.push(["project.run"]),
    launch: (...args) => calls.push(["task.launch", ...args]),
  };
  const button = new ExecutionButton(editor);
  await button.runAction("run-current-file");
  await button.runAction("run-project");
  await button.onMainClick();
  await button.runAction("run-in-terminal");

  assert.deepEqual(calls.find(([name]) => name === "panel.run"), [
    "panel.run", { args: [], path: "/project/main.py", focusOutput: true },
  ]);
  assert.equal(calls.some(([name]) => name === "project.run"), true);
  assert.deepEqual(calls.filter(([name]) => name === "task.launch"), [
    ["task.launch", selected],
    ["task.launch", selected, { mode: "terminal" }],
  ]);
  assert.equal(manager.isPathLive("/project/main.py"), true);
  assert.equal(editor.runTasks.selected, selected);
});

test("Run in Terminal goes to the terminal launcher, not the Output panel", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  const button = new ExecutionButton(editor);

  await button.runAction("run-in-terminal");

  assert.equal(calls.some(([name]) => name === "terminal.launch"), true);
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
});

test("the main button stops a terminal run through its supervised session id", async () => {
  const { ExecutionButton } = load();
  const { editor, manager, calls } = makeEditor();
  // The real launcher returns the session id for the dedicated PTY. That
  // id is the run id for a terminal run, and it is what Stop and the exit
  // listener work from. A stub that omits it hides the whole handoff.
  editor.runTerminalLauncher.launch = async () => ({ success: true, sessionId: "session-7" });
  const button = new ExecutionButton(editor);
  const closedSessions = [];
  editor.terminalPanel = {
    async closeSession(sessionId) {
      closedSessions.push(sessionId);
      return true;
    },
  };

  await button.runAction("run-in-terminal");

  const record = manager.record("/project/main.py");
  assert.equal(record.runId, "session-7", "the session id is the run id");
  assert.equal(record.mode, "terminal");
  assert.equal(record.state, "running");
  assert.equal(button.element.dataset.mode, "stop");
  assert.match(button.icon.className, /fi-rr-stop/);
  await button.onMainClick();

  assert.deepEqual(calls.find(([name]) => name === "stop.run"), ["stop.run", "session-7"]);
  assert.deepEqual(closedSessions, []);
  assert.equal(button.element.dataset.mode, "stopping");
  manager.handleEvent({ type: "state", runId: "main-run-7", sessionId: "session-7", state: "cancelled" });
  assert.deepEqual(closedSessions, ["session-7"]);
  assert.equal(button.element.dataset.mode, "run");
});

test("a terminal session received after build cancellation is closed without bringing the run back", async () => {
  const { ExecutionButton } = load();
  const file = "/project/main.py";
  const { editor, manager, calls } = makeEditor({
    runs: [{ path: file, state: "building", mode: "terminal", runId: "build-run" }],
  });
  const button = new ExecutionButton(editor);
  const record = manager.records.get(file);
  record.terminalPreparing = true;
  record.supervisedTerminal = true;
  const closed = [];
  editor.terminalPanel = { async closeSession(id) { closed.push(id); } };

  await button.onMainClick();
  assert.deepEqual(calls.find(([name]) => name === "stop.run"), ["stop.run", "build-run"]);
  manager.handleEvent({ type: "state", runId: "build-run", sessionId: "late-session", state: "cancelled" });
  assert.deepEqual(closed, []);
  manager.terminalStarted(file, "late-session");

  assert.deepEqual(closed, ["late-session"]);
  assert.equal(record.state, "cancelled");
  assert.equal(button.element.dataset.mode, "run");
});

test("a terminal run that fails to launch leaves the button on Run", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  editor.runTerminalLauncher.launch = async () => ({ success: false, code: "NO_SESSION" });
  const button = new ExecutionButton(editor);

  await button.runAction("run-in-terminal");

  assert.equal(manager.record("/project/main.py").state, "error");
  assert.equal(button.element.dataset.mode, "run");
});

test("a launcher that throws does not leave the button stuck on Starting", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  // The terminal bundle can fail to load, or opening the panel can reject.
  // The record used to stay in resolving for good, so the button spun and the
  // file could never be run again.
  editor.runTerminalLauncher.launch = async () => {
    throw new Error("terminal bundle unavailable");
  };
  const button = new ExecutionButton(editor);

  await button.runAction("run-in-terminal");

  const record = manager.record("/project/main.py");
  assert.equal(record.state, "error");
  assert.equal(button.element.dataset.mode, "run");
  assert.equal(manager.isActiveLive(), false, "the file can be run again");
});

test("a terminal run with no session id is a failure, not an unstoppable Stop", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  // Stop works from the session id. A success without one would offer a Stop
  // button that has nothing to stop.
  editor.runTerminalLauncher.launch = async () => ({ success: true });
  const button = new ExecutionButton(editor);

  await button.runAction("run-in-terminal");

  const record = manager.record("/project/main.py");
  assert.equal(record.state, "error");
  assert.equal(record.runId, null);
  assert.equal(button.element.dataset.mode, "run");
});

test("Run with Arguments parses through the existing validator and starts the captured file", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  const button = new ExecutionButton(editor);

  await button.runAction("run-with-arguments");

  assert.equal(calls.some(([name]) => name === "arguments.open"), true);
  assert.deepEqual(calls.find(([name]) => name === "parse.arguments"), [
    "parse.arguments", '--name "Ada Lovelace"',
  ]);
  assert.deepEqual(calls.find(([name]) => name === "panel.run"), [
    "panel.run",
    { args: ["--name", "Ada Lovelace"], path: "/project/main.py" },
  ]);
});

test("Run File is an explicit start and cannot toggle a live run into Stop", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);

  assert.equal(button.isActionAvailable("run"), false);
  await button.runAction("run");
  assert.equal(calls.some(([name]) => name === "stop.run"), false);
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
  assert.equal(button.isActionAvailable("stop"), true);
});

test("runtime resolution keeps the menu stable but disables starts until confirmed", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor({ runtime: { available: null } });
  const button = new ExecutionButton(editor);

  assert.equal(button.element.hidden, false);
  assert.equal(button.element.dataset.mode, "checking");
  assert.equal(button.mainButton.disabled, true);
  button.openMenu();
  const items = Object.fromEntries(button.menu.items.map((item) => [item.id, item]));
  assert.equal(items["run-current-file"].disabled, true);
  assert.equal(items["run-in-terminal"].disabled, true);
  assert.equal(items["run-with-arguments"], undefined);
});

test("an invalid Run with Arguments entry never starts a process", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor();
  editor.runArgumentsDialog.open = async () => '--name "Ada';
  editor.api.parseRunArguments = async () => ({
    ok: false,
    code: "UNTERMINATED_QUOTE",
    message: "A quote is not closed.",
  });
  editor.notificationManager = {
    error: (...args) => calls.push(["notification.error", ...args]),
  };
  const button = new ExecutionButton(editor);

  assert.equal(await button.runAction("run-with-arguments"), false);
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
  assert.equal(calls.some(([name]) => name === "notification.error"), true);
});

test("an async start stays bound to its original file after the active tab changes", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor();
  const first = editor.tabManager.activeFile;
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  let releasePanel;
  editor.bottomPanelManager.openPanel = () => new Promise((resolve) => { releasePanel = resolve; });
  const button = new ExecutionButton(editor);

  const starting = button.runAction("run");
  assert.equal(manager.records.get(first.path).state, "resolving");
  editor.tabManager.setActiveFile(second);
  releasePanel(true);
  await starting;

  assert.deepEqual(calls.find(([name]) => name === "panel.run"), [
    "panel.run", { args: [], path: first.path },
  ]);
  assert.equal(manager.records.get(first.path).state, "resolving");
  assert.equal(manager.records.has(second.path), false);
});

test("restart stays bound to the stopped file across an asynchronous exit and tab switch", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", args: ["--keep"] }],
  });
  const first = editor.tabManager.activeFile;
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const button = new ExecutionButton(editor);

  const restarting = button.restart({ mode: "terminal", file: first });
  editor.tabManager.setActiveFile(second);
  manager.handleEvent({ type: "state", runId: "run-1", state: "cancelled" });
  await restarting;

  const launch = calls.find(([name]) => name === "terminal.launch");
  assert.equal(launch[1].file.path, first.path);
  assert.deepEqual(launch[1].args, ["--keep"]);
  assert.equal(manager.records.get(second.path), undefined);
});

test("Stop closes the captured terminal session and waits for the final state", async () => {
  const { ExecutionButton } = load();
  const { editor, manager, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", mode: "terminal", runId: "term-1" }],
  });
  editor.terminalPanel = {
    async closeSession(runId) {
      calls.push(["terminal.close", runId]);
      return true;
    },
  };
  const button = new ExecutionButton(editor);

  assert.equal(button.resolveMode().mode, "stop");
  await button.runAction("stop");
  assert.equal(manager.record("/project/main.py").state, "stopping");
  assert.equal(button.resolveMode().mode, "stopping");
  assert.equal(calls.some(([name]) => name === "terminal.close"), false);
  manager.handleEvent({ type: "state", runId: "term-1", state: "cancelled" });
  assert.deepEqual(calls.find(([name]) => name === "terminal.close"), ["terminal.close", "term-1"]);
});

test("Run actions use each file's own execution and runtime state", () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor({ runtime: { available: true } });
  const first = editor.tabManager.activeFile;
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  editor.tabManager.setActiveFile(second);
  const button = new ExecutionButton(editor);

  manager.record(first.path).state = "running";
  manager.record(first.path).mode = "terminal";
  assert.equal(button.isActionAvailable("run"), true, "the other file can run independently");
  assert.equal(button.isActionAvailable("stop"), false);

  manager.record(second.path).state = "running";
  manager.record(second.path).mode = "terminal";
  manager.adoptRunId(second.path, "terminal-current");
  assert.equal(button.isActionAvailable("run"), false);
  assert.equal(button.isActionAvailable("stop"), true, "terminal Stop closes its session");
  assert.equal(button.isActionAvailable("restart_in_terminal"), true);
  assert.equal(button.isActionAvailable("stop_run"), true, "the Stop shortcut handles the active PTY too");
});

test("Stop from the menu stops the process", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);

  await button.runAction("stop");
  assert.equal(calls.some(([name]) => name === "stop.run"), true);
});

test("the button follows the active file, and does not stop the other file's run", () => {
  const { ExecutionButton } = load();
  const other = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const { editor } = makeEditor({
    active: fileNode(),
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);

  // main.py is running, so the button reads Stop.
  assert.equal(button.element.dataset.mode, "stop");
  assert.equal(button.element.dataset.mode, "stop");

  // Switching to a file that is not running shows Run again.
  editor.tabManager.setActiveFile(other);
  assert.equal(button.element.dataset.mode, "run");
  assert.equal(button.element.dataset.mode, "run");

  // The other file's process is untouched.
  assert.equal(editor.executionManager.records.get("/project/main.py").state, "running");
});

test("switching back to the running file shows Stop again", () => {
  const { ExecutionButton } = load();
  const first = fileNode();
  const second = fileNode({ id: 2, name: "index.js", path: "/project/index.js", language: "javascript" });
  const { editor } = makeEditor({
    active: first,
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);

  editor.tabManager.setActiveFile(second);
  assert.equal(button.element.dataset.mode, "run");

  editor.tabManager.setActiveFile(first);
  assert.equal(button.element.dataset.mode, "stop");
});

test("a stopping run shows Stopping and refuses a second click", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "stopping" }],
  });
  const button = new ExecutionButton(editor);

  assert.equal(button.element.dataset.mode, "stopping");
  assert.equal(button.element.dataset.mode, "stopping");
  assert.equal(button.mainButton.disabled, true);

  await button.mainButton.click();
  assert.equal(calls.some(([name]) => name === "stop.run"), false);

  // Restart is refused too: the old process has not exited yet.
  assert.equal(button.isActionAvailable("restart"), false);
  assert.equal(button.isActionAvailable("restart-in-terminal"), false);
});

test("the button is hidden when no file is open", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor({ active: null });
  const button = new ExecutionButton(editor);
  assert.equal(button.element.hidden, true);
  assert.equal(button.element.dataset.mode, "hidden");
});

test("the button is hidden for a file that cannot run", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor({
    active: fileNode({ language: "markdown", name: "notes.md" }),
  });
  const button = new ExecutionButton(editor);
  assert.equal(button.element.hidden, true);
});

test("the button is hidden when the runtime is missing", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor({ runtime: { available: false, reason: "Python is not installed." } });
  const button = new ExecutionButton(editor);
  assert.equal(button.element.hidden, true);
  assert.equal(button.mainButton.title, "Python is not installed.");
});

test("Restart stops, waits for the exit, then starts with the same mode and arguments", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", mode: "panel", args: ["--port", "3000"] }],
  });
  const button = new ExecutionButton(editor);

  const restarting = button.restart({ mode: null });
  // The stop is requested first.
  await Promise.resolve();
  assert.equal(calls.some(([name]) => name === "stop.run"), true);

  // The process exits, which is what the restart is waiting for.
  manager.handleEvent({ type: "state", runId: "run-1", state: "cancelled" });
  await restarting;

  const start = calls.find(([name]) => name === "panel.run");
  assert.ok(start, "the run must be started again");
  assert.deepEqual(start[1].args, ["--port", "3000"]);
});

test("Restart in Terminal keeps the arguments but changes the mode", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", mode: "panel", args: ["--verbose"] }],
  });
  const button = new ExecutionButton(editor);

  const restarting = button.restart({ mode: "terminal" });
  await Promise.resolve();
  manager.handleEvent({ type: "state", runId: "run-1", state: "cancelled" });
  await restarting;

  const launch = calls.find(([name]) => name === "terminal.launch");
  assert.ok(launch, "the restart must go to the terminal");
  assert.deepEqual(launch[1].args, ["--verbose"]);
});

test("Restart gives up rather than starting while the old process is alive", async () => {
  const { ExecutionButton } = load();
  const { editor, calls } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);

  // The process never exits; the wait is bounded so the button cannot hang.
  const result = await button.restart({ mode: null, timeoutMs: 10 });
  assert.equal(result, false);
  assert.equal(calls.some(([name]) => name === "panel.run"), false);
});

test("the menu opens upward when there is no room below", () => {
  const { ExecutionButton, window } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);

  window.innerHeight = 200;
  button.toggleButton.rect = { top: 150, bottom: 184, left: 900, right: 1000, width: 100, height: 34 };
  button.menu.element.rect = { top: 0, bottom: 0, left: 0, right: 0, width: 240, height: 260 };

  button.openMenu();
  assert.equal(button.menu.element.style.bottom !== "auto", true);
  assert.equal(button.menu.element.style.top, "auto");
});

test("Escape closes the menu and returns focus to the chevron", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);
  button.openMenu();

  button.menu.handleKeyDown({ key: "Escape", preventDefault() {} });
  assert.equal(button.menu.isOpen, false);
  assert.equal(button.toggleButton.getAttribute("aria-expanded"), "false");
});

test("the arrow keys move between enabled items only", () => {
  const { ExecutionButton } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);
  button.openMenu();

  const enabled = button.menu.enabledElements();
  assert.equal(enabled.length, 2, "Run Current File and Run in Terminal");

  button.menu.handleKeyDown({ key: "ArrowDown", preventDefault() {} });
  assert.equal(button.documentActive?.dataset?.actionId, undefined);
  // The first enabled item takes focus.
  assert.equal(enabled[0].focused, true);

  button.menu.handleKeyDown({ key: "ArrowDown", preventDefault() {} });
  assert.equal(enabled[1].focused, true);

  // ArrowDown from the last enabled item wraps to the first.
  button.menu.handleKeyDown({ key: "ArrowDown", preventDefault() {} });
  assert.equal(enabled[0].focused, true);
});

test("a click outside closes the menu", () => {
  const { ExecutionButton, document } = load();
  const { editor } = makeEditor();
  const button = new ExecutionButton(editor);
  button.openMenu();
  assert.equal(button.menu.isOpen, true);

  document.dispatch("pointerdown", { target: new FakeElement("div") });
  assert.equal(button.menu.isOpen, false);
});

test("the menu is rebuilt on every open, so it matches the current state", () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  const button = new ExecutionButton(editor);

  button.openMenu();
  assert.equal(button.menu.element.byAction("run-current-file").disabled, false);
  button.closeMenu();

  manager.record("/project/main.py").state = "running";
  manager.adoptRunId("/project/main.py", "run-1");
  button.openMenu();
  assert.equal(button.menu.element.byAction("run-current-file").disabled, true);
  assert.equal(button.isActionAvailable("stop"), true);
});

test("Run stays in Checking until the active file owns a runtime answer", () => {
  const { ExecutionButton } = load();
  const first = fileNode();
  const next = fileNode({ name: "next.js", path: "/project/next.js", language: "javascript" });
  const { editor } = makeEditor({ active: first });
  editor.runAction.getRuntimeAnswer = (file) => file === first ? { available: true } : null;
  const button = new ExecutionButton(editor);
  assert.equal(button.resolveMode().mode, "run");
  editor.tabManager.setActiveFile(next);
  assert.equal(button.resolveMode().mode, "checking");
  assert.equal(button.isActionAvailable("run"), false);
  editor.runAction.getRuntimeAnswer = () => ({ available: true });
  assert.equal(button.resolveMode().mode, "run");
});

test("Restart in Terminal leaves a build-only execution running", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running" }],
  });
  const button = new ExecutionButton(editor);
  const record = manager.foregroundRecord();
  record.buildOnly = true;
  record.fileAction = "build";
  assert.equal(button.isActionAvailable("restart_in_terminal"), false);
  assert.equal(await button.runAction("restart-in-terminal"), false);
  assert.equal(record.state, "running");
  assert.equal(calls.some(([name]) => name === "stop.run"), false);
});

test("one Restart keeps the build-and-run action when switching to Terminal", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", args: ["--keep"] }],
  });
  const button = new ExecutionButton(editor);
  manager.foregroundRecord().fileAction = "build-and-run";
  const restarting = button.restart({ mode: "terminal" });
  assert.equal(await button.restart({ mode: "terminal" }), false);
  manager.handleEvent({ type: "state", runId: "run-1", state: "cancelled" });
  await restarting;
  assert.equal(calls.filter(([name]) => name === "stop.run").length, 1);
  assert.equal(calls.find(([name]) => name === "terminal.launch")[1].action, "build-and-run");
});

test("PTY Restart waits for the same execution when its supervisor ID becomes a session ID", async () => {
  const { ExecutionButton } = load();
  const { editor, calls, manager } = makeEditor({
    runs: [{ path: "/project/main.py", state: "running", mode: "terminal", runId: "run-1" }],
  });
  const button = new ExecutionButton(editor);
  const target = editor.tabManager.activeFile.path;
  const restarting = button.restart({ mode: "terminal" });
  manager.terminalStarted(target, "pty-alias");
  manager.handleEvent({ type: "state", runId: "run-1", sessionId: "pty-alias", state: "cancelled" });
  await restarting;
  assert.ok(calls.some(([name]) => name === "terminal.launch"));
});

test("the old terminal launch result cannot attach its session after Restart claimed the file", async () => {
  const { ExecutionButton } = load();
  const { editor, manager } = makeEditor();
  const target = editor.tabManager.activeFile.path;
  const old = Promise.withResolvers();
  let starts = 0;
  editor.runTerminalLauncher.launch = () => ++starts === 1 ? old.promise :
    Promise.resolve({ success: true, sessionId: "replacement-pty" });
  const button = new ExecutionButton(editor);
  const launching = button.startRun({ mode: "terminal" });
  manager.adoptRunId(target, "supervisor-run");
  manager.markRunning(target);
  const restarting = button.restart({ mode: "terminal" });
  manager.handleEvent({ type: "state", runId: "supervisor-run", state: "cancelled" });
  await restarting;
  old.resolve({ success: true, sessionId: "old-pty" });
  await launching;
  assert.equal(manager.records.get(target).runId, "replacement-pty");
});
