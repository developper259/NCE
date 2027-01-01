class Editor {
  constructor() {
    this.performanceMetrics = window.NCEPerformanceMetrics || null;
    this.performanceMetrics?.mark("renderer.editor.constructed");
    this.isOnInit = true;
    this.isOnRefresh = false;
    this.isButtonChangePosition = false;
    this.autoSaveEnabled = SETTINGS_GET("files.autoSave") === true;

    this.domManager = new DOMManager(this);

    this.mainSection = this.domManager.getElement(".main-section");
    this.editorOBJ = this.domManager.getElement(".editor");
    this.themeManager = new ThemeManager(this);
    this.themeManager.init();
    this.emptyMenuOBJ = this.domManager.getElement(".empty-menu");
    this.fileManagerOBJ = this.domManager.getElement(".file-manager");
    this.cD = this.domManager.getElement(".editor-caret");

    this.output = this.domManager.getElement(".editor-output");
    this.lineNumberOutput = this.domManager.getElement(".line-numbers");
    this.indentationGuideOutput = this.domManager.getElement(
      ".editor-indentation-guides",
    );
    this.selectOutput = this.domManager.getElement(".editor-select-highlight");
    this.multiCursorCaretOutput = this.domManager.getElement(".editor-secondary-carets");
    this.multiCursorSelectionOutput = this.domManager.getElement(".editor-secondary-selections");
    this.searchOutput = this.domManager.getElement(".editor-search-highlight");
    this.diagnosticsOutput = this.domManager.getElement(".editor-diagnostics");
    this.highlightOutput = this.domManager.getElement(".editor-highlight");
    this.inlayOutput = this.domManager.getElement(".editor-inlay-hints");

    this.selected = false;
    this.isActive = false;

    this.baseX = 50; // left margin
    this.baseY = 2; // top margin
    // Keep the editor's visual metrics aligned with its JetBrains Mono 14px
    // font so caret, selection, hit testing, and LSP decorations share one grid.
    this.posY = 20;
    this.letterSize = 8.4;

    this.api = window.api;
    this.lastMenuContextSignature = null;
    this.pendingMenuContextSignature = null;
    this.menuContextSyncVersion = 0;
    this.windowActive = document.hasFocus();
    this.windowActivityUnsubscribe = this.api.onWindowActivityChanged?.((active) => {
      this.windowActive = active === true;
      document.documentElement.classList.toggle("nce-window-inactive", !this.windowActive);
      this.agentSidebar?.syncAgentWorkTicker?.();
    }) || null;
    document.documentElement.classList.toggle("nce-window-inactive", !this.windowActive);

    this.emptyMenu = new EmptyMenu(this);

    this.tabManager = new tabManager(this);
    this.externalFileDropController = new ExternalFileDropController(this);
    this.keyBindingManager = new KeyBindingManager(this);
    this.scrollerManager = new ScrollerManager(this);
    this.sidebarManager = new SidebarManager(this);
    this.bottomPanelManager = new BottomPanelManager(this);
    this.bottomPanelManager.registerPanel({
      id: "terminal",
      title: "Terminal",
      createView: async (container, editor) => {
        await ensureTerminalBundle();
        const runtime = window.NCE_TERMINAL_RUNTIME;
        if (typeof runtime?.createPanel !== "function") {
          throw new Error("Terminal renderer is unavailable.");
        }
        editor.terminalPanel = runtime.createPanel(editor, container);
        return editor.terminalPanel;
      },
      onNew: () => this.terminalPanel?.createTerminal?.(),
      onKill: () => this.terminalPanel?.closeSession?.(
        this.terminalPanel?.activeSessionId,
      ),
      canKill: () => Boolean(this.terminalPanel?.getActiveSession?.()),
    });
    // Run is its own panel: it executes the current file with the resolved
    // runtime and shows what it printed. It is not the terminal (interactive
    // shell) and not the test runner (project test command).
    this.bottomPanelManager.registerPanel({
      id: "run",
      title: "Output",
      createView: (container, editor) => {
        this.runPanel = new RunPanel(editor);
        container?.replaceChildren?.(this.runPanel.element);
        return this.runPanel;
      },
      onNew: () => this.runPanel?.run(),
      onKill: () => this.runPanel?.stop(),
      onClear: () => this.runPanel?.onClear(),
      canKill: () => Boolean(this.runPanel?.controller?.canStop),
      isStopping: () => Boolean(this.runPanel?.controller?.isStopping),
      // Run and Stop are one control in one slot: while a process is live the
      // Run button becomes Stop in place. Without this the header showed a
      // second button for stopping, which is the same action offered twice.
      primaryToggle: true,
    });
    // The Run control sits at the right of the tab strip, in its own zone
    // beside the scrollable tab list. ExecutionManager holds which file is
    // running, so the control can reflect the active file while other files
    // keep running.
    this.executionManager = new ExecutionManager(this);
    this.runTasks = new RunTasksUI(this);
    this.buildDiagnostics = new BuildDiagnostics(this);
    this.runAction = new RunAction(this);
    this.runTerminalLauncher = new RunTerminalLauncher(this);
    this.runArgumentsDialog = new RunArgumentsDialog(this);
    this.executionButton = new ExecutionButton(this);
    this.fileLoader = new FileLoader(this);
    this.statesManager = new StatesManager(this);
    this.contextMenuManager = new ContextMenuManager(this);
    this.contextMenuManager.setMenu(
      "tab",
      buildTabContextMenu(this.tabManager),
    );
    this.contextMenuManager.setMenu("output", buildOutputContextMenu(this));
    this.contextMenuManager.setMenu("input", buildInputContextMenu(this));
    this.contextMenuManager.setMenu(
      "terminal",
      buildTerminalContextMenu(this),
    );
    this.contextMenuManager.setMenu(
      "terminal-tab",
      buildTerminalTabContextMenu(this),
    );
    this.contextMenuManager.setMenu(
      "empty-menu",
      buildEmptyMenuContextMenu(this),
    );
    this.quickPanel = new QuickPanel(this);
    this.quickOpen = new QuickOpen(this);
    this.goToLine = new GoToLine(this);

    this.agent = null;

    this.fileExplorer = new FileExplorer(this);
    this.searchSidebar = new SearchSidebar(this);
    this.gitSidebar = new GitSidebar(this);
    this.agentSidebar = new LazyAgentSidebar(this);
    this.agentSidebarInitializationPromise = null;

    this.sidebarManager.registerMenu(this.fileExplorer);
    this.sidebarManager.registerMenu(this.searchSidebar);
    this.sidebarManager.registerMenu(this.gitSidebar);
    this.sidebarManager.registerMenu(this.agentSidebar);
    this.contextMenuManager.setMenu(
      "sidebar-selector-empty",
      buildSidebarSelectorEmptyContextMenu(this.sidebarManager),
    );
    this.contextMenuManager.setMenu(
      "sidebar-selector-icon",
      buildSidebarSelectorIconContextMenu(this.sidebarManager),
    );
    this.contextMenuManager.setMenu(
      "sidebar-title",
      buildSidebarTitleContextMenu(this.sidebarManager),
    );
    this.contextMenuManager.setMenu(
      "sidebar-settings",
      buildSidebarSettingsContextMenu(this),
    );
    this.contextMenuManager.setMenu(
      "git-file",
      buildGitFileContextMenu(this),
    );
    this.contextMenuManager.setMenu(
      "git-header",
      buildGitHeaderContextMenu(this),
    );

    this.writerController = new WriterController(this);
    this.historyController = new HistoryController(this);
    this.lineController = new LineController(this);
    this.selectController = new SelectController(this);
    this.cursorController = new CursorController(this);
    this.multiCursorController = new MultiCursorController(this);
    this.highlightController = new HighlightController(this);
    this.searchController = new SearchController(this);
    this.smartTypingController = new SmartTypingController(this);
    this.nativeTextInput = new NativeTextInput(this);

    this.events = new Events(this);
    this.events.init();
    this.keyBinding = new KeyBinding(this);
    this.lspController = new LspController(this);
    this.foldingController = new FoldingController(this);
    this.savePopupManager = new SavePopup(this, this.tabManager);
    this.bottomBar = new BottomBar(this);
    this.titleBar = new TitleBar(this);
    this.notificationManager = new NotificationManager();
    this.notificationToastView = new NotificationToastView(
      this,
      this.notificationManager,
    );
    this.notificationCenterView = new NotificationCenterView(
      this,
      this.notificationManager,
    );
    this.sidebarResizer = new SidebarResizer(this);
    this._settingsView = null;
    this._pictureView = null;
    this._markdownView = null;
    this._performanceDashboard = null;

    this.writerController.insertMode = true;

    this.domManager.init();
    this.nativeTextInput.mount();
    this.tabManager.initScroller();
    if (this.lineController) {
      this.lineController.syncDimensions();
    }
    // The tab strip exists now, so the Run control has somewhere to live. It
    // is a sibling of the scrollable tab list, not a child of it.
    this.runAction?.mount?.();
    this.executionButton?.mount?.();
    void this.executionManager?.syncFromMain?.();

    this.initQuitEvent();
    this.api.onAutoSaveToggleRequested?.(() => this.toggleAutoSave());
    this.api.onOpenSettingsRequested?.(() => this.openSettings());
    this.api.onKeybindingActionRequested?.((action, modifiers) =>
      this.keyBindingManager.executeAction(action, modifiers),
    );
    this.api.onOpenRecentFolderRequested?.((folderPath) =>
      this.openRecentFolder(folderPath),
    );
    this.api.onRecentFoldersChanged?.((folders) =>
      this.titleBar?.setRecentFolders(folders),
    );
    this.api.onSettingsChanged?.((settings) =>
      this.applySettingsSnapshot(settings),
    );
    this.menuExecutionUnsubscribe = this.executionManager?.onChange?.(() =>
      this.refreshMenuContext(),
    ) || null;
    this.refreshMenuContext();
    const rendererReadyMeasure = this.performanceMetrics?.begin("startup.rendererReady");
    Promise.resolve(this.initLoadState()).then(() => this.api.rendererReady?.()).then(() => {
      this.performanceMetrics?.end(rendererReadyMeasure);
      this.performanceMetrics?.mark("startup.renderer.ready");
    }).catch((error) => {
      this.performanceMetrics?.end(rendererReadyMeasure);
      console.error("[Startup] rendererReady failed", error);
    });
  }

  refreshAll({ renderSidebarContent = true } = {}) {
    this.isOnRefresh = true;

    this.emptyMenu.refresh();
    this.tabManager.refresh();
    this.refreshMainContent();
    if (!this.tabManager.activeFile) {
      this.lineController?.refreshIndentationGuides?.();
      this.titleBar?.refresh();
      this.isOnRefresh = false;
      return;
    }
    this.cursorController.updateCaretPosition();
    this.lineController.refresh(true);
    this.lineController.restoreScroll();
    if (typeof this.scrollerManager.refreshActive === "function") {
      this.scrollerManager.refreshActive();
    } else {
      this.scrollerManager.refreshAll();
    }
    this.bottomBar.refresh();
    this.sidebarManager.refreshAll({
      renderActiveMenu: renderSidebarContent,
    });

    this.isOnRefresh = false;
  }

  commitStartupState() {
    this.isOnRefresh = true;
    this.tabManager.refresh();
    this.refreshMainContent();

    if (!this.tabManager.activeFile) {
      this.isOnRefresh = false;
      return;
    }

    this.cursorController.updateCaretPosition();
    this.lineController.refresh(true);
    this.lineController.restoreScroll();
    this.scrollerManager.refreshAll();
    this.isOnRefresh = false;
  }

  getAutoSaveState() {
    return this.autoSaveEnabled === true;
  }

  setAutoSaveState(enabled, { persist = true } = {}) {
    const previousState = this.autoSaveEnabled === true;
    this.autoSaveEnabled = enabled === true;
    this.titleBar?.refreshAutoSaveState?.();
    if (previousState !== this.autoSaveEnabled) {
      if (typeof this.tabManager?.refreshTabStates === "function") {
        this.tabManager.refreshTabStates();
      } else {
        this.tabManager?.refresh?.();
      }
      if (typeof this.titleBar?.refreshDocumentTitle === "function") {
        this.titleBar.refreshDocumentTitle();
      } else {
        this.titleBar?.refresh?.();
      }
    }
    if (persist) {
      const synchronization = SETTINGS_SET(
        "files.autoSave",
        this.autoSaveEnabled,
      );
      synchronization?.catch?.((error) =>
        console.error("[Auto Save] menu synchronization failed", error),
      );
    }
    this._settingsView?.sync("files.autoSave");
    return this.autoSaveEnabled;
  }

  toggleAutoSave() {
    return this.setAutoSaveState(!this.getAutoSaveState());
  }

  applySettingsSnapshot(settings) {
    const autoSaveEnabled = this.getAutoSaveState();
    const gitPath = SETTINGS_GET("git.path");
    const runSettings = JSON.stringify(SETTINGS_GET("run"));
    SETTINGS_INITIALIZE(settings);
    const nextAutoSaveEnabled = SETTINGS_GET("files.autoSave");
    if (autoSaveEnabled !== nextAutoSaveEnabled) {
      this.setAutoSaveState(nextAutoSaveEnabled, { persist: false });
    } else {
      this._settingsView?.sync?.("files.autoSave");
    }
    this.themeManager?.syncFromSettings?.(SETTINGS_GET("appearance.theme"));
    this.lineController?.refreshIndentationGuides?.();
    this.agentSidebar?.refreshModelSelector?.();
    this._settingsView?.sync?.("files.confirmMoveToTrash");
    this._settingsView?.sync?.("files.confirmPermanentDelete");
    this._settingsView?.sync?.("editor.indentationGuides");
    this._settingsView?.sync?.("files.openRecentIn");
    this._settingsView?.sync?.("terminal.shell");
    this._settingsView?.sync?.("terminal.args");
    this._settingsView?.sync?.("run.node.path");
    this._settingsView?.sync?.("run.python.path");
    for (const field of ["c.path", "cpp.path", "c.args", "cpp.args"]) this._settingsView?.sync?.(`run.${field}`);
    this._settingsView?.sync?.("git.path");
    this._settingsView?.sync?.("git.mainBranch");
    if (SETTINGS_GET("git.path") !== gitPath) {
      this.gitSidebar?.refresh?.({ reason: "settings" });
    }
    if (JSON.stringify(SETTINGS_GET("run")) !== runSettings)
      this.runAction?.invalidateRuntimeAnswers?.();
    this._settingsView?.sync?.("agent.hiddenModels");
    this._settingsView?.sync?.("lsp.enabled");
    this.lspController?.refreshStatus?.();
    this.refreshMenuContext();
    void this.refreshSettingsJsonTab();
  }

  async refreshSettingsJsonTab() {
    const settingsPath = await this.api.getSettingsPath?.();
    if (!settingsPath) return;
    await this.tabManager.reloadFileFromDisk(settingsPath);
  }

  async openSettings(category) {
    const tab = await this.tabManager.openSettings();
    if (category) this.getSettingsView().openCategory(category);
    return tab;
  }

  requestAgentApiKey(provider, options = {}) {
    const quickPanel = this.quickPanel;
    if (!quickPanel) return Promise.resolve("");

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener?.("abort", onAbort);
        resolve(value);
      };
      const onAbort = () => {
        if (quickPanel.isOpen("agent-api-key")) {
          quickPanel.close({ notifyCancel: false });
        }
        finish("");
      };

      if (options.signal?.aborted) {
        finish("");
        return;
      }

      options.signal?.addEventListener?.("abort", onAbort, { once: true });
      quickPanel.open({
        id: "agent-api-key",
        mode: "input",
        title: options.invalid
          ? `Replace ${provider.name} API key`
          : `${provider.name} API key`,
        placeholder: `${provider.name} API key`,
        inputType: "password",
        onAccept: (value) => finish(String(value || "").trim()),
        onCancel: () => finish(""),
      });
    });
  }

  getSettingsView() {
    if (!this._settingsView) this._settingsView = new SettingsView(this);
    return this._settingsView;
  }

  getPictureView() {
    if (!this._pictureView) this._pictureView = new PictureView(this);
    return this._pictureView;
  }

  getMarkdownView() {
    if (!this._markdownView) this._markdownView = new MarkdownView(this);
    return this._markdownView;
  }

  getPerformanceDashboard() {
    if (!this._performanceDashboard)
      this._performanceDashboard = new PerformanceDashboard(this);
    return this._performanceDashboard;
  }

  openPerformanceDashboard() {
    return this.getPerformanceDashboard().show();
  }

  get versionManager() {
    return this._versionManager || null;
  }

  getVersionManager() {
    if (!this._versionManager) this._versionManager = new VersionManager(this);
    return this._versionManager;
  }

  openVersionManager() {
    return this.getVersionManager().show();
  }

  async openVersionManagerForLanguage(languageId) {
    const manager = this.getVersionManager();
    const active = this.tabManager?.activeFile;
    const extension = active?.path?.match(/\.[^.\\/]+$/)?.[0]?.toLowerCase();
    const requested = String(languageId || "").toLowerCase();
    return manager.showLanguage(requested, extension);
  }

  hasLoadedAgentSidebar() {
    return typeof AgentSidebar === "function" &&
      this.agentSidebar instanceof AgentSidebar;
  }

  ensureAgentSidebar() {
    if (this.hasLoadedAgentSidebar())
      return Promise.resolve(this.agentSidebar);
    if (this.agentSidebarInitializationPromise)
      return this.agentSidebarInitializationPromise;

    const pending = this.initializeAgentSidebar();
    this.agentSidebarInitializationPromise = pending;
    const clearPending = () => {
      if (this.agentSidebarInitializationPromise === pending)
        this.agentSidebarInitializationPromise = null;
    };
    pending.then(clearPending, clearPending);
    return pending;
  }

  async initializeAgentSidebar() {
    await ensureAgentBundle();
    if (this.hasLoadedAgentSidebar()) return this.agentSidebar;

    const lazySidebar = this.agentSidebar;
    const sidebar = new AgentSidebar(this);
    if (lazySidebar?.pendingConfigState)
      await sidebar.loadConfigState(lazySidebar.pendingConfigState);
    if (lazySidebar?.pendingScrollState) sidebar.restoreScrollState();

    // Keep the lazy instance registered until restoration is complete. A
    // second caller must never observe a real sidebar before it can render.
    if (this.agentSidebar !== lazySidebar && this.hasLoadedAgentSidebar())
      return this.agentSidebar;
    const wasOpen = lazySidebar?.isOpen === true;
    this.agentSidebar = sidebar;
    this.sidebarManager.registerMenu(sidebar);
    if (this.sidebarManager.leftActiveMenu === lazySidebar)
      this.sidebarManager.leftActiveMenu = sidebar;
    if (this.sidebarManager.rightActiveMenu === lazySidebar)
      this.sidebarManager.rightActiveMenu = sidebar;
    if (this.sidebarManager.activeMenu === lazySidebar)
      this.sidebarManager.activeMenu = sidebar;

    if (wasOpen) {
      sidebar.open();
      this.sidebarManager.renderMenuContent(sidebar);
    }
    this.sidebarManager.renderTabSelector();
    return sidebar;
  }

  ensureAgent() {
    if (!this.agent) {
      if (typeof Agent === "undefined") {
        throw new Error("Load the Agent feature bundle before creating Agent");
      }
      this.agent = new Agent(this);
    }
    return this.agent;
  }

  destroy() {
    this.menuExecutionUnsubscribe?.();
    this.menuExecutionUnsubscribe = null;
    this.windowActivityUnsubscribe?.();
    this.windowActivityUnsubscribe = null;
    this.notificationCenterView?.destroy?.();
    this.notificationToastView?.destroy?.();
    this.notificationManager?.destroy?.();
    this.runAction?.destroy?.();
    this.bottomBar?.destroy?.();
    this.executionButton?.destroy?.();
    this.runTasks?.destroy();
    this.buildDiagnostics?.destroy();
    this.executionManager?.destroy?.();
    this.lspController?.destroy?.();
    this.foldingController?.destroy?.();
    this.externalFileDropController?.destroy?.();
    document.documentElement.classList.remove("nce-window-inactive");
    this.cursorController?.destroy?.();
    this.quickPanel?.destroy?.();
    this.fileExplorer?.destroy?.();
    this.searchSidebar?.destroy?.();
    this.gitSidebar?.destroy?.();
    this.agentSidebar?.destroy?.();
    this._settingsView?.destroy?.();
    this._pictureView?.destroy?.();
    this._markdownView?.destroy?.();
    this._performanceDashboard?.destroy?.();
    this.bottomPanelManager?.destroy?.();
    this.tabManager?.destroy?.();
    this.sidebarManager?.destroy?.();
    this.lineController?.outputScroller?.destroy?.();
    this.scrollerManager?.destroyAll?.();
    this.domManager?.destroy?.();
  }

  async openSettingsJson() {
    const settingsPath = await this.api.getSettingsPath?.();
    if (!settingsPath) return null;
    return this.tabManager.openFileWithPath(settingsPath);
  }

  openRecentFolder(folderPath) {
    if (SETTINGS_GET("files.openRecentIn") === "new-window") {
      return this.api.openWorkspaceInNewWindow?.(folderPath) ?? false;
    }
    return this.fileExplorer.openRecentFolder(folderPath);
  }

  clearRecentFolders() {
    return this.api.clearRecentFolders();
  }

  refreshMainContent() {
    // Run acts on the active file, and it is hidden when that file cannot run.
    // Every path that changes the active tab ends here, so repaint the control
    // from one place instead of at each call site.
    this.runAction?.refresh();
    this.executionButton?.refresh();
    this.refreshMenuContext();
    const type = this.tabManager.activeTab?.type;
    const settingsActive = type === TAB_TYPES.SETTINGS;
    const pictureActive = type === TAB_TYPES.PICTURE;
    const markdownActive = type === TAB_TYPES.MARKDOWN;
    const gitDiffActive = type === TAB_TYPES.GIT_DIFF;
    this.editorOBJ.classList.toggle("editor-settings-active", settingsActive);
    this.editorOBJ.classList.toggle("editor-picture-active", pictureActive);
    this.editorOBJ.classList.toggle("editor-markdown-active", markdownActive);
    this.editorOBJ.classList.toggle("editor-git-diff-active", gitDiffActive);
    this.bottomBar?.setSettingsActive?.(settingsActive);
    if (settingsActive) {
      this.getSettingsView().show();
      this._pictureView?.hide();
      this._markdownView?.hide();
      this.bottomBar?.hide();
      this.cursorController?.disable();
      this.setSelected(false);
    } else if (pictureActive) {
      this._settingsView?.hide();
      this._markdownView?.hide();
      this.getPictureView().show(this.tabManager.activeTab);
      this.bottomBar?.showImagePreview();
      this.cursorController?.disable();
      this.setSelected(false);
    } else if (markdownActive) {
      this._settingsView?.hide();
      this._pictureView?.hide();
      const activeTab = this.tabManager.activeTab;
      if (typeof MarkdownView !== "undefined") {
        this.getMarkdownView().show(activeTab);
      } else {
        void ensureMarkdownBundle().then(() => {
          if (this.tabManager.activeTab?.type === TAB_TYPES.MARKDOWN)
            this.getMarkdownView().show(this.tabManager.activeTab);
        }).catch((error) => console.error("Failed to load Markdown feature:", error));
      }
      this.bottomBar?.showMarkdownPreview();
      this.cursorController?.disable();
      this.setSelected(false);
    } else {
      this._settingsView?.hide();
      this._pictureView?.hide();
      this._markdownView?.hide();
      if (gitDiffActive) this.bottomBar?.hide();
      else if (this.tabManager.activeFile) this.bottomBar?.show();
    }
  }

  /** Publish the small renderer state consumed by the native menu. */
  refreshMenuContext() {
    const context = this.keyBinding?.getMenuContext?.();
    if (!context) return false;
    this.titleBar?.refreshDisabledItems?.();
    if (typeof this.api?.setMenuContext !== "function") return false;
    const signature = JSON.stringify(context);
    if (signature === this.pendingMenuContextSignature ||
        (signature === this.lastMenuContextSignature &&
         this.pendingMenuContextSignature === null)) return false;

    const requestVersion = (this.menuContextSyncVersion || 0) + 1;
    this.menuContextSyncVersion = requestVersion;
    this.pendingMenuContextSignature = signature;
    let response;
    try {
      response = this.api.setMenuContext(context);
    } catch (error) {
      if (requestVersion === this.menuContextSyncVersion)
        this.pendingMenuContextSignature = null;
      console.warn("[Menu] Failed to sync native menu context:", error);
      return false;
    }
    void Promise.resolve(response).then((accepted) => {
      if (requestVersion !== this.menuContextSyncVersion) return;
      this.pendingMenuContextSignature = null;
      if (accepted === true) this.lastMenuContextSignature = signature;
    }).catch((error) => {
      if (requestVersion === this.menuContextSyncVersion)
        this.pendingMenuContextSignature = null;
      console.warn("[Menu] Failed to sync native menu context:", error);
    });
    return true;
  }

  hideAll() {
    this.mainSection.style.display = "none";
  }

  showAll() {
    this.mainSection.style.display = "block";
  }

  reset() {
    this.isActive = false;
    if (this.emptyMenu) this.emptyMenu.refresh();
    if (this.tabManager) this.tabManager.hide();

    if (this.lineController) this.lineController.hide();
    if (this.bottomBar) this.bottomBar.hide();

    if (!this.editorOBJ.classList.contains("editor-empty")) {
      this.editorOBJ.classList.add("editor-empty");
    }
    if (this.selected) {
      this.setSelected(false);
    }

    if (this.emptyMenu) this.emptyMenu.show();
  }

  reactive() {
    this.isActive = true;
    if (this.editorOBJ.classList.contains("editor-empty")) {
      this.editorOBJ.classList.remove("editor-empty");
    }
    if (!this.selected) {
      this.setSelected(true);
    }

    if (this.tabManager) this.tabManager.show();

    if (this.lineController) {
      if (!this.lineController.isSized()) this.lineController.resize();
      this.lineController.show();
    }
    if (this.bottomBar) this.bottomBar.show();

    if (this.emptyMenu) this.emptyMenu.hide();
  }

  focusOutput() {
    this.setSelected(true);
    this.nativeTextInput?.focus();
    this.cursorController.enable();
  }

  /**
   * Mark the editor as the selected surface without taking the keyboard focus.
   *
   * Focus and selection are two different things here, and conflating them is
   * what broke typing in the search bar: moving the caret called focusOutput(),
   * which pulled the keyboard out of the search input on every keystroke. A
   * caller that is only moving the caret wants the editor to be the selected
   * surface, so key bindings and the caret still apply, but it must not steal
   * focus from whatever the user is actually typing into.
   *
   * The name matters: this used to be selectOutput(), which collided with the
   * this.selectOutput DOM layer assigned in the constructor. The instance
   * property shadowed the method, so every caller of editor.selectOutput()
   * threw a TypeError and the rest of the caret move never ran.
   */
  selectWithoutFocus() {
    this.setSelected(true, { focus: false });
    this.cursorController.enable();
  }

  onClick(e) {
    const t = e.target;
    const c = t.classList;

    if (
      c.contains("editor-select") ||
      c.contains("editor-el") ||
      c.contains("editor")
    ) {
      this.setSelected(true);
    } else {
      this.setSelected(false);
      if (!this.isButtonChangePosition) {
        this.cursorController.disable();
      } else {
        this.isButtonChangePosition = false;
      }
    }
  }

  setSelected(selected, options = {}) {
    if (this.selected == selected) return;

    this.selected = selected;
    if (selected) {
      // A caller may want the editor selected without taking focus, so that
      // typing elsewhere keeps working while the caret still tracks the file.
      if (options.focus !== false) this.nativeTextInput?.focus();
      this.events.callEvent(Events.CURSOR_ENABLED);
    } else {
      this.nativeTextInput?.blur();
      this.events.callEvent(Events.CURSOR_DISABLED);
    }
  }

  updateBaseX(forcedWidth) {
    if (forcedWidth !== undefined) {
      this.baseX = forcedWidth + 10;

      if (this.domManager) {
        this.domManager.setLineNumberWidth(forcedWidth);
      }
    } else {
      if (this.domManager) {
        this.baseX = this.domManager.getOutputX();
      }
    }

    this.output.style.left = `${this.baseX}px`;
    this.output.style.width = `calc(100% - ${this.baseX}px)`;
  }

  initQuitEvent() {
    this.api.onSaveRequest(async (request = {}) => {
      const prepareOnly = request?.prepareOnly === true;
      try {
        const closed = await this.tabManager.prepareForQuit();
        if (!closed) {
          console.warn("[Quit] TabManager declined application quit preparation");
          await this.api.cancelQuit?.(request?.requestId);
          return;
        }
        const conversationsFlushed = await this.agentSidebar?.flushAllConversationSaves?.();
        if (conversationsFlushed === false) {
          console.warn("[Quit] Agent conversations could not be flushed before application quit");
          await this.api.cancelQuit?.(request?.requestId);
          return;
        }
        const saved = await this.statesManager.save();
        if (saved !== false) {
          if (prepareOnly) {
            await this.api.approveQuit?.({ prepareOnly: true, requestId: request?.requestId });
          } else {
            const recoveryCleared = this.statesManager.clearRecoverySnapshotsOnQuit
              ? await this.statesManager.clearRecoverySnapshotsOnQuit()
              : await this.tabManager.clearRecoverySnapshots?.();
            if (recoveryCleared !== false) await this.api.approveQuit?.({ requestId: request?.requestId });
            else await this.api.cancelQuit?.(request?.requestId);
          }
        } else {
          console.warn("[Quit] Editor state could not be saved before application quit");
          await this.api.cancelQuit?.(request?.requestId);
        }
      } catch (error) {
        console.error("Failed to prepare quit:", error);
        await this.api.cancelQuit?.(request?.requestId);
      }
    });

    this.api.onCommitCloseRequest?.(async (request = {}) => {
      try {
        const saved = await this.statesManager.save();
        if (saved === false) {
          await this.api.cancelQuit?.(request?.requestId);
          return;
        }
        const recoveryCleared = this.statesManager.clearRecoverySnapshotsOnQuit
          ? await this.statesManager.clearRecoverySnapshotsOnQuit()
          : await this.tabManager.clearRecoverySnapshots?.();
        if (recoveryCleared !== false)
          await this.api.approveQuit?.({ commit: true, requestId: request?.requestId });
        else await this.api.cancelQuit?.(request?.requestId);
      } catch (error) {
        console.error("Failed to finalize window close:", error);
        await this.api.cancelQuit?.(request?.requestId);
      }
    });

    this.api.onRollbackCloseRequest?.(async (request = {}) => {
      try {
        const snapshotsRestored = await this.tabManager.flushRecoverySnapshots();
        const saved = await this.statesManager.save();
        if (snapshotsRestored && saved !== false)
          await this.api.restoreAfterCancelledQuit?.(request?.requestId);
        else
          await this.api.failedToRestoreAfterCancelledQuit?.(request?.requestId);
      } catch (error) {
        console.error("Failed to restore recovery data after cancelled Quit:", error);
        await this.api.failedToRestoreAfterCancelledQuit?.(request?.requestId);
      }
    });
  }

  initLoadState() {
    let loaded = false;
    let resolveRestoration;
    const restoration = new Promise((resolve) => { resolveRestoration = resolve; });
    const apply = async (state) => {
      if (loaded) return;
      loaded = true;
      try {
        if (!state) {
          await this.statesManager?.offerDirtyBufferRecovery?.(null);
          if (this.isOnInit)
            this.events.callEvent(Events.ON_LOADED, { isStateLoaded: false });
          return;
        }
        await this.statesManager.loadStates(state);
        if (this.isOnInit)
          this.events.callEvent(Events.ON_LOADED, { isStateLoaded: true });
      } catch (error) {
        console.error("[Startup] state restore failed", error);
        if (this.isOnInit)
          this.events.callEvent(Events.ON_LOADED, { isStateLoaded: false });
      } finally {
        resolveRestoration();
      }
    };

    this.api.onLoadState?.(apply);
    this.api
      .loadEditorState()
      .then(apply)
      .catch((error) => {
        if (loaded) return;
        loaded = true;
        console.error("[Startup] state restore failed", error);
        if (this.isOnInit) {
          this.events.callEvent(Events.ON_LOADED, { isStateLoaded: false });
        }
        resolveRestoration();
      });
    return restoration;
  }
}

var editor = null;

document.addEventListener(
  "DOMContentLoaded",
  async (event) => {
    try {
      SETTINGS_INITIALIZE(await window.api.getSettings());
    } catch (error) {
      console.error("[Startup] settings load failed; using defaults", error);
    }
    editor = new Editor();
  },
  window,
);
