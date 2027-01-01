import { Menu, MenuItem, BrowserWindow, dialog } from "electron";

import { Window } from "../Window";
import { toElectronAccelerator } from "../keybindings/ElectronAccelerator";

const MENU_CONTEXT_ACTION_IDS = [
  "save", "save_as", "close_file", "close_all_file", "find", "go_to_line",
  "select_all", "unselect_all", "delete_line", "next_tab", "previous_tab",
  "fold", "unfold", "toggle_fold", "fold_all", "unfold_all",
  "quick_open", "lsp_definition", "lsp_declaration", "lsp_type_definition",
  "lsp_implementation", "lsp_references", "lsp_document_symbols",
  "lsp_workspace_symbols", "lsp_rename", "lsp_format_document",
  "lsp_code_action", "lsp_show_problems", "run", "run_in_terminal",
  "run_with_arguments", "stop", "restart", "restart_in_terminal",
  "build", "build_and_run", "select_configuration", "manage_configurations",
  "run_file", "stop_run", "reload_window", "kill_terminal",
  "kill_all_terminals", "git_open_source_control", "toggle_output",
] as const;
const MENU_CONTEXT_ACTIONS = new Set<string>(MENU_CONTEXT_ACTION_IDS);
export type MenuContextAction = (typeof MENU_CONTEXT_ACTION_IDS)[number];
type MenuShortcutAction = "run_file" | "stop_run" | "reload_window" | "lsp_code_action";

export interface AppMenuContext {
  runSelection?: "project" | "custom";
  hasActiveFile: boolean;
  canCycleTabs: boolean;
  actions: Partial<Record<MenuContextAction, boolean>>;
  effectiveShortcuts?: Partial<Record<MenuShortcutAction, boolean>>;
}

export class AppMenu {
  menu: InstanceType<typeof Menu> | null;
  window: BrowserWindow;
  WinAPP: Window;
  autoSaveItem: InstanceType<typeof MenuItem> | null = null;
  private active = false;
  hasActiveFile = false;
  canCycleTabs = false;
  private menuContext: AppMenuContext = {
    hasActiveFile: false,
    canCycleTabs: false,
    actions: { reload_window: true },
    effectiveShortcuts: { reload_window: true },
  };
  private menuShortcutSignature: string | null = null;

  private readonly actionItemIds: Record<string, string[]> = {
    save: ["save"],
    save_as: ["save-as"],
    close_file: ["close-file"],
    close_all_file: ["close-all-files"],
    go_to_line: ["go-to-line"],
    next_tab: ["next-tab"],
    previous_tab: ["previous-tab"],
    quick_open: ["go-to-file"],
    newline: ["new-line"],
    fold: ["fold"],
    unfold: ["unfold"],
    toggle_fold: ["toggle-fold"],
    fold_all: ["fold-all"],
    unfold_all: ["unfold-all"],
    kill_terminal: ["kill-terminal"],
    kill_all_terminals: ["kill-all-terminals"],
    git_open_source_control: ["source-control"],
    toggle_output: ["view-output"],
    lsp_show_problems: ["show-problems"],
    lsp_definition: ["go-to-definition"],
    lsp_declaration: ["go-to-declaration"],
    lsp_type_definition: ["go-to-type-definition"],
    lsp_implementation: ["go-to-implementation"],
    lsp_references: ["go-to-references"],
    lsp_document_symbols: ["go-to-document-symbols"],
    lsp_workspace_symbols: ["go-to-workspace-symbols"],
    lsp_rename: ["rename-symbol"],
    lsp_format_document: ["format-document"],
    lsp_code_action: ["show-code-actions"],
    run: ["run-file"],
    run_in_terminal: ["run-in-terminal"],
    build: ["run-build"],
    build_and_run: ["run-build-and-run"],
    select_configuration: ["run-select-configuration"],
    manage_configurations: ["run-manage-configurations"],
    run_with_arguments: ["run-with-arguments"],
    stop: ["run-stop"],
    restart: ["run-restart"],
    restart_in_terminal: ["run-restart-terminal"],
  };

