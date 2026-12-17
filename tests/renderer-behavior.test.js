const assert = require("node:assert/strict");
const test = require("node:test");
const { createEditor, loadGlobal } = require("./helpers/runtime");

function searchEditor(text) {
  const { editor } = createEditor(text);
  const classes = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  const iconClasses = { add() {}, remove() {}, toggle() {} };
  const expandButton = {
    attributes: {},
    classList: classes,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    querySelector(selector) {
      return selector === "i" ? { classList: iconClasses } : null;
    },
  };
  const expandButtonElement = expandButton;
  const elements = new Map([[".search-bar-expand", expandButton]]);
  const input = { value: "", focus() {}, select() {}, blur() {} };
  const replaceInput = { value: "", focus() {}, blur() {} };
  const replaceContainer = { hidden: true };
  const replaceActions = { hidden: true };
  const searchBar = { classList: classes };
  editor.domManager.getElement = (selector) => {
    if (selector === ".editor-search-bar") return searchBar;
    if (selector === ".search-bar-input") return input;
    if (selector === ".search-bar-expand") return elements.get(selector);
    if (selector === ".search-bar-replace-input") return replaceInput;
    if (selector === ".search-bar-replace-container") return replaceContainer;
    if (selector === ".search-bar-replace-actions") return replaceActions;
    if (!elements.has(selector)) elements.set(selector, { classList: classes, textContent: "" });
    return elements.get(selector);
  };
  editor.selectOutput = { replaceChildren() {}, children: [] };
  // The editor exposes a method for selecting itself without taking the
  // keyboard. Stub it under its real name: stubbing it as `selectOutput` used
  // to hide a name collision with the DOM layer of the same name.
  editor.selectWithoutFocus = () => {};
  editor.cursorController.disable = () => {};
  editor.cursorController.isRowVisible = () => true;
  const TAB_TYPES = loadGlobal("src/js/types/Tab.js", "TAB_TYPES");
  const SearchController = loadGlobal("src/js/controller/SearchController.js", "SearchController", {
    addEvent() {},
    HTMLInputElement: function HTMLInputElement() {},
    TAB_TYPES,
  });
  return { editor, search: new SearchController(editor) };
}

test("cursor normalizes rows and columns to document boundaries", () => {
  const { editor } = createEditor("ab\nlong");
  const CursorController = loadGlobal("src/js/controller/CursorController.js", "CursorController", {
    roundX: Math.round,
    roundY: Math.round,
    realColumnToViewColumn: (_line, column) => column,
    viewColumnToRealColumn: (_line, column) => column,
  });
  const cursor = new CursorController(editor);
  assert.equal(JSON.stringify(cursor.normalizePosition(0, -4)), JSON.stringify({ row: 1, column: 0 }));
  assert.equal(JSON.stringify(cursor.normalizePosition(99, 99)), JSON.stringify({ row: 2, column: 4 }));
  assert.equal(JSON.stringify(cursor.getPosition(2, 3)), JSON.stringify({ row: 2, column: 3 }));
});

test("search finds case-insensitive occurrences and cycles next/previous", () => {
  const { editor, search } = searchEditor("Hello hello\nworld hello");
  search.search("hello");
  assert.equal(search.results.length, 3);
  assert.equal(JSON.stringify(search.results[0]), JSON.stringify({ row: 1, column: 0, length: 5 }));
  search.currentIndex = -1;
  search.next();
  assert.equal(search.currentIndex, 0);
  search.next();
  assert.equal(search.currentIndex, 1);
  search.previous();
  assert.equal(search.currentIndex, 0);
  search.search("");
  assert.equal(search.results.length, 0);
});

test("search close clears results and closes the visible search bar", () => {
  const { search, editor } = searchEditor("abc");
  search.isOpen = true;
  editor.domManager.getElement(".editor-search-bar").classList.add("search-bar-visible");
  editor.domManager.getElement(".editor-search-bar").classList.add("search-bar-expanded");
  search.search("a");
  search.close();
  assert.equal(search.isOpen, false);
  assert.equal(search.results.length, 0);
  assert.equal(editor.domManager.getElement(".editor-search-bar").classList.contains("search-bar-visible"), false);
  assert.equal(editor.domManager.getElement(".editor-search-bar").classList.contains("search-bar-expanded"), false);
  assert.equal(editor.domManager.getElement(".search-bar-replace-container").hidden, true);
  assert.equal(editor.domManager.getElement(".search-bar-replace-actions").hidden, true);
  assert.equal(editor.domManager.getElement(".search-bar-expand").attributes["aria-expanded"], "false");
});

