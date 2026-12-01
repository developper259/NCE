const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGlobal } = require("./helpers/runtime");

// Minimal editable-surface harness. The real class owns one hidden <textarea>;
// these tests drive the browser events that textarea receives, which is the
// only place character production happens now.
class FakeElement {
  constructor(tagName, document) {
    this.tagName = tagName;
    this.document = document;
    this.children = [];
    this.parent = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.value = "";
    this.className = "";
    this.removed = false;
  }

  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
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

  blur() {
    if (this.document.activeElement === this) this.document.activeElement = null;
  }

  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  remove() {
    this.removed = true;
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent = null;
    }
  }

  /** Fire a listener exactly as the browser would, tracking cancellation. */
  fire(type, event = {}) {
    const payload = {
      type,
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...event,
    };
    for (const listener of [...(this.listeners.get(type) || [])]) listener(payload);
    return payload;
  }

  listenerCount(type) {
    return (this.listeners.get(type) || []).length;
  }
}

function createDocument() {
  const document = { activeElement: null };
  document.createElement = (tagName) => new FakeElement(tagName, document);
  document.querySelector = () => null;
  return document;
}

/**
 * Build a NativeTextInput over a recording editor. `written` collects every
 * string handed to the writer, which is what actually reaches the document.
 */
function fixture(options = {}) {
  const document = createDocument();
  const written = [];
  const smartTypingCalls = [];
  const commandCalls = [];

  const editor = {
    selected: options.selected ?? true,
    editorOBJ: new FakeElement("div", document),
    writerController: {
      write(text) {
        written.push(text);
      },
    },
    smartTypingController: {
      handleCharacter(text) {
        smartTypingCalls.push(text);
        if (options.smartTypingHandles === undefined) return false;
        return options.smartTypingHandles(text);
      },
    },
    keyBinding: {
      exec(item) {
        commandCalls.push(item.action);
      },
    },
  };

  const NativeTextInput = loadGlobal(
    "src/js/controller/NativeTextInput.js",
    "NativeTextInput",
    { document, window: {} },
  );
  const input = new NativeTextInput(editor);
  input.mount();

  return {
    input,
    editor,
    document,
    element: input.element,
    written,
    smartTypingCalls,
    commandCalls,
  };
}

/** A full native composition, as a dead key plus a letter produces. */
function compose(element, { intermediate, final }) {
  element.fire("compositionstart", { data: "" });
  if (intermediate !== undefined) {
    element.fire("compositionupdate", { data: intermediate });
    element.fire("input", {
      data: intermediate,
      inputType: "insertCompositionText",
      isComposing: true,
    });
  }
  element.fire("compositionend", { data: final });
}

test("dead keys compose through the native pipeline and insert one character", () => {
  // Behavioral expectations from the keyboard layout, not a mapping table:
  // the operating system produces these strings and the input surface
  // delivers them. Nothing here reconstructs a character from a key code.
  const cases = [
    { keys: "^ then e", intermediate: "^", final: "ê" },
    { keys: "^ then a", intermediate: "^", final: "â" },
    { keys: "¨ then u", intermediate: "¨", final: "ü" },
    { keys: "¨ then i", intermediate: "¨", final: "ï" },
    { keys: "~ then n", intermediate: "~", final: "ñ" },
    { keys: "^ then Space", intermediate: "^", final: "^" },
    { keys: "standalone ~", intermediate: "~", final: "~" },
    { keys: "standalone backtick", intermediate: "`", final: "`" },
  ];

  for (const { keys, intermediate, final } of cases) {
    const { element, written } = fixture();
    compose(element, { intermediate, final });

    assert.deepEqual(written, [final], `${keys} must insert exactly ${final}`);
  }
});

test("a composition applies its final text once, never the intermediate text", () => {
  const { element, written } = fixture();

  element.fire("compositionstart", { data: "" });
  element.fire("compositionupdate", { data: "^" });
  element.fire("input", {
    data: "^",
    inputType: "insertCompositionText",
    isComposing: true,
  });
  element.fire("compositionupdate", { data: "ê" });
  element.fire("input", {
    data: "ê",
    inputType: "insertCompositionText",
    isComposing: true,
  });

  assert.deepEqual(written, [], "nothing is written while composing");

  element.fire("compositionend", { data: "ê" });

  assert.deepEqual(written, ["ê"]);
});

test("a trailing input after compositionend does not duplicate the text", () => {
  // Chromium emits compositionend and then an input carrying the same final
  // text. Applying both would type the character twice.
  const { element, written } = fixture();

  compose(element, { intermediate: "^", final: "ê" });
  element.fire("input", { data: "ê", inputType: "insertCompositionText" });

  assert.deepEqual(written, ["ê"]);
});

test("typing after a composition still works on platforms with no trailing input", () => {
  const { element, written } = fixture();

  compose(element, { intermediate: "^", final: "ê" });
  element.fire("input", { data: "a", inputType: "insertText" });

  assert.deepEqual(written, ["ê", "a"]);
});

test("an interrupted composition applies nothing and leaves no residue", () => {
  const { element, written } = fixture();

  element.fire("compositionstart", { data: "" });
  element.fire("compositionupdate", { data: "^" });
  element.fire("compositionend", { data: "" });

  assert.deepEqual(written, [], "a cancelled composition writes nothing");

  // The next ordinary character must still arrive.
  element.fire("input", { data: "u", inputType: "insertText" });
  assert.deepEqual(written, ["u"]);
});

