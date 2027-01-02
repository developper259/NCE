const MENU_CONTEXT_ACTIONS = Object.freeze([
  "save", "save_as", "close_file", "close_all_file", "find", "go_to_line",
  "select_all", "unselect_all", "delete_line", "next_tab", "previous_tab",
  "fold", "unfold", "toggle_fold", "fold_all", "unfold_all",
  "quick_open", "lsp_definition", "lsp_declaration", "lsp_type_definition",
  "lsp_implementation", "lsp_references", "lsp_document_symbols",
  "lsp_workspace_symbols", "lsp_rename", "lsp_format_document",
  "lsp_code_action", "lsp_show_problems", "run", "stop", "restart",
  "run_file", "stop_run", "run_in_terminal", "run_with_arguments",
  "build", "build_and_run", "select_configuration", "manage_configurations",
  "restart_in_terminal", "reload_window", "kill_terminal",
  "kill_all_terminals", "git_open_source_control", "toggle_output",
]);

const LSP_MENU_CAPABILITIES = Object.freeze({
  lsp_definition: "lsp_definition",
  lsp_declaration: "lsp_declaration",
  lsp_type_definition: "lsp_type_definition",
  lsp_implementation: "lsp_implementation",
  lsp_references: "lsp_references",
  lsp_document_symbols: "lsp_document_symbols",
  lsp_workspace_symbols: "lsp_workspace_symbols",
  lsp_rename: "lsp_rename",
  lsp_format_document: "lsp_format_document",
  lsp_code_action: "lsp_code_action",
});

class KeyBinding {
  constructor(e) {
    this.editor = e;
    this.recentCommandIds = this.loadRecentCommandIds();
    this.fileActions = new Set([
      "save",
      "save_as",
      "go_to_line",
      "copy",
      "paste",
      "cut",
      "undo",
      "redo",
      "find",
      "delete_line",
      "select_all",
      "unselect_all",
      "add_cursor_above",
      "add_cursor_below",
      "add_cursor_next_occurrence",
      "select_all_occurrences",
      "remove_secondary_cursors",
      "newline",
      "fold",
      "unfold",
      "toggle_fold",
      "fold_all",
      "unfold_all",
    ]);

    this.func = {
      save: this.control_save,
      save_as: this.control_save_as,
      open_file: this.control_open_file,
      quick_open: this.control_quick_open,
      go_to_line: this.control_go_to_line,
      open_folder: this.control_open_folder,
      new_file: this.control_new_file,
      new_window: this.control_new_window,
      open_folder_in_new_window: this.control_open_folder_in_new_window,
      close_window: this.control_close_window,
      new_terminal: this.control_new_terminal,
      run_file: this.control_run_file,
      stop_run: this.control_stop_run,
      run_in_terminal: this.control_run_in_terminal,
      run: this.control_run,
      run_current_file: () => this.editor.executionButton?.runAction?.("run-current-file") || false,
      run_project: () => this.editor.executionButton?.runAction?.("run-project") || false,
      build: () => this.editor.executionButton?.runAction?.("build") || false,
      build_and_run: () => this.editor.executionButton?.runAction?.("build-and-run") || false,
      select_configuration: () => this.editor.executionButton?.runAction?.("select_configuration") || false,
      manage_configurations: () => this.editor.executionButton?.runAction?.("manage_configurations") || false,
      run_with_arguments: this.control_run_with_arguments,
      stop: this.control_stop,
      restart: this.control_restart,
      restart_in_terminal: this.control_restart_in_terminal,
      kill_terminal: this.control_kill_terminal,
      kill_all_terminals: this.control_kill_all_terminals,
      close_file: this.control_close_file,
      close_all_file: this.control_close_all_file,
      next_tab: this.control_next_tab,
      previous_tab: this.control_previous_tab,
      copy: this.control_copy,
      paste: this.control_paste,
      cut: this.control_cut,
      undo: this.control_undo,
      redo: this.control_redo,
      find: this.control_find,
      open_command: this.control_open_command,
      open_settings: this.control_open_settings,
      quit_app: this.control_quit_app,
      reload_window: this.control_reload_window,
      delete_line: this.control_delete_line,
      select_all: this.control_select_all,
      add_cursor_above: this.control_add_cursor_above,
      add_cursor_below: this.control_add_cursor_below,
      add_cursor_next_occurrence: this.control_add_cursor_next_occurrence,
      select_all_occurrences: this.control_select_all_occurrences,
      remove_secondary_cursors: this.control_remove_secondary_cursors,
      newline: this.control_newline,
      fold: this.control_fold,
      unfold: this.control_unfold,
      toggle_fold: this.control_toggle_fold,
      fold_all: this.control_fold_all,
      unfold_all: this.control_unfold_all,

      toggle_file_explorer: this.control_toggle_file_explorer,
      toggle_search: this.control_toggle_search,
      toggle_agent: this.control_toggle_agent,
      toggle_terminal: this.control_toggle_terminal,
      toggle_output: this.control_toggle_output,

      git_open_source_control: this.control_git_open_source_control,
      git_refresh: this.control_git_refresh,
      git_switch_branch: this.control_git_switch_branch,
      git_create_branch: this.control_git_create_branch,
      git_stage_all: this.control_git_stage_all,
      git_unstage_all: this.control_git_unstage_all,
      git_focus_commit_message: this.control_git_focus_commit_message,
      git_open_settings: this.control_git_open_settings,
      git_clone: this.control_git_clone,
      git_fetch: this.control_git_fetch,
      git_pull: this.control_git_pull,
      git_push: this.control_git_push,
      git_show_history: this.control_git_show_history,
      git_manage_remotes: this.control_git_manage_remotes,

      lsp_completion: this.control_lsp_completion,
      lsp_hover: this.control_lsp_hover,
      lsp_signature_help: this.control_lsp_signature_help,
      lsp_definition: this.control_lsp_definition,
      lsp_declaration: this.control_lsp_declaration,
      lsp_implementation: this.control_lsp_implementation,
      lsp_type_definition: this.control_lsp_type_definition,
      lsp_references: this.control_lsp_references,
      lsp_rename: this.control_lsp_rename,
      lsp_code_action: this.control_lsp_code_action,
      lsp_format_document: this.control_lsp_format_document,
      lsp_document_symbols: this.control_lsp_document_symbols,
      lsp_workspace_symbols: this.control_lsp_workspace_symbols,
      lsp_show_problems: this.control_lsp_show_problems,

      Escape: this.key_escape,
      Tab: this.key_tab,
      Delete: this.key_delete,
      Backspace: this.key_backspace,
      Enter: this.key_enter,
      ArrowUp: this.key_arrow_up,
      ArrowDown: this.key_arrow_down,
      PageUp: this.key_page_up,
      PageDown: this.key_page_down,
      ArrowLeft: this.key_arrow_left,
      ArrowRight: this.key_arrow_right,
      Home: this.key_home,
      End: this.key_end,
      Insert: this.key_insert,
    };
  }

