const test = require("node:test");
const assert = require("node:assert/strict");

const { loadMain } = require("./helpers/main-runtime");
const {
  toElectronAccelerator,
} = require("../dist/ts/keybindings/ElectronAccelerator.js");
const { loadGlobal } = require("./helpers/runtime");
const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");

function createMenuHarness(overrides = {}, platform = "darwin") {
  const installed = [];
  const recentFolders = Array.isArray(overrides.recentFolders)
    ? overrides.recentFolders
    : [];
  const openRecentCalls = [];
  const openWorkspaceCalls = [];
  const rendererMessages = [];
  const rendererScripts = [];
  let clearRecentCalls = 0;

  class Menu {
    constructor() {
      this.items = [];
    }

    append(item) {
      this.items.push(item);
    }

    insert(index, item) {
      this.items.splice(index, 0, item);
    }

    removeAt(index) {
      this.items.splice(index, 1);
    }

    find(predicate) {
      return this.items.find(predicate);
    }

    map(callback) {
      return this.items.map(callback);
    }

    getMenuItemById(id) {
      const find = (items) => {
        for (const item of items || []) {
          if (item.id === id) return item;
          const nested = find(item.submenu);
          if (nested) return nested;
        }
        return null;
      };
      return find(this.items);
    }

    static setApplicationMenu(menu) {
      installed.push(menu);
    }
  }

  class MenuItem {
    constructor(options) {
      const { accelerator, submenu, ...properties } = options;
      Object.assign(this, properties);
      Object.defineProperty(this, "accelerator", {
        configurable: false,
        enumerable: true,
        value: accelerator,
        writable: false,
      });
      if (Array.isArray(submenu)) this.submenu = submenu;
      else if (submenu) this.submenu = submenu;
    }
  }

  const values = new Map([
    ["files.autoSave", false],
    ["keybindings.new_file", "Mod+N"],
    ["keybindings.run_file", "Mod+R"],
    ["keybindings.run_in_terminal", "Mod+Shift+R"],
    ["keybindings.stop_run", "Mod+."],
    ["keybindings.open_file", "Mod+O"],
    ["keybindings.quick_open", "Mod+P"],
    ["keybindings.go_to_line", "Mod+G"],
    ["keybindings.open_folder", "Mod+Shift+O"],
    ["keybindings.save", "Mod+S"],
    ["keybindings.save_as", "Mod+Shift+S"],
    ["keybindings.close_file", "Mod+W"],
    ["keybindings.close_all_file", "Mod+Shift+W"],
    ["keybindings.next_tab", "Ctrl+Tab"],
    ["keybindings.previous_tab", "Ctrl+Shift+Tab"],
    ["keybindings.undo", "Mod+Z"],
    ["keybindings.redo", "Mod+Y"],
    ["keybindings.cut", "Mod+X"],
    ["keybindings.copy", "Mod+C"],
    ["keybindings.paste", "Mod+V"],
    ["keybindings.find", "Mod+F"],
    ["keybindings.lsp_rename", "F2"],
    ["keybindings.lsp_format_document", "Alt+Shift+F"],
    ["keybindings.lsp_code_action", "Mod+."],
    ["keybindings.lsp_show_problems", "Mod+Shift+M"],
    ["keybindings.delete_line", "Mod+Shift+K"],
    ["keybindings.select_all", "Mod+A"],
    ["keybindings.toggle_file_explorer", "Mod+B"],
    ["keybindings.toggle_search", "Mod+Shift+F"],
    ["keybindings.toggle_agent", "Mod+L"],
    ["keybindings.open_settings", null],
    ["keybindings.quit_app", "Mod+Q"],
    ["keybindings.reload_window", "Mod+R"],
    ["keybindings.open_command", "Mod+Shift+P"],
    ...Object.entries(overrides),
  ]);

  const { AppMenu } = loadMain(
    "dist/ts/addon/Menu.js",
    { electron: { Menu, MenuItem, dialog: {} } },
    { process: { platform } },
  );
  const appMenu = new AppMenu(
    { webContents: {
      send: (...args) => rendererMessages.push(args),
      executeJavaScript: async (script) => {
        rendererScripts.push(script);
        return false;
      },
    } },
    {
      app: {
        settings: { get: (key) => values.get(key) },
        recentFolders: { getAll: () => [...recentFolders] },
        windowManager: {
          openWorkspaceInNewWindow: (folderPath) => openWorkspaceCalls.push(folderPath),
        },
      },
      requestOpenRecentFolder: (folderPath) => openRecentCalls.push(folderPath),
      clearRecentFolders: async () => { clearRecentCalls++; },
    },
  );
  appMenu.activate();

  function item(label) {
    const find = (entries) => {
      for (const entry of entries || []) {
        if (entry.label === label) return entry;
        const nested = find(entry.submenu);
        if (nested) return nested;
      }
      return null;
    };
    const found = find(appMenu.menu.items);
    if (found) return found;
    throw new Error(`Missing native menu item: ${label}`);
  }

  return {
    appMenu,
    installed,
    item,
    values,
    openRecentCalls,
    openWorkspaceCalls,
    rendererMessages,
    rendererScripts,
    get clearRecentCalls() { return clearRecentCalls; },
  };
}

