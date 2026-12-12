const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGlobal } = require("./helpers/runtime");
const normalizeKeybinding = loadGlobal(
  "src/config/Application.js",
  "CONFIG_KEYBINDING_NORMALIZE",
);

class Element {
  constructor() {
    this.parentElement = null;
    this.children = [];
    this.className = "";
    this.isConnected = true;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  contains(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current === this) return true;
    }
    return false;
  }

  closest(selector) {
    const candidates = String(selector).split(",").map((part) => part.trim());
    for (let current = this; current; current = current.parentElement) {
      for (const candidate of candidates) {
        if (candidate === "input" && current instanceof HTMLInputElement) return current;
        if (candidate === "textarea" && current instanceof HTMLTextAreaElement) return current;
        if (candidate === "select" && current instanceof HTMLSelectElement) return current;
        const contentEditableSelector = candidate === "[contenteditable='true']" ||
          candidate === "[contenteditable='']";
        if (contentEditableSelector && current.isContentEditable) return current;
        const classMatches = candidate.startsWith(".") &&
          String(current.className || "").split(/\s+/).includes(candidate.slice(1));
        if (classMatches) return current;
      }
    }
    return null;
  }
}
class HTMLElement extends Element {
  constructor() {
    super();
    this.isContentEditable = false;
  }
}
class HTMLInputElement extends HTMLElement {
  constructor(type = "text") {
    super();
    this.type = type;
    this.disabled = false;
    this.readOnly = false;
    this.value = "hello";
    this.selectionStart = 5;
    this.selectionEnd = 5;
    this.events = [];
    this.selectCalls = 0;
  }

  setRangeText(text, start, end) {
    if (!["text", "search", "password", "tel", "url"].includes(this.type)) {
      throw new Error(`setRangeText is unsupported for ${this.type}`);
    }
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + text.length;
  }

  select() {
    this.selectCalls += 1;
  }

  dispatchEvent(event) {
    this.events.push(event);
  }
}
class HTMLTextAreaElement extends HTMLElement {
  constructor() {
    super();
    this.type = "text";
    this.disabled = false;
    this.readOnly = false;
    this.value = "hello";
    this.selectionStart = 5;
    this.selectionEnd = 5;
    this.isConnected = true;
    this.events = [];
  }
  setRangeText(text, start, end) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + text.length;
  }
  dispatchEvent(event) {
    this.events.push(event);
  }
}
class HTMLSelectElement extends HTMLElement {}

function editorTextInput() {
  const input = new HTMLTextAreaElement();
  input.className = "native-text-input";
  return input;
}

function fixture(binding, options = {}, mappedShortcut = "Meta+p") {
  const calls = [];
  const document = {
    hasFocus: () => true,
    activeElement: options.activeElement || null,
    querySelector: () => null,
    execCommand: (...args) => {
      options.execCommandCalls?.push(args);
      return options.execCommandResult !== false;
    },
  };
  const KeyBindingManager = loadGlobal(
    "src/js/manager/KeyBindingManager.js",
    "KeyBindingManager",
    {
      Element,
      HTMLElement,
      HTMLInputElement,
      HTMLTextAreaElement,
      HTMLSelectElement,
      console: options.console || console,
      addEvent() {},
      document,
      navigator: options.clipboardUnavailable
        ? {}
        : { clipboard: { readText: async () => {
          if (options.clipboardFailure) throw new Error("denied");
          if (options.clipboardReadText) return options.clipboardReadText();
          return " world";
        } } },
      window: {
        api: { readClipboardText: options.readClipboardText },
        getSelection: () => options.selection || null,
      },
      Event: class {
        constructor(type, init) {
          this.type = type;
          Object.assign(this, init);
        }
      },
      CONFIG_KEYBINDING_EVENT_KEY: (event) => event.key,
      CONFIG_KEYBINDING_CONTAINSKEY: (key) => key === mappedShortcut,
      CONFIG_KEYBINDING_GET_KEY: () => binding,
      CONFIG_KEYBINDING_GET_ACTION: (action) => ({ action }),
      CONFIG_KEYBINDING_NORMALIZE: normalizeKeybinding,
      USERCONFIG_KEYBINDING: [{ ...binding, key: mappedShortcut }],
    },
  );
  const editor = {
    selected: false,
    tabManager: { activeFile: null, tabs: options.tabs },
    terminalPanel: options.terminalPanel || null,
    keyBinding: { exec(item) { calls.push(item.action); } },
    notificationManager: options.notificationManager,
  };
  return { manager: new KeyBindingManager(editor), calls, document };
}

