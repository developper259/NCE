const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobals } = require("./helpers/runtime");
const LineController = require("./helpers/runtime").loadGlobal(
  "src/js/controller/LineController.js",
  "LineController",
  { OutputScroller: class {}, SETTINGS_GET: () => 4 },
);

const { FoldingController, detectLocalFoldingRanges, normalizeFoldingRanges } =
  loadGlobals(
    ["src/js/controller/FoldingController.js"],
    "({ FoldingController, detectLocalFoldingRanges, normalizeFoldingRanges })",
    { TAB_TYPES: { FILE: "file" }, SETTINGS_GET: () => true },
  );

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeController(source, language = "javascript") {
  const file = {
    id: 1,
    type: "file",
    language,
    lines: source.split("\n"),
    isLoaded: true,
    row: 1,
    column: 0,
    editVersion: 0,
  };
  let controller;
  const lineController = {
    startIndex: 0,
    offsetY: 0,
    getDisplayRow(index) {
      const documentIndex = controller.getDocumentIndexForDisplay(index, file);
      return Number.isInteger(documentIndex) ? { documentIndex } : null;
    },
    getMaxStartIndex: () => 0,
    refresh() {},
  };
  const editor = {
    tabManager: {
      activeFile: file,
      files: [file],
      getFileByID: (id) => id === file.id ? file : null,
    },
    lineController,
    cursorController: {
      setCursorPosition(row, column) { file.row = row; file.column = column; },
    },
    selectController: {
      hasActiveSelection: () => false,
      getLogicalSelection: () => null,
    },
    multiCursorController: { getSelections: () => [{ active: { row: file.row }, anchor: { row: file.row } }] },
  };
  controller = new FoldingController(editor);
  return { controller, editor, file };
}

test("normalizes ranges, removing invalid duplicates and partial overlaps", () => {
  assert.deepEqual(plain(normalizeFoldingRanges([
    { start: 0, endExclusive: 8 },
    { start: 1, endExclusive: 4 },
    { start: 1, endExclusive: 4 },
    { start: 5, endExclusive: 8 },
    { start: 6, endExclusive: 10 },
    { start: 0, endExclusive: 4 },
    { start: -1, endExclusive: 2 },
    { start: 2, endExclusive: 2 },
    { startLine: 10, endLine: 11 },
  ], 10)), [
    { start: 0, endExclusive: 8 },
    { start: 1, endExclusive: 4 },
    { start: 5, endExclusive: 8 },
  ]);
});

test("initializes folding after full content is installed and ignores duplicate ready signals", () => {
  const { controller, file } = makeController([
    "function ready() {",
    "  run();",
    "}",
  ].join("\n"));
  file.isLoaded = true;
  file.contentGeneration = 1;
  file.loadingState = {
    status: "loaded",
    expectedTotalLines: file.lines.length,
    loadedLineCount: file.lines.length,
  };
  let localCalculations = 0;
  const detect = controller.getLocalRanges.bind(controller);
  controller.getLocalRanges = (...args) => {
    localCalculations += 1;
    return detect(...args);
  };

  assert.equal(controller.onFileOpened(file), true);
  assert.ok(controller.getRangeStartingAt(0, file));
  assert.equal(controller.onFileOpened(file), true);
  assert.equal(localCalculations, 1, "duplicate FileLoader completion signals are idempotent");

  file.contentGeneration += 1;
  file.lines = [
    "function reloaded() {",
    "  runAgain();",
    "}",
  ];
  file.loadingState = {
    status: "loaded",
    expectedTotalLines: file.lines.length,
    loadedLineCount: file.lines.length,
  };
  assert.equal(controller.onFileOpened(file), true, "a renderer reload receives a new content generation");
  assert.equal(localCalculations, 2);
  assert.equal(controller.getRanges(file)[0].endExclusive, 3);
  controller.destroy();
});

