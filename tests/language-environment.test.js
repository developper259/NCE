const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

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

test("LSP environment distinguishes installed inactive, unattached, disabled, and missing servers", () => {
  const file = { id: 2, path: "/work/app/main.py", language: "python" };
  const definitions = [
    { id: "pyright", name: "Pyright", languages: ["python"], enabled: true, available: true },
    { id: "ruff", name: "Ruff", languages: ["python"], enabled: false, available: true },
    { id: "pylsp", name: "Python LSP", languages: ["python"], enabled: true, available: false, error: "Not found" },
  ];
  const controller = controllerFor(file, definitions, [
    { serverId: "pyright", root: "/work/app", state: "ready" },
  ]);
  const states = controller.getLanguageEnvironment(file).servers.map((server) => server.state);
  assert.deepEqual(states, ["not-attached", "disabled", "not-installed"]);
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
});

test("Language Environment scripts are loaded before BottomBar and are isolated from cursor refreshes", () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, "src/js/main/renderer-scripts.json"), "utf8"));
  assert.ok(scripts.indexOf("js/addon/LanguageEnvironmentPopover.js") < scripts.indexOf("js/addon/BottomBar.js"));
  const bottomBar = fs.readFileSync(path.join(root, "src/js/addon/BottomBar.js"), "utf8");
  assert.doesNotMatch(bottomBar.slice(bottomBar.indexOf("refreshCursorOBJ()"), bottomBar.indexOf("refreshScrollers()")), /resolveRun/);
});