  isActionEnabled(action) {
    if (action === "run_current_file" || action === "run_project")
      return this.editor.executionButton?.isActionAvailable?.(action.replace(/_/g, "-")) === true;
    const tabManager = this.editor.tabManager || {};
    const tabs = Array.isArray(tabManager.tabs) ? tabManager.tabs : [];

    if (action === "close_file") {
      if (this.hasNoOpenTabs()) return true;
      return Boolean(
        tabManager.activeTab && tabs.includes(tabManager.activeTab),
      );
    }
    if (action === "close_all_file") {
      return tabs.length > 0 || this.hasNoOpenTabs();
    }
    if (action === "next_tab" || action === "previous_tab")
      return tabManager.canCycleTabs === true;
    if ([
      "run", "stop", "restart", "run_file", "stop_run", "run_in_terminal",
      "run_with_arguments", "restart_in_terminal",
      "build", "build-and-run", "select_configuration", "manage_configurations",
    ].includes(action === "build_and_run" ? "build-and-run" : action)) {
      return this.editor.executionButton?.isActionAvailable?.(action === "build_and_run" ? "build-and-run" : action) === true;
    }
    if (action === "kill_terminal")
      return Boolean(this.editor.terminalPanel?.getActiveSession?.());
    if (action === "kill_all_terminals")
      return (this.editor.terminalPanel?.sessions?.size || 0) > 0;
    if (action === "git_open_source_control")
      return typeof this.editor.sidebarManager?.openMenu === "function";
    if (action === "toggle_output")
      return typeof this.editor.bottomPanelManager?.togglePanel === "function";
    if (["fold", "unfold", "toggle_fold", "fold_all", "unfold_all"].includes(action))
      return this.editor.foldingController?.isAvailable?.() === true;
    if (this.fileActions.has(action)) return Boolean(tabManager.activeFile);
    return true;
  }

  isMenuActionEnabled(action) {
    if (action === "lsp_show_problems")
      return typeof this.editor.lspController?.showProblems === "function";
    if (LSP_MENU_CAPABILITIES[action]) {
      return this.editor.lspController?.getMenuCapabilities?.()[action] === true;
    }
    return this.isActionEnabled(action);
  }

  getMenuContext() {
    const activeTab = this.editor.tabManager?.activeTab;
    const actions = Object.fromEntries(MENU_CONTEXT_ACTIONS.map((action) => [
      action,
      this.isMenuActionEnabled(action),
    ]));
    const keybindingManager = this.editor.keyBindingManager;
    const hasEffectiveShortcut = (action) =>
      typeof keybindingManager?.getEffectiveShortcut === "function" &&
      Boolean(keybindingManager.getEffectiveShortcut(action));
    return {
      hasActiveFile: activeTab?.type === "file" && Boolean(this.editor.tabManager?.activeFile),
      canCycleTabs: this.editor.tabManager?.canCycleTabs === true,
      actions,
      effectiveShortcuts: {
        run_file: actions.run_file === true && hasEffectiveShortcut("run_file"),
        stop_run: actions.stop_run === true && hasEffectiveShortcut("stop_run"),
        reload_window: actions.reload_window === true && hasEffectiveShortcut("reload_window"),
        lsp_code_action: actions.lsp_code_action === true &&
          hasEffectiveShortcut("lsp_code_action"),
      },
    };
  }

  hasNoOpenTabs() {
    const tabs = this.editor.tabManager?.tabs;
    return Array.isArray(tabs) && tabs.length === 0;
  }

  exec(key, e) {
    if (!this.isActionEnabled(key?.action)) return;

    let s = false;
    let c = false;
    let m = false;
    let a = false;

    if (e != undefined) {
      s = e.shiftKey;
      c = e.ctrlKey;
      m = e.metaKey;
      a = e.altKey;
    }
    if (this.func[key.action]) {
      this.func[key.action].call(this, s, c, m, a);
    } else if (this.func[key.key]) {
      this.func[key.key].call(this, s, c, m, a);
    }
  }

  // --- Control functions ---

  async control_save(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    await this.editor.tabManager.activeFile.save();
  }

  async control_save_as() {
    if (!this.editor.tabManager.activeFile) return;
    await this.editor.tabManager.activeFile.saveAs();
  }

  async control_open_file(s, c, m, a) {
    const file = await this.editor.tabManager.selectFiles();
    this.editor.tabManager.openFiles(file);
  }

  control_quick_open() {
    return this.editor.quickOpen?.open();
  }

  control_go_to_line() {
    if (!this.editor.tabManager.activeFile) return;
    return this.editor.goToLine?.open();
  }

  async control_open_folder(s, c, m, a) {
    await this.editor.fileExplorer.selectFolder();
    this.editor.sidebarManager.openMenu("file-explorer");
  }

