class LanguageEnvironmentPopover {
  constructor(editor, anchor) {
    this.editor = editor;
    this.anchor = anchor;
    this.open = false;
    this.busy = new Set();
    this.packageOperations = new Map();
    this.componentOperations = new Map();
    this.operationEventVersion = 0;
    this.destroyed = false;
    this.lastRender = "";
    this.ui = null;
    this.currentLanguage = null;
    this.element = document.createElement("section");
    this.element.className = "language-environment-popover";
    this.element.id = "language-environment-popover";
    this.element.hidden = true;
    this.element.setAttribute("role", "dialog");
    this.element.setAttribute("aria-label", "Language Environment");
    this.clickOutside = (event) => {
      if (this.open && !this.element.contains(event.target) && !this.anchor.contains(event.target)) this.close();
    };
    this.keyDown = (event) => {
      if (this.open && event.key === "Escape") { event.preventDefault(); this.close(true); }
    };
    this.resize = () => this.position();
    document.body.append(this.element);
    document.addEventListener("pointerdown", this.clickOutside, true);
    window.addEventListener("keydown", this.keyDown, true);
    window.addEventListener("resize", this.resize);
    this.unsubscribeLsp = editor.lspController?.onEnvironmentChange?.(() => this.refresh());
    this.unsubscribeTab = editor.tabManager?.onActiveTabChange?.(() => this.refresh());
    this.unsubscribeInventory = editor.api?.versionManager?.onEvent?.((event) => this.handleVersionManagerEvent(event));
    void this.loadPackageOperations();
    this.refresh();
  }

  getContext() {
    const file = this.editor.tabManager?.activeFile;
    if (!file || !file.language || !file.path || file.isDiffView || file.largeFileMode ||
        this.editor.bottomBarElement?.classList?.contains("bottomBar-settings-mode") ||
        this.editor.bottomBarElement?.classList?.contains("bottomBar-preview-mode")) return null;
    return file;
  }