test("NCE shortcuts convert to Electron accelerators through one normalizer", () => {
  assert.equal(toElectronAccelerator("Mod+F"), "CommandOrControl+F");
  assert.equal(
    toElectronAccelerator("Mod+Shift+P"),
    "CommandOrControl+Shift+P",
  );
  assert.equal(
    toElectronAccelerator("Mod+Alt+X"),
    "CommandOrControl+Alt+X",
  );
  assert.equal(toElectronAccelerator("Ctrl+Alt+X"), "Control+Alt+X");
  assert.equal(toElectronAccelerator("Mod+,", "darwin"), "CommandOrControl+,");
  assert.equal(toElectronAccelerator("Space"), undefined);
  assert.equal(toElectronAccelerator("Shift+Space"), undefined);
  assert.equal(toElectronAccelerator("Alt+Space"), undefined);
  assert.equal(toElectronAccelerator("Ctrl+Space", "win32"), "Control+Space");
  for (const platform of ["darwin", "win32", "linux"]) {
    assert.equal(toElectronAccelerator("F5", platform), "F5");
    assert.equal(toElectronAccelerator("F12", platform), "F12");
    assert.equal(toElectronAccelerator("Shift+F5", platform), "Shift+F5");
    assert.equal(toElectronAccelerator("Mod+Shift+F5", platform), "CommandOrControl+Shift+F5");
    assert.equal(toElectronAccelerator("A", platform), undefined);
    assert.equal(toElectronAccelerator("Shift+Space", platform), undefined);
  }
  assert.equal(toElectronAccelerator("Mod+Space", "darwin"), undefined);
  assert.equal(toElectronAccelerator("Ctrl+Space", "darwin"), undefined);
  assert.equal(toElectronAccelerator("Mod+Tab", "darwin"), undefined);
  assert.equal(toElectronAccelerator("Alt+F4", "win32"), undefined);
  assert.equal(toElectronAccelerator("Ctrl+Alt+Delete", "win32"), undefined);
  assert.equal(toElectronAccelerator("Ctrl+Alt+F3", "linux"), undefined);
  assert.equal(toElectronAccelerator("Mod+^", "darwin"), undefined);
  assert.equal(
    toElectronAccelerator("Mod+^", "win32"),
    "CommandOrControl+^",
  );
  assert.equal(toElectronAccelerator("Mod+Shift+¨"), undefined);
  assert.equal(toElectronAccelerator("Hyper+X"), undefined);
  assert.equal(toElectronAccelerator(null), undefined);
});

test("native menu does not install Space or Shift+Space as app accelerators", () => {
  const { appMenu, item, values } = createMenuHarness({
    "keybindings.open_folder": "Space",
  });

  assert.equal(item("Open Folder...").accelerator, undefined);

  values.set("keybindings.open_folder", "Shift+Space");
  appMenu.refreshKeybindings();
  assert.equal(item("Open Folder...").accelerator, undefined);

  values.set("keybindings.open_folder", "Mod+Shift+O");
  appMenu.refreshKeybindings();
  assert.equal(
    item("Open Folder...").accelerator,
    "CommandOrControl+Shift+O",
    "explicit app shortcuts with Command/Control remain native accelerators",
  );
});

