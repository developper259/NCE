const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { loadGlobal, root } = require("./helpers/runtime");

function applicationBindings() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    `${fs.readFileSync(path.join(root, "src/config/Application.js"), "utf8")}
     this.bindings = USERCONFIG_KEYBINDING;`,
    context,
  );
  return Array.from(context.bindings, (binding) => ({ ...binding }));
}

function createTabActionFixture(types) {
  const tabs = types.map((type, id) => ({ id: id + 1, type }));
  const activeTab = tabs.at(-1) || null;
  const calls = [];
  const tabManager = {
    tabs,
    activeTab,
    activeFile: activeTab?.type === "file" ? activeTab : null,
    get canCycleTabs() { return this.tabs.length > 1; },
    closeActiveFile: () => calls.push(["close_file", activeTab]),
    closeFiles: () => calls.push(["close_all_file"]),
  };
  tabManager.keyBinding = new (loadGlobal(
    "src/js/addon/KeyBinding.js",
    "KeyBinding",
  ))({
    tabManager,
    api: { closeWindow: () => calls.push(["close_window"]) },
  });
  return { tabs, activeTab, calls, tabManager, keyBinding: tabManager.keyBinding };
}

function getTitleBarCloseItems(fixture) {
  const TitleBar = loadGlobal("src/js/addon/TitleBar.js", "TitleBar");
  const items = ["close_file", "close_all_file", "save", "unselect_all", "next_tab", "previous_tab"].map((command) => ({
    dataset: { command, staticDisabled: "false" },
    disabled: false,
  }));
  const titleBar = Object.create(TitleBar.prototype);
  titleBar.editor = {
    tabManager: fixture.tabManager,
    keyBinding: fixture.keyBinding,
  };
  titleBar.root = {
    querySelectorAll: () => items,
    querySelector: () => null,
  };
  titleBar.refreshDisabledItems();
  return new Map(items.map((item) => [item.dataset.command, item.disabled]));
}

test("file editing commands do nothing when the active tab is not a file", async () => {
  const calls = [];
  const editor = {
    tabManager: {
      activeFile: null,
      closeActiveFile: () => calls.push("close-file"),
      closeFiles: () => calls.push("close-all-files"),
    },
    goToLine: { open: () => calls.push("go-to-line") },
    searchController: { toggle: () => calls.push("find") },
    historyController: {
      undo: () => calls.push("undo"),
      redo: () => calls.push("redo"),
    },
    lineController: { lines: [{}] },
    cursorController: { row: 1 },
    writerController: { deleteRange: () => calls.push("delete-line") },
    selectController: {
      containsSelected: "",
      hasActiveSelection: () => false,
      selectAll: () => calls.push("select-all"),
    },
    api: { quit: () => calls.push("quit") },
  };
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    document: { hasFocus: () => true },
    navigator: {
      clipboard: {
        readText: async () => "text",
        writeText: async () => {},
      },
    },
  });
  const keyBinding = new KeyBinding(editor);

  keyBinding.control_go_to_line();
  await keyBinding.control_close_file();
  await keyBinding.control_close_all_file();
  keyBinding.control_find();
  keyBinding.control_delete_line();
  keyBinding.control_select_all();
  keyBinding.control_undo();
  keyBinding.control_redo();
  await keyBinding.control_copy();
  await keyBinding.control_paste();
  await keyBinding.control_cut();

  assert.deepEqual(calls, []);

  keyBinding.control_quit_app();
  assert.deepEqual(calls, ["quit"]);
});

test("active non-file tabs can be closed without enabling text commands", async () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const tab = { id: 1, type: "picture" };
  const keyBinding = new KeyBinding({
    tabManager: {
      tabs: [tab], activeTab: tab, activeFile: null,
      closeActiveFile: () => calls.push("close-tab"),
      closeFiles: () => calls.push("close-tabs"),
    },
  });
  await keyBinding.control_close_file();
  await keyBinding.control_close_all_file();
  assert.deepEqual(calls, ["close-tab", "close-tabs"]);
});