test("typing in the search bar never takes the keyboard focus", () => {
  // The regression this guards: every keystroke ran a search, the search moved
  // the caret, and moving the caret called focusOutput(), which pulled the
  // keyboard into the editor. Typing in the search input stopped working after
  // the first letter. The caret may follow the match; the focus may not.
  const { editor, search } = searchEditor("alpha beta alpha");
  const focused = [];
  editor.focusOutput = () => focused.push("editor");
  editor.selectWithoutFocus = () => focused.push("editor-selected");
  editor.cursorController.setCursorPosition = (row, column, options = {}) => {
    focused.push(options.focus === true ? "editor-focus" : "caret-only");
  };

  search.isOpen = true;
  search.input.value = "alpha";
  search.onInput();

  assert.equal(search.results.length, 2, "the search must still find the matches");
  assert.equal(search.currentIndex, 0, "the first match is still selected");
  assert.ok(
    !focused.includes("editor") && !focused.includes("editor-focus"),
    `typing must not focus the editor, got ${JSON.stringify(focused)}`,
  );
  assert.ok(focused.includes("caret-only"), "the caret still moves to the match");
});

test("Enter in the search bar keeps the focus in the input", () => {
  const { editor, search } = searchEditor("alpha beta alpha");
  const focused = [];
  editor.focusOutput = () => focused.push("editor");
  editor.cursorController.setCursorPosition = () => {};
  editor.cursorController.disable = () => {};
  search.isOpen = true;
  search.input.value = "alpha";
  search.search("alpha");
  search.currentIndex = 0;

  search.next();
  assert.equal(search.currentIndex, 1, "Enter still advances to the next match");
  assert.ok(
    !focused.includes("editor"),
    "Enter must not hand the keyboard to the editor",
  );
});

test("moving the caret only takes focus when the caller asks for it", () => {
  const { editor } = createEditor("one\ntwo");
  const calls = [];
  editor.focusOutput = () => calls.push("focus");
  editor.selectWithoutFocus = () => calls.push("select");
  editor.setSelected = (value, options = {}) => calls.push(`selected:${options.focus !== false}`);
  const CursorController = loadGlobal("src/js/controller/CursorController.js", "CursorController", {
    roundX: Math.round,
    roundY: Math.round,
    realColumnToViewColumn: (_line, column) => column,
    viewColumnToRealColumn: (_line, column) => column,
    Events: loadGlobal("src/js/core/Event.js", "Events"),
  });
  const cursor = new CursorController(editor);

  // The default is unchanged: a caret move still focuses the editor, so every
  // existing caller keeps its behaviour.
  cursor.setCursorPosition(2, 1);
  assert.ok(calls.includes("focus"), "the default still focuses the editor");

  // A caller that is only repositioning the caret can opt out, which is what
  // keeps the keyboard in the search input while the user types.
  calls.length = 0;
  cursor.setCursorPosition(1, 0, { focus: false });
  assert.ok(
    !calls.includes("focus"),
    `an opt-out must not steal focus, got ${JSON.stringify(calls)}`,
  );
  assert.ok(calls.includes("select"), "the editor is still the selected surface");
  assert.ok(
    calls.includes("selected:false"),
    "selection is applied without taking the keyboard",
  );
});

test("the editor's no-focus selection method is not shadowed by its DOM layer", () => {
  // Regression: Editor assigned this.selectOutput = <div> in the constructor
  // and also defined a selectOutput() method. The instance property won, so
  // editor.selectOutput() threw a TypeError. CursorController calls it on every
  // caret move that must not steal focus, which is exactly what search next /
  // previous does, so the counter never advanced past the first match.
  const Editor = loadGlobal("src/js/main/Editor.js", "Editor", {
    document: { addEventListener() {} },
    window: {},
  });
  const editor = Object.create(Editor.prototype);
  editor.selectOutput = { nodeType: 1 };
  editor.setSelected = () => {};
  editor.cursorController = { enable() {} };

  assert.equal(typeof editor.selectOutput, "object", "the DOM layer keeps the name");
  assert.equal(typeof editor.selectWithoutFocus, "function");
  assert.doesNotThrow(() => editor.selectWithoutFocus());
});