test("Ctrl+Tab tab cycling accelerators stay explicit across platforms", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    assert.equal(toElectronAccelerator("Ctrl+Tab", platform), "Control+Tab");
    assert.equal(
      toElectronAccelerator("Ctrl+Shift+Tab", platform),
      "Control+Shift+Tab",
    );
  }
});

test("native menu actions are routed back through the renderer keybinding manager", () => {
  const fixture = createMenuHarness();

  fixture.item("Go to File...").click();
  fixture.item("Next Tab").click();
  fixture.item("Previous Tab").click();
  fixture.item("Save As...").click();
  fixture.item("Settings...").click();

  assert.deepEqual(JSON.parse(JSON.stringify(fixture.rendererMessages)), [
    ["keybinding-action-requested", "quick_open", {}],
    ["keybinding-action-requested", "next_tab", {}],
    ["keybinding-action-requested", "previous_tab", {}],
    ["keybinding-action-requested", "save_as", {}],
    ["keybinding-action-requested", "open_settings", {}],
  ]);
});

test("native Go menu mirrors the renderer commands, order and dynamic LSP availability", () => {
  const { appMenu, item, rendererMessages } = createMenuHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(appMenu.menu.items.map((entry) => entry.label))), [
    "NCE", "File", "Edit", "View", "Go", "Run", "Terminal", "Help",
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(appMenu.menu.items.find((entry) => entry.label === "Go").submenu
    .map((entry) => entry.type === "separator" ? null : [entry.label, entry.id]))), [
    ["Go to File...", "go-to-file"],
    ["Go to Line...", "go-to-line"],
    ["Go to Symbol...", "go-to-document-symbols"],
    ["Go to Symbol in Workspace...", "go-to-workspace-symbols"],
    null,
    ["Go to Definition", "go-to-definition"],
    ["Go to Declaration", "go-to-declaration"],
    ["Go to Type Definition", "go-to-type-definition"],
    ["Go to Implementation", "go-to-implementation"],
    ["Go to References", "go-to-references"],
  ]);
  assert.equal(appMenu.menu.items.find((entry) => entry.label === "Edit").submenu
    .some((entry) => entry.label === "Go to Line..."), false);
  assert.equal(appMenu.menu.items.find((entry) => entry.label === "View").submenu
    .some((entry) => entry.label === "Go to File..."), false);

  appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {
      go_to_line: true,
      quick_open: true,
      lsp_document_symbols: true,
      lsp_workspace_symbols: true,
      lsp_definition: true,
      lsp_declaration: false,
      lsp_type_definition: true,
      lsp_implementation: false,
      lsp_references: true,
    },
  });
  assert.equal(item("Go to File...").enabled, true);
  assert.equal(item("Go to Line...").enabled, true);
  assert.equal(item("Go to Definition").enabled, true);
  assert.equal(item("Go to Declaration").enabled, false);
  assert.equal(item("Go to Implementation").enabled, false);
  item("Go to Symbol in Workspace...").click();
  item("Go to References").click();
  assert.deepEqual(JSON.parse(JSON.stringify(rendererMessages.slice(-2))), [
    ["keybinding-action-requested", "lsp_workspace_symbols", {}],
    ["keybinding-action-requested", "lsp_references", {}],
  ]);
});

