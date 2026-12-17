const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobals, createLine } = require("./helpers/runtime");

const strokes = [];
class TestPath2D {
  constructor() {
    this.lines = [];
  }
  moveTo(x, y) {
    this.lines.push([x, y]);
  }
  lineTo(x, y) {
    this.lines.push([x, y]);
  }
}

let tabWidth = 2;
let enabled = true;
const loadIndentationGuideController = (devicePixelRatio) => loadGlobals(
  [
    "src/js/types/TextPositionIndex.js",
    "src/js/controller/IndentationGuideController.js",
  ],
  "IndentationGuideController",
  {
    SETTINGS_GET(key) {
      if (key === "editor.tabWidth") return tabWidth;
      if (key === "editor.indentationGuides") return enabled;
      return undefined;
    },
    Path2D: TestPath2D,
    devicePixelRatio,
    getComputedStyle() {
      return { getPropertyValue: (key) => key };
    },
  },
);
const IndentationGuideController = loadIndentationGuideController(1);
const RetinaIndentationGuideController = loadIndentationGuideController(2);

function makeFixture(
  source,
  options = {},
  ControllerClass = IndentationGuideController,
) {
  const lines = source.split("\n").map(createLine);
  const file = { lines };
  const calls = [];
  const context = {
    setTransform() {},
    clearRect() {},
    stroke(path) {
      strokes.push({
        color: this.strokeStyle,
        lineWidth: this.lineWidth,
        lines: [...path.lines],
      });
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width: 240, height: 120 }),
    getContext: () => context,
  };
  const editor = {
    baseX: 40,
    letterSize: 10,
    posY: 20,
    editorOBJ: { clientWidth: 240, clientHeight: 120 },
    domManager: { getLetterWidth: () => options.letterWidth || 10 },
    tabManager: { activeFile: file },
    cursorController: {
      row: options.cursorRow || 1,
      column: options.cursorColumn || 0,
      getViewPosition(_row, column) { return { column }; },
    },
    lineController: {
      lines,
      startIndex: options.startIndex || 0,
      offsetX: options.offsetX || 0,
      offsetY: options.offsetY || 0,
      getLineHeight: () => options.lineHeight || 20,
      getViewportHeight: () => options.viewportHeight || 60,
      getDisplayLineCount: () => options.displayDocumentIndexes?.length ?? lines.length,
      getDisplayRow(index) {
        calls.push(index);
        const documentIndex = options.displayDocumentIndexes?.[index] ?? index;
        const line = lines[documentIndex];
        return line
          ? { text: line.getText(), documentIndex }
          : null;
      },
      getDisplayIndexForCursor(row) {
        if (!options.displayDocumentIndexes) return row - 1;
        return options.displayDocumentIndexes.indexOf(row - 1);
      },
    },
  };
  if (options.displayDocumentIndexes) {
    editor.foldingController = {
      getVisibleFolds: () => [{ start: 0, endExclusive: 3 }],
    };
  }
  editor.lineController.editor = editor;
  const controller = new ControllerClass(editor, canvas);
  return { controller, editor, file, canvas, calls };
}

function strokeSegments(color = null) {
  return strokes
    .filter((stroke) => color === null || stroke.color === color)
    .flatMap((stroke) => {
      const segments = [];
      for (let index = 0; index + 1 < stroke.lines.length; index += 2) {
        segments.push({
          color: stroke.color,
          from: stroke.lines[index],
          to: stroke.lines[index + 1],
        });
      }
      return segments;
    });
}

test("draws every zero-based guide continuously across blank lines", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, file } = makeFixture(
    "root\n  child\n    nested\n\n    sibling\nrootEnd",
  );

  controller.refresh();

  assert.deepEqual(
    Array.from(controller.visibleRows, (row) => row.depth),
    [0, 1, 2, 2],
  );
  assert.deepEqual(
    Array.from(controller.visibleRows, (row) => controller.getDrawableGuideDepth(row)),
    [0, 1, 2, 2],
  );
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].color, "--editor-indent-guide");
  assert.equal(strokes[0].lineWidth, 1);
  assert.deepEqual(strokeSegments().map(({ from }) => from), [
    [40.5, 20],
    [40.5, 40],
    [60.5, 40],
    [40.5, 60],
    [60.5, 60],
  ]);
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === 60)
      .map(({ from, to }) => [from, to]),
    [
      [[40.5, 60], [40.5, 80]],
      [[60.5, 60], [60.5, 80]],
    ],
    "all guides shared by the surrounding rows continue through the blank row",
  );
  assert.equal(file.lines.map((line) => line.getText()).join("\n"),
    "root\n  child\n    nested\n\n    sibling\nrootEnd");
});

