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
          active: false,
          setScrollRatio(value) { this.ratio = value; },
          refresh() {},
        };
        created.push(scroller);
        return scroller;
      },
      addScroller() {},
      refreshScroller() {},
      invalidateScroller() {},
      deactivateScroller(scroller) { scroller.active = false; },
      activateScroller(scroller) { scroller.active = true; },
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
    hidden: false,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
    listeners,
    ...overrides,
  };
}

function loadScroller() {
  return loadGlobal(
    "src/js/scrollers/VersionManager.Scroller.js",
    "VersionManagerScroller",
    { MutationObserver: ObserverStub, ResizeObserver: ObserverStub },
  );
}

test("one Version Manager page scrolls through the app's own scroller", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();
  const host = {};

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, host, viewport);

  assert.equal(created.length, 1, "one scroller per page");
  assert.equal(created[0].parentOBJ, host, "the bar lives in the page slot");
  assert.equal(created[0].wheelTarget, viewport, "the wheel is read from the page");
  assert.equal(created[0].calcIsActive(), true, "a long page shows a bar");
  assert.equal(scroller.ready, true);
});

test("a page that fits draws no bar", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport({ scrollHeight: 150, clientHeight: 200 });

  const VersionManagerScroller = loadScroller();
  new VersionManagerScroller(editor, viewport, {}, viewport);

  assert.equal(created[0].calcIsActive(), false);
  assert.equal(created[0].calculProp(), 100);
});

test("the bar moves the page, and the page moves the bar", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, viewport);

  created[0].onScroll(0.25);
  assert.equal(viewport.scrollTop, 450, "a quarter of the bar is a quarter of the range");

  viewport.scrollTop = 1800;
  viewport.listeners.get("scroll")();
  assert.equal(created[0].ratio, 1, "the bar follows the page to the end");
  assert.equal(scroller.savedScrollTop, 1800, "the position is remembered");
});

test("the page is described as items so the wheel moves by pixels", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport({ scrollHeight: 1800, clientHeight: 200 });
  const content = { childElementCount: 100 };

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, content);
  scroller.refresh({ invalidateMetrics: true });

  assert.equal(created[0].nbItem, 100, "one item per rendered block");
  assert.equal(created[0].heightByItem, 18, "the span matches the page height");
});

test("a hidden page keeps the position it was left at", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, viewport);

  viewport.scrollTop = 900;
  scroller.suspend();
  assert.equal(scroller.savedScrollTop, 900, "the position is captured on the way out");
  assert.equal(created[0].active, false, "a hidden page draws no bar");

  // A hidden element reports 0, and a stray scroll event must not overwrite it.
  viewport.hidden = true;
  viewport.scrollTop = 0;
  viewport.listeners.get("scroll")?.();
  assert.equal(scroller.savedScrollTop, 900, "a hidden page cannot lose its place");

  viewport.hidden = false;
  scroller.resume();
  assert.equal(viewport.scrollTop, 900, "returning to the page restores the position");
  assert.equal(created[0].active, true, "the visible page owns an active bar");
});

test("a new subject starts at the top", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, viewport);

  viewport.scrollTop = 700;
  scroller.suspend();
  scroller.resume();
  assert.equal(viewport.scrollTop, 700, "the same subject keeps its place");

  scroller.resetScroll();
  assert.equal(scroller.savedScrollTop, 0, "a new subject forgets the old place");
  assert.equal(viewport.scrollTop, 0, "a new subject starts at the top");
});

test("a suspended scroller stops listening and resumes cleanly", () => {
  const created = [];
  const editor = buildEditor(created);
  const viewport = buildViewport();

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, viewport);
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

  const VersionManagerScroller = loadScroller();
  const scroller = new VersionManagerScroller(editor, viewport, {}, viewport);
  scroller.destroy();

  assert.equal(scroller.vScroller, null);
  assert.equal(scroller.viewport, null);
  assert.equal(viewport.listeners.has("scroll"), false);
});