function keyboardEvent(target = new HTMLInputElement(), overrides = {}) {
  return {
    target,
    key: "p",
    keyCode: 80,
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
      getModifierState: () => false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function selectionRange(initial) {
  const selection = {
    ...initial,
    rangeCount: 1,
    getRangeAt() {
      return {
        startContainer: selection.anchorNode,
        startOffset: selection.anchorOffset,
        endContainer: selection.focusNode,
        endOffset: selection.focusOffset,
      };
    },
  };
  return selection;
}

function terminalTarget() {
  const xterm = { classList: { contains: (name) => name === "xterm" } };
  return {
    closest(selector) {
      if (selector === ".terminal-panel, .bottom-panel-terminal-actions-slot")
        return this;
      if (selector === ".xterm") return xterm;
      return null;
    },
  };
}

test("global shortcuts work from an input when no file is open", () => {
  const { manager, calls } = fixture({ action: "quick_open", in_editor: false });
  const event = keyboardEvent();
  manager.onKey(event);
  assert.deepEqual(calls, ["quick_open"]);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
});

test("Save As shortcut dispatches from native inputs with each platform modifier", () => {
  for (const shortcut of [
    { key: "Meta+Shift+S", modifiers: { metaKey: true, shiftKey: true } },
    {
      key: "Ctrl+Shift+S",
      modifiers: { metaKey: false, ctrlKey: true, shiftKey: true },
    },
  ]) {
    const { manager, calls } = fixture(
      { action: "save_as", in_editor: false },
      {},
      shortcut.key,
    );
    const event = keyboardEvent(new HTMLInputElement(), {
      key: "S",
      ...shortcut.modifiers,
    });

    manager.onKey(event);

    assert.deepEqual(calls, ["save_as"]);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
  }
});

test("Ctrl+Tab shortcuts dispatch next and previous tab actions from native inputs", () => {
  for (const shortcut of [
    { key: "Ctrl+Tab", action: "next_tab", shiftKey: false },
    { key: "Ctrl+Shift+Tab", action: "previous_tab", shiftKey: true },
  ]) {
    const { manager, calls } = fixture(
      { action: shortcut.action, in_editor: false },
      {},
      shortcut.key,
    );
    const event = keyboardEvent(new HTMLInputElement(), {
      key: "Tab",
      keyCode: 9,
      ctrlKey: true,
      metaKey: false,
      shiftKey: shortcut.shiftKey,
    });

    manager.onKey(event);

    assert.deepEqual(calls, [shortcut.action]);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
  }
});

test("repeated global shortcuts are ignored while editor shortcuts remain repeatable", () => {
  const global = fixture({ action: "toggle_agent", in_editor: false });
  const repeatedGlobal = keyboardEvent();
  repeatedGlobal.repeat = true;
  global.manager.onKey(repeatedGlobal);
  assert.deepEqual(global.calls, []);

  const editor = fixture({ action: "editor_action", in_editor: true });
  editor.manager.editor.selected = true;
  const repeatedEditor = keyboardEvent(new HTMLElement());
  repeatedEditor.repeat = true;
  editor.manager.onKey(repeatedEditor);
  assert.equal(repeatedEditor.defaultPrevented, true);
  assert.deepEqual(editor.calls, ["editor_action"]);
});

test("repeated tab navigation shortcuts remain repeatable", () => {
  const navigation = fixture({ action: "next_tab", in_editor: false });
  const repeatedNavigation = keyboardEvent();
  repeatedNavigation.repeat = true;
  navigation.manager.onKey(repeatedNavigation);

  assert.equal(repeatedNavigation.defaultPrevented, true);
  assert.deepEqual(navigation.calls, ["next_tab"]);
});

test("named shortcut keys retain modifiers and modifier-only keys stay sane", () => {
  const { manager } = fixture({ action: "unused", in_editor: false });
  assert.equal(manager.getShortcutKey("Enter", { ctrlKey: true }), "Ctrl+Enter");
  assert.equal(manager.getShortcutKey("Tab", { shiftKey: true }), "Shift+Tab");
  assert.equal(manager.getShortcutKey("ArrowLeft", { ctrlKey: true }), "Ctrl+ArrowLeft");
  assert.equal(manager.getShortcutKey("Control", { ctrlKey: true }), "Control");
});

test("failed execCommand is not swallowed and clipboard IPC is the paste fallback", async () => {
  const copyInput = new HTMLTextAreaElement();
  const copyExecCalls = [];
  const copy = fixture(
    { action: "copy", in_editor: true },
    {
      activeElement: copyInput,
      execCommandResult: false,
      execCommandCalls: copyExecCalls,
    },
  );
  const copyEvent = keyboardEvent(copyInput);
  copy.manager.onKey(copyEvent);
  assert.deepEqual(copyExecCalls, [["copy"]]);
  assert.equal(copyEvent.defaultPrevented, false);

  const paste = fixture(
    { action: "paste", in_editor: true },
    { clipboardFailure: true, readClipboardText: async () => " fallback" },
  );
  const input = new HTMLTextAreaElement();
  paste.document.activeElement = input;
  paste.manager.onKey(keyboardEvent(input));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(input.value, "hello fallback");
});

test("native paste falls back to IPC when the browser clipboard API is unavailable", async () => {
  const input = new HTMLTextAreaElement();
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: input,
      clipboardUnavailable: true,
      readClipboardText: async () => " fallback",
    },
  );

  manager.executeNativeInputAction("paste", input);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello fallback");
  assert.equal(input.events.length, 1);
});

test("native paste reports a clipboard failure once without exposing clipboard text", async () => {
  const input = new HTMLTextAreaElement();
  const notifications = [];
  const logs = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: input,
      clipboardFailure: true,
      readClipboardText: async () => {
        throw new Error("ipc denied");
      },
      notificationManager: {
        error(...args) { notifications.push(args); },
      },
      console: { ...console, error(...args) { logs.push(args); } },
    },
  );

  manager.executeNativeInputAction("paste", input);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], "Échec du collage");
  assert.match(notifications[0][1], /presse-papiers/);
  assert.equal(notifications[0][2].source, "native-input-clipboard");
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "Native input paste failed:");
  assert.equal(logs[0][1].stage, "clipboard-read");
});

test("native menu actions execute through KeyBindingManager", () => {
  const executions = [];
  const { manager } = fixture({ action: "quick_open", in_editor: false });
  manager.editor.keyBinding.exec = (item, event) =>
    executions.push([item.action, event.shiftKey]);

  assert.equal(manager.executeAction("save", { shiftKey: true }), true);
  assert.deepEqual(executions, [["save", true]]);
});

test("native input editing shortcuts are handled without reaching the editor", () => {
  const input = new HTMLTextAreaElement();
  const { manager, calls } = fixture(
    { action: "copy", in_editor: true },
    { activeElement: input },
  );
  const event = keyboardEvent(input);
  manager.onKey(event);
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
});

