const HOVER_POINTER_GRACE_MS = 120;

class LspController {
  constructor(editor) {
    this.editor = editor;
    this.api = window.api?.lsp || null;
    this.documents = new Map();
    this.diagnosticsByPath = new Map();
    this.diagnosticsDocuments = [];
    this.status = null;
    this.statusRequestId = 0;
    this.environmentListeners = new Set();
    this.changeQueues = new Map();
    this.syncQueues = new Map();
    // Bumped on every LSP reset. An open started before a reset must not
    // register its result afterwards: the main process dropped that document.
    this.syncGeneration = 0;
    this.diagnosticNodes = [];
    this.overlayFrame = null;
    this.problemsPanel = null;
    this.highlightNodes = [];
    this.highlightRanges = [];
    this.highlightContext = null;
    this.inlayNodes = [];
    this.inlayHints = [];
    this.inlayToken = 0;
    this.inlayTimer = null;
    this.inlayVersion = -1;
    this.inlayPath = "";
    this.highlightToken = 0;
    this.highlightTimer = null;
    this.lastHighlightKey = "";
    this.completionWidget = new LspCompletionWidget(editor);
    this.hoverPopover = new LspPopover(editor, "lsp-popover lsp-hover");
    this.signaturePopover = new LspPopover(editor, "lsp-popover lsp-signature");
    this.hoverToken = 0;
    this.hoverCloseTimer = null;
    this.hoverPointerInsidePopover = false;
    this.hoverFile = null;
    this.hoverSource = null;
    this.signatureToken = 0;
    this.signatureContext = null;
    this.requestToken = 0;
    this.selectionVersion = 0;
    this.navigationToken = 0;
    this.referencesToken = 0;
    this.renameToken = 0;
    this.codeActionsToken = 0;
    this.symbolsToken = 0;
    this.foldingRequestTokens = new Map();
    this.formatToken = 0;
    this.completionSession = null;
    this.autoCompletionTimer = null;
    this.signatureTimer = null;
    this.unsupported = new Map();
    this.editQueue = Promise.resolve(true);
    this.progressByServer = new Map();
    this.markdownRenderer = null;
    this.markdownLoadPromise = null;
    this.disposed = false;
    this.unsubscribe = [];
    this.pointerLeaveHandler = (event) => this.handleEditorPointerLeave(event);
    this.pointerMoveHandler = (event) => this.handlePointerMove(event);
    this.pointerUpHandler = (event) => this.handleDefinitionModifierRelease(event);
    this.definitionPointer = null;
    this.definitionModifierPressed = false;
    this.hoverTimer = null;
    this.hoverPointer = null;
    this.pointerDownHandler = (event) => this.handlePointerDown(event);
    this.hoverPopoverEnterHandler = () => this.handleHoverPopoverEnter();
    this.hoverPopoverLeaveHandler = (event) => this.handleHoverPopoverLeave(event);
    this.popupRepositionFrame = null;
    this.popupResizeObserver = null;
    this.wheelHandler = () => this.handleEditorScroll();
    this.keyDownHandler = (event) => this.handleKeyDown(event);

    this.registerProblemsPanel();

    if (!this.api) {
      this.notify("Language server integration is unavailable in this window.", "warning");
      return;
    }

    if (typeof ResizeObserver === "function") {
      this.popupResizeObserver = new ResizeObserver(() => this.schedulePopupReposition());
      if (editor.mainSection) this.popupResizeObserver.observe(editor.mainSection);
      if (editor.editorOBJ) this.popupResizeObserver.observe(editor.editorOBJ);
    }

    const subscribe = (callback) => {
      const unsubscribe = callback();
      if (typeof unsubscribe === "function") this.unsubscribe.push(unsubscribe);
    };
    subscribe(() => this.api.onDiagnostics((payload) => this.handleDiagnostics(payload)));
    subscribe(() => this.api.onStatus((payload) => this.handleStatus(payload)));
    subscribe(() => this.api.onReset(() => this.handleReset()));
    subscribe(() => this.api.onApplyEditRequest?.((payload) => this.handleApplyEditRequest(payload)));
    subscribe(() => this.api.onProgress?.((payload) => this.handleProgress(payload)));
    subscribe(() => this.api.onMessage?.((payload) => {
      if (typeof payload?.message !== "string") return;
      const level = payload.type === 1 ? "error" : payload.type === 2 ? "warning" : "info";
      this.notify(payload.message, level);
    }));
    // A server asking to reveal a file goes through the same navigation the
    // user's own "go to definition" uses, so the path is authorized and the
    // caret lands where the server pointed.
    subscribe(() => this.api.onShowDocument?.((payload) => {
      if (typeof payload?.path !== "string") return;
      const range = LspPositions.isValidRange(payload.selection)
        ? payload.selection
        : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
      void this.navigateTo({ path: payload.path, range });
    }));
    if (typeof editor.tabManager?.onActiveTabChange === "function") {
      const unsubscribe = editor.tabManager.onActiveTabChange(() => {
        this.definitionPointer = null;
        this.updateDefinitionIndicator();
        this.scheduleDiagnosticsOverlay();
        this.updateProblemsStatus();
        this.hideTransientUi();
        const file = editor.tabManager?.activeFile;
        if (file) this.scheduleDocumentFeaturesWhenReady(file);
        else {
          this.clearDocumentHighlight();
          this.clearInlayHints();
        }
      });
      if (typeof unsubscribe === "function") this.unsubscribe.push(unsubscribe);
    }
    editor.editorOBJ?.addEventListener("pointerleave", this.pointerLeaveHandler);
    editor.editorOBJ?.addEventListener("pointermove", this.pointerMoveHandler, { passive: true });
    this.hoverPopover.element.addEventListener("pointerenter", this.hoverPopoverEnterHandler);
    this.hoverPopover.element.addEventListener("pointerleave", this.hoverPopoverLeaveHandler);
    editor.editorOBJ?.addEventListener("wheel", this.wheelHandler, { passive: true });
    document.addEventListener("pointerdown", this.pointerDownHandler, true);
    // Window capture runs before the editor's document-level key handler. Only
    // an explicitly opened completion list consumes its navigation keys.
    window.addEventListener("keydown", this.keyDownHandler, true);
    window.addEventListener("keyup", this.pointerUpHandler, true);
    void this.refreshStatus();
  }

  handleKeyDown(event) {
    if (event.key === "Meta" || event.key === "Control")
      this.updateDefinitionIndicator(event);
    if (this.editor.quickPanel?.isOpen?.()) {
      this.invalidateCompletion();
      return;
    }
    // Escape also cancels a first explicit request that has not rendered yet.
    if (event.key === "Escape" && !this.completionWidget.isVisible)
      this.invalidateCompletion();
    if (this.completionWidget.isVisible && this.completionWidget.handleKeyDown(event)) return;
    if (event.key === "Escape" && (this.hoverPopover.isVisible || this.signaturePopover.isVisible)) {
      event.preventDefault();
      event.stopPropagation();
      // The signature popup is painted above the hover popup at equal z-index,
      // so Escape closes the topmost help widget and leaves its sibling alone.
      if (this.signaturePopover.isVisible) this.hideSignatureHelp();
      else this.hideHover();
    }
  }

  registerProblemsPanel() {
    const manager = this.editor.bottomPanelManager;
    if (!manager || typeof manager.registerPanel !== "function") return;
    manager.registerPanel({
      id: "problems",
      title: "Problems",
      createView: (container, editor) => {
        this.problemsPanel = new ProblemsPanel(editor, this);
        container?.replaceChildren?.(this.problemsPanel.element);
        this.problemsPanel.render(this.problemDocuments());
        this.updateProblemsStatus();
        return this.problemsPanel;
      },
      canKill: () => false,
    });
  }

