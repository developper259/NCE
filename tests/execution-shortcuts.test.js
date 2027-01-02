const test = require("node:test");
const assert = require("node:assert");
const { loadGlobals } = require("./helpers/runtime");
const { createDocument, createWindow, fileNode } = require("./helpers/execution-dom");

/**
 * The Run shortcuts.
 *
 * One shortcut runs or stops depending on what the button would do, so the key
 * and the button can never disagree. The other two are explicit, and refuse
 * when the current state makes them meaningless.
 */

const SCRIPTS = [
  "src/js/run/RunController.js",
  "src/js/run/RunPanel.js",
  "src/js/run/RunAction.js",
  "src/js/run/ExecutionManager.js",
  "src/js/run/ExecutionMenu.js",
  "src/js/run/ExecutionButton.js",
];

function loadKeyBinding(editor) {
  const document = createDocument();
  const window = createWindow();
  // KeyBinding is a large class; only the three controls under test are
  // exercised, so the editor is a stub with just what they read.
  const KeyBinding = loadGlobals(
    [...SCRIPTS, "src/js/addon/KeyBinding.js"],
    "KeyBinding",
    { document, window },
  );
  return new KeyBinding(editor);
}

function makeEditor({ state = null, mode = "run" } = {}) {
  const calls = [];
  const button = {
    resolveMode() {
      return { mode };
    },
    isActionAvailable(action) {
      return action === "stop_run" && mode === "stop";
    },
    async runAction(id) {
      calls.push(id);
      return true;
    },
  };
  return {
    editor: {
      executionButton: button,
      tabManager: { activeFile: fileNode() },
      api: {},
    },
    calls,
  };
}

test("the run shortcut runs when the button would run", async () => {
  const { editor, calls } = makeEditor({ mode: "run" });
  const binding = loadKeyBinding(editor);

  await binding.control_run_file();
  assert.deepEqual(calls, ["run"]);
});

test("the run shortcut stops when the button would stop", async () => {
  const { editor, calls } = makeEditor({ mode: "stop" });
  const binding = loadKeyBinding(editor);

  await binding.control_run_file();
  assert.deepEqual(calls, ["stop"]);
});

test("the run shortcut does nothing while the file cannot run", async () => {
  const { editor, calls } = makeEditor({ mode: "hidden" });
  const binding = loadKeyBinding(editor);

  assert.equal(await binding.control_run_file(), false);
  assert.deepEqual(calls, []);
});

test("the stop shortcut only stops a live run", async () => {
  const live = makeEditor({ mode: "stop" });
  const liveBinding = loadKeyBinding(live.editor);
  await liveBinding.control_stop_run();
  assert.deepEqual(live.calls, ["stop"]);

  const idle = makeEditor({ mode: "run" });
  const idleBinding = loadKeyBinding(idle.editor);
  assert.equal(await idleBinding.control_stop_run(), false);
  assert.deepEqual(idle.calls, []);
});

test("the run-in-terminal shortcut only applies to an idle file", async () => {
  const idle = makeEditor({ mode: "run" });
  const idleBinding = loadKeyBinding(idle.editor);
  await idleBinding.control_run_in_terminal();
  assert.deepEqual(idle.calls, ["run-in-terminal"]);

  const live = makeEditor({ mode: "stop" });
  const liveBinding = loadKeyBinding(live.editor);
  assert.equal(await liveBinding.control_run_in_terminal(), false);
  assert.deepEqual(live.calls, []);
});

test("the shortcuts are registered and bound", () => {
  const { editor } = makeEditor();
  const binding = loadKeyBinding(editor);

  assert.equal(typeof binding.func.run_file, "function");
  assert.equal(typeof binding.func.stop_run, "function");
  assert.equal(typeof binding.func.run_in_terminal, "function");
});