test("AltGr characters are inserted exactly once", () => {
  // AltGr produces real text and reports it in event.key. The input surface
  // receives it as ordinary input, so it must be written once and only once.
  for (const character of ["#", "@", "|", "\\", "[", "]", "{", "}", "€"]) {
    const { element, written } = fixture();
    element.fire("input", { data: character, inputType: "insertText" });

    assert.deepEqual(written, [character], `${character} must be typed once`);
  }
});

test("ordinary typing inserts letters, digits and punctuation", () => {
  const { element, written } = fixture();

  for (const character of ["a", "Z", "7", ".", ",", "-", "(", ")", "~", "`", "^"]) {
    element.fire("input", { data: character, inputType: "insertText" });
  }

  assert.deepEqual(written, ["a", "Z", "7", ".", ",", "-", "(", ")", "~", "`", "^"]);
});

test("multi-character input such as paste arrives as one insertion", () => {
  const { element, written } = fixture();

  element.fire("input", { data: "line one\nline two", inputType: "insertFromPaste" });

  assert.deepEqual(written, ["line one\nline two"]);
});

test("text insertion is never cancelled, command inputs are", () => {
  const { element } = fixture();

  const text = element.fire("beforeinput", { inputType: "insertText", data: "e" });
  assert.equal(text.defaultPrevented, false, "typing must reach the browser");

  const altGraph = element.fire("beforeinput", { inputType: "insertText", data: "#" });
  assert.equal(altGraph.defaultPrevented, false, "AltGr text must reach the browser");

  const composition = element.fire("beforeinput", {
    inputType: "insertCompositionText",
    data: "ê",
  });
  assert.equal(composition.defaultPrevented, false, "composition must not be cancelled");

  for (const inputType of [
    "deleteContentBackward",
    "deleteContentForward",
    "insertParagraph",
    "insertLineBreak",
    "insertTab",
    "historyUndo",
    "historyRedo",
  ]) {
    const command = element.fire("beforeinput", { inputType });
    assert.equal(
      command.defaultPrevented,
      true,
      `${inputType} belongs to the editor keybindings`,
    );
  }
});

test("command inputs never reach the document through the input event", () => {
  const { element, written } = fixture();

  for (const inputType of [
    "deleteContentBackward",
    "deleteContentForward",
    "insertParagraph",
    "insertLineBreak",
    "insertTab",
    "historyUndo",
    "historyRedo",
  ]) {
    element.fire("input", { data: "\n", inputType });
  }

  assert.deepEqual(written, []);
});

test("composed text bypasses smart typing while single characters keep it", () => {
  const handled = fixture({ smartTypingHandles: () => true });
  handled.element.fire("input", { data: "(", inputType: "insertText" });
  assert.deepEqual(handled.smartTypingCalls, ["("]);
  assert.deepEqual(handled.written, [], "smart typing owns the character");

  // A composed character is final text, not a keystroke: auto-pairing must
  // not run on it.
  const composed = fixture({ smartTypingHandles: () => true });
  compose(composed.element, { intermediate: "^", final: "ê" });
  assert.deepEqual(composed.smartTypingCalls, []);
  assert.deepEqual(composed.written, ["ê"]);
});

test("keydown never cancels a text key", () => {
  // The document capture listener routes commands through KeyBindingManager.
  // This surface must not preventDefault on keydown, or the browser would
  // never produce the character.
  const { element } = fixture();

  for (const key of ["e", "^", "~", "`", "#", "Dead", " "]) {
    const event = element.fire("keydown", { key, isComposing: false });
    assert.equal(event.defaultPrevented, false, `${key} must stay native`);
    assert.equal(event.propagationStopped, false, `${key} must keep bubbling`);
  }
});

test("the input surface is hidden, editable and focusable", () => {
  const { element } = fixture();

  assert.equal(element.tagName, "textarea");
  assert.equal(element.getAttribute("aria-hidden"), "true");
  assert.equal(element.getAttribute("spellcheck"), "false");
  assert.equal(element.style.opacity, "0");
  assert.equal(element.style.position, "absolute");
  assert.equal(element.getAttribute("tabindex"), "-1");
});

test("the input surface follows editor focus", () => {
  const { input, editor, document, element } = fixture({ selected: false });

  input.focus();
  assert.equal(document.activeElement, null, "an unselected editor takes no focus");

  editor.selected = true;
  input.focus();
  assert.equal(document.activeElement, element);
  assert.equal(element.selectionStart, 0);

  input.blur();
  assert.equal(document.activeElement, null);
});

test("copy, cut and paste route to the editor commands", () => {
  const { element, commandCalls } = fixture();

  for (const type of ["copy", "cut", "paste"]) {
    const event = element.fire(type);
    assert.equal(event.defaultPrevented, true, `${type} is an editor command`);
  }

  assert.deepEqual(commandCalls, ["copy", "cut", "paste"]);
});

test("copy, cut and paste stay native when the editor is not selected", () => {
  const { element, commandCalls } = fixture({ selected: false });

  for (const type of ["copy", "cut", "paste"]) {
    const event = element.fire(type);
    assert.equal(event.defaultPrevented, false);
  }

  assert.deepEqual(commandCalls, []);
});

test("destroy detaches every listener and removes the surface", () => {
  const { input, element } = fixture();

  input.destroy();

  assert.equal(element.removed, true);
  for (const type of [
    "keydown",
    "beforeinput",
    "input",
    "compositionstart",
    "compositionupdate",
    "compositionend",
    "copy",
    "cut",
    "paste",
  ]) {
    assert.equal(element.listenerCount(type), 0, `${type} listener must be removed`);
  }
  assert.equal(input.element, null);
});

test("mount is idempotent", () => {
  const { input, editor } = fixture();
  const first = input.element;

  input.mount();

  assert.equal(input.element, first);
  assert.equal(editor.editorOBJ.children.length, 1);
});