  control_new_file(s, c, m, a) {
    this.editor.tabManager.createEmptyFile();
  }

  control_new_window() {
    return this.editor.api.appCommand("window.new");
  }

  control_open_folder_in_new_window() {
    return this.editor.api.appCommand("window.openFolderInNew");
  }

  control_close_window() {
    return this.editor.api.closeWindow?.();
  }

  async control_new_terminal() {
    const manager = this.editor.bottomPanelManager;
    if (!manager) return false;
    const savedTabs = this.editor.terminalPanel?.getPersistedState?.(
      manager.workspaceKey,
    )?.tabs || manager.getPanelState?.().terminal?.tabs || [];
    const hadTerminalTabs = savedTabs.length > 0;
    if (!(await manager.openPanel("terminal"))) return false;

    const terminalPanel = this.editor.terminalPanel;
    if (!terminalPanel) return false;
    if (hadTerminalTabs || !terminalPanel.getActiveSession?.())
      return terminalPanel.createTerminal?.() || false;
    return true;
  }

  control_kill_terminal() {
    const terminalPanel = this.editor.terminalPanel;
    const session = terminalPanel?.getActiveSession?.();
    if (!session) return false;
    return terminalPanel.closeSession?.(session.id) || false;
  }

  /**
   * Run the active file, or stop it when it is already running.
   *
   * One shortcut for both, because that is what the button does: the key and
   * the button must never disagree about what the current action is.
   */
  control_run_file() {
    const button = this.editor.executionButton;
    if (!button) return false;
    const { mode } = button.resolveMode();
    if (mode === "run") return button.runAction("run");
    if (mode === "stop") return button.runAction("stop");
    return false;
  }

  /** Explicit menu/palette action: always starts and never toggles to Stop. */
  control_run() {
    return this.editor.executionButton?.runAction?.("run") || false;
  }

  control_run_with_arguments() {
    return this.editor.executionButton?.runAction?.("run-with-arguments") || false;
  }

  control_stop() {
    return this.editor.executionButton?.runAction?.("stop") || false;
  }

  control_restart() {
    return this.editor.executionButton?.runAction?.("restart") || false;
  }

  control_restart_in_terminal() {
    return this.editor.executionButton?.runAction?.("restart-in-terminal") || false;
  }

  control_stop_run() {
    const button = this.editor.executionButton;
    if (!button) return false;
    if (!button.isActionAvailable("stop_run")) return false;
    return button.runAction("stop");
  }

  control_run_in_terminal() {
    const button = this.editor.executionButton;
    if (!button) return false;
    if (button.resolveMode().mode !== "run") return false;
    return button.runAction("run-in-terminal");
  }

  control_kill_all_terminals() {
    const terminalPanel = this.editor.terminalPanel;
    if (!terminalPanel?.sessions?.size) return false;
    return terminalPanel.closeAllSessions?.() || false;
  }

  async control_close_file(s, c, m, a) {
    if (this.hasNoOpenTabs()) return this.control_close_window();
    if (!this.isActionEnabled("close_file")) return false;
    return this.editor.tabManager.closeActiveFile();
  }

  async control_close_all_file(s, c, m, a) {
    if (this.hasNoOpenTabs()) return this.control_close_window();
    if (!this.isActionEnabled("close_all_file")) return false;
    return this.editor.tabManager.closeFiles();
  }

  control_next_tab() {
    return this.editor.tabManager.cycleTab(1);
  }

  control_previous_tab() {
    return this.editor.tabManager.cycleTab(-1);
  }

  async control_copy(s, c, m, a) {
    if (!document.hasFocus()) return false;
    if (!this.editor.tabManager.activeFile) return false;

    const txt = this.getClipboardText();
    try {
      await navigator.clipboard.writeText(txt);
      return true;
    } catch (err) {
      if (typeof window.api?.writeClipboardText === "function") {
        try {
          await window.api.writeClipboardText(txt);
          return true;
        } catch (fallbackError) {
          console.error("Clipboard write failed:", fallbackError);
        }
      } else {
        console.error("Clipboard write failed:", err);
      }
      return false;
    }
  }

  getClipboardText() {
    const multi = this.editor.multiCursorController;
    const selections = multi?.getSelections?.() || [];
    const primaryId = this.editor.tabManager.activeFile?._multiCursorPrimaryId;
    const selectedTexts = [];
    for (const selection of selections) {
      if (multi.isSelected(selection)) {
        selectedTexts.push(multi.getSelectionText(selection));
      } else if (
        selection.id === primaryId &&
        this.editor.selectController.hasActiveSelection?.()
      ) {
        selectedTexts.push(this.editor.selectController.getSelectedText?.() || "");
      }
    }
    const nonEmptySelections = selectedTexts.filter((text) => text.length > 0);
    if (nonEmptySelections.length) return nonEmptySelections.join("\n");

    if (selections.length > 1) {
      const rows = [...new Set(selections.map((selection) => selection.active.row))].sort((a, b) => a - b);
      return rows.map((row) => this.editor.lineController.lines[row - 1]?.getText?.() || "").join("\n");
    }
    const lineNode = this.editor.lineController.lines[this.editor.cursorController.row - 1];
    return lineNode ? lineNode.getText() : "";
  }

  async control_paste(s, c, m, a) {
    if (!document.hasFocus()) return;
    const target = this.editor.tabManager.activeFile;
    if (!target) return;
    try {
      const text = await navigator.clipboard.readText();
      if (this.editor.tabManager.activeFile !== target) return;
      const handled = this.editor.smartTypingController?.handlePaste(text);
      if (!handled) this.editor.writerController.write(text);
    } catch (err) {
      console.error("Erreur lors du collage : ", err);
    }
  }

