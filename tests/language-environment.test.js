const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");
const { createDocument, walk } = require("./helpers/vm-dom");

const root = path.resolve(__dirname, "..");
const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
const Popover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover");

function controllerFor(file, definitions, sessions, routes = []) {
  const controller = Object.create(LspController.prototype);
  const record = { fileId: file.id, filePath: file.path, generation: 1, servers: routes };
  controller.editor = { tabManager: { activeFile: file } };
  controller.status = { enabled: true, servers: definitions, sessions };
  controller.documents = new Map([[file.id, record]]);
  controller.progressByServer = new Map();
  controller.isRecordCurrent = (_file, candidate) => candidate === record;
  return controller;
}

test("LSP environment is limited to servers relevant to the active language and workspace", () => {
  const file = { id: 1, path: "/work/app/main.js", language: "javascript" };
  const definitions = [
    { id: "typescript-language-server", name: "TypeScript Language Server", languages: ["javascript", "typescript"], enabled: true, available: true },
    { id: "pyright", name: "Pyright", languages: ["python"], enabled: true, available: true },
  ];
  const sessions = [
    { serverId: "typescript-language-server", root: "/work/app", state: "ready" },
    { serverId: "pyright", root: "/work/other", state: "failed", error: "irrelevant" },
  ];
  const controller = controllerFor(file, definitions, sessions, [
    { serverId: "typescript-language-server", root: "/work/app" },
  ]);
  const environment = controller.getLanguageEnvironment(file);
  assert.equal(environment.servers.length, 1);
  assert.equal(environment.servers[0].state, "ready");
  assert.equal(environment.servers[0].attached, true);
});

test("shared JavaScript language server follows JSX and TSX extension associations", () => {
  for (const [language, extension] of [["jsx", ".jsx"], ["tsx", ".tsx"]]) {
    const file = { id: 8, path: `/work/app/view${extension}`, language };
    const definitions = [{ id: "typescript-language-server", name: "TypeScript Language Server",
      languages: ["javascript", "typescript"], extensions: [".js", ".jsx", ".ts", ".tsx"], enabled: true, available: true }];
    const controller = controllerFor(file, definitions, [], []);
    assert.equal(controller.getLanguageEnvironment(file).servers[0].id, "typescript-language-server");
  }
});

test("LSP environment distinguishes installed inactive, unattached, disabled, and missing primary server", () => {
  const file = { id: 2, path: "/work/app/main.py", language: "python" };
  const definition = { id: "pyright", name: "Pyright", languages: ["python"], enabled: true, available: true };
  const inactive = controllerFor(file, [definition], []);
  assert.equal(inactive.getLanguageEnvironment(file).servers[0].state, "installed-inactive");
  const unattached = controllerFor(file, [definition], [
    { serverId: "pyright", root: "/work/app", state: "ready" },
  ]);
  assert.equal(unattached.getLanguageEnvironment(file).servers[0].state, "not-attached");
  const disabled = controllerFor(file, [{ ...definition, enabled: false }], []);
  assert.equal(disabled.getLanguageEnvironment(file).servers[0].state, "disabled");
  const missing = controllerFor(file, [{ ...definition, available: false, installable: true, unavailableReason: "not-installed" }], []);
  assert.equal(missing.getLanguageEnvironment(file).servers[0].state, "not-installed");
  const invalidConfiguration = controllerFor(file, [{
    ...definition, available: false, configured: true, unavailableReason: "configuration-invalid", error: "Configured executable is missing.",
  }], []);
  assert.equal(invalidConfiguration.getLanguageEnvironment(file).servers[0].state, "invalid-configuration");
  const configurationRequired = controllerFor(file, [{
    ...definition, available: false, requiresConfiguration: true, unavailableReason: "configuration-required",
  }], []);
  assert.equal(configurationRequired.getLanguageEnvironment(file).servers[0].state, "invalid-configuration");
});

