const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobals } = require("./helpers/runtime");

/**
 * A DOM small enough to reason about but faithful enough to catch real bugs:
 * text nodes track their own data, so an append that rewrites the whole log
 * instead of appending would show up as a wrong string here.
 */
class FakeText {
  constructor(data) {
    this.data = String(data);
    this.parent = null;
  }
  appendData(text) {
    this.data += String(text);
  }
}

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
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.tabIndex = 0;
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
      remove: (...names) => names.forEach((name) => this._classes.delete(name)),
      contains: (name) => this._classes.has(name),
      toggle: (name, on) => (on ? this._classes.add(name) : this._classes.delete(name)),
    };
  }

  /**
   * textContent behaves as it does in a browser: setting it replaces the
   * children with a single text node, so renderedText sees it.
   */
  get textContent() {
    return this._text;
  }
  set textContent(value) {
    this._text = String(value);
    this.children = this._text ? [new FakeText(this._text)] : [];
  }

  get className() {
    return [...this._classes].join(" ");
  }
  set className(value) {
    this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === "object") node.parent = this;
      this.children.push(node);
    }
  }
  appendChild(node) {
    this.append(node);
    return node;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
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
  focus() {
    this.document.activeElement = this;
  }
  click() {
    for (const listener of [...(this.listeners.get("click") || [])]) listener({ target: this });
  }

  /** Only the empty-state lookup is used by the view, but it must recurse. */
  querySelector(selector) {
    if (selector !== ".run-panel-empty") return null;
    const className = "run-panel-empty";
    const walk = (node) => {
      for (const child of node.children) {
        if (!(child instanceof FakeElement)) continue;
        if (child.classList.contains(className)) return child;
        const deeper = walk(child);
        if (deeper) return deeper;
      }
      return null;
    };
    return walk(this);
  }

  /** Flattened text, which is what the user actually reads. */
  get renderedText() {
    return this.children
      .map((child) => {
        if (child instanceof FakeText) return child.data;
        if (child instanceof FakeElement) return child.renderedText;
        return "";
      })
      .join("");
  }
}

function createDocument() {
  const document = { activeElement: null };
  document.createElement = (tagName) => {
    const element = new FakeElement(tagName);
    element.document = document;
    return element;
  };
  document.createTextNode = (data) => {
    const node = new FakeText(data);
    node.document = document;
    return node;
  };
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

function setup({ file, root = "/project", api = {} } = {}) {
  const document = createDocument();
  const globals = loadGlobals(
    ["src/js/core/Path.js", "src/js/run/RunController.js", "src/js/run/RunPanel.js"],
    "RunPanel",
    { document, window: {}, crypto: require("node:crypto") },
  );
  const tabs = file ? [file] : [];
  let activeFile = file;
  const editor = {
    api,
    fileExplorer: { rootPath: root },
    tabManager: {
      tabs,
      get activeFile() { return activeFile; },
      set activeFile(next) {
        activeFile = next;
        if (next && !tabs.includes(next)) tabs.push(next);
      },
    },
    openVersionManager() {
      editor.versionManagerOpened = (editor.versionManagerOpened || 0) + 1;
    },
  };
  return { editor, RunPanel: globals, document };
}

/** Drive the panel through a full run using a controllable fake API. */
function harness(options = {}) {
  const calls = [];
  let emit = null;
  const api = {
    onRunEvent(callback) {
      emit = callback;
      return () => { emit = null; };
    },
    async startRun(request) {
      calls.push(["start", request]);
      return { ok: true, runId: "run-1" };
    },
    async stopRun(runId) {
      calls.push(["stop", runId]);
      return true;
    },
    ...options.api,
  };
  const { editor, RunPanel } = setup({ ...options, api });
  const panel = new RunPanel(editor);
  return {
    panel,
    editor,
    calls,
    send: (event) => emit?.(event),
    get emitting() { return Boolean(emit); },
  };
}

// ---- target eligibility ---------------------------------------------------

test("a saved Python file is runnable with the python-script strategy", () => {
  const { RunPanel } = setup();
  const target = RunPanel.describeRunTarget(fileNode());
  assert.equal(target.runnable, true);
  assert.equal(target.strategy, "python-script");
  assert.equal(target.label, "Python");
});

test("JavaScript maps to node-script", () => {
  const { RunPanel } = setup();
  for (const name of ["a.js", "a.mjs", "a.cjs"]) {
    const target = RunPanel.describeRunTarget(
      fileNode({ name, language: "javascript" }),
    );
    assert.equal(target.runnable, true, name);
    assert.equal(target.strategy, "node-script");
  }
});

test("TypeScript is refused with an explanation, not offered", () => {
  const { RunPanel } = setup();
  const target = RunPanel.describeRunTarget(
    fileNode({ name: "a.ts", language: "typescript" }),
  );
  assert.equal(target.runnable, false);
  assert.match(target.reason, /build step/);
});

test("an unsaved file explains why it cannot run", () => {
  const { RunPanel } = setup();
  const target = RunPanel.describeRunTarget(fileNode({ isSaved: false }));
  assert.equal(target.runnable, false);
  assert.match(target.reason, /Save the file/);
});

test("an unsupported language is refused with a readable reason", () => {
  const { RunPanel } = setup();
  const target = RunPanel.describeRunTarget(fileNode({ name: "a.rb", language: "ruby" }));
  assert.equal(target.runnable, false);
  assert.match(target.reason, /not supported/);
});

test("a language whose extension does not match is refused", () => {
  const { RunPanel } = setup();
  const target = RunPanel.describeRunTarget(fileNode({ name: "notes.txt", language: "python" }));
  assert.equal(target.runnable, false);
  assert.match(target.reason, /\.py/);
});

test("no open file is refused", () => {
  const { RunPanel } = setup();
  assert.equal(RunPanel.describeRunTarget(null).runnable, false);
});

// ---- running --------------------------------------------------------------

test("running sends a path and a strategy, never a command line", async () => {
  const h = harness({ file: fileNode() });
  const result = await h.panel.run();

  assert.equal(result.success, true);
  assert.equal(h.calls.length, 1);
  const [kind, request] = h.calls[0];
  assert.equal(kind, "start");
  assert.equal(request.strategy, "python-script");
  assert.equal(request.target, "/project/main.py");
  assert.equal(request.projectRoot, "/project");
  assert.equal(request.workspaceRoot, "/project");
  // Nothing executable crosses the boundary. An empty argument list is the
  // default run: the supervisor adds the script path itself.
  assert.equal(request.command, undefined);
  assert.equal(request.args.length, 0);
  assert.equal(request.executable, undefined);
  assert.equal(request.mode, "panel");
});

test("output streams in as events, not as one final blob", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();

  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "one\n" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "two\n" });

  assert.equal(h.panel.controller.state, "running");
  assert.match(h.panel.log.renderedText, /one/);
  assert.match(h.panel.log.renderedText, /two/);
});