  async control_cut(s, c, m, a) {
    if (!document.hasFocus()) return false;
    const file = this.editor.tabManager.activeFile;
    if (!file) return false;

    const multi = this.editor.multiCursorController;
    const selections = multi?.getSelections?.() || [];
    const selected = selections.filter((selection) => multi.isSelected(selection));
    const hasLegacySelection = this.editor.selectController.hasActiveSelection?.();
    let plan;
    if (selected.length) {
      plan = {
        kind: "batch",
        edits: selected.map((selection) => {
          const range = multi.getRange(selection);
          return {
            id: selection.id,
            cursorId: selection.id,
            start: range.start,
            end: range.end,
            text: "",
          };
        }),
      };
    } else if (hasLegacySelection) {
      const range = this.editor.writerController.getSelectionRange?.();
      if (!range) return false;
      plan = {
        kind: "batch",
        edits: [{
          id: file._multiCursorPrimaryId,
          cursorId: file._multiCursorPrimaryId,
          start: range.start,
          end: range.end,
          text: "",
        }],
      };
    } else if (selections.length > 1) {
      const rows = [...new Set(selections.map((selection) => selection.active.row))].sort((a, b) => a - b);
      const groups = [];
      for (const row of rows) {
        const previous = groups[groups.length - 1];
        if (previous && row === previous.lastRow + 1) previous.lastRow = row;
        else groups.push({ firstRow: row, lastRow: row });
      }
      const lineCount = this.editor.lineController.lines.length;
      plan = {
        kind: "batch",
        edits: groups.map(({ firstRow, lastRow }) => {
          let start = { row: firstRow, column: 0 };
          let end;
          if (lastRow < lineCount) {
            end = { row: lastRow + 1, column: 0 };
          } else if (firstRow > 1) {
            const previousLine = this.editor.lineController.lines[firstRow - 2];
            start = { row: firstRow - 1, column: previousLine?.getText?.().length || 0 };
            const lastLine = this.editor.lineController.lines[lastRow - 1];
            end = { row: lastRow, column: lastLine?.getText?.().length || 0 };
          } else {
            const lastLine = this.editor.lineController.lines[lastRow - 1];
            end = { row: lastRow, column: lastLine?.getText?.().length || 0 };
          }
          return { start, end, text: "" };
        }),
      };
    } else {
      const row = this.editor.cursorController.row;
      const lines = this.editor.lineController.lines;
      plan = {
        kind: "line",
        start: { row, column: 0 },
        end: row < lines.length
          ? { row: row + 1, column: 0 }
          : { row, column: lines[row - 1].getText().length },
      };
    }

    if (!(await this.control_copy())) return false;
    if (this.editor.tabManager.activeFile !== file) return false;
    if (plan.kind === "batch") {
      return this.editor.writerController.applyBatchEdits(plan.edits, {
        source: "cut",
        primaryId: file._multiCursorPrimaryId,
        ensureVisible: true,
      }) !== null;
    }
    this.editor.writerController.deleteRange(plan.start, plan.end);
    return true;
  }

  control_undo(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    return this.editor.historyController?.undo();
  }

  control_redo(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    return this.editor.historyController?.redo();
  }

  control_find(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;

    this.editor.searchController.toggle({ useSelection: true });
  }
  control_fold() { return this.editor.foldingController?.foldAtCursor?.(); }
  control_unfold() { return this.editor.foldingController?.unfoldAtCursor?.(); }
  control_toggle_fold() { return this.editor.foldingController?.toggleAtCursor?.(); }
  control_fold_all() { return this.editor.foldingController?.foldAll?.(); }
  control_unfold_all() { return this.editor.foldingController?.unfoldAll?.(); }
  control_replace(s, c, m, a) {}

  control_open_command(s, c, m, a) {
    const quickPanel = this.editor.quickPanel;
    if (!quickPanel) return;
    if (quickPanel.isOpen("command-palette")) {
      quickPanel.close();
      return;
    }

    const settings = typeof SettingsView === "undefined"
      ? this.editor.settingsView?.getSettings?.() || []
      : SettingsView.getSettings();
    const settingCategories = [...new Set(settings.map(
      (setting) => setting.category,
    ))].map((category) => ({
      id: `open-settings-${category.toLowerCase()}`,
      label: `Open ${category} Settings (UI)`,
      keywords: ["settings", category],
      data: { settingsCategory: category },
    }));
    settingCategories.unshift({
      id: "open-settings-json",
      label: "Open Settings (JSON)",
      keywords: ["settings", "json", "configuration"],
      data: { settingsJson: true },
    });
    settingCategories.unshift({
      id: "select-color-theme",
      label: "Select Color Theme",
      keywords: ["theme", "appearance", "color"],
      data: { themePicker: true },
    });
    const developerItems = [{
      id: "developer-performance",
      label: "Developer: Performance",
      keywords: ["developer", "performance", "metrics", "dashboard"],
      data: { performanceDashboard: true },
    }];
    const toolItems = [{
      id: "open-version-manager",
      label: "Version Manager",
      keywords: ["version", "manager", "packages", "git", "install", "uninstall", "tools"],
      data: { versionManager: true },
    }];

    const activeTab = this.editor.tabManager.activeTab;
    const viewTypeActions = Boolean(
      (typeof PictureView !== "undefined"
        ? PictureView.isPreviewablePath(activeTab?.path || "")
        : this.editor._pictureView?.isPreviewablePath?.(activeTab?.path || "")) ||
      (typeof FileType !== "undefined" &&
        FileType.isMarkdownPath(activeTab?.path || "")),
    )
      ? [{
          id: "change-view-type",
          label: "Change View Type",
          keywords: ["image", "markdown", "preview", "text", "editor", "view"],
          data: { viewTypePicker: true },
        }]
      : [];

    const shortcutItems = USERCONFIG_KEYBINDING.filter(
      (item) =>
        item.action !== "open_command" &&
        item.action !== "escape" &&
        item.palette !== false &&
        item.in_editor === false &&
        this.isActionEnabled(item.action),
    ).map((item) => ({
      id: item.action,
      label: item.action === "run" ? this.editor.executionButton?.runLabel?.() || item.label :
        item.label || this.getActionLabel(item.action),
      keywords: Array.isArray(item.keywords) ? item.keywords : undefined,
      shortcut: CONFIG_KEYBINDING_DISPLAY(item.key),
      data: item,
    }));
    const allActions = settingCategories.concat(toolItems, developerItems, viewTypeActions, shortcutItems);
    const recentlyUsedItems = this.recentCommandIds
      .map((id) => allActions.find((item) => item.id === id))
      .filter(Boolean)
      .map((item) => ({
        ...item,
        id: `recent:${item.id}`,
        recentCommandId: item.id,
        section: "Recently Used",
        hiddenOnSearch: true,
      }));
    const items = recentlyUsedItems.concat(
      allActions.map((item, index) => ({
        ...item,
        separatorBefore: index === 0 && recentlyUsedItems.length > 0,
      })),
    );

    quickPanel.open({
      id: "command-palette",
      mode: "pick",
      title: "Command Palette",
      placeholder: "Type a command",
      deferAcceptUntilClose: true,
      transitionDuration: 100,
      items,
      emptyItem: (query) => {
        const value = String(query || "").trim();
        return value
          ? {
              id: "ask-agent",
              label: `Ask to Agent: "${value}"`,
              data: { askAgent: value },
            }
          : null;
      },
      onAccept: (item) => this.executeCommandItem(item),
    });
  }

