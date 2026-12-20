const assert = require("node:assert/strict");
const test = require("node:test");
const { createEditor, FastDOMNode, loadGlobal } = require("./helpers/runtime");

const LineNode = loadGlobal("src/js/types/Line.js", "LineNode");
const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");

function element(tag = "div") {
  const node = {
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    style: { setProperty(name, value) { this[name] = value; } },
    className: "",
    textContent: "",
    classList: {
      values: new Set(),
      add(...names) { names.forEach((name) => this.values.add(name)); },
      remove(...names) { names.forEach((name) => this.values.delete(name)); },
      contains(name) { return this.values.has(name); },
      toggle(name, force) {
        const shouldAdd = force === undefined ? !this.values.has(name) : force;
        if (shouldAdd) this.values.add(name);
        else this.values.delete(name);
        return shouldAdd;
      },
    },
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; },
    replaceChildren(...children) { this.children = children; },
    addEventListener() {},
    setAttribute(name, value) { this[name] = String(value); },
    removeAttribute(name) {
      if (name.startsWith("data-")) delete this.dataset[name.slice(5)];
    },
  };
  return node;
}

function visibleText(node) {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(visibleText)].join("");
}

test("virtual viewport remaps every visible slot after delete and scrollTo", () => {
  class OutputScrollerStub {}
  const LineController = loadGlobal(
    "src/js/controller/LineController.js",
    "LineController",
    { OutputScroller: OutputScrollerStub, SETTINGS_GET: () => 4, getOccurrence: () => 0 },
  );
  const lines = Array.from({ length: 60 }, (_, index) => new LineNode(`LINE-${String(index).padStart(3, "0")}`));
  const slots = Array.from({ length: 6 }, (_, index) => {
    const slot = element();
    slot.textContent = lines[index].getText();
    slot.dataset.line = String(index);
    slot.dataset.displayLine = String(index);
    return slot;
  });
  const file = { lines, totalLines: lines.length, startIndex: 25, offsetY: 0, offsetX: 0, maxLineLength: 8 };
  const lineNodes = new Map();
  const fastNodes = new WeakMap();
  const editor = {
    tabManager: { activeFile: file },
    output: { children: slots },
    domManager: {
      getLineHeight: () => 20,
      getLetterWidth: () => 10,
      wrapFastNode(node) {
        let fast = fastNodes.get(node);
        if (!fast) { fast = new FastDOMNode(node); fastNodes.set(node, fast); }
        return fast;
      },
    },
    highlightController: {
      lineNodes,
      setLineNode(line, node) { lineNodes.set(line - file.startIndex, node); },
      markDirty() {}, markDirtyFrom() {}, markDirtyAll() {},
    },
  };
  const controller = Object.create(LineController.prototype);
  controller.editor = editor;
  controller.outputHeight = 115;
  controller.outputWidth = 80;
  controller.dirtyLines = new Set(lines.slice(25, 31));
  controller.createLineOBJ = (slice) => {
    const node = element();
    node.textContent = slice.text;
    node.replaceWith = (replacement) => {
      const index = slots.indexOf(node);
      if (index >= 0) slots[index] = replacement;
    };
    return node;
  };
  slots.forEach((slot) => {
    slot.replaceWith = (replacement) => { slots[slots.indexOf(slot)] = replacement; };
  });

  controller.refreshOutput();
  const rendered = slots.map((slot) => Number(slot.dataset.line));
  assert.equal(new Set(rendered).size, rendered.length);
  slots.forEach((slot) => {
    assert.equal(slot.textContent, lines[Number(slot.dataset.line)].getText());
    assert.equal(slot.dataset.displayLine, slot.dataset.line);
  });
});

test("scroll state clamps vertically and horizontally after content shrinks", () => {
  const OutputScroller = loadGlobal("src/js/scrollers/Output.Scroller.js", "OutputScroller", {
    realColumnToViewColumn: (_line, column) => column,
  });
  const scroller = Object.create(OutputScroller.prototype);
  const state = { startIndex: 180, offsetY: 12, offsetX: 90, maxLineLength: 12, maxLines: 10 };
  scroller.marginChars = 10;
  scroller.editor = { letterSize: 10, output: { clientWidth: 100 } };
  scroller.lineController = state;
  scroller.getTotalScrollLines = () => 40;
  scroller.getEffectiveTotalLines = () => 40;
  scroller.getVisibleHorizontalWidth = () => 100;
  state.getLineHeight = () => 20;

  assert.equal(scroller.clampScrollState(), true);
  assert.equal(state.startIndex, 30);
  assert.equal(state.offsetY, 0);
  assert.equal(state.offsetX, 12);
  assert.equal(scroller.clampScrollState(), false);
});