test("stdout and stderr are visually distinct entries", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "ok\n" });
  h.send({ type: "output", runId: "run-1", stream: "stderr", text: "bad\n" });

  const kinds = h.panel.controller.entries.map((entry) => entry.kind);
  assert.equal(kinds.length, 2);
  assert.equal(kinds[0], "stdout");
  assert.equal(kinds[1], "stderr");
  const lines = h.panel.log.children.filter(
    (child) => child instanceof FakeElement && child.classList.contains("run-panel-line"),
  );
  assert.equal(lines.length, 2);
  assert.ok(lines[0].classList.contains("run-panel-line-stdout"));
  assert.ok(lines[1].classList.contains("run-panel-line-stderr"));
});

test("streamed output is appended, never duplicated", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  // One entry, grown three times. A render that rewrote the entry instead of
  // appending the delta would show "aaabbbccc" here.
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "aaa" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "bbb" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "ccc" });

  assert.equal(h.panel.controller.entries.length, 1);
  assert.equal(h.panel.log.renderedText, "aaabbbccc");
});

test("a system message is marked as NCE talking, not the program", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "system", runId: "run-1", text: "Runtime resolved." });
  const entry = h.panel.controller.entries[0];
  assert.equal(entry.kind, "system");
});

test("the runtime version is shown once the main process reports it", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({
    type: "runtime",
    runId: "run-1",
    executable: "/project/.venv/bin/python",
    version: "3.12.1",
    source: "project-venv",
  });
  assert.equal(h.panel.infoRuntime.textContent, "3.12.1");
});

// The header states the version and nothing else. The runtime's name is
// already the language label beside it, and where it was found is how NCE
// resolved it, not something the reader asked to see.
test("the runtime line is the version alone, with no name and no source", async () => {
  const fromVenv = harness({ file: fileNode() });
  await fromVenv.panel.run();
  fromVenv.send({
    type: "runtime",
    runId: "run-1",
    executable: "/project/.venv/bin/python",
    version: "3.12.1",
    source: "project-venv",
  });
  assert.equal(fromVenv.panel.infoRuntime.textContent, "3.12.1");
  // The name is not lost, it moved to the tooltip.
  assert.equal(fromVenv.panel.infoRuntime.title, "python 3.12.1");
  assert.doesNotMatch(fromVenv.panel.infoRuntime.textContent, /python/);
  assert.doesNotMatch(fromVenv.panel.infoRuntime.textContent, /\s·\s/);
  assert.doesNotMatch(fromVenv.panel.infoRuntime.textContent, /project venv/);
  assert.doesNotMatch(fromVenv.panel.infoRuntime.title, /project venv|\(PATH\)/);

  const fromPath = harness({ file: fileNode() });
  await fromPath.panel.run();
  fromPath.send({
    type: "runtime",
    runId: "run-1",
    executable: "python3",
    version: "3.11.4",
    source: "path",
  });
  assert.equal(fromPath.panel.infoRuntime.textContent, "3.11.4");
  assert.doesNotMatch(fromPath.panel.infoRuntime.textContent, /python|PATH/);
});

// A managed runtime resolves to an absolute path inside the app's own tools
// directory. Neither the path nor the executable name belongs in the header.
test("a managed runtime shows its version, not its name or its directory", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({
    type: "runtime",
    runId: "run-1",
    executable: "/Applications/NCE.app/Contents/Resources/internal-node/24.22.3/bin/node",
    version: "24.22.3",
    source: "managed",
  });
  assert.equal(h.panel.infoRuntime.textContent, "24.22.3");
  assert.doesNotMatch(h.panel.infoRuntime.textContent, /node|Applications|Resources|internal-node/);
  assert.equal(h.panel.infoRuntime.title, "node 24.22.3");
});

// Windows executables resolve with backslashes, which a naive split on "/"
// would leave whole in the tooltip.
test("a Windows runtime path is reduced to its executable name in the tooltip", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({
    type: "runtime",
    runId: "run-1",
    executable: "C:\\Users\\me\\AppData\\Local\\NCE\\tools\\python\\3.12.16\\python.exe",
    version: "3.12.16",
    source: "managed",
  });
  assert.equal(h.panel.infoRuntime.textContent, "3.12.16");
  assert.equal(h.panel.infoRuntime.title, "python.exe 3.12.16");
  assert.doesNotMatch(h.panel.infoRuntime.title, /Users|AppData|tools/);
});

test("a runtime with no version shows nothing and hides the slot", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "runtime", runId: "run-1", executable: "python", version: null, source: "path" });

  assert.equal(h.panel.infoRuntime.textContent, "");
  assert.equal(h.panel.infoRuntime.hidden, true);
});

test("a successful run reports the exit code and no state word", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({
    type: "exit",
    runId: "run-1",
    exitCode: 0,
    signal: null,
    durationMs: 120,
    cancelled: false,
    timedOut: false,
    truncated: false,
  });
  h.send({ type: "state", runId: "run-1", state: "success" });

  assert.match(h.panel.infoResult.textContent, /exit 0/);
  assert.match(h.panel.infoResult.textContent, /120 ms/);
  // The header carries no state word: the outcome is in the exit line.
  assert.equal(h.panel.element.querySelector?.(".run-panel-status"), null);
});