test("printable shortcuts stay as text in native inputs and contenteditable controls", () => {
  const cases = [
    { key: " ", shortcut: "Space", shiftKey: false, altKey: false },
    { key: " ", shortcut: "Shift+Space", shiftKey: true, altKey: false },
    { key: " ", shortcut: "Alt+Space", shiftKey: false, altKey: true },
    { key: "a", shortcut: "a", shiftKey: false, altKey: false },
  ];

  for (const target of [new HTMLInputElement(), new HTMLTextAreaElement()]) {
    for (const item of cases) {
      const { manager, calls } = fixture(
        { action: "open_folder", in_editor: false },
        {},
        item.shortcut,
      );
      const event = keyboardEvent(target, {
        key: item.key,
        metaKey: false,
        ctrlKey: false,
        shiftKey: item.shiftKey,
        altKey: item.altKey,
      });

      manager.onKey(event);

      assert.deepEqual(calls, [], `${item.shortcut} remains text in a native input`);
      assert.equal(event.defaultPrevented, false);
      assert.equal(event.propagationStopped, false);
    }
  }

  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const { manager, calls } = fixture(
    { action: "open_folder", in_editor: false },
    {},
    "Space",
  );
  const event = keyboardEvent(editable, {
    key: " ",
    metaKey: false,
    ctrlKey: false,
  });
  manager.onKey(event);
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, false);
});

test("native controls preserve navigation keys while allowing configured function keys", () => {
  for (const [key, shortcut, shiftKey] of [
    ["ArrowUp", "Shift+ArrowUp", true],
    ["ArrowLeft", "ArrowLeft", false],
    ["Backspace", "Backspace", false],
    ["Delete", "Delete", false],
    ["Enter", "Enter", false],
    ["Tab", "Tab", false],
  ]) {
    const { manager, calls } = fixture(
      { action: "open_folder", in_editor: false },
      {},
      shortcut,
    );
    const event = keyboardEvent(new HTMLInputElement(), {
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey,
    });

    manager.onKey(event);

    assert.deepEqual(calls, [], `${shortcut} stays native in a text control`);
    assert.equal(event.defaultPrevented, false);
  }

  const functionKey = fixture(
    { action: "open_command", in_editor: false },
    {},
    "F5",
  );
  const event = keyboardEvent(new HTMLInputElement(), {
    key: "F5",
    metaKey: false,
    ctrlKey: false,
  });
  functionKey.manager.onKey(event);
  assert.deepEqual(functionKey.calls, ["open_command"]);
  assert.equal(event.defaultPrevented, true);
});

test("IME composition and AltGraph text are never dispatched as shortcuts", () => {
  const composing = fixture({ action: "open_folder", in_editor: false }, {}, "Meta+p");
  const composingEvent = keyboardEvent(new HTMLInputElement(), {
    key: "p",
    isComposing: true,
  });
  composing.manager.onKey(composingEvent);
  assert.deepEqual(composing.calls, []);
  assert.equal(composingEvent.defaultPrevented, false);

  const altGraph = fixture(
    { action: "open_folder", in_editor: false },
    {},
    "Ctrl+Alt+q",
  );
  const altGraphEvent = keyboardEvent(new HTMLInputElement(), {
    key: "q",
    metaKey: false,
    ctrlKey: true,
    altKey: true,
    getModifierState: (modifier) => modifier === "AltGraph",
  });
  altGraph.manager.onKey(altGraphEvent);
  assert.deepEqual(altGraph.calls, []);
  assert.equal(altGraphEvent.defaultPrevented, false);
});

test("AltGraph characters are left to the browser instead of being typed twice", () => {
  // AltGr text now reaches the document through the native input surface, so
  // the shortcut manager must neither run a binding nor write the character
  // itself. Writing here as well would insert it twice.
  for (const layout of [
    { name: "AZERTY", key: "#", getModifierState: (m) => m === "AltGraph" },
    { name: "no AltGraph reported", key: "#", getModifierState: () => false },
  ]) {
    const written = [];
    const { manager, calls } = fixture(
      { action: "unused", in_editor: true },
      {
        activeFile: {},
        writerController: { write: (text) => written.push(text) },
      },
      "Ctrl+Alt+3",
    );
    manager.editor.selected = true;
    const event = keyboardEvent(editorTextInput(), {
      key: layout.key,
      metaKey: false,
      ctrlKey: true,
      altKey: true,
      getModifierState: layout.getModifierState,
    });

    manager.onKey(event);

    assert.deepEqual(written, [], `${layout.name}: the browser owns the character`);
    assert.deepEqual(calls, [], `${layout.name}: # must not run a shortcut`);
    assert.equal(event.defaultPrevented, false, `${layout.name}: # must stay native`);
  }
});

test("macOS Option characters are left to the browser instead of being dropped", () => {
  // Option produces real characters and reports them in event.key. With no
  // matching shortcut they are text, and the native input surface inserts
  // them. The manager must not swallow the keystroke.
  for (const character of ["@", "£", "#", "\\", "€", "|", "{", "¬"]) {
    const written = [];
    const { manager, calls } = fixture(
      { action: "unused", in_editor: true },
      {
        activeFile: {},
        writerController: { write: (text) => written.push(text) },
      },
      "Alt+Unused",
    );
    manager.editor.selected = true;
    const event = keyboardEvent(editorTextInput(), {
      key: character,
      altKey: true,
      metaKey: false,
      ctrlKey: false,
    });

    manager.onKey(event);

    assert.deepEqual(written, [], `${JSON.stringify(character)} is left to the browser`);
    assert.deepEqual(calls, [], "no shortcut should run");
    assert.equal(
      event.defaultPrevented,
      false,
      `${JSON.stringify(character)} must stay native`,
    );
  }
});