for (const [label, types] of [
  ["code", ["file"]],
  ["Markdown", ["markdown"]],
  ["image", ["picture"]],
  ["Settings", ["settings"]],
  ["mixed", ["file", "markdown"]],
  ["multiple non-code", ["settings", "picture"]],
]) {
  test(`close shortcuts and TitleBar actions are enabled for ${label} tabs`, () => {
    const fixture = createTabActionFixture(types);
    const titleBarDisabled = getTitleBarCloseItems(fixture);

    assert.equal(fixture.keyBinding.isActionEnabled("close_file"), true);
    assert.equal(fixture.keyBinding.isActionEnabled("close_all_file"), true);
    assert.equal(titleBarDisabled.get("close_file"), false);
    assert.equal(titleBarDisabled.get("close_all_file"), false);
    assert.equal(titleBarDisabled.get("save"), types.at(-1) !== "file");
    assert.equal(titleBarDisabled.get("unselect_all"), types.at(-1) !== "file");
    assert.equal(titleBarDisabled.get("next_tab"), types.length <= 1);
    assert.equal(titleBarDisabled.get("previous_tab"), types.length <= 1);
  });
}

test("tab cycling remains enabled for multiple views without an active file", () => {
  const fixture = createTabActionFixture(["settings", "picture"]);
  const titleBarDisabled = getTitleBarCloseItems(fixture);

  assert.equal(fixture.tabManager.activeFile, null);
  assert.equal(fixture.keyBinding.isActionEnabled("next_tab"), true);
  assert.equal(fixture.keyBinding.isActionEnabled("previous_tab"), true);
  assert.equal(titleBarDisabled.get("next_tab"), false);
  assert.equal(titleBarDisabled.get("previous_tab"), false);
});

test("close shortcuts dispatch to the same active-tab and open-tabs actions", () => {
  const fixture = createTabActionFixture(["file", "settings", "picture"]);

  fixture.keyBinding.exec({ action: "close_file" }, {});
  fixture.keyBinding.exec({ action: "close_all_file" }, {});

  assert.deepEqual(fixture.calls, [
    ["close_file", fixture.activeTab],
    ["close_all_file"],
  ]);
});

test("close shortcuts close the window when no tabs are open", () => {
  const fixture = createTabActionFixture([]);
  const titleBarDisabled = getTitleBarCloseItems(fixture);

  fixture.keyBinding.exec({ action: "close_file" }, {});
  fixture.keyBinding.exec({ action: "close_all_file" }, {});

  assert.deepEqual(fixture.calls, [["close_window"], ["close_window"]]);
  assert.equal(titleBarDisabled.get("close_file"), false);
  assert.equal(titleBarDisabled.get("close_all_file"), false);
  assert.equal(titleBarDisabled.get("save"), true);
  assert.equal(titleBarDisabled.get("unselect_all"), true);
});

test("the command palette hides file commands outside a file tab", () => {
  let panelOptions;
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    USERCONFIG_KEYBINDING: [
      { action: "open_command", key: "Meta+Shift+P", in_editor: false },
      { action: "save_as", key: "Meta+Shift+S", in_editor: false },
      { action: "quick_open", key: "Meta+P", in_editor: false },
      { action: "next_tab", key: "Ctrl+Tab", in_editor: false },
      { action: "previous_tab", key: "Ctrl+Shift+Tab", in_editor: false },
      { action: "find", key: "Meta+F", in_editor: false },
      { action: "go_to_line", key: "Meta+G", in_editor: false },
      { action: "delete_line", key: "Meta+Shift+K", in_editor: false },
      { action: "toggle_search", key: "Meta+Shift+F", in_editor: false },
    ],
    CONFIG_KEYBINDING_DISPLAY: (key) => key,
  });
  const keyBinding = new KeyBinding({
    tabManager: {
      tabs: [], activeFile: null, canCycleTabs: false,
      prepareForQuit: async () => true,
    },
    quickPanel: {
      isOpen: () => false,
      open: (options) => {
        panelOptions = options;
      },
    },
  });

  keyBinding.control_open_command();

  assert.deepEqual(
    [...panelOptions.items].map((item) => item.id),
    ["select-color-theme", "open-settings-json", "open-version-manager", "developer-performance", "quick_open", "toggle_search"],
  );
});

test("the command palette includes tab cycling for two views and no active file", () => {
  let panelOptions;
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    USERCONFIG_KEYBINDING: [
      { action: "next_tab", key: "Ctrl+Tab", in_editor: false },
      { action: "previous_tab", key: "Ctrl+Shift+Tab", in_editor: false },
    ],
    CONFIG_KEYBINDING_DISPLAY: (key) => key,
  });
  const tabs = [{ id: 1, type: "settings" }, { id: 2, type: "picture" }];
  const keyBinding = new KeyBinding({
    tabManager: { tabs, activeFile: null, canCycleTabs: true },
    quickPanel: {
      isOpen: () => false,
      open: (options) => { panelOptions = options; },
    },
  });

  keyBinding.control_open_command();

  assert.equal(
    JSON.stringify(panelOptions.items.map((item) => item.id)
      .filter((id) => id === "next_tab" || id === "previous_tab")),
    JSON.stringify(["next_tab", "previous_tab"]),
  );
});