test("waits for progressive file loading and ignores closed file objects", () => {
  const { controller, editor, file } = makeController([
    "function progressive() {",
    "  run();",
    "}",
    "after();",
  ].join("\n"));
  file.isLoaded = true;
  file.contentGeneration = 1;
  file.lines = file.lines.slice(0, 3);
  file.loadingState = {
    status: "loading",
    expectedTotalLines: 4,
    loadedLineCount: 3,
  };
  let localCalculations = 0;
  const detect = controller.getLocalRanges.bind(controller);
  controller.getLocalRanges = (...args) => {
    localCalculations += 1;
    return detect(...args);
  };

  assert.equal(controller.onFileOpened(file), false);
  assert.equal(file._foldingState, undefined, "partial content does not get a folding state");
  assert.equal(localCalculations, 0, "local ranges are not calculated against an incomplete file");

  file.lines.push("after();");
  file.loadingState = { ...file.loadingState, status: "loaded", loadedLineCount: 4 };
  assert.equal(controller.onFileOpened(file), true);
  assert.ok(controller.getRangeStartingAt(0, file));
  assert.equal(localCalculations, 1, "the completed progressive file is calculated once");

  editor.tabManager.files.length = 0;
  editor.tabManager.getFileByID = () => null;
  assert.equal(controller.onFileOpened(file), false, "a closed object cannot initialize folding");
  controller.destroy();
});

test("LineController invalidates a rendered line when its collapsed state changes", () => {
  const lineNode = { textVersion: 0, tokensVersion: 0, diffVersion: 0 };
  let collapsed = false;
  const lineController = Object.create(LineController.prototype);
  lineController.editor = {
    tabManager: { activeFile: { type: "file", lines: [lineNode] } },
    foldingController: {
      getRangeStartingAt: () => ({ collapsed }),
      isAvailable: () => true,
    },
  };
  lineController.offsetX = 0;
  lineController.outputWidth = 560;
  lineController.marginChars = 0;
  lineController.editor.letterSize = 7;
  const displayRow = { documentIndex: 0, text: "function block() {", type: "unchanged" };
  const child = {
    dataset: { line: "0" },
    __nceRenderMeta: {
      documentIndex: 0,
      lineNode,
      displayText: displayRow.text,
      textVersion: 0,
      tokenVersion: 0,
      diffVersion: 0,
      diffState: "unchanged",
      folded: false,
      horizontalOffset: 0,
      maxCharactersPerLine: 80,
      tabWidth: 4,
    },
  };

  assert.equal(lineController.lines[0], lineNode);
  assert.equal(lineController.isLineFolded(displayRow), false);
  assert.equal(lineController.isLineOutputCurrent(child, displayRow), true);
  collapsed = true;
  assert.equal(lineController.isLineOutputCurrent(child, displayRow), false,
    "a stale row is rerendered as soon as its fold collapses");
  child.__nceRenderMeta.folded = true;
  assert.equal(lineController.isLineOutputCurrent(child, displayRow), true);
  collapsed = false;
  assert.equal(lineController.isLineOutputCurrent(child, displayRow), false,
    "the ellipsis is removed as soon as the fold expands");
});

test("clicking a foldable line number toggles its range once and ignores ordinary numbers", () => {
  const { controller, file } = makeController([
    "function block() {",
    "  run();",
    "}",
  ].join("\n"));
  controller.setRanges(file, [{ start: 0, endExclusive: 3 }]);
  const button = {
    dataset: { foldLine: "0" },
    classList: { contains: (name) => name === "is-foldable" },
  };
  const line = { querySelector: () => button };
  const target = { closest: (selector) => selector === ".line-el" ? line : null };
  let prevented = 0;
  let stopped = 0;
  const event = {
    target,
    preventDefault() { prevented += 1; },
    stopPropagation() { stopped += 1; },
  };

  controller.handleGutterClick(event);
  assert.equal(controller.getRangeStartingAt(0, file).collapsed, true);
  controller.handleGutterClick(event);
  assert.equal(controller.getRangeStartingAt(0, file).collapsed, false);
  assert.equal(prevented, 2);
  assert.equal(stopped, 2, "the delegated click is handled once without reaching another handler");

  line.querySelector = () => ({
    dataset: { foldLine: "1" },
    classList: { contains: () => false },
  });
  controller.handleGutterClick(event);
  assert.equal(prevented, 2, "ordinary line numbers keep their existing behavior");
  assert.equal(stopped, 2);
  controller.destroy();
});