test("a dead key is never treated as a shortcut key", () => {
  // event.key is "Dead" for every dead key on every layout. It carries no
  // character, so it cannot resolve to a binding and must not be cancelled:
  // the browser is waiting for the composition key.
  for (const code of ["BracketLeft", "Backquote", "Quote", "Digit9"]) {
    const written = [];
    const { manager, calls } = fixture(
      { action: "unused", in_editor: true },
      {
        activeFile: {},
        writerController: { write: (text) => written.push(text) },
      },
      "Alt+Unused",
    );
    manager.editor.selected = true;
    const event = keyboardEvent(editorTextInput(), {
      key: "Dead",
      code,
      metaKey: false,
      altKey: false,
      ctrlKey: false,
    });

    manager.onKey(event);

    assert.deepEqual(written, [], `${code}: a dead key writes nothing on its own`);
    assert.deepEqual(calls, [], `${code}: a dead key runs no shortcut`);
    assert.equal(event.defaultPrevented, false, `${code}: the browser keeps composing`);
  }
});

test("Ctrl+Alt letter shortcuts still dispatch when AltGraph is not reported", () => {
  const written = [];
  const { manager, calls } = fixture(
    { action: "open_file", in_editor: true },
    { activeFile: {}, writerController: { write: (text) => written.push(text) } },
    "Ctrl+Alt+o",
  );
  manager.editor.selected = true;
  const event = keyboardEvent(editorTextInput(), {
    key: "o",
    metaKey: false,
    ctrlKey: true,
    altKey: true,
    getModifierState: () => false,
  });

  manager.onKey(event);

  assert.deepEqual(calls, ["open_file"], "a real Ctrl+Alt shortcut still runs");
  assert.deepEqual(written, []);
  assert.equal(event.defaultPrevented, true);
});

test("Meta+V pastes into the focused native input through KeyBindingManager", async () => {
  const input = new HTMLTextAreaElement();
  const { manager, calls } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input },
    "Meta+v",
  );
  const event = keyboardEvent(input, { key: "v", keyCode: 86 });

  manager.onKey(event);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello world");
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, true);
});

test("Cmd and Ctrl editing shortcuts stay in focused native text fields", async () => {
  const modifiers = [
    { prefix: "Meta", metaKey: true, ctrlKey: false },
    { prefix: "Ctrl", metaKey: false, ctrlKey: true },
  ];
  const actions = [
    { action: "copy", key: "c" },
    { action: "cut", key: "x" },
    { action: "paste", key: "v" },
    { action: "select_all", key: "a" },
    { action: "undo", key: "z" },
    { action: "redo", key: "y" },
  ];

  for (const modifier of modifiers) {
    for (const { action, key } of actions) {
      const input = new HTMLInputElement("text");
      const execCommandCalls = [];
      const { manager, calls } = fixture(
        { action, in_editor: true },
        { activeElement: input, execCommandCalls },
        `${modifier.prefix}+${key}`,
      );
      const event = keyboardEvent(input, {
        key,
        keyCode: key.toUpperCase().charCodeAt(0),
        ...modifier,
      });

      manager.onKey(event);
      if (action === "paste") {
        await new Promise((resolve) => setImmediate(resolve));
      }

      assert.deepEqual(calls, [], `${modifier.prefix}+${key} must not reach the editor`);
      assert.equal(event.defaultPrevented, true, `${modifier.prefix}+${key} is handled`);
      if (action === "paste") {
        assert.equal(input.value, "hello world", `${modifier.prefix}+V inserts once`);
        assert.equal(input.events.length, 1, `${modifier.prefix}+V dispatches one input event`);
        assert.deepEqual(execCommandCalls, []);
      } else if (action === "select_all") {
        assert.equal(input.selectCalls, 1);
        assert.deepEqual(execCommandCalls, []);
      } else {
        assert.deepEqual(execCommandCalls, [[action]], `${action} uses the focused field`);
      }
    }
  }
});

test("editor textarea shortcuts use the document model instead of native input editing", async () => {
  const actions = [
    { action: "copy", key: "c" },
    { action: "cut", key: "x" },
    { action: "paste", key: "v" },
    { action: "select_all", key: "a" },
    { action: "undo", key: "z" },
    { action: "redo", key: "y" },
  ];

  for (const { action, key } of actions) {
    const input = editorTextInput();
    const execCommandCalls = [];
    let clipboardReads = 0;
    const { manager, calls } = fixture(
      { action, in_editor: true },
      {
        activeElement: input,
        activeFile: {},
        execCommandCalls,
        clipboardReadText: () => {
          clipboardReads += 1;
          return " world";
        },
      },
      `Meta+${key}`,
    );
    manager.editor.selected = true;
    const event = keyboardEvent(input, {
      key,
      keyCode: key.toUpperCase().charCodeAt(0),
    });

    manager.onKey(event);
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(calls, [action], `${action} is dispatched to the editor model`);
    assert.deepEqual(execCommandCalls, [], `${action} is not sent to native input editing`);
    assert.equal(clipboardReads, 0, `${action} does not read the native clipboard`);
    assert.equal(input.value, "hello");
    assert.equal(event.defaultPrevented, true);
  }
});

test("contenteditable Cmd+V preserves a focused nested selection", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const textNode = editable.appendChild(new Element());
  const execCommandCalls = [];
  const { manager, calls } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      selection: selectionRange({
        anchorNode: textNode,
        anchorOffset: 1,
        focusNode: textNode,
        focusOffset: 2,
      }),
    },
    "Meta+v",
  );
  const event = keyboardEvent(textNode, { key: "v", keyCode: 86 });

  manager.onKey(event);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, []);
  assert.deepEqual(execCommandCalls, [["insertText", false, " world"]]);
  assert.equal(event.defaultPrevented, true);
});

