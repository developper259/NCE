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
      getDisplayLineCount: () => lines.length,
      getDisplayRow(index) {
        calls.push(index);
        const line = lines[index];
        return line
          ? { text: line.getText(), documentIndex: index }
          : null;
      },
      getDisplayIndexForCursor(row) { return row - 1; },
    },
  };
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

test("blank lines keep parent guides and omit their final indentation guide", () => {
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
  assert.equal(controller.getDrawableGuideDepth(controller.visibleRows[3]), 1);
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].color, "--editor-indent-guide");
  assert.equal(strokes[0].lineWidth, 1);
  assert.deepEqual(
    strokeSegments().filter(({ from }) => from[1] === 60),
    [{
      color: "--editor-indent-guide",
      from: [60.5, 60],
      to: [60.5, 80],
    }],
    "the blank row keeps the parent guide and omits the deeper guide",
  );
  assert.equal(file.lines.map((line) => line.getText()).join("\n"),
    "root\n  child\n    nested\n\n    sibling\nrootEnd");
});

test("spaces-only and tabs-only rows keep their content and suppress the final normal and active guide", () => {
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
  assert.equal(controller.getDrawableGuideDepth(spaceBlank), 3);
  assert.equal(controller.getDrawableGuideDepth(tabBlank), 3);
  assert.equal(controller.getActiveGuideDepth(), 3);
  for (const row of [spaceBlank, tabBlank]) {
    const blankSegments = strokeSegments().filter(({ from }) => from[1] === row.top);
    assert.deepEqual(blankSegments.map(({ from }) => from[0]), [60.5, 80.5, 100.5]);
    assert.ok(blankSegments.every(({ color }) => color === "--editor-indent-guide" ||
      color === "--editor-indent-guide-active"));
  }
  assert.equal(file.lines.map((line) => line.getText()).join("\n"),
    `root\n${" ".repeat(8)}child\n${" ".repeat(4)}\n\t\t\n${" ".repeat(8)}sibling`);

  strokes.length = 0;
  editor.cursorController.row = 4;
  controller.refreshActive();
  assert.equal(controller.getActiveGuideDepth(), 3);
  const activeSegments = strokeSegments("--editor-indent-guide-active");
  assert.ok(activeSegments.some(({ from }) => from[1] === tabBlank.top && from[0] === 100.5));
  assert.ok(!activeSegments.some(({ from }) => from[1] === tabBlank.top && from[0] === 120.5),
    "the deepest, unanchored guide is not active on a tabs-only row");
});

test("uses configured tab columns for mixed spaces and tabs", () => {
  tabWidth = 4;
  enabled = true;
  strokes.length = 0;
  const { controller } = makeFixture("root\n\tchild\n \t nested");

  controller.refresh();

  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.depth), [0, 1, 1]);
  assert.equal(strokes[0].lines.length, 2);
  assert.ok(strokes[0].lines.every(([x]) => x === 80.5));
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
    "root\n  child\n    nested\n      deepest\n        body",
    { cursorRow: 4, cursorColumn: 7, viewportHeight: 100 },
  );

  controller.refresh();
  const initialReads = calls.length;
  strokes.length = 0;
  editor.cursorController.row = 5;
  editor.cursorController.column = 8;
  controller.refreshActive();

  assert.equal(calls.length, initialReads);
  assert.deepEqual(strokes.map((stroke) => stroke.color), [
    "--editor-indent-guide",
    "--editor-indent-guide-active",
  ]);
  assert.ok(strokes[1].lines.some(([x]) => x === 100.5));
});

test("keeps the active indentation guide highlighted after its row scrolls away", () => {
  tabWidth = 2;
  enabled = true;
  strokes.length = 0;
  const { controller, editor } = makeFixture(
    [
      "root",
      "    selected",
      "    visible",
      "root",
      "root",
      "    visible after scroll",
      "    another visible row",
    ].join("\n"),
    { cursorRow: 2, cursorColumn: 1, viewportHeight: 40, lineHeight: 20 },
  );

  controller.refresh();
  assert.ok(controller.visibleRows.some((row) => row.displayIndex === 1));

  editor.lineController.startIndex = 5;
  strokes.length = 0;
  controller.refresh();

  assert.ok(controller.visibleRows.every((row) => row.displayIndex !== 1));
  const activeStroke = strokes.find((stroke) => stroke.color === "--editor-indent-guide-active");
  assert.ok(activeStroke, "visible guides retain the cursor's active depth");
  assert.ok(activeStroke.lines.some(([x]) => x === 60.5));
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
  assert.ok(strokes[0].lines.every(([x]) => x >= 0 && x <= 240));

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
  assert.ok(calls.length <= 3);
  assert.equal(controller.visibleRows[1].top, 30);
  assert.ok(strokes[0].lines.every(([x]) => x === 64.5));
  assert.equal(editor.cursorController.row, 102);

  editor.lineController.startIndex = 101;
  editor.lineController.offsetX = 1;
  calls.length = 0;
  controller.refresh();
  assert.deepEqual(Array.from(controller.visibleRows, (row) => row.displayIndex), [101, 102, 103]);
  assert.ok(calls.length <= 3);
  assert.ok(strokes.at(-1).lines.every(([x]) => x === 52.5));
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