test("an old failed attempt cannot override confirmed absence of the server", () => {
  const file = { id: 21, path: "/work/app/main.py", language: "python" };
  const server = {
    id: "pyright", name: "Pyright", languages: ["python"], enabled: true,
    available: false, installable: true, packageId: "pyright", unavailableReason: "not-installed",
    error: "Executable not found",
  };
  const staleSession = {
    serverId: "pyright", root: "/work/app", state: "failed", error: "Executable not found",
  };
  const controller = controllerFor(file, [server], [staleSession]);
  const status = controller.getLanguageEnvironment(file).servers[0];
  assert.equal(status.state, "not-installed");
  assert.equal(status.error, null);
  assert.equal(status.installable, true);
});

test("unavailable resolver causes remain distinct from launch failures", () => {
  const file = { id: 22, path: "/work/app/main.py", language: "python" };
  const cases = [
    ["installation-corrupt", "installation-corrupt"],
    ["dependency-missing", "dependency-missing"],
    ["executable-not-found", "unavailable"],
  ];
  for (const [unavailableReason, expected] of cases) {
    const controller = controllerFor(file, [{
      id: "pyright", name: "Pyright", languages: ["python"], enabled: true, available: false,
      installable: true, unavailableReason, error: `Reason: ${unavailableReason}`,
    }], [{ serverId: "pyright", root: "/work/app", state: "failed", error: "old failure" }]);
    assert.equal(controller.getLanguageEnvironment(file).servers[0].state, expected, unavailableReason);
  }
  const popover = Object.create(Popover.prototype);
  popover.busy = new Set();
  assert.equal(popover.serverAction({ id: "pyright", installable: true }, "installation-corrupt", "python").kind, "repair");
  assert.equal(popover.serverAction({ id: "pyright", installable: true }, "dependency-missing", "python").kind, "repair");
  assert.equal(popover.serverAction({ id: "pyright", installable: true }, "error", "python").kind, "restart");
});

test("LSP progress is matched to the active server session and keeps its real percentage", () => {
  const file = { id: 9, path: "/work/app/main.js", language: "javascript" };
  const definition = { id: "typescript-language-server", name: "TypeScript Language Server",
    languages: ["javascript"], extensions: [".js"], enabled: true, available: true };
  const route = { serverId: definition.id, root: "/work/app" };
  const controller = controllerFor(file, [definition], [
    { serverId: definition.id, root: route.root, state: "ready" },
  ], [route]);
  controller.progressByServer.set(`${definition.id}::${route.root}`, {
    title: "Indexing", message: "Scanning workspace", percentage: 37,
  });
  const server = controller.getLanguageEnvironment(file).servers[0];
  assert.equal(server.progress.percentage, 37);
  assert.equal(server.attached, true);
});

test("the status indicator never reports green while a component is unknown", () => {
  const popover = Object.create(Popover.prototype);
  assert.equal(popover.health({ state: "unknown" }, { servers: [] }), "unknown");
  assert.equal(popover.health({ state: "not-applicable" }, { servers: [] }), "unknown");
  assert.equal(popover.health({ state: "available" }, { servers: [{ state: "error" }] }), "error");
  assert.equal(popover.health({ state: "available" }, { servers: [{ state: "ready" }] }), "ready");
  assert.equal(popover.health({ state: "available" }, { servers: [{ state: "indexing" }] }), "checking");
  assert.equal(popover.health({ state: "available" }, { servers: [{ state: "disabled" }] }), "unknown");
});