test("native Run menu mirrors the renderer and follows per-file action state", () => {
  const { appMenu, item, rendererMessages } = createMenuHarness();
  const runMenu = () => appMenu.menu.items.find((entry) => entry.label === "Run").submenu;
  assert.deepEqual(JSON.parse(JSON.stringify(runMenu().map((entry) =>
    entry.type === "separator" ? null : [entry.label, entry.id]))), [
    ["Run", "run-file"],
    ["Run in Terminal", "run-in-terminal"],
    ["Run with Arguments...", "run-with-arguments"],
    null,
    ["Stop", "run-stop"],
    ["Restart", "run-restart"],
    ["Restart in Terminal", "run-restart-terminal"],
    ["Build", "run-build"], ["Build & Run", "run-build-and-run"],
    ["Select Configuration…", "run-select-configuration"], ["Manage Configurations…", "run-manage-configurations"],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(runMenu().slice(0, 3).map((entry) => entry.enabled))), [false, false, false]);
  assert.deepEqual(JSON.parse(JSON.stringify(runMenu().slice(4).map((entry) => entry.enabled))),
    [false, false, false, false, false, false, false]);

  appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {
      run: true,
      run_in_terminal: true,
      run_with_arguments: true,
      stop: false,
      restart: false,
      restart_in_terminal: false,
      run_file: true,
      stop_run: false,
      reload_window: false,
    },
    effectiveShortcuts: {
      run_file: false,
      stop_run: false,
      reload_window: false,
      lsp_code_action: false,
    },
  });
  assert.equal(appMenu.menu.getMenuItemById("run-file").enabled, true);
  assert.equal(appMenu.menu.getMenuItemById("run-file").accelerator, undefined,
    "Run remains enabled when the user has no effective shortcut for it");
  appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {
      run: true,
      run_in_terminal: true,
      run_with_arguments: true,
      stop: false,
      restart: false,
      restart_in_terminal: false,
      run_file: true,
      stop_run: false,
      reload_window: false,
    },
    effectiveShortcuts: {
      run_file: true,
      stop_run: false,
      reload_window: false,
      lsp_code_action: false,
    },
  });
  assert.equal(appMenu.menu.getMenuItemById("run-file").accelerator, "CommandOrControl+R");
  assert.equal(item("Reload Window").accelerator, undefined);
  assert.equal(item("Run in Terminal").enabled, true);
  assert.equal(item("Run with Arguments...").enabled, true);

  appMenu.menu.getMenuItemById("run-file").click();
  item("Run in Terminal").click();
  item("Run with Arguments...").click();
  assert.deepEqual(JSON.parse(JSON.stringify(rendererMessages.slice(-3))), [
    ["keybinding-action-requested", "run", {}],
    ["keybinding-action-requested", "run_in_terminal", {}],
    ["keybinding-action-requested", "run_with_arguments", {}],
  ]);

  appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {
      run: false,
      run_in_terminal: false,
      run_with_arguments: false,
      stop: true,
      restart: true,
      restart_in_terminal: true,
      run_file: true,
      stop_run: true,
      reload_window: false,
    },
    effectiveShortcuts: {
      run_file: false,
      stop_run: true,
      reload_window: false,
      lsp_code_action: false,
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(runMenu().slice(0, 3).map((entry) => entry.enabled))), [false, false, false]);
  assert.deepEqual(JSON.parse(JSON.stringify(runMenu().slice(4).map((entry) => entry.enabled))),
    [true, true, true, false, false, false, false]);
  assert.equal(appMenu.menu.getMenuItemById("run-file").accelerator, undefined);
  assert.equal(item("Reload Window").accelerator, undefined,
    "the Run/Stop shortcut remains assigned to the live file");
  assert.equal(item("Stop").accelerator, "CommandOrControl+.");
  item("Stop").click();
  assert.deepEqual(JSON.parse(JSON.stringify(rendererMessages.at(-1))), [
    "keybinding-action-requested", "stop", {},
  ]);
});

test("native menu order and Edit/View commands match the cross-platform menu contract", () => {
  const { appMenu, item } = createMenuHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(appMenu.menu.items.map((entry) => entry.label))), [
    "NCE", "File", "Edit", "View", "Go", "Run", "Terminal", "Help",
  ]);
  const menuLabels = (label) => appMenu.menu.items.find((entry) => entry.label === label)
    .submenu.map((entry) => entry.type === "separator" ? null : entry.label);
  const edit = menuLabels("Edit");
  assert.ok(edit.includes("Rename Symbol"));
  assert.ok(edit.includes("Format Document"));
  assert.ok(edit.includes("Show Code Actions"));
  assert.ok(edit.indexOf("Delete Line") < edit.indexOf("Rename Symbol"));
  assert.ok(edit.indexOf("Show Code Actions") < edit.indexOf("Settings..."));
  const view = menuLabels("View");
  assert.deepEqual(JSON.parse(JSON.stringify(view.filter(Boolean))), [
    "File Explorer", "Search", "Source Control", "Agent", "Output", "Problems",
    "Next Tab", "Previous Tab", "Command Palette", "Toggle Fullscreen", "Reload Window",
  ]);
  const file = menuLabels("File");
  assert.deepEqual(JSON.parse(JSON.stringify(file)), [
    "New Window", "Open Folder in New Window...", null, "New File", null,
    "Open File...", "Open Folder...", "Open Recent", null, "Save", "Save As...",
    null, "Auto Save", null, "Close File", "Close All Files", null,
    "Close Window", null, "Quit NCE",
  ]);
  assert.equal(item("Problems").enabled, false, "the renderer supplies current window availability");
});

