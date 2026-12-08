const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal, root } = require("./helpers/runtime");

class ObserverStub {
  observe() {}
  disconnect() {}
}

function buildEditor(created) {
  return {
    scrollerManager: {
      VERTICAL_TYPE: 0,
      createScroller(parent, type, isBody) {
        const scroller = {
          parentOBJ: parent,
          type,
          isBody,
          wheelTarget: null,
          nbItem: 0,
          heightByItem: 0,
          ratio: 0,
          refreshes: 0,
          setScrollRatio(value) { this.ratio = value; },
          refresh() { this.refreshes += 1; },
        };
        created.push(scroller);
        return scroller;
      },
      addScroller() {},
      refreshScroller() {},
      invalidateScroller() {},
      deactivateScroller() {},
      activateScroller() {},
      destroyScroller() {},
    },
  };
}

function buildViewport(overrides = {}) {
  const listeners = new Map();
  return {
    scrollTop: 0,
    clientHeight: 200,
    scrollHeight: 2000,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
    listeners,
    ...overrides,
  };
}

function loadScroller() {
  return loadGlobal(
    "src/js/scrollers/RunPanel.Scroller.js",
    "RunPanelScroller",
    { MutationObserver: ObserverStub, ResizeObserver: ObserverStub },
  );
}

test("the output log scrolls through the app's own scroller, not the native bar", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();
  const host = {};
  const content = { childElementCount: 100 };

  const RunPanelScroller = loadScroller();
  const scroller = new RunPanelScroller(editor, viewport, host, content);

  assert.equal(created.length, 1, "one scroller is created");
  assert.equal(created[0].parentOBJ, host, "it lives in the log wrap");
  assert.equal(created[0].wheelTarget, viewport, "the wheel is read from the log");
  assert.equal(created[0].calcIsActive(), true, "a long log shows a bar");
  assert.equal(scroller.vScroller, created[0]);
});

test("a short log hides the bar instead of drawing a full-height thumb", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport({ scrollHeight: 120, clientHeight: 200 });

  const RunPanelScroller = loadScroller();
  new RunPanelScroller(editor, viewport, {}, { childElementCount: 4 });

  assert.equal(created[0].calcIsActive(), false);
  assert.equal(created[0].calculProp(), 100);
});

test("dragging the bar moves the log, and the log moves the thumb", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const RunPanelScroller = loadScroller();
  const scroller = new RunPanelScroller(editor, viewport, {}, { childElementCount: 100 });

  created[0].onScroll(0.5);
  assert.equal(viewport.scrollTop, 900, "half the bar is half the range");

  viewport.scrollTop = 1800;
  viewport.listeners.get("scroll")();
  assert.equal(created[0].ratio, 1, "the thumb follows the log to the end");
});

test("the log is described as items so the wheel moves by pixels", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport({ scrollHeight: 1800, clientHeight: 200 });

  const RunPanelScroller = loadScroller();
  const scroller = new RunPanelScroller(editor, viewport, {}, { childElementCount: 100 });
  scroller.refresh({ invalidateMetrics: true });

  assert.equal(created[0].nbItem, 100, "one item per rendered line");
  assert.equal(created[0].heightByItem, 18, "the span matches the log's height");
});

test("a suspended scroller stops listening and resumes cleanly", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const RunPanelScroller = loadScroller();
  const scroller = new RunPanelScroller(editor, viewport, {}, { childElementCount: 100 });
  assert.equal(viewport.listeners.has("scroll"), true);

  scroller.suspend();
  assert.equal(viewport.listeners.has("scroll"), false, "no work while hidden");

  scroller.resume();
  assert.equal(viewport.listeners.has("scroll"), true, "listening again when shown");
});

test("destroy releases the scroller and drops its references", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const RunPanelScroller = loadScroller();
  const scroller = new RunPanelScroller(editor, viewport, {}, { childElementCount: 100 });
  scroller.destroy();

  assert.equal(scroller.vScroller, null);
  assert.equal(scroller.viewport, null);
  assert.equal(viewport.listeners.has("scroll"), false);
});

test("the output log no longer draws the browser's own scrollbar", () => {
  const css = fs.readFileSync(path.join(root, "src/css/run.css"), "utf8");
  const rule = css.match(/\.run-panel-log-custom-scroll\s*\{[^}]*\}/);
  assert.ok(rule, "the custom-scroll class has a rule");

  assert.match(rule[0], /scrollbar-width:\s*none/, "Firefox bar is hidden");
  assert.match(rule[0], /-ms-overflow-style:\s*none/, "legacy Edge bar is hidden");
  assert.match(
    css,
    /\.run-panel-log-custom-scroll::-webkit-scrollbar\s*\{[^}]*width:\s*0/,
    "Chromium bar is hidden",
  );
});

test("the run panel attaches and releases its scroller with the panel", () => {
  const source = fs.readFileSync(
    path.join(root, "src/js/run/RunPanel.js"),
    "utf8",
  );

  assert.match(source, /attachScroller\(\)/, "the panel attaches a scroller");
  assert.match(source, /run-panel-log-custom-scroll/, "it marks the log as custom-scrolled");
  assert.match(
    source,
    /onDeactivate\(\)\s*\{\s*this\.scroller\?\.suspend\(\);/,
    "it stops working when another panel is shown",
  );
  assert.match(
    source,
    /destroy\(\)\s*\{\s*this\.destroyScroller\(\);/,
    "it releases the scroller when the panel is destroyed",
  );
});

test("the scroller is loaded before the panel that uses it", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "src/js/main/renderer-scripts.json"), "utf8"),
  );
  const scrollerIndex = manifest.indexOf("js/scrollers/RunPanel.Scroller.js");
  const panelIndex = manifest.indexOf("js/run/RunPanel.js");

  assert.ok(scrollerIndex >= 0, "the scroller is in the renderer manifest");
  assert.ok(panelIndex >= 0, "the panel is in the renderer manifest");
  assert.ok(
    scrollerIndex < panelIndex,
    "the class exists before RunPanel is defined",
  );
});
