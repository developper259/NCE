const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const root = path.resolve(__dirname, "..");

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.className = "";
    this.children = [];
    this.attributes = {};
    this._text = "";
  }
  set textContent(value) { this._text = String(value); }
  get textContent() { return this._text || this.children.map((child) => child.textContent).join(" "); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
}

const document = { createElement: (tag) => new FakeNode(tag) };

class FakeSidebar {
  constructor(id, title, icon, position, editor) {
    this.id = id;
    this.title = title;
    this.icon = icon;
    this.position = position;
    this.editor = editor;
    this.isOpen = false;
    this.element = null;
    this.refreshes = 0;
  }
  open() { this.isOpen = true; }
  close() { this.isOpen = false; }
  setElement(element) { this.element = element; }
  refresh() { this.refreshes += 1; }
}

const LazyAgentSidebar = loadGlobal(
  "src/js/main/LazyAgentSidebar.js",
  "LazyAgentSidebar",
  { Sidebar: FakeSidebar, document },
);

function collect(node, predicate, matches = []) {
  if (predicate(node)) matches.push(node);
  for (const child of node.children || []) collect(child, predicate, matches);
  return matches;
}

const byClass = (node, className) =>
  collect(node, (child) => String(child.className).split(/\s+/).includes(className));

function createSidebar(ensureLoaded = async () => ({})) {
  const sidebar = new LazyAgentSidebar({ ensureAgentSidebar: ensureLoaded });
  sidebar.ensureLoaded = ensureLoaded;
  return sidebar;
}