test("native Edit and View actions follow live capability context and keep shortcut ownership", () => {
  const { appMenu, item, rendererMessages } = createMenuHarness();
  assert.equal(item("Rename Symbol").enabled, false);
  assert.equal(item("Format Document").enabled, false);
  assert.equal(item("Show Code Actions").enabled, false);

  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {
      lsp_rename: true,
      lsp_format_document: false,
      lsp_code_action: true,
      lsp_show_problems: true,
      git_open_source_control: true,
      toggle_output: true,
      stop_run: true,
    },
    effectiveShortcuts: {
      stop_run: true,
      reload_window: false,
      lsp_code_action: false,
    },
  }), true);
  assert.equal(item("New Line").enabled, true);
  assert.equal(item("Rename Symbol").enabled, true);
  assert.equal(item("Format Document").enabled, false);
  assert.equal(item("Show Code Actions").enabled, true);
  assert.equal(item("Show Code Actions").accelerator, undefined,
    "Stop owns Mod+. while a supervised run can be stopped");
  assert.equal(item("Problems").enabled, true,
    "Problems stays available without an active diagnostic");
  assert.equal(item("Source Control").enabled, true);
  assert.equal(item("Output").enabled, true);

  item("Rename Symbol").click();
  item("Show Code Actions").click();
  item("Problems").click();
  item("Source Control").click();
  item("Output").click();
  item("New Line").click();
  assert.deepEqual(JSON.parse(JSON.stringify(rendererMessages.slice(-6))), [
    ["keybinding-action-requested", "lsp_rename", {}],
    ["keybinding-action-requested", "lsp_code_action", {}],
    ["keybinding-action-requested", "lsp_show_problems", {}],
    ["keybinding-action-requested", "git_open_source_control", {}],
    ["keybinding-action-requested", "toggle_output", {}],
    ["keybinding-action-requested", "newline", {}],
  ]);

  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: { lsp_code_action: true, stop_run: false },
    effectiveShortcuts: { lsp_code_action: true },
  }), true);
  assert.equal(item("Show Code Actions").accelerator, "CommandOrControl+.");
  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: {},
    effectiveShortcuts: { unknown_action: true },
  }), false);
});

test("native menu context is validated and updates only the current window menu state", () => {
  const { appMenu, item } = createMenuHarness();
  const menu = appMenu.menu;
  assert.equal(item("Kill Terminal").enabled, false);
  assert.equal(item("Kill All Terminals").enabled, false);
  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: true,
    actions: {
      kill_terminal: true,
      kill_all_terminals: false,
      go_to_line: true,
      reload_window: true,
    },
    effectiveShortcuts: { reload_window: true, lsp_code_action: false },
  }), true);
  assert.equal(appMenu.menu, menu,
    "ordinary enabled-state changes update the existing native menu in place");
  assert.equal(item("Kill Terminal").enabled, true);
  assert.equal(item("Kill All Terminals").enabled, false);
  assert.equal(item("Go to Line...").enabled, true);
  assert.equal(item("Next Tab").enabled, true);

  assert.equal(appMenu.setMenuContext({
    hasActiveFile: false,
    canCycleTabs: false,
    actions: { kill_terminal: "yes" },
  }), false);
  assert.equal(appMenu.setMenuContext({
    hasActiveFile: false,
    canCycleTabs: false,
    actions: { unknown_action: true },
  }), false);
  assert.equal(item("Kill Terminal").enabled, true, "invalid updates leave the last valid context intact");
});

