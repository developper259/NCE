function formatAgentWorkDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor((Number(milliseconds) || 0) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
  return `${remainder}s`;
}

class AgentSidebar extends Sidebar {
  static MESSAGE_WINDOW_SIZE = 80;
  static MESSAGE_WINDOW_CHUNK_SIZE = 40;
  static MESSAGE_WINDOW_MAX_SIZE = 160;

  constructor(editor) {
    super("agent", "Agent", "fi fi-rr-sparkles", "right", editor);

    this.container = null;
    this.sessionListView = null;
    this.conversationViewElement = null;
    this.conversationTitleElement = null;
    this.conversationMenuButton = null;
    this.navigationView = "list";
    this.navigationRequestId = 0;
    this.sessionListLoading = false;
    this.sessionListError = null;
    this.sessionSummaries = [];
    this.maxCachedConversationHistories = 8;
    this.messagesViewport = null;
    this.messagesElement = null;
    this.messagesScroller = null;
    this.messageWindowStates = new Map();
    this.conversationMessageIndexes = new WeakMap();
    this.messageWindowControls = null;
    this.renderedMessageSessionId = null;
    this.messagesScrollHandler = null;
    this.pendingScrollTop = 0;
    this.scrollToBottomAfterRestore = false;
    this.scrollBottomFrame = null;
    this.pendingAnimationFrames = new Set();
    this.focusInputGeneration = 0;
    this.focusOwnershipGeneration = 0;
    this.changesElement = null;
    this.inputElement = null;
    this.inputWrapperElement = null;
    this.sendButton = null;
    this.sessionInfoButton = null;
    this.sessionInfoPopover = null;
    this.sessionInfoOpen = false;
    this.reasoningControl = null;
    this.reasoningCountButton = null;
    this.reasoningPopover = null;
    this.reasoningList = null;
    this.reasoningCopyButton = null;
    this.reasoningPanelOpen = false;
    this.reasoningCopyTimer = null;
    this.markdownRenderer = null;
    this.messageElements = new WeakMap();
    this.activityElements = new WeakMap();
    this.activityItems = new Map();
    this.activityItemElements = new Map();
    this.pendingActivityItems = new Map();
    this.deferredReadItems = new Map();
    this.workLogElements = new WeakMap();
    this.agentWorkTicker = null;
    this.agentWorkTickerSessionId = null;
    this._activityItemCounter = 0;
    this.approvalUnsubscribe = null;
    this.openApprovalMenu = null;
    this.approvalMenuClickHandler = null;
    this.reasoningOutsideClickHandler = null;
    this.globalListeners = new Map();
    this.globalListenersActive = false;
    this.apiKeys = new Map();
    this.agent = null;
    this._agentInitialized = false;
    this.currentAgentId = AgentAI.defaultAgent || "coder";
    const resolvedConfig = AgentAI.resolve(this.currentAgentId);
    this.currentProviderId = resolvedConfig.provider.id;
    this.currentModel = resolvedConfig.model;

    this.sessions = [];
    this.activeSessionId = null;
    this._sessionCounter = 0;
    this.conversationPersistenceReady = false;
    this.conversationPersistenceAvailable = false;
    this.conversationLoadError = null;
    this.conversationLoadRetrying = false;
    this.stateCardSequence = 0;
    this.thinkingStateRow = null;
    this.conversationSaveTimers = new Map();
    this.conversationSaveQueues = new Map();
    this.conversationPersistencePromise = Promise.resolve();
    this.apiKeyLoadPromise = Promise.resolve();
  }

  registerGlobalListener(key, target, type, handler, options) {
    this.removeGlobalListener(key, true);
    if (!target?.addEventListener || typeof handler !== "function") return false;
    const entry = {
      target,
      type,
      handler,
      options,
      attached: this.globalListenersActive,
    };
    if (entry.attached) target.addEventListener(type, handler, options);
    this.globalListeners.set(key, entry);
    return true;
  }

  removeGlobalListener(key, forget = false) {
    const entry = this.globalListeners?.get(key);
    if (!entry) return false;
    if (entry.attached) {
      entry.target.removeEventListener(entry.type, entry.handler, entry.options);
      entry.attached = false;
    }
    if (forget) this.globalListeners.delete(key);
    return true;
  }

  activateGlobalListeners() {
    this.globalListenersActive = true;
    for (const entry of this.globalListeners?.values() || []) {
      if (entry.attached) continue;
      entry.target.addEventListener(entry.type, entry.handler, entry.options);
      entry.attached = true;
    }
  }

  scheduleSidebarAnimationFrame(callback) {
    if (typeof requestAnimationFrame !== "function") return null;
    if (!this.pendingAnimationFrames) this.pendingAnimationFrames = new Set();
    let frameId = null;
    let completedSynchronously = false;
    frameId = requestAnimationFrame(() => {
      completedSynchronously = true;
      this.pendingAnimationFrames?.delete(frameId);
      callback();
    });
    if (completedSynchronously) return null;
    this.pendingAnimationFrames.add(frameId);
    return frameId;
  }

  cancelSidebarAnimationFrame(frameId) {
    if (frameId === null || frameId === undefined) return false;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
    this.pendingAnimationFrames?.delete(frameId);
    return true;
  }