test("compact popover keeps a single row per component and updates row content in place", () => {
  const document = createDocument();
  const CompactPopover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover", { document });
  const popover = Object.create(CompactPopover.prototype);
  popover.element = document.createElement("section");
  popover.busy = new Set();
  popover.ui = null;
  popover.editor = {};
  const file = { language: "python" };
  const runtime = {
    state: "available", available: true, language: "python", label: "Python",
    version: "3.12.16", source: "version-manager", executable: "/tools/python/bin/python",
  };
  const lsp = { servers: [
    { id: "pyright", name: "Pyright", state: "ready", source: "managed", installable: true, attached: true, root: "/work" },
    { id: "legacy-provider", name: "Legacy provider", state: "error", error: "must not be shown" },
  ] };
  popover.render(file, "Python", runtime, lsp);
  const text = walk(popover.element, () => true).map((node) => node.textContent).join(" ");
  assert.match(text, /Python 3\.12\.16/);
  assert.match(text, /Runtime · Managed/);
  assert.match(text, /Pyright/);
  assert.match(text, /Language Server · Ready/);
  assert.doesNotMatch(text, /Language Environment|Legacy provider|Configure Runtime|Restart Language Server/);
  const runtimeRow = walk(popover.element, (node) => node.classList?.contains("language-environment-runtime"))[0];
  const serverRow = walk(popover.element, (node) => node.classList?.contains("language-environment-server"))[0];
  assert.equal(runtimeRow.children[2].getAttribute("aria-label"), "Configure Runtime");
  assert.equal(runtimeRow.children[2].title, "Configure Runtime");
  assert.equal(serverRow.children[2].getAttribute("aria-label"), "Restart Language Server");
  assert.equal(serverRow.children[2].title, "Restart Language Server");
  const heading = popover.ui.heading;
  const oldSubtitle = serverRow.children[1].children[1];
  popover.render(file, "Python", runtime, { servers: [{ ...lsp.servers[0], progress: { percentage: 37, message: "Scanning" } }] });
  assert.equal(popover.ui.heading, heading);
  assert.equal(popover.ui.server.row, serverRow);
  assert.equal(serverRow.children[1].children[1], oldSubtitle);
  assert.match(oldSubtitle.textContent, /Indexing 37%/);
});

test("runtime-free languages hide the runtime row and missing managed LSP offers installation", () => {
  const document = createDocument();
  const CompactPopover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover", { document });
  const popover = Object.create(CompactPopover.prototype);
  popover.element = document.createElement("section");
  popover.busy = new Set();
  popover.ui = null;
  popover.editor = {};
  popover.render({ language: "css" }, "CSS", { state: "not-applicable" }, {
    servers: [{ id: "css-language-server", name: "CSS Language Server", state: "not-installed", installable: true }],
  });
  assert.equal(popover.ui.runtime.row.hidden, true);
  assert.equal(popover.ui.server.action.getAttribute("aria-label"), "Download Language Server");
  assert.equal(popover.ui.server.actionIcon.className, "fi fi-rr-download");
  assert.equal(popover.ui.server.icon.className, "fi fi-rr-minus-circle language-environment-state-icon");
  assert.equal(popover.health({ state: "not-applicable" }, { servers: [{ state: "not-installed" }] }), "unknown");
});

test("LSP install events immediately show progress and invalid configurations offer Configure", () => {
  const document = createDocument();
  const CompactPopover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover", { document });
  const popover = Object.create(CompactPopover.prototype);
  popover.element = document.createElement("section");
  popover.busy = new Set();
  popover.packageOperations = new Map();
  popover.componentOperations = new Map();
  popover.ui = null;
  popover.editor = {};
  popover.refresh = () => {};
  const file = { language: "python" };
  const runtime = { state: "not-applicable" };
  const server = { id: "pyright", name: "Pyright", packageId: "pyright", installable: true, state: "not-installed" };

  popover.handleVersionManagerEvent({ type: "operation", operation: {
    packageId: "pyright", state: "running", progress: { percentage: 46, message: "Extracting files" },
  } });
  popover.render(file, "Python", runtime, { servers: [server] });
  assert.equal(popover.ui.server.row.dataset.state, "installing");
  assert.match(popover.ui.server.subtitle.textContent, /Installing 46%/);
  assert.equal(popover.ui.server.action.hidden, true);

  popover.handleVersionManagerEvent({ type: "operation", operation: { packageId: "pyright", state: "completed" } });
  popover.render(file, "Python", runtime, { servers: [{ ...server, state: "invalid-configuration" }] });
  assert.equal(popover.ui.server.action.getAttribute("aria-label"), "Configure Language Server");
  assert.equal(popover.ui.server.action.dataset.action, "configure");
});