test("Lazy Agent sidebar renders a structural ghost shell while loading", () => {
  const sidebar = createSidebar();
  const shell = sidebar.render();
  assert.match(shell.className, /agent-sidebar-container/);
  assert.match(shell.className, /agent-lazy-shell/);
  assert.equal(shell.getAttribute("role"), "status");
  assert.equal(shell.getAttribute("aria-live"), "polite");
  assert.equal(shell.getAttribute("aria-label"), "Chargement de l'Agent");
  assert.equal(byClass(shell, "agent-sidebar-header")[0].textContent, "AGENT");
  assert.equal(byClass(shell, "agent-session-list").length, 1);
  assert.equal(byClass(shell, "agent-lazy-new-session").length, 1);
  assert.equal(byClass(shell, "agent-lazy-search").length, 1);
  assert.equal(byClass(shell, "agent-lazy-row").length, 6);
  assert.ok(byClass(shell, "agent-lazy-line").length >= 8);
  assert.equal(byClass(shell, "agent-lazy-bubble").length, 0);
  assert.equal(byClass(shell, "agent-lazy-composer").length, 0);
  assert.equal(byClass(shell, "agent-sidebar-input").length, 0, "the shell must not create a fake textarea");
  assert.doesNotMatch(shell.textContent, /Loading Agent|Chargement de l'Agent/);
});

test("Lazy Agent sidebar shows a native state card when loading fails", () => {
  const sidebar = createSidebar();
  sidebar.loadingError = new Error("chunk failed");
  const view = sidebar.render();
  const card = byClass(view, "agent-state-card")[0];
  assert.ok(card, "the failure must use the shared state card");
  assert.match(card.className, /agent-state-error/);
  assert.equal(card.getAttribute("role"), "alert");
  assert.match(card.textContent, /L'Agent n'a pas pu être chargé/);
  assert.match(card.textContent, /Fermez puis rouvrez le panneau pour réessayer/);
  assert.equal(byClass(view, "agent-state-button").length, 0, "no fake retry button");
  assert.equal(byClass(view, "agent-session-list").length, 0);
});

test("Opening the lazy sidebar clears the previous failure and re-attempts the load", async () => {
  let attempts = 0;
  const sidebar = createSidebar(async () => {
    attempts += 1;
    throw new Error("still failing");
  });
  sidebar.loadingError = new Error("old failure");
  await sidebar.onOpen();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(attempts, 1);
  assert.ok(sidebar.loadingError, "the new failure is kept for the error state");
  assert.equal(sidebar.refreshes, 1, "the menu is refreshed to show the error state");
});

test("Agent sidebar initialization is shared through bundle and config restore, and honors a close while loading", async () => {
  let releaseBundle;
  let releaseConfig;
  let bundleCalls = 0;
  let constructed = 0;
  let renderCalls = 0;
  let configStarted = false;
  const bundle = new Promise((resolve) => { releaseBundle = resolve; });
  const config = new Promise((resolve) => { releaseConfig = resolve; });

  class RealAgentSidebar extends FakeSidebar {
    constructor(editor) {
      super("agent", "Agent", "sparkles", "right", editor);
      constructed += 1;
      this.loadedConfig = null;
    }
    async loadConfigState(state) {
      configStarted = true;
      await config;
      this.loadedConfig = state;
    }
    restoreScrollState() { this.scrollRestored = true; }
    render() { renderCalls += 1; return new FakeNode("agent-root"); }
  }

  const Editor = loadGlobal("src/js/main/Editor.js", "Editor", {
    AgentSidebar: RealAgentSidebar,
    ensureAgentBundle() { bundleCalls += 1; return bundle; },
    document: { ...document, addEventListener() {} },
    window: { addEventListener() {} },
  });
  const editor = Object.create(Editor.prototype);
  const lazy = new LazyAgentSidebar(editor);
  lazy.pendingConfigState = { currentModel: "restored-model" };
  lazy.pendingScrollState = true;
  editor.agentSidebar = lazy;

  const menus = new Map([["agent", lazy]]);
  const manager = editor.sidebarManager = {
    menus,
    activeMenu: lazy,
    rightActiveMenu: lazy,
    leftActiveMenu: null,
    registerMenu(menu) { menus.set(menu.id, menu); menu.setElement({}); },
    renderMenuContent(menu) { menu.render(); },
    renderTabSelector() {},
    closeMenu(id) {
      const menu = menus.get(id);
      menu?.close();
      if (this.activeMenu === menu) this.activeMenu = null;
      if (this.rightActiveMenu === menu) this.rightActiveMenu = null;
    },
    openMenu(id) {
      const menu = menus.get(id);
      menu?.open();
      this.activeMenu = this.rightActiveMenu = menu;
      this.renderMenuContent(menu);
    },
  };

  lazy.isOpen = true;
  lazy.onOpen(); // This is the call made by SidebarManager.openMenu().
  const first = editor.ensureAgentSidebar(); // The smoke test also requests it directly.
  const second = editor.ensureAgentSidebar();
  let secondSettled = false;
  second.then(() => { secondSettled = true; });
  assert.equal(bundleCalls, 1, "concurrent callers share the delayed bundle load");

  releaseBundle();
  for (let attempt = 0; attempt < 10 && !configStarted; attempt += 1)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(configStarted, true, "configuration restoration starts after the bundle loads");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondSettled, false, "callers do not receive a partially restored sidebar");
  assert.equal(editor.agentSidebar, lazy, "the lazy menu remains registered until restoration completes");
  assert.equal(constructed, 1, "only one real sidebar is constructed");

  manager.closeMenu("agent");
  releaseConfig();
  const [sidebar, sameSidebar] = await Promise.all([first, second]);
  assert.equal(sidebar, sameSidebar);
  assert.deepEqual(sidebar.loadedConfig, { currentModel: "restored-model" });
  assert.equal(sidebar.scrollRestored, true);
  assert.equal(sidebar.isOpen, false, "closing during initialization is not undone by completion");
  assert.equal(manager.activeMenu, null);
  assert.equal(manager.rightActiveMenu, null);
  assert.equal(renderCalls, 0, "a closed sidebar is not mounted as active content");

  manager.openMenu("agent");
  assert.equal(sidebar.isOpen, true);
  assert.equal(manager.activeMenu, sidebar);
  assert.equal(renderCalls, 1, "reopening mounts the completed Agent sidebar");
});

test("Lazy shell placeholders use theme tokens without decorative motion", () => {
  const css = fs.readFileSync(path.join(root, "src/css/sidebar/agent.css"), "utf8");
  const lazy = fs.readFileSync(path.join(root, "src/js/main/LazyAgentSidebar.js"), "utf8");
  assert.match(css, /\.agent-lazy-line\s*\{[\s\S]*?background:\s*var\(--bg-hover\)/);
  assert.doesNotMatch(css, /agent-lazy-shimmer|linear-gradient\(/);
  assert.match(css, /\.agent-lazy-row\s*\{[^}]*pointer-events:\s*none/);
  assert.doesNotMatch(lazy, /AgentStatePresenter/, "the core shell cannot depend on the lazy agent bundle");
  assert.doesNotMatch(lazy, /agent-sidebar-tabs|agent-sidebar-tab/);
});