test("folded document gaps split guide and active-highlight scopes", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture(
    "  folded header\n    hidden child\n  hidden close\n    visible child\n    visible sibling",
    { displayDocumentIndexes: [0, 3, 4], cursorRow: 4 },
  );

  controller.refresh();

  assert.deepEqual(
    Array.from(controller.visibleRows, (row) => [row.displayIndex, row.breakBefore]),
    [[0, false], [1, true], [2, false]],
  );
  const active = controller.getActiveGuideBlock(1, 2);
  assert.equal(active.startIndex, 1, "active guide scope starts after the hidden document gap");
  assert.equal(active.previousBoundaryIndex, null);
  assert.equal(editor.lineController.getDisplayLineCount(), 3);
});

test("does not draw a guide on blank lines outside an indented block", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller } = makeFixture("root\n\nroot end");

  controller.refresh();

  const blankRow = controller.visibleRows[1];
  assert.equal(blankRow.info.blank, true);
  assert.equal(controller.getDrawableGuideDepth(blankRow), 0);
  assert.deepEqual(strokeSegments(), []);
});

test("whitespace-only rows keep their content and inherit every shared guide", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor, file } = makeFixture(
    `root\n${" ".repeat(8)}child\n${" ".repeat(4)}\n\t\t\n${" ".repeat(8)}sibling`,
    { cursorRow: 3, viewportHeight: 100 },
  );

  controller.refresh();

  const spaceBlank = controller.visibleRows[2];
  const tabBlank = controller.visibleRows[3];
  assert.equal(spaceBlank.info.blank, true);
  assert.equal(tabBlank.info.blank, true);
  assert.equal(controller.getDrawableGuideDepth(spaceBlank), 4);
  assert.equal(controller.getDrawableGuideDepth(tabBlank), 4);
  assert.equal(controller.getActiveGuideDepth(), 4);
  for (const row of [spaceBlank, tabBlank]) {
    const blankSegments = strokeSegments().filter(({ from }) => from[1] === row.top);
    assert.deepEqual(blankSegments.map(({ from }) => from[0]), [40.5, 60.5, 80.5, 100.5]);
  }
  assert.equal(file.lines.map((line) => line.getText()).join("\n"),
    `root\n${" ".repeat(8)}child\n${" ".repeat(4)}\n\t\t\n${" ".repeat(8)}sibling`);

  strokes.length = 0;
  editor.cursorController.row = 4;
  controller.refreshActive();
  assert.equal(controller.getActiveGuideDepth(), 4);
  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active")
      .filter(({ from }) => from[1] === tabBlank.top)
      .map(({ from }) => from[0]),
    [100.5],
    "the active innermost guide stays continuous across a tabs-only cursor row",
  );
});

test("uses configured tab columns for mixed spaces and tabs", () => {
  tabWidth = 4;
  enabled = true;
  strokes.length = 0;
  const { controller } = makeFixture("root\n\tchild\n \t nested");

  controller.refresh();

  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.depth), [0, 1, 1]);
  assert.equal(strokes[0].lines.length, 4);
  assert.ok(strokes[0].lines.every(([x]) => x === 40.5));
});

test("highlights the first guide at the code edge without entering the gutter", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller } = makeFixture(
    "root\n  child\n  sibling\nroot end",
    { cursorRow: 2, cursorColumn: 2, viewportHeight: 100 },
  );

  controller.refresh();

  assert.equal(controller.getActiveGuideDepth(), 1);
  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active").map(({ from, to }) => [from, to]),
    [
      [[40.5, 20], [40.5, 40]],
      [[40.5, 40], [40.5, 60]],
    ],
    "the zero-index guide is active throughout the one-level block",
  );
  assert.ok(strokeSegments().every(({ from }) => from[0] >= 40),
    "guides never extend into the line number gutter");
  assert.ok(!strokeSegments().some(({ from }) => from[1] === 0 || from[1] === 60),
    "unindented rows do not receive guides");
});

test("keeps guide strokes to one physical pixel on Retina displays", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, canvas } = makeFixture(
    "    child",
    {},
    RetinaIndentationGuideController,
  );

  controller.refresh();

  assert.equal(canvas.width, 480);
  assert.equal(strokes[0].lineWidth, 0.5);
  assert.ok(strokes[0].lines.every(([x]) => x === 60.25));
});