test("the command palette exposes Save As when a file is active", () => {
  let panelOptions;
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    USERCONFIG_KEYBINDING: [
      { action: "open_command", key: "Meta+Shift+P", in_editor: false },
      { action: "save_as", key: "Mod+Shift+S", in_editor: false },
    ],
    CONFIG_KEYBINDING_DISPLAY: (key) => key,
  });
  const keyBinding = new KeyBinding({
    tabManager: { activeFile: { path: "/workspace/file.js" } },
    quickPanel: {
      isOpen: () => false,
      open: (options) => { panelOptions = options; },
    },
  });

  keyBinding.control_open_command();

  const saveAs = panelOptions.items.find((item) => item.id === "save_as");
  assert.equal(saveAs.label, "Save As");
  assert.equal(saveAs.shortcut, "Mod+Shift+S");
});

test("Save and Save As dispatch to separate file operations", () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const keyBinding = new KeyBinding({
    tabManager: {
      activeFile: {
        async save() { calls.push("save"); },
        async saveAs() { calls.push("save-as"); },
      },
    },
  });

  keyBinding.exec({ action: "save" }, { shiftKey: true });
  keyBinding.exec({ action: "save_as" }, {});

  assert.deepEqual(calls, ["save", "save-as"]);
});

test("the command palette exposes settings categories", () => {
  let panelOptions;
  const SettingsView = {
    getSettings: () => [
      { category: "Editor" },
      { category: "Files" },
      { category: "Shortcuts" },
    ],
  };
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    SettingsView,
    USERCONFIG_KEYBINDING: [],
    CONFIG_KEYBINDING_DISPLAY: (key) => key,
  });
  const editor = {
    tabManager: { activeFile: null },
    get settingsView() { throw new Error("Settings view should stay lazy"); },
    quickPanel: {
      isOpen: () => false,
      open: (options) => { panelOptions = options; },
    },
  };
  const keyBinding = new KeyBinding(editor);
  keyBinding.control_open_command();

  assert.deepEqual([...panelOptions.items].map((item) => item.label), [
    "Select Color Theme",
    "Open Settings (JSON)",
    "Open Editor Settings (UI)",
    "Open Files Settings (UI)",
    "Open Shortcuts Settings (UI)",
    "Version Manager",
    "Developer: Performance",
  ]);
});

test("Reload Window saves the current state before reloading", async () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const keyBinding = new KeyBinding({
    isOnInit: false,
    tabManager: { activeFile: null, prepareForQuit: async () => true },
    statesManager: {
      save: async () => {
        calls.push("save-state");
        return true;
      },
    },
    api: {
      appCommand: async (command) => {
        calls.push(command);
        return true;
      },
    },
  });

  assert.equal(await keyBinding.control_reload_window(), true);
  assert.deepEqual(calls, ["save-state", "view.reload"]);
});

test("Reload Window is cancelled when saving the state fails", async () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const keyBinding = new KeyBinding({
    isOnInit: false,
    tabManager: { activeFile: null, prepareForQuit: async () => true },
    statesManager: { save: async () => false },
    api: { appCommand: (command) => calls.push(command) },
  });

  assert.equal(await keyBinding.control_reload_window(), false);
  assert.deepEqual(calls, []);
});

test("Reload Window stops when the dirty-file flow is cancelled", async () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const keyBinding = new KeyBinding({
    isOnInit: false,
    tabManager: { activeFile: null, prepareForQuit: async () => false },
    statesManager: { save: async () => calls.push("save-state") },
    api: { appCommand: (command) => calls.push(command) },
  });

  assert.equal(await keyBinding.control_reload_window(), false);
  assert.deepEqual(calls, []);
});

test("Reload Window is unavailable while the editor is initializing", async () => {
  const calls = [];
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const keyBinding = new KeyBinding({
    isOnInit: true,
    tabManager: { prepareForQuit: async () => calls.push("prepare-for-quit") },
    statesManager: { save: async () => calls.push("save-state") },
    api: { appCommand: (command) => calls.push(command) },
  });

  assert.equal(await keyBinding.control_reload_window(), false);
  assert.deepEqual(calls, []);
});