test("fractional vertical scroll keeps the rendered layers covering the viewport", () => {
  class OutputScrollerStub {}
  const LineController = loadGlobal(
    "src/js/controller/LineController.js",
    "LineController",
    { OutputScroller: OutputScrollerStub, SETTINGS_GET: () => 4, getOccurrence: () => 0 },
  );
  const layers = {
    output: element(),
    lineNumberOutput: element(),
    selectOutput: element(),
    searchOutput: element(),
  };
  const file = {
    lines: Array.from({ length: 100 }, (_, index) => new LineNode(`LINE-${index}`)),
    totalLines: 100,
    startIndex: 10,
    offsetY: 0,
  };
  const controller = Object.create(LineController.prototype);
  controller.outputFast = new FastDOMNode(layers.output);
  controller.lineNumberFast = new FastDOMNode(layers.lineNumberOutput);
  controller.selectOutputFast = new FastDOMNode(layers.selectOutput);
  controller.searchOutputFast = new FastDOMNode(layers.searchOutput);
  controller.editor = {
    ...layers,
    posY: 20,
    tabManager: { activeFile: file },
  };
  controller.outputHeight = 100;

  const lineHeight = controller.getLineHeight();
  const buffer = controller.getRenderBufferLines();
  const expectedCount = Math.min(
    file.lines.length,
    controller.maxViewLines + buffer * 2,
  );
  assert.equal(buffer, 4);
  assert.equal(controller.renderedLineCount, expectedCount);
  assert.equal(controller.getRenderedLayerHeight(), expectedCount * lineHeight);
  assert.ok(expectedCount * lineHeight >= controller.getViewportHeight() + lineHeight);

  for (const offsetY of [0, 5, 10, 19]) {
    controller.offsetY = offsetY;
    controller.applyOutputTransform();

    const transformY =
      (controller.renderStartIndex - controller.startIndex) * lineHeight - offsetY;
    const lastSlotBottom = controller.renderedLineCount * lineHeight + transformY;
    assert.ok(lastSlotBottom >= controller.getViewportHeight());

    for (const [name, layer] of Object.entries(layers)) {
      assert.equal(
        layer.style.height,
        name === "lineNumberOutput"
          ? `${expectedCount * lineHeight - 1}px`
          : `${expectedCount * lineHeight}px`,
      );
      assert.equal(layer.style.transform, `translate(0px, ${transformY}px)`);
    }
  }

  controller.startIndex = 11;
  controller.offsetY = 0;
  controller.applyOutputTransform();
  const transformY =
    (controller.renderStartIndex - controller.startIndex) * lineHeight;
  assert.equal(
    controller.editor.output.style.transform,
    `translate(0px, ${transformY}px)`,
  );
  assert.equal(controller.getRenderedLayerHeight(), expectedCount * lineHeight);
});

test("scrollTo uses zero-based display rows and converts horizontal-only cursor rows", () => {
  const observed = [];
  const OutputScroller = loadGlobal("src/js/scrollers/Output.Scroller.js", "OutputScroller", {
    realColumnToViewColumn: (line, column) => { observed.push([line, column]); return column; },
  });
  const scroller = Object.create(OutputScroller.prototype);
  const lines = [new LineNode("first"), new LineNode("\tsecond-long"), new LineNode("last")];
  const state = {
    lines, startIndex: 0, offsetX: 0, offsetY: 0, maxLineLength: 20,
    getDisplayRow: (index) => index === 1 ? { documentIndex: 2 } : { documentIndex: index },
    markDirtyAll() {}, refreshOutput() {}, refreshNumberLines() {},
  };
  scroller.lineController = state;
  scroller.editor = {
    letterSize: 1,
    cursorController: { row: 2, updateCaretPosition() {} },
    selectController: { refreshSelectPositions() {} },
    searchController: { refreshSelectionDOM() {} },
    highlightController: { lineNodes: new Map(), refresh() {} },
  };
  scroller.marginChars = 0;
  scroller.getTotalScrollLines = () => 3;
  scroller.getMaxStartIndex = () => 2;
  scroller.getVisibleHorizontalWidth = () => 5;
  scroller.getVerticalScrollRatioFromState = () => 0;
  scroller.getHorizontalScrollRatioFromState = () => 0;
  scroller.applyScrollTransform = () => {};
  scroller.applyHorizontalScrollFromRatio = () => {};
  scroller.vScroller = { setScrollRatio() {}, refresh() {} };
  scroller.hScroller = { setScrollRatio() {}, refresh() {} };
  scroller.scrollTo(undefined, 6);
  assert.equal(observed[0][0], "\tsecond-long");
  scroller.scrollTo(1, 4);
  assert.equal(observed[1][0], "last");
  assert.equal(state.startIndex, 1);
});