  readonly fileActionIds = [
    "save",
    "save-as",
    "close-file",
    "close-all-files",
    "undo",
    "redo",
    "cut",
    "copy",
    "paste",
    "find",
    "new-line",
    "go-to-line",
    "select-all",
    "unselect-all",
    "delete-line",
    "fold",
    "unfold",
    "toggle-fold",
    "fold-all",
    "unfold-all",
  ];

  static installWindowlessMenu(app: Window["app"]): void {
    if (process.platform !== "darwin") return;
    const menu = Menu.buildFromTemplate([
      {
        label: "NCE",
        submenu: [
          { label: "New Window", click: () => app.windowManager.createEmptyWindow() },
          { type: "separator" },
          { label: "Quit NCE", click: () => void app.requestQuitAll() },
        ],
      },
    ]);
    Menu.setApplicationMenu(menu);
  }

  constructor(window: BrowserWindow, WinAPP: Window) {
    this.window = window;
    this.WinAPP = WinAPP;

    this.menu = null;
    if (process.platform === "darwin") {
      this.refreshKeybindings();
    } else {
      Menu.setApplicationMenu(null);
    }
  }

  getAccelerator(action: string): string | undefined {
    const shortcut = this.WinAPP.app.settings?.get?.(`keybindings.${action}`);
    return toElectronAccelerator(
      typeof shortcut === "string" || shortcut === null ? shortcut : null,
    );
  }

  refreshKeybindings() {
    if (process.platform !== "darwin") return;

    this.menu = new Menu();
    this.autoSaveItem = null;
    this.init();
    this.setAutoSaveState(
      this.WinAPP.app.settings?.get?.("files.autoSave") === true,
    );
    this.applyMenuContext();
    this.menuShortcutSignature = this.getMenuShortcutSignature();
    if (this.active) Menu.setApplicationMenu(this.menu);
  }

  activate(): void {
    this.active = true;
    if (process.platform === "darwin" && this.menu)
      Menu.setApplicationMenu(this.menu);
  }

  deactivate(): void {
    this.active = false;
  }

  setFileActionsEnabled(enabled: boolean) {
    this.hasActiveFile = enabled === true;
    this.menuContext = { ...this.menuContext, hasActiveFile: this.hasActiveFile };
    for (const id of this.fileActionIds) {
      const item = this.menu?.getMenuItemById?.(id);
      if (item) item.enabled = this.hasActiveFile;
    }
  }

  setTabCyclingEnabled(enabled: boolean) {
    this.canCycleTabs = enabled === true;
    this.menuContext = { ...this.menuContext, canCycleTabs: this.canCycleTabs };
    for (const id of ["next-tab", "previous-tab"]) {
      const item = this.menu?.getMenuItemById?.(id);
      if (item) item.enabled = this.canCycleTabs;
    }
  }

  setMenuContext(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.hasActiveFile !== "boolean" ||
        typeof candidate.canCycleTabs !== "boolean" ||
        !candidate.actions || typeof candidate.actions !== "object" ||
        Array.isArray(candidate.actions)) return false;
    const actions = candidate.actions as Record<string, unknown>;
    if (Object.entries(actions).some(([action, enabled]) =>
      !MENU_CONTEXT_ACTIONS.has(action) || typeof enabled !== "boolean")) return false;
    const effectiveShortcuts = candidate.effectiveShortcuts;
    if (effectiveShortcuts !== undefined &&
        (!effectiveShortcuts || typeof effectiveShortcuts !== "object" ||
         Array.isArray(effectiveShortcuts) ||
         Object.entries(effectiveShortcuts as Record<string, unknown>).some(([action, enabled]) =>
           !["run_file", "stop_run", "reload_window", "lsp_code_action"].includes(action) ||
           typeof enabled !== "boolean"))) return false;