test("renderer menu contexts apply on macOS, Windows and Linux without cross-window state", () => {
  const tabManager = { activeTab: null, activeFile: null, canCycleTabs: false };
  let shortcutOwner = "run_file";
  const keyBinding = Object.create(KeyBinding.prototype);
  keyBinding.editor = {
    tabManager,
    keyBindingManager: {
      getEffectiveShortcut: (action) => action === shortcutOwner ? "Mod+R" : null,
    },
  };
  keyBinding.isMenuActionEnabled = () => true;
  const context = () => keyBinding.getMenuContext();

  for (const platform of ["darwin", "win32", "linux"]) {
    const first = createMenuHarness({}, platform);
    const second = createMenuHarness({}, platform);
    assert.equal(first.appMenu.menu !== null, platform === "darwin");
    if (platform !== "darwin") {
      assert.deepEqual(first.installed, [null], `${platform} does not install a native menu`);
    }

    tabManager.activeTab = null;
    tabManager.activeFile = null;
    tabManager.canCycleTabs = false;
    assert.equal(first.appMenu.setMenuContext(context()), true);
    assert.equal(first.appMenu.hasActiveFile, false);
    assert.equal(first.appMenu.canCycleTabs, false);

    tabManager.activeTab = { type: "file" };
    tabManager.activeFile = { path: "/workspace/a.js" };
    assert.equal(first.appMenu.setMenuContext(context()), true);
    assert.equal(first.appMenu.hasActiveFile, true,
      `${platform} applies active-file state without depending on its native menu`);
    assert.equal(first.appMenu.canCycleTabs, false);

    tabManager.canCycleTabs = true;
    assert.equal(first.appMenu.setMenuContext(context()), true);
    assert.equal(first.appMenu.canCycleTabs, true,
      `${platform} enables cycling when multiple tabs are available`);
    tabManager.canCycleTabs = false;
    assert.equal(first.appMenu.setMenuContext(context()), true);
    assert.equal(first.appMenu.canCycleTabs, false,
      `${platform} disables cycling when only one tab remains`);

    shortcutOwner = "stop_run";
    assert.equal(first.appMenu.setMenuContext(context()), true,
      `${platform} accepts the renderer's generated action identifiers`);
    assert.equal(first.appMenu.hasActiveFile, true);
    assert.equal(first.appMenu.canCycleTabs, false);
    assert.equal(second.appMenu.hasActiveFile, false,
      `${platform} keeps each window's context isolated`);

    assert.equal(first.appMenu.setMenuContext({
      hasActiveFile: false,
      canCycleTabs: true,
      actions: { unknown_action: true },
    }), false);
    assert.equal(first.appMenu.hasActiveFile, true,
      `${platform} rejects invalid contexts without changing applied state`);
    assert.equal(first.appMenu.canCycleTabs, false);
  }
});

test("native menu rebuilds only when a contextual shortcut changes owner", () => {
  const { appMenu, installed, item } = createMenuHarness();
  const initialMenu = appMenu.menu;
  assert.equal(appMenu.setMenuContext({
    hasActiveFile: false,
    canCycleTabs: false,
    actions: { reload_window: true },
    effectiveShortcuts: {
      run_file: false,
      stop_run: false,
      reload_window: true,
      lsp_code_action: false,
    },
  }), true);
  assert.equal(appMenu.menu, initialMenu,
    "an unchanged accelerator signature updates context in place");

  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: { run: true, run_file: true, reload_window: false },
    effectiveShortcuts: {
      run_file: true,
      stop_run: false,
      reload_window: false,
      lsp_code_action: false,
    },
  }), true);
  const runMenu = appMenu.menu;
  assert.notEqual(runMenu, initialMenu,
    "the Run item is rebuilt when it takes the Mod+R accelerator");
  assert.ok(installed.includes(runMenu), "the active window installs the rebuilt menu");
  assert.equal(appMenu.menu.getMenuItemById("run-file").accelerator, "CommandOrControl+R");
  assert.equal(item("Reload Window").accelerator, undefined);

  assert.equal(appMenu.setMenuContext({
    hasActiveFile: true,
    canCycleTabs: false,
    actions: { run: false, run_file: false, stop_run: true, reload_window: false },
    effectiveShortcuts: {
      run_file: false,
      stop_run: true,
      reload_window: false,
      lsp_code_action: false,
    },
  }), true);
  assert.notEqual(appMenu.menu, runMenu,
    "the menu is rebuilt when the run shortcut moves to Stop");
  assert.equal(appMenu.menu.getMenuItemById("run-file").accelerator, undefined);
  assert.equal(item("Stop").accelerator, "CommandOrControl+.");
});