test("async highlighting preserves the partial renderer horizontal slice", () => {
  const HighlightController = loadGlobal(
    "src/js/controller/HighlightController.js",
    "HighlightController",
    { NSHClient: class {} },
  );
  const fullText = "LINE-003-abcdefghijklmnopqrstuvwxyz";
  const parent = element("section");
  parent.style.transform = "translate(0px, 0px)";
  const renderedLine = element();
  parent.appendChild(renderedLine);
  let renderedText = null;
  let renderedTokens = null;
  const controller = Object.create(HighlightController.prototype);
  controller.lineNodes = new Map([[0, renderedLine]]);
  controller.editor = {
    lineController: {
      startIndex: 0,
      offsetX: 10,
      lines: [new LineNode(fullText)],
      getSlicedLine(text) { return { text: text.slice(this.offsetX), startChar: this.offsetX }; },
      getVisibleTokens(tokens, slice) {
        return tokens.map((token) => ({
          ...token,
          value: token.value.slice(slice.startChar),
          column: 1,
        }));
      },
    },
    writerController: {
      textToOBJ(text, tokens) {
        renderedText = text;
        renderedTokens = tokens;
        return { text, tokens };
      },
    },
  };

  const originalParent = renderedLine.parentElement;
  assert.equal(
    controller.applyHighlightToLine(0, [
      { column: 1, value: fullText, className: "identifier" },
    ]),
    true,
  );
  assert.equal(renderedText, fullText.slice(10));
  assert.equal(renderedTokens[0].value, fullText.slice(10));
  assert.equal(renderedLine.parentElement, originalParent);
  assert.equal(parent.style.transform, "translate(0px, 0px)");

  controller.editor.lineController.offsetX = 0;
  controller.applyHighlightToLine(0, [
    { column: 1, value: fullText, className: "identifier" },
  ]);
  assert.equal(renderedText, fullText);
});

test("async highlighting preserves an ellipsis only while its folding range stays collapsed", () => {
  const HighlightController = loadGlobal(
    "src/js/controller/HighlightController.js",
    "HighlightController",
    { NSHClient: class {} },
  );
  const lineNode = element();
  const foldIndicator = element("button");
  lineNode.appendChild(foldIndicator);
  lineNode.querySelector = (selector) =>
    selector === ".editor-fold-indicator" && lineNode.children.includes(foldIndicator)
      ? foldIndicator
      : null;
  const documentLine = new LineNode("function outer() {");
  let collapsed = true;
  const controller = Object.create(HighlightController.prototype);
  controller.lineNodes = new Map([[0, lineNode]]);
  controller.editor = {
    foldingController: { getRangeStartingAt: () => ({ collapsed }) },
    lineController: {
      lines: [documentLine],
      getSlicedLine(text) { return { text, displayText: text }; },
      getVisibleTokens(tokens) { return tokens; },
    },
    writerController: { textToOBJ: (text) => ({ text }) },
  };

  assert.equal(controller.applyHighlightToLine(0, [{ column: 1, value: documentLine.getText() }]), true);
  assert.equal(lineNode.children.includes(foldIndicator), true,
    "syntax highlighting must not remove the folded line's ellipsis");

  collapsed = false;
  assert.equal(controller.applyHighlightToLine(0, [{ column: 1, value: documentLine.getText() }]), true);
  assert.equal(lineNode.children.includes(foldIndicator), false,
    "an expanded range must not keep a stale ellipsis");
});