test("native paste replaces only the selected text and dispatches one input event", async () => {
  const input = new HTMLTextAreaElement();
  input.selectionStart = 1;
  input.selectionEnd = 4;
  const { manager, document } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input },
  );

  manager.onKey(keyboardEvent(input));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "h worldo");
  assert.equal(input.selectionStart, 7);
  assert.equal(input.selectionEnd, 7);
  assert.equal(input.events.length, 1);
  assert.equal(input.events[0].type, "input");
  assert.equal(input.events[0].bubbles, true);
  assert.equal(document.activeElement, input);
});

test("native paste does not modify a field after focus changes during clipboard read", async () => {
  let resolveClipboard;
  const clipboard = new Promise((resolve) => { resolveClipboard = resolve; });
  const input = new HTMLTextAreaElement();
  const otherInput = new HTMLTextAreaElement();
  const { manager, document } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input, clipboardReadText: () => clipboard },
  );

  manager.onKey(keyboardEvent(input));
  document.activeElement = otherInput;
  resolveClipboard(" changed");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello");
  assert.equal(otherInput.value, "hello");
  assert.equal(input.events.length, 0);
});

test("native paste does not replace a selection changed during clipboard read", async () => {
  const clipboard = deferred();
  const input = new HTMLTextAreaElement();
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input, clipboardReadText: () => clipboard.promise },
  );

  manager.executeNativeInputAction("paste", input);
  input.selectionStart = 1;
  input.selectionEnd = 3;
  clipboard.resolve(" pasted");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello");
  assert.equal(input.selectionStart, 1);
  assert.equal(input.selectionEnd, 3);
  assert.equal(input.events.length, 0);
});

test("native paste does not overwrite content changed during clipboard read", async () => {
  const clipboard = deferred();
  const input = new HTMLTextAreaElement();
  const { manager, document } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input, clipboardReadText: () => clipboard.promise },
  );

  manager.executeNativeInputAction("paste", input);
  input.value = "new content";
  clipboard.resolve(" pasted");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "new content");
  assert.equal(input.events.length, 0);
  assert.equal(document.activeElement, input);
});

test("native paste does not insert after the field is removed", async () => {
  const clipboard = deferred();
  const input = new HTMLTextAreaElement();
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    { activeElement: input, clipboardReadText: () => clipboard.promise },
  );

  manager.executeNativeInputAction("paste", input);
  input.isConnected = false;
  clipboard.resolve(" pasted");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello");
  assert.equal(input.events.length, 0);
});

test("native paste does not report a clipboard failure after its context becomes stale", async () => {
  const clipboard = deferred();
  const input = new HTMLTextAreaElement();
  const notifications = [];
  const logs = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: input,
      clipboardReadText: () => clipboard.promise,
      notificationManager: { error(...args) { notifications.push(args); } },
      console: { ...console, error(...args) { logs.push(args); } },
    },
  );

  manager.executeNativeInputAction("paste", input);
  input.value = "changed elsewhere";
  clipboard.reject(new Error("clipboard denied"));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "changed elsewhere");
  assert.deepEqual(notifications, []);
  assert.deepEqual(logs, []);
});

test("native paste is cancelled when the field becomes readonly or disabled", async () => {
  for (const property of ["readOnly", "disabled"]) {
    const clipboard = deferred();
    const input = new HTMLTextAreaElement();
    const { manager } = fixture(
      { action: "paste", in_editor: true },
      { activeElement: input, clipboardReadText: () => clipboard.promise },
    );

    manager.executeNativeInputAction("paste", input);
    input[property] = true;
    clipboard.resolve(" pasted");
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(input.value, "hello", `${property} fields must not be changed`);
    assert.equal(input.events.length, 0, `${property} fields must not receive input`);
  }
});

test("supported input types receive text paste through the native input route", async () => {
  for (const type of ["text", "search", "password", "tel", "url"]) {
    const input = new HTMLInputElement(type);
    const { manager, calls } = fixture(
      { action: "paste", in_editor: true },
      { activeElement: input },
      "Meta+v",
    );
    const event = keyboardEvent(input, { key: "v" });

    manager.onKey(event);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(input.value, "hello world", `${type} input receives the text`);
    assert.equal(input.events.length, 1, `${type} input receives one input event`);
    assert.deepEqual(calls, [], `${type} paste does not reach the editor`);
    assert.equal(event.defaultPrevented, true);
  }
});

test("unsupported input types and select keep native paste behavior", async () => {
  for (const target of [
    new HTMLInputElement("email"),
    new HTMLInputElement("number"),
    new HTMLSelectElement(),
  ]) {
    let clipboardReads = 0;
    const { manager, calls } = fixture(
      { action: "paste", in_editor: true },
      {
        activeElement: target,
        clipboardReadText: () => {
          clipboardReads += 1;
          return Promise.resolve(" pasted");
        },
      },
      "Meta+v",
    );
    const event = keyboardEvent(target, { key: "v" });

    manager.onKey(event);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(clipboardReads, 0);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
    assert.deepEqual(calls, []);
  }
});

test("native editing actions use the focused supported field", () => {
  const input = new HTMLInputElement("search");
  const execCommandCalls = [];
  const { manager } = fixture(
    { action: "copy", in_editor: true },
    { activeElement: input, execCommandCalls },
  );

  for (const action of ["copy", "cut", "undo", "redo"]) {
    assert.equal(manager.executeNativeInputAction(action, input), true, action);
  }
  assert.equal(manager.executeNativeInputAction("select_all", input), true);

  assert.deepEqual(
    execCommandCalls,
    [["copy"], ["cut"], ["undo"], ["redo"]],
  );
  assert.equal(input.selectCalls, 1);
});