test("native edit menu actions defer xterm textareas to terminal keybindings", async () => {
  const { appMenu, rendererMessages, rendererScripts } = createMenuHarness();

  for (const action of ["undo", "redo", "cut", "copy", "selectAll", "paste"]) {
    await appMenu.editAction(action);
  }

  assert.deepEqual(
    rendererMessages.map(([, action]) => action),
    ["undo", "redo", "cut", "copy", "select_all", "paste"],
  );
  assert.ok(rendererScripts.length >= 7, "the menu checks both edit and paste paths");
  assert.ok(
    rendererScripts.every((script) => script.includes('closest?.(".xterm")')),
    "native menu scripts detect xterm before handling its helper textarea as a regular input",
  );
});

test("native menu rebuilds from current keybindings and preserves static items", () => {
  const { appMenu, installed, item, values } = createMenuHarness({
    "files.autoSave": true,
  });

  assert.equal(item("Find").accelerator, "CommandOrControl+F");
  assert.equal(
    item("Command Palette").accelerator,
    "CommandOrControl+Shift+P",
  );
  assert.equal(item("File Explorer").accelerator, "CommandOrControl+B");
  assert.equal(item("Go to File...").accelerator, "CommandOrControl+P");
  assert.equal(item("Go to Line...").accelerator, "CommandOrControl+G");
  assert.equal(item("Agent").accelerator, "CommandOrControl+L");
  assert.equal(item("Next Tab").accelerator, "Control+Tab");
  assert.equal(item("Previous Tab").accelerator, "Control+Shift+Tab");
  assert.equal(item("Settings...").accelerator, undefined);
  assert.equal(item("Quit NCE").accelerator, "CommandOrControl+Q");
  assert.equal(item("Reload Window").accelerator, "CommandOrControl+R");
  assert.equal(item("Save As...").accelerator, "CommandOrControl+Shift+S");
  assert.equal(item("Save").accelerator, "CommandOrControl+S");
  assert.equal(appMenu.autoSaveItem.checked, true);
  assert.equal(item("Find").enabled, false);
  assert.equal(item("Go to Line...").enabled, false);
  assert.equal(item("Delete Line").enabled, false);

  appMenu.setFileActionsEnabled(true);
  assert.equal(item("Find").enabled, true);
  assert.equal(item("Go to Line...").enabled, true);
  assert.equal(item("Delete Line").enabled, true);

  values.set("keybindings.find", "Mod+L");
  values.set("keybindings.open_command", "Mod+Alt+P");
  values.set("keybindings.save", "Mod+Alt+S");
  values.set("keybindings.save_as", "Mod+Alt+Shift+S");
  appMenu.refreshKeybindings();

  assert.equal(item("Find").accelerator, "CommandOrControl+L");
  assert.notEqual(item("Find").accelerator, "CommandOrControl+F");
  assert.equal(
    item("Command Palette").accelerator,
    "CommandOrControl+Alt+P",
  );
  assert.equal(item("Save").accelerator, "CommandOrControl+Alt+S");
  assert.equal(item("Save As...").accelerator, "CommandOrControl+Alt+Shift+S");
  assert.equal(appMenu.autoSaveItem.checked, true);
  assert.equal(item("Find").enabled, true);

  values.set("keybindings.find", null);
  appMenu.refreshKeybindings();
  assert.equal(item("Find").label, "Find");
  assert.equal(item("Find").accelerator, undefined);

  values.set("keybindings.find", "Mod+F");
  appMenu.refreshKeybindings();
  assert.equal(item("Find").accelerator, "CommandOrControl+F");
  let findCalls = 0;
  appMenu.find = () => findCalls++;
  item("Find").click();
  assert.equal(findCalls, 1);
  assert.equal(installed.length, 4);
  assert.equal(installed.at(-1), appMenu.menu);
  assert.equal(
    appMenu.menu.items.filter((entry) => entry.label === "Edit").length,
    1,
  );
});