test("late highlighting paints the current horizontal slice after its slot was remapped", () => {
  const HighlightController = loadGlobal(
    "src/js/controller/HighlightController.js",
    "HighlightController",
    { NSHClient: class {} },
  );
  const fullText = "abcdefghijABCDEFGHIJ";
  const oldNode = element();
  oldNode.dataset = { line: "0", renderGeneration: "1" };
  const currentNode = element();
  currentNode.dataset = { line: "0", renderGeneration: "1" };
  const lineNode = new LineNode(fullText);
  const controller = Object.create(HighlightController.prototype);
  controller.lineNodes = new Map([[0, currentNode]]);
  controller.editor = {
    lineController: {
      lines: [lineNode],
      getSlicedLine(text) {
        return { text: text.slice(10), displayText: text.slice(10), startChar: 10, endChar: text.length };
      },
      getVisibleTokens(tokens, slice) {
        return tokens.map((token) => ({ ...token, value: token.value.slice(slice.startChar), column: 1 }));
      },
    },
    writerController: {
      textToOBJ: (text) => ({ text }),
    },
  };
  currentNode.replaceChildren = (...children) => { currentNode.children = children; };
  oldNode.replaceChildren = () => { throw new Error("stale slot must not be written"); };

  assert.equal(controller.applyHighlightToLine(
    0,
    [{ column: 1, value: fullText, className: "identifier" }],
    oldNode,
    "1",
  ), true);
  assert.equal(currentNode.children[0].text, fullText.slice(10));
});

test("cursor follows visual columns right and returns left without jitter", () => {
  const { editor, file } = createEditor("\tabcdefghijklmnopqrstuvwxyz");
  let offsetX = 0;
  editor.output.clientWidth = 100;
  editor.lineController.offsetX = 0;
  editor.lineController.outputScroller = {
    getVisibleHorizontalWidth: () => 100,
    setHorizontalOffset(value) {
      const changed = value !== offsetX;
      offsetX = value;
      editor.lineController.offsetX = value;
      return changed;
    },
  };
  const viewColumn = (line, column) => {
    let result = 0;
    for (const char of line.slice(0, column)) result += char === "\t" ? 4 : 1;
    return result;
  };
  const CursorController = loadGlobal("src/js/controller/CursorController.js", "CursorController", {
    roundX: Math.round, roundY: Math.round,
    realColumnToViewColumn: viewColumn,
    viewColumnToRealColumn: (_line, column) => column,
  });
  const cursor = new CursorController(editor);
  editor.cursorController = cursor;
  file.row = 1;
  file.column = 20;
  cursor.ensureCursorVisible();
  assert.ok(offsetX > 0);
  const stableOffset = offsetX;
  cursor.ensureCursorVisible();
  assert.equal(offsetX, stableOffset);
  file.column = 0;
  cursor.ensureCursorVisible();
  assert.equal(offsetX, 0);
});

test("a rapid unshifted click clears selection state and its DOM", () => {
  const { editor, file } = createEditor("old selection\nnew target");
  const selectionNode = element();
  selectionNode.style.display = "";
  editor.selectOutput = { children: [selectionNode] };
  editor.output = element();
  editor.cD = element();
  editor.cursorController.onClick = () => ({ row: 2, column: 2 });
  file._selectedLines = new Map([[0, { startCol: 1, length: 3 }]]);
  file.containsSelected = "old";
  file.startSelect = { row: 1, column: 0 };
  file.endSelect = { row: 1, column: 3 };
  file.lastClickTime = Date.now();
  file.clickCount = 0;
  const SelectController = loadGlobal("src/js/controller/SelectController.js", "SelectController", {
    addEvent() {}, Events: { ON_SELECT: "select" }, document: { createElement: element },
  });
  const selection = new SelectController(editor);
  editor.selectController = selection;
  selection.mouseDown({ button: 0, shiftKey: false });

  assert.equal(selection.hasActiveSelection(), false);
  assert.equal(selection.containsSelected, "");
  assert.equal(selectionNode.style.display, "none");
  assert.equal(selection.startSelect.row, file.row);
  assert.equal(selection.startSelect.column, file.column);
});