test("a non-zero exit reports the code", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({
    type: "exit",
    runId: "run-1",
    exitCode: 2,
    signal: null,
    durationMs: 40,
    cancelled: false,
    timedOut: false,
    truncated: false,
  });
  h.send({ type: "state", runId: "run-1", state: "error" });

  assert.match(h.panel.infoResult.textContent, /exit 2/);
  // A program that failed on its own gets no remedy button from NCE.
  assert.equal(h.panel.errorBlock.hidden, true);
});

test("a cancelled run is not reported as a failure", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "state", runId: "run-1", state: "stopping" });
  h.send({
    type: "exit",
    runId: "run-1",
    exitCode: null,
    signal: "SIGTERM",
    durationMs: 30,
    cancelled: true,
    timedOut: false,
    truncated: false,
  });
  h.send({ type: "state", runId: "run-1", state: "cancelled" });

  assert.equal(h.panel.controller.state, "cancelled");
  assert.equal(h.panel.element.dataset.state, "cancelled");
  assert.equal(h.panel.errorBlock.hidden, true);
});

// ---- Stop -----------------------------------------------------------------

test("the panel has no header of its own: stopping is the bottom panel's kill", () => {
  const h = harness({ file: fileNode() });
  // The Stop line is gone. The kill button in the bottom panel header is the
  // one control, so the panel must not carry a second copy of it.
  assert.equal(h.panel.element.querySelector?.(".run-panel-header"), null);
  assert.equal(h.panel.stopButton, undefined);
});

test("a state change repaints the bottom panel header controls", async () => {
  const h = harness({ file: fileNode() });
  let synced = 0;
  h.editor.bottomPanelManager = { syncControls: () => { synced += 1; } };

  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });

  // Once for the run and once for the state: the kill button only exists while
  // a run is live, so the header cannot wait for the next panel switch.
  assert.ok(synced >= 2, `expected the header to be synced, saw ${synced}`);
});

test("Stop targets the run id the main process assigned", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });

  const stopped = await h.panel.stop();
  assert.equal(stopped, true);
  assert.deepEqual(h.calls.at(-1), ["stop", "run-1"]);
});

test("Stop is not offered once the run has ended", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "success" });
  assert.equal(await h.panel.stop(), false);
});

test("a second run is refused while one is live", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  const second = await h.panel.run();
  assert.equal(second.code, "ALREADY_RUNNING");
  assert.equal(h.calls.length, 1);
});

test("a rapid double click starts exactly one process", async () => {
  const h = harness({ file: fileNode() });
  const first = h.panel.run();
  const second = h.panel.run();
  const [a, b] = await Promise.all([first, second]);
  const starts = h.calls.filter(([kind]) => kind === "start");
  assert.equal(starts.length, 1);
  assert.ok(a.success || b.success);
  assert.ok(a.code === "ALREADY_RUNNING" || b.code === "ALREADY_RUNNING");
});

// ---- Clear ----------------------------------------------------------------

test("Clear empties the log without stopping the process", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "before\n" });

  // The button lives in the bottom panel header now, so the panel exposes the
  // action it calls rather than owning the control.
  h.panel.onClear();

  assert.equal(h.panel.controller.entries.length, 0);
  assert.equal(h.panel.controller.state, "running");
  // No stop was issued.
  assert.equal(h.calls.filter(([kind]) => kind === "stop").length, 0);
});

test("output keeps arriving after Clear", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "before\n" });
  h.panel.onClear();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "after\n" });

  assert.match(h.panel.log.renderedText, /after/);
  assert.doesNotMatch(h.panel.log.renderedText, /before/);
});

// ---- The facts line -------------------------------------------------------

// The line naming the file, its language and its runtime describes a run. It
// has no business being on screen before one has happened.

test("the facts line is hidden before any run", () => {
  const h = harness({ file: fileNode() });

  assert.equal(h.panel.info.hidden, true);
  assert.equal(h.panel.infoFile.textContent, "");
});

test("the facts line appears once a run starts", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();

  assert.equal(h.panel.info.hidden, false);
  assert.equal(h.panel.infoFile.textContent, "main.py");
  assert.equal(h.panel.infoLanguage.textContent, "Python");
});

test("Clear hides the facts line again", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "before\n" });
  assert.equal(h.panel.info.hidden, false);

  h.panel.onClear();

  assert.equal(h.panel.info.hidden, true);
  assert.equal(h.panel.infoFile.textContent, "");
  assert.equal(h.panel.infoResult.textContent, "");
});

// A cleared log is empty because the user emptied it, not because the program
// printed nothing. It goes back to the prompt instead of reporting a result.

test("Clear goes back to the prompt, not to a no-output message", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "before\n" });

  h.panel.onClear();

  assert.match(h.panel.empty.textContent, /Press Run to execute main\.py/);
  assert.doesNotMatch(h.panel.empty.textContent, /No output/);
});

test("Clear on a finished run also goes back to the prompt", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "success" });
  h.send({ type: "exit", runId: "run-1", exitCode: 0, durationMs: 30 });

  h.panel.onClear();

  assert.match(h.panel.empty.textContent, /Press Run to execute main\.py/);
  assert.doesNotMatch(h.panel.empty.textContent, /No output/);
});

test("Clear on an unrunnable file explains that file, not a missing output", async () => {
  const h = harness({
    file: fileNode({ id: 4, name: "notes.md", path: "/project/notes.md", language: "markdown" }),
  });

  h.panel.onClear();

  assert.match(h.panel.empty.textContent, /markdown/);
  assert.doesNotMatch(h.panel.empty.textContent, /No output/);
});

test("a run that prints nothing after a Clear still reports no output", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "before\n" });
  h.panel.onClear();
  h.send({ type: "state", runId: "run-1", state: "success" });

  // A second run resets the cleared state, so its silence is a result again.
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "success" });

  assert.match(h.panel.empty.textContent, /No output/);
  assert.doesNotMatch(h.panel.empty.textContent, /Press Run to execute/);
});