test("native Next and Previous Tab items follow the shared cycle availability", () => {
  const fixture = createMenuHarness();
  fixture.appMenu.setTabCyclingEnabled(false);
  assert.equal(fixture.item("Next Tab").enabled, false);
  assert.equal(fixture.item("Previous Tab").enabled, false);

  fixture.appMenu.setTabCyclingEnabled(true);
  assert.equal(fixture.item("Next Tab").enabled, true);
  assert.equal(fixture.item("Previous Tab").enabled, true);

  fixture.appMenu.setFileActionsEnabled(false);
  assert.equal(fixture.item("Next Tab").enabled, true);
  assert.equal(fixture.item("Previous Tab").enabled, true);
});

test("native Open Recent opens the selected folder and clears history", async () => {
  const fixture = createMenuHarness({
    recentFolders: ["/projects/NSH", "/projects/NCE"],
  });
  fixture.item("/projects/NCE").click();
  assert.deepEqual(fixture.openRecentCalls, ["/projects/NCE"]);
  await fixture.item("Clear Recently Opened").click();
  assert.equal(fixture.clearRecentCalls, 1);

  const empty = createMenuHarness();
  assert.equal(empty.item("No Recent Folders").enabled, false);
});

test("Window refreshes the native menu only after a persisted keybinding change", async () => {
  const savedKeys = [];
  let refreshes = 0;
  let autoSaveUpdates = 0;
  const fileContextUpdates = [];
  const menuContexts = [];
  const { Window } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  });
  const window = new Window({
    settings: {
      getAll: () => ({}),
      set: async (key, value) => {
        savedKeys.push(key);
        return !(key === "keybindings.find" && value === "Mod+P");
      },
    },
  });
  window.appMenu = {
    refreshKeybindings: () => refreshes++,
    setAutoSaveState: () => autoSaveUpdates++,
    setMenuContext: (context) => {
      if (typeof context?.hasActiveFile !== "boolean" ||
          typeof context?.canCycleTabs !== "boolean" ||
          !context?.actions || typeof context.actions !== "object") return false;
      menuContexts.push(context);
      fileContextUpdates.push(context.hasActiveFile);
      return true;
    },
  };

  assert.equal(await window.setSetting("keybindings.find", "Mod+L"), true);
  assert.equal(refreshes, 1);
  assert.equal(await window.setSetting("keybindings.find", "Mod+P"), false);
  assert.equal(refreshes, 1);
  assert.equal(await window.setSetting("editor.tabWidth", 4), true);
  assert.equal(refreshes, 1);
  assert.equal(await window.setSetting("files.autoSave", true), true);
  assert.equal(autoSaveUpdates, 1);
  assert.deepEqual(savedKeys, [
    "keybindings.find",
    "keybindings.find",
    "editor.tabWidth",
    "files.autoSave",
  ]);
  assert.equal(window.setMenuContext({ hasActiveFile: true, canCycleTabs: false, actions: {} }), true);
  assert.equal(window.setMenuContext({ hasActiveFile: false, canCycleTabs: true, actions: {} }), true);
  assert.equal(window.setMenuContext({ hasActiveFile: true, actions: {} }), false);
  assert.equal(window.setMenuContext("false"), false);
  assert.deepEqual(fileContextUpdates, [true, false]);
  assert.equal(menuContexts.length, 2);
});

test("native Build and configuration commands follow context and dispatch the same keys", () => {
  const { appMenu, item, rendererMessages } = createMenuHarness();
  assert.equal(item("Build").visible, false);
  assert.equal(item("Build & Run").visible, false);
  assert.equal(appMenu.setMenuContext({
    hasActiveFile: false, canCycleTabs: false,
    actions: { run: true, build: true, build_and_run: true, select_configuration: true, manage_configurations: true },
  }), true);
  assert.equal(appMenu.menu.getMenuItemById("run-file").enabled, true);
  assert.equal(item("Build").visible, true);
  item("Build").click();
  item("Build & Run").click();
  item("Select Configuration…").click();
  item("Manage Configurations…").click();
  assert.deepEqual(rendererMessages.slice(-4).map((entry) => entry[1]),
    ["build", "build_and_run", "select_configuration", "manage_configurations"]);
});