test("readonly fields allow copy and select all but leave editing actions native", () => {
  const input = new HTMLInputElement("text");
  input.readOnly = true;
  const execCommandCalls = [];
  const { manager } = fixture(
    { action: "copy", in_editor: true },
    { activeElement: input, execCommandCalls },
  );

  assert.equal(manager.executeNativeInputAction("copy", input), true);
  assert.equal(manager.executeNativeInputAction("select_all", input), true);
  for (const action of ["cut", "paste", "undo", "redo"]) {
    assert.equal(manager.executeNativeInputAction(action, input), false, action);
  }
  assert.deepEqual(execCommandCalls, [["copy"]]);
  assert.equal(input.selectCalls, 1);
});

test("concurrent native pastes apply in request order when clipboard reads resolve out of order", async () => {
  const firstClipboard = deferred();
  const secondClipboard = deferred();
  const input = new HTMLTextAreaElement();
  let reads = 0;
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: input,
      clipboardReadText: () => [firstClipboard, secondClipboard][reads++].promise,
    },
  );

  manager.executeNativeInputAction("paste", input);
  manager.executeNativeInputAction("paste", input);
  secondClipboard.resolve(" second");
  await new Promise((resolve) => setImmediate(resolve));
  firstClipboard.resolve(" first");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(input.value, "hello first second");
  assert.equal(input.events.length, 2);
});

test("contenteditable paste uses one insertText command in the focused selection", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const execCommandCalls = [];
  const selection = selectionRange({
    anchorNode: editable,
    anchorOffset: 2,
    focusNode: editable,
    focusOffset: 5,
  });
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      selection,
    },
  );
  manager.isComposing = false;
  manager.executeNativeInputAction("paste", editable);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, [["insertText", false, " world"]]);
});

test("contenteditable paste accepts a nested target and a range across child nodes", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const firstText = editable.appendChild(new Element());
  const secondText = editable.appendChild(new Element());
  const execCommandCalls = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      selection: selectionRange({
        anchorNode: firstText,
        anchorOffset: 1,
        focusNode: secondText,
        focusOffset: 2,
      }),
    },
  );

  assert.equal(manager.executeNativeInputAction("paste", secondText), true);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, [["insertText", false, " world"]]);
});

test("contenteditable paste does not use a selection outside the target component", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const elsewhere = new HTMLElement();
  const execCommandCalls = [];
  let clipboardReads = 0;
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      clipboardReadText: () => {
        clipboardReads += 1;
        return Promise.resolve(" pasted");
      },
      selection: selectionRange({
        anchorNode: elsewhere,
        anchorOffset: 0,
        focusNode: elsewhere,
        focusOffset: 0,
      }),
    },
  );

  assert.equal(manager.executeNativeInputAction("paste", editable), false);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(clipboardReads, 0);
  assert.deepEqual(execCommandCalls, []);
});

test("contenteditable paste aborts if its selected range changes while reading", async () => {
  const clipboard = deferred();
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const execCommandCalls = [];
  const selection = selectionRange({
    anchorNode: editable,
    anchorOffset: 1,
    focusNode: editable,
    focusOffset: 3,
  });
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      clipboardReadText: () => clipboard.promise,
      selection,
    },
  );

  manager.executeNativeInputAction("paste", editable);
  selection.focusOffset = 4;
  clipboard.resolve(" pasted");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, []);
});

test("contenteditable paste aborts if its selected component is removed", async () => {
  const clipboard = deferred();
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const execCommandCalls = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      clipboardReadText: () => clipboard.promise,
      selection: selectionRange({
        anchorNode: editable,
        anchorOffset: 1,
        focusNode: editable,
        focusOffset: 1,
      }),
    },
  );

  manager.executeNativeInputAction("paste", editable);
  editable.isConnected = false;
  clipboard.resolve(" pasted");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, []);
});

test("contenteditable paste sends HTML-looking text to insertText as plain text", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const htmlText = "<img src=x onerror=alert(1)> & plain text";
  const execCommandCalls = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      selection: selectionRange({
        anchorNode: editable,
        anchorOffset: 0,
        focusNode: editable,
        focusOffset: 0,
      }),
    },
  );
  manager.readNativeClipboardText = async () => htmlText;

  manager.executeNativeInputAction("paste", editable);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, [["insertText", false, htmlText]]);
});

test("contenteditable paste treats a failed insertText command as a failure", async () => {
  const editable = new HTMLElement();
  editable.isContentEditable = true;
  const execCommandCalls = [];
  const errors = [];
  const notifications = [];
  const { manager } = fixture(
    { action: "paste", in_editor: true },
    {
      activeElement: editable,
      execCommandCalls,
      execCommandResult: false,
      console: { ...console, error: (...args) => errors.push(args) },
      notificationManager: {
        error(...args) { notifications.push(args); },
      },
      selection: selectionRange({
        anchorNode: editable,
        anchorOffset: 0,
        focusNode: editable,
        focusOffset: 0,
      }),
    },
  );

  manager.executeNativeInputAction("paste", editable);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(execCommandCalls, [["insertText", false, " world"]]);
  assert.equal(errors.length, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], "Échec du collage");
  assert.match(notifications[0][1], /insérer/);
  assert.equal(errors[0][1].stage, "insert");
});

