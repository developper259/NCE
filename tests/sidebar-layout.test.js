const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { loadGlobal } = require("./helpers/runtime");

function classSet() {
  const classes = new Set();
  return {
    add(value) { classes.add(value); },
    remove(value) { classes.delete(value); },
    contains(value) { return classes.has(value); },
  };
}

function fixture({ leftWidth = 300, rightWidth = 250, viewportWidth = 1400 } = {}) {
  const frames = [];
  const calls = {
    apply: 0,
    calculate: 0,
    caret: 0,
    editorResize: 0,
    invalidations: [],
    left: 0,
    measure: 0,
    right: 0,
    tabs: 0,
  };
  const mainSection = { classList: classSet(), clientWidth: viewportWidth };
  const sidebars = {
    left: { classList: classSet(), style: {} },
    right: { classList: classSet(), style: {} },
  };
  const fileManager = { style: {} };
  const editorElement = { style: {} };
  const bottomPanel = { style: {} };
  const SidebarManager = loadGlobal(
    "src/js/manager/SidebarManager.js",
    "SidebarManager",
    { requestAnimationFrame(callback) { frames.push(callback); } },
  );
  const SidebarResizer = loadGlobal(
    "src/js/addon/SidebarResizer.js",
    "SidebarResizer",
  );
  const domManager = {
    sidebarResizer: { width: 48 },
    window: { width: viewportWidth },
    getElement(selector) {
      if (selector === ".main-section") return mainSection;
      if (selector === ".sidebar-left") return sidebars.left;
      if (selector === ".sidebar-right") return sidebars.right;
      if (selector === ".bottom-panel") return bottomPanel;
      return null;
    },
    getSidebarWidth(side) {
      const inlineWidth = Number.parseFloat(sidebars[side].style.width);
      if (Number.isFinite(inlineWidth)) return inlineWidth;
      return side === "left" ? leftWidth : rightWidth;
    },
    invalidateSidebarMetrics(side) { calls.invalidations.push(side); },
    measureElements() { calls.measure++; },
    calculate() { calls.calculate++; },
    apply() { calls.apply++; },
  };
  const editor = {
    cursorController: { updateCaretPosition() { calls.caret++; } },
    domManager,
    editorOBJ: editorElement,
    fileManagerOBJ: fileManager,
    lineController: { resizeWidth() { calls.editorResize++; } },
    tabManager: { tabScroller: { refresh() { calls.tabs++; } } },
  };
  const manager = Object.assign(Object.create(SidebarManager.prototype), {
    editor,
    leftSidebar: sidebars.left,
    rightSidebar: sidebars.right,
    leftScroller: { refresh() { calls.left++; } },
    rightScroller: { refresh() { calls.right++; } },
    selectorWidth: 48,
    width: 350,
  });
  const resizer = Object.assign(Object.create(SidebarResizer.prototype), {
    editor,
    minWidth: 200,
    maxWidth: 500,
    requestedWidths: { left: leftWidth, right: rightWidth },
    leftResizer: { style: {} },
    rightResizer: { style: {} },
  });
  editor.sidebarManager = manager;
  editor.sidebarResizer = resizer;

  return {
    calls,
    domManager,
    editorElement,
    bottomPanel,
    fileManager,
    frames,
    mainSection,
    manager,
    resizer,
    sidebars,
    flushFrame() { frames.shift()?.(); },
    flushFrames() {
      while (frames.length > 0) frames.shift()();
    },
  };
}

function assertHorizontalBounds(fixtureValue, left, right) {
  const expected = { left: `${left}px`, right: `${right}px`, width: "" };
  assert.deepEqual(fixtureValue.fileManager.style, expected);
  assert.deepEqual(fixtureValue.editorElement.style, expected);
}

test("editor and tab manager share the bounds for every sidebar state", () => {
  const cases = [
    { leftOpen: false, rightOpen: false, left: 48, right: 0 },
    { leftOpen: true, rightOpen: false, left: 348, right: 0 },
    { leftOpen: false, rightOpen: true, left: 48, right: 250 },
    { leftOpen: true, rightOpen: true, left: 348, right: 250 },
  ];

  for (const current of cases) {
    const layout = fixture();
    if (current.leftOpen) layout.sidebars.left.classList.add("open");
    if (current.rightOpen) layout.sidebars.right.classList.add("open");

    layout.manager.syncEditorLayout();

    assertHorizontalBounds(layout, current.left, current.right);
  }
});