test("next and previous advance the counter through every match", () => {
  const { search } = searchEditor("needle a\nneedle b\nneedle c\nneedle d");
  search.isOpen = true;
  search.input.value = "needle";
  search.onInput();

  assert.equal(search.results.length, 4);
  assert.equal(search.currentIndex, 0);
  assert.equal(search.counter.textContent, "1/4");

  search.next();
  assert.equal(search.currentIndex, 1);
  assert.equal(search.counter.textContent, "2/4");

  search.next();
  assert.equal(search.currentIndex, 2);
  assert.equal(search.counter.textContent, "3/4");

  search.previous();
  assert.equal(search.currentIndex, 1);
  assert.equal(search.counter.textContent, "2/4");

  // Wrapping past the last match returns to the first, not to zero by accident.
  search.next();
  search.next();
  assert.equal(search.currentIndex, 3);
  assert.equal(search.counter.textContent, "4/4");
  search.next();
  assert.equal(search.currentIndex, 0);
  assert.equal(search.counter.textContent, "1/4");
});

test("search navigation reveals folded document rows and scrolls by display index", () => {
  const { editor, search } = searchEditor("one\ntwo\nthree\nfour\nfive\nsix\nseven");
  const calls = [];
  let revealed = false;
  editor.foldingController = {
    revealDocumentLine(index) {
      calls.push(["reveal", index]);
      revealed = true;
    },
  };
  editor.lineController = {
    startIndex: 1,
    maxLines: 8,
    getDisplayIndexForDocument(index) {
      assert.equal(revealed, true, "the fold is revealed before resolving its display row");
      calls.push(["map", index]);
      return 6;
    },
    scrollTo(index) { calls.push(["scroll", index]); },
  };
  editor.cursorController.setCursorPosition = (...args) => calls.push(["cursor", ...args]);
  editor.cursorController.isRowVisible = () => false;
  search.results = [{ row: 7, column: 0, length: 1 }];
  search.currentIndex = 0;
  search.refreshSelectionDOM = () => {};
  search.updateCounter = () => {};

  search.goToResult();

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["reveal", 6],
    ["map", 6],
    ["map", 6],
    ["scroll", 2],
    ["cursor", 7, 1, { focus: false }],
  ]);
});

test("search does not treat a hidden document index as a display index", () => {
  const { editor, search } = searchEditor("one\ntwo\nthree");
  let scrolls = 0;
  editor.lineController = {
    getDisplayIndexForDocument: () => null,
    scrollTo() { scrolls++; },
  };

  search.scrollToResult({ row: 3 });

  assert.equal(scrolls, 0);
});

test("a search with no match clears the selected index", () => {
  const { search } = searchEditor("alpha beta");
  search.isOpen = true;
  search.input.value = "alpha";
  search.onInput();
  assert.equal(search.currentIndex, 0);

  search.input.value = "nothing-here";
  search.onInput();
  assert.equal(search.results.length, 0);
  assert.equal(search.currentIndex, -1);
  assert.equal(search.counter.textContent, "0/0");
});

test("search overlay virtualizes 100000 matches in the horizontal viewport", () => {
  const { editor } = createEditor("x".repeat(1_000_000));
  const SearchController = loadGlobal("src/js/controller/SearchController.js", "SearchController", {
    document: { createElement: () => ({
      style: {}, dataset: {}, className: "",
    }) },
  });
  const lineText = editor.tabManager.activeFile.lines[0];
  const positionIndex = {
    visualToReal: (column) => Math.floor(column),
    realToVisual: (column) => column,
  };
  lineText.getPositionIndex = () => positionIndex;
  editor.lineController = {
    lines: [lineText],
    startIndex: 0,
    offsetX: 900_000,
    offsetY: 0,
    renderedLineCount: 5,
    maxViewLines: 5,
    maxCharactersPerLine: 20,
    getDisplayLineCount: () => 1,
    getDisplayRow: () => ({ documentIndex: 0 }),
    getLineTop: () => 0,
  };
  editor.cursorController = {
    columnToX: (column) => 50 + (column - 1 - 900_000) * 10,
    rowToY: () => 4,
    mpY: 19,
    isRowVisible: () => true,
  };
  editor.searchOutput = {
    children: [],
    appendChild(node) { this.children.push(node); },
    replaceChildren() { this.children = []; },
  };
  const search = Object.create(SearchController.prototype);
  search.editor = editor;
  search.isOpen = true;
  search.currentIndex = -1;
  search.searchFastNodes = new WeakMap();
  search.results = Array.from({ length: 100_000 }, (_, index) => ({
    row: 1,
    column: 899_000 + index * 2,
    length: 1,
  }));
  search.resultsByRow = new Map([[1, { start: 0, end: search.results.length }]]);

  search.refreshSelectionDOM();
  assert.equal(editor.searchOutput.children.length, 10);
  assert.ok(editor.searchOutput.children.length < search.results.length);
  assert.ok(editor.searchOutput.children.every((node) => Number(node.dataset.resultIndex) >= 500));
});