test("highlights the guide for the cursor indentation without rebuilding rows", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor, calls } = makeFixture(
    "root\n  child\n    nested\n      deepest\n      sibling\n        body",
    { cursorRow: 4, cursorColumn: 7, viewportHeight: 100 },
  );

  controller.refresh();
  const initialReads = calls.length;
  strokes.length = 0;
  editor.cursorController.row = 5;
  editor.cursorController.column = 7;
  controller.refreshActive();

  assert.equal(calls.length, initialReads);
  assert.deepEqual(strokes.map((stroke) => stroke.color), [
    "--editor-indent-guide",
    "--editor-indent-guide-active",
  ]);
  assert.ok(strokes[1].lines.some(([x]) => x === 80.5));
});

test("highlight stays within one of two independent blocks at the same indentation", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture(
    [
      "for i in range(10):",
      "    value = i",
      "    print(value)",
      "result = 0",
      "for j in range(10):",
      "    value = j",
      "    result += value",
      "done()",
    ].join("\n"),
    { cursorRow: 6, cursorColumn: 12, viewportHeight: 160 },
  );

  controller.refresh();

  let activeSegments = strokeSegments("--editor-indent-guide-active");
  assert.deepEqual(activeSegments.map(({ from }) => from[1]), [100, 120]);
  assert.ok(strokeSegments("--editor-indent-guide")
    .some(({ from }) => from[1] === 20 && from[0] === 60.5));
  assert.ok(strokeSegments("--editor-indent-guide")
    .some(({ from }) => from[1] === 40 && from[0] === 60.5));

  strokes.length = 0;
  editor.cursorController.row = 2;
  controller.refreshActive();
  activeSegments = strokeSegments("--editor-indent-guide-active");
  assert.deepEqual(activeSegments.map(({ from }) => from[1]), [20, 40]);
  assert.ok(!activeSegments.some(({ from }) => from[1] === 100 || from[1] === 120));
});

test("an outer active guide continues through its child block while a child guide stays local", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture(
    [
      "root",
      "    outer statement",
      "        nested statement",
      "        nested sibling",
      "    outer sibling",
      "root end",
    ].join("\n"),
    { cursorRow: 2, cursorColumn: 18, viewportHeight: 120 },
  );

  controller.refresh();

  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active").map(({ from }) => from[1]),
    [20, 40, 60, 80],
    "the parent guide continues through nested rows to the parent's dedent",
  );

  strokes.length = 0;
  editor.cursorController.row = 3;
  editor.cursorController.column = 22;
  controller.refreshActive();
  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active").map(({ from }) => from[1]),
    [40, 60],
    "the child guide stops at the nested block's own dedent",
  );
  assert.ok(strokeSegments("--editor-indent-guide").some(({ from }) => from[1] === 20));
  assert.ok(strokeSegments("--editor-indent-guide").some(({ from }) => from[1] === 80));
});

test("multiple blank cursor rows keep shared guides continuous and active", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture(
    ["root", "for item in items:", "    first", "", "    ", "    second", "after"].join("\n"),
    { cursorRow: 3, cursorColumn: 1, viewportHeight: 140 },
  );

  controller.refresh();

  assert.equal(controller.getActiveGuideDepth(), 1);
  const blankRows = controller.visibleRows.filter((row) => row.info.blank);
  assert.equal(blankRows.length, 2);
  for (const row of blankRows) {
    assert.deepEqual(
      strokeSegments("--editor-indent-guide").filter(({ from }) => from[1] === row.top)
        .map(({ from }) => from[0]),
      [60.5],
      "the non-active nested guide remains continuous through both blank rows",
    );
    assert.ok(strokeSegments("--editor-indent-guide-active").some(
      ({ from }) => from[0] === 40.5 && from[1] === row.top,
    ));
  }
  assert.ok(blankRows.every((row) => strokeSegments("--editor-indent-guide-active").some(
    ({ from }) => from[0] === 40.5 && from[1] === row.top,
  )), "zero-based guide level 0 remains active through the whole blank run");

  strokes.length = 0;
  editor.cursorController.column = 4;
  controller.refreshActive();
  assert.equal(controller.getActiveGuideDepth(), 2);
  assert.ok(blankRows.every((row) => strokeSegments("--editor-indent-guide-active").some(
    ({ from }) => from[0] === 60.5 && from[1] === row.top,
  )), "the nested active guide remains continuous through the whole blank run");
});

