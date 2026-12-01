const test = require("node:test");
const assert = require("node:assert/strict");

const { loadGlobal } = require("./helpers/runtime");
const { loadMain } = require("./helpers/main-runtime");

test("dead keys are not treated as shortcut keys", () => {
  const resolveKey = loadGlobal(
    "src/config/Application.js",
    "CONFIG_KEYBINDING_EVENT_KEY",
  );

  // A dead key must be left to the browser, which composes it through the
  // hidden textarea. No character is reconstructed from event.code here.
  assert.equal(
    resolveKey({ key: "Dead", code: "BracketLeft", shiftKey: false }),
    "",
  );
  assert.equal(
    resolveKey({ key: "Dead", code: "BracketLeft", shiftKey: true }),
    "",
  );
  assert.equal(resolveKey({ key: "^", code: "BracketLeft" }), "^");
  assert.equal(resolveKey({ key: "Dead", code: "Quote" }), "");
});

test("dead grave is not resolved to a shortcut key", () => {
  const resolveKey = loadGlobal(
    "src/config/Application.js",
    "CONFIG_KEYBINDING_EVENT_KEY",
  );

  // On international layouts the grave accent is a dead key. It must not be
  // turned into a backtick character: the browser composes it natively.
  assert.equal(resolveKey({ key: "Dead", code: "Backquote" }), "");
  assert.equal(resolveKey({ key: "`", code: "Backquote" }), "`");
});

test("macOS Option shortcuts resolve to the physical key, not the produced character", () => {
  const resolveKey = loadGlobal(
    "src/config/Application.js",
    "CONFIG_KEYBINDING_EVENT_KEY",
  );

  // macOS reports the character produced by Option+Shift, not the physical
  // key. Shortcuts are bound to the physical key.
  assert.equal(
    resolveKey({ key: "ƒ", code: "KeyF", altKey: true, shiftKey: true }),
    "f",
  );
  assert.equal(
    resolveKey({ key: "", code: "ArrowUp", altKey: true, shiftKey: true }),
    "ArrowUp",
  );
  assert.equal(
    resolveKey({ key: "‡", code: "ArrowRight", altKey: true, shiftKey: true }),
    "ArrowRight",
  );
  assert.equal(
    resolveKey({ key: "", code: "ArrowDown", altKey: true, shiftKey: true }),
    "ArrowDown",
  );

  // AltGraph is Ctrl+Alt on European layouts: event.key is the character to
  // type and must be preserved.
  assert.equal(
    resolveKey({ key: "#", code: "Digit3", altKey: true, ctrlKey: true }),
    "#",
  );

  // Without Alt, nothing changes.
  assert.equal(resolveKey({ key: "F", code: "KeyF" }), "F");
  assert.equal(
    resolveKey({ key: "Dead", code: "BracketLeft", shiftKey: true }),
    "",
  );
});

test("renderer remains the shortcut owner before and after Settings capture", () => {
  const ignoredStates = [];
  const { Window } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  });
  const window = new Window({});
  window.window = {
    webContents: {
      setIgnoreMenuShortcuts: (ignored) => ignoredStates.push(ignored),
    },
  };

  assert.equal(window.setMenuShortcutsIgnored(true), true);
  assert.equal(window.setMenuShortcutsIgnored(true), true);
  assert.deepEqual(ignoredStates, [true, true]);
  assert.equal(window.setMenuShortcutsIgnored("true"), false);
});