test("detects nested, adjacent and end-of-file brace blocks without reading strings or comments", () => {
  const source = [
    "function first() {",
    "  const text = \"{ not a block }\";",
    "  /* { also not a block } */",
    "  if (true) {",
    "    run();",
    "  }",
    "}",
    "function second() {",
    "  return `template { stays text`;",
    "}",
    "// { comment only",
  ].join("\n");
  assert.deepEqual(plain(detectLocalFoldingRanges(source.split("\n"), "javascript")), [
    { start: 0, endExclusive: 7 },
    { start: 3, endExclusive: 6 },
    { start: 7, endExclusive: 10 },
  ]);
});

test("detects multiline block and HTML comments without treating their contents as code", () => {
  const blockComment = [
    "const before = 1;",
    "/* comment {",
    "   still a comment }",
    "*/",
    "const after = 2;",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(blockComment, "javascript")), [
    { start: 1, endExclusive: 4 },
  ]);

  const htmlComment = [
    "<main>",
    "  <!-- note {",
    "    still a comment }",
    "  -->",
    "</main>",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(htmlComment, "html")), [
    { start: 1, endExclusive: 4 },
  ]);
});

test("detects nested Python indentation blocks with configured tab stops and blank lines", () => {
  const source = [
    "def outer():",
    "\tif ready:",
    "\t\tvalue = 1",
    "",
    "\t\tvalue += 1",
    "\treturn value",
    "def next_block():",
    "    return 0",
    "",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(source, "python", 4)), [
    { start: 0, endExclusive: 6 },
    { start: 1, endExclusive: 5 },
    { start: 6, endExclusive: 8 },
  ]);
});

test("preserves blank separators while folding internal blank lines and nested EOF blocks", () => {
  const source = [
    "def first():",
    "  if ready:",
    "    before()",
    "    ",
    "\t",
    "    after()",
    "  # comment belongs to first",
    " \t",
    "def second():",
    "  run()",
    " ",
    "\t",
  ];
  const ranges = detectLocalFoldingRanges(source, "python", 4);
  assert.deepEqual(plain(ranges), [
    { start: 0, endExclusive: 7 },
    { start: 1, endExclusive: 7 },
    { start: 8, endExclusive: 10 },
  ]);

  const { controller, file } = makeController(source.join("\n"), "python");
  controller.setRanges(file, ranges);
  const [outer, nested, sibling] = controller.getRanges(file);
  assert.equal(controller.foldRange(nested), true);
  assert.deepEqual(
    Array.from({ length: controller.getVisibleLineCount(file) }, (_, index) =>
      controller.getDocumentIndexForDisplay(index, file)),
    [0, 1, 7, 8, 9, 10, 11],
    "the nested fold hides internal blank rows while preserving the separator and EOF blanks",
  );
  assert.equal(controller.unfoldRange(nested), true);
  assert.equal(controller.foldRange(outer), true);
  assert.equal(controller.getDocumentIndexForDisplay(1, file), 7,
    "outer folding leaves the first separator row visible");
  assert.equal(controller.getDisplayIndexForDocument(8, file), 2,
    "document/display mapping skips the collapsed parent and preserves the next block");
  assert.equal(controller.foldRange(sibling), true);
  assert.deepEqual(
    Array.from({ length: controller.getVisibleLineCount(file) }, (_, index) =>
      controller.getDocumentIndexForDisplay(index, file)),
    [0, 7, 8, 10, 11],
    "the EOF fold does not absorb its trailing whitespace-only lines",
  );
  controller.destroy();
});