test("Clear forgets the run it described, not just its text", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "runtime", runId: "run-1", executable: "python", version: "3.12.1", source: "project-venv" });
  h.send({ type: "state", runId: "run-1", state: "success" });
  h.send({ type: "exit", runId: "run-1", exitCode: 0, durationMs: 120 });

  h.panel.onClear();

  assert.equal(h.panel.controller.target, null);
  assert.equal(h.panel.controller.runtime, null);
  assert.equal(h.panel.controller.exit, null);
  assert.equal(h.panel.infoRuntime.textContent, "");
});

test("the panel header no longer repeats the panel name", () => {
  const h = harness({ file: fileNode() });
  assert.equal(h.panel.element.querySelector?.(".run-panel-title"), null);
});

// ---- Errors ---------------------------------------------------------------

test("a missing runtime offers the Version Manager, and it opens", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({
    type: "error",
    runId: "run-1",
    code: "RUNTIME_UNAVAILABLE",
    title: "Cannot run main.py",
    message: "Python was not found on this machine.",
  });
  h.send({ type: "state", runId: "run-1", state: "error" });

  assert.equal(h.panel.errorBlock.hidden, false);
  assert.equal(h.panel.errorTitle.textContent, "Cannot run main.py");
  assert.match(h.panel.errorMessage.textContent, /not found on this machine/);

  const action = h.panel.errorActions.children[0];
  assert.equal(action.textContent, "Open Version Manager");
  action.click();
  assert.equal(h.editor.versionManagerOpened, 1);
});

test("an error with no remedy shows no button", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({
    type: "error",
    runId: "run-1",
    code: "SPAWN_FAILED",
    title: "Cannot start the program",
    message: "EACCES: permission denied",
  });
  h.send({ type: "state", runId: "run-1", state: "error" });
  assert.equal(h.panel.errorActions.children.length, 0);
});

test("a refused start is reported in the panel, not swallowed", async () => {
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        return {
          ok: false,
          error: { code: "RUNTIME_UNAVAILABLE", message: "Cannot run main.py\u0000Python was not found." },
        };
      },
    },
  });
  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(result.code, "RUNTIME_UNAVAILABLE");
  assert.equal(h.panel.controller.state, "error");
  assert.equal(h.panel.errorTitle.textContent, "Cannot run main.py");
  assert.match(h.panel.errorMessage.textContent, /Python was not found/);
});

test("a runner exception becomes a readable failure", async () => {
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        throw new Error("ipc exploded");
      },
    },
  });
  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.match(h.panel.errorMessage.textContent, /ipc exploded/);
});

// ---- Files ----------------------------------------------------------------

test("an unsaved file is offered the save prompt before it runs", async () => {
  let saved = 0;
  const choices = [];
  const file = fileNode({ isSaved: false });
  const h = harness({
    file,
    api: {
      async startRun(request) {
        h.calls.push(["start", request]);
        return { ok: true, runId: "run-1" };
      },
    },
  });
  h.editor.savePopupManager = {
    async confirmClose(id) {
      choices.push(id);
      return "save";
    },
  };
  h.editor.tabManager.saveFileOnce = async (target) => {
    saved += 1;
    target.isSaved = true;
    return true;
  };

  const result = await h.panel.run();
  assert.deepEqual(choices, [file.id], "the prompt is shown for the active file");
  assert.equal(saved, 1);
  assert.equal(result.success, true);
  assert.equal(h.calls.length, 1, "the file runs after saving");
});

test("Don't Save runs the file as it is on disk", async () => {
  let saved = 0;
  const file = fileNode({ isSaved: false });
  const h = harness({
    file,
    api: {
      async startRun(request) {
        h.calls.push(["start", request]);
        return { ok: true, runId: "run-1" };
      },
    },
  });
  h.editor.savePopupManager = { confirmClose: async () => "dontSave" };
  h.editor.tabManager.saveFileOnce = async () => {
    saved += 1;
    return true;
  };

  const result = await h.panel.run();
  assert.equal(saved, 0, "nothing is written to disk");
  assert.equal(result.success, true);
  assert.equal(h.calls.length, 1, "the file still runs");
});

test("Cancel does not run the file", async () => {
  const file = fileNode({ isSaved: false });
  const h = harness({ file });
  h.editor.savePopupManager = { confirmClose: async () => "cancel" };
  h.editor.tabManager.saveFileOnce = async () => true;

  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(result.code, "CANCELLED");
  assert.equal(h.calls.length, 0, "no process is started");
});

test("a saved file is never prompted", async () => {
  let prompted = 0;
  const h = harness({ file: fileNode() });
  h.editor.savePopupManager = {
    async confirmClose() {
      prompted += 1;
      return "cancel";
    },
  };

  const result = await h.panel.run();
  assert.equal(prompted, 0);
  assert.equal(result.success, true);
});

test("a save that fails after choosing Save does not run the file", async () => {
  const h = harness({ file: fileNode({ isSaved: false }) });
  h.editor.savePopupManager = { confirmClose: async () => "save" };
  h.editor.tabManager.saveFileOnce = async () => false;

  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(h.calls.length, 0);
});

test("a file that was never saved is not run even after Don't Save", async () => {
  const h = harness({ file: fileNode({ isSaved: false, path: "" }) });
  h.editor.savePopupManager = { confirmClose: async () => "dontSave" };

  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(result.code, "NOT_RUNNABLE", "a file with no path cannot be run");
  assert.equal(h.calls.length, 0, "there is no path on disk to execute");
});

test("without the prompt an unsaved file is not run", async () => {
  const h = harness({ file: fileNode({ isSaved: false }) });

  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(result.code, "CANCELLED");
  assert.equal(h.calls.length, 0);
});

test("an unrunnable file never reaches the main process", async () => {
  const h = harness({ file: fileNode({ isSaved: false }) });
  h.editor.tabManager.saveFileOnce = async () => false;
  const result = await h.panel.run();
  assert.equal(result.success, false);
  assert.equal(h.calls.length, 0);
});