test("file loading chooses complete incremental or chunked fallback mode", async () => {
  const FileLoader = loadGlobal("src/js/addon/FileLoader.js", "FileLoader", {
    LineNode: loadGlobal("src/js/types/Line.js", "LineNode"),
    window: {},
  });
  const calls = [];
  const editor = {
    api: {
      initializeFile: async () => ({
        success: true,
        totalLines: 1500,
        size: 50000,
        maxLineLength: 20,
        incrementalEligible: true,
        eol: "\n",
        lineEndings: [],
      }),
      getFileChunk: async (_path, start, count) => {
        calls.push({ start, count });
        return { success: true, lines: Array.from({ length: count }, (_, i) => `${start + i}`) };
      },
    },
  };
  const loader = new FileLoader(editor);
  const result = await loader.loadFile("small.js");
  assert.equal(result.initialLines.length, 1500);
  assert.deepEqual(calls, [{ start: 0, count: 1500 }]);

  editor.api.initializeFile = async () => ({ success: true, totalLines: 1500, size: 2 * 1024 * 1024, maxLineLength: 20, incrementalEligible: false });
  calls.length = 0;
  const fallback = await loader.loadFile("large.js");
  assert.equal(fallback.initialLines.length, 1000);
  assert.deepEqual(calls, [{ start: 0, count: 1000 }]);

  editor.api.initializeFile = async () => ({
    success: true, totalLines: 1200, size: 84_000_000,
    largeFileMode: true, incrementalEligible: false, eol: "\n",
  });
  calls.length = 0;
  const largeMode = await loader.loadFile("huge.js");
  assert.equal(largeMode.largeFileMode, true);
  assert.equal(largeMode.size, 84_000_000);
  assert.equal(largeMode.state.largeFileMode, true);
  assert.equal(largeMode.state.size, 84_000_000);
  assert.deepEqual(calls, [{ start: 0, count: 1000 }]);
});

test("bottom bar exposes loading and failure only for the active file", () => {
  const statusText = { innerText: "" };
  const status = { style: {}, querySelector: () => statusText };
  const elements = new Map([
    [".bottomBar-cursorPos", {}], [".bottomBar-cursor-status", { style: {} }],
    [".bottomBar-file-status", status], ["#language", { querySelector: () => null }], ["#config-space", null],
  ]);
  const BottomBar = loadGlobal("src/js/addon/BottomBar.js", "BottomBar", {
    getElement: (selector) => elements.get(selector), SETTINGS_GET: () => 2,
  });
  const activeFile = { loadingState: { status: "loading" } };
  const editor = { tabManager: { activeFile }, highlightController: {} };
  const bar = new BottomBar(editor);
  assert.match(statusText.innerText, /Loading file/);
  assert.equal(status.style.display, "");
  activeFile.loadingState.status = "loaded";
  bar.refreshFileStatus();
  assert.equal(status.style.display, "none");
  activeFile.loadingState.status = "failed";
  bar.refreshFileStatus();
  assert.match(statusText.innerText, /failed/);
  activeFile.loadingState.status = "loaded";
  activeFile.largeFileMode = true;
  bar.refreshFileStatus();
  assert.match(statusText.innerText, /Large File Mode/);
  assert.match(statusText.innerText, /Auto Save/);
  editor.tabManager.activeFile = { loadingState: { status: "cancelled" } };
  bar.refreshFileStatus();
  assert.equal(status.style.display, "none");
});

test("bottom bar tab size picker reports applied values to settings", async () => {
  const elements = new Map([
    [".bottomBar-cursorPos", {}], [".bottomBar-cursor-status", { style: {} }],
    [".bottomBar-file-status", { style: {}, querySelector: () => ({ innerText: "" }) }],
    ["#language", { querySelector: () => ({ innerText: "" }) }],
    ["#config-space", { querySelector: () => ({ innerText: "" }) }],
  ]);
  let options;
  let applied = null;
  let refreshed = 0;
  const writes = [];
  const BottomBar = loadGlobal("src/js/addon/BottomBar.js", "BottomBar", {
    getElement: (selector) => elements.get(selector),
    SETTINGS_GET: () => 2,
    SETTINGS_SET: async (key, value) => {
      writes.push([key, value]);
      return true;
    },
  });
  const bar = new BottomBar({
    tabManager: { activeFile: null },
    quickPanel: { open(value) { options = value; } },
    lineController: { refresh() { refreshed += 1; } },
  });

  bar.openConfigSpace({ onApplied: (value) => { applied = value; } });
  assert.equal(options.id, "config-space");
  assert.equal(options.mode, "pick");
  assert.equal(options.title, "Select Tab Size");
  assert.equal(options.selectedId, "2");
  assert.equal(options.items.length, 8);
  assert.deepEqual(
    JSON.parse(JSON.stringify(options.items[3])),
    { id: "4", label: "Spaces: 4", data: 4 },
  );

  await options.onAccept(options.items[3]);
  assert.deepEqual(writes, [["editor.tabWidth", 4]]);
  assert.equal(refreshed, 1);
  assert.equal(applied, 4);
});