test("Bottom Panel follows the selector and both open sidebar bounds", () => {
  const cases = [
    { leftOpen: false, rightOpen: false, left: 48, right: 0 },
    { leftOpen: true, rightOpen: false, left: 348, right: 0 },
    { leftOpen: false, rightOpen: true, left: 48, right: 250 },
    { leftOpen: true, rightOpen: true, left: 348, right: 250 },
  ];

  for (const current of cases) {
    const layout = fixture();
    if (current.leftOpen) layout.sidebars.left.classList.add("open");
    if (current.rightOpen) layout.sidebars.right.classList.add("open");

    layout.manager.syncEditorLayout();

    assert.deepEqual(layout.bottomPanel.style, {
      left: `${current.left}px`,
      right: `${current.right}px`,
      width: "",
    });
  }
});

test("closing either sidebar restores only its own layout constraint", () => {
  const layout = fixture();
  layout.sidebars.left.classList.add("open");
  layout.sidebars.right.classList.add("open");
  layout.manager.syncEditorLayout();
  assertHorizontalBounds(layout, 348, 250);

  layout.manager.closeSidebar("right");
  assertHorizontalBounds(layout, 348, 0);

  layout.manager.openSidebar("right");
  layout.manager.closeSidebar("left");
  assertHorizontalBounds(layout, 48, 250);
});

test("SidebarResizer delegates layout and preserves the opposite constraint", () => {
  const layout = fixture();
  layout.sidebars.left.classList.add("open");
  layout.sidebars.right.classList.add("open");
  layout.manager.syncEditorLayout();
  let syncCount = 0;
  const syncEditorLayout = layout.manager.syncEditorLayout.bind(layout.manager);
  layout.manager.syncEditorLayout = () => {
    syncCount++;
    syncEditorLayout();
  };

  layout.resizer.applyWidth(400, "left");
  assert.equal(layout.sidebars.left.style.width, "400px");
  assertHorizontalBounds(layout, 448, 250);
  assert.equal(syncCount, 1);
  assert.equal(layout.calls.tabs, 0);
  layout.flushFrames();
  assert.equal(layout.calls.tabs, 1);

  layout.resizer.applyWidth(420, "right");
  assert.equal(layout.sidebars.right.style.width, "420px");
  assertHorizontalBounds(layout, 448, 420);
  assert.equal(syncCount, 2);
  assert.deepEqual(layout.calls.invalidations.slice(-2), ["left", "right"]);
  assert.equal(layout.calls.tabs, 1);
  layout.flushFrames();
  assert.equal(layout.calls.tabs, 2);
});

test("sidebar maximum accounts for the open opposite sidebar and editor minimum", () => {
  const leftResize = fixture({ viewportWidth: 1000 });
  leftResize.sidebars.left.classList.add("open");
  leftResize.sidebars.right.classList.add("open");
  leftResize.manager.syncEditorLayout();

  leftResize.resizer.applyWidth(500, "left");

  assert.equal(leftResize.manager.getMaxSidebarWidth("left"), 402);
  assert.equal(leftResize.sidebars.left.style.width, "402px");
  assert.equal(leftResize.sidebars.right.style.width, "250px");
  assertHorizontalBounds(leftResize, 450, 250);

  const rightResize = fixture({ leftWidth: 250, viewportWidth: 1000 });
  rightResize.sidebars.left.classList.add("open");
  rightResize.sidebars.right.classList.add("open");
  rightResize.manager.syncEditorLayout();

  rightResize.resizer.applyWidth(500, "right");

  assert.equal(rightResize.manager.getMaxSidebarWidth("right"), 402);
  assert.equal(rightResize.sidebars.left.style.width, "250px");
  assert.equal(rightResize.sidebars.right.style.width, "402px");
  assertHorizontalBounds(rightResize, 298, 402);
});

test("closed opposite sidebar does not consume the available editor width", () => {
  const layout = fixture({ leftWidth: 250, rightWidth: 500, viewportWidth: 1000 });
  layout.sidebars.left.classList.add("open");
  layout.manager.syncEditorLayout();
  layout.resizer.applyWidth(500, "left");

  assert.equal(layout.manager.getOpenSidebarWidth("right"), 0);
  assert.equal(layout.sidebars.left.style.width, "500px");
  assertHorizontalBounds(layout, 548, 0);
});