test("normalizes LSP ranges to retain closing lines and comments but exclude trailing whitespace", () => {
  const { controller, file } = makeController([
    "function lspBlock() {",
    "  run();",
    "}",
    "// comment remains in the range",
    "   ",
    "\t",
    "outside();",
  ].join("\n"));
  assert.equal(controller.setRanges(file, [
    { start: 0, endExclusive: 6 },
    { start: 4, endExclusive: 6 },
  ], "lsp"), true);
  assert.deepEqual(plain(controller.getRanges(file).map(({ start, endExclusive, collapsed }) => ({
    start, endExclusive, collapsed,
  }))), [
    { start: 0, endExclusive: 4, collapsed: false },
  ]);
  const [range] = controller.getRanges(file);
  assert.equal(controller.foldRange(range), true);
  assert.deepEqual(
    Array.from({ length: controller.getVisibleLineCount(file) }, (_, index) =>
      controller.getDocumentIndexForDisplay(index, file)),
    [0, 4, 5, 6],
    "closing lines and comments stay hidden inside the block while trailing blanks remain visible",
  );
  controller.destroy();
});

test("recognizes explicit regions and ignores braces in multiline template text", () => {
  const source = [
    "// region example",
    "const template = `text {",
    "still text }`;",
    "// endregion",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(source, "javascript")), [
    { start: 0, endExclusive: 4 },
  ]);
});

test("ignores braces inside Kotlin triple-quoted strings", () => {
  const source = [
    'val text = """',
    "{ not a block }",
    '"""',
    "fun actual() {",
    "  run()",
    "}",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(source, "kotlin")), [
    { start: 3, endExclusive: 6 },
  ]);
});

test("ignores braces inside multiline C++ and Rust raw strings", () => {
  const cpp = [
    'const char* text = R"tag(',
    "{ not a block }",
    ')tag";',
    "void actual() {",
    "  run();",
    "}",
  ];
  const rust = [
    'let text = r##"',
    "{ not a block }",
    '"##;',
    "fn actual() {",
    "    run();",
    "}",
  ];
  assert.deepEqual(plain(detectLocalFoldingRanges(cpp, "cpp")), [
    { start: 3, endExclusive: 6 },
  ]);
  assert.deepEqual(plain(detectLocalFoldingRanges(rust, "rust")), [
    { start: 3, endExclusive: 6 },
  ]);
});

test("maps document and display rows around multiple nested folds and keeps child fold state", () => {
  const { controller, file } = makeController([
    "function outer() {",
    "  if (ready) {",
    "    run();",
    "  }",
    "}",
    "function sibling() {",
    "  run();",
    "}",
  ].join("\n"));
  controller.setRanges(file, [
    { start: 0, endExclusive: 5 },
    { start: 1, endExclusive: 4 },
    { start: 5, endExclusive: 8 },
  ]);
  const [outer, nested, sibling] = controller.getRanges(file);

  assert.equal(controller.getVisibleLineCount(file), 8);
  assert.equal(controller.getDisplayIndexForDocument(6, file), 6);
  for (let index = 0; index < 8; index += 1)
    assert.equal(controller.getDocumentIndexForDisplay(index, file), index);

  assert.equal(controller.foldRange(nested), true);
  assert.equal(controller.getVisibleLineCount(file), 6);
  assert.equal(controller.getDisplayIndexForDocument(2, file), null);
  assert.equal(controller.getDocumentIndexForDisplay(2, file), 4);
  assert.equal(controller.getDisplayIndexForDocument(4, file), 2);

  assert.equal(controller.foldRange(outer), true);
  assert.equal(controller.getVisibleLineCount(file), 4);
  assert.equal(controller.getDisplayIndexForDocument(6, file), 2);
  assert.equal(controller.getDocumentIndexForDisplay(2, file), 6);
  assert.equal(controller.unfoldRange(outer), true);
  assert.equal(controller.getVisibleLineCount(file), 6);
  assert.equal(controller.getRangeStartingAt(1, file), nested);
  assert.equal(nested.collapsed, true);

  assert.equal(controller.foldRange(sibling), true);
  assert.equal(controller.getVisibleLineCount(file), 4);
  assert.equal(controller.getDocumentIndexForDisplay(3, file), 5);
  assert.equal(controller.getDisplayIndexForDocument(7, file), null);
});