  toggle() { return this.open ? this.close() : this.show(); }
  show() {
    if (!this.getContext()) return false;
    this.open = true;
    this.anchor.setAttribute("aria-expanded", "true");
    this.element.hidden = false;
    this.refresh();
    this.position();
    this.element.querySelector('button:not([hidden]):not(:disabled)')?.focus();
    return true;
  }
  close(restoreFocus = false) {
    this.open = false;
    this.element.hidden = true;
    this.anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus) this.anchor.focus();
    return true;
  }
  destroy() {
    this.destroyed = true;
    this.close();
    document.removeEventListener("pointerdown", this.clickOutside, true);
    window.removeEventListener("keydown", this.keyDown, true);
    window.removeEventListener("resize", this.resize);
    this.unsubscribeLsp?.(); this.unsubscribeTab?.(); this.unsubscribeInventory?.();
    this.element.remove();
  }
  async loadPackageOperations() {
    try {
      const eventVersion = this.operationEventVersion;
      const state = await this.editor.api?.versionManager?.getState?.();
      if (this.destroyed || eventVersion !== this.operationEventVersion || !Array.isArray(state?.operations)) return;
      this.packageOperations.clear();
      for (const operation of state.operations) {
        if (operation?.state === "running" && typeof operation.packageId === "string")
          this.packageOperations.set(operation.packageId, operation);
      }
      this.refresh();
    } catch { /* Live operation events still update the popover when state is unavailable. */ }
  }
  handleVersionManagerEvent(event) {
    if (event?.type === "inventory-changed") {
      this.editor.runAction?.invalidateRuntimeAnswers?.();
      this.refresh();
      return;
    }
    if (event?.type === "operation") {
      this.operationEventVersion += 1;
      const operation = event.operation;
      if (typeof operation?.packageId !== "string") return;
      if (operation.state === "running") this.packageOperations.set(operation.packageId, operation);
      else this.packageOperations.delete(operation.packageId);
      this.refresh();
      return;
    }
    if (event?.type === "component-operation") {
      this.operationEventVersion += 1;
      if (typeof event.packageId !== "string") return;
      if (event.state === "running") this.componentOperations.set(event.packageId, event);
      else this.componentOperations.delete(event.packageId);
      this.refresh();
    }
  }
  position() {
    if (!this.open) return;
    const anchor = this.anchor.getBoundingClientRect();
    const width = Math.max(0, Math.min(310, window.innerWidth - 16));
    this.element.style.width = `${width}px`;
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - 8));
    this.element.style.left = `${left}px`;
    const availableAbove = anchor.top - 16;
    if (availableAbove >= 120) {
      this.element.style.top = "auto";
      this.element.style.bottom = `${window.innerHeight - anchor.top + 6}px`;
      this.element.style.maxHeight = `${availableAbove}px`;
    } else {
      this.element.style.bottom = "auto";
      this.element.style.top = "8px";
      this.element.style.maxHeight = `${Math.max(80, window.innerHeight - 16)}px`;
    }
  }
  refresh() {
    const file = this.getContext();
    if (!file) {
      this.anchor.hidden = true;
      if (this.open) this.close();
      return;
    }
    this.anchor.hidden = false;
    const language = String(file.language).toLowerCase();
    const label = this.editor.bottomBar?.getLanguageLabel(language) || language;
    const runtime = this.editor.runAction?.getRuntimeStatus?.(file) || { state: "unknown" };
    const environment = this.editor.lspController?.getLanguageEnvironment?.(file) || { state: "unknown", servers: [] };
    const lsp = { ...environment, servers: (environment.servers || []).map((server) => {
      const operation = server.packageId && (this.packageOperations.get(server.packageId) || this.componentOperations.get(server.packageId));
      return operation?.state === "running" ? { ...server, state: "installing" } : server;
    }) };
    const values = [label, runtime.state, runtime.available, runtime.canRetry, runtime.label, runtime.version, runtime.source,
      runtime.executable, runtime.reason, runtime.expectedPath,
      ...lsp.servers.flatMap((server) => [server.id, server.name, server.state, server.error,
        server.source, server.installable, server.packageId, server.unavailableReason, server.attached, server.root,
        server.progress?.message, server.progress?.percentage,
        this.packageOperations.get(server.packageId)?.progress?.percentage,
        this.packageOperations.get(server.packageId)?.progress?.message,
        this.componentOperations.get(server.packageId)?.message])];
    const health = this.health(runtime, lsp);
    const fingerprint = JSON.stringify([file.path, language, values, health, [...this.busy].sort()]);
    this.anchor.dataset.state = health;
    const healthLabel = ({ ready: "Ready", attention: "Needs attention", error: "Error", checking: "Checking", unknown: "Unknown" })[health] || "Unknown";
    this.anchor.title = `Language Environment: ${healthLabel}`;
    this.anchor.setAttribute("aria-label", `Language Environment for ${label}: ${healthLabel}`);
    if (fingerprint === this.lastRender) return;
    this.lastRender = fingerprint;
    this.render(file, label, runtime, lsp);
    if (this.open) this.position();
  }
  health(runtime, lsp) {
    const runtimeState = runtime.state || (runtime.available === true ? "available" : "unknown");
    const states = [runtimeState, ...(lsp.servers || []).map((server) => server.state)];
    if (states.includes("error") || states.includes("installation-corrupt")) return "error";
    if (states.includes("checking") || states.includes("starting") || states.includes("initializing") || states.includes("indexing") || states.includes("installing")) return "checking";
    if (states.some((state) => ["invalid-configuration", "dependency-missing", "installed-inactive", "not-attached", "stopped"].includes(state))) return "attention";
    if (states.some((state) => ["unknown", "unavailable", "disabled", "unsupported"].includes(state))) return "unknown";
    const applicable = states.filter((state) => state !== "not-applicable");
    if (applicable.length && applicable.every((state) => state === "available" || state === "ready")) return "ready";
    return "unknown";
  }
  stateLabel(state) {
    return ({ available: "Available", checking: "Checking…", "not-installed": "Not installed",
      "invalid-configuration": "Invalid configuration", unsupported: "Unsupported", "not-applicable": "Not applicable",
      unavailable: "Unavailable", unknown: "Unable to verify", ready: "Ready", installing: "Installing…", starting: "Starting…",
      initializing: "Initializing…", indexing: "Indexing", "installed-inactive": "Installed · inactive", "not-attached": "Not attached to document",
      "installation-corrupt": "Installation corrupted", "dependency-missing": "Dependency missing",
      disabled: "Disabled", stopped: "Stopped", error: "Unable to start" })[state] || "Unknown";
  }
  render(file, label, runtime, lsp) {
    this.currentLanguage = file.language;
    if (!this.ui) this.createUi();
    this.ui.heading.textContent = label;

    const runtimeState = runtime.state || (runtime.available === true ? "available" : "unknown");
    const runtimeVisible = runtimeState !== "not-applicable";
    const runtimeName = runtime.label || runtime.name || runtime.language || label;
    const runtimeVersion = runtimeState === "available" && typeof runtime.version === "string" && runtime.version.trim()
      ? ` ${runtime.version.trim()}` : "";
    let runtimeDetail = this.stateLabel(runtimeState);
    if (runtimeState === "available") runtimeDetail = runtime.source
      ? this.sourceLabel(runtime.source) : this.stateLabel(runtimeState);
    const runtimeTooltip = [runtime.reason, runtime.expectedPath, runtime.executable]
      .filter((value) => typeof value === "string" && value.trim()).join("\n");
    const runtimeAction = this.runtimeAction(runtime, runtimeState, file.language);
    this.updateRow(this.ui.runtime, {
      visible: runtimeVisible,
      state: runtimeState,
      name: `${runtimeName}${runtimeVersion}`,
      subtitle: `Runtime · ${runtimeDetail}`,
      detail: runtimeTooltip,
      action: runtimeAction,
    });

    const server = lsp.servers?.[0] || null;
    if (server) {
      const packageOperation = server.packageId ? this.packageOperations?.get(server.packageId) : null;
      const componentOperation = server.packageId ? this.componentOperations?.get(server.packageId) : null;
      const installOperation = packageOperation || componentOperation || null;
      const installing = installOperation?.state === "running";
      const state = installing ? "installing" : server.progress ? "indexing" :
        server.state === "ready" && !server.attached ? "not-attached" : server.state;
      const progress = server.progress;
      const installProgress = installOperation?.progress;
      const installText = installing
        ? Number.isFinite(installProgress?.percentage)
          ? `Installing ${Math.round(installProgress.percentage)}%`
          : ["Installing…", installProgress?.message || installOperation?.message].filter(Boolean).join(" · ")
        : "";
      const progressText = installing ? installText : progress
        ? Number.isFinite(progress.percentage)
          ? `Indexing ${progress.percentage}%`
          : ["Indexing", progress.message].filter(Boolean).join(" · ")
        : this.stateLabel(state);
      const error = typeof server.error === "string" ? server.error : "";
      const detail = [installing ? installProgress?.message || installOperation?.message : error,
        server.root, server.executable, progress?.message]
        .filter((value) => typeof value === "string" && value.trim()).join("\n");
      this.updateRow(this.ui.server, {
        visible: true,
        state,
        name: server.name,
        subtitle: `Language Server · ${progressText}`,
        detail,
        action: this.serverAction(server, state, file.language),
      });
    } else {
      this.updateRow(this.ui.server, { visible: false });
    }
  }
  createUi() {
    const heading = document.createElement("header");
    heading.className = "language-environment-heading";
    const title = document.createElement("strong");
    heading.append(title);
    const runtime = this.createRow("runtime");
    const server = this.createRow("server");
    const footer = document.createElement("footer");
    footer.className = "language-environment-footer";
    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "language-environment-manage";
    manage.textContent = "Manage Environment";
    manage.addEventListener("click", () => this.manage(this.currentLanguage));
    footer.append(manage);
    this.element.replaceChildren(heading, runtime.row, server.row, footer);
    this.ui = { heading: title, runtime, server };
  }
  createRow(kind) {
    const row = document.createElement("div");
    row.className = `language-environment-row language-environment-${kind}`;
    row.setAttribute("role", "group");
    const icon = document.createElement("i");
    icon.className = "fi fi-rr-circle-small language-environment-state-icon";
    icon.setAttribute("aria-hidden", "true");
    const content = document.createElement("div");
    content.className = "language-environment-copy";
    const name = document.createElement("strong");
    name.className = "language-environment-name";
    const subtitle = document.createElement("span");
    subtitle.className = "language-environment-subtitle";
    content.append(name, subtitle);
    const action = document.createElement("button");
    action.type = "button";
    action.className = "language-environment-icon-action";
    action.hidden = true;
    const actionIcon = document.createElement("i");
    actionIcon.setAttribute("aria-hidden", "true");
    action.append(actionIcon);
    action.addEventListener("click", () => {
      const callback = action._languageEnvironmentAction;
      if (typeof callback === "function" && !action.disabled) void callback();
    });
    row.append(icon, content, action);
    return { row, icon, name, subtitle, action, actionIcon };
  }
  updateRow(view, state = {}) {
    view.row.hidden = state.visible !== true;
    if (!state.visible) return;
    const status = state.state || "unknown";
    view.row.dataset.state = status;
    view.row.setAttribute("aria-label", `${state.name || "Environment"}. ${state.subtitle || this.stateLabel(status)}${state.detail ? `. ${state.detail}` : ""}`);
    view.name.textContent = state.name || "";
    view.subtitle.textContent = state.subtitle || "";
    view.row.title = state.detail || "";
    const icon = this.statusIcon(status);
    view.icon.className = `fi ${icon.name} language-environment-state-icon${icon.spinning ? " is-spinning" : ""}`;
    view.icon.setAttribute("aria-label", this.stateLabel(status));
    const action = state.action;
    view.action.hidden = !action;
    view.action.disabled = !action || action.disabled === true;
    view.action.classList.toggle("is-spinning", action?.spinning === true);
    view.action.setAttribute("aria-label", action?.label || "");
    view.action.title = action?.label || "";
    view.action.dataset.action = action?.kind || "";
    view.action._languageEnvironmentAction = action?.run || null;
    view.actionIcon.className = `fi ${action?.icon || "fi-rr-circle-small"}`;
  }
  statusIcon(state) {
    if (state === "available" || state === "ready") return { name: "fi-rr-check-circle", spinning: false };
    if (["invalid-configuration", "dependency-missing", "disabled", "installed-inactive", "not-attached", "unsupported"].includes(state))
      return { name: "fi-rr-triangle-warning", spinning: false };
    if (["error", "installation-corrupt"].includes(state)) return { name: "fi-rr-cross-circle", spinning: false };
    if (["checking", "installing", "starting", "initializing", "indexing"].includes(state))
      return { name: "fi-rr-refresh", spinning: true };
    return { name: "fi-rr-minus-circle", spinning: false };
  }
  runtimeAction(runtime, state, language) {
    const key = String(runtime.language || language || "").toLowerCase();
    if (["available", "invalid-configuration"].includes(state) && ["python", "javascript"].includes(key))
      return { kind: "configure", label: "Configure Runtime", icon: "fi-rr-settings", run: () => this.configureRuntime(language) };
    if (state === "not-installed" && key === "python")
      return { kind: "install", label: "Install Runtime", icon: "fi-rr-download", run: () => this.manage(language) };
    if (state === "unknown" && runtime.canRetry)
      return { kind: "retry", label: "Retry Runtime Check", icon: "fi-rr-rotate-right", run: () => this.editor.runAction?.invalidateRuntimeAnswers?.() };
    return null;
  }
  serverAction(server, state, language) {
    if (state === "not-installed" && server.installable === true)
      return { kind: "install", label: "Download Language Server", icon: "fi-rr-download", run: () => this.manage(language) };
    if (state === "invalid-configuration")
      return { kind: "configure", label: "Configure Language Server", icon: "fi-rr-settings", run: () => this.configureLanguageServer() };
    if (["installation-corrupt", "dependency-missing"].includes(state) && server.installable === true)
      return { kind: "repair", label: "Repair Language Server", icon: "fi-rr-rotate-right", run: () => this.manage(language) };
    if (state === "disabled")
      return { kind: "enable", label: "Enable Language Server", icon: "fi-rr-play", disabled: this.busy.has(server.id), run: () => this.enableServer(server) };
    if (["ready", "error", "stopped"].includes(state))
      return { kind: "restart", label: "Restart Language Server", icon: "fi-rr-rotate-right",
        disabled: this.busy.has(server.id), spinning: this.busy.has(server.id), run: () => this.restart(server) };
    return null;
  }
  sourceLabel(source) { return ({ internal: "Built-in", "version-manager": "Managed", project: "Project", configured: "Configured", system: "System" })[source] || source; }
  async manage(language) {
    this.close();
    await this.editor.openVersionManagerForLanguage?.(language);
  }
  async configureRuntime(language) {
    this.close();
    await this.editor.openSettings?.("Run");
  }
  async configureLanguageServer() {
    this.close();
    await this.editor.openSettingsJson?.();
  }
  async enableServer(server) {
    if (this.busy.has(server.id)) return;
    this.busy.add(server.id); this.refresh();
    try {
      const current = SETTINGS_GET("lsp.servers") || {};
      const next = { ...current, [server.id]: { ...(current[server.id] || {}), enabled: true } };
      if (!(await SETTINGS_SET("lsp.servers", next))) throw new Error("Could not update the language server setting.");
      if (this.editor.lspController?.status?.enabled !== true && !(await SETTINGS_SET("lsp.enabled", true)))
        throw new Error("Could not enable language servers.");
      await this.editor.lspController?.refreshStatus?.();
    } catch (error) {
      this.editor.notificationManager?.error?.("Language Server", error instanceof Error ? error.message : "Could not enable the language server.");
    } finally { this.busy.delete(server.id); this.refresh(); }
  }
  async restart(server) {
    if (this.busy.has(server.id)) return;
    this.busy.add(server.id); this.refresh();
    try {
      const result = await this.editor.api?.lsp?.restartServer?.({ serverId: server.id, root: server.root || undefined });
      if (!result?.success) this.editor.notificationManager?.error?.("Language Server", result?.error || "Could not restart the language server.");
      await this.editor.lspController?.refreshStatus?.();
    } catch (error) {
      this.editor.notificationManager?.error?.("Language Server", error instanceof Error ? error.message : "Could not restart the language server.");
    } finally { this.busy.delete(server.id); this.refresh(); }
  }
}