test("blank guides stop at the next dedent and update when indentation changes", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const source = [
    "root",
    "  outer",
    "    nested",
    "        ",
    "    sibling",
    "  outer sibling",
    "",
    "root end",
  ].join("\n");
  const { controller, file } = makeFixture(source, { viewportHeight: 180 });

  controller.refresh();

  let nestedGap = controller.visibleRows[3];
  const outerGap = controller.visibleRows[6];
  assert.equal(nestedGap.depth, 2);
  assert.equal(controller.getDrawableGuideDepth(nestedGap), 2);
  assert.equal(outerGap.depth, 0);
  assert.equal(controller.getDrawableGuideDepth(outerGap), 0);
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === nestedGap.top)
      .map(({ from }) => from[0]),
    [40.5, 60.5],
    "both levels continue when the surrounding nested rows share them",
  );
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === outerGap.top),
    [],
    "no guide extends past the block's dedent",
  );

  file.lines[4].setText("  sibling");
  controller.invalidateAt(4);
  strokes.length = 0;
  controller.refresh();
  nestedGap = controller.visibleRows[3];
  assert.equal(nestedGap.depth, 1);
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === nestedGap.top)
      .map(({ from }) => from[0]),
    [40.5],
    "the inner guide stops when the following row dedents by one level",
  );

  file.lines[4].setText("root sibling");
  controller.invalidateAt(4);
  strokes.length = 0;
  controller.refresh();
  nestedGap = controller.visibleRows[3];
  assert.equal(nestedGap.depth, 0);
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === nestedGap.top),
    [],
    "all guides stop when the following row dedents to level zero",
  );
  assert.equal(file.lines.map((line) => line.getText()).join("\n"),
    source.replace("    sibling", "root sibling"));
});

test("editing an indentation boundary invalidates the cached active block", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor, file } = makeFixture(
    ["root", "    first", "    second", "root", "    next block"].join("\n"),
    { cursorRow: 2, cursorColumn: 10, viewportHeight: 100 },
  );

  controller.refresh();
  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active").map(({ from }) => from[1]),
    [20, 40],
  );

  file.lines[3].setText("    joined to the first block");
  controller.invalidateAt(3);
  strokes.length = 0;
  controller.refresh();

  assert.deepEqual(
    strokeSegments("--editor-indent-guide-active").map(({ from }) => from[1]),
    [20, 40, 60, 80],
    "the newly indented former boundary joins the active block",
  );
});

test("active guide levels follow a dynamic tab-width change", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller } = makeFixture(
    ["root", " \t    first", " \t    second", "root"].join("\n"),
    { cursorRow: 2, cursorColumn: 12, viewportHeight: 80 },
  );

  controller.refresh();
  assert.ok(strokeSegments("--editor-indent-guide-active")
    .some(({ from }) => from[0] === 80.5));

  tabWidth = 4;
  strokes.length = 0;
  controller.refreshActive();
  assert.ok(strokeSegments("--editor-indent-guide-active")
    .some(({ from }) => from[0] === 80.5));
  assert.ok(!strokeSegments("--editor-indent-guide-active")
    .some(({ from }) => from[0] === 100.5));
});

test("keeps the active block highlighted after its cursor row scrolls away, not in another block", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const lines = [
    "root",
    "    selected",
    ...Array.from({ length: 10 }, (_, index) => `    same block ${index}`),
    "root",
    "    independent block",
    "    another independent row",
  ];
  const { controller, editor } = makeFixture(
    lines.join("\n"),
    { cursorRow: 2, cursorColumn: 1, viewportHeight: 40, lineHeight: 20 },
  );

  controller.refresh();
  assert.ok(controller.visibleRows.some((row) => row.displayIndex === 1));

  editor.lineController.startIndex = 6;
  editor.lineController.offsetX = 1;
  strokes.length = 0;
  controller.refresh();

  assert.ok(controller.visibleRows.every((row) => row.displayIndex !== 1));
  const activeStroke = strokes.find((stroke) => stroke.color === "--editor-indent-guide-active");
  assert.ok(activeStroke, "visible guides retain the cursor's active depth");
  assert.ok(activeStroke.lines.some(([x]) => x === 30.5),
    "the active guide follows horizontal scrolling while the cursor is offscreen");

  editor.lineController.startIndex = lines.length - 2;
  strokes.length = 0;
  controller.refresh();
  assert.ok(controller.visibleRows.some((row) => row.displayIndex === lines.length - 2));
  assert.ok(!strokes.some((stroke) => stroke.color === "--editor-indent-guide-active"),
    "a different block at the same indentation stays in the normal color");
});