test("folding above the viewport preserves the same document line as its anchor", () => {
  const { controller, editor, file } = makeController(
    Array.from({ length: 10 }, (_, index) => `line ${index}`).join("\n"),
  );
  controller.setRanges(file, [{ start: 1, endExclusive: 5 }]);
  editor.lineController.startIndex = 8;
  editor.lineController.getMaxStartIndex = () => 20;

  const [range] = controller.getRanges(file);
  assert.equal(controller.foldRange(range), true);
  assert.equal(editor.lineController.startIndex, 5);
  assert.equal(editor.lineController.getDisplayRow(5).documentIndex, 8);

  assert.equal(controller.unfoldRange(range), true);
  assert.equal(editor.lineController.startIndex, 8);
  assert.equal(editor.lineController.getDisplayRow(8).documentIndex, 8);
  controller.destroy();
});

test("Fold All and Unfold All keep the viewport anchor with adjacent nested folds", () => {
  const { controller, editor, file } = makeController([
    "function outer() {",
    "  if (true) {",
    "    run();",
    "  }",
    "}",
    "function sibling() {",
    "  run();",
    "}",
    "const after = true;",
  ].join("\n"));
  controller.setRanges(file, [
    { start: 0, endExclusive: 5 },
    { start: 1, endExclusive: 4 },
    { start: 5, endExclusive: 8 },
  ]);
  editor.lineController.startIndex = 8;
  editor.lineController.getMaxStartIndex = () => 20;

  assert.equal(controller.foldAll(), true);
  assert.equal(controller.getVisibleLineCount(file), 3);
  assert.equal(editor.lineController.getDisplayRow(editor.lineController.startIndex).documentIndex, 8);
  assert.equal(controller.getRangeStartingAt(1, file).collapsed, true);

  assert.equal(controller.unfoldAll(), true);
  assert.equal(editor.lineController.startIndex, 8);
  assert.equal(editor.lineController.getDisplayRow(8).documentIndex, 8);
  controller.destroy();
});

test("LineController exposes only display rows while keeping document indexes explicit", () => {
  const { controller, editor, file } = makeController("first\nhidden\nlast");
  file.lines = file.lines.map((text) => ({ getText: () => text }));
  const lineController = Object.create(LineController.prototype);
  lineController.editor = editor;
  lineController.refresh = () => {};
  editor.lineController = lineController;
  editor.foldingController = controller;
  controller.setRanges(file, [{ start: 0, endExclusive: 2 }]);
  controller.getRangeStartingAt(0, file).collapsed = true;
  file._foldingState.visibleFolds = null;

  assert.equal(lineController.getDisplayLineCount(), 2);
  assert.deepEqual(plain(lineController.getDisplayRow(1)), {
    type: "unchanged",
    text: "last",
    documentIndex: 2,
    folded: false,
  });
  assert.equal(lineController.getDisplayIndexForDocument(1), null);
  assert.equal(lineController.getDisplayIndexForDocument(2), 1);
  assert.equal(lineController.getDocumentIndexForDisplay(1), 2);
  assert.equal(lineController.getDisplayRow(2), null);
  controller.destroy();
});

test("LineController dirties visible document rows after a folded gap", () => {
  const lines = Array.from({ length: 7 }, (_, documentIndex) => ({
    getText: () => `line ${documentIndex}`,
  }));
  const file = {
    id: 1,
    type: "file",
    language: "javascript",
    lines,
    totalLines: lines.length,
    row: 1,
    _foldingState: {
      language: "javascript",
      ranges: [{ start: 1, endExclusive: 4, collapsed: true }],
      source: "local",
      version: 1,
      visibleFolds: null,
    },
  };
  const editor = {
    tabManager: { activeFile: file, files: [file] },
    highlightController: { markDirtyFrom() {} },
  };
  const lineController = Object.create(LineController.prototype);
  Object.assign(lineController, {
    editor,
    dirtyLines: new Set(),
    _renderStartIndex: 2,
    _renderedLineCount: 3,
    _renderWindowTotalLines: 5,
  });
  editor.lineController = lineController;
  editor.foldingController = new FoldingController(editor);

  lineController.markDirtyFrom(4);

  assert.deepEqual(
    Array.from(lineController.dirtyLines, (line) => lines.indexOf(line)),
    [4, 5, 6],
  );
  editor.foldingController.destroy();
});

