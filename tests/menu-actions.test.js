const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { loadGlobal } = require("./helpers/runtime");

const root = path.resolve(__dirname, "..");

function configurableActions() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    `${fs.readFileSync(path.join(root, "src/config/Application.js"), "utf8")}
     this.actions = USERCONFIG_KEYBINDING
       .filter((binding) => binding.description && binding.palette !== false)
       .map((binding) => binding.action);`,
    context,
  );
  return Array.from(context.actions).sort();
}

test("renderer and native application menus expose every user-facing action", () => {
  const expected = configurableActions();
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const titleBar = Object.create(TitleBar.prototype);
  const titleBarActions = Array.from(
    titleBar.menuDefinitions
      .flatMap((menu) => menu.items)
      .filter(Boolean)
      .map((item) => item[1])
      .filter((action) => expected.includes(action)),
  ).sort();

  const nativeMenuSource = fs.readFileSync(
    path.join(root, "src/ts/addon/Menu.ts"),
    "utf8",
  );
  const nativeActions = Array.from(new Set([
    ...nativeMenuSource.matchAll(/this\.getAccelerator\("([^"]+)"\)/g),
  ]
    .map((match) => match[1])
    .filter((action) => expected.includes(action))
    .sort()));

  assert.deepEqual(titleBarActions, expected);
  assert.deepEqual(nativeActions, expected);
  assert.match(nativeMenuSource, /id:\s*"unselect-all"/);
  assert.match(nativeMenuSource, /"unselect-all",/);
});

test("the renderer Go menu owns each navigation command exactly once", () => {
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const menus = Object.fromEntries(
    Object.create(TitleBar.prototype).menuDefinitions.map((menu) => [menu.id, menu]),
  );
  assert.deepEqual(Object.keys(menus), ["file", "edit", "view", "go", "run", "terminal", "help"]);
  const entries = menus.go.items;
  assert.deepEqual(JSON.parse(JSON.stringify(entries.filter(Boolean).map(([label, action]) => [label, action]))), [
    ["Go to File...", "quick_open"],
    ["Go to Line...", "go_to_line"],
    ["Go to Symbol in File...", "lsp_document_symbols"],
    ["Go to Symbol in Workspace...", "lsp_workspace_symbols"],
    ["Go to Definition", "lsp_definition"],
    ["Go to Declaration", "lsp_declaration"],
    ["Go to Type Definition", "lsp_type_definition"],
    ["Go to Implementation", "lsp_implementation"],
    ["Go to References", "lsp_references"],
  ]);
  assert.equal(entries.filter((item) => item === null).length, 1);
  assert.equal(menus.edit.items.some((item) => item?.[1] === "go_to_line"), false);
  assert.equal(menus.view.items.some((item) => item?.[1] === "quick_open"), false);
  const flattened = Object.values(menus).flatMap((menu) => menu.items.filter(Boolean));
  for (const action of ["quick_open", "go_to_line"]) {
    assert.equal(flattened.filter((item) => item[1] === action).length, 1);
  }
});

test("renderer Run menu exposes only the implemented per-file execution actions", () => {
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const menus = Object.fromEntries(
    Object.create(TitleBar.prototype).menuDefinitions.map((menu) => [menu.id, menu]),
  );
  const rows = menus.run.items;
  assert.deepEqual(JSON.parse(JSON.stringify(rows.filter(Boolean).map(([label, action]) => [label, action]))), [
    ["Run File", "run"],
    ["Run in Terminal", "run_in_terminal"],
    ["Run with Arguments...", "run_with_arguments"],
    ["Stop", "stop"],
    ["Restart", "restart"],
    ["Restart in Terminal", "restart_in_terminal"],
  ]);
  assert.equal(rows.filter((item) => item === null).length, 1);
  assert.deepEqual(Object.keys(menus).slice(3, 6), ["go", "run", "terminal"]);
  assert.equal(rows.some((item) => item?.[1] === "run_file"), false,
    "the toggle shortcut is not mislabeled as explicit Run File");
  assert.equal(rows.some((item) => /build|debug|test/i.test(item?.[0] || "")), false);
});

test("renderer Run commands route through the existing execution handlers", () => {
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const calls = [];
  const titleBar = Object.assign(Object.create(TitleBar.prototype), {
    editor: {
      keyBinding: new Proxy({}, {
        get: (_target, property) => () => calls.push(String(property)),
      }),
    },
    closeMenus() {},
  });
  for (const action of [
    "run", "run_in_terminal", "run_with_arguments", "stop", "restart",
    "restart_in_terminal",
  ]) titleBar.execute(action);
  assert.deepEqual(calls, [
    "control_run", "control_run_in_terminal", "control_run_with_arguments",
    "control_stop", "control_restart", "control_restart_in_terminal",
  ]);
});

test("renderer Go items dispatch through the existing KeyBinding handlers", () => {
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const calls = [];
  const titleBar = Object.assign(Object.create(TitleBar.prototype), {
    editor: {
      keyBinding: new Proxy({}, {
        get: (_target, property) => () => calls.push(String(property)),
      }),
    },
    closeMenus() {},
  });
  for (const action of [
    "quick_open", "go_to_line", "lsp_document_symbols", "lsp_workspace_symbols",
    "lsp_definition", "lsp_declaration", "lsp_type_definition",
    "lsp_implementation", "lsp_references",
  ]) titleBar.execute(action);
  assert.deepEqual(calls, [
    "control_quick_open", "control_go_to_line", "control_lsp_document_symbols",
    "control_lsp_workspace_symbols", "control_lsp_definition",
    "control_lsp_declaration", "control_lsp_type_definition",
    "control_lsp_implementation", "control_lsp_references",
  ]);
});