test("dragging after a double click on an empty line keeps a valid anchor", () => {
  const { editor, file } = createEditor("\nsecond line");
  editor.selectOutput = element();
  editor.output = element();
  editor.cD = element();
  editor.cursorController.onClick = () => ({ row: file.row, column: file.column });
  editor.cursorController.getViewPosition = (row, column) => ({ row, column });
  file._selectedLines = new Map();
  file.containsSelected = "";
  file.clickCount = 0;
  file.lastClickTime = Date.now();
  const SelectController = loadGlobal("src/js/controller/SelectController.js", "SelectController", {
    addEvent() {}, Events: { ON_SELECT: "select" }, document: { createElement: element },
  });
  const selection = new SelectController(editor);
  editor.selectController = selection;

  selection.mouseDown({ button: 0, shiftKey: false });
  selection.mouseDown({ button: 0, shiftKey: false });
  assert.equal(selection.clickCount, 2);
  assert.equal(selection.startSelect.row, 1);
  assert.equal(selection.startSelect.column, 0);

  file.column = 4;
  assert.doesNotThrow(() => selection.mouseMove({ button: 0 }));
  assert.equal(selection.endSelect.row, 1);
  assert.equal(selection.endSelect.column, 4);
});

test("document drag keeps selecting outside, auto-scrolls, and stops on mouseup", () => {
  const { editor, file } = createEditor(Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n"));
  file._selectedLines = new Map();
  file.containsSelected = "";
  file.clickCount = 0;
  file.lastClickTime = 0;
  const listeners = new Map();
  const documentTarget = {
    createElement: element,
    addEventListener(type, listener) { listeners.set(type, listener); },
  };
  const windowTarget = { addEventListener(type, listener) { listeners.set(`window:${type}`, listener); } };
  let nextFrame = 1;
  const frames = new Map();
  const cancelled = [];
  const requestFrame = (callback) => { const id = nextFrame++; frames.set(id, callback); return id; };
  const cancelFrame = (id) => { cancelled.push(id); frames.delete(id); };
  editor.output = element();
  editor.cD = element();
  editor.selectOutput = element();
  editor.domManager.getOutputRect = () => ({ left: 10, top: 10, right: 110, bottom: 110, width: 100, height: 100 });
  editor.lineController.startIndex = 0;
  editor.lineController.offsetX = 0;
  editor.lineController.outputScroller = {
    setHorizontalOffset(value) { editor.lineController.offsetX = Math.max(0, value); return true; },
  };
  editor.lineController.scrollTo = (row) => { editor.lineController.startIndex = Math.max(0, Math.min(row, 110)); };
  editor.cursorController.onClick = (event) => {
    const x = Math.max(10, Math.min(event.clientX, 109));
    const y = Math.max(10, Math.min(event.clientY, 109));
    file.row = Math.min(file.lines.length, editor.lineController.startIndex + Math.floor((y - 10) / 20) + 1);
    file.column = Math.min(file.lines[file.row - 1].getText().length, Math.floor((x - 10) / 10) + editor.lineController.offsetX);
  };
  editor.cursorController.getViewPosition = (row, column) => ({ row, column });
  const SelectController = loadGlobal("src/js/controller/SelectController.js", "SelectController", {
    addEvent(type, listener, target = documentTarget) {
      for (const item of Array.isArray(target) ? target : [target]) item.addEventListener(type, listener);
    },
    Events: { ON_SELECT: "select" }, document: documentTarget, window: windowTarget,
    requestAnimationFrame: requestFrame, cancelAnimationFrame: cancelFrame,
  });
  const selection = new SelectController(editor);
  editor.selectController = selection;

  selection.mouseDown({ button: 0, shiftKey: false, clientX: 20, clientY: 20 });
  listeners.get("mousemove")({ clientX: 150, clientY: 150 });
  assert.ok(selection.endSelect.row > 1);
  assert.equal(frames.size, 1);
  const frame = frames.values().next().value;
  frames.clear();
  frame();
  assert.ok(editor.lineController.startIndex > 0);
  assert.ok(editor.lineController.offsetX > 0);
  assert.ok(selection.endSelect.row > 5);

  listeners.get("mouseup")({ clientX: 150, clientY: 150 });
  const stoppedEnd = { ...selection.endSelect };
  const stoppedScroll = editor.lineController.startIndex;
  listeners.get("mousemove")({ clientX: 150, clientY: 150 });
  assert.equal(selection.isMouseDown, false);
  assert.deepEqual({ ...selection.endSelect }, stoppedEnd);
  assert.equal(editor.lineController.startIndex, stoppedScroll);
  assert.equal(frames.size, 0);
  assert.ok(cancelled.length <= 1);

  editor.lineController.startIndex = 4;
  editor.lineController.offsetX = 4;
  selection.mouseDown({ button: 0, shiftKey: false, clientX: 50, clientY: 50 });
  listeners.get("mousemove")({ clientX: 0, clientY: 0 });
  const reverseFrame = frames.values().next().value;
  frames.clear();
  reverseFrame();
  assert.ok(editor.lineController.startIndex < 4);
  assert.ok(editor.lineController.offsetX < 4);
  assert.ok(selection.endSelect.row >= 1);
  listeners.get("mouseup")({ clientX: 0, clientY: 0 });
});

test("programmatic vertical and horizontal viewport rebuilds refresh highlighting last", () => {
  const OutputScroller = loadGlobal("src/js/scrollers/Output.Scroller.js", "OutputScroller", {
    realColumnToViewColumn: (_line, column) => column,
  });
  const calls = [];
  const scroller = Object.create(OutputScroller.prototype);
  scroller.marginChars = 10;
  scroller.editor = {
    letterSize: 10,
    cursorController: { row: 1, updateCaretPosition: () => calls.push("caret") },
    selectController: { refreshSelectPositions: () => calls.push("selection") },
    searchController: { refreshSelectionDOM: () => calls.push("search") },
    highlightController: { lineNodes: new Map(), refresh: () => calls.push("highlight") },
  };
  scroller.lineController = {
    lines: Array.from({ length: 500 }, (_, i) => new LineNode(`const value${i} = ${i};`)),
    startIndex: 0, offsetY: 0, offsetX: 0, maxLineLength: 500, maxLines: 10,
    markDirtyAll: () => calls.push("dirty"),
    refreshOutput: () => calls.push("output"),
    refreshNumberLines: () => calls.push("numbers"),
    getLineHeight: () => 20,
  };
  scroller.getTotalScrollLines = () => 500;
  scroller.getEffectiveTotalLines = () => 500;
  scroller.getVisibleHorizontalWidth = () => 100;
  scroller.applyScrollTransform = () => calls.push("transform");
  scroller.vScroller = { setScrollRatio() {}, refresh: () => calls.push("vertical-scroller") };
  scroller.hScroller = { setScrollRatio() {}, refresh: () => calls.push("horizontal-scroller") };

  scroller.scrollTo(200);
  assert.ok(calls.indexOf("dirty") < calls.indexOf("output"));
  assert.ok(calls.indexOf("output") < calls.indexOf("highlight"));
  assert.equal(calls.at(-1), "highlight");

  calls.length = 0;
  assert.equal(scroller.setHorizontalOffset(20), true);
  assert.ok(calls.indexOf("dirty") < calls.indexOf("output"));
  assert.equal(calls.at(-1), "highlight");
});

test("Select All stores one logical range and renders only viewport-clipped rectangles", () => {
  const SelectController = loadGlobal(
    "src/js/controller/SelectController.js",
    "SelectController",
    { document: { createElement: element }, Events: { ON_SELECT: "select" } },
  );
  const lineText = "x".repeat(1_000_000);
  const file = {
    lines: [{ getText: () => lineText }],
    _selectedLines: new Map(),
    _selectionRange: null,
    _selectionTextCache: null,
    containsSelected: "",
  };
  const selectOutput = element();
  const editor = {
    tabManager: { activeFile: file },
    selectOutput,
    events: { callEvent() {} },
    lineController: {
      lines: file.lines,
      startIndex: 0,
      offsetX: 900_000,
      renderedLineCount: 5,
      maxViewLines: 5,
      maxCharactersPerLine: 20,
      getDisplayLineCount: () => 1,
      getDisplayRow: (index) => ({ documentIndex: index }),
    },
    cursorController: {
      getViewPosition: (_row, column) => ({ column }),
      columnToX: (column) => 50 + (column - 1 - 900_000) * 10,
      rowToY: () => 23,
      mpY: 20,
      setCursorPosition() {},
      getPosition: (_row, column) => ({ column }),
    },
    letterSize: 10,
  };
  const select = Object.create(SelectController.prototype);
  select.editor = editor;
  select.selectionFastNodes = new WeakMap();

  select.selectAll(false);
  assert.equal(file._selectedLines.size, 0);
  assert.equal(JSON.stringify(file._selectionRange), JSON.stringify({
    start: { row: 1, column: 0 },
    end: { row: 1, column: 1_000_000 },
  }));
  assert.equal(file._selectionTextCache, null);
  assert.equal(selectOutput.children.length, 1);
  assert.ok(parseFloat(selectOutput.children[0].style.width) <= 200);
  assert.equal(select.getSelectedText().length, 1_000_000);
});

test("selection DOM refresh is a no-op once an empty selection is hidden", () => {
  const SelectController = loadGlobal(
    "src/js/controller/SelectController.js",
    "SelectController",
    { Events: { ON_SELECT: "select" } },
  );
  const node = element();
  const editor = {
    tabManager: {
      activeFile: { _selectedLines: new Map(), _selectionRange: null },
    },
    selectOutput: { children: [node] },
    lineController: {
      startIndex: 0,
      getDisplayRow() { throw new Error("idle selection must not scan visible rows"); },
    },
  };
  const select = Object.create(SelectController.prototype);
  select.editor = editor;
  select.selectionFastNodes = new WeakMap();
  select.selectionDOMVisible = true;

  select.refreshSelectionDOM();
  assert.equal(node.style.display, "none");
  assert.equal(select.selectionDOMVisible, false);

  select.refreshSelectionDOM();
});

test("drag selections keep one logical range and materialize text only on demand", () => {
  const SelectController = loadGlobal(
    "src/js/controller/SelectController.js",
    "SelectController",
    { Events: { ON_SELECT: "select" } },
  );
  const lines = ["first", "middle", "last"].map((text) => ({ getText: () => text }));
  const file = {
    lines,
    _selectedLines: new Map(),
    _selectionRange: null,
    _selectionTextCache: null,
    containsSelected: "",
  };
  let payload;
  const editor = {
    tabManager: { activeFile: file },
    events: { callEvent: (_event, value) => { payload = value; } },
    lineController: { lines },
    cursorController: {
      normalizePosition: (row, column) => ({ row, column }),
      setCursorPosition() {},
    },
  };
  const select = Object.create(SelectController.prototype);
  select.editor = editor;
  select.startSelect = null;
  select.endSelect = null;
  select.refreshSelectionDOM = () => {};

  select.setSelection({ row: 1, column: 2 }, { row: 3, column: 2 });
  assert.equal(file._selectedLines.size, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(file._selectionRange)), {
    start: { row: 1, column: 2 },
    end: { row: 3, column: 2 },
  });
  assert.equal(file._selectionTextCache, null);
  assert.equal(select.getSelectedText(), "rst\nmiddle\nla");
  assert.equal(select.getSelectionLength(), 13);
  assert.equal(payload.contains, "rst\nmiddle\nla");
  assert.equal(file._selectionTextCache, "rst\nmiddle\nla");
});