test("window resize clamps effective widths and restores requested widths on expand", () => {
  const layout = fixture({ viewportWidth: 1400 });
  layout.sidebars.left.classList.add("open");
  layout.sidebars.right.classList.add("open");
  layout.manager.syncEditorLayout();
  layout.resizer.applyWidth(400, "left");
  layout.resizer.applyWidth(420, "right");

  layout.mainSection.clientWidth = 800;
  layout.domManager.window.width = 800;
  assert.equal(layout.manager.syncEditorLayout(), true);
  const constrainedLeft = Number.parseFloat(layout.sidebars.left.style.width);
  const constrainedRight = Number.parseFloat(layout.sidebars.right.style.width);
  const minimumEditorWidth = layout.manager.constructor.MIN_EDITOR_CONTENT_WIDTH;
  assert.ok(constrainedLeft + constrainedRight <= 452);
  assert.ok(constrainedLeft >= 200);
  assert.ok(constrainedRight >= 200);
  assert.ok(800 - 48 - constrainedLeft - constrainedRight >= minimumEditorWidth - 0.001);
  assert.equal(layout.resizer.getRequestedWidth("left"), 400);
  assert.equal(layout.resizer.getRequestedWidth("right"), 420);

  layout.mainSection.clientWidth = 1400;
  layout.domManager.window.width = 1400;
  assert.equal(layout.manager.syncEditorLayout(), true);
  assert.equal(layout.sidebars.left.style.width, "400px");
  assert.equal(layout.sidebars.right.style.width, "420px");
  assertHorizontalBounds(layout, 448, 420);
});

test("opening and closing a sidebar refreshes after layout on the next frame", () => {
  for (const position of ["left", "right"]) {
    const layout = fixture();
    layout.manager.openSidebar(position);
    assert.equal(layout.calls.tabs, 0);
    layout.flushFrame();
    assert.deepEqual(
      {
        editorResize: layout.calls.editorResize,
        left: layout.calls.left,
        right: layout.calls.right,
        tabs: layout.calls.tabs,
      },
      {
        editorResize: 1,
        left: position === "left" ? 1 : 0,
        right: position === "right" ? 1 : 0,
        tabs: 1,
      },
    );

    layout.manager.closeSidebar(position);
    assert.equal(layout.calls.tabs, 1);
    layout.flushFrame();
    assert.deepEqual(
      {
        editorResize: layout.calls.editorResize,
        left: layout.calls.left,
        right: layout.calls.right,
        tabs: layout.calls.tabs,
      },
      {
        editorResize: 2,
        left: position === "left" ? 2 : 0,
        right: position === "right" ? 2 : 0,
        tabs: 2,
      },
    );
  }
});

/**
 * A header rule that stops short of the sidebar edge reads as a broken
 * separator. The 6px inset used to live on the sidebar container, which shifted
 * the whole header and cut its bottom border on the left; it now lives on the
 * header itself. The headers carry no bottom border at all, so the sidebar and
 * the agent conversation read as one surface.
 */
test("sidebar headers span the full width of their sidebar", () => {
  const root = path.join(__dirname, "..");
  const sidebarCss = fs.readFileSync(path.join(root, "src/css/sidebar.css"), "utf8");
  const explorerCss = fs.readFileSync(path.join(root, "src/css/sidebar/fileExplorer.css"), "utf8");
  const searchCss = fs.readFileSync(path.join(root, "src/css/sidebar/search.css"), "utf8");
  const gitCss = fs.readFileSync(path.join(root, "src/css/sidebar/git.css"), "utf8");
  const agentCss = fs.readFileSync(path.join(root, "src/css/sidebar/agent.css"), "utf8");

  const headerRule = sidebarCss.match(
    /\.search-sidebar-header,\s*\.git-sidebar-header,\s*\.agent-sidebar-header\s*\{([\s\S]*?)\}/,
  );
  assert.ok(headerRule, "the shared sidebar header rule must exist");
  assert.match(headerRule[1], /height:\s*34px/,
    "the header keeps its own 34px height");
  assert.match(headerRule[1], /flex:\s*0 0 34px/,
    "the header must not shrink away from its height");
  assert.doesNotMatch(headerRule[1], /border-bottom/,
    "the sidebar header must not draw a bottom border");

  const projectRule = explorerCss.match(/\.sidebar-project-header\s*\{([\s\S]*?)\}/);
  assert.ok(projectRule, "the explorer project header rule must exist");
  assert.match(projectRule[1], /height:\s*34px/,
    "the explorer header keeps its own 34px height");

  const conversationRule = agentCss.match(/\.agent-conversation-header\s*\{([\s\S]*?)\}/);
  assert.ok(conversationRule, "the agent conversation header rule must exist");
  assert.doesNotMatch(conversationRule[1], /border-bottom/,
    "the agent conversation header must not draw a bottom border");

  // A container padding shifts every child, so the header border could never
  // reach the sidebar edge. The inset belongs on the header.
  for (const [name, css] of [["search", searchCss], ["git", gitCss]]) {
    const container = css.match(new RegExp(`\\.${name}-sidebar-container\\s*\\{([\\s\\S]*?)\\}`));
    assert.ok(container, `the ${name} sidebar container rule must exist`);
    const padding = container[1].match(/padding:\s*([^;]+);/);
    assert.ok(padding, `the ${name} container must declare its padding`);
    assert.equal(padding[1].trim().split(/\s+/).length, 3,
      `${name}: the container padding must not inset the left edge`);
  }
});