const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobals } = require("./helpers/runtime");

/**
 * The Run control in the tab strip.
 *
 * What matters here is that the control tells the truth: it is enabled only
 * when the file can really run, it becomes Stop only while a process is live,
 * and one click means one run.
 */

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parent = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.title = "";
    this._text = "";
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
      remove: (...names) => names.forEach((name) => this._classes.delete(name)),
      contains: (name) => this._classes.has(name),
    };
  }

  get parentElement() {
    return this.parent;
  }

  get className() {
    return [...this._classes].join(" ");
  }
  set className(value) {
    this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  /** Mirrors the DOM: insert the node directly after `reference`. */
  insertBefore(node, reference) {
    const index = this.children.indexOf(reference);
    if (index === -1) {
      this.append(node);
      return node;
    }
    node.parent = this;
    this.children.splice(index, 0, node);
    return node;
  }

  get textContent() {
    return this._text;
  }
  set textContent(value) {
    this._text = String(value);
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === "object") node.parent = this;
      this.children.push(node);
    }
  }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  click() {
    for (const listener of [...(this.listeners.get("click") || [])]) listener({ target: this });
  }
}

function createDocument() {
  const document = { activeElement: null };
  document.createElement = (tagName) => {
    const element = new FakeElement(tagName);
    element.document = document;
    return element;
  };
  document.createTextNode = (data) => ({ data: String(data) });
  return document;
}

function fileNode(overrides = {}) {
  return {
    id: 1,
    name: "main.py",
    path: "/project/main.py",
    language: "python",
    isSaved: true,
    ...overrides,
  };
}

/**
 * Build a RunAction over a stub panel whose controller state the test drives.
 */
function setup({ file, panelState = {}, api = {}, root = "/project" } = {}) {
  const document = createDocument();
  const RunAction = loadGlobals(
    ["src/js/run/RunController.js", "src/js/run/RunPanel.js", "src/js/run/RunAction.js"],
    "RunAction",
    { document, window: {} },
  );

  const calls = [];
  const controller = {
    isStopping: panelState.isStopping === true,
    canStop: panelState.canStop === true,
  };
  const panel = {
    controller,
    async run() {
      calls.push(["run"]);
      return { success: true };
    },
    async stop() {
      calls.push(["stop"]);
      return true;
    },
  };

  const editor = {
    api,
    tabManager: { activeFile: file },
    fileExplorer: { rootPath: root },
    runPanel: panel,
    bottomPanelManager: {
      async openPanel(id) {
        calls.push(["openPanel", id]);
        return true;
      },
    },
  };

  const action = new RunAction(editor);
  return { action, editor, calls, controller, panel, document };
}
/** Let the runtime probe's promise settle. */
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// ---- offered / not offered ------------------------------------------------

test("Run is shown for a saved Python file", () => {
  const { action } = setup({ file: fileNode() });
  assert.equal(action.element.hidden, false);
  assert.equal(action.button.disabled, false);
  assert.equal(action.element.dataset.mode, "run");
  assert.equal(action.label.textContent, "Run");
});

test("Run is not shown for TypeScript", () => {
  const { action } = setup({ file: fileNode({ name: "a.ts", language: "typescript" }) });
  assert.equal(action.element.hidden, true);
  assert.equal(action.element.dataset.mode, "hidden");
  assert.match(action.button.title, /build step/);
});

test("Run is not shown for an unsupported language", () => {
  const { action } = setup({ file: fileNode({ name: "a.rb", language: "ruby" }) });
  assert.equal(action.element.hidden, true);
  assert.match(action.button.title, /not supported/);
});

test("Run is not shown when no file is open", () => {
  const { action } = setup({ file: null });
  assert.equal(action.element.hidden, true);
  assert.match(action.button.title, /Open a file/);
});

test("an unsaved file stays clickable so Run can ask about it", () => {
  const { action } = setup({ file: fileNode({ isSaved: false }) });
  assert.equal(action.element.hidden, false);
  assert.equal(action.button.disabled, false);
  assert.equal(action.element.dataset.mode, "run");
});

test("the button carries an accessible label in every state", () => {
  const enabled = setup({ file: fileNode() });
  assert.equal(enabled.action.button.getAttribute("aria-label"), "Run main.py");

  const hidden = setup({ file: fileNode({ language: "ruby", name: "a.rb" }) });
  assert.match(hidden.action.button.getAttribute("aria-label"), /not supported/);

  const stopping = setup({ file: fileNode(), panelState: { isStopping: true } });
  assert.match(stopping.action.button.getAttribute("aria-label"), /Waiting/);
});

// ---- Run / Stop -----------------------------------------------------------

test("Run opens the Output panel before starting", async () => {
  const { action, calls } = setup({ file: fileNode() });
  await action.onClick();
  assert.deepEqual(calls[0], ["openPanel", "run"]);
  assert.deepEqual(calls[1], ["run"]);
});