test("does not collapse a range that would hide a secondary caret or selection endpoint", () => {
  const { controller, editor, file } = makeController("head\ninside\ntail");
  controller.setRanges(file, [{ start: 0, endExclusive: 3 }]);
  const [range] = controller.getRanges(file);
  editor.multiCursorController.getSelections = () => [
    { active: { row: 1 }, anchor: { row: 1 } },
    { active: { row: 2 }, anchor: { row: 2 } },
  ];
  assert.equal(controller.foldRange(range), false);
  assert.equal(controller.foldAll(), false);
  assert.equal(range.collapsed, false);
});

test("editing shifts unaffected ranges and invalidates a range whose header is removed", () => {
  const { controller, file } = makeController("before\nfunction block {\n body\n}\nafter");
  controller.setRanges(file, [{ start: 1, endExclusive: 4 }]);
  const [range] = controller.getRanges(file);
  range.collapsed = true;

  file.lines.splice(0, 0, "inserted");
  controller.adjustRangesAfterEdit(file, {
    nshUpdate: { startLine: 0, deletedLines: 0, insertedLines: ["inserted"] },
  });
  assert.equal(range.start, 2);
  assert.equal(range.endExclusive, 5);
  assert.equal(range.collapsed, true);

  file.lines.splice(2, 1);
  controller.adjustRangesAfterEdit(file, {
    nshUpdate: { startLine: 2, deletedLines: 1, insertedLines: [] },
  });
  assert.equal(range.collapsed, false);
});

test("disabled folding clears the visible-row mapping without changing document lines", () => {
  const { controller, file } = makeController("head\nbody\ntail");
  controller.setRanges(file, [{ start: 0, endExclusive: 3 }]);
  const [range] = controller.getRanges(file);
  controller.foldRange(range);
  const original = [...file.lines];

  controller.isEnabled = () => false;
  assert.equal(controller.getVisibleLineCount(file), 3);
  assert.equal(controller.getDocumentIndexForDisplay(2, file), 2);
  assert.deepEqual(file.lines, original);
  controller.destroy();
});

test("ignores an LSP folding response for a document version that has since changed", async () => {
  const { controller, editor, file } = makeController("old\nbody\nend");
  controller.setRanges(file, [{ start: 0, endExclusive: 3 }], "local");
  let release;
  editor.lspController = {
    requestFoldingRanges: () => new Promise((resolve) => { release = resolve; }),
  };
  controller.requestLspRanges(file);
  await new Promise((resolve) => setImmediate(resolve));
  file.editVersion = 2;
  release({ ranges: [{ startLine: 1, endLine: 2 }], version: 1 });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(file._foldingState.source, "local");
  assert.deepEqual(plain(controller.getRanges(file).map(({ start, endExclusive }) => ({ start, endExclusive }))), [
    { start: 0, endExclusive: 3 },
  ]);
  controller.destroy();
});