  destroy() {
    this.statusRequestId += 1;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribe.splice(0)) {
      try { unsubscribe(); } catch {}
    }
    // Every debounce this controller owns, not just the signature one. A timer
    // that survives destroy fires against a torn-down editor: it reads a file
    // that is gone, or it draws into a detached overlay.
    for (const field of [
      "signatureTimer", "hoverTimer", "hoverCloseTimer", "autoCompletionTimer", "highlightTimer", "inlayTimer",
    ]) {
      if (this[field]) clearTimeout(this[field]);
      this[field] = null;
    }
    // A pending answer must not be applied to the editor being destroyed.
    this.requestToken += 1;
    this.navigationToken += 1;
    this.referencesToken += 1;
    this.renameToken += 1;
    this.codeActionsToken += 1;
    this.symbolsToken += 1;
    this.formatToken += 1;
    this.inlayToken += 1;
    this.clearDocumentHighlight();
    this.changeQueues.clear();
    this.completionSession = null;
    if (this.overlayFrame !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.overlayFrame);
      this.overlayFrame = null;
    }
    this.editor.editorOBJ?.removeEventListener("pointerleave", this.pointerLeaveHandler);
    this.editor.editorOBJ?.removeEventListener("pointermove", this.pointerMoveHandler);
    this.hoverPopover?.element?.removeEventListener?.("pointerenter", this.hoverPopoverEnterHandler);
    this.hoverPopover?.element?.removeEventListener?.("pointerleave", this.hoverPopoverLeaveHandler);
    this.editor.editorOBJ?.removeEventListener("wheel", this.wheelHandler);
    this.popupResizeObserver?.disconnect();
    this.popupResizeObserver = null;
    if (this.popupRepositionFrame !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.popupRepositionFrame);
      this.popupRepositionFrame = null;
    }
    document.removeEventListener("pointerdown", this.pointerDownHandler, true);
    window.removeEventListener("keydown", this.keyDownHandler, true);
    window.removeEventListener("keyup", this.pointerUpHandler, true);
    this.updateDefinitionIndicator(null, null, false);
    this.completionWidget?.destroy?.();
    this.hoverPopover?.destroy?.();
    this.signaturePopover?.destroy?.();
    this.editor.diagnosticsOutput?.replaceChildren?.();
    for (const record of this.documents.values()) {
      void this.api?.closeDocument?.({ path: record.path });
    }
    this.documents.clear();
    this.environmentListeners?.clear?.();
  }

  // ---- Document synchronization -------------------------------------------------

  handleOpenFile(payload) {
    const files = Array.isArray(payload?.files) ? [...payload.files] : [];
    const activeFile = this.editor.tabManager?.activeFile || payload?.activeFile;
    if (activeFile && !files.includes(activeFile)) files.push(activeFile);
    for (const file of files) {
      if (file === activeFile) this.scheduleDocumentFeaturesWhenReady(file);
      else void this.ensureDocument(file);
    }
    this.scheduleDiagnosticsOverlay();
  }

  handleEditorLoaded() {
    const activeFile = this.editor.tabManager?.activeFile;
    const files = [...(this.editor.tabManager?.files || [])];
    if (activeFile && !files.includes(activeFile)) files.push(activeFile);
    for (const file of files) {
      if (file === activeFile) this.scheduleDocumentFeaturesWhenReady(file);
      else void this.ensureDocument(file);
    }
  }

  handleCloseFile(payload) {
    if (payload?.file) {
      if (this.editor.tabManager?.activeFile === payload.file) this.clearInlayHints();
      if (this.definitionPointer?.file === payload.file) {
        this.definitionPointer = null;
        this.updateDefinitionIndicator();
      }
      if (this.hoverFile === payload.file || this.hoverPointer?.file === payload.file)
        this.hideHover();
      if (this.signatureContext?.file === payload.file) this.hideSignatureHelp();
      if (this.completionSession?.file === payload.file) this.invalidateCompletion();
      void this.closeFileDocument(payload.file);
      return;
    }
    this.hideTransientUi();
    this.clearDocumentHighlight();
    this.clearInlayHints();
    for (const record of [...this.documents.values()]) {
      void this.api?.closeDocument?.({ path: record.path });
    }
    this.documents.clear();
    this.diagnosticsByPath.clear();
    this.diagnosticsDocuments = [];
    this.refreshProblems();
    this.refreshDiagnosticsOverlay();
  }

  handleChange(payload) {
    const file = this.editor.tabManager?.activeFile;
    if (!file) return;
    const isHistoryReplay = payload?.action === "history";
    // A reply requested for the previous document version must not reopen the
    // list after this edit. The current visible list can still filter locally.
    this.requestToken += 1;
    this.signatureToken = (this.signatureToken || 0) + 1;
    // Inlay hints describe the whole text, so any edit (including deletion or
    // a batched replacement) invalidates the displayed decorations at once.
    this.scheduleInlayHints(file);
    if (isHistoryReplay) {
      this.invalidateCompletion();
      this.hideSignatureHelp();
    } else if (this.completionWidget.isVisible) {
      this.updateCompletionPrefix(file);
    }
    // Text edits invalidate the old symbol context immediately, including
    // deletions and batched edits whose inserted text is empty.
    this.scheduleDocumentHighlight(file);
    const record = this.documents.get(file.id);
    if (!record) {
      if (this.signaturePopover?.isVisible || this.signatureContext?.file === file)
        this.hideSignatureHelp();
      void this.ensureDocument(file);
      return;
    }
    this.queueChange(file, record, payload);
    const afterText = typeof payload?.afterText === "string" ? payload.afterText : "";
    const typedCharacter = payload?.batch ? "" : afterText.slice(-1);
    const signatureTrigger = typedCharacter &&
      this.getTriggerCharacters("signature").includes(typedCharacter);
    if (typedCharacter && !isHistoryReplay) {
      if (this.shouldRequestCompletion(typedCharacter, file)) {
        this.scheduleAutoCompletion(file, typedCharacter);
      }
    }
    if (!isHistoryReplay && (this.signaturePopover.isVisible ||
        this.signatureContext?.file === file || this.signatureTimer != null || signatureTrigger))
      this.scheduleSignatureHelp(file);
    this.hideHover();
  }

  handleSavedFile(file) {
    if (!file) return;
    const record = this.documents.get(file.id);
    if (!record || record.filePath !== file.path) {
      void this.ensureDocument(file, { force: true });
      return;
    }
    void this.api?.saveDocument?.({ path: record.path, text: LspPositions.documentText(file) });
  }

  handleRenamedPaths(oldPath, newPath) {
    if (!oldPath || !newPath) return;
    for (const record of [...this.documents.values()]) {
      if (record.filePath === oldPath || record.filePath.startsWith(`${oldPath}/`) ||
          record.filePath.startsWith(`${oldPath}\\`)) {
        void this.closeRecord(record);
      }
    }
    const activeFile = this.editor.tabManager?.activeFile;
    for (const file of this.editor.tabManager?.files || []) {
      if (file === activeFile) this.scheduleDocumentFeaturesWhenReady(file);
      else void this.ensureDocument(file);
    }
    this.scheduleDiagnosticsOverlay();
  }

  handleDeletedPath(deletedPath) {
    if (!deletedPath) return;
    for (const record of [...this.documents.values()]) {
      if (record.filePath === deletedPath || record.filePath.startsWith(`${deletedPath}/`) ||
          record.filePath.startsWith(`${deletedPath}\\`)) {
        void this.closeRecord(record);
      }
    }
  }

  scheduleDocumentFeaturesWhenReady(file) {
    if (!file || this.disposed) return;
    void this.ensureDocument(file).then(() => {
      const record = this.documents.get(file.id);
      if (this.disposed || this.editor.tabManager?.activeFile !== file ||
          !this.isRecordCurrent(file, record)) return;
      this.scheduleDocumentHighlight(file);
      this.scheduleInlayHints(file);
    }).catch(() => {});
  }

  ensureDocument(file, options = {}) {
    if (!this.api || this.disposed || !file) return Promise.resolve();
    const previous = this.syncQueues.get(file.id) || Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.ensureDocumentNow(file, options));
    this.syncQueues.set(file.id, next);
    void next.finally(() => {
      if (this.syncQueues.get(file.id) === next) this.syncQueues.delete(file.id);
    });
    return next;
  }

  getEligibility(file) {
    if (!file || file.type !== TAB_TYPES.FILE || !file.path) return false;
    if (/(^|[\\/])\.nce([\\/]|$)/.test(file.path)) return false;
    if (!file.isLoaded || file.loadError || file.isDiffView || file.largeFileMode) return false;
    if (file.loadingState && file.loadingState.status !== "loaded") return false;
    return true;
  }

  async ensureDocumentNow(file, options = {}) {
    const existing = this.documents.get(file.id);
    if (!this.getEligibility(file)) {
      if (existing) await this.closeRecord(existing);
      return;
    }
    if (existing && existing.filePath !== file.path) await this.closeRecord(existing);
    const record = this.documents.get(file.id);
    if (record && !options.force && record.generation === file.contentGeneration) return;
    if (record) await this.closeRecord(record);
    if (!options.force && this.unsupported.get(file.id) === `${file.path}:${file.contentGeneration}`)
      return;
    // Capture everything the response must still match once the await returns.
    const generation = this.syncGeneration;
    const contentGeneration = file.contentGeneration;
    const filePath = file.path;
    let result = null;
    try {
      result = await this.api.openDocument({ path: filePath, text: LspPositions.documentText(file) });
    } catch (error) {
      console.warn("[LSP] Unable to open document", error);
      return;
    }
    // A reset landed while this open was in flight. The main process cleared its
    // store, so this response describes a document that no longer exists. Drop
    // it and let the reset-triggered synchronization reopen the file.
    if (generation !== this.syncGeneration) return;
    if (!result?.success) {
      // The main process reports a superseded open when a reset raced it. The
      // reset path already re-synchronizes every open file, so just stop here.
      if (result?.code === "LSP_OPEN_SUPERSEDED") return;
      return;
    }
    if (!result.supported) {
      this.unsupported.set(file.id, `${filePath}:${contentGeneration}`);
      return;
    }
    // The file may have been closed, retargeted or edited while opening. A record
    // for a stale path or stale content would make completion ask about text the
    // server never received.
    if (!this.getEligibility(file) || file.path !== filePath) return;
    if (file.contentGeneration !== contentGeneration) {
      void this.ensureDocument(file, { force: true });
      return;
    }
    this.unsupported.delete(file.id);
    this.documents.set(file.id, {
      fileId: file.id,
      filePath,
      path: result.path || filePath,
      generation: contentGeneration,
      languageId: result.languageId,
      servers: result.servers || [],
      lastVersion: 1,
    });
    this.editor.refreshMenuContext?.();
    this.scheduleDiagnosticsOverlay();
  }

  async closeFileDocument(file) {
    this.foldingRequestTokens.set(file.id, (this.foldingRequestTokens.get(file.id) || 0) + 1);
    const record = this.documents.get(file.id);
    if (!record) return;
    await this.closeRecord(record);
  }

  async closeRecord(record) {
    if (this.highlightContext?.record === record) this.clearDocumentHighlight();
    if (this.editor.tabManager?.activeFile?.id === record.fileId) this.clearInlayHints();
    this.documents.delete(record.fileId);
    this.unsupported.delete(record.fileId);
    // The sync queue is deliberately left alone: it self-cleans in
    // ensureDocument's finally. Deleting it here would let a second openDocument
    // start for the same editor file while the first is still awaiting, and the
    // two responses could then land out of order.
    this.changeQueues.delete(record.fileId);
    this.diagnosticsByPath.delete(record.path);
    this.diagnosticsDocuments = this.diagnosticsDocuments.filter((document) => document.path !== record.path);
    try {
      await this.api?.closeDocument?.({ path: record.path });
    } catch {}
    this.refreshProblems();
    this.scheduleDiagnosticsOverlay();
    this.editor.refreshMenuContext?.();
    this.notifyEnvironmentChange();
  }

  buildChanges(file, payload) {
    return LspPositions.changeForEdit(file, payload);
  }

  /** Resolves once every queued change for this file has been sent. */
  async waitForPendingChanges(file) {
    const queued = this.changeQueues.get(file.id);
    if (!queued) return;
    try {
      await queued;
    } catch {}
  }

  /** True when the record still describes this file, its path and its text. */
  isRecordCurrent(file, record) {
    if (!record || !file) return false;
    if (this.documents.get(file.id) !== record) return false;
    if (record.filePath !== file.path) return false;
    return record.generation === file.contentGeneration;
  }

  /**
   * Capabilities available to menu and shortcut consumers for the active file.
   * This reads established document routes and the latest status snapshot; it
   * never sends an LSP request just to paint a menu.
   */
  getMenuCapabilities() {
    const available = {
      lsp_definition: false,
      lsp_declaration: false,
      lsp_type_definition: false,
      lsp_implementation: false,
      lsp_references: false,
      lsp_rename: false,
      lsp_format_document: false,
      lsp_code_action: false,
      lsp_document_symbols: false,
      lsp_workspace_symbols: false,
    };
    const file = this.editor.tabManager?.activeFile;
    const record = file && this.documents.get(file.id);
    if (!this.api || this.status?.enabled !== true ||
        !this.isRecordCurrent(file, record) || !Array.isArray(record.servers))
      return available;

    const routes = new Set(record.servers.map((route) =>
      `${route.serverId}\u0000${route.root || ""}`));
    const sessions = (Array.isArray(this.status.sessions) ? this.status.sessions : [])
      .filter((session) => session?.state === "ready" && routes.has(
        `${session.serverId}\u0000${session.root || ""}`));
    const capabilities = {
      lsp_definition: "definition",
      lsp_declaration: "declaration",
      lsp_type_definition: "typeDefinition",
      lsp_implementation: "implementation",
      lsp_references: "references",
      lsp_rename: "rename",
      lsp_format_document: "formatting",
      lsp_code_action: "codeAction",
      lsp_document_symbols: "documentSymbols",
      lsp_workspace_symbols: "workspaceSymbols",
    };
    for (const [action, capability] of Object.entries(capabilities)) {
      available[action] = sessions.some((session) =>
        session.capabilities?.[capability] === true);
    }
    return available;
  }

  queueChange(file, record, payload) {
    const changes = this.buildChanges(file, payload);
    const previous = this.changeQueues.get(file.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      if (!this.documents.has(file.id) || this.documents.get(file.id) !== record) return;
      let result = null;
      try {
        result = await this.api.changeDocument({ path: record.path, changes });
      } catch (error) {
        console.warn("[LSP] Unable to synchronize a change", error);
        return;
      }
      if (result?.success) {
        record.lastVersion = result.version;
        return;
      }
      if (result?.code === "LSP_DOCUMENT_NOT_OPEN") {
        this.documents.delete(file.id);
        await this.ensureDocument(file, { force: true });
      }
    });
    this.changeQueues.set(file.id, next);
    void next.finally(() => {
      if (this.changeQueues.get(file.id) === next) this.changeQueues.delete(file.id);
    });
  }

  // ---- Diagnostics --------------------------------------------------------------

  handleDiagnostics(payload) {
    const documents = Array.isArray(payload?.documents) ? payload.documents : [];
    this.diagnosticsDocuments = documents;
    this.diagnosticsByPath = new Map(
      documents.map((document) => [document.path, document.diagnostics || []]),
    );
    this.refreshProblems();
    this.scheduleDiagnosticsOverlay();
  }

  handleStatus(status) {
    this.status = status;
    this.editor.foldingController?.onLspStatusChanged?.(status);
    this.notifyEnvironmentChange();
    this.updateDefinitionIndicator();
    this.updateProblemsStatus();
    this.editor.refreshMenuContext?.();
  }

  handleReset() {
    // Invalidate every open in flight before clearing state, so a response that
    // arrives after this point cannot register a document the main process has
    // already dropped.
    this.syncGeneration += 1;
    this.documents.clear();
    this.unsupported.clear();
    this.progressByServer.clear();
    this.diagnosticsByPath.clear();
    this.diagnosticsDocuments = [];
    this.hideTransientUi();
    this.clearDocumentHighlight();
    this.clearInlayHints();
    this.refreshProblems();
    this.refreshDiagnosticsOverlay();
    this.notifyEnvironmentChange();
    this.editor.refreshMenuContext?.();
    const activeFile = this.editor.tabManager?.activeFile;
    const files = [...(this.editor.tabManager?.files || [])];
    if (activeFile && !files.includes(activeFile)) files.push(activeFile);
    for (const file of files) {
      if (file === activeFile) this.scheduleDocumentFeaturesWhenReady(file);
      else void this.ensureDocument(file);
    }
    void this.refreshStatus();
  }

  async refreshStatus() {
    if (!this.api) return;
    const requestId = ++this.statusRequestId;
    try {
      const status = await this.api.getStatus();
      if (requestId === this.statusRequestId && status?.success) this.handleStatus(status);
    } catch {}
  }

  onEnvironmentChange(callback) {
    if (typeof callback !== "function") return () => {};
    if (!(this.environmentListeners instanceof Set)) this.environmentListeners = new Set();
    this.environmentListeners.add(callback);
    return () => this.environmentListeners.delete(callback);
  }

  notifyEnvironmentChange() {
    for (const callback of this.environmentListeners || []) {
      try { callback(); } catch (error) { console.error("[LSP] Environment listener failed", error); }
    }
  }

  getLanguageEnvironment(file = this.editor.tabManager?.activeFile) {
    if (!file?.language || !this.status) return { state: "unknown", servers: [] };
    const language = String(file.language).toLowerCase();
    const extension = String(file.path || "").match(/\.[^.\\/]+$/)?.[0]?.toLowerCase();
    const definitions = (this.status.servers || []).filter((server) =>
      (server.languages || []).some((id) => String(id).toLowerCase() === language) ||
      (extension && (server.extensions || []).some((value) => String(value).toLowerCase() === extension)));
    if (!definitions.length) return { state: "not-applicable", servers: [] };
    const record = this.documents.get(file.id);
    const routes = this.isRecordCurrent(file, record) && Array.isArray(record.servers)
      ? record.servers : [];
    const servers = definitions.map((definition) => {
      const associated = routes.filter((route) => route.serverId === definition.id);
      const sessions = (this.status.sessions || []).filter((session) =>
        session.serverId === definition.id && associated.some((route) =>
          (route.root || "") === (session.root || "")));
      const nearbySession = (this.status.sessions || []).find((candidate) => {
        if (candidate.serverId !== definition.id || !candidate.root) return false;
        const root = String(candidate.root).replace(/[\\/]+$/, "");
        const filePath = String(file.path);
        return filePath === root || filePath.startsWith(`${root}/`) || filePath.startsWith(`${root}\\`);
      });
      const session = sessions[0] || nearbySession || null;
      const progress = session && this.progressByServer.get(`${definition.id}::${session.root}`);
      let state = "unknown";
      if (!this.status.enabled || !definition.enabled) state = "disabled";
      // Executable resolution is the source of truth for installation and
      // configuration. A previous failed launch attempt must not turn a
      // currently absent or invalid executable into a startup error.
      else if (!definition.available) {
        const reason = definition.unavailableReason;
        if (reason === "configuration-required" || reason === "configuration-invalid" || definition.configured || definition.requiresConfiguration)
          state = "invalid-configuration";
        else if (reason === "installation-corrupt") state = "installation-corrupt";
        else if (reason === "dependency-missing") state = "dependency-missing";
        else if (reason === "not-installed" || (!reason && definition.installable)) state = "not-installed";
        else state = "unavailable";
      }
      else if (session?.state === "ready") state = "ready";
      else if (session?.state === "starting") state = "starting";
      else if (session?.state === "initializing") state = "initializing";
      else if (session?.state === "failed") state = "error";
      else if (session?.state === "stopped" || session?.state === "stopping") state = "stopped";
      else state = "installed-inactive";
      if (definition.available && session?.state === "ready" && associated.length === 0) state = "not-attached";
      const error = state === "not-installed" ? null
        : !definition.available ? definition.error || null
        : session?.state === "failed" ? session.error || definition.error || null
          : definition.error || null;
      return { id: definition.id, name: definition.name, state, error,
        executable: definition.executable || null, source: definition.source || null,
        installable: definition.installable === true,
        packageId: definition.packageId || null,
        unavailableReason: definition.unavailableReason || null,
        attached: associated.length > 0 && session?.state === "ready",
        root: session?.root || associated[0]?.root || null,
        progress: progress || null };
    });
    return { state: this.status.enabled ? "enabled" : "disabled", globallyEnabled: this.status.enabled === true, servers };
  }

  handleProgress(payload) {
    const serverId = payload?.serverId;
    if (typeof serverId !== "string" || typeof payload?.kind !== "string") return;
    if (payload.kind === "end") this.progressByServer.delete(serverId);
    else {
      this.progressByServer.set(serverId, {
        title: payload.title || "",
        message: payload.message || "",
        percentage: Number.isFinite(payload.percentage) ? payload.percentage : null,
      });
    }
    this.updateProblemsStatus();
    this.notifyEnvironmentChange();
  }

  /**
   * Only the transient analysis progress belongs in the Problems header
   * ("Analyzing… 40%"). The persistent server state is deliberately not
   * rendered there: "Pyright: ready", "Pyright: executable not found" and the
   * rest describe the engine, not the file, and they read as noise next to the
   * problems themselves. A server that fails is still reported where it
   * matters, through the language server status and the install flow.
   */
  updateProblemsStatus() {
    if (!this.problemsPanel) return;
    const parts = [];
    for (const progress of this.progressByServer.values()) {
      const label = progress.message || progress.title;
      if (!label) continue;
      parts.push(progress.percentage === null
        ? label
        : `${label} (${Math.round(progress.percentage)}%)`);
    }
    this.problemsPanel.setServerStatus(parts.join(" · "));
  }

  problemDocuments() {
    return [...this.diagnosticsDocuments, ...(this.editor.buildDiagnostics?.documents() || [])];
  }

  getProblemCounts() {
    return ProblemsPanel.countDiagnostics(this.problemDocuments());
  }

  refreshProblems() {
    const counts = this.getProblemCounts();
    if (this.problemsPanel)
      this.problemsPanel.render(this.problemDocuments(), counts);
    this.updateProblemsStatus();
    this.editor.bottomBar?.refreshProblemCounts?.(counts);
  }

  scheduleDiagnosticsOverlay() {
    if (this.overlayFrame !== null) return;
    const requestFrame = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (callback) => setTimeout(callback, 0);
    this.overlayFrame = requestFrame(() => {
      this.overlayFrame = null;
      this.refreshDiagnosticsOverlay();
    });
  }

  /**
   * Turn document ranges into viewport rectangles.
   *
   * Both the diagnostic underline and the occurrence highlight need the same
   * mapping: document row and character to a pixel x, a pixel y and a width,
   * clipped to the visible columns and skipping rows that are not drawn. It
   * lives in one place so a change to scrolling or to the line metrics cannot
   * make one of them drift from the other.
   *
   * Each item is `{ range, ...payload }` and the payload is carried onto the
   * rect, so a caller never has to pair a rect back to its source by index:
   * the loop walks rows outside and ranges inside, so the two orders differ.
   *
   * Rows are 1-based in the editor and 0-based in the protocol, which is why
   * every comparison adds one to a protocol line.
   */
  rangesToRects(items, options = {}) {
    const lc = this.editor.lineController;
    const cursor = this.editor.cursorController;
    const outputRect = this.editor.domManager?.getOutputRect?.();
    if (!lc || !cursor || !outputRect) return [];
    const limit = Number.isSafeInteger(options.limit) ? options.limit : 300;
    const renderStart = lc.renderStartIndex ?? lc.startIndex ?? 0;
    const startIndex = lc.startIndex ?? 0;
    const visibleStart = Math.max(0, startIndex - renderStart);
    const displayTotal = lc.getDisplayLineCount();
    const visibleCount = Math.max(0, Math.min(
      (lc.maxViewLines || lc.renderedLineCount || 1) + 1,
      displayTotal - startIndex,
    ));
    const offsetX = lc.offsetX || 0;
    const viewportEnd = offsetX + (lc.maxCharactersPerLine || 0);
    const rects = [];
    for (let offset = 0; offset < visibleCount; offset += 1) {
      const screenIndex = visibleStart + offset;
      const displayRow = lc.getDisplayRow(renderStart + screenIndex);
      if (!displayRow || displayRow.documentIndex === null) continue;
      const row = displayRow.documentIndex + 1;
      const lineNode = lc.lines[displayRow.documentIndex];
      const text = lineNode?.getText?.() || displayRow.text || "";
      for (const item of items) {
        const start = item?.range?.start;
        const end = item?.range?.end;
        if (!start || !end) continue;
        if (row < start.line + 1 || row > end.line + 1) continue;
        const realStart = row === start.line + 1 ? start.character : 0;
        const realEnd = row === end.line + 1 ? end.character : text.length;
        if (realEnd <= realStart) continue;
        const positionIndex = lineNode?.getPositionIndex?.();
        const viewStart = positionIndex
          ? positionIndex.realToVisual(Math.min(realStart, text.length))
          : realStart;
        const viewEnd = positionIndex
          ? positionIndex.realToVisual(Math.min(realEnd, text.length))
          : realEnd;
        const clippedStart = Math.max(viewStart, offsetX);
        const clippedEnd = Math.min(viewEnd, viewportEnd);
        if (clippedEnd <= clippedStart) continue;
        let x = cursor.columnToX(clippedStart + 1);
        let width = Math.max(2, (clippedEnd - clippedStart) * this.editor.letterSize);
        if (
          options.measureRenderedText &&
          clippedStart === viewStart &&
          clippedEnd === viewEnd
        ) {
          const renderedStart = cursor.getCaretPosition(row, realStart)?.contentLeft;
          const renderedEnd = cursor.getCaretPosition(row, realEnd)?.contentLeft;
          if (
            Number.isFinite(renderedStart) &&
            Number.isFinite(renderedEnd) &&
            renderedEnd >= renderedStart
          ) {
            x = renderedStart;
            width = Math.max(2, renderedEnd - renderedStart);
          }
        }
        if (x + width < 0 || x > outputRect.width) continue;
        rects.push({
          ...item,
          x,
          y: lc.getLineTop(screenIndex),
          width,
          height: cursor.mpY + 4,
        });
        if (rects.length >= limit) return rects;
      }
    }
    return rects;
  }

  refreshDiagnosticsOverlay() {
    this.refreshDocumentHighlightOverlay();
    const layer = this.editor.diagnosticsOutput;
    const file = this.editor.tabManager?.activeFile;
    if (!layer || !file) {
      layer?.replaceChildren?.();
      return;
    }
    const record = this.documents.get(file.id);
    const diagnostics = record ? this.diagnosticsByPath.get(record.path) : null;
    if (!diagnostics || !diagnostics.length) {
      layer.replaceChildren();
      this.diagnosticNodes = [];
      return;
    }
    const rects = this.rangesToRects(diagnostics.map((diagnostic) => ({
      range: diagnostic.range,
      severity: LspPositions.severityClass(diagnostic.severity),
      message: diagnostic.message,
      source: diagnostic.serverName || diagnostic.source || "LSP",
    })));
    this.renderDiagnosticRects(rects);
  }

  renderDiagnosticRects(rects) {
    const layer = this.editor.diagnosticsOutput;
    if (!layer || typeof document === "undefined") return;
    while (this.diagnosticNodes.length < rects.length) {
      const node = document.createElement("div");
      node.className = "lsp-diagnostic";
      layer.appendChild(node);
      this.diagnosticNodes.push(node);
    }
    for (let index = 0; index < this.diagnosticNodes.length; index += 1) {
      const node = this.diagnosticNodes[index];
      const rect = rects[index];
      if (!rect) {
        node.style.display = "none";
        continue;
      }
      node.style.display = "block";
      node.className = `lsp-diagnostic lsp-diagnostic-${rect.severity}`;
      node.style.left = `${rect.x}px`;
      node.style.top = `${Math.round(rect.y)}px`;
      node.style.width = `${rect.width}px`;
      node.style.height = `${rect.height}px`;
      const title = `${rect.message}${rect.source ? ` — ${rect.source}` : ""}`;
      if (node.title !== title) node.title = title;
    }
  }

  /**
   * Highlight the other occurrences of the symbol under the caret.
   *
   * This is what makes a rename or a read of unfamiliar code safe to reason
   * about: the editor shows every place the symbol appears before you touch it.
   *
   * The request is debounced because the caret moves on every keystroke and on
   * every arrow key, and it is dropped when the caret has moved by the time the
   * answer arrives — a highlight for the previous symbol would point at text
   * that is no longer the symbol under the caret. The same position is not
   * asked twice: a caret that stays put while the user types elsewhere in the
   * document does not re-request.
   */
  scheduleDocumentHighlight(file) {
    // Invalidate both the visible decorations and an answer already in flight
    // as soon as the editor context changes, not when the debounce expires.
    this.clearDocumentHighlight();
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => {
      this.highlightTimer = null;
      if (this.editor.tabManager?.activeFile !== file) return;
      void this.documentHighlight();
    }, 120);
  }

  async documentHighlight() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const position = this.getPosition(file);
    const editVersion = file.editVersion;
    const key = `${file.id}:${record.path}:${record.generation}:${editVersion}:${position.line}:${position.character}`;
    if (key === this.lastHighlightKey) return null;
    this.lastHighlightKey = key;
    const token = ++this.highlightToken;
    const line = file.lines?.[position.line]?.getText?.() || "";
    const symbol = LspPositions.wordRangeAt(line, position.character);
    const highlightContext = {
      file,
      record,
      editVersion,
      position,
      symbolRange: symbol.text ? { start: symbol.start, end: symbol.end } : null,
    };
    this.highlightContext = highlightContext;
    // The feature request must observe the same document version as the
    // server. Changes are queued independently over IPC, so wait for them and
    // revalidate before sending the request.
    await this.waitForPendingChanges(file);
    if (!this.isHighlightContextCurrent(highlightContext, token)) return null;
    let result = null;
    try {
      result = await this.api.documentHighlight?.({ path: record.path, position });
    } catch (error) {
      if (token === this.highlightToken) {
        console.warn("[LSP] Document highlights failed", error);
        this.clearDocumentHighlight();
      }
      return null;
    }
    if (!this.isHighlightContextCurrent(highlightContext, token)) return null;
    if (!result?.success) {
      // A server that cannot do this is not an error worth interrupting for;
      // the command simply does nothing.
      this.reportFailure(result, "Document highlights failed.");
      this.clearDocumentHighlight();
      return null;
    }
    this.renderDocumentHighlight(result.highlights || []);
    return result.highlights || [];
  }

  isHighlightContextCurrent(context, token) {
    if (!context || token !== this.highlightToken) return false;
    const { file, record, editVersion, position } = context;
    if (this.editor.tabManager?.activeFile !== file || !this.isRecordCurrent(file, record)) return false;
    if (file.editVersion !== editVersion) return false;
    const now = this.getPosition(file);
    return now.line === position.line && now.character === position.character;
  }

  clearDocumentHighlightOutsideSymbol(position) {
    const context = this.highlightContext;
    if (!context) return;
    const range = context.symbolRange;
    if (this.editor.tabManager?.activeFile !== context.file || !position || !range ||
        position.row !== context.position.line + 1 ||
        position.column < range.start || position.column > range.end) {
      this.clearDocumentHighlight();
    }
  }

  handleCursorChange() {
    const file = this.editor.tabManager?.activeFile;
    if (this.hoverSource === "manual") this.hideHover();
    const session = this.completionSession;
    clearTimeout(this.autoCompletionTimer);
    this.autoCompletionTimer = null;
    if ((session && (file !== session.file || file.row !== session.row ||
        file.column !== session.column)) || (!session && this.completionWidget?.isVisible)) {
      this.invalidateCompletion();
    } else {
      // Cursor movement invalidates an in-flight reply even before a widget or
      // a completion session exists.
      this.requestToken += 1;
    }
    if (file) this.scheduleDocumentHighlight(file);
    else this.clearDocumentHighlight();
    if ((this.signaturePopover?.isVisible || this.signatureContext?.file === file ||
        this.signatureTimer != null) && file) {
      this.signatureToken = (this.signatureToken || 0) + 1;
      this.scheduleSignatureHelp(file);
    }
  }

  handleSelectionChange() {
    this.selectionVersion = (this.selectionVersion || 0) + 1;
    if (this.completionSession || this.completionWidget?.isVisible)
      this.invalidateCompletion();
    else this.requestToken += 1;
    const file = this.editor.tabManager?.activeFile;
    if ((this.signaturePopover?.isVisible || this.signatureContext?.file === file ||
        this.signatureTimer != null) && file) {
      this.signatureToken = (this.signatureToken || 0) + 1;
      this.scheduleSignatureHelp(file);
    }
  }

  invalidateCompletion() {
    // Invalidate before hiding: the widget's dismissal callback may run
    // synchronously and must not leave an in-flight reply eligible to render.
    this.requestToken += 1;
    this.completionSession = null;
    this.completionWidget?.hide?.();
    if (this.signaturePopover?.isVisible || this.hoverPopover?.isVisible)
      this.schedulePopupReposition();
  }

  /** Draw the occurrence rectangles, reusing the diagnostic overlay geometry. */
  renderDocumentHighlight(highlights) {
    this.highlightRanges = Array.isArray(highlights) ? highlights : [];
    this.refreshDocumentHighlightOverlay();
  }

  refreshDocumentHighlightOverlay() {
    const layer = this.editor.highlightOutput;
    if (!layer || typeof document === "undefined") return;
    if (!this.highlightContext ||
        this.editor.tabManager?.activeFile !== this.highlightContext.file) {
      for (const node of this.highlightNodes) node.style.display = "none";
      return;
    }
    const rects = this.rangesToRects(this.highlightRanges.map((highlight) => ({
      range: highlight.range,
      // 3 is a write access, which reads differently from a plain occurrence.
      kind: highlight.kind === 3 ? "write" : "text",
    })), { limit: 500, measureRenderedText: true });
    while (this.highlightNodes.length < rects.length) {
      const node = document.createElement("div");
      node.className = "lsp-highlight";
      layer.appendChild(node);
      this.highlightNodes.push(node);
    }
    for (let index = 0; index < this.highlightNodes.length; index += 1) {
      const node = this.highlightNodes[index];
      const rect = rects[index];
      if (!rect) {
        node.style.display = "none";
        continue;
      }
      node.style.display = "block";
      node.className = `lsp-highlight lsp-highlight-${rect.kind}`;
      node.style.left = `${rect.x}px`;
      node.style.top = `${Math.round(rect.y)}px`;
      node.style.width = `${rect.width}px`;
      node.style.height = `${rect.height}px`;
    }
  }

  clearDocumentHighlight() {
    this.highlightToken += 1;
    this.lastHighlightKey = "";
    this.highlightContext = null;
    this.highlightRanges = [];
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = null;
    for (const node of this.highlightNodes || []) node.style.display = "none";
  }

  /**
   * Draw type and parameter hints inline, after the code they describe.
   *
   * The hints are asked for once per document version, not per keystroke: a
   * server computes them for the whole document and the answer is the same
   * until the text changes. The version is the cache key, so an edit
   * invalidates it without a second mechanism.
   *
   * A hint is drawn as text in the overlay, positioned at its character
   * offset. It is not clickable: the protocol allows a hint to carry a command,
   * but a clickable label inside the text would swallow the caret.
   */
  scheduleInlayHints(file) {
    if (this.disposed) return;
    this.clearInlayHints();
    this.inlayTimer = setTimeout(() => {
      this.inlayTimer = null;
      if (this.disposed || this.editor.tabManager?.activeFile !== file) return;
      void this.refreshInlayHints();
    }, 250);
  }

  async refreshInlayHints() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    if (!this.isRecordCurrent(file, record)) return null;
    if (!this.inlayHintsEnabled()) {
      this.clearInlayHints();
      return null;
    }
    if (this.inlayVersion === file.editVersion && this.inlayPath === record.path) {
      // Same text: the hints already drawn still describe it.
      this.renderInlayHints();
      return this.inlayHints;
    }
    const answerContext = this.captureAnswerContext(file, { position: false });
    const token = ++this.inlayToken;
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "inlayToken", answerContext)) return null;
    let result;
    try {
      result = await this.api.inlayHints?.({ path: record.path });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "inlayToken", answerContext)) {
        this.reportRequestError("Inlay hints", error, "Inlay hints failed.");
        this.clearInlayHints();
      }
      return null;
    }
    if (!this.isAnswerCurrent(file, record, token, "inlayToken", answerContext)) return null;
    if (!result?.success) {
      // A server without the feature is not an error to interrupt for.
      this.reportFailure(result, "Inlay hints failed.");
      this.clearInlayHints();
      return null;
    }
    this.inlayHints = result.hints || [];
    this.inlayVersion = file.editVersion;
    this.inlayPath = record.path;
    this.renderInlayHints();
    return this.inlayHints;
  }

  inlayHintsEnabled() {
    const settings = this.editor.settingsManager?.get?.("lsp") || this.editor.settings?.lsp || {};
    return settings.inlayHints !== false;
  }

  /** Position the cached hints for the current scroll and viewport. */
  renderInlayHints() {
    const layer = this.editor.inlayOutput;
    if (!layer || typeof document === "undefined") return;
    const hints = this.inlayHints || [];
    if (!hints.length) {
      this.clearInlayHints();
      return;
    }
    const lc = this.editor.lineController;
    const cursor = this.editor.cursorController;
    if (!lc || !cursor) return;
    const rects = this.rangesToRects(hints.map((hint) => ({
      // A hint is a point, not a range: an empty range at its position is what
      // the shared mapper understands, and it already clips to the viewport.
      range: { start: hint.position, end: { line: hint.position.line, character: hint.position.character + 1 } },
      label: hint.label,
      kind: hint.kind === 2 ? "parameter" : "type",
      paddingRight: hint.paddingRight === true,
      paddingLeft: hint.paddingLeft === true,
      tooltip: hint.tooltip,
    })), { limit: 400 });
    while (this.inlayNodes.length < rects.length) {
      const node = document.createElement("span");
      node.className = "lsp-inlay-hint";
      layer.appendChild(node);
      this.inlayNodes.push(node);
    }
    for (let index = 0; index < this.inlayNodes.length; index += 1) {
      const node = this.inlayNodes[index];
      const rect = rects[index];
      if (!rect) {
        node.style.display = "none";
        continue;
      }
      node.style.display = "inline-block";
      node.className = `lsp-inlay-hint lsp-inlay-hint-${rect.kind}`;
      node.textContent = rect.label;
      node.style.left = `${rect.x}px`;
      node.style.top = `${Math.round(rect.y)}px`;
      node.style.marginLeft = rect.paddingLeft ? "2px" : "0";
      node.style.marginRight = rect.paddingRight ? "2px" : "0";
      if (rect.tooltip && node.title !== rect.tooltip) node.title = rect.tooltip;
    }
  }

  clearInlayHints() {
    this.inlayToken += 1;
    this.inlayHints = [];
    this.inlayVersion = -1;
    this.inlayPath = "";
    if (this.inlayTimer) clearTimeout(this.inlayTimer);
    this.inlayTimer = null;
    for (const node of this.inlayNodes || []) node.style.display = "none";
  }

  // ---- Feature commands ---------------------------------------------------------

  getActiveContext() {
    const file = this.editor.tabManager?.activeFile;
    if (!file || !this.api) return null;
    const record = this.documents.get(file.id);
    if (!record) {
      void this.ensureDocument(file);
      return null;
    }
    return { file, record };
  }

  getPosition(file) {
    return LspPositions.position(file.row, file.column);
  }

  captureAnswerContext(file, { position = true, selection = false } = {}) {
    if (!file) return null;
    return {
      editVersion: file.editVersion,
      ...(position ? { row: file.row, column: file.column } : {}),
      ...(selection ? { selectionVersion: this.selectionVersion || 0 } : {}),
    };
  }

  /**
   * Keep an asynchronous result only while its document and requested context
   * still match. Feature requests choose whether caret and selection changes
   * matter, while all document edits invalidate document-derived answers.
   */
  isAnswerCurrent(file, record, token, tokenField, context = null) {
    if (token !== this[tokenField]) return false;
    if (this.editor.tabManager?.activeFile !== file) return false;
    if (!this.isRecordCurrent(file, record)) return false;
    if (context && file.editVersion !== context.editVersion) return false;
    if (context && context.row !== undefined &&
        (file.row !== context.row || file.column !== context.column)) return false;
    if (context?.selectionVersion !== undefined &&
        (this.selectionVersion || 0) !== context.selectionVersion) return false;
    return true;
  }

  async requestCompletion(triggerKind = 1, triggerCharacter = undefined) {
    const intendedSelectionVersion = this.selectionVersion || 0;
    const intendedFile = this.editor.tabManager?.activeFile;
    const intent = intendedFile ? {
      file: intendedFile,
      row: intendedFile.row,
      column: intendedFile.column,
      editVersion: intendedFile.editVersion,
    } : null;
    if (triggerKind === 1 && this.completionWidget.isVisible && this.completionSession)
      this.completionSession.interactionMode = "explicit";
    let context = this.getActiveContext();
    if (!context) {
      const file = intendedFile;
      if (!file || !this.api) return null;
      await this.ensureDocument(file);
      context = this.getActiveContext();
      if (!context) return null;
    }
    let { file, record } = context;
    // A completion request is only meaningful against the exact text the server
    // has. Wait for queued changes, then confirm the record still describes this
    // file and this content generation.
    await this.waitForPendingChanges(file);
    if (!intent || intent.file !== file || this.editor.tabManager?.activeFile !== file ||
        file.row !== intent.row || file.column !== intent.column ||
        file.editVersion !== intent.editVersion ||
        (this.selectionVersion || 0) !== intendedSelectionVersion) return null;
    if (!this.isRecordCurrent(file, record)) {
      await this.ensureDocument(file, { force: true });
      context = this.getActiveContext();
      if (!context) return null;
      ({ file, record } = context);
      if (intent.file !== file || this.editor.tabManager?.activeFile !== file ||
          file.row !== intent.row || file.column !== intent.column ||
          file.editVersion !== intent.editVersion ||
          (this.selectionVersion || 0) !== intendedSelectionVersion) return null;
    }
    const requestRow = file.row;
    const requestColumn = file.column;
    const requestEditVersion = file.editVersion;
    const requestPosition = this.getPosition(file);
    const previousSession = this.completionSession;
    let triggerColumn = this.completionPrefixStart(file);
    if (previousSession?.file === file && previousSession.row === requestRow &&
        requestColumn >= previousSession.triggerColumn) {
      triggerColumn = previousSession.triggerColumn;
    }
    const requestLine = file.lines[requestRow - 1]?.getText?.() || "";
    const requestedPrefix = requestLine.slice(triggerColumn, requestColumn);
    const token = ++this.requestToken;
    const requestContextIsCurrent = (currentRecord = record) =>
      token === this.requestToken &&
      this.editor.tabManager?.activeFile === file &&
      file.row === requestRow && file.column === requestColumn &&
      file.editVersion === requestEditVersion &&
      (this.selectionVersion || 0) === intendedSelectionVersion &&
      this.isRecordCurrent(file, currentRecord);
    let result = null;
    try {
      result = await this.api.completion({
        path: record.path,
        position: requestPosition,
        triggerKind,
        ...(triggerCharacter ? { triggerCharacter } : {}),
      });
    } catch (error) {
      console.warn("[LSP] Completion failed", error);
      return null;
    }
    // The main process lost this document (a reset, or a superseded open).
    // Invalidate the stale record, resynchronize once, and retry a single time.
    // No loop: a second failure surfaces as a real error.
    if (result?.code === "LSP_DOCUMENT_NOT_OPEN") {
      this.documents.delete(file.id);
      await this.ensureDocument(file, { force: true });
      const retried = this.getActiveContext();
      if (!retried || retried.file !== file || !requestContextIsCurrent(retried.record)) return null;
      try {
        result = await this.api.completion({
          path: retried.record.path,
          position: requestPosition,
          triggerKind,
          ...(triggerCharacter ? { triggerCharacter } : {}),
        });
      } catch (error) {
        console.warn("[LSP] Completion retry failed", error);
        return null;
      }
      record = retried.record;
    }
    if (!requestContextIsCurrent()) return null;
    if (!result?.success) {
      this.reportFailure(result, "Completion failed.");
      return null;
    }
    const items = Array.isArray(result.items) ? result.items : [];
    const anchor = this.editor.cD?.getBoundingClientRect?.();
    const currentLine = file.lines[file.row - 1]?.getText?.() || "";
    const currentPrefix = file.row === requestRow && file.column >= triggerColumn
      ? currentLine.slice(triggerColumn, file.column)
      : requestedPrefix;
    this.completionSession = {
      token,
      file,
      record,
      row: requestRow,
      column: file.column,
      editVersion: requestEditVersion,
      items,
      triggerColumn,
      triggerKind,
      triggerCharacter,
      interactionMode: triggerKind === 1
        ? "explicit"
        : previousSession?.file === file && previousSession.row === requestRow
          ? previousSession.interactionMode || "passive"
          : "passive",
      // A server that says its list is incomplete is telling the client to ask
      // again once the prefix changes. Keeping the flag lets the widget keep
      // filtering what it has while the next request is in flight, instead of
      // showing a list that no longer matches what was typed.
      incomplete: result.incomplete === true,
      requestedPrefix,
    };
    this.completionWidget.show({
      items,
      prefix: currentPrefix,
      session: this.completionSession,
      anchorRect: anchor,
      preserveSelection: this.completionWidget.isVisible &&
        previousSession?.file === file && previousSession.row === requestRow,
      onAccept: (item, session) => this.applyCompletion(item, session),
      onDismiss: (reason) => {
        if (reason === "accept") return;
        if (this.completionSession?.token === token) {
          this.completionSession = null;
          this.requestToken += 1;
        }
        if (this.signaturePopover?.isVisible || this.hoverPopover?.isVisible)
          this.schedulePopupReposition();
      },
    });
    if (this.signaturePopover?.isVisible || this.hoverPopover?.isVisible)
      this.schedulePopupReposition();
    if (result.incomplete === true && currentPrefix !== requestedPrefix) {
      this.completionSession.requestedPrefix = requestedPrefix;
      this.scheduleAutoCompletion(file);
    }
    void this.resolveCompletionDetails(this.completionSession);
    return result;
  }

  completionSourceSupportsResolve(source) {
    return (this.status?.sessions || []).some((session) =>
      session.state === "ready" &&
      session.serverId === source &&
      session.capabilities?.completionResolve === true);
  }

  async resolveCompletionDetails(session) {
    if (!session || this.completionSession !== session || !this.api?.resolveCompletion) return;
    const pending = session.items
      .slice(0, 100)
      .filter((item) => item?.id && !item.detail &&
        this.completionSourceSupportsResolve(item.source));
    if (!pending.length) return;
    let index = 0;
    const worker = async () => {
      while (this.completionSession === session) {
        const item = pending[index];
        index += 1;
        if (!item) return;
        try {
          const resolved = await this.api.resolveCompletion({ id: item.id });
          if (this.completionSession !== session) return;
          if (resolved?.success && typeof resolved.item?.detail === "string" && resolved.item.detail)
            item.detail = resolved.item.detail;
        } catch {}
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, pending.length) }, worker));
    if (this.completionSession === session && this.completionWidget.isVisible) {
      this.completionWidget.render();
      this.completionWidget.position();
      if (this.signaturePopover?.isVisible || this.hoverPopover?.isVisible)
        this.schedulePopupReposition();
    }
  }

  updateCompletionPrefix(file) {
    const session = this.completionSession;
    if (!session || session.file !== file) {
      this.completionWidget.hide();
      return;
    }
    if (file.row !== session.row || file.column < session.triggerColumn) {
      this.completionWidget.hide();
      return;
    }
    const line = file.lines[file.row - 1]?.getText?.() || "";
    const prefix = line.slice(session.triggerColumn, file.column);
    session.column = file.column;
    session.editVersion = file.editVersion;
    this.completionWidget.setPrefix(prefix);
    this.completionWidget.position(this.editor.cD?.getBoundingClientRect?.());
    if (this.signaturePopover?.isVisible || this.hoverPopover?.isVisible)
      this.schedulePopupReposition();
    // An incomplete list is only valid for the prefix that produced it. Once
    // the prefix moves on, ask again; the widget keeps showing and filtering
    // the current items until the new answer replaces them, so the list does
    // not blink between requests.
    if (session.incomplete && prefix !== session.requestedPrefix) {
      session.requestedPrefix = prefix;
      this.scheduleAutoCompletion(file);
    }
  }

  schedulePopupReposition() {
    if (this.popupRepositionFrame !== null || this.disposed) return;
    this.popupRepositionFrame = requestAnimationFrame(() => {
      this.popupRepositionFrame = null;
      if (this.disposed) return;
      const caret = this.editor.cD?.getBoundingClientRect?.();
      if (this.completionWidget.isVisible) this.completionWidget.position(caret);
      if (this.signaturePopover.isVisible && caret) {
        this.signaturePopover.reposition({
          left: caret.right,
          right: caret.right,
          top: caret.bottom,
          bottom: caret.bottom,
        });
      }
      if (!this.hoverPopover.isVisible) return;
      if (this.hoverSource === "pointer") {
        this.hoverPopover.reposition();
      } else if (caret) {
        this.hoverPopover.reposition({
          left: caret.right,
          right: caret.right,
          top: caret.bottom,
          bottom: caret.bottom,
        });
      }
    });
  }

  completionPrefixStart(file) {
    const line = file?.lines?.[file.row - 1]?.getText?.() || "";
    let start = Math.min(file.column, line.length);
    while (start > 0 && LspPositions.isWordCharacter(line[start - 1])) start -= 1;
    return start;
  }

  async applyCompletion(item, session) {
    if (!item || !session) return;
    const acceptedContext = {
      row: session.row ?? session.file?.row,
      column: session.column ?? session.file?.column,
      editVersion: session.editVersion ?? session.file?.editVersion,
    };
    const requireActiveSession = this.completionSession === session;
    const acceptedRequestToken = this.requestToken;
    const isCurrent = () => this.isCompletionSessionCurrent(session, acceptedContext) &&
      this.requestToken === acceptedRequestToken &&
      (!requireActiveSession || this.completionSession === session);
    if (!isCurrent()) return;
    if (item.id && typeof this.api.resolveCompletion === "function") {
      try {
        const resolved = await this.api.resolveCompletion({ id: item.id });
        // Resolution only enriches the item; keep the original edit data
        // because some servers omit textEdit from the resolved payload.
        if (resolved?.success && resolved.item) item = { ...item, ...resolved.item };
      } catch {}
    }
    const file = session.file;
    if (!isCurrent()) return;
    // insertTextFormat 2 means the text is a snippet. The editor has no tab-stop
    // engine, so the defaults are expanded and the caret is put on the first
    // stop: the text is what the user would have typed, and the caret is where
    // the next decision is.
    const snippet = item.insertTextFormat === 2;
    const expand = (value) => {
      if (!snippet || typeof value !== "string") return { text: value, caretOffset: null };
      return LspPositions.expandSnippet(value, {
        fileName: file.path ? String(file.path).split(/[\\/]/).pop() : "",
        directory: file.path ? String(file.path).replace(/[\\/][^\\/]*$/, "") : "",
        line: file.row - 1,
      });
    };
    const edits = [];
    const textEdit = LspPositions.isValidRange(item.textEdit?.range)
      ? item.textEdit
      : null;
    if (textEdit) {
      const range = LspPositions.editorRange(textEdit.range, file.lines.length);
      if (range) {
        const expanded = expand(textEdit.newText);
        edits.push({ ...range, text: expanded.text, caretOffset: expanded.caretOffset });
      }
    }
    if (!edits.length) {
      const line = file.lines[file.row - 1]?.getText?.() || "";
      // Only replace the identifier prefix before the caret. The trigger
      // character (for example the dot in `object.`) must stay in place.
      let start = Math.min(file.column, line.length);
      while (start > 0 && LspPositions.isWordCharacter(line[start - 1])) start -= 1;
      const expanded = expand(item.insertText ?? item.label ?? "");
      edits.push({
        start: { row: file.row, column: start },
        end: { row: file.row, column: file.column },
        text: expanded.text,
        caretOffset: expanded.caretOffset,
      });
    }
    if (Array.isArray(item.additionalTextEdits)) {
      for (const additional of item.additionalTextEdits) {
        if (!LspPositions.isValidRange(additional?.range)) continue;
        const range = LspPositions.editorRange(additional.range, file.lines.length);
        if (range) edits.push({ ...range, text: additional.newText ?? "" });
      }
    }
    edits.sort((left, right) =>
      right.start.row - left.start.row ||
      right.start.column - left.start.column);
    // The caret only follows the snippet when the main edit is the last one
    // applied, which is the case when it sits after every additional edit.
    const mainEdit = edits[edits.length - 1];
    for (const edit of edits) {
      this.editor.writerController.applyRangeEdit(edit.start, edit.end, edit.text, {
        source: "lsp.completion",
        ensureVisible: false,
      });
    }
    if (mainEdit && Number.isSafeInteger(mainEdit.caretOffset)) {
      this.placeCaretAfterEdit(mainEdit);
    }
    this.completionSession = null;
  }

  isCompletionSessionCurrent(session, context = session) {
    const file = session?.file;
    return Boolean(file &&
      this.editor.tabManager?.activeFile === file &&
      this.documents.get(file.id) === session.record &&
      file.row === (context?.row ?? file.row) &&
      file.column === (context?.column ?? file.column) &&
      file.editVersion === (context?.editVersion ?? file.editVersion));
  }

  /**
   * Put the caret where the snippet asked for it.
   *
   * The offset is relative to the inserted text, so it is converted to a row and
   * a column inside the span the edit replaced. The editor is not asked to move
   * the caret when it cannot: a caret in the wrong place is worse than one that
   * stayed where the user left it.
   */
  placeCaretAfterEdit(edit) {
    const text = String(edit.text ?? "");
    const offset = Math.min(Math.max(edit.caretOffset, 0), text.length);
    const before = text.slice(0, offset).split("\n");
    const row = edit.start.row + before.length - 1;
    const column = before.length === 1
      ? edit.start.column + before[0].length
      : before[before.length - 1].length;
    const cursor = this.editor.cursorController;
    if (!cursor || typeof cursor.setPosition !== "function") return;
    try {
      cursor.setPosition({ row, column });
    } catch {
      // A caret that cannot be placed leaves the user where they were.
    }
  }

  shouldTriggerCompletion(character, file) {
    // Opening a string literal should not pop the suggestion list, even when
    // the language server advertises quote characters as triggers.
    if (!character || character === "'" || character === '"' || character === "`")
      return false;
    if (character === "." && this.isInsideQuotedString(file)) return false;
    return this.getTriggerCharacters("completion").includes(character);
  }

  /**
   * Decide whether a typed character should ask the server for suggestions.
   *
   * Relying on the server's trigger characters alone meant typing `con`,
   * `cons`, `conso` produced nothing: most servers list only `.` and `(`, so a
   * plain identifier never triggered a request and the list stayed empty until
   * the user pressed Ctrl+Space. An identifier character now also triggers,
   * because that is the case the list exists for.
   *
   * The request still runs through scheduleAutoCompletion, which debounces it,
   * and the widget filters locally between requests, so this does not turn into
   * one round trip per keystroke.
   */
  shouldRequestCompletion(character, file) {
    if (!character) return false;
    if (this.shouldTriggerCompletion(character, file)) return true;
    if (!LspPositions.isWordCharacter(character)) return false;
    // A word typed inside a comment or a string is prose, not code.
    return !this.isInsideQuotedString(file) && !this.isInsideComment(file);
  }

  /**
   * True when the caret sits inside a line comment or a block comment.
   *
   * This is a cheap lexical check, not a parser: it looks at the text before
   * the caret on the current line and at the unterminated block comment state
   * carried down from the lines above. It is deliberately conservative, since
   * a false negative only means one extra request.
   */
  isInsideComment(file) {
    if (!file?.lines) return false;
    let inBlock = false;
    for (let row = 1; row <= file.row; row += 1) {
      const line = file.lines[row - 1]?.getText?.() || "";
      const end = row === file.row ? Math.min(Math.max(file.column, 0), line.length) : line.length;
      let index = 0;
      while (index < end) {
        if (inBlock) {
          const close = line.indexOf("*/", index);
          // No close on this line: the comment carries on into the next one.
          if (close < 0 || close >= end) {
            if (row === file.row) return true;
            break;
          }
          inBlock = false;
          index = close + 2;
          continue;
        }
        const open = line.indexOf("/*", index);
        const lineComment = line.indexOf("//", index);
        if (lineComment >= 0 && (open < 0 || lineComment < open)) {
          return row === file.row && lineComment < end;
        }
        if (open < 0 || open >= end) break;
        inBlock = true;
        index = open + 2;
      }
    }
    return inBlock;
  }

  isInsideQuotedString(file) {
    if (!file?.lines) return false;
    const line = file.lines[file.row - 1]?.getText?.() || "";
    const end = Math.min(Math.max(file.column, 0), line.length);
    let quote = null;
    for (let index = 0; index < end; index += 1) {
      const character = line[index];
      if (quote) {
        if (character === "\\") index += 1;
        else if (character === quote) quote = null;
      } else if (character === "'" || character === '"') {
        quote = character;
      }
    }
    return quote !== null;
  }

  getTriggerCharacters(kind) {
    const triggers = new Set();
    for (const session of this.status?.sessions || []) {
      if (session.state !== "ready") continue;
      const capabilities = session.capabilities || {};
      const values = kind === "completion"
        ? capabilities.completionTriggerCharacters
        : capabilities.signatureHelpTriggerCharacters;
      for (const value of values || []) triggers.add(value);
    }
    if (kind === "completion" && triggers.size === 0) triggers.add(".");
    return [...triggers];
  }

  scheduleAutoCompletion(file, triggerCharacter = undefined) {
    clearTimeout(this.autoCompletionTimer);
    const context = {
      row: file?.row,
      column: file?.column,
      editVersion: file?.editVersion,
    };
    this.autoCompletionTimer = setTimeout(() => {
      this.autoCompletionTimer = null;
      if (this.editor.tabManager?.activeFile !== file ||
          file.row !== context.row || file.column !== context.column ||
          file.editVersion !== context.editVersion) return;
      void this.requestCompletion(2, triggerCharacter);
    }, 40);
  }

  scheduleSignatureHelp(file) {
    clearTimeout(this.signatureTimer);
    const context = {
      file,
      row: file?.row,
      column: file?.column,
      editVersion: file?.editVersion,
    };
    this.signatureTimer = setTimeout(() => {
      this.signatureTimer = null;
      if (this.editor.tabManager?.activeFile !== file || file.row !== context.row ||
          file.column !== context.column || file.editVersion !== context.editVersion) return;
      // A visible popup is refreshed, not skipped. Returning here meant the
      // signature froze on the first `(` and never followed the arguments, so
      // the active parameter stayed on the first one for the whole call.
      void this.signatureHelp();
    }, 80);
  }

  async hover() {
    const context = this.getActiveContext();
    if (!context) return null;
    this.cancelAutoHover();
    this.hoverPointer = null;
    const result = await this.requestHover(context, this.getPosition(context.file));
    if (!result) {
      this.notify("No hover information.", "info");
      return null;
    }
    return result;
  }

  /**
   * Automatic hover, after the pointer has rested on a symbol.
   *
   * The delay is what makes this usable: a hover fired on every pointermove
   * would send a request per pixel and the popup would flicker. Moving to
   * another position cancels the pending request, and leaving the editor
   * cancels it too, so nothing arrives after the pointer has gone.
   *
   * This is off when the user turns it off; the manual command always works.
   */
  handlePointerMove(event) {
    const position = this.positionFromPointer(event);
    this.updateDefinitionIndicator(event, position);
    this.clearDocumentHighlightOutsideSymbol(position);
    clearTimeout(this.hoverCloseTimer);
    this.hoverCloseTimer = null;
    this.hoverPointerInsidePopover = false;
    const file = this.editor.tabManager?.activeFile;
    const target = this.hoverTargetAt(file, position, event);
    if (!this.autoHoverEnabled()) {
      this.cancelAutoHover();
      this.hoverPointer = null;
      if (this.hoverSource === "pointer") this.hideHover();
      return;
    }
    if (!target) {
      this.cancelAutoHover();
      if (this.hoverPointer || this.hoverPopover?.isVisible) this.hideHover();
      return;
    }
    const previous = this.hoverPointer;
    if (previous && this.isSameHoverTarget(previous, target)) {
      previous.position = target.position;
      previous.clientX = target.clientX;
      previous.clientY = target.clientY;
      if (this.hoverPopover?.isVisible || this.hoverTimer || this.hoverSource === "pointer") return;
    } else {
      if (previous || this.hoverPopover?.isVisible || this.hoverSource) this.hideHover();
      this.hoverPointer = target;
    }
    this.cancelAutoHover();
    const hoverTarget = this.hoverPointer;
    if (!hoverTarget) return;
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      if (!this.autoHoverEnabled() || this.hoverPointer !== hoverTarget ||
          this.editor.tabManager?.activeFile !== hoverTarget.file ||
          hoverTarget.file.editVersion !== hoverTarget.editVersion) return;
      const context = this.getActiveContext();
      if (!context || context.file !== hoverTarget.file ||
          !this.isRecordCurrent(hoverTarget.file, context.record)) return;
      void this.requestHover(context, hoverTarget.position, { pointerTarget: hoverTarget });
    }, this.autoHoverDelay());
  }

  handlePointerDown(event) {
    const target = event.target;
    const inCompletion = target?.closest?.(".lsp-completion");
    const inHelpPopover = target?.closest?.(".lsp-hover, .lsp-signature");
    const inEditor = this.editor.editorOBJ?.contains?.(target);
    if (!inCompletion && !inHelpPopover &&
        (inEditor || this.completionWidget.isVisible)) {
      this.invalidateCompletion();
      if (inEditor) this.hideHover();
    }
    // A click moves the caret, so the occurrences of the new symbol are asked
    // for once the editor has settled on the new position.
    const file = this.editor.tabManager?.activeFile;
    if (file) this.scheduleDocumentHighlight(file);
  }

  hoverTargetAt(file, position, event) {
    if (!file || !position) return null;
    const line = file.lines?.[position.row - 1]?.getText?.() || "";
    const symbol = LspPositions.wordRangeAt(line, position.column);
    if (symbol.start >= symbol.end ||
        !Array.from(symbol.text).some((character) => LspPositions.isWordCharacter(character)))
      return null;
    const column = Math.min(Math.max(position.column, symbol.start), symbol.end - 1);
    return {
      file,
      filePath: file.path,
      editVersion: file.editVersion,
      row: position.row,
      start: symbol.start,
      end: symbol.end,
      text: symbol.text,
      position: LspPositions.position(position.row, column),
      clientX: event.clientX,
      clientY: event.clientY,
    };
  }

  isSameHoverTarget(left, right) {
    return Boolean(left && right && left.file === right.file &&
      left.filePath === right.filePath && left.editVersion === right.editVersion &&
      left.row === right.row && left.start === right.start && left.end === right.end &&
      left.text === right.text);
  }

  handleEditorPointerLeave(event) {
    this.clearDocumentHighlight();
    this.definitionPointer = null;
    this.updateDefinitionIndicator(null, null, false);
    if (event.relatedTarget?.closest?.(".lsp-hover")) {
      this.handleHoverPopoverEnter();
      return;
    }
    this.scheduleHoverDismiss();
  }

  handleDefinitionModifierRelease(event) {
    const platform = this.editor?.api?.platform || globalThis.window?.api?.platform;
    const primaryModifier = platform === "darwin"
      ? "Meta"
      : "Control";
    if (event?.key === primaryModifier)
      this.updateDefinitionIndicator(event, undefined, false);
  }

  updateDefinitionIndicator(event = null, position = undefined, modifierPressed = undefined) {
    if (!this.editor) return;
    if (position !== undefined && event) {
      const file = this.editor.tabManager?.activeFile;
      this.definitionPointer = position && file ? { file, position } : null;
    }
    if (modifierPressed !== undefined) this.definitionModifierPressed = modifierPressed;
    else if (event) {
      const platform = this.editor.api?.platform || globalThis.window?.api?.platform;
      this.definitionModifierPressed = platform === "darwin"
        ? event.metaKey === true
        : event.ctrlKey === true;
    }

    const pointer = this.definitionPointer;
    const file = this.editor.tabManager?.activeFile;
    const line = file && pointer?.file === file
      ? file.lines?.[pointer.position.row - 1]?.getText?.() || ""
      : "";
    const word = file && pointer && pointer.file === file
      ? LspPositions.wordRangeAt(line, pointer.position.column)
      : null;
    const record = file && this.documents?.get(file.id);
    const providerReady = Boolean(record?.servers?.some((server) =>
      this.status?.sessions?.some((session) =>
        session.serverId === server.serverId && session.state === "ready" &&
        session.capabilities?.definition)));
    const visible = Boolean(this.definitionModifierPressed && word && word.start < word.end &&
      Array.from(word.text).some((character) => LspPositions.isWordCharacter(character)) &&
      this.isRecordCurrent(file, record) && providerReady);
    this.editor.editorOBJ?.classList?.toggle("lsp-definition-mod-hover", visible);
  }

  handleHoverPopoverEnter() {
    clearTimeout(this.hoverCloseTimer);
    this.hoverCloseTimer = null;
    this.hoverPointerInsidePopover = true;
  }

  handleHoverPopoverLeave() {
    this.hoverPointerInsidePopover = false;
    this.scheduleHoverDismiss();
  }

  scheduleHoverDismiss() {
    clearTimeout(this.hoverCloseTimer);
    this.hoverCloseTimer = setTimeout(() => {
      this.hoverCloseTimer = null;
      if (!this.hoverPointerInsidePopover) this.hideHover();
    }, HOVER_POINTER_GRACE_MS);
  }

  cancelAutoHover() {
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
  }

  /** Read the hover settings, falling back to the documented defaults. */
  autoHoverSettings() {
    const settings = this.editor.settingsManager?.get?.("lsp") || this.editor.settings?.lsp || {};
    return {
      enabled: settings.hoverAuto !== false,
      delay: Number.isFinite(settings.hoverDelay) ? settings.hoverDelay : 2_000,
    };
  }

  autoHoverEnabled() {
    return this.autoHoverSettings().enabled;
  }

  autoHoverDelay() {
    const delay = this.autoHoverSettings().delay;
    return Math.max(0, Math.min(2_000, delay));
  }

  /** Map a pointer event to a document position, or null outside the text. */
  positionFromPointer(event) {
    const cursor = this.editor.cursorController || this.editor.cursorOBJ;
    if (!cursor?.positionFromClientCoordinates) return null;
    const position = cursor.positionFromClientCoordinates(event.clientX, event.clientY);
    if (!position || !Number.isSafeInteger(position.row) || !Number.isSafeInteger(position.column))
      return null;
    return { row: position.row, column: position.column };
  }

  async requestHover(context, position, { pointerTarget = null } = {}) {
    const { file, record } = context;
    const editVersion = file.editVersion;
    const token = ++this.hoverToken;
    this.hoverFile = file;
    this.hoverSource = pointerTarget ? "pointer" : "manual";
    let result = null;
    try {
      result = await this.api.hover({ path: record.path, position });
    } catch {
      return null;
    }
    const isCurrent = () => token === this.hoverToken &&
      this.editor.tabManager?.activeFile === file &&
      this.isRecordCurrent(file, record) && file.editVersion === editVersion &&
      (pointerTarget
        ? this.hoverPointer === pointerTarget && pointerTarget.filePath === file.path
        : this.getPosition(file).line === position.line &&
          this.getPosition(file).character === position.character);
    if (!isCurrent()) return null;
    if (!result?.success) {
      this.reportFailure(result, "Hover failed.");
      return null;
    }
    if (!result.hover?.contents) return null;
    const currentAnchor = pointerTarget
      ? {
        left: pointerTarget.clientX,
        right: pointerTarget.clientX,
        top: pointerTarget.clientY,
        bottom: pointerTarget.clientY,
      }
      : this.editor.cD?.getBoundingClientRect?.();
    this.renderHover(result.hover, currentAnchor, token);
    return result.hover;
  }

  renderHover(hover, anchorRect, token = this.hoverToken) {
    const content = document.createElement("div");
    content.className = "lsp-hover-content";
    content.textContent = String(hover.contents || "");
    this.hoverPopover.setContent(content);
    if (anchorRect) {
      this.hoverPopover.showAt(anchorRect.right, anchorRect.bottom, {
        align: "left",
        avoid: [this.signaturePopover?.element, this.completionWidget?.element],
      });
      this.schedulePopupReposition();
    }
    void this.upgradeHoverMarkdown(content, hover.contents, token);
  }

  async upgradeHoverMarkdown(container, markdown, token) {
    if (typeof ensureMarkdownBundle !== "function") return;
    try {
      if (!this.markdownLoadPromise) {
        this.markdownLoadPromise = ensureMarkdownBundle().catch(() => {
          this.markdownLoadPromise = null;
          return null;
        });
      }
      await this.markdownLoadPromise;
      if (token !== this.hoverToken || !this.hoverPopover.isVisible) return;
      if (typeof MarkdownRenderer === "undefined") return;
      if (!this.markdownRenderer) this.markdownRenderer = new MarkdownRenderer();
      this.markdownRenderer.render(String(markdown || ""), container, { mode: "strict" });
      this.hoverPopover.reposition();
    } catch {}
  }

  hideHover() {
    // Bumping the token cancels a hover request that is still in flight, so its
    // answer cannot reopen the popover after the caret left the symbol.
    this.hoverToken += 1;
    this.cancelAutoHover();
    clearTimeout(this.hoverCloseTimer);
    this.hoverCloseTimer = null;
    this.hoverPointer = null;
    this.hoverPointerInsidePopover = false;
    this.hoverFile = null;
    this.hoverSource = null;
    this.hoverPopover.hide();
  }

  hideTransientUi() {
    this.hideHover();
    this.hideSignatureHelp();
    this.invalidateCompletion();
  }

  hideSignatureHelp() {
    clearTimeout(this.signatureTimer);
    this.signatureTimer = null;
    this.signatureToken = (this.signatureToken || 0) + 1;
    this.signatureContext = null;
    this.signaturePopover?.hide?.();
  }

  handleEditorScroll() {
    // Pointer hover refers to the symbol under the stationary pointer. Scrolling
    // changes that symbol; caret-anchored widgets can keep their context and
    // follow the caret after the editor has updated its layout.
    this.hideHover();
    this.definitionPointer = null;
    this.updateDefinitionIndicator();
    this.schedulePopupReposition();
  }

  async signatureHelp() {
    const context = this.getActiveContext();
    if (!context) {
      this.hideSignatureHelp();
      return null;
    }
    const { file, record } = context;
    const position = this.getPosition(file);
    const editVersion = file.editVersion;
    const token = this.signatureToken = (this.signatureToken || 0) + 1;
    this.signatureContext = { file, record, editVersion, position, token };
    let result = null;
    try {
      result = await this.api.signatureHelp({ path: record.path, position });
    } catch (error) {
      if (token === this.signatureToken) {
        console.warn("[LSP] Signature help failed", error);
        this.hideSignatureHelp();
      }
      return null;
    }
    // A signature that arrives after the caret moved to another call, or after
    // the user switched file, describes a context that no longer exists.
    if (token !== this.signatureToken || this.editor.tabManager?.activeFile !== file ||
        !this.isRecordCurrent(file, record) || file.editVersion !== editVersion) return null;
    if (this.getPosition(file).line !== position.line ||
        this.getPosition(file).character !== position.character) return null;
    if (!result?.success) {
      this.reportFailure(result, "Signature help failed.");
      this.hideSignatureHelp();
      return null;
    }
    if (!result.help?.signatures?.length) {
      // The caret left the call: the popup must not linger over unrelated code.
      this.hideSignatureHelp();
      return null;
    }
    const content = this.renderSignatureContent(result.help);
    const anchor = this.editor.cD?.getBoundingClientRect?.();
    this.signaturePopover.setContent(content);
    if (anchor) {
      this.signaturePopover.showAt(anchor.right, anchor.bottom, {
        placement: "above",
        avoid: [this.hoverPopover?.element, this.completionWidget?.element],
      });
      this.schedulePopupReposition();
    }
    return result.help;
  }

  /**
   * Build the signature popup, marking the active parameter.
   *
   * The server says which signature and which parameter the caret is on. The
   * popup used to print every label as plain text, so a call with three
   * arguments looked the same on the first and on the second. The active
   * signature is the only one shown in full; the others stay listed so a
   * user can see there are overloads, and the active parameter is emphasised
   * inside the label.
   */
  renderSignatureContent(help) {
    const content = document.createElement("div");
    content.className = "lsp-signature-content";
    const signatures = help.signatures || [];
    const activeIndex = Math.min(
      Math.max(Number.isSafeInteger(help.activeSignature) ? help.activeSignature : 0, 0),
      Math.max(signatures.length - 1, 0),
    );
    signatures.forEach((signature, index) => {
      const line = document.createElement("div");
      line.className = "lsp-signature-line";
      line.classList.toggle("is-active", index === activeIndex);
      this.appendSignatureLabel(line, signature, index === activeIndex ? help.activeParameter : -1);
      content.appendChild(line);
      if (index !== activeIndex) return;
      if (signature.documentation) {
        const documentation = document.createElement("div");
        documentation.className = "lsp-signature-documentation";
        documentation.textContent = signature.documentation;
        content.appendChild(documentation);
      }
      const parameter = this.activeParameterInfo(signature, help.activeParameter);
      if (parameter?.documentation) {
        const documentation = document.createElement("div");
        documentation.className = "lsp-signature-parameter-documentation";
        documentation.textContent = parameter.documentation;
        content.appendChild(documentation);
      }
    });
    return content;
  }

  /** The parameter the caret is on, resolved from either label form. */
  activeParameterInfo(signature, activeParameter) {
    const parameters = signature?.parameters || [];
    if (!Number.isSafeInteger(activeParameter) || activeParameter < 0) return null;
    return parameters[activeParameter] || null;
  }

  /**
   * Write a signature label, emphasising the active parameter.
   *
   * A parameter label is either a string to find inside the signature label or
   * an [offset, length] pair into it, which is what most servers send. Both
   * forms are handled; an unreadable label leaves the signature plain rather
   * than guessing a range and highlighting the wrong text.
   */
  appendSignatureLabel(container, signature, activeParameter) {
    const label = String(signature?.label || "");
    const parameter = this.activeParameterInfo(signature, activeParameter);
    const span = this.parameterSpan(label, parameter?.label);
    if (!span) {
      container.textContent = label;
      return;
    }
    if (span.start > 0) container.appendChild(document.createTextNode(label.slice(0, span.start)));
    const emphasised = document.createElement("span");
    emphasised.className = "lsp-signature-parameter";
    emphasised.textContent = label.slice(span.start, span.start + span.length);
    container.appendChild(emphasised);
    if (span.start + span.length < label.length)
      container.appendChild(document.createTextNode(label.slice(span.start + span.length)));
  }

  /** Resolve a parameter label to an offset and a length inside the signature. */
  parameterSpan(label, parameterLabel) {
    if (Array.isArray(parameterLabel) && parameterLabel.length === 2) {
      const start = Number(parameterLabel[0]);
      const length = Number(parameterLabel[1]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length)) return null;
      if (start < 0 || length <= 0 || start + length > label.length) return null;
      return { start, length };
    }
    if (typeof parameterLabel === "string" && parameterLabel) {
      const start = label.indexOf(parameterLabel);
      if (start < 0) return null;
      return { start, length: parameterLabel.length };
    }
    return null;
  }

  async definition(position = null) {
    return this.navigateLocations("definition", "Go to Definition", { position });
  }
  async declaration() { return this.navigateLocations("declaration", "Go to Declaration"); }
  async implementation() { return this.navigateLocations("implementation", "Go to Implementation"); }
  async typeDefinition() { return this.navigateLocations("typeDefinition", "Go to Type Definition"); }

  async navigateLocations(method, title, { position = null } = {}) {
    const file = this.editor.tabManager?.activeFile;
    if (!file || !this.api || typeof this.api[method] !== "function") return null;
    const intent = {
      file,
      row: file.row,
      column: file.column,
      editVersion: file.editVersion,
    };
    const requestPosition = position && Number.isSafeInteger(position.line) &&
      Number.isSafeInteger(position.character) && position.line >= 0 && position.character >= 0
      ? { line: position.line, character: position.character }
      : this.getPosition(file);
    const token = ++this.navigationToken;
    let result = null;
    try {
      // Opening a tab and synchronizing its document are asynchronous. The
      // Quick Panel and Mod+Click can both be used during that window, so wait
      // for the existing sync queues before sending a request.
      await this.ensureDocument(file);
      await this.waitForPendingChanges(file);
      if (!this.isNavigationIntentCurrent(intent, requestPosition, token)) return null;
      let context = this.getActiveContext();
      if (!context) return null;
      if (!this.isRecordCurrent(file, context.record)) {
        await this.ensureDocument(file, { force: true });
        await this.waitForPendingChanges(file);
        if (!this.isNavigationIntentCurrent(intent, requestPosition, token)) return null;
        context = this.getActiveContext();
        if (!context || context.file !== file || !this.isRecordCurrent(file, context.record))
          return null;
      }
      const { record } = context;
      result = await this.api[method]({
        path: record.path,
        position: requestPosition,
      });
    } catch (error) {
      console.warn(`[LSP] ${method} failed`, error);
      this.notify(`${title} failed: ${error?.message || "The language server request could not be completed."}`, "error");
      return null;
    }
    const context = this.getActiveContext();
    if (!this.isNavigationIntentCurrent(intent, requestPosition, token) ||
        !context || !this.isRecordCurrent(file, context.record)) return null;
    if (!result?.success) {
      if (result?.code === "LSP_NO_PROVIDER")
        this.notify(result.error || `${title} is unavailable for this file.`, "warning");
      else this.reportFailure(result, `${title} failed.`);
      return null;
    }
    if (!Array.isArray(result.locations)) {
      this.notify(`${title} returned an invalid response.`, "error");
      return null;
    }
    const locations = result.locations.filter((location) =>
      location?.path && location.authorized !== false &&
      LspPositions.isValidRange(location.range));
    if (!locations.length) {
      this.notify("No result.", "info");
      return null;
    }
    if (locations.length === 1) {
      return await this.navigateTo(locations[0]) ? locations : null;
    }
    const opened = this.editor.quickPanel?.open({
      id: `lsp-${method}`,
      title,
      placeholder: "Select a location",
      items: locations.map((location, index) => ({
        id: `${method}:${index}`,
        label: this.formatLocationLabel(location),
        description: location.path,
        data: location,
      })),
      onAccept: (item) => {
        const location = item?.data || item;
        if (location?.path) void this.navigateTo(location);
      },
    });
    if (!opened) {
      this.notify(`${locations.length} destinations were found, but no location picker is available.`, "warning");
      return null;
    }
    return locations;
  }

  isNavigationIntentCurrent(intent, position, token) {
    if (!intent || token !== this.navigationToken ||
        this.editor.tabManager?.activeFile !== intent.file ||
        intent.file.row !== intent.row || intent.file.column !== intent.column ||
        intent.file.editVersion !== intent.editVersion) return false;
    const current = this.getPosition(intent.file);
    return current.line === position.line && current.character === position.character;
  }

  formatLocationLabel(location) {
    const root = this.editor.fileExplorer?.rootPath || "";
    const relative = location.path?.startsWith(root)
      ? location.path.slice(root.length).replace(/^[\\/]/, "")
      : location.path || location.uri;
    return `${relative}:${location.range.start.line + 1}:${location.range.start.character + 1}`;
  }

  async navigateTo(location) {
    if (!location?.path) {
      this.notify("This target is not a local file.", "error");
      return false;
    }
    if (location.authorized === false) {
      this.notify("This target is outside the workspace and cannot be opened.", "warning");
      return false;
    }
    let file = null;
    try {
      file = await this.editor.tabManager.openFileWithPath(location.path);
    } catch (error) {
      this.notify("Unable to open the target file.", "error");
      return false;
    }
    file = file || this.editor.tabManager.activeFile;
    if (!file || !this.isPathForFile(file, location.path)) {
      this.notify("Unable to open the target file.", "error");
      return false;
    }
    const row = Math.min(Math.max(location.range.start.line + 1, 1), file.lines.length);
    const column = Math.min(location.range.start.character, file.lines[row - 1]?.getText?.().length || 0);
    this.editor.selectController?.unSelectAll?.();
    // Opening a definition is a deliberate navigation, so it does take focus.
    this.editor.cursorController.setCursorPosition(row, column, {
      ensureVisible: true,
      focus: true,
    });
    this.editor.focusOutput?.();
    // The line view and bottom panel can still be reflowing; reassert the caret
    // once layout settles so it is visible without requiring another action.
    const revealCaret = () => {
      if (this.editor.tabManager?.activeFile !== file) return;
      this.editor.cursorController?.updateCaretPosition?.();
    };
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(revealCaret);
    else setTimeout(revealCaret, 0);
    return true;
  }

  isPathForFile(file, targetPath) {
    if (!file) return false;
    if (NCEPath.equals(file.path, targetPath)) return true;
    const record = this.documents.get(file.id);
    return NCEPath.equals(record?.path, targetPath);
  }

  async references() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const answerContext = this.captureAnswerContext(file);
    const token = ++this.referencesToken;
    const position = this.getPosition(file);
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "referencesToken", answerContext)) return null;
    let result;
    try {
      result = await this.api.references({ path: record.path, position, includeDeclaration: true });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "referencesToken", answerContext)) {
        this.reportRequestError("References", error, "References failed.");
      }
      return null;
    }
    if (!this.isAnswerCurrent(file, record, token, "referencesToken", answerContext)) return null;
    if (!result?.success) {
      this.reportFailure(result, "References failed.");
      return null;
    }
    const locations = (result.groups || [])
      .flatMap((group) => group.locations || [])
      .filter((location) => location?.path && location.authorized !== false);
    const unique = [];
    const seen = new Set();
    for (const location of locations) {
      const key = `${location.path}:${JSON.stringify(location.range)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(location);
    }
    if (!unique.length) {
      this.notify("No references found.", "info");
      return null;
    }
    if (unique.length === 1) {
      void this.navigateTo(unique[0]);
      return unique;
    }
    this.editor.quickPanel?.open({
      id: "lsp-references",
      title: `References (${unique.length})`,
      placeholder: "Select a reference",
      items: unique.map((location, index) => ({
        id: `reference:${index}`,
        label: this.formatLocationLabel(location),
        description: location.path,
        data: location,
      })),
      onAccept: (item) => {
        const location = item?.data || item;
        if (location?.path) void this.navigateTo(location);
      },
    });
    return unique;
  }

  async rename() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const answerContext = this.captureAnswerContext(file);
    const position = this.getPosition(file);
    const line = file.lines[file.row - 1]?.getText?.() || "";
    const word = LspPositions.wordRangeAt(line, file.column);
    const token = ++this.renameToken;
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) return null;
    let preparation = null;
    try {
      const prepared = await this.api.prepareRename({
        path: record.path,
        position,
      });
      if (!this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) return null;
      if (prepared?.success) preparation = prepared.preparation;
      else if (prepared?.code !== "LSP_NO_PROVIDER") {
        this.notify(prepared?.error || "Rename is unavailable here.", "error");
        return null;
      }
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) {
        this.reportRequestError("Prepare rename", error, "Rename is unavailable here.");
      }
      return null;
    }
    const value = await this.quickInput({
      id: "lsp-rename",
      title: "Rename Symbol",
      placeholder: preparation?.placeholder || "New name",
      value: word.text,
    });
    if (!this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) return null;
    if (!value || !value.trim() || value === word.text) return null;
    let result;
    try {
      result = await this.api.rename({ path: record.path, position, newName: value.trim() });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) {
        this.reportRequestError("Rename", error, "Rename failed.");
      }
      return null;
    }
    if (!this.isAnswerCurrent(file, record, token, "renameToken", answerContext)) return null;
    if (!result?.success) {
      this.reportFailure(result, "Rename failed.");
      return null;
    }
    if (result.edit && !(await this.applyWorkspaceEditSafely(result.edit, "Rename"))) return null;
    return result.edit;
  }

  quickInput({ id, title, placeholder, value }) {
    return new Promise((resolve) => {
      const quickPanel = this.editor.quickPanel;
      if (!quickPanel) {
        resolve("");
        return;
      }
      quickPanel.open({
        id,
        mode: "input",
        title,
        placeholder,
        value,
        onAccept: (input) => resolve(String(input ?? "")),
        onCancel: () => resolve(""),
      });
    });
  }

  getEditorSelection() {
    const selection = this.editor.selectController?.getLogicalSelection?.();
    if (!selection) return null;
    return {
      start: { row: selection.startRow, column: selection.startColumn },
      end: { row: selection.endRow, column: selection.endColumn },
    };
  }

  async codeActions() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const selection = this.getEditorSelection();
    const answerContext = this.captureAnswerContext(file, { position: true, selection: true });
    const token = ++this.codeActionsToken;
    const range = selection
      ? LspPositions.range(selection.start, selection.end)
      : (() => {
          const position = this.getPosition(file);
          return { start: position, end: position };
        })();
    // The diagnostics sent with a code action request must cover the whole
    // requested range, not just the caret's line. With a multi-line selection
    // the server was told about the diagnostics of one line while being asked
    // to act on several, so it could not offer the fixes for the rest of the
    // selection. Both sides are LSP ranges, so this is a line overlap test.
    const lineDiagnostics = (this.diagnosticsByPath.get(record.path) || [])
      .filter((diagnostic) =>
        diagnostic.range.end.line >= range.start.line &&
        diagnostic.range.start.line <= range.end.line)
      .map((diagnostic) => ({
        range: diagnostic.range,
        message: diagnostic.message,
        severity: diagnostic.severity,
        source: diagnostic.source,
        code: diagnostic.code,
      }));
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "codeActionsToken", answerContext)) return null;
    let result;
    try {
      result = await this.api.codeActions({ path: record.path, range, context: { diagnostics: lineDiagnostics } });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "codeActionsToken", answerContext)) {
        this.reportRequestError("Code actions", error, "Code actions failed.");
      }
      return null;
    }
    if (!this.isAnswerCurrent(file, record, token, "codeActionsToken", answerContext)) return null;
    if (!result?.success) {
      this.reportFailure(result, "Code actions failed.");
      return null;
    }
    const actions = result.actions || [];
    if (!actions.length) {
      this.notify("No code actions available.", "info");
      return null;
    }
    this.editor.quickPanel?.open({
      id: "lsp-code-actions",
      title: "Code Actions",
      placeholder: "Select a code action",
      items: actions.map((action) => ({
        id: action.id,
        label: action.title,
        description: action.source,
        detail: action.kind || "",
        data: action,
      })),
      onAccept: (item) => {
        const action = item?.data || item;
        if (action && this.isAnswerCurrent(file, record, token, "codeActionsToken", answerContext))
          void this.applyCodeAction(action, () =>
            this.isAnswerCurrent(file, record, token, "codeActionsToken", answerContext));
      },
    });
    return actions;
  }

  /**
   * Apply a code action, in the order the protocol specifies.
   *
   * An action can carry an edit, a command, or both. The edit is applied
   * first and the command runs after it, because a command that expects the
   * document to already hold the edit (organise imports, a refactor with a
   * follow-up step) would otherwise act on the old text. Returning after the
   * edit dropped the command entirely.
   */
  async applyCodeAction(action, isContextCurrent = () => true) {
    let resolved = action;
    // Resolve when the action carries data but no effect yet. A command alone
    // is not a reason to skip resolution: the server may still be holding the
    // edit behind codeAction/resolve.
    if (!resolved.edit && (resolved.command || resolved.data !== undefined)) {
      let result;
      try {
        result = await this.api.resolveCodeAction({ id: resolved.id });
      } catch (error) {
        this.reportRequestError("Resolve code action", error, "The code action could not be resolved.");
        return;
      }
      if (!isContextCurrent()) return;
      if (result?.success) resolved = result.action;
    }
    if (!isContextCurrent()) return;
    if (resolved.edit) {
      // A command that expects the document to already hold the edit must not
      // run when the edit did not land: it would act on the old text.
      if (!(await this.applyWorkspaceEditSafely(resolved.edit, "Code action"))) return;
    }
    if (!resolved.command) {
      if (resolved.edit) return;
      this.notify("This code action has no supported effect.", "warning");
      return;
    }
    let executed;
    try {
      executed = await this.api.executeCodeAction({ id: resolved.id });
    } catch (error) {
      this.reportRequestError("Execute code action", error, "The code action failed.");
      return;
    }
    if (!executed?.success) {
      this.reportFailure(executed, "The code action failed.");
      return;
    }
    // A command can produce a further edit; it lands after the first one.
    if (executed.edit) await this.applyWorkspaceEditSafely(executed.edit, "Code action");
  }

  async formatDocument() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const token = ++this.formatToken;
    const selection = this.getEditorSelection();
    const answerContext = this.captureAnswerContext(file, { position: !selection, selection: Boolean(selection) });
    const range = selection ? LspPositions.range(selection.start, selection.end) : undefined;
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "formatToken", answerContext)) return null;
    let result;
    try {
      result = await this.api.format({ path: record.path, ...(range ? { range } : {}) });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "formatToken", answerContext)) {
        this.reportRequestError("Formatting", error, "Formatting failed.");
      }
      return null;
    }
    // The edit was computed for text that no longer exists: applying it would
    // reformat the wrong span.
    if (!this.isAnswerCurrent(file, record, token, "formatToken", answerContext)) return null;
    if (!result?.success) {
      this.reportFailure(result, "Formatting failed.");
      return null;
    }
    if (!result.edit) {
      this.notify("The document is already formatted.", "info");
      return null;
    }
    if (!(await this.applyWorkspaceEditSafely(result.edit, "Formatting"))) return null;
    return result.edit;
  }

  async documentSymbols() {
    const context = this.getActiveContext();
    if (!context) return null;
    const { file, record } = context;
    const token = ++this.symbolsToken;
    const answerContext = this.captureAnswerContext(file, { position: false });
    await this.waitForPendingChanges(file);
    if (!this.isAnswerCurrent(file, record, token, "symbolsToken", answerContext)) return null;
    let result;
    try {
      result = await this.api.documentSymbols({ path: record.path });
    } catch (error) {
      if (this.isAnswerCurrent(file, record, token, "symbolsToken", answerContext)) {
        this.reportRequestError("Document symbols", error, "Symbols failed.");
      }
      return null;
    }
    if (!this.isAnswerCurrent(file, record, token, "symbolsToken", answerContext)) return null;
    if (!result?.success) {
      this.reportFailure(result, "Symbols failed.");
      return null;
    }
    const symbols = result.symbols || [];
    if (!symbols.length) {
      this.notify("No symbols found.", "info");
      return null;
    }
    this.editor.quickPanel?.open({
      id: "lsp-document-symbols",
      title: "Go to Symbol",
      placeholder: "Select a symbol",
      items: symbols.map((symbol, index) => ({
        id: `symbol:${index}`,
        label: symbol.name,
        description: symbol.detail || "",
        data: symbol,
      })),
      onAccept: (item) => {
        const symbol = item?.data || item;
        if (symbol?.selectionRange && this.isAnswerCurrent(file, record, token, "symbolsToken", answerContext)) {
          void this.navigateTo({
            path: context.record.path,
            range: symbol.selectionRange,
            authorized: true,
          });
        }
      },
    });
    return symbols;
  }

  async requestFoldingRanges(file) {
    if (!file || !this.api || this.disposed || file.isDiffView || file.largeFileMode)
      return null;
    const token = (this.foldingRequestTokens.get(file.id) || 0) + 1;
    this.foldingRequestTokens.set(file.id, token);
    let record = this.documents.get(file.id);
    if (!record) {
      await this.ensureDocument(file);
      record = this.documents.get(file.id);
    }
    if (!this.isRecordCurrent(file, record)) return null;
    await this.waitForPendingChanges(file);
    if (this.foldingRequestTokens.get(file.id) !== token ||
        !this.isRecordCurrent(file, record)) return null;
    const editVersion = file.editVersion;
    const version = record.lastVersion;
    let result;
    try {
      result = await this.api.foldingRanges({ path: record.path, version });
    } catch {
      return null;
    }
    if (this.foldingRequestTokens.get(file.id) !== token ||
        file.editVersion !== editVersion || !this.isRecordCurrent(file, record) ||
        !result?.success || result.version !== version || !Array.isArray(result.ranges))
      return null;
    return { ranges: result.ranges, version };
  }

  async workspaceSymbols() {
    const context = this.getActiveContext();
    if (!context) return null;
    const query = await this.quickInput({
      id: "lsp-workspace-symbols-query",
      title: "Workspace Symbols",
      placeholder: "Search symbols",
      value: "",
    });
    if (query === null || query === undefined) return null;
    let result;
    try {
      result = await this.api.workspaceSymbols({ path: context.record.path, query });
    } catch (error) {
      this.reportRequestError("Workspace symbols", error, "Workspace symbols failed.");
      return null;
    }
    if (!result?.success) {
      this.reportFailure(result, "Workspace symbols failed.");
      return null;
    }
    const symbols = (result.symbols || []).filter((symbol) => symbol?.location?.path);
    if (!symbols.length) {
      this.notify("No workspace symbols found.", "info");
      return null;
    }
    this.editor.quickPanel?.open({
      id: "lsp-workspace-symbols",
      title: "Workspace Symbols",
      placeholder: "Select a symbol",
      items: symbols.map((symbol, index) => ({
        id: `workspace-symbol:${index}`,
        label: symbol.name,
        description: symbol.location.path,
        detail: symbol.containerName || symbol.source || "",
        data: symbol,
      })),
      onAccept: (item) => {
        const symbol = item?.data || item;
        if (symbol?.location?.path) void this.navigateTo(symbol.location);
      },
    });
    return symbols;
  }

  showProblems() {
    return this.editor.bottomPanelManager?.openPanel?.("problems") || false;
  }

  applyWorkspaceEdit(edit) {
    const run = this.editQueue
      .catch(() => false)
      .then(() => this.applyWorkspaceEditNow(edit));
    this.editQueue = run.catch(() => false);
    return run;
  }

  async applyWorkspaceEditSafely(edit, feature) {
    try {
      return await this.applyWorkspaceEdit(edit);
    } catch (error) {
      this.reportRequestError(`${feature} edit`, error, `${feature} edit could not be applied.`);
      return false;
    }
  }

  async handleApplyEditRequest(payload) {
    if (!payload || typeof payload.id !== "string") return;
    let applied = false;
    let failureReason = "The editor rejected the workspace edit.";
    try {
      applied = await this.applyWorkspaceEdit(payload.edit);
    } catch (error) {
      failureReason = String(error && error.message || error);
    }
    try {
      await this.api.applyEditResult({
        id: payload.id,
        applied,
        ...(applied ? {} : { failureReason }),
      });
    } catch {}
  }

  async applyResourceOperations(edit) {
    const resources = Array.isArray(edit?.resources) ? edit.resources : [];
    for (const resource of resources) {
      if (!resource || typeof resource.path !== "string") return false;
      if (resource.kind === "create") {
        const result = await this.editor.api.createFile(
          NCEPath.dirname(resource.path),
          NCEPath.basename(resource.path),
          "",
          resource.options?.overwrite === true,
        );
        if (!result?.success) {
          if (resource.options?.ignoreIfExists === true &&
              result?.code === "FILE_ALREADY_EXISTS") continue;
          this.notify(result?.error || "The language server could not create a file.", "error");
          return false;
        }
        continue;
      }
      if (resource.kind === "rename") {
        if (typeof resource.oldPath !== "string") return false;
        const result = await this.editor.api.renameEntry(resource.oldPath, resource.path);
        if (!result?.success) {
          if (resource.options?.ignoreIfExists === true &&
              result?.code === "TARGET_EXISTS") continue;
          this.notify(result?.error || "The language server could not rename a file.", "error");
          return false;
        }
        await this.editor.tabManager?.updateFilePath?.(resource.oldPath, resource.path);
        continue;
      }
      if (resource.kind === "delete") {
        const result = await this.editor.api.moveToTrash(resource.path);
        if (!result?.success) {
          this.notify(result?.error || "The language server could not delete a file.", "error");
          return false;
        }
        this.editor.tabManager?.markFileAsDeleted?.(resource.path);
        continue;
      }
      return false;
    }
    return true;
  }

  async applyWorkspaceEditNow(edit) {
    const files = Array.isArray(edit?.files) ? edit.files : [];
    const resources = Array.isArray(edit?.resources) ? edit.resources : [];
    if (!files.length && !resources.length) return false;
    const originalActive = this.editor.tabManager?.activeFile || null;
    try {
      if (!(await this.applyResourceOperations(edit))) return false;
      for (const fileEdit of files) {
        if (!fileEdit || !Array.isArray(fileEdit.edits) || !fileEdit.edits.length) continue;
        let file = this.findOpenFileForEdit(fileEdit.path);
        if (!file) {
          file = await this.editor.tabManager.openFileWithPath(fileEdit.path);
        }
        if (!file) {
          this.notify(`Unable to open ${fileEdit.path} for editing.`, "error");
          return false;
        }
        if (this.editor.tabManager.activeFile !== file) await this.editor.tabManager.setFocusTab(file);
        if (this.editor.tabManager.activeFile !== file) {
          this.notify(`Unable to focus ${fileEdit.path} for editing.`, "error");
          return false;
        }
        await this.editor.fileLoader?.waitForFileLoaded?.(file);
        const edits = [...fileEdit.edits].sort((left, right) =>
          right.range.start.line - left.range.start.line ||
          right.range.start.character - left.range.start.character);
        for (const change of edits) {
          const range = LspPositions.editorRange(change.range, file.lines.length);
          if (!range) continue;
          const startLine = file.lines[range.start.row - 1]?.getText?.() || "";
          const endLine = file.lines[range.end.row - 1]?.getText?.() || "";
          range.start.column = Math.min(range.start.column, startLine.length);
          range.end.column = Math.min(range.end.column, endLine.length);
          if (this.rangeText(file, range) === (change.newText ?? "").replace(/\r\n/g, "\n")) continue;
          const applied = this.editor.writerController.applyRangeEdit(
            range.start,
            range.end,
            change.newText ?? "",
            { source: "lsp.edit", ensureVisible: false },
          );
          if (!applied) {
            this.notify("A language server edit could not be applied.", "error");
            return false;
          }
        }
      }
      if (originalActive && this.editor.tabManager.tabs.includes(originalActive) &&
          this.editor.tabManager.activeFile !== originalActive) {
        await this.editor.tabManager.setFocusTab(originalActive);
      }
      return true;
    } catch (error) {
      console.warn("[LSP] Workspace edit failed", error);
      this.notify("A language server edit could not be applied.", "error");
      return false;
    }
  }

  rangeText(file, range) {
    const lines = file.lines
      .slice(range.start.row - 1, range.end.row)
      .map((line) => line?.getText?.() ?? "");
    if (lines.length === 1)
      return lines[0].slice(range.start.column, range.end.column);
    lines[0] = lines[0].slice(range.start.column);
    lines[lines.length - 1] = lines[lines.length - 1].slice(0, range.end.column);
    return lines.join("\n");
  }

  findOpenFileForEdit(path) {
    if (!path) return null;
    for (const file of this.editor.tabManager?.files || []) {
      if (!file?.path) continue;
      if (file.path === path) return file;
      const record = this.documents.get(file.id);
      if (record?.path === path) return file;
    }
    return null;
  }

  /**
   * Report a failed request, or stay quiet when the failure is not one.
   *
   * The codes now say what actually happened, so the renderer can stop
   * guessing from the message. A cancelled request and a missing capability are
   * answers, not errors: the user moved on, or the server never claimed the
   * feature. Everything else is worth interrupting for, and a broken pipe is
   * worth saying differently because it means the session is gone.
   */
  reportFailure(result, fallback) {
    if (!result || result.success) return false;
    const code = result.code;
    if (code === "LSP_CANCELLED" || code === "LSP_NO_PROVIDER" ||
        code === "LSP_UNSUPPORTED_LANGUAGE" || code === "LSP_STALE_DOCUMENT")
      return false;
    if (code === "LSP_COMMUNICATION_ERROR") {
      this.notify(result.error || "The language server stopped responding.", "error");
      void this.refreshStatus();
      return true;
    }
    this.notify(result.error || fallback || "The language server request failed.", "error");
    return true;
  }

  reportRequestError(feature, error, fallback) {
    console.warn(`[LSP] ${feature} failed`, error);
    this.reportFailure({
      success: false,
      code: "LSP_COMMUNICATION_ERROR",
      error: error?.message,
    }, fallback);
  }

  notify(message, level = "info") {
    if (!message || typeof document === "undefined" || !this.editor.mainSection) return;
    const notice = document.createElement("div");
    notice.className = `lsp-notice lsp-notice-${level}`;
    notice.setAttribute("role", "status");
    notice.textContent = message;
    this.editor.mainSection.appendChild(notice);
    const remove = () => notice.remove();
    setTimeout(remove, level === "error" ? 6000 : 3500);
  }
}
