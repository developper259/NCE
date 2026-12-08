class LazyAgentSidebar extends Sidebar {
  constructor(editor) {
    super("agent", "Agent", "fi fi-rr-sparkles", "right", editor);
    this.loadingError = null;
    this.pendingConfigState = null;
    this.pendingScrollState = false;
  }

  ensureLoaded() {
    return this.editor.ensureAgentSidebar();
  }

  onOpen() {
    this.loadingError = null;
    void this.ensureLoaded().catch((error) => {
      this.loadingError = error;
      console.error("Failed to load Agent feature:", error);
      this.refresh();
    });
  }

  render() {
    if (this.loadingError) return this.renderLoadError();
    return this.renderSkeleton();
  }

  renderSkeleton() {
    const container = document.createElement("div");
    container.className = "agent-sidebar-container agent-lazy-shell";
    container.setAttribute("role", "status");
    container.setAttribute("aria-live", "polite");
    container.setAttribute("aria-label", "Chargement de l'Agent");

    const header = document.createElement("div");
    header.className = "sidebar-main-title agent-sidebar-header";
    const title = document.createElement("span");
    title.textContent = "AGENT";
    header.appendChild(title);
    container.appendChild(header);

    const sessions = document.createElement("div");
    sessions.className = "agent-session-list agent-lazy-sessions";
    sessions.setAttribute("aria-hidden", "true");
    const action = document.createElement("div");
    action.className = "agent-lazy-new-session";
    const actionLine = this.createLazyLine("agent-lazy-line-action");
    action.appendChild(actionLine);
    const search = document.createElement("div");
    search.className = "agent-session-search-wrap agent-lazy-search";
    search.appendChild(this.createLazyLine("agent-lazy-line-search"));
    const list = document.createElement("div");
    list.className = "agent-session-list-scroll agent-lazy-session-scroll";
    for (const [headingText, count] of [["", 3], ["", 3]]) {
      const heading = document.createElement("div");
      heading.className = "agent-session-group-heading agent-lazy-group";
      heading.textContent = headingText;
      list.appendChild(heading);
      for (let index = 0; index < count; index += 1) {
        const row = document.createElement("div");
        row.className = "agent-session-row agent-lazy-row";
        const line = this.createLazyLine("agent-lazy-line-session");
        row.appendChild(line);
        list.appendChild(row);
      }
    }
    sessions.append(action, search, list);
    container.appendChild(sessions);

    return container;
  }

  createLazyLine(className) {
    const line = document.createElement("span");
    line.className = `agent-lazy-line ${className}`;
    return line;
  }

  renderLoadError() {
    const container = document.createElement("div");
    container.className = "agent-sidebar-container agent-lazy-shell";

    const header = document.createElement("div");
    header.className = "sidebar-main-title agent-sidebar-header";
    const title = document.createElement("span");
    title.textContent = "AGENT";
    header.appendChild(title);
    container.appendChild(header);

    const row = document.createElement("div");
    row.className = "agent-state-row";
    const card = document.createElement("div");
    card.className = "agent-state-card agent-state-error";
    card.setAttribute("role", "alert");
    card.setAttribute("aria-live", "assertive");

    const icon = document.createElement("div");
    icon.className = "agent-state-icon";
    icon.setAttribute("aria-hidden", "true");
    const iconElement = document.createElement("i");
    iconElement.className = "fi fi-rr-triangle-warning";
    icon.appendChild(iconElement);

    const copy = document.createElement("div");
    copy.className = "agent-state-copy";
    const heading = document.createElement("div");
    heading.className = "agent-state-title";
    heading.textContent = "L'Agent n'a pas pu être chargé";
    const description = document.createElement("div");
    description.className = "agent-state-description";
    description.textContent = "Le panneau Agent n'a pas pu être initialisé.";
    const hint = document.createElement("div");
    hint.className = "agent-state-hint";
    hint.textContent = "Fermez puis rouvrez le panneau pour réessayer.";
    copy.append(heading, description, hint);
    card.append(icon, copy);
    row.appendChild(card);
    container.appendChild(row);

    return container;
  }

  getConfigState() {
    return this.pendingConfigState;
  }

  loadConfigState(state) {
    if (state && typeof state === "object") this.pendingConfigState = state;
    return Promise.resolve();
  }

  restoreScrollState() {
    this.pendingScrollState = true;
  }

  refreshModelSelector() {}

  flushAllConversationSaves() {
    return Promise.resolve();
  }

  sendMessage(...args) {
    return this.ensureLoaded().then((sidebar) => sidebar.sendMessage(...args));
  }

  requestApiKey(...args) {
    return this.ensureLoaded().then((sidebar) => sidebar.requestApiKey(...args));
  }

  refreshProviderApiKey(...args) {
    return this.ensureLoaded().then((sidebar) => sidebar.refreshProviderApiKey(...args));
  }
}