test("the Version Manager pages no longer draw the browser's own scrollbar", () => {
  const css = fs.readFileSync(path.join(root, "src/css/versionManager.css"), "utf8");

  const slot = css.match(/\.nce-vm-main\s*\{[^}]*\}/);
  assert.ok(slot, "the page slot has a rule");
  assert.match(slot[0], /overflow:\s*hidden/, "the slot itself no longer scrolls");

  const page = css.match(/\.nce-vm-page\s*\{[^}]*\}/);
  assert.ok(page, "each page has a rule");
  assert.match(page[0], /overflow-y:\s*auto/, "the page still scrolls, so the browser does the work");

  const custom = css.match(/\.nce-vm-page-custom-scroll\s*\{[^}]*\}/);
  assert.ok(custom, "the custom-scroll class has a rule");
  assert.match(custom[0], /scrollbar-width:\s*none/, "Firefox bar is hidden");
  assert.match(custom[0], /-ms-overflow-style:\s*none/, "legacy Edge bar is hidden");
  assert.match(
    css,
    /\.nce-vm-page-custom-scroll::-webkit-scrollbar\s*\{[^}]*width:\s*0/,
    "Chromium bar is hidden",
  );
});

test("the manager keeps one scroller per page, not one for both", () => {
  const source = fs.readFileSync(
    path.join(root, "src/js/view/VersionManager.js"),
    "utf8",
  );

  assert.match(source, /catalogViewport/, "the catalog has its own viewport");
  assert.match(source, /detailViewport/, "the detail page has its own viewport");
  assert.match(source, /ensureScroller\("catalog"\)/, "the catalog gets a scroller");
  assert.match(source, /ensureScroller\("detail"\)/, "the detail page gets a scroller");
  assert.match(source, /catalogScroller/, "the catalog scroller is kept");
  assert.match(source, /detailScroller/, "the detail scroller is kept");
  assert.match(
    source,
    /destroyScrollers\(\)\s*\{\s*this\.catalogScroller\?\.destroy\(\);\s*this\.detailScroller\?\.destroy\(\);/,
    "both scrollers are released on destroy",
  );
});

test("the outgoing page is suspended before its content is replaced", () => {
  const source = fs.readFileSync(
    path.join(root, "src/js/view/VersionManager.js"),
    "utf8",
  );
  const renderPage = source.slice(source.indexOf("renderPage(page, content)"));
  const body = renderPage.slice(0, renderPage.indexOf("\n  ensureScroller"));

  const suspendAt = body.indexOf("outgoing?.suspend()");
  const replaceAt = body.indexOf("viewport.replaceChildren(content)");
  assert.ok(suspendAt >= 0, "the outgoing page is suspended");
  assert.ok(replaceAt >= 0, "the incoming content is drawn");
  assert.ok(
    suspendAt < replaceAt,
    "the position is captured before replacing the children resets it",
  );
});

test("the page that leaves is emptied, so no focus key exists twice", () => {
  const source = fs.readFileSync(
    path.join(root, "src/js/view/VersionManager.js"),
    "utf8",
  );
  const renderPage = source.slice(source.indexOf("renderPage(page, content)"));
  const body = renderPage.slice(0, renderPage.indexOf("\n  ensureScroller"));

  assert.match(
    body,
    /other\.replaceChildren\(\)/,
    "the hidden page is emptied, not only hidden",
  );
  assert.match(
    body,
    /other\.hidden = true/,
    "the hidden page is still hidden",
  );
});

test("the scroller is loaded before the view that uses it", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "src/js/main/renderer-scripts.json"), "utf8"),
  );
  const scrollerIndex = manifest.indexOf("js/scrollers/VersionManager.Scroller.js");
  const viewIndex = manifest.indexOf("js/view/VersionManager.js");

  assert.ok(scrollerIndex >= 0, "the scroller is in the renderer manifest");
  assert.ok(viewIndex >= 0, "the view is in the renderer manifest");
  assert.ok(
    scrollerIndex < viewIndex,
    "the class exists before the view is defined",
  );
});