test("terminal edit shortcuts dispatch to xterm and ordinary keys stay terminal input", () => {
  for (const [action, key] of [
    ["copy", "c"],
    ["cut", "x"],
    ["paste", "v"],
    ["select_all", "a"],
  ]) {
    const terminalActions = [];
    const activeElement = terminalTarget();
    const { manager, calls } = fixture(
      { action, in_editor: true },
      {
        activeElement,
        terminalPanel: {
          handleKeybinding(terminalAction) {
            terminalActions.push(terminalAction);
            return true;
          },
        },
      },
      `Ctrl+${key}`,
    );
    const event = keyboardEvent({ closest: (selector) => selector === ".xterm"
      ? { classList: { contains: (name) => name === "xterm" } }
      : null }, {
      key,
      ctrlKey: true,
      metaKey: false,
    });
    manager.onKey(event);
    assert.deepEqual(terminalActions, [action]);
    assert.deepEqual(calls, [], `${action} must not run against the editor`);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
  }

  const terminalActions = [];
  const { manager } = fixture(
    { action: "copy", in_editor: true },
    { terminalPanel: { handleKeybinding(action) { terminalActions.push(action); return false; } } },
    "Ctrl+c",
  );
  const interrupt = keyboardEvent(terminalTarget(), {
    key: "c",
    ctrlKey: true,
    metaKey: false,
  });
  manager.onKey(interrupt);
  assert.deepEqual(terminalActions, ["copy"]);
  assert.equal(interrupt.defaultPrevented, false, "Ctrl+C without a selection remains a shell interrupt");
});

test("Shift+Arrow selects terminal output while unmodified arrows remain shell input", () => {
  const calls = [];
  const terminalPanel = {
    handleShiftArrow(key) { calls.push(["select", key]); return true; },
    resetKeyboardSelection() { calls.push(["reset"]); },
  };
  const { manager } = fixture(
    { action: "move_left", in_editor: false },
    { terminalPanel },
  );
  const shifted = keyboardEvent(terminalTarget(), {
    key: "ArrowLeft",
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
  });

  manager.onKey(shifted);

  assert.deepEqual(calls, [["select", "ArrowLeft"]]);
  assert.equal(shifted.defaultPrevented, true);
  assert.equal(shifted.propagationStopped, true);

  const ordinary = keyboardEvent(terminalTarget(), {
    key: "ArrowLeft",
    metaKey: false,
    ctrlKey: false,
  });
  manager.onKey(ordinary);

  assert.deepEqual(calls, [["select", "ArrowLeft"], ["reset"]]);
  assert.equal(ordinary.defaultPrevented, false);
  assert.equal(ordinary.propagationStopped, false);
});

test("native menu edit actions stay scoped to a focused terminal", () => {
  const terminalActions = [];
  const { manager, calls } = fixture(
    { action: "undo", in_editor: true },
    {
      activeElement: terminalTarget(),
      terminalPanel: {
        handleKeybinding(action) { terminalActions.push(action); return false; },
      },
    },
  );

  assert.equal(manager.executeAction("undo"), true);
  assert.deepEqual(terminalActions, ["undo"]);
  assert.deepEqual(calls, [], "Undo must not alter the file behind the terminal");
});

test("Space, Shift+Space and repeated spaces stay with terminal input", () => {
  for (const [key, shiftKey, shortcut] of [
    [" ", false, "Space"],
    [" ", true, "Shift+Space"],
  ]) {
    const { manager, calls } = fixture(
      { action: "open_folder", in_editor: false },
      {},
      shortcut,
    );
    for (let repeat = 0; repeat < 3; repeat++) {
      const event = keyboardEvent(terminalTarget(), {
        key,
        shiftKey,
        metaKey: false,
        repeat: repeat > 0,
      });
      manager.onKey(event);
      assert.equal(event.defaultPrevented, false);
      assert.equal(event.propagationStopped, false);
    }
    assert.deepEqual(calls, [], `${shortcut} must not open a folder in xterm`);
  }
});

test("terminal printable characters and shell navigation keys reach xterm", () => {
  for (const key of ["e", "Backspace", "Enter", "Tab", "ArrowLeft", "ArrowUp"]) {
    const { manager, calls } = fixture(
      { action: "open_folder", in_editor: false },
      {},
      "Ctrl+Shift+O",
    );
    const event = keyboardEvent(terminalTarget(), {
      key,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    manager.onKey(event);
    assert.deepEqual(calls, [], `${key} must remain terminal input`);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.propagationStopped, false);
  }
});

test("terminal session shortcuts still run when explicitly modified", () => {
  const tabActions = [];
  const { manager, calls } = fixture(
    { action: "next_tab", in_editor: false },
    { terminalPanel: { handleTabKeybinding(action) { tabActions.push(action); } } },
    "Ctrl+Tab",
  );
  const event = keyboardEvent(terminalTarget(), {
    key: "Tab",
    ctrlKey: true,
    metaKey: false,
  });

  manager.onKey(event);

  assert.deepEqual(tabActions, ["next_tab"]);
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
});

test("configured function-key shortcuts work from the terminal without modifiers", () => {
  const { manager, calls } = fixture(
    { action: "open_command", in_editor: false },
    {},
    "F5",
  );
  const event = keyboardEvent(terminalTarget(), {
    key: "F5",
    metaKey: false,
    ctrlKey: false,
  });

  manager.onKey(event);

  assert.deepEqual(calls, ["open_command"]);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
});

test("terminal focus still dispatches configured global commands and Toggle Terminal", () => {
  for (const [action, key] of [["toggle_terminal", "j"], ["open_command", "p"]]) {
    const { manager, calls } = fixture({ action, in_editor: false }, {}, `Ctrl+${key}`);
    const event = keyboardEvent({ closest: (selector) => selector === ".xterm"
      ? { classList: { contains: (name) => name === "xterm" } }
      : null }, {
      key,
      ctrlKey: true,
      metaKey: false,
    });
    manager.onKey(event);
    assert.deepEqual(calls, [action]);
    assert.equal(event.defaultPrevented, true);
  }
});

test("terminal focus routes tab management shortcuts to terminal sessions", () => {
  for (const shortcut of [
    { action: "new_file", key: "n", shiftKey: false },
    { action: "close_file", key: "w", shiftKey: false },
    { action: "close_all_file", key: "w", shiftKey: true },
    { action: "next_tab", key: "Tab", shiftKey: false },
    { action: "previous_tab", key: "Tab", shiftKey: true },
  ]) {
    const terminalCalls = [];
    const { manager, calls } = fixture(
      { action: shortcut.action, in_editor: false },
      { terminalPanel: {
        handleTabKeybinding(action) { terminalCalls.push(action); return true; },
      } },
      `Ctrl+${shortcut.shiftKey ? "Shift+" : ""}${shortcut.key}`,
    );
    const target = {
      closest(selector) {
        return selector.includes(".terminal-panel") ? {} : null;
      },
    };
    const event = keyboardEvent(target, {
      key: shortcut.key,
      keyCode: shortcut.key === "Tab" ? 9 : undefined,
      ctrlKey: true,
      metaKey: false,
      shiftKey: shortcut.shiftKey,
    });

    manager.onKey(event);

    assert.deepEqual(terminalCalls, [shortcut.action]);
    assert.deepEqual(calls, [], "terminal tab commands must not reach the editor tab manager");
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.propagationStopped, true);
  }
});