test("tab and titlebar propagate the active file context to both menus", () => {
  const root = path.resolve(__dirname, "..");
  const tabManager = fs.readFileSync(
    path.join(root, "src/js/manager/TabManager.js"),
    "utf8",
  );
  const titleBar = fs.readFileSync(
    path.join(root, "src/js/addon/TitleBar.js"),
    "utf8",
  );

  assert.match(
    tabManager,
    /syncMenuContext\(\)\s*\{\s*return this\.editor\.refreshMenuContext\?\.\(\) === true;/,
  );
  assert.match(
    titleBar,
    /\["Go to Line\.\.\.", "go_to_line", \{ needsFile: true \}\]/,
  );
});

test("the command palette exposes only the useful language server actions", () => {
  const bindings = applicationBindings();
  const registered = [
    ["lsp_completion", "Language Server: Trigger Completion"],
    ["lsp_signature_help", "Language Server: Signature Help"],
    ["lsp_hover", "Language Server: Show Hover"],
    ["lsp_definition", "Language Server: Go to Definition"],
    ["lsp_declaration", "Language Server: Go to Declaration"],
    ["lsp_implementation", "Language Server: Go to Implementation"],
    ["lsp_type_definition", "Language Server: Go to Type Definition"],
    ["lsp_references", "Language Server: Find References"],
    ["lsp_rename", "Language Server: Rename Symbol"],
    ["lsp_code_action", "Language Server: Show Code Actions"],
    ["lsp_format_document", "Language Server: Format Document"],
    ["lsp_document_symbols", "Language Server: Document Symbols"],
    ["lsp_workspace_symbols", "Language Server: Workspace Symbols"],
    ["lsp_show_problems", "Language Server: Show Problems"],
  ];
  assert.deepEqual(
    bindings
      .filter((binding) => binding.action.startsWith("lsp_"))
      .map((binding) => [binding.action, binding.label]),
    registered,
  );
  const excluded = ["lsp_completion", "lsp_signature_help", "lsp_hover"];
  const expected = registered.filter(([action]) => !excluded.includes(action));
  for (const [action] of registered) {
    const binding = bindings.find((item) => item.action === action);
    assert.equal(binding.in_editor, false, `${action} is palette-dispatchable`);
    if (excluded.includes(action)) assert.equal(binding.palette, false);
    else assert.notEqual(binding.palette, false);
  }

  let panelOptions;
  const calls = [];
  const lspBindings = bindings
    .filter((binding) => binding.action.startsWith("lsp_"))
    .map((binding) => ({
      ...binding,
      key: binding.action === "lsp_format_document" ? "Alt+Shift+F" : null,
    }));
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding", {
    USERCONFIG_KEYBINDING: lspBindings,
    CONFIG_KEYBINDING_DISPLAY: (key) => key,
  });
  const capabilities = Object.fromEntries(registered
    .map(([action]) => action)
    .filter((action) => !excluded.includes(action) && action !== "lsp_show_problems")
    .map((action) => [action, true]));
  const keyBinding = new KeyBinding({
    tabManager: { activeFile: { path: "/workspace/main.ts" }, tabs: [] },
    lspController: new Proxy({}, {
      get: (_target, property) => property === "getMenuCapabilities"
        ? () => capabilities
        : () => calls.push(String(property)),
    }),
    quickPanel: {
      isOpen: () => false,
      open: (options) => { panelOptions = options; },
    },
  });
  keyBinding.editor.keyBinding = keyBinding;

  keyBinding.control_open_command();

  const items = panelOptions.items.filter((item) => item.id.startsWith("lsp_"));
  assert.deepEqual(
    Array.from(items, (item) => item.id),
    expected.map(([action]) => action),
  );
  for (const action of excluded) {
    assert.equal(items.some((item) => item.id === action), false, `${action} stays out of the palette`);
  }
  assert.equal(
    items.find((item) => item.id === "lsp_format_document").shortcut,
    "Alt+Shift+F",
  );
  assert.equal(
    items.find((item) => item.id === "lsp_show_problems").label,
    "Language Server: Show Problems",
  );

  keyBinding.executeCommandItem(
    items.find((item) => item.id === "lsp_format_document"),
  );
  keyBinding.executeCommandItem(
    items.find((item) => item.id === "lsp_show_problems"),
  );
  assert.deepEqual(calls, ["formatDocument", "showProblems"]);

  const keybindingSource = fs.readFileSync(
    path.join(__dirname, "..", "src/js/addon/KeyBinding.js"),
    "utf8",
  );
  assert.match(keybindingSource, /item\.palette !== false/);
});