test("active refresh rebuilds its viewport after switching files", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture("  child");
  controller.refresh();

  const nextLines = [createLine("    nested")];
  const nextFile = { lines: nextLines };
  editor.tabManager.activeFile = nextFile;
  editor.lineController.lines = nextLines;
  editor.lineController.getDisplayLineCount = () => nextLines.length;
  editor.lineController.getDisplayRow = (index) => {
    const line = nextLines[index];
    return line ? { text: line.getText(), documentIndex: index } : null;
  };
  editor.cursorController.row = 1;

  controller.refreshActive();

  assert.equal(controller.cacheFile, nextFile);
  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.depth), [2]);
});

test("recomputes edited indentation and shifts guides with horizontal scrolling", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, file, editor } = makeFixture(
    `${" ".repeat(12)}deep`,
    { viewportHeight: 20, offsetX: 4 },
  );

  controller.refresh();
  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.depth), [6]);
  assert.ok(strokes.every((stroke) => stroke.lines.every(([x]) => x >= 0 && x <= 240)));

  file.lines[0].setText("   deep");
  editor.lineController.startIndex = 0;
  controller.invalidateAt(0);
  controller.refresh();
  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.depth), [1]);
  assert.equal(strokes.at(-1).lines.length, 2);
});

test("uses only viewport rows and updates vertical scrolling and line geometry", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const source = Array.from({ length: 200 }, (_, index) =>
    index % 2 ? "   child" : "root",
  ).join("\n");
  const { controller, calls, editor } = makeFixture(source, {
    cursorRow: 102,
    startIndex: 100,
    viewportHeight: 40,
    lineHeight: 30,
    letterWidth: 12,
  });

  controller.refresh();

  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.displayIndex), [100, 101, 102]);
  assert.deepEqual([100, 101, 102].map((index) => controller.lineInfoCache.has(editor.lineController.lines[index])),
    [true, true, true], "visible indentation metrics stay cached by their LineNodes");
  assert.ok(calls.length <= 3, `expected viewport-only reads, saw ${calls.length}: ${calls.join(",")}`);
  assert.equal(controller.visibleRows[1].top, 30);
  assert.ok(strokes[0].lines.every(([x]) => x === 40.5));
  assert.equal(editor.cursorController.row, 102);

  editor.lineController.startIndex = 101;
  editor.lineController.offsetX = 1;
  calls.length = 0;
  controller.refresh();
  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.displayIndex), [101, 102, 103]);
  assert.ok(calls.length <= 3);
  assert.ok(strokes.at(-1).lines.every(([x]) => x === 28.5));
});

test("clears the canvas when disabled", () => {
  tabWidth = 2;
  enabled = false;
  strokes.length = 0;
  const { controller } = makeFixture("  child");

  controller.refresh();

  assert.equal(controller.visibleRows.length, 0);
  assert.deepEqual(strokes, []);
  enabled = true;
});

// Regression: the guide canvas is a separate layer above the editor surface.
// Closing the last tab hides the text layers but used to leave the guides
// painted, so they showed over the empty menu. LineController.hide() is the
// path the editor takes when the last tab closes, so it has to clear them too.
test("hiding the line controller clears the indentation guides", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture("  child\n    deeper");
  const cleared = [];
  controller.clear = () => cleared.push(true);

  editor.tabManager.activeFile = null;
  const LineController = loadLineController();
  const lineController = Object.create(LineController.prototype);
  lineController.editor = editor;
  lineController.indentationGuides = controller;
  lineController.lineNumberFast = { removeChildren() {}, setDisplay() {} };
  lineController.outputFast = { removeChildren() {}, setDisplay() {} };
  lineController.selectOutputFast = { removeChildren() {} };
  lineController.outputScroller = { hide() {} };
  editor.lineController = lineController;

  lineController.hide();

  assert.deepEqual(cleared, [true], "the guide canvas is cleared when the editor hides");
});

let LineControllerClass = null;
function loadLineController() {
  if (!LineControllerClass) {
    LineControllerClass = loadGlobals(
      [
        "src/js/types/TextPositionIndex.js",
        "src/js/controller/IndentationGuideController.js",
        "src/js/controller/LineController.js",
      ],
      "LineController",
      {
        OutputScroller: class {
          setLineController() {}
          hide() {}
        },
        SETTINGS_GET: () => 2,
        Path2D: TestPath2D,
        devicePixelRatio: 1,
        getComputedStyle() {
          return { getPropertyValue: (key) => key };
        },
      },
    );
  }
  return LineControllerClass;
}