test("popover toggles, closes on outside click and Escape, and restores focus", () => {
  const document = createDocument();
  const documentEvents = new Map();
  document.addEventListener = (name, callback) => documentEvents.set(name, callback);
  document.removeEventListener = (name) => documentEvents.delete(name);
  const windowEvents = new Map();
  const window = {
    innerWidth: 500, innerHeight: 400,
    addEventListener: (name, callback) => windowEvents.set(name, callback),
    removeEventListener: (name) => windowEvents.delete(name),
  };
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const element = createElement(tag);
    element.getBoundingClientRect = () => ({ left: 220, width: 34, top: 320 });
    element.querySelector = () => walk(element, (node) => node.tagName === "button" && !node.hidden && !node.disabled)[0] || null;
    element.remove = () => {
      if (element.parent) element.parent.children = element.parent.children.filter((child) => child !== element);
      element.isConnected = false;
    };
    return element;
  };
  const file = { id: 1, path: "/work/main.py", language: "python" };
  let unsubscribed = 0;
  const unsubscribe = () => { unsubscribed += 1; };
  const editor = {
    tabManager: { activeFile: file, onActiveTabChange: () => unsubscribe() },
    bottomBar: { getLanguageLabel: () => "Python" },
    bottomBarElement: { classList: { contains: () => false } },
    runAction: { getRuntimeStatus: () => ({ state: "not-applicable" }) },
    lspController: {
      getLanguageEnvironment: () => ({ servers: [] }),
      onEnvironmentChange: () => unsubscribe(),
    },
    api: { versionManager: { onEvent: () => unsubscribe() } },
  };
  const CompactPopover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover", { document, window });
  const anchor = document.createElement("button");
  const popover = new CompactPopover(editor, anchor);
  popover.toggle();
  assert.equal(popover.open, true);
  assert.equal(popover.element.hidden, false);
  assert.equal(anchor.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, popover.element.querySelector("button"));
  documentEvents.get("pointerdown")({ target: popover.element });
  assert.equal(popover.open, true);
  popover.toggle();
  popover.toggle();
  windowEvents.get("keydown")({ key: "Escape", preventDefault() {} });
  assert.equal(popover.open, false);
  assert.equal(anchor.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, anchor);
  popover.toggle();
  documentEvents.get("pointerdown")({ target: document.createElement("div") });
  assert.equal(popover.open, false);
  popover.destroy();
  assert.equal(documentEvents.has("pointerdown"), false);
  assert.equal(windowEvents.has("keydown"), false);
  assert.equal(unsubscribed, 3);
});

test("popover positioning clamps width and stays within a narrow window", () => {
  const document = createDocument();
  const window = { innerWidth: 240, innerHeight: 120 };
  const CompactPopover = loadGlobal("src/js/addon/LanguageEnvironmentPopover.js", "LanguageEnvironmentPopover", { document, window });
  const popover = Object.create(CompactPopover.prototype);
  popover.open = true;
  popover.element = document.createElement("section");
  popover.anchor = { getBoundingClientRect: () => ({ left: 100, width: 34, top: 100 }) };
  popover.position();
  assert.equal(popover.element.style.width, "224px");
  assert.equal(popover.element.style.left, "8px");
  assert.equal(popover.element.style.top, "8px");
  assert.equal(popover.element.style.maxHeight, "104px");
});

test("Language Environment scripts are loaded before BottomBar and are isolated from cursor refreshes", () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, "src/js/main/renderer-scripts.json"), "utf8"));
  assert.ok(scripts.indexOf("js/addon/LanguageEnvironmentPopover.js") < scripts.indexOf("js/addon/BottomBar.js"));
  const bottomBar = fs.readFileSync(path.join(root, "src/js/addon/BottomBar.js"), "utf8");
  assert.doesNotMatch(bottomBar.slice(bottomBar.indexOf("refreshCursorOBJ()"), bottomBar.indexOf("refreshScrollers()")), /resolveRun/);
});