test("File Explorer distinguishes no workspace, empty workspace and files", () => {
  class Sidebar {}
  const document = { createElement: element };
  const FileExplorer = loadGlobal("src/js/sidebar/FileExplorer.Sidebar.js", "FileExplorer", {
    Sidebar, FileOperations: class {}, NCEPath, document, window: { api: {} },
    USERCONFIG_FILE_ICONS: {}, USERCONFIG_FOLDER_ICON: "folder",
    FileIconResolver: loadGlobal("src/js/core/FileIconResolver.js", "FileIconResolver"),
    buildFileContextMenu() {}, buildFolderContextMenu() {},
    buildBackgroundContextMenu() {}, buildProjectContextMenu() {},
  });
  const explorer = Object.create(FileExplorer.prototype);
  const fastNodes = new WeakMap();
  Object.assign(explorer, {
    activeFilePath: null, projectName: "", projectExpanded: true, files: [], rootPath: "",
    editor: {
      tabManager: { getFileByPath: () => null },
      contextMenuManager: { openContextMenu() {} },
      domManager: {
        wrapFastNode(node) {
          let fast = fastNodes.get(node);
          if (!fast) { fast = new FastDOMNode(node); fastNodes.set(node, fast); }
          return fast;
        },
      },
    },
    refresh() {}, selectFolder() {},
  });

  let rendered = explorer.render();
  assert.match(visibleText(rendered), /Open Folder/);
  explorer.rootPath = "/tmp/project";
  explorer.projectName = "project";
  rendered = explorer.render();
  assert.match(visibleText(rendered), /Folder empty/);
  assert.doesNotMatch(visibleText(rendered), /Open Folder/);
  explorer.files = [{ name: "a.js", type: "file", path: "/tmp/project/a.js" }];
  rendered = explorer.render();
  assert.doesNotMatch(visibleText(rendered), /Folder empty|Open Folder/);
});