test("running without an open folder is refused before the request", async () => {
  const h = harness({ file: fileNode(), root: "" });
  const result = await h.panel.run();
  assert.equal(result.code, "NO_WORKSPACE");
  assert.equal(h.calls.length, 0);
});

test("a tab switch during a run does not disturb it", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "still here\n" });

  // The user opens another file.
  h.editor.tabManager.activeFile = fileNode({ id: 2, name: "other.js", language: "javascript" });

  assert.equal(h.panel.controller.state, "running");
  assert.equal(h.panel.controller.target.name, "main.py");
  assert.match(h.panel.log.renderedText, /still here/);
});

// ---- Scrolling ------------------------------------------------------------

test("the view follows new output while the user is at the bottom", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.panel.log.scrollHeight = 500;
  h.panel.log.clientHeight = 200;
  h.panel.log.scrollTop = 300;

  h.panel.syncFollow();
  assert.equal(h.panel.following, true);
  assert.equal(h.panel.jumpButton.hidden, true);
});

test("the view stops following when the user scrolls up, and offers a way back", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.panel.log.scrollHeight = 500;
  h.panel.log.clientHeight = 200;
  h.panel.log.scrollTop = 0;

  h.panel.syncFollow();
  assert.equal(h.panel.following, false);
  assert.equal(h.panel.jumpButton.hidden, false);

  h.panel.jumpButton.click();
  assert.equal(h.panel.following, true);
});

// ---- Empty state ----------------------------------------------------------

test("an idle panel says what it would run", () => {
  const { editor, RunPanel } = setup({ file: fileNode() });
  const panel = new RunPanel(editor);
  assert.match(panel.empty.textContent, /Press Run to execute main\.py/);
});

test("an idle panel explains an unrunnable file", () => {
  const { editor, RunPanel } = setup({ file: fileNode({ language: "ruby", name: "a.rb" }) });
  const panel = new RunPanel(editor);
  assert.match(panel.empty.textContent, /not supported/);
});

test("a run with no output still says so", async () => {
  const h = harness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "success" });
  assert.match(h.panel.empty.textContent, /No output/);
});

// ---- the editor's Run control follows this panel --------------------------

/**
 * The Output panel's header has its own Run button, and it talks to the main
 * process directly. The tab-strip control reads the ExecutionManager, so the
 * panel has to tell it. Without that the two controls disagree: this panel
 * shows Stop while the tab strip still offers Run.
 */
function executionManagerStub() {
  const calls = [];
  return {
    calls,
    claim(path, options) { calls.push(["claim", path, options]); },
    adoptRunId(path, runId) { calls.push(["adoptRunId", path, runId]); },
    markRunning(path) { calls.push(["markRunning", path]); },
    markStopping(path) { calls.push(["markStopping", path]); },
    fail(path, error) { calls.push(["fail", path, error]); },
  };
}

test("a run started from the Output header reaches the tab-strip control", async () => {
  const h = harness({ file: fileNode() });
  const manager = executionManagerStub();
  h.editor.executionManager = manager;

  await h.panel.run();

  assert.deepEqual(manager.calls[0].slice(0, 2), ["claim", "/project/main.py"]);
  assert.deepEqual(manager.calls[1], ["adoptRunId", "/project/main.py", "run-1"]);
  assert.deepEqual(manager.calls[2], ["markRunning", "/project/main.py"]);
});

test("the claim happens before the run is prepared, so both controls turn together", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        await gate;
        return { ok: true, runId: "run-1" };
      },
    },
  });
  const manager = executionManagerStub();
  h.editor.executionManager = manager;

  const running = h.panel.run();
  // The process is not up yet, but the tab strip must already say Starting.
  assert.deepEqual(manager.calls[0].slice(0, 2), ["claim", "/project/main.py"]);
  assert.equal(manager.calls.some(([name]) => name === "adoptRunId"), false);

  release();
  await running;
  assert.equal(manager.calls.some(([name]) => name === "adoptRunId"), true);
});

test("a run the main process refuses is reported to the tab-strip control", async () => {
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        return { ok: false, error: { code: "SPAWN_FAILED", message: "no interpreter" } };
      },
    },
  });
  const manager = executionManagerStub();
  h.editor.executionManager = manager;

  await h.panel.run();

  // A refused run must not leave the tab strip on Starting forever.
  const failure = manager.calls.find(([name]) => name === "fail");
  assert.ok(failure, "the refusal was reported");
  assert.equal(failure[2].code, "SPAWN_FAILED");
});

test("stopping from the Output header turns the tab-strip control to Stopping", async () => {
  const h = harness({ file: fileNode() });
  const manager = executionManagerStub();
  h.editor.executionManager = manager;

  await h.panel.run();
  manager.calls.length = 0;
  await h.panel.stop();

  assert.deepEqual(manager.calls[0], ["markStopping", "/project/main.py"]);
});

// ---- events that arrive before the run id is known -------------------------

/**
 * The main process starts emitting before startRun() resolves, so the first
 * events (the runtime, the first output) can land while the controller still
 * has no id. They used to be dropped as belonging to an unknown run, which
 * lost the runtime line and made the control sit on Starting.
 */
test("an event that arrives before the run id is claimed is kept, not dropped", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        // Hold the start open so events can arrive first.
        await gate;
        return { ok: true, runId: "run-1" };
      },
    },
  });

  const running = h.panel.run();
  // The controller has no id yet, so these have no owner.
  h.send({ type: "runtime", runId: "run-1", executable: "/usr/bin/python3", version: "3.14.7", source: "PATH" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "bonjour\n" });
  assert.equal(h.panel.controller.runId, null, "the id is not known yet");

  release();
  await running;

  assert.equal(h.panel.controller.runId, "run-1");
  assert.match(h.panel.log.renderedText, /bonjour/, "the early output survived the claim");
  assert.equal(h.panel.controller.runtime?.version, "3.14.7", "the early runtime survived the claim");
});