test("terminal focus closes a session instead of the window without file tabs", () => {
  const terminalCalls = [];
  const { manager, calls } = fixture(
    { action: "close_file", in_editor: false },
    {
      tabs: [],
      terminalPanel: {
        handleTabKeybinding(action) {
          terminalCalls.push(action);
          return true;
        },
      },
    },
    "Ctrl+w",
  );
  const event = keyboardEvent(terminalTarget(), {
    key: "w",
    ctrlKey: true,
    metaKey: false,
  });

  manager.onKey(event);

  assert.deepEqual(terminalCalls, ["close_file"]);
  assert.deepEqual(calls, [], "Mod+W must not close the window while the terminal is focused");
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
});

test("native menu tab actions follow the focused terminal", () => {
  for (const action of [
    "new_file",
    "new_terminal",
    "close_file",
    "close_all_file",
    "next_tab",
    "previous_tab",
  ]) {
    const terminalCalls = [];
    const { manager, calls } = fixture(
      { action, in_editor: false },
      {
        tabs: [],
        activeElement: terminalTarget(),
        terminalPanel: {
          handleTabKeybinding(terminalAction) {
            terminalCalls.push(terminalAction);
            return true;
          },
        },
      },
    );

    assert.equal(manager.executeAction(action), true);
    assert.deepEqual(terminalCalls, [action]);
    assert.deepEqual(calls, [], `${action} must stay scoped to the terminal`);
  }
});

test("native menu tab actions fall back to the editor outside the terminal", () => {
  const terminalCalls = [];
  const { manager, calls } = fixture(
    { action: "close_file", in_editor: false },
    {
      tabs: [],
      activeElement: new HTMLElement(),
      terminalPanel: {
        handleTabKeybinding(action) {
          terminalCalls.push(action);
          return true;
        },
      },
    },
  );

  assert.equal(manager.executeAction("close_file"), true);
  assert.deepEqual(terminalCalls, []);
  assert.deepEqual(calls, ["close_file"]);
});

test("editor commands still reach the editor from its own input surface", () => {
  // The editor focuses a hidden textarea so the browser can compose text. That
  // textarea is a native input target, so without an explicit path every
  // editor command would be dropped: delete_line, multi-cursor, newline,
  // indentation and line navigation would all stop working while typing.
  const editorCommands = [
    { key: "d", ctrlKey: true, shortcut: "Ctrl+d", action: "delete_line" },
    { key: "Enter", shortcut: "Enter", action: "newline" },
    { key: "Tab", shortcut: "Tab", action: "indent_right" },
    { key: "Home", shortcut: "Home", action: "move_to_line_start" },
    { key: "End", shortcut: "End", action: "move_to_line_end" },
    { key: "ArrowUp", altKey: true, shortcut: "Alt+ArrowUp", action: "add_cursor_above" },
  ];

  for (const { shortcut, action, ...modifiers } of editorCommands) {
    const written = [];
    const { manager, calls } = fixture(
      { action, in_editor: true },
      {
        activeFile: {},
        writerController: { write: (text) => written.push(text) },
      },
      shortcut,
    );
    manager.editor.selected = true;
    const target = editorTextInput();
    // keyboardEvent defaults to Meta; these cases use Ctrl or no modifier.
    const event = keyboardEvent(target, { metaKey: false, ...modifiers });

    manager.onKey(event);

    assert.deepEqual(calls, [action], `${shortcut} must run ${action}`);
    assert.deepEqual(written, [], `${shortcut} must not insert text`);
    assert.equal(event.defaultPrevented, true, `${shortcut} is a command`);
  }
});

test("plain typing on the editor input surface is never intercepted", () => {
  // The counterpart of the test above: a printable key with no modifier is
  // text, and the browser must produce it. Intercepting it here would either
  // drop the character or insert it twice.
  for (const key of ["a", "e", "#", "^", "~", "`", " ", "€", "|"]) {
    const written = [];
    const { manager, calls } = fixture(
      { action: "unused", in_editor: true },
      {
        activeFile: {},
        writerController: { write: (text) => written.push(text) },
      },
      key,
    );
    manager.editor.selected = true;
    const target = editorTextInput();
    const event = keyboardEvent(target, { key, keyCode: 0, metaKey: false });

    manager.onKey(event);

    assert.deepEqual(written, [], `${JSON.stringify(key)} belongs to the browser`);
    assert.deepEqual(calls, [], `${JSON.stringify(key)} runs no command`);
    assert.equal(event.defaultPrevented, false);
  }
});