  control_open_settings() {
    return this.editor.openSettings();
  }

  control_quit_app() {
    return this.editor.api.quit();
  }

  async control_reload_window() {
    if (this.editor.isOnInit !== false) return false;
    if (!(await this.editor.tabManager.prepareForQuit())) return false;
    const saved = await this.editor.statesManager.save();
    if (saved === false) return false;
    const recoveryCleared = await this.editor.statesManager
      .clearRecoverySnapshotsOnQuit?.();
    if (recoveryCleared === false) return false;
    return this.editor.api.appCommand("view.reload");
  }

  executeCommandItem(item) {
    if (item?.id && !item?.data?.askAgent)
      this.rememberCommand(item.recentCommandId || item.id);
    if (item?.data?.askAgent) {
      this.editor.sidebarManager?.openMenu?.("agent");
      return this.editor.agentSidebar?.sendMessage?.(item.data.askAgent);
    }
    if (item?.data?.themePicker) {
      return this.editor.themeManager?.openThemePicker();
    }
    if (item?.data?.viewTypePicker) {
      return this.editor.bottomBar?.openViewTypePicker();
    }
    if (item?.data?.settingsJson) {
      return this.editor.openSettingsJson?.();
    }
    if (item?.data?.performanceDashboard) {
      return this.editor.openPerformanceDashboard?.();
    }
    if (item?.data?.versionManager) {
      return this.editor.openVersionManager?.();
    }
    if (item?.data?.settingsCategory) {
      return this.editor.openSettings(item.data.settingsCategory);
    }
    const keybinding = item?.data || item;
    if (!keybinding?.action) return;
    this.editor.keyBinding.exec(keybinding);
  }

  loadRecentCommandIds() {
    try {
      const stored = JSON.parse(localStorage.getItem("nce.quickPanel.recentCommands") || "[]");
      return Array.isArray(stored) ? stored.filter((id) => typeof id === "string").slice(0, 3) : [];
    } catch {
      return [];
    }
  }

  rememberCommand(id) {
    this.recentCommandIds = [id, ...this.recentCommandIds.filter((recentId) => recentId !== id)].slice(0, 3);
    try {
      localStorage.setItem("nce.quickPanel.recentCommands", JSON.stringify(this.recentCommandIds));
    } catch {}
  }