test("held events are replayed in the order they arrived", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        await gate;
        return { ok: true, runId: "run-1" };
      },
    },
  });

  const running = h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "one\n" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "two\n" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "three\n" });
  release();
  await running;

  const text = h.panel.log.renderedText;
  assert.ok(
    text.indexOf("one") < text.indexOf("two") && text.indexOf("two") < text.indexOf("three"),
    `output was reordered: ${JSON.stringify(text)}`,
  );
});

test("a held event for another run is not replayed into this one", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        await gate;
        return { ok: true, runId: "run-1" };
      },
    },
  });

  const running = h.panel.run();
  h.send({ type: "output", runId: "run-other", stream: "stdout", text: "not mine\n" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "mine\n" });
  release();
  await running;

  assert.match(h.panel.log.renderedText, /mine/);
  assert.doesNotMatch(h.panel.log.renderedText, /not mine/);
});

test("a refused start does not leave held events to leak into the next run", async () => {
  const h = harness({
    file: fileNode(),
    api: {
      async startRun() {
        return { ok: false, error: { code: "SPAWN_FAILED", message: "no interpreter" } };
      },
    },
  });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "ghost\n" });
  await h.panel.run();

  // The next run adopts its own id; the stale event must not appear in it.
  const second = harness({ file: fileNode() });
  await second.panel.run();
  second.send({ type: "output", runId: "run-1", stream: "stdout", text: "fresh\n" });
  assert.doesNotMatch(second.panel.log.renderedText, /ghost/);
  assert.match(second.panel.log.renderedText, /fresh/);
});

test("a run that is never claimed stops being buffered instead of growing forever", async () => {
  const h = harness({ file: fileNode() });
  // A start that never resolves: nothing will ever claim these events.
  h.panel.controller.begin({ path: "/project/main.py" }, null);
  const cap = h.panel.constructor.MAX_HELD_EVENTS;
  assert.ok(cap > 0, "the cap must be a real number");

  for (let index = 0; index < cap + 50; index += 1)
    h.send({ type: "output", runId: "run-stuck", stream: "stdout", text: `line ${index}\n` });

  assert.equal(h.panel.unclaimedEvents.length, 0, "the overflow was released, not kept");
  assert.equal(h.panel.abandonedRunIds.has("run-stuck"), true);

  // Further events for an abandoned run are dropped rather than re-buffered.
  h.send({ type: "output", runId: "run-stuck", stream: "stdout", text: "late\n" });
  assert.equal(h.panel.unclaimedEvents.length, 0);
});

test("a healthy start is nowhere near the hold cap", async () => {
  const h = harness({ file: fileNode() });
  // The cap must not truncate a real start: a handful of early events is the
  // whole point of the buffer.
  const cap = h.panel.constructor.MAX_HELD_EVENTS;
  assert.ok(cap >= 100, `a cap of ${cap} is too tight for a real start`);
});

test("destroying the panel drops held events, which nothing could claim", async () => {
  const h = harness({ file: fileNode() });
  h.panel.controller.begin({ path: "/project/main.py" }, null);
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "held\n" });
  assert.equal(h.panel.unclaimedEvents.length, 1);

  h.panel.destroy();
  assert.equal(h.panel.unclaimedEvents.length, 0);
});

// ---- Switching files ------------------------------------------------------

// The log is shared by the files of the window: output already on screen stays
// there. The only thing that goes stale is the placeholder, which names a file.

/** A tab manager that can broadcast an active-file change, as the real one does. */
function tabManagerWith(file) {
  const listeners = new Set();
  const tabs = file ? [file] : [];
  return {
    tabs,
    activeFile: file,
    onActiveTabChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    switchTo(next) {
      this.activeFile = next;
      if (next && !tabs.includes(next)) tabs.push(next);
      for (const listener of [...listeners]) listener(next);
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

function switchHarness({ file, visible = true } = {}) {
  const tabManager = tabManagerWith(file);
  const calls = [];
  let emit = null;
  const api = {
    onRunEvent(callback) {
      emit = callback;
      return () => { emit = null; };
    },
    async startRun(request) {
      calls.push(["start", request]);
      return { ok: true, runId: "run-1" };
    },
  };
  const document = createDocument();
  const globals = loadGlobals(
    ["src/js/core/Path.js", "src/js/run/RunController.js", "src/js/run/RunPanel.js"],
    "RunPanel",
    { document, window: {} },
  );
  const editor = {
    api,
    fileExplorer: { rootPath: "/project" },
    tabManager,
    bottomPanelManager: { visible, activePanelId: "run" },
  };
  const panel = new globals(editor);
  return { panel, editor, tabManager, calls, send: (event) => emit?.(event) };
}

test("switching to a file that has never run refreshes the empty state", () => {
  const h = switchHarness({ file: fileNode() });
  assert.match(h.panel.empty.textContent, /Press Run to execute main\.py/);

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));

  // The line names the file, so leaving it is the bug: it would still say main.py.
  assert.match(h.panel.empty.textContent, /Press Run to execute other\.js/);
  assert.doesNotMatch(h.panel.empty.textContent, /main\.py/);
});

test("switching to a file that cannot run explains why, for that file", () => {
  const h = switchHarness({ file: fileNode() });
  h.tabManager.switchTo(
    fileNode({ id: 3, name: "notes.md", path: "/project/notes.md", language: "markdown" }),
  );

  assert.match(h.panel.empty.textContent, /markdown/);
  assert.doesNotMatch(h.panel.empty.textContent, /main\.py/);
});

test("switching files with no active file does not throw or keep the old name", () => {
  const h = switchHarness({ file: fileNode() });
  h.tabManager.switchTo(null);

  assert.match(h.panel.empty.textContent, /Open a file to run it/);
  assert.doesNotMatch(h.panel.empty.textContent, /main\.py/);
});

test("switching to a file whose run has finished leaves the output alone", async () => {
  const h = switchHarness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "from python\n" });
  h.send({ type: "state", runId: "run-1", state: "success" });
  h.send({ type: "exit", runId: "run-1", exitCode: 0, durationMs: 40 });

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));

  // The panel keeps the output the user was already reading during a tab switch.
  assert.match(h.panel.log.renderedText, /from python/);
  assert.equal(h.panel.empty.hidden, true);
});

