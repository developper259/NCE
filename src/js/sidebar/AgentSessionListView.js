class AgentSessionListView {
  constructor(sidebar) {
    this.sidebar = sidebar;
    this.root = null;
    this.searchInput = null;
    this.clearSearchButton = null;
    this.listElement = null;
    this.statusElement = null;
    this.persistenceWarning = null;
    this.persistenceWarningMessage = null;
    this.persistenceRetryButton = null;
    this.summaries = [];
    this.options = {};
    this.rowsById = new Map();
    this.openingSessionId = null;
  }

  create() {
    if (this.root) return this.root;

    const root = document.createElement("section");
    root.className = "agent-session-list";
    this.root = root;

    const actions = document.createElement("div");
    actions.className = "agent-session-list-actions";
    const newSession = document.createElement("button");
    newSession.type = "button";
    newSession.className = "agent-session-new-button";
    newSession.setAttribute("aria-label", "New session");
    newSession.innerHTML = '<i class="fi fi-rr-plus" aria-hidden="true"></i><span>New session</span>';
    newSession.addEventListener("click", () => this.sidebar.startNewConversation());
    actions.appendChild(newSession);
    root.appendChild(actions);

    const searchWrap = document.createElement("div");
    searchWrap.className = "agent-session-search-wrap";
    const searchIcon = document.createElement("i");
    searchIcon.className = "fi fi-rr-search agent-session-search-icon";
    searchIcon.setAttribute("aria-hidden", "true");
    const search = document.createElement("input");
    search.type = "search";
    search.className = "agent-session-search";
    search.placeholder = "Search sessions...";
    search.setAttribute("aria-label", "Search sessions");
    this.searchInput = search;
    search.addEventListener("input", () => {
      this.updateClearButton();
      this.renderItems();
    });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "agent-session-search-clear";
    clear.setAttribute("aria-label", "Clear session search");
    clear.title = "Clear search";
    clear.innerHTML = '<i class="fi fi-rr-cross-small" aria-hidden="true"></i>';
    this.clearSearchButton = clear;
    clear.addEventListener("click", () => {
      search.value = "";
      this.updateClearButton();
      this.renderItems();
      search.focus();
    });
    searchWrap.append(searchIcon, search, clear);
    root.appendChild(searchWrap);

    const persistenceWarning = document.createElement("div");
    persistenceWarning.className = "agent-session-persistence-warning";
    persistenceWarning.hidden = true;
    const persistenceMessage = document.createElement("span");
    persistenceMessage.setAttribute("role", "status");
    persistenceMessage.setAttribute("aria-live", "polite");
    this.persistenceWarningMessage = persistenceMessage;
    const persistenceRetry = this.createRetryButton();
    this.persistenceRetryButton = persistenceRetry;
    persistenceWarning.append(persistenceMessage, persistenceRetry);
    this.persistenceWarning = persistenceWarning;
    root.appendChild(persistenceWarning);

    const list = document.createElement("div");
    list.className = "agent-session-list-scroll";
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", "Sessions");
    this.listElement = list;
    list.addEventListener("keydown", (event) => this.handleListKeydown(event));
    root.appendChild(list);

    const status = document.createElement("div");
    status.className = "agent-session-list-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    this.statusElement = status;
    root.appendChild(status);

    return root;
  }

  render(summaries, options = {}) {
    this.summaries = Array.isArray(summaries) ? summaries : [];
    this.options = options || {};
    this.updateClearButton();
    this.renderItems();
  }

  static filterAndSortSessions(summaries, query = "") {
    const normalizedQuery = String(query || "").trim().toLocaleLowerCase();
    return [...(Array.isArray(summaries) ? summaries : [])]
      .sort((a, b) => {
        const recent = (Number(b.lastActivityAt) || 0) - (Number(a.lastActivityAt) || 0);
        if (recent) return recent;
        const created = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
        return created || String(a.id).localeCompare(String(b.id));
      })
      .filter((session) => !normalizedQuery ||
        String(session.title || "").toLocaleLowerCase().includes(normalizedQuery));
  }

  setOpeningSession(sessionId) {
    this.openingSessionId = sessionId || null;
    this.renderItems();
  }

  focusSession(sessionId) {
    this.rowsById.get(sessionId)?.querySelector(".agent-session-open")?.focus({ preventScroll: true });
  }

  focusSearch() {
    this.searchInput?.focus();
  }

  updateClearButton() {
    if (this.clearSearchButton)
      this.clearSearchButton.hidden = !this.searchInput?.value;
  }

  renderItems() {
    if (!this.listElement) return;
    const scrollTop = this.listElement.scrollTop;
    const focused = document.activeElement?.closest?.("[data-session-id]");
    const focusedId = focused?.dataset?.sessionId || null;
    const query = String(this.searchInput?.value || "").trim();
    const filtered = AgentSessionListView.filterAndSortSessions(this.summaries, query);
    const hasError = Boolean(this.options.error);
    const hasSessions = this.summaries.length > 0;

    if (this.persistenceWarning) {
      this.persistenceWarning.hidden = this.options.loading === true || !hasError || !hasSessions;
      if (this.persistenceRetryButton)
        this.persistenceRetryButton.disabled = this.options.retrying === true;
      if (this.persistenceWarningMessage) {
        const hasLocalSessions = this.summaries.some((summary) => summary.persisted !== true);
        this.persistenceWarningMessage.textContent = hasLocalSessions
          ? "These sessions are only in this window. They won't be saved after NCE closes."
          : "Changes may not be saved, and new conversations won't be saved after NCE closes.";
      }
    }

    this.rowsById.clear();
    this.listElement.replaceChildren();
    this.listElement.setAttribute("aria-busy", String(this.options.loading === true));

    if (this.options.loading) {
      this.appendState("Loading sessions…");
    } else if (hasError && !hasSessions) {
      this.appendErrorState();
    } else if (!hasSessions) {
      this.appendState("No sessions yet", "Start a new session to work with the agent.");
    } else if (!filtered.length) {
      this.appendState("No matching sessions.");
    } else {
      let currentGroup = null;
      for (const summary of filtered) {
          const group = this.dateGroup(summary.lastActivityAt || summary.createdAt);
        if (group !== currentGroup) {
          currentGroup = group;
          const heading = document.createElement("div");
          heading.className = "agent-session-group-heading";
          heading.textContent = group;
          this.listElement.appendChild(heading);
        }
        this.listElement.appendChild(this.createRow(summary));
      }
    }

    if (this.statusElement) {
      const message = this.options.loading
        ? "Loading sessions"
        : hasError
          ? hasSessions
            ? "Sessions are available in this window; conversation storage is unavailable"
            : "Conversation storage is unavailable"
          : query
            ? `${filtered.length} matching ${filtered.length === 1 ? "session" : "sessions"}`
            : `${filtered.length} ${filtered.length === 1 ? "session" : "sessions"}`;
      this.statusElement.textContent = message;
    }
    this.listElement.scrollTop = scrollTop;

    if (focusedId) {
      const replacement = this.rowsById.get(focusedId)?.querySelector(".agent-session-open");
      replacement?.focus({ preventScroll: true });
    }
  }

  appendState(title, description = "") {
    const state = document.createElement("div");
    state.className = "agent-session-empty-state";
    const heading = document.createElement("div");
    heading.className = "agent-session-empty-title";
    heading.textContent = title;
    state.appendChild(heading);
    if (description) {
      const detail = document.createElement("div");
      detail.className = "agent-session-empty-description";
      detail.textContent = description;
      state.appendChild(detail);
    }
    this.listElement.appendChild(state);
  }

  appendErrorState() {
    const state = document.createElement("div");
    state.className = "agent-session-empty-state agent-session-empty-error";
    const heading = document.createElement("div");
    heading.className = "agent-session-empty-title";
    heading.textContent = "Conversation storage unavailable";
    const description = document.createElement("div");
    description.className = "agent-session-empty-description";
    description.textContent = "New conversations will stay only in this window and won't be saved after NCE closes.";
    state.append(heading, description, this.createRetryButton());
    this.listElement.appendChild(state);
  }

  createRetryButton() {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "agent-session-retry-button";
    retry.textContent = "Retry";
    retry.disabled = this.options.retrying === true;
    retry.addEventListener("click", () => this.sidebar.retryConversationLoad());
    return retry;
  }

  createRow(summary) {
    const sessionId = String(summary.id);
    const row = document.createElement("div");
    row.className = "agent-session-row";
    row.dataset.sessionId = sessionId;
    row.setAttribute("role", "listitem");
    const runtime = this.sidebar.getSessionListState(summary);
    row.classList.toggle("is-current", sessionId === this.sidebar.activeSessionId);
    row.classList.toggle("is-running", runtime.state === "running");
    row.classList.toggle("needs-approval", runtime.state === "approval");
    row.classList.toggle("has-error", runtime.state === "error");
    row.classList.toggle("is-loading", this.openingSessionId === sessionId);

    const open = document.createElement("button");
    open.type = "button";
    open.className = "agent-session-open";
    open.dataset.sessionId = sessionId;
    open.title = String(summary.title || "New session");
    open.setAttribute("aria-label", `${summary.title || "New session"}${runtime.label ? `, ${runtime.label}` : ""}`);
    if (this.openingSessionId === sessionId) {
      open.setAttribute("aria-busy", "true");
      open.disabled = true;
    }
    if (sessionId === this.sidebar.activeSessionId) open.setAttribute("aria-current", "true");
    open.addEventListener("click", () => this.sidebar.openSession(sessionId));

    const indicator = document.createElement("span");
    indicator.className = `agent-session-indicator is-${runtime.state}`;
    indicator.setAttribute("aria-hidden", "true");
    if (runtime.state === "running") indicator.classList.add("agent-session-indicator-running");
    open.appendChild(indicator);

    const title = document.createElement("span");
    title.className = "agent-session-title";
    title.textContent = String(summary.title || "New session");
    open.appendChild(title);
    row.appendChild(open);

    const more = document.createElement("button");
    more.type = "button";
    more.className = "agent-session-more";
    more.dataset.sessionId = sessionId;
    more.title = "Session actions";
    more.setAttribute("aria-label", `Actions for ${summary.title || "New session"}`);
    more.setAttribute("aria-haspopup", "menu");
    more.innerHTML = '<i class="fi fi-rr-menu-dots" aria-hidden="true"></i>';
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      const rect = more.getBoundingClientRect();
      this.openMenu(summary, { x: Math.round(rect.left), y: Math.round(rect.bottom) });
    });
    row.appendChild(more);
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openMenu(summary, { x: Math.round(event.clientX), y: Math.round(event.clientY) });
    });
    this.rowsById.set(sessionId, row);
    return row;
  }

  openMenu(summary, position) {
    this.sidebar.editor.contextMenuManager?.openContextMenu(
      "agent-session",
      summary,
      position,
    );
  }

  dateGroup(timestamp) {
    const date = new Date(Number(timestamp) || Date.now());
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.max(0, Math.floor((startOfToday - startOfDate) / 86_400_000));
    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 7) return "Previous 7 days";
    if (days < 30) return "Previous 30 days";
    return "Older";
  }

  beginRename(sessionId) {
    const row = this.rowsById.get(sessionId);
    const summary = this.summaries.find((entry) => entry.id === sessionId);
    const title = row?.querySelector(".agent-session-title");
    if (!row || !summary || !title) return false;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "agent-session-rename-input";
    input.value = summary.title || "New session";
    input.setAttribute("aria-label", `Rename ${summary.title || "session"}`);
    input.addEventListener("click", (event) => event.stopPropagation());
    title.replaceWith(input);

    let finished = false;
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      if (commit && value && value !== summary.title) {
        const renamed = await this.sidebar.renameSession(sessionId, value);
        if (renamed === false) this.render(this.summaries, this.options);
      } else {
        this.render(this.summaries, this.options);
      }
      this.focusSession(sessionId);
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

  handleListKeydown(event) {
    if (!(["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))) return;
    const buttons = [...this.listElement.querySelectorAll(".agent-session-open")];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement);
    let next = index;
    if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, index < 0 ? 0 : index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index < 0 ? buttons.length - 1 : index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    event.preventDefault();
    buttons[next]?.focus();
  }
}