test("the control becomes Stop while a process is live", () => {
  const { action, controller } = setup({ file: fileNode(), panelState: { canStop: true } });
  assert.equal(action.element.dataset.mode, "stop");
  assert.equal(action.label.textContent, "Stop");
  assert.equal(action.button.disabled, false);
  assert.equal(action.icon.dataset.icon, "stop");
  assert.equal(controller.canStop, true);
});

test("Stop is not shown when the process has ended", () => {
  const { action } = setup({ file: fileNode(), panelState: { canStop: false } });
  assert.equal(action.element.dataset.mode, "run");
  assert.equal(action.label.textContent, "Run");
});

test("clicking Stop stops the run and does not start another", async () => {
  const { action, calls } = setup({ file: fileNode(), panelState: { canStop: true } });
  await action.onClick();
  assert.deepEqual(calls, [["stop"]]);
});

test("a stopping run cannot be clicked into a second stop", async () => {
  const { action, calls } = setup({ file: fileNode(), panelState: { isStopping: true } });
  assert.equal(action.button.disabled, true);
  await action.onClick();
  assert.equal(calls.length, 0);
});

test("a control that is not offered does nothing when clicked", async () => {
  const { action, calls } = setup({ file: fileNode({ language: "ruby", name: "a.rb" }) });
  await action.onClick();
  assert.equal(calls.length, 0);
});

test("refresh follows the active file", () => {
  const { action, editor } = setup({ file: fileNode() });
  assert.equal(action.element.hidden, false);

  editor.tabManager.activeFile = fileNode({ name: "a.ts", language: "typescript" });
  action.refresh();
  assert.equal(action.element.hidden, true);

  editor.tabManager.activeFile = fileNode({ name: "b.js", language: "javascript" });
  action.refresh();
  assert.equal(action.element.hidden, false);
});

test("the control no longer mounts into the tab strip", () => {
  const document = createDocument();
  const parent = new FakeElement("div");
  const strip = new FakeElement("div");
  strip.className = "file-manager";
  parent.append(strip);
  document.querySelector = (selector) => (selector === ".file-manager" ? strip : null);

  const RunAction = loadGlobals(
    ["src/js/run/RunController.js", "src/js/run/RunPanel.js", "src/js/run/RunAction.js"],
    "RunAction",
    { document, window: {} },
  );
  const action = new RunAction({ tabManager: { activeFile: fileNode() } });
  assert.equal(action.mount(), true);
  // The tab strip is for tabs. Run lives in the editor's action zone now, so
  // mounting must not insert anything next to the tabs.
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0], strip);
});

// ---- runtime availability -------------------------------------------------

/** An api whose Run:resolve probe answers with `answer`. */
function resolvingApi(answer) {
  const requests = [];
  return {
    requests,
    resolveRun(request) {
      requests.push(request);
      return Promise.resolve(answer);
    },
  };
}

test("the control is not shown when the language runtime is not installed", async () => {
  const api = resolvingApi({ available: false, code: "RUNTIME_UNAVAILABLE" });
  const { action } = setup({ file: fileNode(), api });

  await flush();

  assert.equal(action.element.hidden, true, "Run is not offered at all");
  assert.equal(action.element.dataset.mode, "hidden");
  assert.equal(action.button.disabled, true);
  assert.equal(api.requests.length, 1, "the probe is asked once");
  assert.equal(api.requests[0].language, "python");
  assert.equal(api.requests[0].target, "/project/main.py");
});

test("the control is shown once the runtime is confirmed", async () => {
  const api = resolvingApi({ available: true, executable: "python", version: "3.12.1" });
  const { action } = setup({ file: fileNode(), api });

  await flush();

  assert.equal(action.element.hidden, false);
  assert.equal(action.element.dataset.mode, "run");
  assert.equal(action.button.disabled, false);
});

test("RunAction shares the resolved runtime details and keeps failed probes unknown", async () => {
  const resolvedApi = resolvingApi({ available: true, language: "python", label: "Python",
    executable: "/managed/python", version: "3.13.2", source: "version-manager" });
  const { action } = setup({ file: fileNode(), api: resolvedApi });
  await flush();
  assert.deepEqual({
    executable: action.getRuntimeStatus().executable,
    version: action.getRuntimeStatus().version,
    source: action.getRuntimeStatus().source,
  }, { executable: "/managed/python", version: "3.13.2", source: "version-manager" });

  const failedApi = { resolveRun: () => Promise.reject(new Error("probe failed")) };
  const failed = setup({ file: fileNode(), api: failedApi }).action;
  await flush();
  assert.equal(failed.getRuntimeStatus().state, "unknown");
  assert.equal(failed.resolveMode().mode, "run", "the existing Run fallback remains permissive");
});

test("the control stays hidden while the probe has not answered", () => {
  const api = { resolveRun: () => new Promise(() => {}) };
  const { action } = setup({ file: fileNode(), api });

  assert.equal(action.element.hidden, true, "a pending probe does not promise a runtime");
  assert.equal(action.element.dataset.mode, "checking");
  assert.equal(action.button.disabled, true);
});

test("a probe that fails does not hide a control that would have worked", async () => {
  const api = { resolveRun: () => Promise.reject(new Error("ipc unavailable")) };
  const { action } = setup({ file: fileNode(), api });

  await flush();

  assert.equal(action.element.hidden, false);
  assert.equal(action.element.dataset.mode, "run");
});