test("a live run keeps its output when the user looks at another file", async () => {
  const h = switchHarness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "still here\n" });

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));

  assert.match(h.panel.log.renderedText, /still here/);
  // And the run itself was never touched.
  assert.equal(h.calls.filter(([kind]) => kind === "start").length, 1);
});

test("output that arrives while another file is shown is kept and drawn on return", async () => {
  const h = switchHarness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "python only\n" });

  // The run is not the visible file's, so it is not drawn over what is on screen.
  assert.doesNotMatch(h.panel.log.renderedText, /python only/);

  // Nothing was lost: coming back draws it.
  h.tabManager.switchTo(fileNode());
  assert.match(h.panel.log.renderedText, /python only/);
});

test("a file switch never clears output the user is reading", async () => {
  const h = switchHarness({ file: fileNode() });
  await h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "keep me\n" });
  h.send({ type: "state", runId: "run-1", state: "success" });
  const before = h.panel.log.renderedText;

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));
  h.tabManager.switchTo(fileNode({ id: 3, name: "notes.md", path: "/project/notes.md", language: "markdown" }));

  assert.equal(h.panel.log.renderedText, before);
  assert.equal(h.panel.entryNodes.size > 0, true);
});

test("a hidden Output panel is not repainted on a file switch", () => {
  const h = switchHarness({ file: fileNode(), visible: false });
  const before = h.panel.log.renderedText;

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));

  assert.equal(h.panel.log.renderedText, before);
});

test("another bottom panel showing means Output is not repainted", () => {
  const h = switchHarness({ file: fileNode() });
  h.editor.bottomPanelManager.activePanelId = "terminal";
  const before = h.panel.log.renderedText;

  h.tabManager.switchTo(fileNode({ id: 2, name: "other.js", path: "/project/other.js", language: "javascript" }));

  assert.equal(h.panel.log.renderedText, before);
});

test("the panel joins the tab strip's existing notification, and leaves it on destroy", () => {
  const h = switchHarness({ file: fileNode() });
  assert.equal(h.tabManager.listenerCount, 1);

  h.panel.destroy();
  assert.equal(h.tabManager.listenerCount, 0);
});

test("subscribing twice does not register the tab listener twice", () => {
  const h = switchHarness({ file: fileNode() });
  h.panel.subscribeActiveTab();
  h.panel.subscribeActiveTab();
  assert.equal(h.tabManager.listenerCount, 1);
});

// ---- Workspace switches ---------------------------------------------------

/** A panel over a fake API that can also stop runs. */
function workspaceHarness({ file = fileNode(), root = "/workspace-a" } = {}) {
  const calls = [];
  let emit = null;
  let enteredStart = null;
  let resolveStart = null;
  let defer = false;
  let startCounter = 0;
  const api = {
    onRunEvent(callback) {
      emit = callback;
      return () => { emit = null; };
    },
    startRun(request) {
      calls.push(["start", request]);
      // The id belongs to the start, whatever order the answers come in.
      const runId = `run-${++startCounter}`;
      if (defer) {
        // The real startRun reaches here before its promise resolves, so the
        // test can change the workspace while the start is in flight.
        return new Promise((resolve) => {
          resolveStart = resolve;
          if (enteredStart) enteredStart(runId);
        });
      }
      return Promise.resolve({ ok: true, runId });
    },
    stopRun(runId) {
      calls.push(["stop", runId]);
      return Promise.resolve(true);
    },
  };
  const { editor, RunPanel } = setup({ file, root, api });
  const panel = new RunPanel(editor);
  return {
    panel,
    editor,
    calls,
    send: (event) => emit?.(event),
    /** Make the next startRun stay pending until finishStart is called. */
    deferStart() {
      defer = true;
      let runId = null;
      let finish = null;
      const started = new Promise((resolve) => {
        enteredStart = (id) => {
          runId = id;
          resolve(id);
        };
      });
      finish = () => {
        defer = false;
        const resolve = resolveStart;
        resolveStart = null;
        enteredStart = null;
        if (resolve) resolve({ ok: true, runId });
      };
      return { started, finish };
    },
  };
}

test("a workspace switch clears the previous workspace's output and controllers", async () => {
  const h = workspaceHarness();
  h.panel.activateWorkspace("/workspace-a", "/workspace-a");
  await h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "hello from a\n" });
  h.send({ type: "state", runId: "run-1", state: "success" });
  h.send({ type: "exit", runId: "run-1", exitCode: 0, durationMs: 20 });
  assert.match(h.panel.log.renderedText, /hello from a/);
  assert.equal(h.panel.controllers.size, 1);
  assert.equal(h.panel.lastPath, "/project/main.py");

  assert.equal(h.panel.activateWorkspace("/workspace-b", "/workspace-b"), true);

  assert.equal(h.panel.controllers.size, 0, "no controller may survive the switch");
  assert.equal(h.panel.lastPath, "", "the remembered path names the old folder");
  assert.equal(h.panel.entryNodes.size, 0);
  assert.doesNotMatch(h.panel.log.renderedText, /hello from a/, "old output must not stay on screen");
});

test("a workspace switch stops a run that was still live in the previous workspace", async () => {
  const h = workspaceHarness();
  h.panel.activateWorkspace("/workspace-a", "/workspace-a");
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  assert.equal(h.panel.controllers.size, 1);

  h.panel.activateWorkspace("/workspace-b", "/workspace-b");

  assert.deepEqual(h.calls.filter(([kind]) => kind === "stop"), [["stop", "run-1"]]);
  assert.equal(h.panel.controllers.size, 0);
});