test("language selector exposes technology logos with a neutral fallback", async () => {
  const elements = new Map([
    [".bottomBar-cursorPos", {}], [".bottomBar-cursor-status", { style: {} }],
    [".bottomBar-file-status", { style: {}, querySelector: () => ({ innerText: "" }) }],
    ["#language", { querySelector: () => ({ innerText: "" }) }],
    ["#config-space", { querySelector: () => ({ innerText: "" }) }],
  ]);
  let options;
  const editor = {
    tabManager: { activeFile: { language: "javascript" } },
    highlightController: {
      getSupportedLanguage: async () => [
        "javascript", "typescript", "jsx", "tsx", "markdown", "bash",
        "sql", "rust", "go", "scss", "sass", "json",
      ],
      changeLanguage: async () => {},
    },
    quickPanel: { open(value) { options = value; } },
  };
  const BottomBar = loadGlobal("src/js/addon/BottomBar.js", "BottomBar", {
    getElement: (selector) => elements.get(selector), SETTINGS_GET: () => 2,
  });
  const bar = new BottomBar(editor);
  await bar.openLanguage();
  const item = (id) => options.items.find((entry) => entry.id === id);
  assert.equal(item("javascript").icon,
    "fi fi-brands-js language-logo-javascript quick-panel-language-logo");
  assert.equal(item("typescript").icon,
    "fi fi-brands-typescript language-logo-typescript quick-panel-language-logo");
  assert.equal(item("jsx").icon,
    "fi fi-rr-react language-logo-react quick-panel-language-logo");
  assert.equal(item("tsx").label, "TSX");
  assert.equal(item("markdown").label, "Markdown");
  assert.equal(item("bash").icon,
    "fi fi-rr-terminal language-logo-bash quick-panel-language-logo");
  assert.equal(item("sql").icon,
    "fi fi-rr-database language-logo-sql quick-panel-language-logo");
  assert.equal(item("rust").label, "Rust");
  assert.equal(item("go").label, "Go");
  assert.equal(item("scss").icon,
    "fi fi-brands-sass language-logo-sass quick-panel-language-logo");
  assert.equal(item("sass").label, "Sass");
  assert.equal(item("json").icon,
    "fi fi-rr-code-simple quick-panel-language-logo");
});

test("language selector waits for the language change before refreshing", async () => {
  const title = { innerText: "javascript" };
  const elements = new Map([
    [".bottomBar-cursorPos", {}], [".bottomBar-cursor-status", { style: {} }],
    [".bottomBar-file-status", { style: {}, querySelector: () => ({ innerText: "" }) }],
    ["#language", { querySelector: () => title }],
    ["#config-space", { querySelector: () => ({ innerText: "" }) }],
  ]);
  let options;
  let finishChange;
  const activeFile = { language: "javascript" };
  const editor = {
    tabManager: { activeFile },
    highlightController: {
      getSupportedLanguage: async () => ["javascript", "typescript"],
      changeLanguage(file, language) {
        return new Promise((resolve) => {
          finishChange = () => {
            file.language = language;
            resolve();
          };
        });
      },
    },
    quickPanel: { open(value) { options = value; } },
  };
  const BottomBar = loadGlobal("src/js/addon/BottomBar.js", "BottomBar", {
    getElement: (selector) => elements.get(selector), SETTINGS_GET: () => 2,
  });
  const bar = new BottomBar(editor);
  await bar.openLanguage();

  const accepted = options.onAccept({ data: "typescript" });
  assert.equal(title.innerText, "JavaScript");
  finishChange();
  await accepted;
  assert.equal(title.innerText, "TypeScript");
  activeFile.language = "sql";
  bar.refreshLanguage();
  assert.equal(title.innerText, "SQL");
});