test("a build without the probe keeps the control", () => {
  const { action } = setup({ file: fileNode(), api: {} });

  assert.equal(action.element.hidden, false);
  assert.equal(action.element.dataset.mode, "run");
});

test("switching files re-probes instead of reusing the previous answer", async () => {
  const api = resolvingApi({ available: false, code: "RUNTIME_UNAVAILABLE" });
  const { action, editor } = setup({ file: fileNode(), api });
  await flush();
  assert.equal(action.element.hidden, true);

  api.resolveRun = (request) => {
    api.requests.push(request);
    return Promise.resolve({ available: true });
  };
  editor.tabManager.activeFile = fileNode({
    id: 2,
    name: "app.js",
    path: "/project/app.js",
    language: "javascript",
  });
  action.refresh();
  await flush();

  assert.equal(api.requests.length, 2);
  assert.equal(api.requests[1].language, "javascript");
  assert.equal(action.element.hidden, false);
});

test("a live run still becomes Stop even when the probe said unavailable", async () => {
  const api = resolvingApi({ available: false, code: "RUNTIME_UNAVAILABLE" });
  const { action } = setup({ file: fileNode(), api, panelState: { canStop: true } });

  await flush();

  assert.equal(action.element.hidden, false, "a running process is always stoppable");
  assert.equal(action.element.dataset.mode, "stop");
});

// ---- restored workspace ---------------------------------------------------

test("a file restored before its folder opens is probed again once it arrives", async () => {
  // Startup restores the open tabs first and opens the workspace afterwards, so
  // the first probe has no root to resolve against. Caching that answer would
  // hide Run for a file that runs perfectly well.
  const api = resolvingApi({ available: true });
  const { action, editor } = setup({ file: fileNode(), api, root: "" });

  action.refresh();
  await flush();
  assert.equal(api.requests.length, 0, "there is no root to resolve against yet");
  assert.equal(action.element.hidden, true);

  editor.fileExplorer.rootPath = "/project";
  action.refresh();
  await flush();

  assert.equal(api.requests.length, 1, "the folder arriving asks the question");
  assert.equal(api.requests[0].projectRoot, "/project");
  assert.equal(action.element.hidden, false);
  assert.equal(action.element.dataset.mode, "run");
});

test("returning to an already-answered tab does not hide Run again", async () => {
  // Every answer is kept, not just the last one. Re-probing on each tab switch
  // would hide the control for as long as the probe takes, which reads as the
  // button flickering away.
  const api = resolvingApi({ available: true });
  const { action, editor } = setup({ file: fileNode(), api });
  await flush();
  assert.equal(api.requests.length, 1);

  editor.tabManager.activeFile = fileNode({
    id: 2,
    name: "app.js",
    path: "/project/app.js",
    language: "javascript",
  });
  action.refresh();
  await flush();
  assert.equal(api.requests.length, 2);

  // Back to the first tab: answered already, so no third probe and no gap.
  editor.tabManager.activeFile = fileNode();
  action.refresh();

  assert.equal(api.requests.length, 2, "the answer was reused");
  assert.equal(action.element.hidden, false);
  assert.equal(action.element.dataset.mode, "run");
});

test("focusing another tab repaints the control without an open or close event", async () => {
  // Restoring a workspace focuses a tab directly. No ON_OPEN_FILE fires, so the
  // control has to follow the active-tab notification instead.
  const api = resolvingApi({ available: true });
  const { action, editor, document } = setup({ file: fileNode(), api });
  const strip = new FakeElement("div");
  strip.className = "file-manager";
  const parent = new FakeElement("div");
  parent.append(strip);
  document.querySelector = (selector) => (selector === ".file-manager" ? strip : null);
  editor.tabManager.onActiveTabChange = (listener) => {
    editor.tabManager.listener = listener;
    return () => { editor.tabManager.listener = null; };
  };

  assert.equal(action.mount(), true);
  await flush();
  assert.equal(action.element.hidden, false);

  editor.tabManager.activeFile = fileNode({ name: "a.ts", language: "typescript" });
  editor.tabManager.listener?.(editor.tabManager.activeFile);

  assert.equal(action.element.hidden, true, "the control followed the new tab");
});

test("mount subscribes to active-tab changes only once", () => {
  const document = createDocument();
  const parent = new FakeElement("div");
  const strip = new FakeElement("div");
  strip.className = "file-manager";
  parent.append(strip);
  document.querySelector = (selector) => (selector === ".file-manager" ? strip : null);

  const RunAction = loadGlobals(
    ["src/js/run/RunController.js", "src/js/run/RunPanel.js", "src/js/run/RunAction.js"],
    "RunAction",
    { document, window: {} },
  );
  let subscriptions = 0;
  const action = new RunAction({
    tabManager: {
      activeFile: fileNode(),
      onActiveTabChange() {
        subscriptions += 1;
        return () => {};
      },
    },
  });

  action.mount();
  action.mount();

  assert.equal(subscriptions, 1);
});