    this.menuContext = {
      hasActiveFile: candidate.hasActiveFile,
      ...(candidate.runSelection === "project" || candidate.runSelection === "custom"
        ? { runSelection: candidate.runSelection } : {}),
      canCycleTabs: candidate.canCycleTabs,
      actions: { ...actions } as Partial<Record<MenuContextAction, boolean>>,
      effectiveShortcuts: effectiveShortcuts
        ? { ...effectiveShortcuts as Partial<Record<MenuShortcutAction, boolean>> }
        : {},
    };
    const shortcutSignature = this.getMenuShortcutSignature();
    // Keep the application state current even when there is no native menu
    // (Windows/Linux), and before a macOS rebuild can fail. The public state is
    // also consumed by native tab-navigation checks independently of Menu.
    this.applyMenuContext();
    if (process.platform === "darwin" &&
        shortcutSignature !== this.menuShortcutSignature) {
      // Electron exposes MenuItem.accelerator as read-only, and Menu cannot
      // remove items after construction. Rebuild only when ownership of one of
      // the conflicting accelerators changes; ordinary context changes update
      // enabled flags in place below.
      this.refreshKeybindings();
      return true;
    }
    this.applyMenuContext();
    return true;
  }

  private applyMenuContext(): void {
    this.setFileActionsEnabled(this.menuContext.hasActiveFile);
    this.setTabCyclingEnabled(this.menuContext.canCycleTabs);
    for (const [action, ids] of Object.entries(this.actionItemIds)) {
      const enabled = this.menuContext.actions[action as MenuContextAction];
      if (typeof enabled !== "boolean") continue;
      for (const id of ids) {
        const item = this.menu?.getMenuItemById?.(id);
        if (item) {
          item.enabled = enabled;
          if (action === "build" || action === "build_and_run") item.visible = enabled;
          if (action === "run") item.label = this.runLabel();
        }
      }
    }
  }

  private runLabel(): string {
    if (this.menuContext.runSelection === "project") return "Run Project";
    if (this.menuContext.runSelection === "custom") return "Run Configuration";
    return "Run File";
  }

  private getMenuShortcutSignature(): string {
    return JSON.stringify([
      this.getContextualAccelerator("run_file") ?? null,
      this.getContextualAccelerator("stop_run") ?? null,
      this.getContextualAccelerator("reload_window") ?? null,
      this.getContextualAccelerator("lsp_code_action") ?? null,
    ]);
  }

  private getContextualAccelerator(
    action: "run_file" | "stop_run" | "reload_window" | "lsp_code_action",
  ): string | undefined {
    const enabled = this.menuContext.effectiveShortcuts?.[action] === true;
    return enabled ? this.getAccelerator(action) : undefined;
  }

  getRecentFolderItems() {
    const folders = this.WinAPP.app.recentFolders?.getAll?.() || [];
    if (folders.length === 0) {
      return [{ label: "No Recent Folders", enabled: false }];
    }
    return [
      ...folders.map((folderPath: string) => ({
        label: folderPath,
        click: () => this.WinAPP.requestOpenRecentFolder(folderPath),
      })),
      { type: "separator" as const },
      {
        label: "Clear Recently Opened",
        click: () => void this.WinAPP.clearRecentFolders(),
      },
    ];
  }

  init() {
    if (!this.menu) return;
    const quitAccelerator = this.getAccelerator("quit_app");
    this.menu.append(
      new MenuItem({
        label: "NCE",

        submenu: [
          {
            label: "About NCE",
            click: () => this.showAbout(),
          },
          {
            label: "Quit NCE",

            accelerator: quitAccelerator,

            click: () => this.exitApp(),
          },
        ],
      }),
    );

    /*
     * =======================================================
     * FILE
     * =======================================================
     */

    this.menu.append(
      new MenuItem({
        label: "File",

        submenu: [
          {
            label: "New Window",
            accelerator: this.getAccelerator("new_window"),
            click: () => this.WinAPP.executeWindowCommand("window.new"),
          },

          {
            label: "Open Folder in New Window...",
            accelerator: this.getAccelerator("open_folder_in_new_window"),
            click: () => this.WinAPP.app.openFolderInNewWindow(),
          },

          { type: "separator" },

          {
            label: "New File",

            accelerator: this.getAccelerator("new_file"),

            click: () => this.newFile(),
          },

          {
            type: "separator",
          },

          {
            label: "Open File...",

            accelerator: this.getAccelerator("open_file"),

            click: () => this.openFile(),
          },

          {
            label: "Open Folder...",

            accelerator: this.getAccelerator("open_folder"),

            click: () => this.openFolder(),
          },

          {
            label: "Open Recent",
            submenu: this.getRecentFolderItems(),
          },

          {
            type: "separator",
          },

          {
            id: "save",
            label: "Save",

            accelerator: this.getAccelerator("save"),

            click: () => this.saveFile(),
          },

          {
            id: "save-as",
            label: "Save As...",

            accelerator: this.getAccelerator("save_as"),

            click: () => this.saveFileAs(),
          },

          {
            type: "separator",
          },

          {
            id: "auto-save",
            label: "Auto Save",
            type: "checkbox",
            checked: false,
            click: () =>
              this.window.webContents.send("auto-save-toggle-requested"),
          },

          {
            type: "separator",
          },

          {
            id: "close-file",
            label: "Close File",

            accelerator: this.getAccelerator("close_file"),

            click: () => this.closeFile(),
          },

          {
            id: "close-all-files",
            label: "Close All Files",

            accelerator: this.getAccelerator("close_all_file"),

            click: () => this.closeAllFiles(),
          },

          {
            type: "separator",
          },

          {
            label: "Close Window",
            accelerator: this.getAccelerator("close_window"),
            click: () => this.WinAPP.requestQuit(),
          },

          {
            type: "separator",
          },

          {
            label: "Quit NCE",

            accelerator: quitAccelerator,

            click: () => this.exitApp(),
          },
        ],
      }),
    );
    this.autoSaveItem = this.menu.getMenuItemById?.("auto-save") || null;

    /*
     * =======================================================
     * EDIT
     * =======================================================
     */

    this.menu.append(
      new MenuItem({
        label: "Edit",

        submenu: [
          {
            id: "undo",
            label: "Undo",

            accelerator: this.getAccelerator("undo"),

            click: () => this.editAction("undo"),
          },

          {
            id: "redo",
            label: "Redo",

            accelerator: this.getAccelerator("redo"),

            click: () => this.editAction("redo"),
          },

          {
            type: "separator",
          },

          {
            id: "cut",
            label: "Cut",

            accelerator: this.getAccelerator("cut"),

            click: () => this.editAction("cut"),
          },

          {
            id: "copy",
            label: "Copy",

            accelerator: this.getAccelerator("copy"),

            click: () => this.editAction("copy"),
          },

          {
            id: "paste",
            label: "Paste",

            accelerator: this.getAccelerator("paste"),

            click: () => this.editAction("paste"),
          },

          {
            type: "separator",
          },

          {
            id: "find",
            label: "Find",

            accelerator: this.getAccelerator("find"),

            click: () => this.find(),
          },

          {
            type: "separator",
          },

          {
            id: "select-all",
            label: "Select All",

            accelerator: this.getAccelerator("select_all"),

            click: () => this.editAction("selectAll"),
          },

          {
            id: "add-cursor-above",
            label: "Add Cursor Above",
            accelerator: this.getAccelerator("add_cursor_above"),
            click: () => this.executeKeybinding("add_cursor_above"),
          },

          {
            id: "add-cursor-below",
            label: "Add Cursor Below",
            accelerator: this.getAccelerator("add_cursor_below"),
            click: () => this.executeKeybinding("add_cursor_below"),
          },

          {
            id: "add-cursor-next-occurrence",
            label: "Add Cursor at Next Occurrence",
            accelerator: this.getAccelerator("add_cursor_next_occurrence"),
            click: () => this.executeKeybinding("add_cursor_next_occurrence"),
          },

          {
            id: "select-all-occurrences",
            label: "Select All Occurrences",
            accelerator: this.getAccelerator("select_all_occurrences"),
            click: () => this.executeKeybinding("select_all_occurrences"),
          },

          {
            id: "remove-secondary-cursors",
            label: "Remove Secondary Cursors",
            accelerator: this.getAccelerator("remove_secondary_cursors"),
            click: () => this.executeKeybinding("remove_secondary_cursors"),
          },

          {
            id: "unselect-all",
            label: "Unselect All",

            click: () => this.unSelectAll(),
          },

          {
            type: "separator",
          },

          {
            id: "new-line",
            label: "New Line",
            enabled: false,
            click: () => this.executeKeybinding("newline"),
          },

          {
            id: "delete-line",
            label: "Delete Line",

            accelerator: this.getAccelerator("delete_line"),

            click: () => this.deleteLine(),
          },
          { type: "separator" },
          {
            id: "fold",
            label: "Fold",
            accelerator: this.getAccelerator("fold"),
            enabled: false,
            click: () => this.executeKeybinding("fold"),
          },
          {
            id: "unfold",
            label: "Unfold",
            accelerator: this.getAccelerator("unfold"),
            enabled: false,
            click: () => this.executeKeybinding("unfold"),
          },
          {
            id: "toggle-fold",
            label: "Toggle Fold",
            accelerator: this.getAccelerator("toggle_fold"),
            enabled: false,
            click: () => this.executeKeybinding("toggle_fold"),
          },
          {
            id: "fold-all",
            label: "Fold All",
            accelerator: this.getAccelerator("fold_all"),
            enabled: false,
            click: () => this.executeKeybinding("fold_all"),
          },
          {
            id: "unfold-all",
            label: "Unfold All",
            accelerator: this.getAccelerator("unfold_all"),
            enabled: false,
            click: () => this.executeKeybinding("unfold_all"),
          },
          { type: "separator" },
          {
            id: "rename-symbol",
            label: "Rename Symbol",
            accelerator: this.getAccelerator("lsp_rename"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_rename"),
          },
          {
            id: "format-document",
            label: "Format Document",
            accelerator: this.getAccelerator("lsp_format_document"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_format_document"),
          },
          {
            id: "show-code-actions",
            label: "Show Code Actions",
            accelerator: this.getContextualAccelerator("lsp_code_action"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_code_action"),
          },
          { type: "separator" },
          {
            label: "Settings...",

            accelerator: this.getAccelerator("open_settings"),

            click: () => this.executeKeybinding("open_settings"),
          },
        ],
      }),
    );

    /*
     * =======================================================
     * VIEW
     * =======================================================
     */

    this.menu.append(
      new MenuItem({
        label: "View",

        submenu: [
          {
            label: "File Explorer",

            accelerator: this.getAccelerator("toggle_file_explorer"),

            click: () => this.toggleFileExplorer(),
          },

          {
            label: "Search",

            accelerator: this.getAccelerator("toggle_search"),

            click: () => this.toggleSearch(),
          },

          {
            id: "source-control",
            label: "Source Control",
            accelerator: this.getAccelerator("git_open_source_control"),
            enabled: false,
            click: () => this.executeKeybinding("git_open_source_control"),
          },

          {
            label: "Agent",

            accelerator: this.getAccelerator("toggle_agent"),

            click: () => this.toggleAgent(),
          },

          {
            id: "view-output",
            label: "Output",
            accelerator: this.getAccelerator("toggle_output"),
            enabled: false,
            click: () => this.executeKeybinding("toggle_output"),
          },

          {
            id: "show-problems",
            label: "Problems",
            accelerator: this.getAccelerator("lsp_show_problems"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_show_problems"),
          },

          { type: "separator" },

          {
            id: "next-tab",
            label: "Next Tab",

            accelerator: this.getAccelerator("next_tab"),

            click: () => this.executeKeybinding("next_tab"),
          },

          {
            id: "previous-tab",
            label: "Previous Tab",

            accelerator: this.getAccelerator("previous_tab"),

            click: () => this.executeKeybinding("previous_tab"),
          },

          { type: "separator" },

          {
            label: "Command Palette",

            accelerator: this.getAccelerator("open_command"),

            click: () => this.openCommandPalette(),
          },

          {
            type: "separator",
          },

          {
            label: "Toggle Fullscreen",

            accelerator: process.platform === "darwin" ? "Ctrl+Cmd+F" : "F11",

            click: () => this.toggleFullscreen(),
          },

          {
            id: "reload-window",
            label: "Reload Window",

            accelerator: this.getContextualAccelerator("reload_window"),

            click: () => this.reloadWindow(),
          },
        ],
      }),
    );

    this.menu.append(
      new MenuItem({
        label: "Go",
        submenu: [
          {
            id: "go-to-file",
            label: "Go to File...",
            accelerator: this.getAccelerator("quick_open"),
            click: () => this.executeKeybinding("quick_open"),
          },
          {
            id: "go-to-line",
            label: "Go to Line...",
            accelerator: this.getAccelerator("go_to_line"),
            click: () => this.executeKeybinding("go_to_line"),
          },
          {
            id: "go-to-document-symbols",
            label: "Go to Symbol...",
            accelerator: this.getAccelerator("lsp_document_symbols"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_document_symbols"),
          },
          {
            id: "go-to-workspace-symbols",
            label: "Go to Symbol in Workspace...",
            accelerator: this.getAccelerator("lsp_workspace_symbols"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_workspace_symbols"),
          },
          { type: "separator" },
          {
            id: "go-to-definition",
            label: "Go to Definition",
            accelerator: this.getAccelerator("lsp_definition"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_definition"),
          },
          {
            id: "go-to-declaration",
            label: "Go to Declaration",
            accelerator: this.getAccelerator("lsp_declaration"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_declaration"),
          },
          {
            id: "go-to-type-definition",
            label: "Go to Type Definition",
            accelerator: this.getAccelerator("lsp_type_definition"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_type_definition"),
          },
          {
            id: "go-to-implementation",
            label: "Go to Implementation",
            accelerator: this.getAccelerator("lsp_implementation"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_implementation"),
          },
          {
            id: "go-to-references",
            label: "Go to References",
            accelerator: this.getAccelerator("lsp_references"),
            enabled: false,
            click: () => this.executeKeybinding("lsp_references"),
          },
        ],
      }),
    );

    this.menu.append(
      new MenuItem({
        label: "Run",
        submenu: [
          {
            id: "run-file",
            label: this.runLabel(),
            accelerator: this.getContextualAccelerator("run_file"),
            enabled: false,
            click: () => this.executeKeybinding("run"),
          },
          {
            id: "run-in-terminal",
            label: "Run in Terminal",
            accelerator: this.getAccelerator("run_in_terminal"),
            enabled: false,
            click: () => this.executeKeybinding("run_in_terminal"),
          },
          {
            id: "run-with-arguments",
            label: "Run with Arguments...",
            enabled: false,
            accelerator: this.getAccelerator("run_with_arguments"),
            click: () => this.executeKeybinding("run_with_arguments"),
          },
          { type: "separator" },
          {
            id: "run-stop",
            label: "Stop",
            accelerator: this.getContextualAccelerator("stop_run"),
            enabled: false,
            click: () => this.executeKeybinding("stop"),
          },
          {
            id: "run-restart",
            label: "Restart",
            enabled: false,
            accelerator: this.getAccelerator("restart"),
            click: () => this.executeKeybinding("restart"),
          },
          {
            id: "run-restart-terminal",
            label: "Restart in Terminal",
            enabled: false,
            accelerator: this.getAccelerator("restart_in_terminal"),
            click: () => this.executeKeybinding("restart_in_terminal"),
          },
          {
            id: "run-build",
            label: "Build",
            accelerator: this.getAccelerator("build"),
            enabled: false,
            visible: false,
            click: () => this.executeKeybinding("build"),
          },
          {
            id: "run-build-and-run",
            label: "Build & Run",
            accelerator: this.getAccelerator("build_and_run"),
            enabled: false,
            visible: false,
            click: () => this.executeKeybinding("build_and_run"),
          },
          {
            id: "run-select-configuration",
            label: "Select Configuration…",
            accelerator: this.getAccelerator("select_configuration"),
            enabled: false,
            click: () => this.executeKeybinding("select_configuration"),
          },
          {
            id: "run-manage-configurations",
            label: "Manage Configurations…",
            accelerator: this.getAccelerator("manage_configurations"),
            enabled: false,
            click: () => this.executeKeybinding("manage_configurations"),
          },
        ],
      }),
    );

    /*
     * =======================================================
     * TERMINAL
     * =======================================================
     */

    this.menu.append(
      new MenuItem({
        label: "Terminal",

        submenu: [
          {
            label: "New Terminal",

            accelerator: this.getAccelerator("new_terminal"),

            click: () => this.executeKeybinding("new_terminal"),
          },

          {
            id: "kill-terminal",
            label: "Kill Terminal",
            enabled: false,

            accelerator: this.getAccelerator("kill_terminal"),

            click: () => this.executeKeybinding("kill_terminal"),
          },

          {
            id: "kill-all-terminals",
            label: "Kill All Terminals",
            enabled: false,

            accelerator: this.getAccelerator("kill_all_terminals"),

            click: () => this.executeKeybinding("kill_all_terminals"),
          },

          {
            type: "separator",
          },

          {
            label: "Toggle Terminal",

            accelerator: this.getAccelerator("toggle_terminal"),

            click: () => this.executeKeybinding("toggle_terminal"),
          },
        ],
      }),
    );

    /*
     * =======================================================
     * HELP
     * =======================================================
     */

    this.menu.append(
      new MenuItem({
        label: "Help",

        submenu: [
          {
            type: "separator",
          },

          {
            label: "About NCE",

            click: () => this.showAbout(),
          },
        ],
      }),
    );
  }

  setAutoSaveState(enabled: boolean) {
    if (this.autoSaveItem) this.autoSaveItem.checked = enabled === true;
  }

  async editAction(action: string) {
    const script = `
      (() => {
        const element =
          document.activeElement;

        const isInput =
          element instanceof HTMLInputElement;

        const isTextarea =
          element instanceof HTMLTextAreaElement;

        const isSelect =
          element instanceof HTMLSelectElement;

        const isEditable =
          element instanceof HTMLElement &&
          element.isContentEditable;

        const isTerminal = Boolean(element?.closest?.(".xterm"));

        if (isTerminal) {
          return false;
        }

        const nativeInput =
          isInput ||
          isTextarea ||
          isSelect ||
          isEditable;

        if (!nativeInput) {
          return false;
        }

        switch (${JSON.stringify(action)}) {

          case "selectAll":
            if (
              isInput ||
              isTextarea
            ) {
              element.select();
            } else if (isEditable) {
              const selection =
                window.getSelection();

              const range =
                document.createRange();

              range.selectNodeContents(
                element,
              );

              selection.removeAllRanges();

              selection.addRange(
                range,
              );
            }

            return true;

          case "copy":
            return document.execCommand(
              "copy",
            );

          case "cut":
            return document.execCommand(
              "cut",
            );

          case "undo":
            return document.execCommand(
              "undo",
            );

          case "redo":
            return document.execCommand(
              "redo",
            );

          default:
            return false;
        }
      })();
    `;

    try {
      const handled = await this.window.webContents.executeJavaScript(script);

      if (handled) {
        return;
      }
    } catch (error) {
      console.error("Native edit action error:", error);
    }

    switch (action) {
      case "undo":
        this.undo();
        break;

      case "redo":
        this.redo();
        break;

      case "cut":
        this.cut();
        break;

      case "copy":
        this.copy();
        break;

      case "paste":
        await this.paste();
        break;

      case "selectAll":
        this.selectAll();
        break;
    }
  }

  // =========================================================
  // FILE
  // =========================================================

  newFile() {
    this.executeKeybinding("new_file");
  }

  openFile() {
    this.executeKeybinding("open_file");
  }

  openFolder() {
    this.executeKeybinding("open_folder");
  }

  quickOpen() {
    this.executeKeybinding("quick_open");
  }

  saveFile() {
    this.executeKeybinding("save");
  }

  saveFileAs() {
    this.executeKeybinding("save_as");
  }

  closeFile() {
    this.executeKeybinding("close_file");
  }

  closeAllFiles() {
    this.executeKeybinding("close_all_file");
  }

  // =========================================================
  // EDIT
  // =========================================================

  undo() {
    this.executeKeybinding("undo");
  }

  redo() {
    this.executeKeybinding("redo");
  }

  cut() {
    this.executeKeybinding("cut");
  }

  copy() {
    this.executeKeybinding("copy");
  }

  async paste() {
    const script = `
      (async () => {
        const element =
          document.activeElement;

        const isInput =
          element instanceof HTMLInputElement;

        const isTextarea =
          element instanceof HTMLTextAreaElement;

        const isEditable =
          element instanceof HTMLElement &&
          element.isContentEditable;

        if (element?.closest?.(".xterm")) {
          return false;
        }

        if (
          !isInput &&
          !isTextarea &&
          !isEditable
        ) {
          return false;
        }

        try {
          const text =
            await navigator.clipboard.readText();

          if (
            isInput ||
            isTextarea
          ) {
            const start =
              element.selectionStart ?? 0;

            const end =
              element.selectionEnd ?? 0;

            const value =
              element.value ?? "";

            element.value =
              value.slice(0, start) +
              text +
              value.slice(end);

            const cursor =
              start + text.length;

            element.selectionStart =
              cursor;

            element.selectionEnd =
              cursor;

            element.dispatchEvent(
              new Event("input", {
                bubbles: true,
              }),
            );

            return true;
          }

          if (isEditable) {
            return document.execCommand(
              "insertText",
              false,
              text,
            );
          }
        } catch (error) {
          console.error(
            "Native paste error:",
            error,
          );
        }

        return false;
      })();
    `;

    try {
      const handled = await this.window.webContents.executeJavaScript(script);

      if (handled) {
        return;
      }
    } catch (error) {
      console.error("Paste error:", error);
    }

    this.executeKeybinding("paste");
  }

  find() {
    this.executeKeybinding("find");
  }

  goToLine() {
    this.executeKeybinding("go_to_line");
  }

  replace() {
    this.executeEditor("control_replace");
  }

  selectAll() {
    this.executeKeybinding("select_all");
  }

  unSelectAll() {
    this.window.webContents.executeJavaScript(
      `
        if (
          editor &&
          editor.selectController
        ) {
          editor.selectController.unSelectAll();
        }
      `,
    );
  }

  deleteLine() {
    this.executeKeybinding("delete_line");
  }

  // =========================================================
  // VIEW
  // =========================================================

  toggleFileExplorer() {
    this.executeKeybinding("toggle_file_explorer");
  }

  toggleSearch() {
    this.executeKeybinding("toggle_search");
  }

  toggleAgent() {
    this.executeKeybinding("toggle_agent");
  }

  openCommandPalette() {
    this.executeKeybinding("open_command");
  }

  toggleFullscreen() {
    const fullscreen = this.window.isFullScreen();

    this.window.setFullScreen(!fullscreen);
  }

  reloadWindow() {
    this.executeKeybinding("reload_window");
  }

  // =========================================================
  // APPLICATION
  // =========================================================

  exitApp() {
    this.executeKeybinding("quit_app");
  }

  // =========================================================
  // ABOUT
  // =========================================================

  async showAbout() {
    await dialog.showMessageBox(this.window, {
      type: "info",

      title: "About NCE",

      message: "NCE Code Editor",

      detail:
        "A lightweight and powerful code editor.\n\n" +
        `Version ${this.WinAPP.app.version}`,

      buttons: ["OK"],

      defaultId: 0,
    });
  }

  // =========================================================
  // UTILITIES
  // =========================================================

  executeEditor(method: string, ...args: string[]) {
    const serializedArgs = args.length > 0 ? `, ${args.join(", ")}` : "";

    const script = `
      (() => {
        if (
          typeof editor === "undefined" ||
          !editor ||
          !editor.keyBinding
        ) {
          return;
        }

        editor.keyBinding.${method}(
          ${serializedArgs}
        );
      })();
    `;

    this.window.webContents.executeJavaScript(script);
  }

  executeKeybinding(
    action: string,
    modifiers: Record<string, boolean> = {},
  ) {
    this.window.webContents.send(
      "keybinding-action-requested",
      action,
      modifiers,
    );
  }
}