test("events from a forgotten run do not repaint the new workspace", async () => {
  const h = workspaceHarness();
  h.panel.activateWorkspace("/workspace-a", "/workspace-a");
  await h.panel.run();
  h.send({ type: "state", runId: "run-1", state: "running" });
  h.panel.activateWorkspace("/workspace-b", "/workspace-b");
  const before = h.panel.log.renderedText;

  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "late output\n" });

  assert.equal(h.panel.log.renderedText, before);
  assert.equal(h.panel.unclaimedEvents.length, 0, "a late event must not sit in the hold buffer");
  assert.equal(h.panel.controllers.size, 0);
});

test("activating the same workspace again keeps the current run", async () => {
  const h = workspaceHarness();
  h.panel.activateWorkspace("/workspace-a", "/workspace-a");
  await h.panel.run();
  h.send({ type: "output", runId: "run-1", stream: "stdout", text: "still here\n" });

  assert.equal(h.panel.activateWorkspace("/workspace-a", "/workspace-a"), false);

  assert.equal(h.panel.controllers.size, 1);
  assert.match(h.panel.log.renderedText, /still here/);
});

test("a run that finishes starting after the workspace changed is stopped, not shown", async () => {
  const h = workspaceHarness();
  h.panel.activateWorkspace("/workspace-a", "/workspace-a");
  // The start is still being prepared when the folder changes: the promise
  // has not resolved, so the run has no id yet and the reset cannot stop it.
  const { started, finish } = h.deferStart();
  const running = h.panel.run();
  // Wait until the main process has really been asked, so the switch happens
  // while the start is in flight rather than before it.
  const runId = await started;
  assert.equal(h.calls.filter(([kind]) => kind === "start").length, 1);
  h.panel.activateWorkspace("/workspace-b", "/workspace-b");
  finish();

  const result = await running;

  assert.equal(result.success, false);
  assert.equal(result.code, "WORKSPACE_CHANGED");
  // The process the late start got is stopped instead of running on with no
  // panel left to show its output.
  assert.deepEqual(h.calls.filter(([kind]) => kind === "stop"), [["stop", runId]]);
  assert.equal(h.panel.controllers.size, 0);
  // The empty state names the open file, which is correct in a fresh
  // workspace: what must not survive is the previous run's output.
  assert.doesNotMatch(h.panel.log.renderedText, /hello from a/);
});

// ---- Subscriptions --------------------------------------------------------

test("the panel subscribes once and unsubscribes on destroy", () => {
  let subscriptions = 0;
  let unsubscribed = 0;
  const { editor, RunPanel } = setup({
    file: fileNode(),
    api: {
      onRunEvent() {
        subscriptions += 1;
        return () => { unsubscribed += 1; };
      },
    },
  });
  const panel = new RunPanel(editor);
  panel.onOpen();
  panel.onActivate();
  assert.equal(subscriptions, 1);
  panel.destroy();
  assert.equal(unsubscribed, 1);
});

test("project and terminal launches resolve dirty workspace files and retain the captured file", async () => {
  const active = fileNode({ isSaved: false });
  const second = fileNode({ id: 2, name: "second.py", path: "/project/second.py", isSaved: false });
  const external = fileNode({ id: 3, name: "external.py", path: "/other/external.py", isSaved: false });
  const { editor, panel } = harness({ file: active });
  editor.tabManager.tabs.push(second, external);
  const { RunTasksUI, ExecutionManager } = loadGlobals(
    ["src/js/core/Path.js", "src/js/run/ExecutionManager.js", "src/js/run/RunTasksUI.js"],
    "({ RunTasksUI, ExecutionManager })", { window: {} },
  );
  editor.executionManager = new ExecutionManager(editor);
  editor.runPanel = panel;
  editor.bottomPanelManager = { openPanel: async () => true };
  const prompts = [];
  editor.savePopupManager = { async confirmClose(id) {
    prompts.push(id);
    editor.tabManager.activeFile = external;
    return id === active.id ? "save" : "dontSave";
  } };
  editor.tabManager.saveFileOnce = async (file) => { file.isSaved = true; return true; };
  const requests = [];
  panel.startTask = async ({ request }) => { requests.push(request); return { success: true }; };
  editor.runTerminalLauncher = { async launchProgram(request) {
    requests.push(request);
    return { success: true, sessionId: "pty-test" };
  } };
  const tasks = new RunTasksUI(editor);
  tasks.root = "/project";
  for (const mode of ["panel", "terminal"]) {
    editor.tabManager.activeFile = active;
    active.isSaved = false;
    assert.equal((await tasks.launch({ id: mode, name: "Task" }, { mode })).success, true);
    assert.equal(active.isSaved, true);
    assert.equal(second.isSaved, false);
  }
  assert.deepEqual(prompts, [1, 2, 1, 2]);
  assert.deepEqual(requests.map((request) => request.file), [active.path, active.path]);
});

test("workspace switches during saving prevent a build launch", async () => {
  const file = fileNode({ isSaved: false });
  const { editor, panel, calls } = harness({ file });
  editor.savePopupManager = { confirmClose: async () => "save" };
  editor.tabManager.saveFileOnce = async () => {
    editor.fileExplorer.rootPath = "/different";
    panel.activateWorkspace("different", "/different");
    file.isSaved = true;
    return true;
  };
  assert.equal((await panel.run({ action: "build-and-run" })).success, false);
  assert.deepEqual(calls, []);
});

test("Output keeps the original launch identity and build-only mode", async () => {
  const file = fileNode();
  const { editor, panel } = harness({ file });
  const ExecutionManager = loadGlobals(["src/js/run/ExecutionManager.js"], "ExecutionManager", { window: {} });
  editor.executionManager = new ExecutionManager(editor);
  const record = editor.executionManager.claim(file.path, { mode: "panel", args: [] });
  const launch = record.launchToken;
  await panel.run({ action: "build" });
  assert.equal(record.launchToken, launch);
  assert.equal(record.buildOnly, true);
  assert.equal(record.fileAction, "build");
  assert.equal(editor.executionManager.canRestart(record, "terminal"), false);
});