  getActionLabel(action) {
    if (action === "open_settings") return "Open Settings (UI)";
    return action
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  control_delete_line(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    if (this.editor.lineController.lines.length == 0) return;

    const row = this.editor.cursorController.row;
    const endRow = Math.min(row + 1, this.editor.lineController.lines.length);
    this.editor.writerController.deleteRange(
      { row, column: 0 },
      { row: endRow, column: 0 },
    );
  }

  control_select_all(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    if (this.editor.lineController.lines.length == 0) return;

    this.editor.selectController.selectAll(true);
  }

  control_add_cursor_above() {
    return this.editor.multiCursorController?.addCursorsVertically?.(-1);
  }

  control_add_cursor_below() {
    return this.editor.multiCursorController?.addCursorsVertically?.(1);
  }

  control_add_cursor_next_occurrence() {
    return this.editor.multiCursorController?.addNextOccurrence?.();
  }

  control_select_all_occurrences() {
    return this.editor.multiCursorController?.selectAllOccurrences?.();
  }

  control_remove_secondary_cursors() {
    return this.editor.multiCursorController?.removeSecondaryCursors?.();
  }

  control_lsp_completion() {
    return this.editor.lspController?.requestCompletion?.(1);
  }

  control_lsp_hover() {
    return this.editor.lspController?.hover?.();
  }

  control_lsp_signature_help() {
    return this.editor.lspController?.signatureHelp?.();
  }

  control_lsp_definition() {
    return this.editor.lspController?.definition?.();
  }

  control_lsp_declaration() {
    return this.editor.lspController?.declaration?.();
  }

  control_lsp_implementation() {
    return this.editor.lspController?.implementation?.();
  }

  control_lsp_type_definition() {
    return this.editor.lspController?.typeDefinition?.();
  }

  control_lsp_references() {
    return this.editor.lspController?.references?.();
  }

  control_lsp_rename() {
    return this.editor.lspController?.rename?.();
  }

  control_lsp_code_action() {
    return this.editor.lspController?.codeActions?.();
  }

  control_lsp_format_document() {
    return this.editor.lspController?.formatDocument?.();
  }

  control_lsp_document_symbols() {
    return this.editor.lspController?.documentSymbols?.();
  }

  control_lsp_workspace_symbols() {
    return this.editor.lspController?.workspaceSymbols?.();
  }

  control_lsp_show_problems() {
    return this.editor.lspController?.showProblems?.();
  }

  control_newline() {
    if (!this.isActionEnabled("newline")) return false;
    return this.key_enter(false, false, false, false);
  }

  control_toggle_file_explorer(s, c, m, a) {
    if (this.editor.sidebarManager) {
      this.editor.sidebarManager.toggleMenu("file-explorer");
    }
  }

  control_toggle_search(s, c, m, a) {
    if (this.editor.sidebarManager) {
      this.editor.sidebarManager.toggleMenu("search");
    }
  }

  control_toggle_agent(s, c, m, a) {
    if (this.editor.sidebarManager) {
      this.editor.sidebarManager.toggleMenu("agent");
    }
  }

  control_toggle_terminal(s, c, m, a) {
    void this.editor.bottomPanelManager?.togglePanel("terminal");
  }

  control_toggle_output() {
    return this.editor.bottomPanelManager?.togglePanel("run") || false;
  }

  control_git_open_source_control() {
    return this.editor.sidebarManager?.openMenu?.("git");
  }

  control_git_refresh() {
    const sidebar = this.editor.gitSidebar;
    if (!sidebar) return false;
    if (sidebar.isOpen)
      return sidebar.refresh?.({ reason: "manual" });
    return this.editor.sidebarManager?.openMenu?.("git");
  }

  control_git_switch_branch() {
    return this.editor.gitSidebar?.openBranchPicker?.();
  }

  control_git_create_branch() {
    return this.editor.gitSidebar?.promptNewBranch?.();
  }

  async control_git_stage_all() {
    const sidebar = this.editor.gitSidebar;
    if (typeof sidebar?.stageAllChanges !== "function") return false;
    if (!sidebar.status)
      await sidebar.refresh?.({ reason: "manual" });
    return sidebar.stageAllChanges();
  }

  async control_git_unstage_all() {
    const sidebar = this.editor.gitSidebar;
    if (typeof sidebar?.unstageAllChanges !== "function") return false;
    if (!sidebar.status)
      await sidebar.refresh?.({ reason: "manual" });
    return sidebar.unstageAllChanges();
  }

  control_git_focus_commit_message() {
    const sidebar = this.editor.gitSidebar;
    if (!sidebar) return false;
    if (!sidebar.isOpen)
      this.editor.sidebarManager?.openMenu?.("git");
    if (typeof sidebar.commitInput?.focus !== "function") return false;
    sidebar.commitInput.focus();
    return true;
  }

  control_git_open_settings() {
    return this.editor.openSettings?.("Git");
  }

  control_git_clone() {
    return this.editor.gitSidebar?.openCloneDialog?.();
  }

  async control_git_fetch() {
    return this.runGitSidebarCommand("fetchChanges");
  }

  async control_git_pull() {
    return this.runGitSidebarCommand("pullChanges");
  }

  async control_git_push() {
    return this.runGitSidebarCommand("pushChanges");
  }

  async control_git_show_history() {
    return this.runGitSidebarCommand("showHistory");
  }

  control_git_manage_remotes() {
    const sidebar = this.editor.gitSidebar;
    if (typeof sidebar?.openRemotesDialog !== "function") return false;
    if (!sidebar.isOpen) this.editor.sidebarManager?.openMenu?.("git");
    return sidebar.openRemotesDialog();
  }

  // Palette Git actions surface Source Control so progress is visible, then
  // make sure a status is loaded before delegating to the existing operation.
  async runGitSidebarCommand(method) {
    const sidebar = this.editor.gitSidebar;
    if (typeof sidebar?.[method] !== "function") return false;
    if (!sidebar.isOpen) this.editor.sidebarManager?.openMenu?.("git");
    if (!sidebar.status) await sidebar.refresh?.({ reason: "manual" });
    return sidebar[method]();
  }

  // --- Key functions ---

  key_escape(s, c, m, a) {
    const openAgentSelectors = document.querySelectorAll(
      ".agent-sidebar-model-menu:not(.hidden)",
    );
    if (openAgentSelectors.length > 0) {
      openAgentSelectors.forEach((menu) => menu.classList.add("hidden"));
      return;
    }

    if (this.editor.searchController.isOpen) {
      this.editor.searchController.close();
      return;
    }

    if (this.editor.quickPanel?.isOpen()) {
      this.editor.quickPanel.close();
      return;
    }

    if (this.editor.multiCursorController?.hasMultipleCursors?.()) {
      this.editor.multiCursorController.removeSecondaryCursors({
        preservePrimarySelection: true,
      });
      return;
    }

    this.editor.selectController.unSelectAll();
  }

  key_tab(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    if (
      this.editor.smartTypingController?.handleTab(s, {
        ctrlKey: c,
        metaKey: m,
        altKey: a,
      })
    ) {
      return;
    }

    this.editor.writerController.write(
      " ".repeat(SETTINGS_GET("editor.tabWidth")),
    );
  }

  realToView(lineNode, column) {
    const text = lineNode?.getText?.() || "";
    const index = lineNode?.getPositionIndex?.();
    return index ? index.realToVisual(column) : realColumnToViewColumn(text, column);
  }

  viewToReal(lineNode, column) {
    const text = lineNode?.getText?.() || "";
    const index = lineNode?.getPositionIndex?.();
    return index ? index.visualToReal(column) : viewColumnToRealColumn(text, column);
  }

  key_delete(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    if (this.editor.lineController.lines.length == 0) return;

    if (!m && !a && this.editor.multiCursorController?.hasMultipleCursors?.()) {
      return this.editor.writerController.deleteForwardAtSelections();
    }

    this.editor.tabManager.activeFile.historyX = undefined;
    const lc = this.editor.lineController;
    let x = this.editor.cursorController.column;
    let y = this.editor.cursorController.row;

    let cursor;

    if (this.editor.selectController.hasActiveSelection?.()) {
      cursor = this.editor.writerController.deleteSelection();
    } else if (!m && !a) {
      const lineNode = lc.lines[y - 1];
      const l = lineNode ? lineNode.getText() : "";

      let start, end;
      if (x < l.length) {
        start = { row: y, column: x };
        end = {
          row: y,
          column:
            typeof nextGraphemeBoundary === "function"
              ? (lineNode?.getPositionIndex?.()?.next(x) ?? nextGraphemeBoundary(l, x))
              : x + 1,
        };
      } else if (y < lc.lines.length) {
        start = { row: y, column: x };
        end = { row: y + 1, column: 0 };
      } else {
        return;
      }

      cursor = this.editor.writerController.deleteRange(start, end);
    } else {
      return;
    }

    if (cursor) {
      lc.refresh();
      this.editor.cursorController.setCursorPosition(cursor.row, cursor.column);
    }
  }

  key_backspace(s, c, m, a) {
    if (!this.editor.tabManager.activeFile) return;
    if (this.editor.lineController.lines.length == 0) return;

    if (!m && !a && this.editor.multiCursorController?.hasMultipleCursors?.()) {
      if (!c && this.editor.smartTypingController?.handleBackspace({
        ctrlKey: c,
        metaKey: m,
        altKey: a,
      })) return;
      return this.editor.writerController.deleteBackwardAtSelections({ word: c });
    }

    this.editor.tabManager.activeFile.historyX = undefined;
    const lc = this.editor.lineController;
    let x = this.editor.cursorController.column;
    let y = this.editor.cursorController.row;

    let cursor;

    if (this.editor.selectController.hasActiveSelection?.()) {
      cursor = this.editor.writerController.deleteSelection();
    } else if (!m && !a) {
      if (
        !c &&
        this.editor.smartTypingController?.handleBackspace({
          ctrlKey: c,
          metaKey: m,
          altKey: a,
        })
      ) {
        return;
      }

      if (c) {
        if (x == 0 && y == 1) return;
        cursor = this.editor.writerController.deleteWord
          ? this.editor.writerController.deleteWord(x, y)
          : null;
      } else {
        if (x == 0 && y == 1) return;

        let start, end;
        if (x > 0) {
          const line = lc.lines[y - 1]?.getText() || "";
          start = {
            row: y,
            column:
              typeof previousGraphemeBoundary === "function"
                ? (lc.lines[y - 1]?.getPositionIndex?.()?.previous(x) ?? previousGraphemeBoundary(line, x))
                : x - 1,
          };
          end = { row: y, column: x };
        } else {
          const prevLineNode = lc.lines[y - 2];
          const prevLen = prevLineNode ? prevLineNode.getText().length : 0;
          start = { row: y - 1, column: prevLen };
          end = { row: y, column: 0 };
        }

        cursor = this.editor.writerController.deleteRange(start, end);
      }
    } else {
      return;
    }

    if (cursor) {
      lc.refresh();
      const screenRow = lc.getDisplayIndexForCursor(cursor.row) - lc.startIndex;
      if (screenRow <= lc.marginLines) {
        const targetRow = Math.max(0, lc.startIndex - 1);
        lc.scrollTo(targetRow);
      }
      this.editor.cursorController.setCursorPosition(cursor.row, cursor.column);
    }
  }

  key_enter(s, c, m, a) {
    if (
      this.editor.smartTypingController?.handleEnter({
        ctrlKey: c,
        metaKey: m,
        altKey: a,
      })
    ) {
      return;
    }

    this.editor.writerController.write("\n");
  }

  key_arrow_up(s, c, m, a) {
    return this.moveVerticallyByDisplayRows(s, -1);
  }

  key_arrow_down(s, c, m, a) {
    return this.moveVerticallyByDisplayRows(s, 1);
  }

  key_page_up(s) {
    const lc = this.editor.lineController;
    return this.moveVerticallyByDisplayRows(s, -Math.max(1, lc.maxLines - 1));
  }

  key_page_down(s) {
    const lc = this.editor.lineController;
    return this.moveVerticallyByDisplayRows(s, Math.max(1, lc.maxLines - 1));
  }

  moveVerticallyByDisplayRows(extend, delta) {
    const file = this.editor.tabManager?.activeFile;
    const lc = this.editor.lineController;
    if (!file || !lc.lines.length) return;
    if (this.editor.multiCursorController?.hasMultipleCursors?.()) {
      return this.editor.multiCursorController.moveAll(delta < 0 ? "up" : "down", {
        extend,
        displayRows: Math.abs(delta),
      });
    }

    let row = this.editor.cursorController.row;
    const column = this.editor.cursorController.column;
    const displayIndex = lc.getDisplayIndexForCursor(row);
    if (!Number.isInteger(displayIndex)) return;

    if (extend) {
      if (!this.editor.selectController.hasActiveSelection?.()) {
        this.editor.selectController.startSelect = { column, row };
      }
      this.editor.selectController.isMouseDown = true;
    } else if (this.editor.selectController.hasActiveSelection?.()) {
      this.editor.selectController.unSelectAll();
    }

    if (file.historyX == undefined) {
      file.historyX = this.realToView(lc.lines[row - 1], column);
    }

    if (Math.abs(delta) === 1 && displayIndex === 0 && delta < 0) {
      if (file.historyX !== 0) file.historyX = 0;
      else this.editor.selectController.isMouseDown = false;
      return;
    }
    if (Math.abs(delta) === 1 && displayIndex === lc.getDisplayLineCount() - 1 && delta > 0) {
      const lineNode = lc.lines[row - 1];
      const visualLength = this.realToView(lineNode, lineNode?.getText?.().length || 0);
      if (file.historyX !== visualLength) file.historyX = visualLength;
      else this.editor.selectController.isMouseDown = false;
      return;
    }

    const targetDisplayIndex = Math.max(
      0,
      Math.min(lc.getDisplayLineCount() - 1, displayIndex + delta),
    );
    if (targetDisplayIndex === displayIndex) {
      this.editor.selectController.isMouseDown = false;
      return;
    }
    const documentIndex = lc.getDocumentIndexForDisplay(targetDisplayIndex);
    if (!Number.isInteger(documentIndex)) {
      this.editor.selectController.isMouseDown = false;
      return;
    }
    row = documentIndex + 1;
    this.editor.cursorController.setCursorPosition(
      row,
      this.viewToReal(lc.lines[row - 1], file.historyX),
    );

    const screenRow = lc.getDisplayIndexForCursor(row) - lc.startIndex;
    if (screenRow <= lc.marginLines) {
      lc.scrollTo(Math.max(0, lc.startIndex - Math.max(1, Math.abs(delta))));
    } else if (screenRow >= lc.maxLines - lc.marginLines) {
      lc.scrollTo(lc.startIndex + Math.max(1, Math.abs(delta)));
    }

    if (extend) {
      this.editor.selectController.move();
      this.editor.selectController.isMouseDown = false;
    }
  }

  key_arrow_left(s, c, m, a) {
    if (this.editor.multiCursorController?.hasMultipleCursors?.())
      return this.editor.multiCursorController.moveAll(
        a ? "left-word" : "left",
        { extend: s },
      );
    const lc = this.editor.lineController;
    if (this.editor.tabManager.activeFile) {
      if (lc.lines.length == 0) return;
      this.editor.tabManager.activeFile.historyX = undefined;
      let x = this.editor.cursorController.column;
      let y = this.editor.cursorController.row;

      if (s) {
        if (!this.editor.selectController.hasActiveSelection?.()) {
          this.editor.selectController.startSelect = {
            column: x,
            row: y,
          };
        }
        this.editor.selectController.isMouseDown = true;
      } else if (this.editor.selectController.hasActiveSelection?.()) {
        this.editor.selectController.unSelectAll();
      }

      if (y == 1 && x == 0) return;

      const lineNode = lc.lines[y - 1];

      if (a) {
        const l = lineNode ? lineNode.getText() : "";
        x = this.editor.writerController.getPreviousWordBoundary(lineNode || l, x);
      } else if (m) {
        this.key_home(s, c, m, a);
        return;
      } else {
        if (x == 0) {
          y -= 1;
          const prevLineNode = lc.lines[y - 1];
          x = prevLineNode ? prevLineNode.getText().length : 0;
        } else {
          const currentLine = lc.lines[y - 1];
          x = currentLine?.getPositionIndex?.()?.previous(x) ?? previousGraphemeBoundary(currentLine ? currentLine.getText() : "", x);
        }
      }

      this.editor.cursorController.setCursorPosition(y, x);

      if (s) {
        this.editor.selectController.move();
        this.editor.selectController.isMouseDown = false;
      }
    }
  }

  key_arrow_right(s, c, m, a) {
    if (this.editor.multiCursorController?.hasMultipleCursors?.())
      return this.editor.multiCursorController.moveAll(
        c || a ? "right-word" : "right",
        { extend: s },
      );
    const lc = this.editor.lineController;
    if (this.editor.tabManager.activeFile) {
      if (lc.lines.length == 0) return;
      this.editor.tabManager.activeFile.historyX = undefined;
      let x = this.editor.cursorController.column;
      let y = this.editor.cursorController.row;

      if (s) {
        if (!this.editor.selectController.hasActiveSelection?.()) {
          this.editor.selectController.startSelect = {
            column: x,
            row: y,
          };
        }
        this.editor.selectController.isMouseDown = true;
      } else if (this.editor.selectController.hasActiveSelection?.()) {
        this.editor.selectController.unSelectAll();
      }

      const lineNode = lc.lines[y - 1];
      const lineLength = lineNode ? lineNode.getText().length : 0;

      if (y == lc.lines.length && x == lineLength) return;

      if (c || a) {
        x = this.editor.writerController.getNextWordBoundary(lineNode || "", x);
        if (x === lineLength && y < lc.lines.length) {
          y += 1;
          x = 0;
        }
      } else {
        if (x == lineLength) {
          y += 1;
          x = 0;
        } else {
          x = lineNode?.getPositionIndex?.()?.next(x) ?? nextGraphemeBoundary(lineNode ? lineNode.getText() : "", x);
        }
      }

      this.editor.cursorController.setCursorPosition(y, x);

      if (s) {
        this.editor.selectController.move();
        this.editor.selectController.isMouseDown = false;
      }
    }
  }

  key_home(s, c, m, a) {
    if (this.editor.lineController.lines.length == 0) return;
    if (
      this.editor.smartTypingController?.handleHome(s, {
        ctrlKey: c,
        metaKey: m,
        altKey: a,
      })
    ) {
      return;
    }
    let y = this.editor.cursorController.row;
    this.editor.cursorController.setCursorPosition(y, 0);
  }

  key_end(s, c, m, a) {
    if (this.editor.multiCursorController?.hasMultipleCursors?.())
      return this.editor.multiCursorController.moveAll("end", { extend: s });
    if (this.editor.lineController.lines.length == 0) return;
    let y = this.editor.cursorController.row;
    const lineNode =
      this.editor.lineController.lines[this.editor.cursorController.row - 1];
    let x = lineNode ? lineNode.getText().length : 0;
    this.editor.cursorController.setCursorPosition(y, x);
  }

  key_insert(s, c, m, a) {
    let wc = this.editor.writerController;
    wc.insertMode = !wc.insertMode;
  }
}