test("serializes folding requests and refreshes once for the latest edited version", async () => {
  const { controller, editor, file } = makeController("head\nbody\nend");
  controller.getState(file);
  const releases = [];
  editor.lspController = {
    requestFoldingRanges: () => new Promise((resolve) => releases.push(resolve)),
  };

  controller.requestLspRanges(file);
  controller.requestLspRanges(file);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(releases.length, 1, "same-version requests share one in-flight request");

  file.editVersion = 1;
  controller.requestLspRanges(file);
  releases[0]({ ranges: [{ startLine: 0, endLine: 1 }], version: 0 });
  for (let attempt = 0; attempt < 5 && releases.length < 2; attempt++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(releases.length, 2, "an edit queues one refresh behind the stale request");
  releases[1]({ ranges: [{ startLine: 0, endLine: 2 }], version: 1 });
  for (let attempt = 0; attempt < 5 && file._foldingState.source !== "lsp"; attempt++)
    await new Promise((resolve) => setImmediate(resolve));

  assert.equal(file._foldingState.source, "lsp");
  assert.deepEqual(plain(controller.getRanges(file).map(({ start, endExclusive }) => ({ start, endExclusive }))), [
    { start: 0, endExclusive: 3 },
  ]);
  controller.destroy();
});

test("an empty LSP result takes priority over local folding ranges", async () => {
  const { controller, editor, file } = makeController("head\nbody\nend");
  controller.setRanges(file, [{ start: 0, endExclusive: 3 }], "local");
  editor.lspController = { requestFoldingRanges: async () => ({ ranges: [] }) };
  controller.requestLspRanges(file);
  for (let attempt = 0; attempt < 5 && file._foldingState.source !== "lsp"; attempt++)
    await new Promise((resolve) => setImmediate(resolve));

  assert.equal(file._foldingState.source, "lsp");
  assert.deepEqual(plain(controller.getRanges(file)), []);
  controller.destroy();
});

test("an unavailable LSP falls back to local ranges and preserves valid fold state", async () => {
  const { controller, editor, file } = makeController("function outer() {\n  run();\n}");
  controller.refreshForFile(file, { requestLsp: false });
  const [localRange] = controller.getRanges(file);
  controller.foldRange(localRange);
  controller.setRanges(file, [{ startLine: 0, endLine: 2 }], "lsp");
  editor.lspController = { requestFoldingRanges: async () => null };
  controller.requestLspRanges(file);
  for (let attempt = 0; attempt < 5 && file._foldingState.source !== "local"; attempt++)
    await new Promise((resolve) => setImmediate(resolve));

  assert.equal(file._foldingState.source, "local");
  assert.equal(controller.getRanges(file)[0].collapsed, true);
  controller.destroy();
});

test("repeated file-open notifications issue one folding request per document version", async () => {
  const { controller, editor, file } = makeController("head\nbody\nend");
  file.path = "/workspace/repeated.js";
  let requests = 0;
  editor.lspController = {
    requestFoldingRanges: async () => {
      requests++;
      return { ranges: [] };
    },
  };

  controller.onFileOpened(file);
  controller.onFileOpened(file);
  for (let attempt = 0; attempt < 5 && requests === 0; attempt++)
    await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 1);
  controller.destroy();
});

test("LSP capability changes refresh once and cached ranges survive duplicate opens", async () => {
  const { controller, editor, file } = makeController([
    "function outer() {",
    "  if (true) {",
    "    run();",
    "  }",
    "}",
  ].join("\n"));
  file.path = "/workspace/f.js";
  let requests = 0;
  let providerAvailable = true;
  editor.lspController = {
    requestFoldingRanges: async () => {
      requests++;
      return providerAvailable
        ? { ranges: [{ startLine: 0, endLine: 4 }] }
        : null;
    },
  };
  controller.scheduleLspRanges = (target, options) =>
    controller.requestLspRanges(target, options);
  const ready = {
    sessions: [{
      serverId: "typescript",
      root: "/workspace",
      state: "ready",
      capabilities: { foldingRange: true },
    }],
  };
  controller.onLspStatusChanged(ready);
  for (let attempt = 0; attempt < 5 && file._foldingState.source !== "lsp"; attempt++)
    await new Promise((resolve) => setImmediate(resolve));
  controller.onLspStatusChanged(ready);
  controller.onFileOpened(file);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requests, 1);
  assert.equal(file._foldingState.source, "lsp");
  assert.equal(controller.getRanges(file).length, 1,
    "duplicate opens do not replace authoritative LSP ranges with local ranges");

  providerAvailable = false;
  controller.onLspStatusChanged({ sessions: [] });
  for (let attempt = 0; attempt < 5 && file._foldingState.source !== "local"; attempt++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 2, "provider loss triggers one refreshed request");
  assert.equal(file._foldingState.source, "local");
  controller.destroy();
});