  cancelPendingSidebarAnimationFrames() {
    this.focusInputGeneration = (this.focusInputGeneration || 0) + 1;
    for (const frameId of this.pendingAnimationFrames || []) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
    }
    this.pendingAnimationFrames?.clear();
    this.scrollBottomFrame = null;
  }

  removeGlobalListeners({ forget = false } = {}) {
    this.globalListenersActive = false;
    for (const key of this.globalListeners?.keys() || [])
      this.removeGlobalListener(key, forget);
    if (forget) this.globalListeners?.clear();
  }

  ensureInitialized() {
    if (this._agentInitialized) return this.agent;
    this._agentInitialized = true;

    this.markdownRenderer = new MarkdownRenderer({
      throttleMs: 50,
      getHighlightController: () => this.editor.highlightController,
    });
    this.approvalUnsubscribe =
      this.editor.api?.onAgentApprovalRequested?.((request) => {
        this.handleApprovalRequested(request);
      }) || null;
    this.approvalMenuClickHandler = () => {
      this.openApprovalMenu?.classList.add("hidden");
      this.openApprovalMenu = null;
    };
    this.registerGlobalListener(
      "approval-menu-outside-click",
      document,
      "click",
      this.approvalMenuClickHandler,
    );
    this.reasoningOutsideClickHandler = (event) => {
      if (!this.reasoningPanelOpen || this.reasoningControl?.contains(event.target)) return;
      this.reasoningPanelOpen = false;
      this.updateReasoningControl();
    };
    this.registerGlobalListener(
      "reasoning-outside-click",
      document,
      "click",
      this.reasoningOutsideClickHandler,
    );

    this.agent = this.editor.ensureAgent();
    this.editor.contextMenuManager?.setMenu("agent-message", buildAgentMessageContextMenu(this));
    this.editor.contextMenuManager?.setMenu("agent-session", buildAgentConversationContextMenu(this));
    this.editor.contextMenuManager?.setMenu("agent-conversation", buildAgentConversationContextMenu(this, {
      includeOpen: false,
      conversation: true,
    }));
    this.manualContextManager = new ManualContextManager(this);
    this.manualContextManager.handleWorkspaceChanged(
      this.editor.fileExplorer?.rootPath || null,
    );
    this.agent.setContextProvider(async () => {
      const runSession = this.getSession(this.agent.currentSessionId);
      if (!runSession) return {};
      if (!runSession.manualContextSnapshot) {
        const descriptors = this.manualContextManager.takeItems(runSession);
        const message = runSession.pendingManualContextMessage;
        runSession.pendingManualContextMessage = null;
        if (message && descriptors.length) {
          message.manualContextItems = descriptors.map((item) => ({
            type: item.type,
            absolutePath: item.absolutePath,
            relativePath: item.relativePath || null,
            workspaceRoot: item.workspaceRoot || null,
            label: item.type === "folder" ? item.relativePath
              : item.type === "selection" ? `${item.label}${item.range ? `:${item.range.startLine}–${item.range.endLine}` : ""}`
                : item.label,
            title: item.type === "file" ? item.relativePath || item.label
              : item.type === "folder" ? item.relativePath
                : `${item.relativePath || item.label}${item.range ? ` lines ${item.range.startLine}–${item.range.endLine}` : ""}`,
          }));
          this.scheduleConversationSave(runSession);
          if (runSession.id === this.activeSessionId) this.refresh();
        }
        if (runSession.id === this.activeSessionId) this.renderManualContext();
        const contextLabels = descriptors
          .map((item) => item.relativePath || item.label)
          .filter(Boolean)
          .slice(0, 8);
        try {
          let workspaceVersion;
          let snapshot;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            workspaceVersion = this.manualContextManager.workspaceVersion;
            snapshot = await this.manualContextManager.resolveSessionContext(runSession, descriptors);
            if (workspaceVersion === this.manualContextManager.workspaceVersion) break;
          }
          const workspaceChanged = workspaceVersion !== this.manualContextManager.workspaceVersion;
          runSession.manualContextSnapshot = workspaceChanged
            ? { source: "user-selected", budgetTokens: 0, items: [],
              instruction: "Manual context unavailable because the workspace changed." }
            : snapshot;
          if (workspaceChanged && message) {
            message.contextWarning = { reason: "WORKSPACE_CHANGED", labels: contextLabels };
            this.scheduleConversationSave(runSession);
            if (runSession.id === this.activeSessionId) this.refresh();
          }
        } catch (_error) {
          runSession.manualContextSnapshot = { source: "user-selected", budgetTokens: 0,
            items: [], instruction: "Manual context could not be resolved; use project tools if needed." };
          if (message) {
            message.contextWarning = { reason: "CONTEXT_RESOLVE_FAILED", labels: contextLabels };
            this.scheduleConversationSave(runSession);
            if (runSession.id === this.activeSessionId) this.refresh();
          }
        }
      }
      return { manualContext: runSession.manualContextSnapshot };
    });
    this.agent.setCallbacks({
      onToken: (markdown, context) => {
        this.handleAgentToken(markdown, context);
      },
      onReasoning: (reasoning, context) => {
        this.handleAgentReasoning(reasoning, context);
      },
      onToolStart: (toolName, args, context) => {
        this.handleToolStart(toolName, args, context);
      },
      onToolEnd: (toolName, result, context, fullResult) => {
        this.handleToolEnd(toolName, result, context, fullResult);
      },
      onModelStatus: (event, context) => {
        this.handleModelStatus(event, context);
      },
      onAuthenticationRequired: (classification, context) => {
        return this.replaceInvalidApiKey(classification, context);
      },
      onFinish: (_result, context) => {
        this.finishActivityGroup(context);
      },
      onError: (_error, context) => {
        this.finishActivityGroup(context, "error");
      },
      onSessionInfoUpdated: (event) => {
        this.handleSessionInfoUpdated(event);
      },
    });

    this.agent.setModelConfigResolver((agentId, providerId, modelId) => {
      const resolved = AgentAI.resolve(agentId, providerId, modelId);
      return {
        ...resolved,
        provider: this.providerWithApiKeyState(resolved.provider),
      };
    });

    this.applyAgentConfiguration();
    this.conversationPersistencePromise = this.initializeConversationPersistence();
    this.apiKeyLoadPromise = this.loadStoredApiKeys().catch((error) => {
      console.error("Failed to restore Agent API keys:", error);
    });
    return this.agent;
  }

  providerWithApiKeyState(provider) {
    if (!provider || typeof provider !== "object") return provider;
    return {
      ...provider,
      apiKey: null,
      apiKeyConfigured: Boolean(this.apiKeys.get(provider.id)),
    };
  }

  applyAgentConfiguration() {
    if (!this.agent) return false;
    const provider = AgentAI.getProvider(this.currentProviderId);
    if (!provider) return false;
    const resolved = AgentAI.resolve(
      this.currentAgentId,
      this.currentProviderId,
      this.currentModel || provider.defaultModel,
    );
    this.agent.setProvider(this.providerWithApiKeyState(resolved.provider));
    this.agent.setModel(resolved.model || this.currentModel || provider.defaultModel);
    this.agent.setConfig(resolved);
    this.agent.setSystemPrompt(resolved.systemPrompt);
    return true;
  }

  async loadStoredApiKeys() {
    if (typeof this.editor.api?.hasAgentApiKey !== "function") return;
    for (const provider of AgentAI.getProviders()) {
      const configured = await this.editor.api.hasAgentApiKey(provider.id);
      if (configured) this.apiKeys.set(provider.id, true);
      else this.apiKeys.delete(provider.id);
    }
    this.applyAgentConfiguration();
    this.refreshModelSelector?.();
  }

  async initializeConversationPersistence() {
    this.sessionListLoading = true;
    this.renderSessionList();
    const available = await this.loadConversationStore();
    this.conversationPersistenceReady = true;
    if (available) void this.persistLocalSessions();
  }

  async loadConversationStore() {
    const previousActiveId = this.activeSessionId;
    try {
      const loaded = typeof this.editor.api?.listAgentConversations === "function"
        ? await this.editor.api.listAgentConversations()
        : await this.editor.api?.loadAgentConversations?.();
      const status = loaded?.status || {};
      if (status.available !== true) {
        this.conversationPersistenceAvailable = false;
        this.conversationLoadError = { reason: status.reason || "STORE_ERROR" };
        this.sessionListError = this.conversationLoadError;
        this.sessionListLoading = false;
        this.renderSessionList();
        return false;
      }
      this.conversationPersistenceAvailable = true;
      this.conversationLoadError = null;
      this.sessionListError = null;
      if (Array.isArray(loaded.summaries)) {
        this.mergeLoadedSummaries(loaded.summaries);
      }
      if (Array.isArray(loaded.sessions) && loaded.sessions.length) {
        const restored = loaded.sessions
          .map((snapshot) => this.rehydratePersistedSession(snapshot))
          .filter(Boolean);
        if (restored.length) {
          const current = new Map(this.sessions.map((session) => [session.id, session]));
          for (const session of restored) {
            session.persisted = true;
            current.set(session.id, current.get(session.id) || session);
            this.upsertSessionSummary(session);
          }
          this.sessions = [...current.values()];
        }
      }
      const availableIds = new Set(this.sessionSummaries.map((entry) => entry.id));
      if (Array.isArray(loaded.sessionIds)) {
        for (const id of loaded.sessionIds) {
          if (typeof id !== "string" || availableIds.has(id)) continue;
          this.sessionSummaries.push({
            id,
            title: "New session",
            createdAt: Date.now(),
            lastActivityAt: Date.now(),
            messageCount: 0,
            preview: "",
            hasError: false,
            persisted: true,
          });
          availableIds.add(id);
        }
      }
      const requestedId = typeof loaded.activeSessionId === "string"
        ? loaded.activeSessionId : null;
      const currentActiveId = this.activeSessionId;
      const isAvailableSession = (id) => {
        if (!id) return false;
        if (availableIds.has(id)) return true;
        const session = this.getSession(id);
        return Boolean(session && !session.deleted && !session.deleting);
      };
      this.activeSessionId = [currentActiveId, previousActiveId, requestedId]
        .find(isAvailableSession) || null;
      this.sessionListLoading = false;
      this.refresh();
      return true;
    } catch (_error) {
      this.conversationPersistenceAvailable = false;
      this.conversationLoadError = { reason: "STORE_ERROR" };
      this.sessionListError = this.conversationLoadError;
      this.sessionListLoading = false;
      this.renderSessionList();
      console.warn("[NCE Agent Conversations] Restore failed", { code: "STORE_ERROR" });
      return false;
    }
  }

  /**
   * Applies the persisted summaries without dropping work created while the
   * store was loading.
   *
   * The load is asynchronous, so a session can be created (or a draft typed)
   * between the request and its answer. Replacing `sessionSummaries` wholesale
   * left such a session in `this.sessions` but out of the list, and
   * `openSession()` looks the summary up first, so reopening it returned false
   * and the caller waited forever. The merge keeps every local summary and only
   * lets the store fill in what is not already known.
   */
  mergeLoadedSummaries(summaries) {
    if (!Array.isArray(summaries)) return false;
    const merged = new Map();
    for (const entry of summaries) {
      if (!entry || typeof entry.id !== "string") continue;
      merged.set(entry.id, {
        id: entry.id,
        title: typeof entry.title === "string" && entry.title ? entry.title : "New session",
        createdAt: Number(entry.createdAt) || Date.now(),
        lastActivityAt: Number(entry.lastActivityAt) || Number(entry.createdAt) || Date.now(),
        messageCount: Number(entry.messageCount) || 0,
        preview: typeof entry.preview === "string" ? entry.preview : "",
        hasError: entry.hasError === true,
        persisted: true,
      });
    }
    // Local summaries win: they are the most recent state of this process.
    // Sessions deleted here are gone from both lists, so they cannot come back.
    for (const entry of this.sessionSummaries) {
      if (!entry?.id) continue;
      const stored = merged.get(entry.id);
      merged.set(entry.id, stored ? { ...stored, ...entry } : { ...entry });
    }
    for (const session of this.sessions) {
      if (!session?.id || session.deleted || session.deleting) continue;
      if (!merged.has(session.id)) merged.set(session.id, this.summaryForSessionObject(session));
    }
    this.sessionSummaries = [...merged.values()];
    return true;
  }

  async retryConversationLoad() {
    if (this.conversationLoadRetrying) return false;
    this.conversationLoadRetrying = true;
    this.refresh();
    try {
      this.sessionListLoading = true;
      this.sessionListError = null;
      this.renderSessionList();
      const available = await this.loadConversationStore();
      if (available) void this.persistLocalSessions();
      return available;
    } finally {
      this.conversationLoadRetrying = false;
      this.sessionListLoading = false;
      this.refresh();
    }
  }

  notifyUser(options) {
    const manager = this.editor?.notificationManager;
    if (!manager || typeof manager.notify !== "function") return null;
    return manager.notify({ source: "Agent", ...options });
  }

  async persistLocalSessions() {
    if (!this.conversationPersistenceReady || !this.conversationPersistenceAvailable ||
        typeof this.editor.api?.saveAgentConversation !== "function") return;
    const localSessions = this.sessions.filter((session) =>
      session && session.persisted !== true && !session.deleted && !session.deleting &&
      session.historyLoaded !== false &&
      ((session.messages || []).length > 0 || (session.manualContext || []).length > 0 ||
        (session.queue || []).length > 0 || (session.changes || []).length > 0 ||
        (session.title && session.title !== "New session")),
    );
    for (const session of localSessions) this.scheduleConversationSave(session, true);
    const pending = localSessions
      .map((session) => this.conversationSaveQueues?.get?.(session.id))
      .filter(Boolean);
    await Promise.allSettled(pending);
  }

  isAgentSidebarVisible(session = null) {
    if (!this.isOpen) return false;
    if (this.editor?.sidebarManager?.rightActiveMenu !== this) return false;
    if (this.editor?.windowActive === false) return false;
    if (this.navigationView !== "conversation") return false;
    return !session || session.id === this.activeSessionId;
  }

  openFromNotification() {
    this.editor?.sidebarManager?.openMenu?.("agent");
  }

  notifyApprovalNeeded(item, session) {
    if (this.isAgentSidebarVisible(session)) return null;
    return this.notifyUser({
      type: "warning",
      title: "Agent needs your approval",
      message: item?.detail || item?.title || "The agent is waiting for permission.",
      actions: [{ label: "Open Agent", action: () => this.openFromNotification() }],
    });
  }

  notifyRunFailure(session, message) {
    if (this.isAgentSidebarVisible(session)) return null;
    const actions = [{ label: "Open Agent", action: () => this.openFromNotification() }];
    if (this.canRetryFailedRun(session, message)) {
      actions.unshift({
        label: "Retry",
        action: () => { void this.retryFailedMessage(session, message); },
      });
    }
    return this.notifyUser({
      type: "error",
      title: "Agent run failed",
      message: message?.content || "The request to the model failed.",
      actions,
    });
  }

  notifyConversationSaveFailure() {
    return this.notifyUser({
      type: "warning",
      title: "Agent conversation not saved",
      message: "Recent changes may not survive an application restart.",
    });
  }

  rehydratePersistedSession(snapshot) {
    if (!snapshot || typeof snapshot.id !== "string" || !Array.isArray(snapshot.messages)) return null;
    const messages = snapshot.messages.map((message) => ({
      ...message,
      streaming: false,
      ...(Array.isArray(message?.manualContextItems)
        ? { manualContextItems: this.sanitizeManualContextItems(message.manualContextItems) }
        : {}),
    }));
    const segments = messages.filter((message) =>
      message?.role === "activity" || message?.type === "activity" ||
      message?.type === "reasoning" || message?.type === "assistant",
    );
    return {
      id: snapshot.id,
      title: typeof snapshot.title === "string" ? snapshot.title : "New chat",
      createdAt: Number.isFinite(snapshot.createdAt) ? snapshot.createdAt : Date.now(),
      updatedAt: Number.isFinite(snapshot.updatedAt) ? snapshot.updatedAt : Date.now(),
      lastActivityAt: Number.isFinite(snapshot.lastActivityAt)
        ? snapshot.lastActivityAt
        : Number.isFinite(snapshot.updatedAt) ? snapshot.updatedAt : Date.now(),
      messages,
      draft: "",
      manualContext: [],
      manualContextSnapshot: null,
      isGenerating: false,
      runId: null,
      abortController: null,
      pendingTimeout: null,
      streamingMessage: null,
      queue: [],
      segments,
      currentSegment: null,
      changes: [],
      changesExpanded: true,
      usage: {
        runs: 0, userMessages: 0, modelRequests: 0, actualPromptTokens: 0,
        estimatedPromptTokens: 0, completedRuns: 0, cancelledRuns: 0,
        failedRuns: 0, ...(snapshot.usage || {}), requestKeys: new Set(),
      },
      persisted: true,
      deleted: false,
      historyLoaded: true,
      lastViewedAt: Date.now(),
    };
  }

  serializeSessionForPersistence(session) {
    if (!session || session.historyLoaded === false) return null;
    session.updatedAt = Math.max(Date.now(), (Number(session.updatedAt) || 0) + 1);
    return {
      version: 1,
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      lastActivityAt: Number(session.lastActivityAt) || Number(session.updatedAt) || Date.now(),
      messages: (session.messages || []).map((message) => {
        if (!message || typeof message !== "object") return null;
        const snapshot = {};
        for (const key of ["id", "role", "type", "content", "timestamp", "runId", "status", "startedAt", "finishedAt", "durationMs", "collapsed", "streaming", "hasErrors", "errorCode", "errorCategory"]) {
          if (typeof message[key] === "string" || typeof message[key] === "number" || typeof message[key] === "boolean") snapshot[key] = message[key];
        }
        if (Array.isArray(message.manualContextItems)) {
          snapshot.manualContextItems = this.sanitizeManualContextItems(message.manualContextItems);
        }
        if (message.errorInfo && typeof message.errorInfo === "object") {
          snapshot.errorInfo = AgentStatePresenter.normalizeError(message.errorInfo);
        }
        if (message.contextWarning && typeof message.contextWarning === "object") {
          snapshot.contextWarning = {
            reason: String(message.contextWarning.reason || ""),
            labels: Array.isArray(message.contextWarning.labels)
              ? message.contextWarning.labels.filter((label) => typeof label === "string").slice(0, 8)
              : [],
          };
        }
        if (Array.isArray(message.items)) {
          snapshot.items = message.items.map((item) => {
            if (!item || typeof item !== "object" || item.type === "approval") return null;
            const safe = {};
            for (const key of ["id", "toolName", "type", "title", "detail", "status", "startedAt", "finishedAt", "aggregate", "modificationCount", "completedModifications", "failedModifications", "modelEventKind"]) {
              if (["string", "number"].includes(typeof item[key])) safe[key] = item[key];
            }
            if (Array.isArray(item.files)) safe.files = item.files.filter((entry) => typeof entry === "string");
            if (Array.isArray(item.errors)) safe.errors = item.errors.filter((entry) => typeof entry === "string");
            if (item.diffStats && typeof item.diffStats === "object") safe.diffStats = { additions: item.diffStats.additions, deletions: item.diffStats.deletions };
            return safe;
          }).filter(Boolean);
        }
        return snapshot;
      }).filter(Boolean),
      usage: Object.fromEntries(["runs", "userMessages", "modelRequests", "actualPromptTokens", "estimatedPromptTokens", "completedRuns", "cancelledRuns", "failedRuns"].map((key) => [key, Number(session.usage?.[key]) || 0])),
    };
  }

  sanitizeManualContextItems(items) {
    if (!Array.isArray(items)) return [];
    const safe = [];
    for (const item of items.slice(0, 300)) {
      if (!item || !["file", "folder", "selection"].includes(item.type)) continue;
      const clean = { type: item.type };
      for (const key of ["label", "title"]) {
        if (typeof item[key] === "string" && item[key].length <= 300) clean[key] = item[key];
      }
      if (typeof item.workspaceRoot === "string" && item.workspaceRoot.length <= 4096 &&
        (item.workspaceRoot.startsWith("/") || /^[a-z]:[\\/]/i.test(item.workspaceRoot) || item.workspaceRoot.startsWith("\\\\"))) {
        clean.workspaceRoot = item.workspaceRoot;
      }
      if (typeof item.relativePath === "string" && item.relativePath.length <= 1000) {
        const relativePath = item.relativePath.replace(/\\/g, "/");
        const parts = relativePath.split("/");
        if (relativePath === "." || (!relativePath.startsWith("/") && !/^[a-z]:/i.test(relativePath) && parts.every((part) => part && part !== "." && part !== ".."))) {
          clean.relativePath = relativePath;
        }
      }
      safe.push(clean);
    }
    return safe;
  }

  scheduleConversationSave(session, immediate = false) {
    if (!session || session.historyLoaded === false || session.deleted || session.deleting ||
        !this.conversationPersistenceReady || !this.conversationPersistenceAvailable) return;
    const api = this.editor.api;
    if (!api?.saveAgentConversation) return;
    session.updatedAt = Date.now();
    const oldTimer = this.conversationSaveTimers.get(session.id);
    if (oldTimer && !immediate) return;
    if (oldTimer) clearTimeout(oldTimer);
    const persist = () => {
      this.conversationSaveTimers.delete(session.id);
      const snapshot = this.serializeSessionForPersistence(session);
      const previous = this.conversationSaveQueues.get(session.id) || Promise.resolve();
      const next = previous.catch(() => undefined).then(() => api.saveAgentConversation(snapshot));
      this.conversationSaveQueues.set(session.id, next);
      const reportFailure = () => {
        console.warn("[NCE Agent Conversations] Save failed", { sessionId: session.id, code: "STORE_ERROR" });
        this.notifyConversationSaveFailure();
      };
      next.then((saved) => {
        if (saved === false) {
          reportFailure();
          return;
        }
        if (session.deleted || session.deleting) return;
        const wasPersisted = session.persisted === true;
        session.persisted = true;
        const summaryChanged = this.upsertSessionSummary(session);
        if (summaryChanged) this.renderSessionList();
        void this.compactInactiveSessions();
        if (!wasPersisted && session.id === this.activeSessionId)
          Promise.resolve(this.editor.api?.setActiveAgentConversation?.(session.id)).catch(() => {});
      }).catch(reportFailure);
    };
    if (immediate) persist();
    else this.conversationSaveTimers.set(session.id, setTimeout(persist, 1200));
  }

  async flushAllConversationSaves() {
    if (!this._agentInitialized) return true;
    try { await this.conversationPersistencePromise; }
    catch { return false; }
    if (!this.conversationPersistenceAvailable) return true;
    for (const timer of this.conversationSaveTimers.values()) clearTimeout(timer);
    const ids = [...this.conversationSaveTimers.keys()];
    this.conversationSaveTimers.clear();
    for (const id of ids) {
      const session = this.getSession(id);
      if (session && !session.deleted && !session.deleting) {
        const snapshot = this.serializeSessionForPersistence(session);
        const previous = this.conversationSaveQueues.get(id) || Promise.resolve();
        const next = previous.catch(() => undefined).then(() => this.editor.api?.saveAgentConversation?.(snapshot));
        this.conversationSaveQueues.set(id, next);
      }
    }
    const results = await Promise.allSettled([...this.conversationSaveQueues.values()]);
    if (results.some((result) => result.status !== "fulfilled" || result.value === false)) return false;
    for (const [id, result] of [...this.conversationSaveQueues]) {
      const session = this.getSession(id);
      if (session && result && !session.deleted) {
        session.persisted = true;
        this.upsertSessionSummary(session);
      }
    }
    try { return (await this.editor.api?.flushAgentConversations?.()) !== false; }
    catch { return false; }
  }

  handleApprovalRequested(request = {}) {
    if (!request.approvalId || typeof request.sessionId !== "string") return;
    const session = this.getSession(request.sessionId);
    if (!session) return;
    const runId = Number.isInteger(request.runId)
      ? request.runId
      : session.runId;
    if (!Number.isInteger(runId)) return;
    const shouldScroll = this.captureConversationFollow(session);
    const group = this.getActivityGroup(session, runId, true);
    if (!group) return;
    const item = {
      id: `approval:${request.approvalId}`,
      approvalId: request.approvalId,
      type: "approval",
      title: String(request.title || "Permission required"),
      detail: String(request.message || ""),
      status: "pending",
      startedAt: Date.now(),
      finishedAt: null,
      preview: request.preview || null,
      allowWorkspaceGrant: request.allowWorkspaceGrant === true,
      decision: null,
    };
    group.items.push(item);
    group.status = "running";
    session.streamingMessage = null;
    session.lastActivityAt = Date.now();
    if (this.navigationView === "list") this.renderSessionList();
    this.scheduleConversationSave(session);
    if (session.id === this.activeSessionId && this.messagesElement) {
      const refs = this.activityElements.get(group);
      if (!refs?.row?.isConnected) {
        this.renderConversationMessageIfVisible(session, group, shouldScroll);
      } else {
        this.updateActivityHeader(group);
      }
      if (shouldScroll) this.scrollMessagesToBottom();
    }
    this.notifyApprovalNeeded(item, session);
  }

  respondToApproval(item, decision) {
    if (!item || item.status !== "pending") return;
    item.status = decision === "cancel" ? "cancelled" : "success";
    item.decision = decision;
    item.finishedAt = Date.now();
    this.updateActivityItemElement(item);
    this.scheduleConversationSave(this.getSession(String(item.id || "").split(":")[0]));
    Promise.resolve(
      this.editor.api?.respondAgentApproval?.({
        approvalId: item.approvalId,
        decision,
      }),
    ).catch(() => {
      item.status = "cancelled";
      this.updateActivityItemElement(item);
    });
  }

  handleToolEnd(toolName, result, context = {}, fullResult = result) {
    const session = this.getSession(context.sessionId);
    if (!session || !session.isGenerating || session.runId !== context.runId) {
      return;
    }
    const payload = fullResult?.result ?? fullResult;
    if (toolName === "read_file") {
      const key = this.getDeferredReadKey(context);
      const pending = this.deferredReadItems.get(key) || [];
      const pendingRead = pending.shift();
      if (pending.length) this.deferredReadItems.set(key, pending);
      else this.deferredReadItems.delete(key);
      const failed = result?.success === false || payload?.success === false;
      const restoredContent =
        payload?.restoredFromCache === true &&
        typeof payload?.content === "string";
      const redundant =
        !failed &&
        !restoredContent &&
        (payload?.noNewInformation === true ||
          payload?.repeatedRedundantAction === true ||
          (payload?.alreadyKnown === true &&
            typeof payload?.content !== "string"));
      if (redundant) {
        this.removeActivityItem(pendingRead?.itemId, session);
        return;
      }
    }
    const activityItem = this.completeActivityItem(toolName, result, context);

    if (
      ["create_file", "write_file_chunk", "rename_file"].includes(toolName) &&
      payload?.success === true
    ) {
      this.recordFileOperationChange(toolName, payload, context);
      return;
    }

    if (toolName !== "modify_file" || !payload || payload.success !== true) {
      return;
    }

    const filePath = typeof payload.path === "string" ? payload.path : "";
    const absolutePath =
      typeof payload.absolutePath === "string"
        ? payload.absolutePath
        : this.editor?.tabManager?.activeFile?.path || "";
    if (!filePath && !absolutePath) return;

    const beforeText =
      typeof payload.beforeText === "string" ? payload.beforeText : "";
    const afterText =
      typeof payload.afterText === "string" ? payload.afterText : "";
    const beforeLines = beforeText ? beforeText.split("\n") : [];
    const afterLines = afterText ? afterText.split("\n") : [];

    const diffStats =
      activityItem?.lastDiffStats ||
      this.getLineDiffStats(beforeLines, afterLines);

    const change = {
      path: filePath || absolutePath,
      name: NCEPath.basename(filePath || absolutePath) || "fichier",
      status: "modified",
      additions: diffStats.additions,
      deletions: diffStats.deletions,
      beforeText,
      afterText,
      cursorBefore: payload.cursorBefore || null,
      absolutePath,
    };

    const existingIndex = session.changes.findIndex(
      (entry) =>
        entry.status !== "renamed" &&
        (entry.path === filePath ||
          (absolutePath && entry.absolutePath === absolutePath)),
    );
    if (existingIndex >= 0) {
      const existingChange = session.changes[existingIndex];
      const originalBeforeText =
        typeof existingChange.beforeText === "string"
          ? existingChange.beforeText
          : beforeText;
      const cumulativeStats = this.getLineDiffStats(
        originalBeforeText ? originalBeforeText.split("\n") : [],
        afterText ? afterText.split("\n") : [],
      );
      session.changes[existingIndex] = {
        ...existingChange,
        ...change,
        status: existingChange.status === "created" ? "created" : change.status,
        beforeText: originalBeforeText,
        additions: cumulativeStats.additions,
        deletions: cumulativeStats.deletions,
      };
    } else {
      session.changes.push(change);
    }

    session.changesExpanded = true;
    if (session.id === this.activeSessionId && this.changesElement) {
      this.renderChangesPanel(this.changesElement);
    }
  }

  recordFileOperationChange(toolName, payload, context = {}) {
    const session = this.getSession(context.sessionId);
    if (!session) return;

    let change = null;
    if (toolName === "create_file") {
      const path = typeof payload.path === "string" ? payload.path : "";
      if (!path) return;
      change = {
        operation: "create",
        status: payload.overwritten ? "modified" : "created",
        path,
        name: path.replace(/\\/g, "/").split("/").pop() || path,
        absolutePath: payload.absolutePath || "",
        snapshotKey: payload.snapshotKey || null,
        created: payload.created === true,
        overwritten: payload.overwritten === true,
        additions:
          payload.created === true && Number.isInteger(payload.lineCount)
            ? payload.lineCount
            : 0,
        deletions: 0,
      };
    } else if (toolName === "write_file_chunk") {
      const path = typeof payload.path === "string" ? payload.path : "";
      if (!path) return;
      const existing = session.changes.find(
        (entry) =>
          entry.status !== "renamed" &&
          (entry.path === path ||
            (payload.absolutePath &&
              entry.absolutePath === payload.absolutePath)),
      );
      if (existing) {
        if (
          existing.status === "created" &&
          Number.isInteger(payload.totalLines)
        ) {
          existing.additions = payload.totalLines;
          existing.deletions = 0;
        } else {
          existing.additions =
            (existing.additions || 0) +
            (Number.isInteger(payload.additions) ? payload.additions : 0);
          existing.deletions =
            (existing.deletions || 0) +
            (Number.isInteger(payload.deletions) ? payload.deletions : 0);
        }
        session.changesExpanded = true;
        if (session.id === this.activeSessionId && this.changesElement) {
          this.renderChangesPanel(this.changesElement);
        }
        return;
      }
      change = {
        operation: "modify",
        status: "modified",
        path,
        name: path.replace(/\\/g, "/").split("/").pop() || path,
        absolutePath: payload.absolutePath || "",
        additions: Number.isInteger(payload.additions) ? payload.additions : 0,
        deletions: Number.isInteger(payload.deletions) ? payload.deletions : 0,
      };
    } else if (toolName === "rename_file") {
      const oldPath =
        typeof payload.oldPath === "string" ? payload.oldPath : "";
      const newPath =
        typeof payload.newPath === "string" ? payload.newPath : "";
      if (!oldPath || !newPath) return;
      const oldName = oldPath.replace(/\\/g, "/").split("/").pop();
      const newName = newPath.replace(/\\/g, "/").split("/").pop();
      change = {
        operation: "rename",
        status: "renamed",
        path: newPath,
        name: `${oldName} → ${newName}`,
        oldPath,
        newPath,
        oldAbsolutePath: payload.oldAbsolutePath || "",
        newAbsolutePath: payload.newAbsolutePath || "",
        absolutePath: payload.newAbsolutePath || "",
      };
      for (const existing of session.changes) {
        if (existing.status === "renamed") continue;
        if (
          existing.path === oldPath ||
          (payload.oldAbsolutePath &&
            existing.absolutePath === payload.oldAbsolutePath)
        ) {
          existing.path = newPath;
          existing.absolutePath = payload.newAbsolutePath || newPath;
          existing.name = newName || existing.name;
        }
      }
    }
    if (!change) return;

    session.changes.push(change);
    session.changesExpanded = true;
    if (session.id === this.activeSessionId && this.changesElement) {
      this.renderChangesPanel(this.changesElement);
    }
  }

  getConfigState() {
    return {
      currentAgentId: this.currentAgentId,
      currentProviderId: this.currentProviderId,
      currentModel: this.currentModel,
    };
  }

  restoreScrollState() {
    this.pendingScrollTop = 0;
    this.scrollToBottomAfterRestore = true;
    if (!this._agentInitialized) return;
    this.scheduleRestoredBottomScroll();
  }

  async refreshProviderApiKey(providerId) {
    const provider = AgentAI.getProvider(providerId);
    if (!provider) return false;
    const configured = await this.editor.api.hasAgentApiKey?.(provider.id);
    if (configured) this.apiKeys.set(provider.id, true);
    else this.apiKeys.delete(provider.id);
    if (this.currentProviderId === provider.id && this.agent) {
      this.agent.setProvider(this.providerWithApiKeyState(provider));
    }
    return true;
  }

  async loadConfigState(state) {
    if (!state || typeof state !== "object") return;

    if (typeof state.currentAgentId === "string") {
      this.currentAgentId = state.currentAgentId;
    }
    if (typeof state.currentProviderId === "string") {
      this.currentProviderId = state.currentProviderId;
    }
    if (typeof state.currentModel === "string") {
      this.currentModel = state.currentModel;
    }

    if (state.apiKeys && typeof state.apiKeys === "object") {
      for (const providerId of Object.keys(state.apiKeys)) {
        if (typeof providerId === "string" && providerId.trim())
          this.apiKeys.set(providerId, true);
      }
    }

    if (!this._agentInitialized) return;
    this.apiKeyLoadPromise = this.loadStoredApiKeys();
    await this.apiKeyLoadPromise;
    this.applyAgentConfiguration();
  }

  render() {
    this.ensureInitialized();
    if (this.container) {
      this.updateView();
      return this.container;
    }

    const container = document.createElement("div");
    container.className = "agent-sidebar-container";
    this.container = container;

    container.appendChild(this.renderHeader());

    this.sessionListView = new AgentSessionListView(this);
    container.appendChild(this.sessionListView.create());

    const conversation = document.createElement("div");
    conversation.className = "agent-sidebar-conversation";
    this.conversationViewElement = conversation;
    conversation.appendChild(this.renderConversationHeader());

    const messagesViewport = document.createElement("div");
    messagesViewport.className = "agent-sidebar-messages-viewport";
    this.messagesViewport = messagesViewport;

    const messages = document.createElement("div");
    messages.className = "agent-sidebar-messages";
    this.messagesElement = messages;
    this.messagesScrollHandler = () => this.handleMessagesScroll();
    messages.addEventListener("scroll", this.messagesScrollHandler, { passive: true });
    this.renderMessages(messages);
    messages.scrollTop = this.pendingScrollTop;
    messagesViewport.appendChild(messages);
    this.renderReasoningControl(messagesViewport);
    conversation.appendChild(messagesViewport);

    const changes = document.createElement("div");
    changes.className = "agent-sidebar-changes";
    this.changesElement = changes;
    this.renderChangesPanel(changes);
    conversation.appendChild(changes);

    conversation.appendChild(this.renderInputArea());
    container.appendChild(conversation);
    this.updateNavigationView();
    this.renderSessionList();

    return container;
  }

  afterRender() {
    this.syncConversationScroller();
    this.scheduleRestoredBottomScroll();
  }

  syncConversationScroller() {
    const shouldScroll = this.navigationView === "conversation" &&
      this.messagesViewport?.isConnected && !this.conversationViewElement?.hidden;
    const scrollerWasDestroyed = this.messagesScroller?.vScroller?._destroyed;
    if (!shouldScroll) {
      this.messagesScroller?.destroy();
      if (this.messagesScroller &&
          this.editor?.sidebarManager?.rightScroller === this.messagesScroller)
        this.editor.sidebarManager.rightScroller = null;
      this.messagesScroller = null;
      return;
    }
    if (scrollerWasDestroyed) {
      this.messagesScroller.destroy();
      this.messagesScroller = null;
    }
    if (!this.messagesScroller) {
      this.messagesScroller = new SidebarScroller(
        this.editor,
        this.messagesViewport,
        this.messagesElement,
      );
      this.messagesScroller.init();
      this.editor.sidebarManager.rightScroller = this.messagesScroller;
    }
    this.messagesScroller.refresh();
  }

  updateNavigationView() {
    if (!this.sessionListView?.root || !this.conversationViewElement) return;
    const isConversation = this.navigationView === "conversation";
    this.container?.classList.toggle("is-conversation-view", isConversation);
    this.sessionListView.root.hidden = isConversation;
    this.conversationViewElement.hidden = !isConversation;
    const session = this.getActiveSession();
    if (this.conversationTitleElement) {
      const title = session?.title || "New session";
      this.conversationTitleElement.textContent = title;
      this.conversationTitleElement.title = title;
    }
    if (this.conversationMenuButton) {
      this.conversationMenuButton.disabled = !session;
      this.conversationMenuButton.setAttribute("aria-label", session
        ? `Actions for ${session.title || "New session"}`
        : "Session actions");
    }
    this.syncConversationScroller();
  }

  renderConversationHeader() {
    const header = document.createElement("div");
    header.className = "agent-conversation-header";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "agent-conversation-back";
    back.title = "Back to sessions";
    back.setAttribute("aria-label", "Back to sessions");
    back.innerHTML = '<i class="fi fi-rr-arrow-left" aria-hidden="true"></i>';
    back.addEventListener("click", () => this.backToSessions());

    const title = document.createElement("span");
    title.className = "agent-conversation-title";
    this.conversationTitleElement = title;

    const more = document.createElement("button");
    more.type = "button";
    more.className = "agent-conversation-more";
    more.title = "Session actions";
    more.setAttribute("aria-haspopup", "menu");
    this.conversationMenuButton = more;
    more.innerHTML = '<i class="fi fi-rr-menu-dots" aria-hidden="true"></i>';
    more.addEventListener("click", (event) => {
      const session = this.getActiveSession();
      if (!session) return;
      const rect = more.getBoundingClientRect();
      this.editor.contextMenuManager?.openContextMenu("agent-conversation", this.summaryForSession(session), {
        x: Math.round(rect.left),
        y: Math.round(rect.bottom),
      });
      event.stopPropagation();
    });
    header.append(back, title, more);
    return header;
  }

  renderSessionList() {
    this.sessionListView?.render(this.sessionSummaries, {
      loading: this.sessionListLoading,
      error: this.sessionListError,
      retrying: this.conversationLoadRetrying,
    });
  }

  summaryForSession(session) {
    return this.sessionSummaries.find((entry) => entry.id === session?.id) || {
      id: session?.id,
      title: session?.title || "New session",
      createdAt: session?.createdAt || Date.now(),
      lastActivityAt: session?.lastActivityAt || session?.createdAt || Date.now(),
      messageCount: session?.messages?.length || 0,
      preview: "",
      hasError: false,
    };
  }

  summaryForSessionObject(session) {
    const relevant = [...(session.messages || [])].reverse().find((message) =>
      message?.role === "user" || message?.role === "agent",
    );
    const latestUser = [...(session.messages || [])].reverse().find((message) => message?.role === "user");
    return {
      id: session.id,
      title: session.title || "New session",
      createdAt: Number(session.createdAt) || Date.now(),
      lastActivityAt: Number(session.lastActivityAt) || Number(session.createdAt) || Date.now(),
      messageCount: session.messages?.length || 0,
      preview: typeof latestUser?.content === "string"
        ? latestUser.content.replace(/\s+/g, " ").trim().slice(0, 180)
        : "",
      hasError: relevant?.role === "agent" &&
        (relevant.hasErrors === true || relevant.status === "error"),
      persisted: session.persisted === true,
    };
  }

  upsertSessionSummary(sessionOrSummary) {
    if (!sessionOrSummary?.id) return false;
    const summary = Array.isArray(sessionOrSummary.messages)
      ? this.summaryForSessionObject(sessionOrSummary)
      : { ...sessionOrSummary };
    const index = this.sessionSummaries.findIndex((entry) => entry.id === summary.id);
    if (index >= 0) {
      if (JSON.stringify(this.sessionSummaries[index]) === JSON.stringify(summary)) return false;
      this.sessionSummaries[index] = summary;
    } else this.sessionSummaries.push(summary);
    return true;
  }

  getSessionListState(summary) {
    const session = this.getSession(summary?.id);
    if (this.isSessionExecutionActive(session)) {
      return { state: "running", label: "Working" };
    }
    const messages = session?.messages || [];
    const hasPendingApproval = messages.some((message) =>
      (message?.role === "activity" || message?.type === "activity") &&
      (message.items || []).some((item) => item?.type === "approval" && item.status === "pending"),
    );
    if (hasPendingApproval) return { state: "approval", label: "Needs approval" };
    const relevant = [...messages].reverse().find((message) =>
      message?.role === "user" || message?.role === "agent",
    );
    if (relevant?.role === "agent" &&
        (relevant.hasErrors === true || relevant.status === "error"))
      return { state: "error", label: "Last run failed" };
    if (summary?.hasError) return { state: "error", label: "Last run failed" };
    return { state: "idle", label: "" };
  }

  isSessionExecutionActive(session) {
    return Boolean(session && this.agent?.isRunning &&
      this.agent.currentSessionId === session.id &&
      (!Number.isInteger(session.runId) || this.agent.runId === session.runId));
  }

  renderHeader() {
    const header = document.createElement("div");
    header.className = "sidebar-main-title agent-sidebar-header";

    const titleWrap = document.createElement("div");
    titleWrap.style.display = "flex";
    titleWrap.style.alignItems = "center";
    titleWrap.style.gap = "8px";

    const title = document.createElement("span");
    title.textContent = "AGENT";
    titleWrap.appendChild(title);

    header.appendChild(titleWrap);

    return header;
  }

  getActivityGroup(session, runId, create = false) {
    if (!session || !Number.isInteger(runId)) return null;
    if (!Array.isArray(session.segments)) session.segments = [];
    const group = [...session.messages]
      .reverse()
      .find(
        (message) => message?.role === "activity" && message.runId === runId,
      );
    if (group || !create) return group || null;
    return this.getRunSegment(session, runId, "activity", true);
  }

  getRunSegment(session, runId, type, create = false, context = {}) {
    if (!session || !Number.isInteger(runId)) return null;
    if (!Array.isArray(session.segments)) session.segments = [];
    const current = session.currentSegment;
    const segmentKey = context.segmentId || context.requestId || null;
    if (
      current?.runId === runId &&
      current.type === type &&
      (!segmentKey || current.segmentKey === segmentKey)
    ) {
      return current;
    }
    if (!create) return null;
    if (current && current.type !== "activity") {
      current.finishedAt = Date.now();
      current.status = "complete";
    }
    const segment = {
      id: `${session.id}:${runId}:segment-${session.segments.length}`,
      type,
      runId,
      sessionId: session.id,
      segmentKey,
      content: type === "reasoning" || type === "assistant" ? "" : undefined,
      status: "streaming",
      startedAt: type === "activity" && session.workState?.runId === runId
        ? session.workState.startedAt
        : Date.now(),
      finishedAt: null,
      hasErrors: false,
      items: type === "activity" ? [] : undefined,
      collapsed: type === "reasoning",
    };
    session.segments.push(segment);
    session.messages.push(segment);
    session.currentSegment = segment;
    return segment;
  }

  ensureSessionSegments(session) {
    if (!session) return [];
    if (Array.isArray(session.segments) && session.segments.length) {
      return session.segments;
    }
    session.segments = [];
    for (const message of session.messages || []) {
      if (message?.role === "activity" || message?.type === "activity") {
        session.segments.push(message);
        continue;
      }
      const reasoning = this.normalizeReasoningValue(
        message?.reasoning ??
          message?.reasoning_content ??
          message?.reasoningText,
      );
      if (reasoning) {
        session.segments.push({
          id: `${session.id}:legacy-reasoning-${session.segments.length}`,
          type: "reasoning",
          runId: message.runId ?? session.runId ?? 0,
          sessionId: session.id,
          content: reasoning,
          status: "complete",
          collapsed: true,
        });
      }
      if (message?.role === "agent" && typeof message.content === "string") {
        session.segments.push({
          id: `${session.id}:legacy-assistant-${session.segments.length}`,
          type: "assistant",
          runId: message.runId ?? session.runId ?? 0,
          sessionId: session.id,
          role: "agent",
          content: message.content,
          status: "complete",
          streaming: false,
        });
      }
    }
    return session.segments;
  }

  getActivityPendingKey(context = {}, toolName = "") {
    return `${context.sessionId || ""}:${context.runId || ""}:${toolName}`;
  }

  getDeferredReadKey(context = {}) {
    return `${context.sessionId || ""}:${context.runId || ""}:${context.toolCallId || "read_file"}`;
  }

  getActivityItemId(context = {}) {
    if (context.toolCallId) {
      return `${context.sessionId}:${context.runId}:${context.toolCallId}`;
    }
    this._activityItemCounter += 1;
    return `${context.sessionId}:${context.runId}:activity-${this._activityItemCounter}`;
  }

  handleToolStart(toolName, args = {}, context = {}) {
    const session = this.getSession(context.sessionId);
    if (toolName === "read_file") {
      if (!session || !session.isGenerating || session.runId !== context.runId)
        return;
      const key = this.getDeferredReadKey(context);
      const pending = this.deferredReadItems.get(key) || [];
      const item = this.startActivityItem(toolName, args, context);
      pending.push({ args: { ...args }, itemId: item?.id || null });
      this.deferredReadItems.set(key, pending);
      return;
    }
    this.startActivityItem(toolName, args, context);
  }

  startActivityItem(toolName, args = {}, context = {}) {
    if (toolName === "task_complete") return null;
    const session = this.getSession(context.sessionId);
    if (!session || !session.isGenerating || session.runId !== context.runId) {
      return;
    }
    const shouldScroll = this.captureConversationFollow(session);
    const group = this.getActivityGroup(session, context.runId, true);
    if (!group) return;
    group.role = "activity";
    group.status = "running";
    group.finishedAt = null;
    session.streamingMessage = null;

    const itemId = this.getActivityItemId(context);
    const activePath = this.editor?.tabManager?.activeFile?.path;
    const type = this.getActivityType(toolName);
    const item = {
      id: itemId,
      toolCallId: context.toolCallId || null,
      toolName,
      type,
      title: "",
      detail: "",
      status: "running",
      startedAt: Date.now(),
      finishedAt: null,
      args: { ...args },
    };
    if (activePath) item.activePath = activePath;
    group.items.push(item);
    Object.assign(item, this.describeActivityItem(item));
    this.removeThinkingState();
    this.activityItems.set(itemId, {
      group,
      item,
      toolName,
      args: { ...args },
      activePath,
    });
    this.scheduleConversationSave(session);

    if (!context.toolCallId) {
      const pendingKey = this.getActivityPendingKey(context, toolName);
      const pending = this.pendingActivityItems.get(pendingKey) || [];
      pending.push(itemId);
      this.pendingActivityItems.set(pendingKey, pending);
    }

    if (session.id !== this.activeSessionId || !this.messagesElement) return item;
    let groupRefs = this.activityElements.get(group);
    if (!groupRefs?.row?.isConnected) {
      this.renderConversationMessageIfVisible(session, group, shouldScroll);
      groupRefs = this.activityElements.get(group);
    } else {
      this.updateActivityHeader(group);
    }

    if (shouldScroll) this.scrollMessagesToBottom();
    return item;
  }

  handleModelStatus(event = {}, context = {}) {
    const session = this.getSession(context.sessionId);
    if (!session || !session.isGenerating || session.runId !== context.runId) {
      return;
    }
    const shouldScroll = this.captureConversationFollow(session);
    const group = this.getActivityGroup(session, context.runId, true);
    if (!group || !event.userMessage) return;
    group.role = "activity";
    group.status = "running";
    group.finishedAt = null;
    session.streamingMessage = null;
    const classification = event.classification || {};
    const item = {
      id: this.getActivityItemId(context),
      toolName: "model_status",
      type: "model",
      modelEventKind: event.kind || "error",
      title: event.kind === "retry" ? "Retried model request"
        : event.kind === "fallback" ? "Switched model" : "Model request failed",
      detail: event.kind === "retry"
        ? `${classification.category || event.userMessage || "Temporary issue"}${event.attempt ? ` · attempt ${event.attempt}` : ""}`
        : event.kind === "fallback"
          ? `${event.fromModel || event.fromProvider || "Current model"} → ${event.toModel || event.toProvider || "Fallback model"}`
          : event.userMessage || classification.category || "Model request failed",
      status: event.kind === "error" ? "error" : "success",
      startedAt: Date.now(),
      finishedAt: Date.now(),
    };
    group.items.push(item);
    if (event.kind === "error") group.hasErrors = true;
    this.scheduleConversationSave(session);

    if (session.id !== this.activeSessionId || !this.messagesElement) return;
    let groupRefs = this.activityElements.get(group);
    if (!groupRefs?.row?.isConnected) {
      this.renderConversationMessageIfVisible(session, group, shouldScroll);
      groupRefs = this.activityElements.get(group);
    } else {
      this.updateActivityHeader(group);
    }
    if (shouldScroll) this.scrollMessagesToBottom();
  }

  handleAgentReasoning(reasoning, context = {}) {
    if (typeof reasoning !== "string" || !reasoning) return;
    const session = this.getSession(context.sessionId);
    if (!session || !session.isGenerating || session.runId !== context.runId) {
      return;
    }
    session.streamingMessage = null;
    const segment = this.getRunSegment(
      session,
      context.runId,
      "reasoning",
      true,
      context,
    );
    segment.content =
      context.contentMode === "snapshot"
        ? reasoning
        : `${segment.content || ""}${reasoning}`;
    segment.status = "streaming";
    this.scheduleConversationSave(session);
    if (session.id === this.activeSessionId) this.updateReasoningControl(session);
  }

  completeActivityItem(toolName, result, context = {}) {
    const session = this.getSession(context.sessionId);
    const group = this.getActivityGroup(session, context.runId);
    if (!group) return null;

    let itemId = context.toolCallId
      ? `${context.sessionId}:${context.runId}:${context.toolCallId}`
      : null;
    if (!itemId) {
      const pendingKey = this.getActivityPendingKey(context, toolName);
      const pending = this.pendingActivityItems.get(pendingKey) || [];
      itemId = pending.shift() || null;
      if (pending.length) this.pendingActivityItems.set(pendingKey, pending);
      else this.pendingActivityItems.delete(pendingKey);
    }

    const itemRecord = this.activityItems.get(itemId);
    const item = itemRecord?.group === group ? itemRecord.item : null;
    if (!item) return null;

    const payload = result?.result ?? result;
    const outcome = this.getToolActivityOutcome(toolName, result);
    const failed = outcome.status === "error";
    if (Number.isFinite(payload?.additions) || Number.isFinite(payload?.deletions)) {
      item.diffStats = { additions: Number(payload.additions) || 0, deletions: Number(payload.deletions) || 0 };
    } else if (toolName === "get_changed_files" && Array.isArray(payload?.files)) {
      item.diffStats = payload.files.reduce((stats, file) => ({
        additions: stats.additions + (Number(file?.additions) || 0),
        deletions: stats.deletions + (Number(file?.deletions) || 0),
      }), { additions: 0, deletions: 0 });
    } else if (toolName === "create_file" && payload?.created === true && Number.isInteger(payload.lineCount)) {
      item.diffStats = { additions: payload.lineCount, deletions: 0 };
    }
    if (toolName === "run_tests") {
      item.testTarget = String(payload?.target || item.args?.path || "project");
      item.testRunner = String(payload?.runner?.name || payload?.strategy || "test runner");
      const summary = payload?.summary || {};
      if (Number.isFinite(summary.passed)) item.testSummary = `${summary.passed} passed${Number.isFinite(summary.failed) && summary.failed ? ` · ${summary.failed} failed` : ""}${Number.isFinite(summary.skipped) && summary.skipped ? ` · ${summary.skipped} skipped` : ""}`;
    }
    if (item.aggregate === "modifications") {
      item.completedModifications += 1;
      if (failed) {
        item.failedModifications += 1;
        item.errors.push(this.getActivityError(result));
      }
      const beforeText = payload?.beforeText;
      const afterText = payload?.afterText;
      if (typeof beforeText === "string" && typeof afterText === "string") {
        item.lastDiffStats = this.getLineDiffStats(
          beforeText ? beforeText.split("\n") : [],
          afterText ? afterText.split("\n") : [],
        );
        item.diffStats.additions += item.lastDiffStats.additions;
        item.diffStats.deletions += item.lastDiffStats.deletions;
      } else {
        item.lastDiffStats = null;
      }
      const allCompleted =
        item.completedModifications >= item.modificationCount;
      item.status = !allCompleted
        ? "running"
        : item.failedModifications
          ? "error"
          : "success";
      item.finishedAt = allCompleted ? Date.now() : null;
      Object.assign(item, this.describeModificationAggregate(item));
    } else {
      item.status = outcome.status;
      item.finishedAt = Date.now();
      Object.assign(item, this.describeActivityItem(item, result));
    }
    if (outcome.status === "error") group.hasErrors = true;

    this.activityItems.delete(itemId);
    this.updateActivityItemElement(item);
    this.updateActivityHeader(group);
    this.scheduleConversationSave(session);
    return item;
  }

  removeActivityItem(itemId, session) {
    if (!itemId || !session) return;
    const record = this.activityItems.get(itemId);
    if (!record) return;
    this.activityItems.delete(itemId);
    for (const [key, pending] of this.pendingActivityItems) {
      const remaining = pending.filter((entry) => entry !== itemId);
      if (remaining.length) this.pendingActivityItems.set(key, remaining);
      else this.pendingActivityItems.delete(key);
    }
    const { group, item } = record;
    group.items = (group.items || []).filter((entry) => entry !== item);
    this.activityItemElements.get(itemId)?.element?.remove();
    this.activityItemElements.delete(itemId);
    if (!group.items.length) {
      session.messages = (session.messages || []).filter((entry) => entry !== group);
      session.segments = (session.segments || []).filter((entry) => entry !== group);
      if (session.currentSegment === group) {
        session.currentSegment = session.segments.at(-1) || null;
      }
      this.activityElements.get(group)?.row?.remove();
      this.activityElements.delete(group);
      if (session.isGenerating && session.id === this.activeSessionId) {
        this.renderTemporaryWorkHeader(session);
      }
    } else {
      this.updateActivityHeader(group);
    }
    this.scheduleConversationSave(session);
  }

  finishActivityGroup(context = {}, status = "success") {
    const session = this.getSession(context.sessionId);
    const group = this.getActivityGroup(session, context.runId);
    if (!session) return;
    this.finishAgentWork(session, context.runId, status);
    if (!group || group.status !== "running") return;

    for (const item of group.items) {
      if (item.status !== "running") continue;
      item.status = status === "error" ? "error" : status === "cancelled" ? "cancelled" : "success";
      item.finishedAt = Date.now();
      Object.assign(
        item,
        this.describeActivityItem(item),
      );
      this.updateActivityItemElement(item);
    }
    for (const item of group.items) {
      if (item.type !== "approval" || item.status !== "pending") continue;
      void this.editor.api?.cancelAgentApproval?.(item.approvalId);
      item.status = "cancelled";
      item.finishedAt = Date.now();
      this.updateActivityItemElement(item);
    }
    group.finishedAt = session.workState?.runId === context.runId
      ? session.workState.finishedAt
      : Date.now();
    group.status = status === "error" || group.hasErrors ? "error" : status === "cancelled" ? "cancelled" : "success";
    const pendingPrefix = `${context.sessionId}:${context.runId}:`;
    for (const key of this.pendingActivityItems.keys()) {
      if (key.startsWith(pendingPrefix)) this.pendingActivityItems.delete(key);
    }
    for (const key of this.deferredReadItems.keys()) if (key.startsWith(pendingPrefix)) this.deferredReadItems.delete(key);
    this.updateActivityHeader(group);
    this.scheduleConversationSave(session);
  }

  getActivityType(toolName = "") {
    if (toolName === "create_file") return "create";
    if (toolName === "write_file_chunk") return "edit";
    if (toolName === "rename_file") return "rename";
    if (toolName === "delete_file") return "edit";
    if (toolName.includes("search")) return "search";
    if (toolName === "get_project_map") return "list";
    if (toolName.includes("read")) return "read";
    if (toolName === "modify_file") {
      return "edit";
    }
    if (toolName.includes("list")) return "list";
    if (/verify|check|test|build/.test(toolName)) return "verify";
    return "other";
  }

  startAgentWork(session, runId) {
    if (!session || !Number.isInteger(runId)) return;
    const shouldScroll = this.captureConversationFollow(session);
    this.stopAgentWorkTicker();
    this.removeThinkingState();
    session.workState = { runId, startedAt: Date.now(), finishedAt: null, status: "running" };
    // Give every user prompt its own work row, even when the run produces no
    // tool activity. Creating it now keeps it directly after the prompt in
    // the message timeline; later tool events fill this same row.
    const group = this.getRunSegment(session, runId, "activity", true);
    group.role = "activity";
    group.status = "running";
    group.startedAt = session.workState.startedAt;
    group.items ||= [];
    if (session.id === this.activeSessionId) {
      if (this.messagesElement) {
        this.renderConversationMessageIfVisible(session, group, shouldScroll);
      }
      if (!(group.items || []).length) this.renderThinkingState(session);
      if (shouldScroll) this.scrollMessagesToBottom();
      this.syncAgentWorkTicker();
    }
    this.scheduleConversationSave(session);
  }

  finishAgentWork(session, runId, status = "success") {
    const state = session?.workState;
    if (!state || state.runId !== runId || state.finishedAt) return;
    state.finishedAt = Date.now();
    state.status = status;
    const group = this.getActivityGroup(session, runId);
    if (group) {
      group.startedAt = Number.isFinite(group.startedAt) ? group.startedAt : state.startedAt;
      group.finishedAt = state.finishedAt;
      group.durationMs = Math.max(0, group.finishedAt - group.startedAt);
    }
    if (session.id === this.activeSessionId) {
      this.stopAgentWorkTicker();
      this.removeThinkingState();
      const refs = this.workLogElements.get(session);
      if (group) this.updateWorkHeader(session, group);
      else refs?.row?.remove();
    }
  }

  createWorkingWord() {
    const word = document.createElement("span");
    word.className = "agent-working-word";
    word.setAttribute("aria-label", "Working");
    for (const [index, character] of [..."Working…"].entries()) {
      const span = document.createElement("span");
      span.className = "agent-working-char";
      span.style.setProperty("--char-index", String(index));
      span.setAttribute("aria-hidden", "true");
      span.textContent = character;
      word.appendChild(span);
    }
    return word;
  }

  createWorkHeader(session, group = null) {
    const header = document.createElement("div");
    header.className = "agent-work-header";
    header.setAttribute("aria-live", "off");
    const state = session?.workState;
    const running = !!session?.isGenerating && !!state &&
      state.runId === (group?.runId ?? state.runId) && !state.finishedAt;
    let word = null;
    if (running) {
      word = this.createWorkingWord();
      header.classList.add("agent-work-header-running");
      header.appendChild(word);
    } else {
      header.classList.add("agent-work-header-complete");
      const label = document.createElement("span");
      label.className = "agent-work-header-label";
      label.textContent = group?.status === "cancelled" && !Number.isFinite(group.finishedAt) &&
        !(group.items || []).some((item) => Number.isFinite(item.finishedAt))
        ? "Interrupted" : "Worked for";
      header.appendChild(label);
    }
    const duration = document.createElement("span");
    duration.className = "agent-work-duration";
    header.appendChild(duration);
    if (session && (typeof session === "object" || typeof session === "function")) {
      this.workLogElements.set(session, { row: null, header, duration, word, group });
      this.updateWorkHeader(session, group);
    }
    return header;
  }

  renderThinkingState(session) {
    if (!this.messagesElement || !session || session.id !== this.activeSessionId || !session.isGenerating) return;
    if (this.thinkingStateRow?.isConnected) return;
    const row = this.createAgentStateRow(AgentStatePresenter.createThinkingState());
    row.classList.add("agent-state-row-thinking");
    row._agentConversationSession = session;
    this.thinkingStateRow = row;
    this.messagesElement.appendChild(row);
  }

  removeThinkingState() {
    this.thinkingStateRow?.remove?.();
    this.thinkingStateRow = null;
  }

  updateWorkHeader(session, group = null, now = Date.now()) {
    if (!session || (typeof session !== "object" && typeof session !== "function")) return;
    const refs = (group && this.activityElements.get(group)?.workRefs) ||
      this.workLogElements.get(session);
    if (!refs?.header) return;
    const state = session.workState;
    const running = !!session.isGenerating && state?.runId === (group?.runId ?? state.runId) && !state.finishedAt;
    const sameRunState = !group || state?.runId === group.runId;
    const relatedGroups = group
      ? (session.messages || []).filter((entry) =>
        (entry?.role === "activity" || entry?.type === "activity") && entry.runId === group.runId)
      : [];
    if (group && !relatedGroups.length) relatedGroups.push(group);
    const groupStart = Math.min(...relatedGroups.map((entry) => Number(entry.startedAt) || Infinity));
    const groupEnd = Math.max(0, ...relatedGroups.flatMap((entry) => [
      Number(entry.finishedAt) || 0,
      ...(entry.items || []).map((item) => Number(item.finishedAt) || 0),
    ]));
    const startedAt = sameRunState && Number.isFinite(state.startedAt)
      ? state.startedAt
      : Number.isFinite(groupStart) ? groupStart : group?.startedAt;
    const finishedAt = sameRunState && Number.isFinite(state.finishedAt)
      ? state.finishedAt
      : groupEnd || undefined;
    const end = running ? now : finishedAt;
    refs.duration.textContent = !running && Number.isFinite(group?.durationMs)
      ? formatAgentWorkDuration(group.durationMs)
      : Number.isFinite(startedAt) && Number.isFinite(end)
        ? formatAgentWorkDuration(end - startedAt)
        : "";
    if (running && !refs.word) {
      refs.word = this.createWorkingWord();
      refs.header.replaceChildren(refs.word, refs.duration);
      refs.header.classList.remove("agent-work-header-complete");
      refs.header.classList.add("agent-work-header-running");
    } else if (!running && refs.word) {
      refs.word.remove();
      refs.word = null;
      refs.header.classList.remove("agent-work-header-running");
      refs.header.classList.add("agent-work-header-complete");
      const label = document.createElement("span");
      label.className = "agent-work-header-label";
      label.textContent = "Worked for";
      refs.header.insertBefore(label, refs.duration);
    }
  }

  syncAgentWorkTicker() {
    const session = this.getActiveSession();
    if (this.navigationView !== "conversation" || !this.isOpen || this.editor?.windowActive === false || !session?.isGenerating || !session.workState || session.workState.finishedAt || session.workState.runId !== session.runId) {
      this.stopAgentWorkTicker();
      return;
    }
    if (this.agentWorkTicker && this.agentWorkTickerSessionId === session.id) {
      this.updateWorkHeader(session, this.getActivityGroup(session, session.runId));
      return;
    }
    this.stopAgentWorkTicker();
    this.agentWorkTickerSessionId = session.id;
    this.updateWorkHeader(session, this.getActivityGroup(session, session.runId));
    this.agentWorkTicker = setInterval(() => {
      const active = this.getActiveSession();
      if (active?.id !== this.agentWorkTickerSessionId || !active.isGenerating) {
        this.stopAgentWorkTicker();
        return;
      }
      this.updateWorkHeader(active, this.getActivityGroup(active, active.runId));
    }, 1000);
  }

  stopAgentWorkTicker() {
    if (this.agentWorkTicker) clearInterval(this.agentWorkTicker);
    this.agentWorkTicker = null;
    this.agentWorkTickerSessionId = null;
  }

  describeModificationAggregate(item) {
    const running = item.status === "running";
    const files = Array.isArray(item.files) ? item.files : [];
    const target =
      files.length === 1
        ? files[0]
        : `${files.length} ${files.length === 1 ? "file" : "files"}`;
    const title = `${running ? "Modifying" : "Modified"} ${target || "files"}${running ? "…" : ""}`;
    const details = [];
    if (item.modificationCount > 1) {
      details.push(`${item.modificationCount} modifications`);
    }
    const additions = item.diffStats?.additions || 0;
    const deletions = item.diffStats?.deletions || 0;
    if (additions || deletions) details.push(`+${additions} −${deletions}`);
    if (item.failedModifications) {
      details.push(`${item.failedModifications} failed`);
      const lastError = item.errors?.[item.errors.length - 1];
      if (lastError) details.push(lastError);
    }
    return { title, detail: details.join(" · ") };
  }

  getActivityFileName(item, payload = {}) {
    const path =
      (typeof payload?.path === "string" && payload.path) ||
      (typeof item.args?.path === "string" && item.args.path) ||
      item.activePath ||
      "";
    return path.replace(/\\/g, "/").split("/").pop() || "file";
  }

  getActivityResultCount(payload = {}) {
    for (const value of [
      payload.totalMatches,
      payload.total,
      payload.count,
      payload.resultCount,
      payload.files,
    ]) {
      if (Number.isFinite(value)) return Math.max(0, value);
    }
    for (const value of [payload.results, payload.matches, payload.files]) {
      if (Array.isArray(value)) return value.length;
    }
    return null;
  }

  formatActivityCount(count, singular, plural = `${singular}s`) {
    if (count === 0) return `No ${plural}`;
    return `${count} ${count === 1 ? singular : plural}`;
  }

  getActivityError(result) {
    const error = result?.error ?? result?.result?.error;
    if (typeof error === "string") return error;
    if (typeof error?.message === "string") return error.message;
    return "The tool could not complete this action";
  }

  getToolActivityOutcome(toolName, result) {
    const payload = result?.result ?? result ?? {};
    if (toolName === "run_tests") {
      const status = payload?.status;
      if (status === "PASSED") return { status: "success" };
      if (["FAILED", "TIMEOUT", "EXECUTION_ERROR"].includes(status)) {
        return { status: "error" };
      }
      if (status === "ABORTED" || status === "EXECUTION_CANCELLED") {
        return { status: "cancelled" };
      }
      if (
        [
          "INVALID_TARGET",
          "RUNTIME_UNAVAILABLE",
          "DEPENDENCIES_UNAVAILABLE",
          "NO_TEST_RUNNER",
          "NO_TEST_ENVIRONMENT",
          "NO_TESTS",
          "MULTIPLE_PROJECTS",
          "UNSAVED_CHANGES",
        ].includes(status)
      ) {
        return { status: "warning" };
      }
    }
    return {
      status:
        result?.success === false || payload?.success === false
          ? "error"
          : "success",
    };
  }

  describeActivityItem(item, result = null) {
    const running = item.status === "running";
    const failed = item.status === "error";
    const warning = item.status === "warning";
    const payload = result?.result ?? result ?? {};
    const query = typeof item.query === "string"
      ? item.query.trim()
      : typeof item.args?.query === "string" ? item.args.query.trim() : "";
    const fileName = this.getActivityFileName(item, payload);
    const rangeStart = Number.isInteger(payload?.startLine)
      ? payload.startLine
      : Number.isInteger(item.args?.startLine)
        ? item.args.startLine
        : null;
    const rangeEnd = Number.isInteger(payload?.endLine)
      ? payload.endLine
      : Number.isInteger(item.args?.endLine)
        ? item.args.endLine
        : null;
    const delivered = payload?.deliveredRange;
    const readStart = Number.isInteger(delivered?.startLine)
      ? delivered.startLine
      : Number.isInteger(payload?.contentStartLine)
        ? payload.contentStartLine
        : rangeStart;
    const readEnd = Number.isInteger(delivered?.endLine)
      ? delivered.endLine
      : Number.isInteger(payload?.contentEndLine)
        ? payload.contentEndLine
        : rangeEnd;
    let title = "";
    let detail = "";

    switch (item.toolName) {
      case "run_tests": {
        const runner =
          payload?.runner?.name || payload?.strategy || "test runner";
        const target = payload?.target || item.args?.path || "project";
        if (running) {
          title = "Running tests…";
        } else if (payload?.status === "PASSED") {
          title = `Tests passed · ${target}`;
          detail = item.testSummary || `${runner} · ${target}`;
        } else if (payload?.status === "FAILED") {
          title = `Tests failed · ${target}`;
          const failure = Array.isArray(payload?.failures)
            ? payload.failures.find((entry) => entry?.message)
            : null;
          const failureText =
            failure?.message || payload?.summary?.message || "";
          detail = `${failureText || `${runner} · ${target}`}${payload?.outputPath ? ` · output: ${payload.outputPath}` : ""}`;
        } else if (payload?.status === "TIMEOUT") {
          title = "Tests timed out";
        } else if (payload?.status === "INVALID_TARGET") {
          title = "Test target not found";
          detail = "Choose an existing file or project.";
        } else if (payload?.status === "NO_TEST_RUNNER") {
          title = "No test runner available";
        } else if (payload?.status === "NO_TEST_ENVIRONMENT") {
          title = "No test environment";
          detail = "Create a standalone validation file";
        } else if (payload?.status === "NO_TESTS") {
          title = "No tests found";
        } else if (payload?.status === "RUNTIME_UNAVAILABLE") {
          title = "Test runtime unavailable";
        } else if (payload?.status === "DEPENDENCIES_UNAVAILABLE") {
          title = "Test dependencies unavailable";
        } else {
          title = warning ? "Unable to run tests" : "Tests unavailable";
        }
        break;
      }
      case "search_code":
        title = `${running ? "Searching" : "Searched"} workspace${query ? ` for "${query}"` : ""}${running ? "…" : ""}`;
        break;
      case "read_file":
        title = `${running ? "Reading" : "Read"} ${fileName}${running ? "…" : ""}`;
        if (
          !running &&
          !failed &&
          Number.isInteger(readStart) &&
          Number.isInteger(readEnd) &&
          (payload?.lineTruncated === true ||
            (Number.isInteger(payload?.contentStartColumn) &&
              payload.contentStartColumn > 0) ||
            Number.isInteger(payload?.nextStartColumn))
        ) {
          const startColumn = Number.isInteger(payload?.contentStartColumn)
            ? payload.contentStartColumn
            : 0;
          const endColumn = payload?.contentEndColumn;
          detail =
            readStart === readEnd && Number.isInteger(endColumn)
              ? `line ${readStart}, chars ${startColumn + 1}–${endColumn}`
              : `lines ${readStart}–${readEnd}, ending at char ${endColumn ?? "?"}`;
        } else if (readStart && readEnd)
          detail = `lines ${readStart}–${readEnd}`;
        else if (readStart) detail = `line ${readStart}`;
        break;
      case "get_project_map":
        title = `${running ? "Mapping" : "Mapped"} ${item.args?.path ? item.args.path : "project structure"}${running ? "…" : ""}`;
        if (!running) {
          const count = this.getActivityResultCount(payload);
          if (count !== null) detail = `${count}${payload?.truncated ? "+" : ""} ${count === 1 ? "file" : "files"}${payload?.truncated ? " · truncated" : ""}`;
        }
        break;
      case "get_changed_files": {
        title = "Reviewed changes";
        const count = this.getActivityResultCount(payload);
        if (count !== null) detail = `${count} ${count === 1 ? "file" : "files"}`;
        break;
      }
      case "get_diff": {
        title = "Reviewed diff";
        const additions = Number(payload?.additions ?? payload?.stats?.additions);
        const deletions = Number(payload?.deletions ?? payload?.stats?.deletions);
        if (Number.isFinite(additions) || Number.isFinite(deletions)) detail = `+${Number.isFinite(additions) ? additions : 0} −${Number.isFinite(deletions) ? deletions : 0}`;
        else if (payload?.reviewComplete === false || payload?.hasMore === true || payload?.truncated === true) detail = "More changes to review";
        break;
      }
      case "create_file":
        title = `${running ? "Creating" : "Created"} ${fileName}${running ? "…" : ""}`;
        break;
      case "write_file_chunk":
        title = `${running ? "Appending to" : "Appended to"} ${fileName}${running ? "…" : ""}`;
        if (!running && Number.isInteger(payload?.appendedChars)) {
          detail = `${payload.appendedChars} characters`;
        }
        break;
      case "rename_file": {
        const oldPath =
          typeof payload?.oldPath === "string"
            ? payload.oldPath
            : item.args?.path || "";
        const newPath =
          typeof payload?.newPath === "string"
            ? payload.newPath
            : item.args?.newPath || "";
        const oldName = oldPath.replace(/\\/g, "/").split("/").pop();
        const newName = newPath.replace(/\\/g, "/").split("/").pop();
        title = `${running ? "Renaming" : "Renamed"} ${oldName || "file"} → ${newName || "file"}${running ? "…" : ""}`;
        break;
      }
      case "modify_file":
        title = `${running ? "Modifying" : "Modified"} ${fileName}${running ? "…" : ""}`;
        break;
      case "delete_file":
        title = `${running ? "Deleting" : "Deleted"} ${fileName}${running ? "…" : ""}`;
        break;
      case "create_folder":
        title = `${running ? "Creating" : "Created"} folder ${item.args?.path || fileName}${running ? "…" : ""}`;
        break;
      case "delete_folder":
        title = `${running ? "Deleting" : "Deleted"} folder ${item.args?.path || fileName}${running ? "…" : ""}`;
        break;
      default: {
        const readableName = item.toolName.replace(/_/g, " ");
        title = `${running ? "Running" : "Ran"} ${readableName}${running ? "…" : ""}`;
      }
    }

    if (!running && !failed && item.type === "search") {
      const count = this.getActivityResultCount(payload);
      if (count !== null) detail = this.formatActivityCount(count, "result");
    } else if (!running && !failed && item.type === "list" && item.toolName !== "get_project_map") {
      const count = this.getActivityResultCount(payload);
      if (count !== null) detail = this.formatActivityCount(count, "file");
    } else if (!running && !failed && item.type === "edit") {
      const beforeText = payload?.beforeText;
      const afterText = payload?.afterText;
      if (typeof beforeText === "string" && typeof afterText === "string") {
        const stats = this.getLineDiffStats(
          beforeText ? beforeText.split("\n") : [],
          afterText ? afterText.split("\n") : [],
        );
        item.diffStats = stats;
        detail = `+${stats.additions} −${stats.deletions}`;
      }
    }

    if (failed && item.toolName !== "run_tests") {
      const failedAction = {
        search_code: `search workspace${query ? ` for "${query}"` : ""}`,
        read_file: `read ${fileName}`,
        get_project_map: "map project structure",
        create_file: `create ${fileName}`,
        rename_file: `rename ${this.getActivityFileName(item)}`,
        modify_file: `modify ${fileName}`,
        delete_file: `delete ${fileName}`,
      }[item.toolName];
      title = `Failed to ${failedAction || item.toolName.replace(/_/g, " ")}`;
      detail = this.getActivityError(result);
    }
    return { title, detail };
  }

  renderInputArea() {
    for (const key of [
      "input-context-escape",
      "input-context-outside-click",
      "input-model-menu-outside-click",
    ]) this.removeGlobalListener(key, true);

    const inputArea = document.createElement("div");
    inputArea.className = "agent-sidebar-input-area";

    const inputWrapper = document.createElement("div");
    inputWrapper.className = "agent-sidebar-input-wrapper";
    this.inputWrapperElement = inputWrapper;

    const textarea = document.createElement("textarea");
    textarea.className = "agent-sidebar-input";
    textarea.placeholder = "Describe what you want to build...";
    textarea.rows = 1;
    textarea.value = this.getActiveSession()?.draft || "";
    this.inputElement = textarea;

    textarea.addEventListener("input", () => {
      const session = this.getActiveSession();
      if (session) {
        session.draft = textarea.value;
      }
      this.autoResizeInput();
      this.updateView({
        renderSessionList: false,
        renderMessages: false,
        renderChanges: false,
      });
    });

    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.handleSendClick();
      }
    });

    inputWrapper.appendChild(textarea);

    const toolbar = document.createElement("div");
    toolbar.className = "agent-sidebar-input-toolbar";

    const contextList = document.createElement("div");
    contextList.className = "agent-sidebar-context-list";
    this.contextListElement = contextList;
    inputWrapper.appendChild(contextList);

    const positionSelectorMenu = (menu, anchor) => {
      const anchorRect = anchor.getBoundingClientRect();
      const edgePadding = 8;
      menu.style.position = "fixed";
      menu.style.top = "0px";
      menu.style.bottom = "auto";
      menu.style.left = `${anchorRect.left}px`;
      menu.style.right = "auto";

      this.scheduleSidebarAnimationFrame(() => {
        const menuRect = menu.getBoundingClientRect();
        const left = Math.max(edgePadding, Math.min(
          anchorRect.left,
          window.innerWidth - menuRect.width - edgePadding,
        ));
        menu.style.left = `${Math.max(edgePadding, left)}px`;
        const above = anchorRect.top - menuRect.height - 4;
        const below = anchorRect.bottom + 4;
        const preferredTop = above >= edgePadding ? above : below;
        const top = Math.max(edgePadding, Math.min(
          preferredTop,
          window.innerHeight - menuRect.height - edgePadding,
        ));
        menu.style.top = `${top}px`;
      });
    };

    const contextContainer = document.createElement("div");
    contextContainer.className = "agent-sidebar-context-container";
    const contextTrigger = document.createElement("button");
    contextTrigger.type = "button";
    contextTrigger.className = "agent-sidebar-context-trigger";
    contextTrigger.title = "Add context";
    contextTrigger.setAttribute("aria-label", "Add context");
    contextTrigger.setAttribute("aria-haspopup", "menu");
    contextTrigger.setAttribute("aria-expanded", "false");
    this.contextTriggerElement = contextTrigger;
    contextTrigger.innerHTML = '<i class="fi fi-rr-plus" aria-hidden="true"></i>';
    const contextMenu = document.createElement("div");
    contextMenu.className = "agent-sidebar-context-menu hidden";
    contextMenu.setAttribute("role", "menu");
    const rootNow = () => this.manualContextManager.workspaceRoot();
    const getActiveFile = () => this.editor.tabManager?.activeFile;
    const getSelectionText = () => {
      const selection = this.editor.selectController;
      return typeof selection?.getSelectedText === "function"
        ? selection.getSelectedText() : selection?.containsSelected;
    };
    const createAction = (label, icon, disabled, callback, danger = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "agent-sidebar-context-menu-item";
      if (danger) button.classList.add("danger");
      button.setAttribute("role", "menuitem");
      button.disabled = Boolean(disabled);
      const glyph = document.createElement("i"); glyph.className = icon;
      const text = document.createElement("span"); text.textContent = label;
      button.append(glyph, text);
      button.addEventListener("click", async () => {
        if (button.disabled) return;
        contextMenu.classList.add("hidden");
        await callback();
      });
      contextMenu.appendChild(button);
      return button;
    };
    const addFileAction = createAction("Add File...", "fi fi-rr-file", !rootNow(), async () => {
      const root = rootNow(); if (!root) return;
      const sessionId = this.activeSessionId;
      this.editor.quickPanel?.open({
        id: "agent-manual-context-file", mode: "pick", title: "Add File to Context",
        placeholder: "Search files...", items: () => this.manualContextManager.getFileEntries(root),
        reloadOnInput: false, renderLimit: 120, preserveLabelCase: true,
        filterItems: (items, query) => items.filter((item) => item.label.toLowerCase().includes(query)),
        emptyMessage: "No matching files.",
        onAccept: async (item) => {
          const session = this.getSession(sessionId);
          if (!session || !NCEPath.equals(root, rootNow()) || session.isGenerating) return;
          const language = await this.editor.highlightController?.detectLanguage?.(item.data.name);
          this.manualContextManager.addFile(session, { workspaceRoot: root,
            relativePath: item.data.path, name: item.data.name,
            language: language?.id || language || "text" });
          this.renderManualContext(); this.focusInput();
        },
      });
    });
    const addFolderAction = createAction("Add Folder...", "fi fi-rr-folder", !rootNow(), async () => {
      const root = rootNow(); if (!root) return;
      const sessionId = this.activeSessionId;
      this.editor.quickPanel?.open({
        id: "agent-manual-context-folder", mode: "pick", title: "Add Folder to Context",
        placeholder: "Search folders...", items: () => this.manualContextManager.getFolderEntries(root),
        reloadOnInput: false, renderLimit: 120, preserveLabelCase: true,
        filterItems: (items, query) => items.filter((item) => item.label.toLowerCase().includes(query)),
        emptyMessage: "No matching folders.",
        onAccept: (item) => {
          const session = this.getSession(sessionId);
          if (!session || !NCEPath.equals(root, rootNow()) || session.isGenerating) return;
          this.manualContextManager.addFolder(session, item.data.path);
          this.renderManualContext(); this.focusInput();
        },
      });
    });
    contextMenu.appendChild(document.createElement("div")).className = "agent-sidebar-context-menu-separator";
    const currentFileAction = createAction("Current File", "fi fi-rr-file-code", !getActiveFile()?.path, () => {
      const file = getActiveFile(); if (!file) return;
      const root = rootNow();
      const relativePath = root && file.path && NCEPath.isInside(file.path, root)
        ? NCEPath.normalize(file.path).slice(NCEPath.normalize(root).length).replace(/^\//, "") : null;
      this.manualContextManager.addFile(this.getActiveSession(), { absolutePath: file.path,
        relativePath, workspaceRoot: relativePath ? root : null, name: file.name,
        language: file.language?.id || file.language || "text" });
      this.renderManualContext(); this.focusInput();
    });
    const currentSelectionAction = createAction("Current Selection", "fi fi-rr-select",
      !(typeof getSelectionText() === "string" && getSelectionText().trim()), () => {
        this.manualContextManager.addSelection(this.getActiveSession());
        this.renderManualContext(); this.focusInput();
      });
    contextMenu.appendChild(document.createElement("div")).className = "agent-sidebar-context-menu-separator";
    const clearContextAction = createAction("Clear Context", "fi fi-rr-trash", true, () => {
      this.manualContextManager.clear(this.getActiveSession()); this.renderManualContext(); this.focusInput();
    }, true);
    document.body.appendChild(contextMenu);
    this.contextMenuElement = contextMenu;
    this.contextActions = { addFileAction, addFolderAction, currentFileAction, currentSelectionAction, clearContextAction };
    contextTrigger.addEventListener("click", (event) => {
      event.stopPropagation();
      dropdownMenu?.classList.add("hidden");
      modeMenu?.classList.add("hidden");
      addFileAction.disabled = !rootNow(); addFolderAction.disabled = !rootNow();
      currentFileAction.disabled = !getActiveFile()?.path;
      currentSelectionAction.disabled = !(typeof getSelectionText() === "string" && getSelectionText().trim());
      clearContextAction.disabled = !this.getActiveSession()?.manualContext?.length || Boolean(this.getActiveSession()?.isGenerating);
      const opening = contextMenu.classList.contains("hidden");
      contextMenu.classList.toggle("hidden", !opening);
      contextTrigger.setAttribute("aria-expanded", String(opening));
      if (opening) positionSelectorMenu(contextMenu, contextTrigger);
    });
    contextContainer.appendChild(contextTrigger);
    contextContainer.addEventListener("click", (event) => event.stopPropagation());
    toolbar.appendChild(contextContainer);
    this.contextMenuEscapeHandler = (event) => {
      if (event.key === "Escape" && !contextMenu.classList.contains("hidden")) {
        contextMenu.classList.add("hidden"); contextTrigger.setAttribute("aria-expanded", "false"); this.focusInput();
      }
    };
    this.contextMenuOutsideClickHandler = (event) => {
      if (!contextContainer.contains(event.target) && !contextMenu.contains(event.target)) {
        contextMenu.classList.add("hidden");
        contextTrigger.setAttribute("aria-expanded", "false");
      }
    };
    this.registerGlobalListener(
      "input-context-escape",
      document,
      "keydown",
      this.contextMenuEscapeHandler,
    );
    this.registerGlobalListener(
      "input-context-outside-click",
      document,
      "click",
      this.contextMenuOutsideClickHandler,
    );

    const modeDropdownContainer = document.createElement("div");
    modeDropdownContainer.className =
      "agent-sidebar-model-dropdown-container agent-sidebar-mode-selector";

    const modeTrigger = document.createElement("button");
    modeTrigger.type = "button";
    modeTrigger.className =
      "agent-sidebar-model-trigger agent-sidebar-mode-trigger";
    const currentAgent = AgentAI.getAgent(this.currentAgentId);
    modeTrigger.title = `Mode: ${currentAgent?.name || "Mode"}`;
    modeTrigger.setAttribute("aria-label", modeTrigger.title);
    modeTrigger.innerHTML = '<i class="fi fi-rr-settings-sliders"></i>';

    const modeMenu = document.createElement("div");
    modeMenu.className =
      "agent-sidebar-model-menu agent-sidebar-mode-menu hidden";
    const modeList = document.createElement("div");
    modeList.className = "agent-sidebar-model-list";
    modeMenu.appendChild(modeList);
    document.body.appendChild(modeMenu);

    const renderModes = () => {
      modeList.innerHTML = "";
      for (const mode of AgentAI.getAgents()) {
        const item = document.createElement("div");
        item.className = "agent-sidebar-model-item";
        if (mode.id === this.currentAgentId) item.classList.add("active");

        const icon = document.createElement("i");
        icon.className = "fi fi-rr-check";
        icon.style.opacity = mode.id === this.currentAgentId ? "1" : "0";

        const textWrap = document.createElement("div");
        textWrap.style.display = "flex";
        textWrap.style.flexDirection = "column";

        const name = document.createElement("span");
        name.textContent = mode.name;
        textWrap.appendChild(name);
        item.append(icon, textWrap);

        item.addEventListener("click", () => {
          const resolved = AgentAI.resolve(
            mode.id,
            this.currentProviderId,
            this.currentModel,
          );
          this.currentAgentId = mode.id;
          this.agent.setModel(this.currentModel);
          this.agent.setSystemPrompt(resolved.systemPrompt);
          this.agent.setConfig(resolved);
          modeTrigger.title = `Mode: ${mode.name}`;
          modeTrigger.setAttribute("aria-label", modeTrigger.title);
          renderModes();
          modeMenu.classList.add("hidden");
          this.editor.statesManager?.save();
        });
        modeList.appendChild(item);
      }
    };

    renderModes();
    modeTrigger.addEventListener("click", (event) => {
      event.stopPropagation();
      dropdownMenu?.classList.add("hidden");
      contextMenu.classList.add("hidden");
      contextTrigger.setAttribute("aria-expanded", "false");
      modeMenu.classList.toggle("hidden");
      if (!modeMenu.classList.contains("hidden")) {
        positionSelectorMenu(modeMenu, modeDropdownContainer);
      }
    });
    modeDropdownContainer.addEventListener("click", (event) =>
      event.stopPropagation(),
    );
    modeDropdownContainer.appendChild(modeTrigger);
    toolbar.appendChild(modeDropdownContainer);

    const modelDropdownContainer = document.createElement("div");
    modelDropdownContainer.className =
      "agent-sidebar-model-dropdown-container agent-sidebar-model-selector";

    const triggerBtn = document.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.className =
      "agent-sidebar-model-trigger agent-sidebar-model-trigger-button";

    const hiddenModels = new Set(
      typeof SETTINGS_GET === "function"
        ? SETTINGS_GET("agent.hiddenModels") || []
        : [],
    );
    const allModels = AgentAI.getModels().map((entry) => ({
        id: entry.modelId,
        name: entry.modelName,
        providerId: entry.providerId,
        providerName: entry.providerName,
        baseURL: entry.provider.baseURL,
        apiKey: entry.provider.apiKey,
      }));
    const availableModels = allModels.filter(
      (model) => !hiddenModels.has(AgentAI.getModelKey(model.providerId, model.id)),
    );

    const currentModelObj =
      allModels.find(
        (m) =>
          m.id === this.currentModel && m.providerId === this.currentProviderId,
      ) ||
      availableModels[0];
    const currentDisplayName = currentModelObj
      ? currentModelObj.name
      : this.currentModel;

    triggerBtn.title = `Model: ${currentDisplayName}`;
    triggerBtn.setAttribute("aria-label", triggerBtn.title);
    triggerBtn.innerHTML = '<i class="fi fi-rr-robot"></i>';

    const dropdownMenu = document.createElement("div");
    dropdownMenu.className = "agent-sidebar-model-menu hidden";

    const searchBox = document.createElement("input");
    searchBox.type = "text";
    searchBox.className = "agent-sidebar-model-search";
    searchBox.placeholder = "Search models";
    dropdownMenu.appendChild(searchBox);

    const listContainer = document.createElement("div");
    listContainer.className = "agent-sidebar-model-list";
    dropdownMenu.appendChild(listContainer);
    document.body.appendChild(dropdownMenu);

    const renderModelsList = (filterText = "") => {
      listContainer.innerHTML = "";
      const filtered = availableModels.filter(
        (m) =>
          m.name.toLowerCase().includes(filterText.toLowerCase()) ||
          m.id.toLowerCase().includes(filterText.toLowerCase()) ||
          m.providerName.toLowerCase().includes(filterText.toLowerCase()),
      );

      filtered.forEach((m) => {
        const item = document.createElement("div");
        item.className = "agent-sidebar-model-item";
        const isActive =
          m.id === this.currentModel && m.providerId === this.currentProviderId;
        if (isActive) item.classList.add("active");

        const checkIcon = document.createElement("i");
        checkIcon.className = "fi fi-rr-check";
        checkIcon.style.opacity = isActive ? "1" : "0";

        const textWrap = document.createElement("div");
        textWrap.className = "agent-sidebar-model-item-content";

        const titleSpan = document.createElement("span");
        titleSpan.textContent = m.name;

        const subSpan = document.createElement("span");
        subSpan.className = "agent-sidebar-model-provider";
        subSpan.textContent = m.providerName;

        textWrap.appendChild(titleSpan);
        textWrap.appendChild(subSpan);

        item.appendChild(checkIcon);
        item.appendChild(textWrap);

        item.addEventListener("click", () => {
          this.currentModel = m.id;
          this.currentProviderId = m.providerId;

          this.agent.setProvider(
            this.providerWithApiKeyState(AgentAI.getProvider(m.providerId)),
          );
          this.agent.setModel(m.id);
          const resolved = AgentAI.resolve(
            this.currentAgentId,
            m.providerId,
            m.id,
          );
          this.agent.setConfig(resolved);
          this.agent.setSystemPrompt(resolved.systemPrompt);

          this.editor.statesManager?.save();

          triggerBtn.title = `Model: ${m.name}`;
          triggerBtn.setAttribute("aria-label", triggerBtn.title);
          renderModelsList();
          dropdownMenu.classList.add("hidden");
        });

        listContainer.appendChild(item);
      });
      const separator = document.createElement("div");
      separator.className = "agent-sidebar-model-separator";
      listContainer.appendChild(separator);

      const manageItem = document.createElement("div");
      manageItem.className = "agent-sidebar-model-manage";
      manageItem.textContent = "Manage Models...";
      manageItem.addEventListener("click", async (event) => {
        event.stopPropagation();
        dropdownMenu.classList.add("hidden");
        await this.editor.openSettings?.("Agent");
      });
      listContainer.appendChild(manageItem);
    };

    this.refreshModelSelector = () => {
      const hidden = new Set(
        typeof SETTINGS_GET === "function"
          ? SETTINGS_GET("agent.hiddenModels") || []
          : [],
      );
      const enabled = allModels.filter(
        (model) => !hidden.has(AgentAI.getModelKey(model.providerId, model.id)),
      );
      availableModels.splice(0, availableModels.length, ...enabled);

      const currentModelObj =
        allModels.find(
          (model) =>
            model.id === this.currentModel &&
            model.providerId === this.currentProviderId,
        ) || availableModels[0];
      const currentDisplayName = currentModelObj
        ? currentModelObj.name
        : this.currentModel;
      triggerBtn.title = `Model: ${currentDisplayName}`;
      triggerBtn.setAttribute("aria-label", triggerBtn.title);
      renderModelsList(searchBox.value || "");
    };

    renderModelsList();

    searchBox.addEventListener("input", (e) => {
      renderModelsList(e.target.value);
    });

    triggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      modeMenu.classList.add("hidden");
      contextMenu.classList.add("hidden");
      contextTrigger.setAttribute("aria-expanded", "false");
      dropdownMenu.classList.toggle("hidden");
      if (!dropdownMenu.classList.contains("hidden")) {
        positionSelectorMenu(dropdownMenu, modelDropdownContainer);
        searchBox.value = "";
        renderModelsList();
        searchBox.focus();
      }
    });

    this.modelMenuOutsideClickHandler = (e) => {
      if (
        !modelDropdownContainer.contains(e.target) &&
        !modeDropdownContainer.contains(e.target) &&
        !dropdownMenu.contains(e.target) &&
        !modeMenu.contains(e.target)
      ) {
        dropdownMenu.classList.add("hidden");
        modeMenu.classList.add("hidden");
      }
    };
    this.registerGlobalListener(
      "input-model-menu-outside-click",
      document,
      "click",
      this.modelMenuOutsideClickHandler,
    );

    modelDropdownContainer.appendChild(triggerBtn);

    toolbar.appendChild(modelDropdownContainer);

    const sendButton = document.createElement("button");
    sendButton.type = "button";
    sendButton.className = "agent-sidebar-send";
    sendButton.title = "Send";

    const sendIcon = document.createElement("i");
    sendIcon.className = "fi fi-rr-arrow-up";
    sendButton.appendChild(sendIcon);

    sendButton.addEventListener("click", () => {
      this.handleSendClick();
    });

    this.sendButton = sendButton;
    toolbar.appendChild(sendButton);

    inputWrapper.appendChild(toolbar);
    inputArea.appendChild(inputWrapper);

    const sessionInfoButton = document.createElement("button");
    sessionInfoButton.type = "button";
    sessionInfoButton.className = "agent-sidebar-session-info-button";
    sessionInfoButton.title = "Session info";
    sessionInfoButton.setAttribute("aria-label", "Session info");
    sessionInfoButton.innerHTML =
      '<i class="fi fi-rr-info"></i><span>Session Info</span>';
    sessionInfoButton.addEventListener("click", () => this.toggleSessionInfo());
    this.sessionInfoButton = sessionInfoButton;
    inputArea.appendChild(sessionInfoButton);

    const hint = document.createElement("div");
    hint.className = "agent-sidebar-hint";
    this.hintElement = hint;
    inputArea.appendChild(hint);

    return inputArea;
  }

  getConversationMessageWindowIndex(session) {
    if (!session) return { entries: [], indexByMessage: new WeakMap() };
    if (!this.conversationMessageIndexes)
      this.conversationMessageIndexes = new WeakMap();
    this.ensureSessionSegments(session);
    const messages = Array.isArray(session.messages) ? session.messages : [];
    let index = this.conversationMessageIndexes.get(session);
    const rebuild = !index || index.sourceMessages !== messages ||
      index.sourceLength > messages.length;
    if (rebuild) {
      index = {
        sourceMessages: messages,
        sourceLength: 0,
        entries: [],
        indexByMessage: new WeakMap(),
      };
      this.editor?.performanceMetrics?.increment(
        "agent.messageWindow.cacheRebuilds",
      );
    }

    const start = rebuild ? 0 : index.sourceLength;
    let appended = 0;
    for (let messageIndex = start; messageIndex < messages.length; messageIndex += 1) {
      const message = messages[messageIndex];
      if (message?.type === "reasoning" || message?.role === "reasoning")
        continue;
      if (!message || typeof message !== "object") continue;
      if (!index.indexByMessage.has(message)) {
        index.indexByMessage.set(message, index.entries.length);
        index.entries.push(message);
        appended += 1;
      }
    }
    index.sourceLength = messages.length;
    this.conversationMessageIndexes.set(session, index);
    if (appended > 0 && !rebuild) {
      this.editor?.performanceMetrics?.increment(
        "agent.messageWindow.incrementalEntries",
        appended,
      );
    }
    return index;
  }

  getConversationMessageEntries(session) {
    return this.getConversationMessageWindowIndex(session).entries;
  }

  getConversationWindowState(session, messageCount) {
    if (!this.messageWindowStates) this.messageWindowStates = new Map();
    const sessionId = session?.id || "";
    let state = this.messageWindowStates.get(sessionId);
    if (!state) {
      const windowSize = Math.min(
        AgentSidebar.MESSAGE_WINDOW_SIZE,
        messageCount,
      );
      state = {
        start: Math.max(0, messageCount - windowSize),
        end: messageCount,
        windowSize,
        followLatest: true,
        totalMessages: messageCount,
        scrollTop: null,
      };
      this.messageWindowStates.set(sessionId, state);
    } else {
      state.windowSize = Math.max(
        1,
        Math.min(
          AgentSidebar.MESSAGE_WINDOW_MAX_SIZE,
          Number(state.windowSize) || AgentSidebar.MESSAGE_WINDOW_SIZE,
        ),
      );
      if (state.followLatest) {
        state.end = messageCount;
        state.start = Math.max(0, messageCount - state.windowSize);
      } else {
        state.start = Math.max(0, Math.min(state.start, messageCount));
        state.end = Math.max(state.start, Math.min(state.end, messageCount));
      }
      state.totalMessages = messageCount;
    }
    return state;
  }

  createConversationWindowButton(direction, session, messageCount) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-sidebar-message-window-control";
    button.dataset.agentWindowAction = direction;
    button.textContent = direction === "older"
      ? `Load ${messageCount} earlier messages`
      : `Show ${messageCount} newer messages`;
    button.setAttribute("aria-label", button.textContent);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.loadConversationMessageChunk(direction, session.id);
    });
    return button;
  }

  createConversationMessageRow(session, message, index) {
    const isActivity = message?.role === "activity" || message?.type === "activity";
    if (
      !isActivity &&
      message?.role === "agent" &&
      (message.hasErrors === true || message.status === "error")
    ) {
      const errorRow = this.createErrorStateRow(session, message);
      errorRow.classList.add("agent-state-row-message");
      errorRow.dataset.agentMessageIndex = String(index);
      errorRow._agentConversationMessage = message;
      errorRow._agentConversationSession = session;
      return errorRow;
    }
    const row = isActivity
      ? this.createActivityElement(message)
      : this.createMessageElement(message);
    if (!isActivity && message?.contextWarning) {
      const stack = document.createElement("div");
      stack.className = "agent-message-stack";
      stack.append(
        row,
        this.createAgentStateRow(this.contextStateSpec(message.contextWarning)),
      );
      stack.dataset.agentMessageIndex = String(index);
      stack._agentConversationMessage = message;
      stack._agentConversationSession = session;
      return stack;
    }
    if (!row.dataset) row.dataset = {};
    row.dataset.agentMessageIndex = String(index);
    row._agentConversationMessage = message;
    row._agentConversationSession = session;
    return row;
  }

  releaseConversationMessageRow(row) {
    if (!row) return;
    const markdownElements = [
      ...(row.classList?.contains("agent-sidebar-markdown") ? [row] : []),
      ...(row.querySelectorAll?.(".agent-sidebar-markdown") || []),
    ];
    for (const element of markdownElements)
      this.markdownRenderer?.destroy?.(element);

    const message = row._agentConversationMessage;
    if (message) {
      this.messageElements?.delete?.(message);
      this.activityElements?.delete?.(message);
      for (const item of message.items || [])
        this.activityItemElements?.delete?.(item.id);
    }
    const session = row._agentConversationSession;
    const workRefs = session && this.workLogElements?.get?.(session);
    if (workRefs?.row === row) this.workLogElements.delete(session);
    row.remove?.();
  }

  updateConversationWindowControls(session, entries = null) {
    const controls = this.messageWindowControls;
    if (!controls || controls.sessionId !== session?.id || !this.messagesElement)
      return;
    const messages = entries || this.getConversationMessageEntries(session);
    const state = this.getConversationWindowState(session, messages.length);
    if (state.start > 0) {
      if (!controls.older) {
        controls.older = this.createConversationWindowButton(
          "older",
          session,
          state.start,
        );
        const firstMessage = [...this.messagesElement.children].find((child) =>
          child.dataset?.agentMessageIndex !== undefined,
        );
        this.messagesElement.insertBefore(controls.older, firstMessage || null);
      } else {
        controls.older.textContent = `Load ${state.start} earlier messages`;
        controls.older.setAttribute("aria-label", controls.older.textContent);
      }
    } else if (controls.older) {
      controls.older.remove();
      controls.older = null;
    }

    const newerCount = messages.length - state.end;
    if (newerCount > 0) {
      if (!controls.newer) {
        controls.newer = this.createConversationWindowButton(
          "newer",
          session,
          newerCount,
        );
        this.messagesElement.appendChild(controls.newer);
      } else {
        controls.newer.textContent = `Show ${newerCount} newer messages`;
        controls.newer.setAttribute("aria-label", controls.newer.textContent);
      }
    } else if (controls.newer) {
      controls.newer.remove();
      controls.newer = null;
    }
  }

  renderConversationMessageIfVisible(session, message, shouldFollow = false) {
    if (
      !session || session.id !== this.activeSessionId ||
      !this.messagesElement
    ) return false;
    const windowIndex = this.getConversationMessageWindowIndex(session);
    const entries = windowIndex.entries;
    const state = this.getConversationWindowState(session, entries.length);
    if (shouldFollow) state.followLatest = true;
    this.editor?.performanceMetrics?.increment(
      "agent.messageWindow.streamingLookups",
    );
    const index = windowIndex.indexByMessage.get(message) ?? -1;
    if (index < 0 || index < state.start || index >= state.end) {
      this.updateConversationWindowControls(session, entries);
      return false;
    }

    this.removeEmptyState();
    let row = this.messageElements?.get?.(message)?.row ||
      this.activityElements?.get?.(message)?.row || null;
    if (!row?.isConnected) {
      row = this.createConversationMessageRow(session, message, index);
      const reference = [...this.messagesElement.children].find((child) =>
        Number(child.dataset?.agentMessageIndex) > index,
      ) || this.messageWindowControls?.newer || null;
      this.messagesElement.insertBefore(row, reference);
    } else {
      row.dataset.agentMessageIndex = String(index);
      row._agentConversationMessage = message;
      row._agentConversationSession = session;
    }

    for (const child of [...this.messagesElement.children]) {
      const childIndex = Number(child.dataset?.agentMessageIndex);
      if (
        Number.isInteger(childIndex) &&
        (childIndex < state.start || childIndex >= state.end)
      ) this.releaseConversationMessageRow(child);
    }
    this.updateConversationWindowControls(session, entries);
    return true;
  }

  loadConversationMessageChunk(direction, sessionId) {
    const session = this.getSession(sessionId);
    if (
      !session || session.id !== this.activeSessionId ||
      !this.messagesElement
    ) return false;
    const entries = this.getConversationMessageEntries(session);
    const state = this.getConversationWindowState(session, entries.length);
    const oldStart = state.start;
    const oldEnd = state.end;
    let nextStart = oldStart;
    let nextEnd = oldEnd;
    const chunkSize = AgentSidebar.MESSAGE_WINDOW_CHUNK_SIZE;

    if (direction === "older") {
      if (oldStart === 0) return false;
      nextStart = Math.max(0, oldStart - chunkSize);
      nextEnd = Math.min(oldEnd, nextStart + AgentSidebar.MESSAGE_WINDOW_MAX_SIZE);
      state.followLatest = false;
    } else {
      if (oldEnd >= entries.length) return false;
      nextEnd = Math.min(entries.length, oldEnd + chunkSize);
      const nextSize = Math.min(
        AgentSidebar.MESSAGE_WINDOW_MAX_SIZE,
        Math.max(oldEnd - oldStart, nextEnd - oldEnd + oldEnd - oldStart),
      );
      nextStart = Math.max(0, nextEnd - nextSize);
      state.followLatest = nextEnd === entries.length;
    }

    const anchorIndex = direction === "older"
      ? oldStart
      : Math.max(oldStart, nextStart);
    const anchor = [...this.messagesElement.children].find((child) =>
      Number(child.dataset?.agentMessageIndex) === anchorIndex,
    );
    const anchorTop = anchor?.getBoundingClientRect?.().top;
    state.start = nextStart;
    state.end = nextEnd;
    state.windowSize = Math.max(1, nextEnd - nextStart);
    state.totalMessages = entries.length;

    if (direction === "older") {
      const reference = anchor || this.messageWindowControls?.newer || null;
      for (let index = nextStart; index < oldStart; index += 1) {
        const row = this.createConversationMessageRow(session, entries[index], index);
        this.messagesElement.insertBefore(row, reference);
      }
    } else {
      const reference = this.messageWindowControls?.newer || null;
      for (let index = oldEnd; index < nextEnd; index += 1) {
        const row = this.createConversationMessageRow(session, entries[index], index);
        this.messagesElement.insertBefore(row, reference);
      }
    }

    for (const child of [...this.messagesElement.children]) {
      const index = Number(child.dataset?.agentMessageIndex);
      if (
        Number.isInteger(index) &&
        (index < nextStart || index >= nextEnd)
      ) this.releaseConversationMessageRow(child);
    }
    this.updateConversationWindowControls(session, entries);
    if (direction === "newer" && state.followLatest) {
      this.scrollMessagesToBottom();
    } else if (anchor && anchor.isConnected && Number.isFinite(anchorTop)) {
      const nextAnchorTop = anchor.getBoundingClientRect().top;
      this.messagesElement.scrollTop += nextAnchorTop - anchorTop;
      state.scrollTop = this.messagesElement.scrollTop;
      this.messagesScroller?.updateMetrics();
      this.messagesScroller?.refresh();
    }
    return true;
  }

  handleMessagesScroll() {
    const session = this.getActiveSession();
    if (!session || !this.messagesElement) return;
    const state = this.messageWindowStates?.get(session.id);
    if (!state) return;
    const distanceFromBottom = this.messagesElement.scrollHeight -
      this.messagesElement.scrollTop - this.messagesElement.clientHeight;
    state.followLatest = distanceFromBottom < 48 &&
      state.end === state.totalMessages;
    state.scrollTop = this.messagesElement.scrollTop;
  }

  captureConversationFollow(session) {
    if (!session || session.id !== this.activeSessionId || !this.messagesElement)
      return false;
    const state = this.messageWindowStates?.get(session.id);
    const shouldFollow = this.shouldAutoScrollMessages() &&
      (!state || state.end >= state.totalMessages);
    if (state) state.followLatest = shouldFollow;
    return shouldFollow;
  }

  showLatestConversation(session, resetWindowSize = false) {
    if (!session || session.id !== this.activeSessionId) return;
    const entries = this.getConversationMessageEntries(session);
    const state = this.getConversationWindowState(session, entries.length);
    if (resetWindowSize)
      state.windowSize = Math.min(AgentSidebar.MESSAGE_WINDOW_SIZE, entries.length);
    state.followLatest = true;
    state.end = entries.length;
    state.start = Math.max(0, entries.length - state.windowSize);
  }

  renderMessages(container) {
    this.stopAgentWorkTicker();
    this.thinkingStateRow = null;
    for (const child of [...(container.children || [])])
      this.releaseConversationMessageRow(child);
    container.replaceChildren();
    this.messageWindowControls = null;

    const session = this.getActiveSession();
    this.renderedMessageSessionId = session?.id || null;

    if (!session || (session.messages.length === 0 && !session.isGenerating)) {
      if (this.conversationLoadError && (!session || session.persisted === true)) {
        container.appendChild(this.createAgentStateRow(this.conversationStateSpec(), {
          retry: () => this.retryConversationLoad(),
        }));
      } else {
        container.appendChild(this.createEmptyState());
      }
      this.updateReasoningControl(session);
      return;
    }
    const entries = this.getConversationMessageEntries(session);
    const state = this.getConversationWindowState(session, entries.length);
    const controls = { sessionId: session.id, older: null, newer: null };
    this.messageWindowControls = controls;
    if (state.start > 0) {
      controls.older = this.createConversationWindowButton(
        "older",
        session,
        state.start,
      );
      container.appendChild(controls.older);
    }

    let currentRunActivityItems = 0;
    for (const message of session.messages) {
      if (
        (message?.role === "activity" || message?.type === "activity") &&
        message.runId === session.runId
      ) currentRunActivityItems += (message.items || []).length;
    }
    for (let index = state.start; index < state.end; index += 1) {
      const row = this.createConversationMessageRow(session, entries[index], index);
      container.appendChild(row);
    }

    if (session.isGenerating && session.workState?.runId === session.runId && currentRunActivityItems === 0)
      this.renderThinkingState(session);

    if (session.queue && session.queue.length > 0) {
      session.queue.forEach((queuedContent, index) => {
        container.appendChild(
          this.createMessageElement(
            { role: "user", content: queuedContent },
            {
              queued: true,
              onCancel: () => this.cancelQueuedMessage(session.id, index),
            },
          ),
        );
      });
    }
    const newerCount = entries.length - state.end;
    if (newerCount > 0) {
      controls.newer = this.createConversationWindowButton(
        "newer",
        session,
        newerCount,
      );
      container.appendChild(controls.newer);
    }
    this.syncAgentWorkTicker();
    this.updateReasoningControl(session);
  }

  removeEmptyState() {
    this.messagesElement
      ?.querySelector?.(":scope > .agent-sidebar-empty-state")
      ?.remove();
  }

  createActivityElement(group, options = {}) {
    const session = this.getSession(group.sessionId) ||
      (this.sessions || []).find((entry) => (entry.messages || []).includes(group)) || null;
    if (session && !group.sessionId) group.sessionId = session.id;
    const workLog = session && this.workLogElements.get(session);
    // The work log is stored per session for the live duration ticker, but its
    // DOM row belongs to one specific run. Never let a later run replace the
    // previous run's row while the session-level reference is being updated.
    const pending = workLog &&
      (!workLog.group || workLog.group.runId === group.runId)
      ? workLog
      : null;
    const pendingRow = pending?.row;
    const row = document.createElement("div");
    row.className = "agent-work-log";
    row.dataset.runId = String(group.runId);
    const includeHeader = options.includeHeader !== false;
    const header = includeHeader
      ? pending?.row?.isConnected && pending.header
        ? pending.header
        : this.createWorkHeader(session, group)
      : null;
    if (header) row.appendChild(header);
    const list = document.createElement("ul");
    list.className = "agent-work-tree";
    list.setAttribute("aria-label", "Agent activity");
    row.appendChild(list);
    this.activityElements.set(group, {
      row,
      list,
      header,
      workRefs: header && session ? this.workLogElements.get(session) : null,
    });
    if (pendingRow?.isConnected && pendingRow !== row) pendingRow.replaceWith(row);
    const refs = session && this.workLogElements.get(session);
    if (
      refs && includeHeader &&
      (!refs.group || refs.group.runId === group.runId)
    ) {
      refs.row = row;
      refs.group = group;
    }
    this.updateActivityHeader(group);
    return row;
  }

  getActivityNodeGroups(group) {
    const categoryFor = (item) => {
      if (item.type === "approval") return "approval";
      if (item.type === "model") return "model";
      if (item.toolName === "search_code") return "search";
      if (item.toolName === "read_file") return "read";
      if (item.toolName === "get_project_map") return "map";
      if (item.toolName === "run_tests") return "tests";
      if (["get_changed_files", "get_diff"].includes(item.toolName)) return "review";
      if (["create_file", "write_file_chunk", "rename_file", "delete_file", "modify_file", "create_folder", "delete_folder"].includes(item.toolName)) return "mutation";
      return "action";
    };
    const result = [];
    for (const item of (group?.items || []).filter((entry) => entry.toolName !== "task_complete")) {
      const category = categoryFor(item);
      const previous = result.at(-1);
      if (previous?.category === category && ["search", "read", "map", "tests", "review", "mutation"].includes(category)) previous.items.push(item);
      else result.push({ category, items: [item] });
    }
    return result;
  }

  getActivityNodeChildren(node) {
    const items = node.items || [];
    if (node.category === "search") return items.map((item) => {
      const query = item.query || item.args?.query || item.title?.match(/\sfor\s+"([^"]+)"/)?.[1];
      return { item, label: query ? `"${String(query).trim()}"` : "Search", detail: item.detail };
    });
    if (node.category === "read") {
      if (items.length === 1) {
        const item = items[0];
        if (item.status === "error" || item.status === "warning") return [{ item, label: item.title, detail: item.detail }];
        return item.detail ? [{ item, label: item.detail }] : [];
      }
      return items.map((item) => ({ item, label: item.title.replace(/^(?:Failed to read|Read|Reading)\s+/i, ""), detail: item.detail }));
    }
    if (node.category === "map") return items[0]?.detail ? [{ item: items[0], label: items[0].detail }] : [];
    if (node.category === "mutation") {
      const byFile = new Map();
      for (const item of items) {
        if (item.aggregate === "modifications" && Array.isArray(item.files) && item.files.length) {
          for (const name of item.files) byFile.set(String(name), { item, label: `Edited ${name}`, count: 1, stats: null, statsCount: 0 });
          continue;
        }
        const key = String(item.args?.path || item.path || this.mutationChildLabel(item)).replace(/\\/g, "/");
        const entry = byFile.get(key) || { item, label: this.mutationChildLabel(item), count: 0, stats: null, statsCount: 0 };
        entry.count += 1;
        const stats = this.activityItemDiffStats(item);
        if (stats) {
          entry.statsCount += 1;
          entry.stats = { additions: (entry.stats?.additions || 0) + stats.additions, deletions: (entry.stats?.deletions || 0) + stats.deletions };
        }
        byFile.set(key, entry);
      }
      return [...byFile.values()].map((entry) => ({ ...entry, stats: entry.count === entry.statsCount ? entry.stats : null }));
    }
    if (node.category === "tests") return items.map((item) => ({ item, label: item.testTarget || item.args?.path || item.title?.match(/\s·\s(.+)$/)?.[1] || "project", detail: item.testSummary || item.detail }));
    if (node.category === "review") {
      const item = items.find((entry) => entry.toolName === "get_changed_files") || items[0];
      const countFromDetail = Number(item?.detail?.match(/\b(\d+)\s+(?:changed\s+)?files?\b/i)?.[1]);
      const session = this.getSession(item?.sessionId) || this.getActiveSession();
      const paths = new Set(items.map((entry) => entry.args?.path).filter(Boolean));
      const count = Number.isFinite(countFromDetail) && item?.detail
        ? countFromDetail
        : paths.size || session?.changes?.length || 0;
      return [{ item, label: `${count} ${count === 1 ? "file" : "files"}`, action: "review" }];
    }
    if (node.category === "model") return items.map((item) => ({ item, label: item.detail || "" }));
    if (node.category === "action") return items.map((item) => ({ item, label: item.detail || item.title }));
    return [];
  }

  mutationChildLabel(item) {
    const title = String(item.title || "");
    const persisted = title.match(/^(?:Created|Creating|Edited|Editing|Modified|Modifying|Deleted|Deleting|Appended to|Appending to)\s+(.+?)(?:…)?$/)?.[1];
    const name = item.args?.path || item.path || persisted || this.getActivityFileName(item);
    const running = item.status === "running";
    if (item.toolName === "create_folder") return `${running ? "Creating" : "Created"} folder ${item.args?.path || name}${running ? "…" : ""}`;
    if (item.toolName === "delete_folder") return `${running ? "Deleting" : "Deleted"} folder ${item.args?.path || name}${running ? "…" : ""}`;
    if (item.toolName === "create_file") return `${running ? "Creating" : "Created"} ${name}${running ? "…" : ""}`;
    if (item.toolName === "rename_file") return running ? `${title.replace(/^Renamed/, "Renaming")}${title.endsWith("…") ? "" : "…"}` : title;
    if (item.toolName === "delete_file") return `${running ? "Deleting" : "Deleted"} ${name}${running ? "…" : ""}`;
    return running ? `Editing ${name}…` : `Edited ${name}`;
  }

  activityItemDiffStats(item) {
    const stats = item?.diffStats;
    if (!stats || ![stats.additions, stats.deletions].some((value) => Number.isFinite(value) && value > 0)) return null;
    return { additions: Number(stats.additions) || 0, deletions: Number(stats.deletions) || 0 };
  }

  appendDiffStats(element, stats) {
    if (stats.additions > 0) {
      const add = document.createElement("span");
      add.className = "agent-work-diff-add change-stat-add";
      add.textContent = `+${stats.additions}`;
      element.appendChild(add);
    }
    if (stats.deletions > 0) {
      const del = document.createElement("span");
      del.className = "agent-work-diff-del change-stat-del";
      del.textContent = `−${stats.deletions}`;
      element.appendChild(del);
    }
  }

  createActivityChild(child, isLast) {
    const li = document.createElement("li");
    li.className = "agent-work-child";
    if (child.item?.status === "error") li.classList.add("agent-work-error");
    if (child.item?.status === "warning") li.classList.add("agent-work-warning");
    const branch = document.createElement("span");
    branch.className = "agent-work-child-branch";
    branch.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "agent-work-child-label";
    label.textContent = child.label;
    li.append(branch, label);
    if (child.action === "review") {
      li.classList.add("agent-work-child-action");
      li.setAttribute("role", "button");
      li.tabIndex = 0;
      const open = (event) => {
        event.stopPropagation();
        this.openReviewedChanges(child.item);
      };
      li.addEventListener("click", open);
      li.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open(event);
        }
      });
    }
    if (["get_diff", "get_changed_files"].includes(child.item?.toolName) && this.activityItemDiffStats(child.item)) {
      const meta = document.createElement("span");
      meta.className = "agent-work-node-meta";
      this.appendDiffStats(meta, this.activityItemDiffStats(child.item));
      li.appendChild(meta);
    } else if (child.detail) {
      const detail = document.createElement("span");
      detail.className = "agent-work-child-detail";
      detail.textContent = child.detail;
      li.appendChild(detail);
    }
    if (child.stats) {
      const meta = document.createElement("span");
      meta.className = "agent-work-node-meta";
      this.appendDiffStats(meta, child.stats);
      li.appendChild(meta);
    }
    if (child.item?.status === "running") {
      const active = document.createElement("span");
      active.className = "agent-work-active-indicator";
      active.setAttribute("aria-hidden", "true");
      li.appendChild(active);
    }
    return li;
  }

  createActivityNode(group, node, isLast) {
    const li = document.createElement("li");
    li.className = "agent-work-node";
    const directError = ["model", "action"].includes(node.category) && node.items.length === 1 && node.items[0].status === "error";
    li.dataset.status = node.items.some((item) => item.status === "running") ? "running"
      : (directError || node.category === "mutation" && node.items.length === 1 && node.items[0].status === "error") ? "error" : "complete";
    const row = document.createElement("div");
    row.className = "agent-work-node-row";
    const branch = document.createElement("span");
    branch.className = "agent-work-node-branch";
    branch.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "agent-work-node-label";
    const meta = document.createElement("span");
    meta.className = "agent-work-node-meta";
    row.append(branch, label, meta);
    const isSingleMutation = node.category === "mutation" && node.items.length === 1 && !node.items[0].aggregate;
    const children = isSingleMutation ? [] : this.getActivityNodeChildren(node);
    if (node.category === "approval") label.textContent = "Requested permission";
    else if (node.category === "search") label.textContent = node.items.some((item) => item.status === "running") ? "Searching workspace…" : "Searched workspace";
    else if (node.category === "read") label.textContent = node.items.length > 1 ? `Read ${node.items.length} files` : node.items[0].title;
    else if (node.category === "map") label.textContent = node.items[0].title;
    else if (node.category === "mutation") label.textContent = isSingleMutation ? this.mutationChildLabel(node.items[0]) : `Changed ${children.length} ${children.length === 1 ? "file" : "files"}`;
    else if (node.category === "tests") label.textContent = node.items.some((item) => item.status === "running") ? "Running tests…" : "Ran tests";
    else if (node.category === "review") label.textContent = "Reviewed changes";
    else if (node.category === "model") { label.textContent = node.items[0].title || "Model request"; li.classList.add("agent-work-node-model"); }
    else label.textContent = node.items[0].title || "Agent activity";
    if (node.category === "review") {
      row.classList.add("agent-work-node-row-action");
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      const reviewItem = node.items.find((item) => item.toolName === "get_changed_files") || node.items[0];
      row.addEventListener("click", () => this.openReviewedChanges(reviewItem));
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.openReviewedChanges(reviewItem);
        }
      });
    }
    if (isSingleMutation) {
      const stats = this.activityItemDiffStats(node.items[0]);
      if (stats) this.appendDiffStats(meta, stats);
    }
    li.appendChild(row);
    if (children.length || node.category === "approval") {
      const childList = document.createElement("ul");
      childList.className = "agent-work-children";
      children.forEach((child, index) => childList.appendChild(this.createActivityChild(child, index === children.length - 1)));
      if (node.category === "approval") childList.appendChild(this.createApprovalElement(node.items[0]));
      li.appendChild(childList);
    }
    return li;
  }

  createApprovalElement(item) {
    const element = document.createElement("div");
    element.className = "agent-approval-card";
    element.dataset.status = item.status;
    const title = document.createElement("div");
    title.className = "agent-approval-title";
    title.textContent = item.title;
    const message = document.createElement("div");
    message.className = "agent-approval-message";
    message.textContent = item.detail;
    element.append(title, message);

    if (item.preview?.value) {
      const preview = document.createElement("pre");
      preview.className = `agent-approval-preview agent-approval-preview-${item.preview.type}`;
      preview.textContent = String(item.preview.value);
      element.appendChild(preview);
    }

    const actions = document.createElement("div");
    actions.className = "agent-approval-actions";
    const allow = document.createElement("button");
    allow.type = "button";
    allow.className = "agent-approval-allow";
    allow.textContent = "Allow";
    allow.addEventListener("click", () => this.respondToApproval(item, "once"));
    actions.appendChild(allow);

    const menuWrap = document.createElement("div");
    menuWrap.className = "agent-approval-menu-wrap";
    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "agent-approval-menu-button";
    menuButton.title = "More approval options";
    menuButton.setAttribute("aria-label", menuButton.title);
    menuButton.textContent = "▾";
    const menu = document.createElement("div");
    menu.className = "agent-approval-menu hidden";
    const once = document.createElement("button");
    once.type = "button";
    once.textContent = "Allow once";
    once.addEventListener("click", () => {
      menu.classList.add("hidden");
      this.respondToApproval(item, "once");
    });
    menu.appendChild(once);
    if (item.allowWorkspaceGrant) {
      const workspace = document.createElement("button");
      workspace.type = "button";
      workspace.textContent = "Allow for this workspace";
      workspace.addEventListener("click", () => {
        menu.classList.add("hidden");
        this.respondToApproval(item, "workspace");
      });
      menu.appendChild(workspace);
    }
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.openApprovalMenu && this.openApprovalMenu !== menu) {
        this.openApprovalMenu.classList.add("hidden");
      }
      menu.classList.toggle("hidden");
      this.openApprovalMenu = menu.classList.contains("hidden") ? null : menu;
    });
    menuWrap.append(menuButton, menu);
    actions.appendChild(menuWrap);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "agent-approval-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () =>
      this.respondToApproval(item, "cancel"),
    );
    actions.appendChild(cancel);
    element.appendChild(actions);
    const controls = [allow, menuButton, once, cancel, ...menu.children];
    for (const control of controls) {
      control.disabled = item.status !== "pending";
    }
    element.setAttribute("aria-disabled", String(item.status !== "pending"));
    this.activityItemElements.set(item.id, {
      element,
      title,
      detail: message,
      controls,
    });
    return element;
  }

  updateActivityItemElement(item) {
    const refs = this.activityItemElements.get(item.id);
    if (!refs?.element?.isConnected) return;
    refs.element.dataset.status = item.status;
    refs.element.dataset.type = item.type;
    refs.element.setAttribute(
      "aria-disabled",
      String(item.status !== "pending"),
    );
    if (refs.icon) refs.icon.textContent = this.getActivityIcon(item);
    if (refs.title) refs.title.textContent = item.title;
    if (refs.detail) {
      refs.detail.textContent = item.detail || "";
      refs.detail.hidden = !item.detail;
    }
    for (const control of refs.controls || []) {
      control.disabled = item.status !== "pending";
    }
  }

  updateActivityHeader(group) {
    const refs = this.activityElements.get(group);
    if (!refs) return;
    refs.row.dataset.status = group.status;
    refs.list.replaceChildren();
    const nodes = this.getActivityNodeGroups(group);
    for (const [index, node] of nodes.entries()) {
      refs.list.appendChild(this.createActivityNode(group, node, index === nodes.length - 1));
    }
    const session = this.getSession(group.sessionId) ||
      (this.sessions || []).find((entry) => (entry.messages || []).includes(group)) || null;
    if (session && !group.sessionId) group.sessionId = session.id;
    if (session) {
      const workRefs = this.workLogElements.get(session);
      if (workRefs) workRefs.group = group;
      this.updateWorkHeader(session, group);
    }
  }

  createAgentStateCard(spec, handlers = {}) {
    const card = document.createElement("div");
    card.className = `agent-state-card agent-state-${spec.variant || "info"}`;
    card.setAttribute("role", spec.live === "assertive" ? "alert" : "status");
    card.setAttribute("aria-live", spec.live || "polite");

    const icon = document.createElement("div");
    icon.className = "agent-state-icon";
    icon.setAttribute("aria-hidden", "true");
    const iconElement = document.createElement("i");
    iconElement.className = spec.icon || AgentStatePresenter.ICONS.loading;
    icon.appendChild(iconElement);

    const copy = document.createElement("div");
    copy.className = "agent-state-copy";

    const title = document.createElement("div");
    title.className = "agent-state-title";
    title.textContent = spec.title || "";
    copy.appendChild(title);

    if (spec.description) {
      const description = document.createElement("div");
      description.className = "agent-state-description";
      description.textContent = spec.description;
      copy.appendChild(description);
    }
    if (spec.hint) {
      const hint = document.createElement("div");
      hint.className = "agent-state-hint";
      hint.textContent = spec.hint;
      copy.appendChild(hint);
    }

    const actions = (spec.actions || []).filter((action) =>
      action && action.id && typeof handlers[action.id] === "function");
    if (actions.length) {
      const actionRow = document.createElement("div");
      actionRow.className = "agent-state-actions";
      for (const action of actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "agent-state-button";
        if (action.primary) button.classList.add("agent-state-button-primary");
        button.disabled = action.disabled === true;
        button.setAttribute("aria-label", action.label);
        if (action.icon) {
          const buttonIcon = document.createElement("i");
          buttonIcon.className = action.icon;
          buttonIcon.setAttribute("aria-hidden", "true");
          button.appendChild(buttonIcon);
        }
        const label = document.createElement("span");
        label.textContent = action.label;
        button.appendChild(label);
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          if (button.disabled) return;
          Promise.resolve(handlers[action.id]()).catch(() => {});
        });
        actionRow.appendChild(button);
      }
      copy.appendChild(actionRow);
    }

    if (Array.isArray(spec.details) && spec.details.length)
      this.appendAgentStateDetails(copy, spec.details);
    card.append(icon, copy);
    return card;
  }

  appendAgentStateDetails(container, details) {
    const detailsId = `agent-state-details-${++this.stateCardSequence}`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "agent-state-details-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", detailsId);
    toggle.textContent = "Voir les détails";

    const region = document.createElement("div");
    region.className = "agent-state-details";
    region.id = detailsId;
    region.hidden = true;
    for (const detail of details) {
      const line = document.createElement("div");
      line.className = "agent-state-detail-line";
      const label = document.createElement("span");
      label.className = "agent-state-detail-label";
      label.textContent = `${detail.label}: `;
      const value = document.createElement("span");
      value.className = "agent-state-detail-value";
      value.textContent = String(detail.value ?? "");
      line.append(label, value);
      region.appendChild(line);
    }
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!expanded));
      toggle.textContent = expanded ? "Voir les détails" : "Masquer les détails";
      region.hidden = expanded;
    });
    container.append(toggle, region);
  }

  createAgentStateRow(spec, handlers = {}) {
    const row = document.createElement("div");
    row.className = "agent-state-row";
    row.appendChild(this.createAgentStateCard(spec, handlers));
    return row;
  }

  conversationStateSpec() {
    return AgentStatePresenter.classifyConversationError({
      reason: this.conversationLoadError?.reason || "STORE_ERROR",
      retrying: this.conversationLoadRetrying === true,
    });
  }

  contextStateSpec(warning) {
    return AgentStatePresenter.classifyContextError({
      reason: warning?.reason || "",
      labels: Array.isArray(warning?.labels) ? warning.labels.slice(0, 8) : [],
    });
  }

  canRetryFailedRun(session, message) {
    const index = Array.isArray(session?.messages)
      ? session.messages.indexOf(message) : -1;
    if (index < 0) return false;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (session.messages[cursor]?.role === "user") return true;
    }
    return false;
  }

  createErrorStateRow(session, message) {
    const provider = typeof AgentAI !== "undefined"
      ? AgentAI.getProvider(this.currentProviderId) : null;
    const info = message.errorInfo || AgentStatePresenter.normalizeError(
      { userMessage: message.content },
      { providerName: provider?.name || provider?.id || "" },
    );
    const spec = AgentStatePresenter.classifyRequestError(info, {
      canRetry: this.canRetryFailedRun(session, message),
      retrying: session?.isRetrying === true,
      providerRequiresKey: provider?.requiresApiKey === true,
    });
    return this.createAgentStateRow(spec, {
      retry: () => this.retryFailedMessage(session, message),
      configure: () => this.configureProviderAndRetry(session, message),
    });
  }

  async configureProviderAndRetry(session, message) {
    if (session?.isRetrying || session?.isGenerating) return false;
    const provider = typeof AgentAI !== "undefined"
      ? AgentAI.getProvider(this.currentProviderId) : null;
    if (!provider) return false;
    session.isRetrying = true;
    this.refresh();
    try {
      const apiKey = await this.requestApiKey(provider);
      if (!apiKey) return false;
      this.apiKeys.set(provider.id, true);
      this.agent?.setProvider?.(this.providerWithApiKeyState(provider));
      await this.editor.api?.setAgentApiKey?.(provider.id, apiKey);
      return await this.retryFailedMessage(session, message);
    } catch (error) {
      console.warn("[NCE Agent] Provider configuration failed", { code: "CONFIG_FAILED" });
      return false;
    } finally {
      session.isRetrying = false;
      this.refresh();
    }
  }

  async retryFailedMessage(session, message) {
    if (!session || session.isGenerating || session.isRetrying) return false;
    const index = Array.isArray(session.messages)
      ? session.messages.indexOf(message) : -1;
    if (index < 0) return false;
    let userMessage = null;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (session.messages[cursor]?.role === "user") {
        userMessage = session.messages[cursor];
        break;
      }
    }
    const content = typeof userMessage?.content === "string" ? userMessage.content : "";
    if (!content.trim()) return false;
    session.isRetrying = true;
    this.refresh();
    try {
      const runId = message.runId;
      const isRetryError = (entry) => entry && entry.runId === runId &&
        (entry.hasErrors === true || entry.status === "error");
      session.messages = session.messages.filter((entry) => !isRetryError(entry));
      session.segments = (session.segments || []).filter((entry) => !isRetryError(entry));
      await this.sendMessage(content, session.id, { replay: true });
      return true;
    } finally {
      session.isRetrying = false;
      this.refresh();
    }
  }

  createEmptyState() {
    const empty = document.createElement("div");
    empty.className = "agent-sidebar-empty-state";

    const icon = document.createElement("i");
    icon.className = "fi fi-rr-sparkles agent-sidebar-empty-icon";
    empty.appendChild(icon);

    const text = document.createElement("div");
    text.className = "agent-sidebar-empty-text";
    text.textContent = "Ask the agent anything about your project.";
    empty.appendChild(text);

    return empty;
  }

  normalizeReasoningValue(value) {
    if (!value) return "";

    if (typeof value === "string") return value.trim();
    if (Array.isArray(value)) {
      return value
        .map((entry) => this.normalizeReasoningValue(entry))
        .filter(Boolean)
        .join("\n");
    }
    if (typeof value === "object") {
      for (const key of [
        "text",
        "content",
        "value",
        "reasoning",
        "reasoning_content",
      ]) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          const extracted = this.normalizeReasoningValue(value[key]);
          if (extracted) return extracted;
        }
      }
      try {
        return JSON.stringify(value);
      } catch {
        return "";
      }
    }
    return String(value).trim();
  }

  getSessionReasoning(session = this.getActiveSession()) {
    if (!session) return [];
    this.ensureSessionSegments(session);
    const entries = [];
    const seen = new Set();
    const add = (entry) => {
      if (!entry || seen.has(entry)) return;
      const content = this.normalizeReasoningValue(entry.content);
      if (!content) return;
      seen.add(entry);
      entries.push({ entry, content });
    };
    for (const message of session.messages || []) {
      if (message?.type === "reasoning" || message?.role === "reasoning") add(message);
    }
    for (const segment of session.segments || []) {
      if (segment?.type === "reasoning" || segment?.role === "reasoning") add(segment);
    }
    // Older persisted assistant messages can carry reasoning as a field.
    for (const message of session.messages || []) {
      if (message?.role !== "agent") continue;
      const content = this.normalizeReasoningValue(
        message.reasoning ?? message.reasoning_content ?? message.reasoningText,
      );
      if (!content || entries.some((entry) =>
        entry.entry.runId === message.runId && entry.content === content)) continue;
      entries.push({ entry: message, content });
    }
    return entries;
  }

  renderReasoningControl(container) {
    const control = document.createElement("div");
    control.className = "agent-sidebar-reasoning-control";
    this.reasoningControl = control;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-sidebar-reasoning-count";
    button.setAttribute("aria-label", "Open reasoning");
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.reasoningPanelOpen = !this.reasoningPanelOpen;
      this.updateReasoningControl();
    });
    this.reasoningCountButton = button;

    const popover = document.createElement("section");
    popover.className = "agent-sidebar-reasoning-popover";
    popover.hidden = true;
    popover.setAttribute("aria-label", "Reasoning");
    this.reasoningPopover = popover;
    const header = document.createElement("header");
    header.className = "agent-sidebar-reasoning-popover-header";
    const title = document.createElement("span");
    title.textContent = "Reasoning";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "agent-sidebar-reasoning-copy";
    copy.textContent = "Copy";
    copy.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.copySessionReasoning();
    });
    this.reasoningCopyButton = copy;
    header.append(title, copy);
    const list = document.createElement("div");
    list.className = "agent-sidebar-reasoning-list agent-sidebar-selectable-content";
    this.reasoningList = list;
    popover.append(header, list);
    control.append(button, popover);
    container.appendChild(control);
    this.updateReasoningControl();
  }

  updateReasoningControl(session = this.getActiveSession()) {
    if (!this.reasoningControl) return;
    const entries = this.getSessionReasoning(session);
    const count = entries.length;
    this.reasoningControl.hidden = count === 0;
    this.messagesElement?.classList.toggle("agent-sidebar-messages-has-reasoning", count > 0);
    this.reasoningCountButton.textContent = String(count);
    this.reasoningCountButton.setAttribute("aria-label", `Open ${count} reasoning entries`);
    this.reasoningCountButton.setAttribute("aria-expanded", String(this.reasoningPanelOpen));
    this.reasoningPopover.hidden = !this.reasoningPanelOpen || count === 0;
    if (!this.reasoningPanelOpen || !this.reasoningList) return;
    this.reasoningList.replaceChildren();
    entries.forEach(({ content }, index) => {
      const entry = document.createElement("article");
      entry.className = "agent-sidebar-reasoning-entry";
      const label = document.createElement("div");
      label.className = "agent-sidebar-reasoning-entry-label";
      label.textContent = String(index + 1);
      const text = document.createElement("div");
      text.className = "agent-sidebar-reasoning-entry-content";
      text.textContent = content;
      entry.append(label, text);
      this.reasoningList.appendChild(entry);
    });
  }

  async copySessionReasoning() {
    const entries = this.getSessionReasoning();
    const value = entries.map(({ content }, index) =>
      `Reasoning ${index + 1}\n${content}`,
    ).join("\n\n");
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      this.copyTextFallback(value);
    }
    if (!this.reasoningCopyButton) return;
    this.reasoningCopyButton.textContent = "Copied";
    clearTimeout(this.reasoningCopyTimer);
    this.reasoningCopyTimer = setTimeout(() => {
      if (this.reasoningCopyButton) this.reasoningCopyButton.textContent = "Copy";
    }, 1400);
  }

  createMessageElement(message, options = {}) {
    const row = document.createElement("div");
    const role = message?.role || "agent";
    row.className = `agent-sidebar-message agent-sidebar-message-${role}`;
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.editor.contextMenuManager?.openContextMenu("agent-message", message);
    });
    if (options.queued) {
      row.classList.add("agent-sidebar-message-queued");
    }

    const bubble = document.createElement("div");
    bubble.className = "agent-sidebar-bubble";

    const contentValue =
      typeof message?.content === "string" ? message.content : "";
    let messageMeta = null;
    if (contentValue) {
      const contentEl = document.createElement("div");
      contentEl.className = "agent-sidebar-content";
      if (role === "user" || role === "agent") {
        contentEl.classList.add("agent-sidebar-selectable-content");
      }
      if (role === "agent") {
        contentEl.classList.add("agent-sidebar-markdown");
        this.markdownRenderer.render(contentValue, contentEl, {
          mode: MarkdownRenderer.MODES.STRICT,
          highlightImmediately: message?.streaming !== true,
        });
      } else {
        contentEl.textContent = contentValue;
      }
      bubble.appendChild(contentEl);
      this.messageElements.set(message, { row, content: contentEl });

      const copyButton = document.createElement("button");
      copyButton.type = "button";
      copyButton.className = "agent-sidebar-copy-button";
      copyButton.title = "Copy message";
      copyButton.setAttribute("aria-label", "Copy message");
      const copyIcon = document.createElement("i");
      copyIcon.className = "fi fi-rr-copy";
      copyButton.appendChild(copyIcon);
      copyButton.addEventListener("click", async (event) => {
        event.stopPropagation();
        const markdown =
          typeof message?.content === "string" ? message.content : "";
        try {
          await navigator.clipboard.writeText(markdown);
          copyButton.title = "Copied";
        } catch {
          this.copyTextFallback(markdown);
        }
        copyButton.title = "Copied";
        copyButton.classList.add("agent-sidebar-copy-button-copied");
        copyIcon.className = "fi fi-rr-check";
        clearTimeout(copyButton._resetCopyIcon);
        copyButton._resetCopyIcon = setTimeout(() => {
          copyIcon.className = "fi fi-rr-copy";
          copyButton.title = "Copy message";
          copyButton.classList.remove("agent-sidebar-copy-button-copied");
        }, 2000);
      });
      messageMeta = document.createElement("div");
      messageMeta.className = "agent-sidebar-message-meta";
      messageMeta.appendChild(copyButton);
    }

    if (role === "user" && Array.isArray(message?.manualContextItems) && message.manualContextItems.length) {
      const attachments = document.createElement("div");
      attachments.className = "agent-sidebar-message-attachments";
      for (const item of message.manualContextItems) {
        const chip = document.createElement("span");
        chip.className = "agent-sidebar-message-attachment";
        chip.title = item.title || item.label || "Manual context";
        const currentWorkspace = this.manualContextManager?.workspaceRoot?.();
        const openable = item.type !== "folder" && (
          typeof item.absolutePath === "string" ||
          (typeof item.relativePath === "string" && typeof item.workspaceRoot === "string" &&
            currentWorkspace && NCEPath.equals(currentWorkspace, item.workspaceRoot))
        );
        if (openable) {
          chip.classList.add("is-openable");
          chip.setAttribute("role", "button");
          chip.tabIndex = 0;
          chip.setAttribute("aria-label", `Open ${item.title || item.label || "file"}`);
          const open = () => this.openManualContextFile(item);
          chip.addEventListener("click", open);
          chip.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
          });
        }
        const icon = document.createElement("i");
        icon.className = item.type === "folder" ? "fi fi-rr-folder"
          : item.type === "selection" ? "fi fi-rr-select" : "fi fi-rr-file-code";
        icon.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.textContent = item.label || "Manual context";
        chip.append(icon, label);
        attachments.appendChild(chip);
      }
      bubble.appendChild(attachments);
    }

    row.appendChild(bubble);
    if (messageMeta) {
      row.appendChild(messageMeta);
    }

    if (options.queued) {
      const status = document.createElement("div");
      status.className = "agent-sidebar-timestamp agent-sidebar-queued-label";

      const labelText = document.createElement("span");
      labelText.textContent = "En attente…";
      status.appendChild(labelText);

      if (options.onCancel) {
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.innerHTML = '<i class="fi fi-rr-cross-small"></i>';
        cancelBtn.title = "Annuler";
        cancelBtn.className = "agent-sidebar-queued-cancel";

        cancelBtn.addEventListener("click", options.onCancel);
        status.appendChild(cancelBtn);
      }

      row.appendChild(status);
    } else if (message.timestamp) {
      const time = document.createElement("div");
      time.className = "agent-sidebar-timestamp";
      time.textContent = message.timestamp;
      if (messageMeta) {
        messageMeta.appendChild(time);
      } else {
        row.appendChild(time);
      }
    }

    return row;
  }

  createReasoningElement(segment) {
    const row = document.createElement("div");
    row.className = "agent-sidebar-message agent-sidebar-message-reasoning";
    row.dataset.segmentId = segment.id;
    row.dataset.runId = String(segment.runId);
    const disclosure = this.createReasoningDisclosure(segment.content, !!segment.collapsed, () => {
      segment.collapsed = !segment.collapsed;
    });
    row.appendChild(disclosure.element);
    this.messageElements.set(segment, {
      row,
      reasoning: disclosure.content,
      reasoningToggle: disclosure.toggle,
    });
    return row;
  }

  createReasoningDisclosure(content, collapsed = true, onToggle = null) {
    const element = document.createElement("div");
    element.className = "agent-sidebar-reasoning-disclosure";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "agent-sidebar-reasoning-toggle";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    const label = document.createElement("span");
    label.textContent = "Reasoning";
    const icon = document.createElement("i");
    icon.className = "fi fi-rr-angle-small-right";
    icon.setAttribute("aria-hidden", "true");
    toggle.append(label, icon);
    const tree = document.createElement("div");
    tree.className = "agent-sidebar-reasoning-tree";
    tree.textContent = typeof content === "string" ? content : "";
    tree.hidden = collapsed;
    toggle.addEventListener("click", () => {
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!expanded));
      tree.hidden = expanded;
      onToggle?.();
    });
    element.append(toggle, tree);
    return { element, toggle, content: tree };
  }

  copyTextFallback(value) {
    const textarea = document.createElement("textarea");
    textarea.value = typeof value === "string" ? value : "";
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }

  async copyMessageContent(message) {
    const value = typeof message?.content === "string" ? message.content : "";
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
    } catch {
      this.copyTextFallback(value);
    }
  }

  shouldAutoScrollMessages() {
    if (!this.messagesElement) return false;
    const distanceFromBottom =
      this.messagesElement.scrollHeight -
      this.messagesElement.scrollTop -
      this.messagesElement.clientHeight;
    const session = this.getActiveSession();
    const state = session && this.messageWindowStates?.get(session.id);
    if (state && state.end < state.totalMessages) return false;
    return distanceFromBottom < 48;
  }

  handleAgentToken(markdown, context = {}) {
    if (typeof markdown !== "string") return;

    const session = this.getSession(context.sessionId);
    if (!session || !session.isGenerating || session.runId !== context.runId) {
      return;
    }
    const conversationVisible = this.isAgentSidebarVisible(session) &&
      Boolean(this.messagesElement);
    const shouldFollow = conversationVisible
      ? this.captureConversationFollow(session)
      : false;

    const message = this.getRunSegment(
      session,
      context.runId,
      "assistant",
      true,
      context,
    );
    message.role = "agent";
    message.content =
      context.contentMode === "delta"
        ? `${message.content || ""}${markdown}`
        : markdown;
    message.timestamp ||= this.formatTime();
    message.streaming = true;
    session.streamingMessage = message;
    if (conversationVisible && (message.content || "").trim()) {
      this.removeThinkingState();
    }
    this.scheduleConversationSave(session);
    if (!conversationVisible) return;

    const refs = this.messageElements.get(message);
    if (!refs?.row?.isConnected) {
      if (session.id === this.activeSessionId && this.messagesElement) {
        const rendered = this.renderConversationMessageIfVisible(
          session,
          message,
          shouldFollow,
        );
        if (rendered && shouldFollow) this.scrollMessagesToBottom();
      }
      return;
    }

    const element = refs.content;
    if (
      session.id !== this.activeSessionId ||
      !element ||
      !element.isConnected
    ) {
      return;
    }

    const shouldFollowScroll = this.shouldAutoScrollMessages();
    this.markdownRenderer.update(message.content, element, {
      mode: MarkdownRenderer.MODES.STRICT,
      onRendered: () => {
        if (shouldFollowScroll && session.id === this.activeSessionId) {
          this.scrollMessagesToBottom();
        }
      },
    });
  }

  renderChangesPanel(container) {
    container.innerHTML = "";

    const session = this.getActiveSession();

    if (!session || !session.changes || session.changes.length === 0) {
      container.classList.add("agent-sidebar-changes-hidden");
      return;
    }

    container.classList.remove("agent-sidebar-changes-hidden");
    container.classList.toggle(
      "agent-sidebar-changes-collapsed",
      !session.changesExpanded,
    );

    container.appendChild(this.createChangesHeader(session));
    container.appendChild(this.createChangesList(session));
  }

  createChangesHeader(session) {
    const header = document.createElement("div");
    header.className = "agent-sidebar-changes-header";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "agent-sidebar-changes-toggle";
    toggle.setAttribute("aria-expanded", String(session.changesExpanded));

    const chevron = document.createElement("i");
    chevron.className =
      "fi fi-rr-angle-small-right agent-sidebar-changes-chevron";
    toggle.appendChild(chevron);

    const label = document.createElement("span");
    label.className = "agent-sidebar-changes-label";
    const count = session.changes.length;
    label.textContent = `${count} ${count > 1 ? "fichiers" : "fichier"}`;
    toggle.appendChild(label);

    const stats = this.getSessionChangeStats(session);

    const statsWrap = document.createElement("span");
    statsWrap.className = "agent-sidebar-changes-total-stats";

    if (stats.additions) {
      const add = document.createElement("span");
      add.className = "change-stat-add";
      add.textContent = `+${stats.additions}`;
      statsWrap.appendChild(add);
    }

    if (stats.deletions) {
      const del = document.createElement("span");
      del.className = "change-stat-del";
      del.textContent = `-${stats.deletions}`;
      statsWrap.appendChild(del);
    }

    toggle.appendChild(statsWrap);

    toggle.addEventListener("click", () => {
      this.toggleChangesPanel(session.id);
    });

    const actions = document.createElement("div");
    actions.className = "agent-sidebar-changes-header-actions";
    actions.appendChild(
      this.createChangeActionButton(
        "Keep all",
        "fi fi-rr-check-double",
        "Keep all changes",
        () => this.keepAllChanges(session),
      ),
    );
    actions.appendChild(
      this.createChangeActionButton(
        "Undo all",
        "fi fi-rr-undo",
        "Undo all changes",
        () => this.undoAllChanges(session),
      ),
    );

    header.append(toggle, actions);

    return header;
  }

  createChangesList(session) {
    const list = document.createElement("ul");
    list.className = "agent-sidebar-changes-list";

    for (const change of session.changes) {
      list.appendChild(this.createChangeElement(change));
    }

    return list;
  }

  getStatusLetter(status) {
    switch (status) {
      case "created":
        return "C";
      case "added":
        return "A";
      case "deleted":
        return "D";
      case "renamed":
        return "R";
      case "modified":
      default:
        return "M";
    }
  }

  createChangeElement(change) {
    const li = document.createElement("li");
    li.className = "agent-sidebar-change-el";
    li.dataset.path = change.path;

    const status = change.status || "modified";

    const statusSpan = document.createElement("span");
    statusSpan.className = `agent-sidebar-change-status agent-sidebar-change-status-${status}`;
    statusSpan.textContent = this.getStatusLetter(status);
    li.appendChild(statusSpan);

    const nameSpan = document.createElement("span");
    nameSpan.className = "agent-sidebar-change-name";
    nameSpan.textContent = change.name || NCEPath.basename(change.path);
    nameSpan.title = change.path;
    li.appendChild(nameSpan);

    const statsSpan = document.createElement("span");
    statsSpan.className = "agent-sidebar-change-stats";

    const add = document.createElement("span");
    add.className = "change-stat-add";
    add.textContent = `+${change.additions | 0}`;
    statsSpan.appendChild(add);

    const del = document.createElement("span");
    del.className = "change-stat-del";
    del.textContent = `-${change.deletions | 0}`;
    statsSpan.appendChild(del);

    li.appendChild(statsSpan);

    const actions = document.createElement("div");
    actions.className = "agent-sidebar-change-actions";

    actions.appendChild(
      this.createChangeActionButton(
        "Keep",
        "fi fi-rr-check",
        "Keep changes",
        () => this.keepFileChanges(change),
      ),
    );
    actions.appendChild(
      this.createChangeActionButton(
        "Undo",
        "fi fi-rr-undo",
        "Undo changes",
        () => this.undoFileChanges(change),
      ),
    );
    li.appendChild(actions);

    li.addEventListener("click", () => {
      this.openChange(change);
    });

    return li;
  }

  createChangeActionButton(label, iconClass, title, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-sidebar-change-action";
    button.title = title;
    button.setAttribute("aria-label", title);

    const icon = document.createElement("i");
    icon.className = iconClass;
    button.appendChild(icon);

    const text = document.createElement("span");
    text.textContent = label;
    button.appendChild(text);

    button.addEventListener("click", (event) => {
      event.stopPropagation();
      handler();
    });
    return button;
  }

  getChangeFile(change) {
    const tabManager = this.editor?.tabManager;
    if (!tabManager) return null;
    if (change.absolutePath && typeof tabManager.getFileByPath === "function") {
      const exact = tabManager.getFileByPath(change.absolutePath);
      if (exact) return exact;
    }
    const activeFile = tabManager.activeFile;
    if (
      activeFile &&
      (activeFile.path === change.path ||
        activeFile.path?.replace(/\\/g, "/").endsWith(`/${change.path}`))
    ) {
      return activeFile;
    }
    return null;
  }

  removeChange(change) {
    const session = this.getActiveSession();
    if (!session) return;
    this.removeChanges(session, [change]);
  }

  removeChanges(session, changes, refresh = true) {
    if (!session || !Array.isArray(changes) || changes.length === 0) return;
    const removed = new Set(changes);
    session.changes = session.changes.filter((entry) => !removed.has(entry));
    if (refresh) this.refresh();
  }

  getChangePaths(change) {
    return [
      change?.path,
      change?.absolutePath,
      change?.oldPath,
      change?.newPath,
      change?.oldAbsolutePath,
      change?.newAbsolutePath,
    ]
      .filter((value) => typeof value === "string" && value)
      .map((value) => value.replace(/\\/g, "/").replace(/\/+$/g, ""));
  }

  getFileChanges(session, selectedChange) {
    if (!session?.changes?.includes(selectedChange)) return [];
    const related = new Set([selectedChange]);
    const paths = new Set(this.getChangePaths(selectedChange));
    let foundRelatedChange = true;
    while (foundRelatedChange) {
      foundRelatedChange = false;
      for (const change of session.changes) {
        if (related.has(change)) continue;
        const changePaths = this.getChangePaths(change);
        if (!changePaths.some((filePath) => paths.has(filePath))) continue;
        related.add(change);
        for (const filePath of changePaths) paths.add(filePath);
        foundRelatedChange = true;
      }
    }
    return session.changes.filter((change) => related.has(change));
  }

  clearChangeDiff(change) {
    const file = this.getChangeFile(change);
    if (!file) return;
    file.diffSnapshot = null;
    file.diffActive = false;
    file.diffRows = null;
    for (const line of file.lines || []) {
      if (line && typeof line === "object") {
        line.diffState = null;
        line.diffSegments = [];
      }
    }
    if (this.editor.tabManager?.activeFile === file) {
      this.editor.lineController?.refresh?.(true);
    }
  }

  async keepFileChanges(change, options = {}) {
    const session = options.session || this.getActiveSession();
    const fileChanges = this.getFileChanges(session, change);
    if (!fileChanges.length) return false;
    for (const fileChange of fileChanges) {
      if (fileChange.snapshotKey) {
        this.agent?.fileSnapshots?.delete(fileChange.snapshotKey);
      }
    }
    this.clearChangeDiff(fileChanges[fileChanges.length - 1]);
    this.removeChanges(session, fileChanges, options.refresh !== false);
    return true;
  }

  async keepAllChanges(session = this.getActiveSession()) {
    if (!session?.changes?.length) return;
    const pendingChanges = [...session.changes];
    for (const change of pendingChanges) {
      if (!session.changes.includes(change)) continue;
      await this.keepFileChanges(change, { session, refresh: false });
    }
    this.refresh();
  }

  async keepChange(change) {
    return this.keepFileChanges(change);
  }

  async undoSingleChange(change) {
    if (change.operation === "create") {
      const absolutePath = change.absolutePath || change.path;
      if (change.overwritten && change.snapshotKey) {
        const previous = this.agent?.fileSnapshots?.get(change.snapshotKey);
        if (typeof previous !== "string") return false;
        const saved = await this.editor?.api?.saveFile?.(
          absolutePath,
          previous,
        );
        if (!saved) return false;
        this.agent.fileSnapshots.delete(change.snapshotKey);
        await this.editor?.tabManager?.reloadFileFromDisk?.(absolutePath);
      } else {
        const result = await this.editor?.api?.permanentlyDelete?.(absolutePath);
        if (!result?.success) return false;
        this.editor?.tabManager?.markFileAsDeleted?.(absolutePath);
      }
      await this.refreshChangeFolders([absolutePath]);
      return true;
    }

    if (change.operation === "rename") {
      const oldAbsolutePath = change.oldAbsolutePath || change.oldPath;
      const newAbsolutePath = change.newAbsolutePath || change.newPath;
      const result = await this.editor?.api?.renameEntry?.(
        newAbsolutePath,
        oldAbsolutePath,
      );
      if (!result?.success) return false;
      await this.editor?.tabManager?.updateFilePath?.(
        newAbsolutePath,
        oldAbsolutePath,
      );
      const normalizePath = (value) =>
        String(value || "")
          .replace(/\\/g, "/")
          .replace(/\/+$/g, "");
      if (
        normalizePath(this.editor?.fileExplorer?.activeFilePath) ===
        normalizePath(newAbsolutePath)
      ) {
        this.editor.fileExplorer.activeFilePath = oldAbsolutePath;
      }
      const session = this.getActiveSession();
      for (const existing of session?.changes || []) {
        if (existing === change || existing.status === "renamed") continue;
        if (
          existing.path === change.newPath ||
          existing.absolutePath === newAbsolutePath
        ) {
          existing.path = change.oldPath;
          existing.absolutePath = oldAbsolutePath;
          existing.name = change.oldPath.replace(/\\/g, "/").split("/").pop();
        }
      }
      await this.refreshChangeFolders([oldAbsolutePath, newAbsolutePath]);
      return true;
    }

    const file = this.getChangeFile(change);
    if (!file || typeof change.beforeText !== "string") return false;

    if (this.editor.tabManager.activeFile !== file) {
      await this.editor.tabManager.setFocusFile(file);
    }
    this.editor.lineController.loadContent(change.beforeText);
    this.editor.lineController.markDirtyAll?.();
    this.editor.lineController.refresh(true);
    if (
      change.cursorBefore &&
      this.editor.cursorController?.setCursorPosition
    ) {
      this.editor.cursorController.setCursorPosition(
        change.cursorBefore.row,
        change.cursorBefore.column,
      );
    }
    file.setIsSaved(false);
    return true;
  }

  async undoFileChanges(change, options = {}) {
    const session = options.session || this.getActiveSession();
    const fileChanges = this.getFileChanges(session, change);
    if (!fileChanges.length) return false;
    for (const fileChange of [...fileChanges].reverse()) {
      const undone = await this.undoSingleChange(fileChange);
      if (!undone) {
        if (options.refresh !== false) this.refresh();
        return false;
      }
      this.removeChanges(session, [fileChange], false);
    }
    this.clearChangeDiff(fileChanges[0]);
    if (options.refresh !== false) this.refresh();
    return true;
  }

  async undoAllChanges(session = this.getActiveSession()) {
    if (!session?.changes?.length) return;
    const pendingChanges = [...session.changes].reverse();
    for (const change of pendingChanges) {
      if (!session.changes.includes(change)) continue;
      const undone = await this.undoFileChanges(change, {
        session,
        refresh: false,
      });
      if (!undone) break;
    }
    this.refresh();
  }

  async undoChange(change) {
    return this.undoFileChanges(change);
  }

  async refreshChangeFolders(paths = []) {
    const refreshFolder = this.editor?.fileExplorer?.refreshFolder;
    if (typeof refreshFolder !== "function") return;
    const parents = new Set(
      paths
        .filter((path) => typeof path === "string" && path)
        .map((path) => {
          const normalized = path.replace(/\\/g, "/");
          const index = normalized.lastIndexOf("/");
          return index > 0 ? normalized.slice(0, index) : normalized;
        }),
    );
    for (const parent of parents) {
      await refreshFolder.call(this.editor.fileExplorer, parent);
    }
  }

  getSessionChangeStats(session) {
    let additions = 0;
    let deletions = 0;

    if (session.changes) {
      for (const change of session.changes) {
        if (change.additions) additions += change.additions;
        if (change.deletions) deletions += change.deletions;
      }
    }

    return { additions, deletions };
  }

  toggleChangesPanel(sessionId) {
    const session = this.getSession(sessionId);
    if (!session) return;
    session.changesExpanded = !session.changesExpanded;
    this.refresh();
  }

  openReviewedChanges(item) {
    const session = this.getActiveSession();
    if (!session) return;
    const requestedPath = item?.args?.path;
    const change = requestedPath
      ? session.changes.find((entry) => entry.path === requestedPath || entry.absolutePath === requestedPath)
      : session.changes.length === 1 ? session.changes[0] : null;
    if (session.changes.length) {
      session.changesExpanded = true;
      this.refresh({ renderMessages: false });
    }
    if (change) this.openChange(change);
  }

  openChange(change) {
    if (
      this.editor &&
      this.editor.tabManager &&
      typeof this.editor.tabManager.openFileWithPath === "function"
    ) {
      this.editor.tabManager.openFileWithPath(
        change.absolutePath || change.path,
      );
    } else {
      console.warn(
        "tabManager.openFileWithPath n'est pas disponible pour ouvrir :",
        change.path,
      );
    }
  }

  getLineDiffStats(beforeLines = [], afterLines = []) {
    const source = Array.isArray(beforeLines) ? beforeLines : [];
    const target = Array.isArray(afterLines) ? afterLines : [];

    const rows = source.length + 1;
    const cols = target.length + 1;
    const dp = Array.from({ length: rows }, () => Array(cols).fill(0));

    for (let i = source.length - 1; i >= 0; i -= 1) {
      for (let j = target.length - 1; j >= 0; j -= 1) {
        if (source[i] === target[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    let i = 0;
    let j = 0;
    let additions = 0;
    let deletions = 0;

    while (i < source.length && j < target.length) {
      if (source[i] === target[j]) {
        i += 1;
        j += 1;
        continue;
      }

      if (dp[i + 1][j] >= dp[i][j + 1]) {
        deletions += 1;
        i += 1;
      } else {
        additions += 1;
        j += 1;
      }
    }

    while (i < source.length) {
      deletions += 1;
      i += 1;
    }

    while (j < target.length) {
      additions += 1;
      j += 1;
    }

    return { additions, deletions };
  }

  updateView(options = {}) {
    const renderSessions = options.renderSessionList !== false;
    const renderMessages = options.renderMessages !== false;
    const renderChanges = options.renderChanges !== false;

    this.updateNavigationView();
    if (renderSessions) this.renderSessionList();

    if (renderMessages && this.messagesElement) {
      const previousSessionId = this.renderedMessageSessionId;
      const nextSession = this.getActiveSession();
      const switchingSession = previousSessionId !== null &&
        previousSessionId !== nextSession?.id;
      const shouldScroll = this.shouldAutoScrollMessages();
      const previousScrollTop = this.messagesElement.scrollTop;
      const previousState = previousSessionId &&
        this.messageWindowStates?.get(previousSessionId);
      if (previousState) previousState.scrollTop = previousScrollTop;
      this.renderMessages(this.messagesElement);
      if (switchingSession && nextSession) {
        const nextState = this.messageWindowStates?.get(nextSession.id);
        const restoredScrollTop = Number.isFinite(nextState?.scrollTop)
          ? nextState.scrollTop
          : nextState?.followLatest ? this.messagesElement.scrollHeight : 0;
        this.messagesElement.scrollTop = restoredScrollTop;
        if (nextState) nextState.scrollTop = restoredScrollTop;
        this.messagesScroller?.updateMetrics();
        this.messagesScroller?.refresh();
      } else if (shouldScroll) this.scrollMessagesToBottom();
      else {
        this.messagesElement.scrollTop = previousScrollTop;
        const state = nextSession && this.messageWindowStates?.get(nextSession.id);
        if (state) state.scrollTop = previousScrollTop;
        this.messagesScroller?.updateMetrics();
        this.messagesScroller?.refresh();
      }
    }

    if (renderChanges && this.changesElement) {
      this.renderChangesPanel(this.changesElement);
    }

    const session = this.getActiveSession();
    this.renderManualContext();

    this.inputWrapperElement?.classList.toggle(
      "agent-sidebar-input-running",
      !!session?.isGenerating,
    );

    if (this.sendButton) {
      const icon = this.sendButton.querySelector("i");
      const isGenerating = !!session?.isGenerating;
      const draft = (session?.draft || "").trim();
      const anotherSessionRunning = Boolean(
        this.agent?.isRunning && this.agent.currentSessionId !== session?.id,
      );

      if (icon) {
        if (isGenerating && draft === "") {
          icon.className = "fi fi-rr-square";
          this.sendButton.title = "Stop";
        } else if (isGenerating && draft !== "") {
          icon.className = "fi fi-rr-arrow-up";
          this.sendButton.title = "Add to queue";
        } else {
          icon.className = "fi fi-rr-arrow-up";
          this.sendButton.title = "Send";
        }
      }

      this.sendButton.classList.toggle(
        "agent-sidebar-send-queue",
        isGenerating,
      );
      this.sendButton.disabled = anotherSessionRunning;
    }

    if (this.messagesElement) {
      const hasQueue = !!session?.queue?.length;
      this.messagesElement.classList.toggle(
        "agent-sidebar-messages-has-queue",
        hasQueue,
      );
    }

    if (this.inputElement) {
      const draft = session?.draft || "";
      if (this.inputElement.value !== draft) {
        this.inputElement.value = draft;
      }
      this.autoResizeInput();
    }

    if (this.hintElement) {
      const queueLength = session?.queue?.length || 0;
      const anotherSessionRunning = Boolean(
        this.agent?.isRunning && this.agent.currentSessionId !== session?.id,
      );
      if (anotherSessionRunning) {
        this.hintElement.textContent = "Another session is working. Your draft is safe; send it when that run finishes.";
      } else if (queueLength > 0) {
        this.hintElement.textContent =
          queueLength === 1
            ? "1 message en file d'attente · sera envoyé après la réponse en cours"
            : `${queueLength} messages en file d'attente · seront envoyés après la réponse en cours`;
      } else {
        this.hintElement.textContent = "";
      }
    }
    this.updateNavigationView();
  }

  renderManualContext() {
    const list = this.contextListElement;
    if (!list) return;
    const session = this.getActiveSession();
    const items = session?.manualContext || [];
    list.replaceChildren();
    list.hidden = items.length === 0;
    for (const item of items) {
      const chip = document.createElement("div");
      chip.className = "agent-sidebar-context-chip";
      const openable = item.type !== "folder" && typeof item.absolutePath === "string";
      if (openable) {
        chip.classList.add("is-openable");
        chip.setAttribute("role", "button");
        chip.tabIndex = 0;
        chip.setAttribute("aria-label", `Open ${item.relativePath || item.label || "file"}`);
        const open = () => this.openManualContextFile(item);
        chip.addEventListener("click", (event) => {
          if (event.target.closest(".agent-sidebar-context-chip-remove")) return;
          open();
        });
        chip.addEventListener("keydown", (event) => {
          if ((event.key === "Enter" || event.key === " ") && event.target === chip) {
            event.preventDefault(); open();
          }
        });
      }
      chip.title = item.type === "file" ? `File: ${item.relativePath || item.label}`
        : item.type === "folder" ? `Folder: ${item.relativePath}`
          : `Selection: ${item.relativePath || item.label}${item.range ? ` lines ${item.range.startLine}–${item.range.endLine}` : ""}`;
      const icon = document.createElement("i");
      icon.className = item.type === "folder" ? "fi fi-rr-folder"
        : item.type === "selection" ? "fi fi-rr-select" : "fi fi-rr-file-code";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = item.type === "file" ? item.label
        : item.type === "folder" ? item.relativePath
          : `${item.label}${item.range ? `:${item.range.startLine}–${item.range.endLine}` : ""}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "agent-sidebar-context-chip-remove";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove ${label.textContent} from context`);
      remove.disabled = Boolean(session?.isGenerating);
      remove.addEventListener("click", () => {
        this.manualContextManager.remove(session, item.id);
        this.renderManualContext();
      });
      chip.append(icon, label, remove);
      list.appendChild(chip);
    }
    if (this.contextTriggerElement) this.contextTriggerElement.disabled = Boolean(session?.isGenerating);
    if (this.contextActions) {
      const running = Boolean(session?.isGenerating);
      this.contextActions.addFileAction.disabled = running || !this.manualContextManager.workspaceRoot();
      this.contextActions.addFolderAction.disabled = running || !this.manualContextManager.workspaceRoot();
      this.contextActions.currentFileAction.disabled = running || !this.editor.tabManager?.activeFile?.path;
      const selection = this.editor.selectController;
      const selected = typeof selection?.getSelectedText === "function"
        ? selection.getSelectedText() : selection?.containsSelected;
      this.contextActions.currentSelectionAction.disabled = running || !(typeof selected === "string" && selected.trim());
      this.contextActions.clearContextAction.disabled = running || !items.length;
    }
  }

  openManualContextFile(item) {
    let path = item?.absolutePath;
    if (!path && item?.workspaceRoot && item?.relativePath) {
      const root = this.manualContextManager.workspaceRoot();
      if (!root || !NCEPath.equals(root, item.workspaceRoot)) return;
      path = this.manualContextManager.absolutePath(root, item.relativePath);
    }
    if (!path || typeof this.editor.tabManager?.openFileWithPath !== "function") return;
    this.editor.tabManager.openFileWithPath(path);
  }

  refresh(options = {}) {
    if (!this.container) {
      return;
    }
    this.updateView(options);
  }

  autoResizeInput() {
    if (!this.inputElement) return;
    const maxHeight = 140;
    this.inputElement.style.height = "auto";
    const contentHeight = this.inputElement.scrollHeight;
    this.inputElement.style.height = `${Math.min(contentHeight, maxHeight)}px`;
    this.inputElement.style.overflowY =
      contentHeight > maxHeight ? "auto" : "hidden";
  }

  scrollMessagesToBottom() {
    if (!this.messagesElement) return;
    const apply = () => {
      this.messagesElement.scrollTop = this.messagesElement.scrollHeight;
      const session = this.getActiveSession();
      const state = session && this.messageWindowStates?.get(session.id);
      if (state) state.scrollTop = this.messagesElement.scrollTop;
      this.messagesScroller?.updateMetrics();
      this.messagesScroller?.vScroller?.setScrollRatio(1);
      this.messagesScroller?.vScroller?.refreshMetrics();
      this.messagesScroller?.vScroller?.refresh();
    };

    apply();
    if (this.scrollBottomFrame !== null) {
      this.cancelSidebarAnimationFrame(this.scrollBottomFrame);
    }
    this.scrollBottomFrame = this.scheduleSidebarAnimationFrame(() => {
      this.scrollBottomFrame = null;
      apply();
    });
  }

  scheduleRestoredBottomScroll() {
    if (!this.scrollToBottomAfterRestore || !this.isOpen || !this.messagesElement) return;
    this.scheduleSidebarAnimationFrame(() => {
      if (!this.scrollToBottomAfterRestore || !this.isOpen || !this.messagesElement) return;
      this.scrollMessagesToBottom();
      this.scrollToBottomAfterRestore = false;
    });
  }

  focusInput() {
    const generation = this.focusInputGeneration =
      (this.focusInputGeneration || 0) + 1;
    const ownershipGeneration = this.focusOwnershipGeneration || 0;
    const focusOwner = document.activeElement;
    this.scheduleSidebarAnimationFrame(() => {
      if (generation !== this.focusInputGeneration || !this.isOpen) return;
      const input = this.inputElement;
      if (!input?.isConnected) return;
      if (ownershipGeneration !== this.focusOwnershipGeneration) return;
      if (this.editor.quickPanel?.isOpen?.()) return;

      const activeModal = [...(document.querySelectorAll?.(
        '[aria-modal="true"]:not(dialog), dialog[open]',
      ) || [])].some((modal) => {
        if (modal.open === true) return true;
        if (modal.hidden || modal.getAttribute?.("aria-hidden") === "true")
          return false;
        return !modal.closest?.('[hidden], [aria-hidden="true"]');
      });
      if (activeModal) return;
      if (document.activeElement !== focusOwner &&
          document.activeElement !== input) return;

      input.focus({ preventScroll: true });
    });
  }

  formatTime(date = new Date()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  requestApiKey(provider, options = {}) {
    return this.editor.requestAgentApiKey(provider, options);
  }

  async replaceInvalidApiKey(classification = {}, context = {}) {
    const providerId =
      context.providerId ||
      classification.configuredProvider ||
      classification.provider ||
      this.currentProviderId;
    const provider = AgentAI.getProvider(providerId);
    if (!provider?.requiresApiKey) return "";

    this.apiKeys.delete(provider.id);
    if (this.currentProviderId === provider.id) {
      this.agent.setProvider(this.providerWithApiKeyState(provider));
    }
    try {
      await this.editor.api.setAgentApiKey?.(provider.id, "");
    } catch (error) {
      console.error("Impossible de supprimer la clé API invalide :", error);
    }

    const apiKey = await this.requestApiKey(provider, {
      invalid: true,
      signal: this.agent.abortController?.signal,
    });
    if (!apiKey) return "";

    this.apiKeys.set(provider.id, true);
    if (this.currentProviderId === provider.id) {
      this.agent.setProvider(this.providerWithApiKeyState(provider));
    }
    try {
      await this.editor.api.setAgentApiKey?.(provider.id, apiKey);
    } catch (error) {
      console.error("Impossible d'enregistrer la nouvelle clé API :", error);
    }
    return apiKey;
  }

  generateSessionId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  handleSendClick() {
    const session = this.getActiveSession();
    if (!session) return;

    const content = (session.draft || "").trim();

    if (session.isGenerating) {
      if (!content) {
        this.stopGeneration(session.id);
      } else {
        this.queueMessage(session.id, content);
      }
      return;
    }

    if (!content) return;
    this.sendMessage(content);
  }

  createSession() {
    const previous = this.getActiveSession();
    if (previous && !previous.persisted && !previous.messages.length &&
        !previous.draft && !previous.manualContext?.length && !previous.queue?.length &&
        !previous.isGenerating) {
      this.sessions = this.sessions.filter((entry) => entry.id !== previous.id);
      this.sessionSummaries = this.sessionSummaries.filter((entry) => entry.id !== previous.id);
    }
    const now = Date.now();
    const session = {
      id: this.generateSessionId(),
      title: "New session",
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
      messages: [],
      manualContext: [],
      manualContextSnapshot: null,
      draft: "",
      isGenerating: false,
      runId: null,
      abortController: null,
      pendingTimeout: null,
      streamingMessage: null,
      queue: [],
      segments: [],
      currentSegment: null,
      changes: [],
      changesExpanded: true,
      persisted: false,
      deleted: false,
      historyLoaded: true,
      lastViewedAt: now,
      usage: {
        runs: 0,
        userMessages: 0,
        modelRequests: 0,
        actualPromptTokens: 0,
        estimatedPromptTokens: 0,
        completedRuns: 0,
        cancelledRuns: 0,
        failedRuns: 0,
        requestKeys: new Set(),
      },
    };

    this.sessions.push(session);
    this.activeSessionId = session.id;
    this.navigationRequestId += 1;
    this.navigationView = "conversation";
    this.sessionListView?.setOpeningSession?.(null);
    this.upsertSessionSummary(session);
    this.refresh();
    this.updateSessionInfoPopover();
    this.focusInput();
    void this.compactInactiveSessions(session.id);
    return session;
  }

  getActiveSession() {
    return this.sessions.find((s) => s.id === this.activeSessionId) || null;
  }

  getSession(sessionId) {
    return this.sessions.find((s) => s.id === sessionId) || null;
  }

  async openSession(sessionId) {
    // A session that exists in memory is openable even when its summary is not
    // in the list yet: the summary can be missing while the store is still
    // loading, or after a merge that has not run. Returning false there made
    // the caller wait for an open that could never happen, so the summary is
    // rebuilt from the session instead of the open being refused.
    let summary = this.sessionSummaries.find((entry) => entry.id === sessionId);
    if (!summary) {
      const known = this.getSession(sessionId);
      if (!known || known.deleted) return false;
      this.upsertSessionSummary(known);
      summary = this.sessionSummaries.find((entry) => entry.id === sessionId);
      if (!summary) return false;
    }
    const requestId = ++this.navigationRequestId;
    this.sessionListView?.setOpeningSession?.(sessionId);
    let session = this.getSession(sessionId);
    if (!session || session.historyLoaded === false) {
      let snapshot = null;
      try {
        if (typeof this.editor.api?.loadAgentConversation === "function") {
          snapshot = await this.editor.api.loadAgentConversation(sessionId);
        } else {
          const legacy = await this.editor.api?.loadAgentConversations?.();
          snapshot = legacy?.sessions?.find((entry) => entry.id === sessionId) || null;
        }
      } catch (_error) {
        snapshot = null;
      }
      if (requestId !== this.navigationRequestId) return false;
      if (!snapshot) {
        this.sessionSummaries = this.sessionSummaries.filter((entry) => entry.id !== sessionId);
        if (session?.historyLoaded === false)
          this.sessions = this.sessions.filter((entry) => entry.id !== sessionId);
        this.sessionListView?.setOpeningSession?.(null);
        this.notifyUser({
          type: "error",
          title: "Session unavailable",
          message: "This conversation could not be loaded. It may have been deleted.",
        });
        this.renderSessionList();
        return false;
      }
      const restored = this.rehydratePersistedSession(snapshot);
      if (!restored) {
        this.sessionListView?.setOpeningSession?.(null);
        this.notifyUser({
          type: "error",
          title: "Session unavailable",
          message: "The conversation data could not be read.",
        });
        this.renderSessionList();
        return false;
      }
      if (session) {
        session.messages = restored.messages;
        session.segments = restored.segments;
        session.currentSegment = null;
        session.streamingMessage = null;
        session.updatedAt = restored.updatedAt;
        session.lastActivityAt = restored.lastActivityAt;
        session.usage ||= restored.usage;
        session.persisted = true;
        session.historyLoaded = true;
      } else {
        session = restored;
        session.persisted = true;
        this.sessions.push(session);
      }
      this.upsertSessionSummary(session);
    }
    if (requestId !== this.navigationRequestId || session.deleted) return false;

    session.lastViewedAt = Date.now();
    this.activeSessionId = session.id;
    this.navigationView = "conversation";
    this.sessionListView?.setOpeningSession?.(null);
    if (session.persisted)
      Promise.resolve(this.editor.api?.setActiveAgentConversation?.(session.id)).catch(() => {});
    this.refresh();
    this.updateSessionInfoPopover();
    this.focusInput();
    void this.compactInactiveSessions(session.id);
    return true;
  }

  async compactInactiveSessions(keepSessionId = this.activeSessionId) {
    const inactive = this.sessions
      .filter((session) => session.id !== keepSessionId &&
        session.persisted && session.historyLoaded !== false &&
        !session.isGenerating && !this.isSessionExecutionActive(session) &&
        !session.deleting && !session.deleted &&
        !(session.queue || []).length &&
        !(session.changes || []).length)
      .sort((a, b) => (Number(b.lastViewedAt) || 0) - (Number(a.lastViewedAt) || 0));
    const excess = inactive.slice(this.maxCachedConversationHistories);
    await Promise.all(excess.map((session) =>
      Promise.resolve(this.conversationSaveQueues.get(session.id)).catch(() => undefined),
    ));
    for (const session of excess) {
      if (session.id === this.activeSessionId || session.isGenerating ||
          this.isSessionExecutionActive(session) ||
          session.deleting || session.deleted ||
          (session.queue || []).length ||
          this.conversationSaveTimers.has(session.id) ||
          (session.changes || []).length) continue;
      for (const message of session.messages || []) {
        if (message?.role !== "activity") continue;
        for (const item of message.items || []) {
          this.activityItems?.delete?.(item.id);
          this.activityItemElements?.delete?.(item.id);
        }
      }
      const pendingPrefix = `${session.id}:`;
      for (const key of this.pendingActivityItems?.keys?.() || []) {
        if (key.startsWith(pendingPrefix)) this.pendingActivityItems.delete(key);
      }
      for (const key of this.deferredReadItems?.keys?.() || []) {
        if (key.startsWith(pendingPrefix)) this.deferredReadItems.delete(key);
      }
      session.messages = [];
      session.segments = [];
      session.currentSegment = null;
      session.streamingMessage = null;
      session.historyLoaded = false;
      this.conversationSaveQueues.delete(session.id);
    }
  }

  backToSessions() {
    if (this.navigationView !== "conversation") return false;
    this.navigationRequestId += 1;
    this.sessionListView?.setOpeningSession?.(null);
    const session = this.getActiveSession();
    if (session && !session.persisted && !session.messages.length &&
        !session.draft && !session.manualContext?.length && !session.queue?.length) {
      this.sessions = this.sessions.filter((entry) => entry.id !== session.id);
      this.sessionSummaries = this.sessionSummaries.filter((entry) => entry.id !== session.id);
      this.activeSessionId = null;
    }
    this.navigationView = "list";
    this.stopAgentWorkTicker();
    this.refresh();
    const focusId = session && this.sessionSummaries.some((entry) => entry.id === session.id)
      ? session.id
      : null;
    this.scheduleSidebarAnimationFrame(() => {
      if (focusId) this.sessionListView?.focusSession(focusId);
      else this.sessionListView?.focusSearch();
    });
    return true;
  }

  startRenameSession(sessionId) {
    return this.sessionListView?.beginRename(sessionId) || false;
  }

  beginConversationRename(sessionId) {
    const session = this.getSession(sessionId);
    const title = this.conversationTitleElement;
    if (
      !session || sessionId !== this.activeSessionId ||
      this.navigationView !== "conversation" || !title?.parentNode
    ) return false;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "agent-conversation-rename-input";
    input.value = session.title || "New session";
    input.setAttribute("aria-label", `Rename ${session.title || "session"}`);
    input.addEventListener("click", (event) => event.stopPropagation());
    title.replaceWith(input);

    let finished = false;
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      if (commit && value && value !== session.title) {
        await this.renameSession(sessionId, value);
      }
      const current = this.getSession(sessionId);
      title.textContent = current?.title || "New session";
      title.title = title.textContent;
      if (input.parentNode) input.replaceWith(title);
      this.conversationTitleElement = title;
      this.conversationMenuButton?.focus?.({ preventScroll: true });
    };
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        void finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        void finish(false);
      }
    });
    input.addEventListener("blur", () => void finish(true));
    input.focus();
    input.select();
    return true;
  }

  async renameSession(sessionId, titleInput) {
    const title = String(titleInput || "").trim().slice(0, 120);
    if (!title) return false;
    const session = this.getSession(sessionId);
    if (session && session.historyLoaded !== false) {
      session.title = title;
      session.updatedAt = Date.now();
      this.upsertSessionSummary(session);
      if (session.persisted) this.scheduleConversationSave(session, true);
      this.renderSessionList();
      this.updateNavigationView();
      return true;
    }
    try {
      const renamed = await this.editor.api?.renameAgentConversation?.(sessionId, title);
      if (renamed !== true) {
        this.notifyUser({
          type: "error",
          title: "Session rename failed",
          message: "The conversation title could not be saved.",
        });
        return false;
      }
      if (session) {
        session.title = title;
        session.updatedAt = Date.now();
      }
      const summary = this.sessionSummaries.find((entry) => entry.id === sessionId);
      if (summary) summary.title = title;
      this.renderSessionList();
      this.updateNavigationView();
      return true;
    } catch (_error) {
      this.notifyUser({
        type: "error",
        title: "Session rename failed",
        message: "The conversation title could not be saved.",
      });
      return false;
    }
  }

  async deleteSession(sessionId) {
    const summary = this.sessionSummaries.find((entry) => entry.id === sessionId);
    const session = this.getSession(sessionId);
    if (!summary && !session) return false;
    const isRunning = Boolean(this.agent?.isRunning &&
      this.agent.currentSessionId === sessionId &&
      (!session || this.agent.runId === session.runId));
    let confirmed = false;
    try {
      confirmed = await this.editor.api?.confirmDeleteAgentConversation?.(
        sessionId,
        session?.title || summary?.title || "New session",
        isRunning,
      ) === true;
    } catch (_error) {
      confirmed = false;
    }
    if (!confirmed) return false;

    const saveTimer = this.conversationSaveTimers.get(sessionId);
    if (saveTimer) clearTimeout(saveTimer);
    this.conversationSaveTimers.delete(sessionId);
    if (session) session.deleting = true;
    if (session && isRunning) this.stopGeneration(sessionId);
    const queuedSave = this.conversationSaveQueues.get(sessionId);
    if (queuedSave) await queuedSave.catch(() => undefined);

    const nextSummary = this.sessionSummaries.find((entry) => entry.id !== sessionId && entry.persisted);
    const nextActiveId = this.activeSessionId === sessionId
      ? nextSummary?.id || null
      : this.activeSessionId;
    if (summary?.persisted || session?.persisted) {
      let deleted = false;
      try {
        deleted = await this.editor.api?.deleteAgentConversation?.(sessionId, nextActiveId) === true;
      } catch (_error) {
        deleted = false;
      }
      if (!deleted) {
        if (session) {
          session.deleting = false;
          this.scheduleConversationSave(session, true);
        }
        this.notifyUser({
          type: "error",
          title: "Session deletion failed",
          message: "The conversation could not be removed from storage.",
        });
        return false;
      }
    }

    if (session) {
      session.deleted = true;
      for (const change of session.changes || []) {
        if (change.snapshotKey) this.agent?.fileSnapshots?.delete(change.snapshotKey);
      }
      for (const message of session.messages || []) {
        if (message?.role !== "activity") continue;
        for (const item of message.items || []) {
          if (item.type === "approval" && item.status === "pending") {
            void this.editor.api?.cancelAgentApproval?.(item.approvalId);
            item.status = "cancelled";
          }
          this.activityItems.delete(item.id);
          this.activityItemElements.delete(item.id);
        }
      }
      const pendingPrefix = `${sessionId}:`;
      for (const key of this.pendingActivityItems.keys()) {
        if (key.startsWith(pendingPrefix)) this.pendingActivityItems.delete(key);
      }
      if (session.pendingTimeout) clearTimeout(session.pendingTimeout);
    }

    this.sessions = this.sessions.filter((entry) => entry.id !== sessionId);
    this.sessionSummaries = this.sessionSummaries.filter((entry) => entry.id !== sessionId);
    this.messageWindowStates?.delete?.(sessionId);
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = nextActiveId;
      this.navigationView = "list";
      if (nextActiveId)
        Promise.resolve(this.editor.api?.setActiveAgentConversation?.(nextActiveId)).catch(() => {});
    }
    this.refresh();
    const focusId = this.sessionSummaries[0]?.id || null;
    this.scheduleSidebarAnimationFrame(() => {
      if (focusId) this.sessionListView?.focusSession(focusId);
      else this.sessionListView?.focusSearch();
    });
    return true;
  }

  startNewConversation() {
    this.createSession();
  }

  renameSessionFromContent(session, content) {
    if (!session || !["New chat", "New session"].includes(session.title)) return;
    const trimmed = content.trim();
    const firstLine = trimmed.split(/\r?\n/, 1)[0].trim();
    session.title = firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : firstLine;
  }

  handleSessionInfoUpdated(event = {}) {
    const session = this.getSession(event.sessionId);
    if (
      !session ||
      !event.requestId ||
      session.usage.requestKeys.has(event.requestId)
    )
      return;
    session.usage.requestKeys.add(event.requestId);
    session.usage.modelRequests += 1;
    if (Number.isFinite(event.actualPromptTokens))
      session.usage.actualPromptTokens += event.actualPromptTokens;
    if (Number.isFinite(event.estimatedPromptTokens))
      session.usage.estimatedPromptTokens += event.estimatedPromptTokens;
    this.scheduleConversationSave(session);
    this.updateSessionInfoPopover();
  }

  getSessionInfoSnapshot() {
    return this.agent.getSessionInfoSnapshot(this.getActiveSession()?.usage);
  }

  toggleSessionInfo() {
    if (this.sessionInfoOpen) {
      this.closeSessionInfo();
      return;
    }
    if (!this.sessionInfoPopover) {
      const popover = document.createElement("div");
      popover.className = "agent-sidebar-session-info-popover hidden";
      popover.setAttribute("role", "dialog");
      document.body.appendChild(popover);
      this.sessionInfoPopover = popover;
    }
    this.sessionInfoOutsideClick ||= (event) => {
      if (
        this.sessionInfoOpen &&
        !this.sessionInfoPopover?.contains(event.target) &&
        !this.sessionInfoButton?.contains(event.target)
      ) this.closeSessionInfo();
    };
    this.sessionInfoEscape ||= (event) => {
      if (event.key === "Escape") this.closeSessionInfo();
    };
    this.sessionInfoResize ||= () => this.updateSessionInfoPopover();
    this.registerGlobalListener(
      "session-info-outside-click",
      document,
      "click",
      this.sessionInfoOutsideClick,
    );
    this.registerGlobalListener(
      "session-info-escape",
      document,
      "keydown",
      this.sessionInfoEscape,
    );
    this.registerGlobalListener(
      "session-info-resize",
      window,
      "resize",
      this.sessionInfoResize,
    );
    this.sessionInfoOpen = true;
    this.sessionInfoPopover.classList.remove("hidden");
    this.sessionInfoPopover.style.display = "block";
    this.updateSessionInfoPopover();
  }

  closeSessionInfo() {
    this.sessionInfoOpen = false;
    this.sessionInfoPopover?.classList.add("hidden");
    if (this.sessionInfoPopover) this.sessionInfoPopover.style.display = "none";
    for (const key of [
      "session-info-outside-click",
      "session-info-escape",
      "session-info-resize",
    ]) this.removeGlobalListener(key, true);
    this.sessionInfoOutsideClick = null;
    this.sessionInfoEscape = null;
    this.sessionInfoResize = null;
  }

  updateSessionInfoPopover() {
    if (!this.sessionInfoOpen || !this.sessionInfoPopover) return;
    const snapshot = this.getSessionInfoSnapshot();
    const format = (value) => {
      if (!Number.isFinite(value)) return "—";
      if (value >= 1000000)
        return `${(value / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
      if (value >= 1000)
        return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}K`;
      return String(Math.round(value));
    };
    const percent = (value) =>
      Number.isFinite(value) ? `${value.toFixed(1).replace(/\.0$/, "")}%` : "—";
    const row = (label, value) =>
      `<div class="agent-session-info-row"><span>${label}</span><strong>${value}</strong></div>`;
    const breakdown = Object.entries(snapshot.context.breakdown || {})
      .filter(
        ([, value]) => Number.isFinite(Number(value)) && Number(value) > 0,
      )
      .map(([label, value]) => row(label, format(Number(value))))
      .join("");
    this.sessionInfoPopover.innerHTML = `<div class="agent-session-info-header"><strong>Session Info</strong><button type="button" aria-label="Close session info">×</button></div>
      <section><h4>CURRENT CONTEXT</h4><div class="agent-session-info-bar"><span style="width:${snapshot.context.usedPercent || 0}%"></span></div>${row("Used", `${format(snapshot.context.usedTokens)} / ${format(snapshot.context.contextWindow)} (${percent(snapshot.context.usedPercent)})`)}${row("Response reserve", format(snapshot.context.reservedForResponseTokens))}${breakdown}</section>
      <section><h4>CURRENT RUN</h4>${row("Status", snapshot.run.status)}${row("Iterations", snapshot.run.iterations)}${row("Model requests", snapshot.run.modelRequests)}${row("Prompt tokens", format(snapshot.run.cumulativePromptTokens))}${row("Tool calls", snapshot.run.toolCalls)}</section>
      <section><h4>CONVERSATION</h4>${row("Runs", snapshot.conversation.runs)}${row("User messages", snapshot.conversation.userMessages)}${row("Model requests", snapshot.conversation.modelRequests)}${row("Prompt tokens", format(snapshot.conversation.actualPromptTokens || snapshot.conversation.estimatedPromptTokens))}</section>`;
    this.sessionInfoPopover
      .querySelector("button")
      ?.addEventListener("click", () => this.closeSessionInfo());
    const rect = this.sessionInfoButton?.getBoundingClientRect();
    if (rect) {
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const margin = 8;
      const initialLeft = Math.min(
        Math.max(margin, rect.left),
        Math.max(
          margin,
          viewportWidth - this.sessionInfoPopover.offsetWidth - margin,
        ),
      );
      this.sessionInfoPopover.style.left = `${initialLeft}px`;
      this.sessionInfoPopover.style.top = "auto";
      this.sessionInfoPopover.style.bottom = `${window.innerHeight - rect.top + 6}px`;
      this.scheduleSidebarAnimationFrame(() => {
        if (!this.sessionInfoOpen || !this.sessionInfoPopover) return;
        const popoverRect = this.sessionInfoPopover.getBoundingClientRect();
        const left = Math.min(
          Math.max(margin, rect.left),
          Math.max(margin, viewportWidth - popoverRect.width - margin),
        );
        this.sessionInfoPopover.style.left = `${left}px`;
        if (popoverRect.top < 8) {
          this.sessionInfoPopover.style.bottom = "auto";
          this.sessionInfoPopover.style.top = `${Math.min(
            Math.max(margin, viewportHeight - popoverRect.height - margin),
            rect.bottom + 6,
          )}px`;
        }
      });
    }
  }

  stopGeneration(sessionId) {
    const session = this.getSession(sessionId);
    if (!session) return;

    if (
      !session.runId ||
      this.agent.currentSessionId !== session.id ||
      this.agent.runId !== session.runId
    ) {
      return;
    }

    const stoppedRunId = session.runId;
    this.agent.stop();
    this.finishActivityGroup({ sessionId: session.id, runId: stoppedRunId }, "cancelled");
    session.cancelledRunId = stoppedRunId;
    session.usage.cancelledRuns += 1;
    this.scheduleConversationSave(session, true);

    if (session.abortController) {
      session.abortController.abort();
      session.abortController = null;
    }

    if (session.pendingTimeout) {
      clearTimeout(session.pendingTimeout);
      session.pendingTimeout = null;
    }

    session.isGenerating = false;

    if (session.streamingMessage) {
      session.streamingMessage.streaming = false;
      session.streamingMessage = null;
    }

    session.messages.push({
      role: "agent",
      content: "Génération interrompue.",
      timestamp: this.formatTime(),
    });

    this.showLatestConversation(session, true);
    this.refresh();
    this.updateSessionInfoPopover();
  }

  cancelQueuedMessage(sessionId, index) {
    const session = this.getSession(sessionId);
    if (!session || !session.queue) return;

    session.queue.splice(index, 1);
    this.refresh();
  }

  async sendMessage(content, sessionId = this.activeSessionId, options = {}) {
    if (this.agent?.isRunning && this.agent.currentSessionId !== sessionId) {
      this.notifyUser({
        type: "info",
        title: "Agent is busy",
        message: "Another session is currently running. Your draft is still available.",
      });
      return;
    }
    this.ensureInitialized();
    await Promise.all([
      this.conversationPersistencePromise,
      this.apiKeyLoadPromise,
    ]);
    sessionId = sessionId || this.activeSessionId;
    const session = this.getSession(sessionId);
    if (!session || session.deleted || session.deleting) return;

    const provider = AgentAI.getProvider(this.currentProviderId);
    if (provider?.requiresApiKey && !this.apiKeys.get(provider.id)) {
      const apiKey = await this.requestApiKey(provider);
      if (!apiKey) return;
      this.apiKeys.set(provider.id, true);
      this.agent.setProvider(this.providerWithApiKeyState(provider));
      await this.editor.api.setAgentApiKey?.(provider.id, apiKey);
    }

    if (session.deleted || session.deleting) return;
    if (this.agent?.isRunning) {
      if (this.agent.currentSessionId !== session.id) {
        this.notifyUser({
          type: "info",
          title: "Agent is busy",
          message: "Another session is currently running. Your draft is still available.",
        });
      }
      return;
    }

    const messageHistory = session.messages
      .filter((m) => m && (m.role === "user" || m.role === "agent"))
      .filter((m) => {
        const text = typeof m.content === "string" ? m.content : "";
        return m.hasErrors !== true && m.status !== "error" &&
          !text.startsWith("❌") && !text.startsWith("🚫");
      })
      .map((m) => ({
        role: m.role === "agent" ? "assistant" : "user",
        content: typeof m.content === "string" ? m.content : "",
      }));

    const replay = options?.replay === true;
    if (!replay) {
      const userMessage = {
        role: "user",
        content,
        timestamp: this.formatTime(),
      };
      session.messages.push(userMessage);
      if (session.id === this.activeSessionId)
        this.showLatestConversation(session, true);
      session.pendingManualContextMessage = userMessage;
      session.usage.userMessages += 1;
      session.lastActivityAt = Date.now();
      this.renameSessionFromContent(session, content);
      this.upsertSessionSummary(session);
    }
    session.usage.runs += 1;
    this.updateSessionInfoPopover();

    this.scheduleConversationSave(session, true);

    if (!replay && session.id === this.activeSessionId) {
      session.draft = "";
    }
    session.isGenerating = true;

    this.refresh();
    this.scrollMessagesToBottom();
    this.focusInput();

    let errorWasCancellation = false;
    let runFailed = false;
    try {
      const execution = this.agent.execute(content, {
        history: messageHistory,
        sessionId: session.id,
      });
      session.runId = this.agent.runId;
      this.startAgentWork(session, session.runId);
      const result = await execution;

      const agentReply =
        typeof result === "string"
          ? result
          : typeof result?.response === "string"
            ? result.response
            : "";
      const agentReasoning =
        typeof result === "object" && result
          ? this.normalizeReasoningValue(
              result.reasoning ??
                result.reasoning_content ??
                result.reasoningText,
            )
          : "";

      if (session.isGenerating) {
        if (session.streamingMessage) {
          if (agentReply) session.streamingMessage.content = agentReply;
          session.streamingMessage.timestamp = this.formatTime();
          session.streamingMessage.streaming = false;
        } else if (agentReply) {
          const message = this.getRunSegment(
            session,
            session.runId,
            "assistant",
            true,
            { segmentId: `${session.runId}:terminal-response` },
          );
          message.role = "agent";
          message.content = agentReply;
          message.timestamp = this.formatTime();
          message.streaming = false;
        }
      }
    } catch (error) {
      if (error.name === "AbortError") {
        errorWasCancellation = true;
        console.log("Requête Agent annulée par l'utilisateur.");
      } else {
        runFailed = true;
        console.error("Erreur avec Agent:", error);
        if (session.streamingMessage) {
          session.streamingMessage.streaming = false;
        }
        const errorMessage = this.getRunSegment(
          session,
          session.runId,
          "assistant",
          true,
          { segmentId: `${session.runId}:terminal-error` },
        );
        errorMessage.role = "agent";
        const errorInfo = AgentStatePresenter.normalizeError(error, {
          providerName: provider?.name || provider?.id || "",
        });
        errorMessage.content =
          errorInfo.userMessage ||
          "La requête vers le modèle a échoué.";
        errorMessage.timestamp = this.formatTime();
        errorMessage.streaming = false;
        errorMessage.hasErrors = true;
        errorMessage.status = "error";
        errorMessage.errorInfo = errorInfo;
        errorMessage.errorCode = errorInfo.code || null;
        errorMessage.errorCategory = errorInfo.category || null;
        if (session.id === this.activeSessionId) {
          this.removeThinkingState();
          this.renderConversationMessageIfVisible(session, errorMessage, true);
        }
        this.notifyRunFailure(session, errorMessage);
      }
    } finally {
      this.removeThinkingState();
      const completedRunId = session.runId;
      if (Number.isInteger(completedRunId)) {
        const activityContext = {
          sessionId: session.id,
          runId: completedRunId,
        };
        this.finishActivityGroup(activityContext, errorWasCancellation ? "cancelled" : runFailed ? "error" : "success");
      }
      session.runId = null;
      session.isGenerating = false;
      session.manualContextSnapshot = null;
      session.pendingManualContextMessage = null;
      session.streamingMessage = null;
      for (const segment of session.segments || []) {
        if (segment?.runId !== completedRunId) continue;
        if (segment.hasErrors !== true && segment.status !== "error")
          segment.status = "complete";
        if (segment.type === "assistant" || segment.type === "reasoning") {
          segment.streaming = false;
        }
      }
      if (errorWasCancellation && session.cancelledRunId !== completedRunId)
        session.usage.cancelledRuns += 1;
      else if (runFailed) session.usage.failedRuns += 1;
      else session.usage.completedRuns += 1;
      session.cancelledRunId = null;
      if (session.currentSegment) {
        session.currentSegment.status = "complete";
      }
      this.upsertSessionSummary(session);
      this.scheduleConversationSave(session, true);

      this.processQueue(session.id);
      const shouldFollow = session.id === this.activeSessionId &&
        this.shouldAutoScrollMessages();
      this.refresh();
      if (shouldFollow) this.scrollMessagesToBottom();
    }
  }

  destroy() {
    this.stopAgentWorkTicker();
    this.cancelPendingSidebarAnimationFrames();
    this.closeSessionInfo();
    this.removeGlobalListeners({ forget: true });
    this.messagesElement?.removeEventListener?.("scroll", this.messagesScrollHandler);
    this.messagesScrollHandler = null;
    this.messagesScroller?.destroy();
    if (
      this.messagesScroller &&
      this.editor?.sidebarManager?.rightScroller === this.messagesScroller
    )
      this.editor.sidebarManager.rightScroller = null;
    this.messagesScroller = null;
    this.messageWindowStates?.clear?.();
    this.messageWindowControls = null;
    this.approvalMenuClickHandler = null;
    this.reasoningOutsideClickHandler = null;
    this.contextMenuEscapeHandler = null;
    this.contextMenuOutsideClickHandler = null;
    this.modelMenuOutsideClickHandler = null;
    if (this.reasoningCopyTimer) clearTimeout(this.reasoningCopyTimer);
    this.approvalUnsubscribe?.();
    this.markdownRenderer?.destroyAll?.();
  }

  queueMessage(sessionId, content) {
    const session = this.getSession(sessionId);
    if (!session) return;

    session.queue = session.queue || [];
    session.queue.push(content);

    if (session.id === this.activeSessionId) {
      session.draft = "";
    }

    this.refresh();
    this.focusInput();
  }

  processQueue(sessionId) {
    const session = this.getSession(sessionId);
    if (!session || session.deleted || session.deleting) return;

    if (session.queue && session.queue.length > 0) {
      const next = session.queue.shift();
      this.sendMessage(next, session.id);
      return;
    }

    this.refresh();
  }

  onOpen() {
    this.ensureInitialized();
    this.registerGlobalListener("focus-ownership", document, "focusin", () => {
      this.focusOwnershipGeneration =
        (this.focusOwnershipGeneration || 0) + 1;
    });
    this.activateGlobalListeners();
    this.refresh();
    this.scheduleRestoredBottomScroll();
    this.focusInput();
  }

  onClose() {
    this.stopAgentWorkTicker();
    this.cancelPendingSidebarAnimationFrames();
    this.closeSessionInfo();
    this.sessionInfoPopover?.remove();
    this.sessionInfoPopover = null;
    this.removeGlobalListeners();
  }
}
