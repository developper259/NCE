class LanguageEnvironmentPopover {
  constructor(editor, anchor) {
    this.editor = editor;
    this.anchor = anchor;
    this.open = false;
    this.busy = new Set();
    this.lastRender = "";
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
    this.unsubscribeInventory = editor.api?.versionManager?.onEvent?.((event) => {
      if (event?.type === "inventory-changed" || event?.type === "component-operation") {
        editor.runAction?.invalidateRuntimeAnswers?.();
        this.refresh();
      }
    });
    this.refresh();
  }

  getContext() {
    const file = this.editor.tabManager?.activeFile;
    if (!file || !file.language || !file.path || file.isDiffView || file.largeFileMode ||
        this.editor.bottomBarElement?.classList?.contains("bottomBar-settings-mode")) return null;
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
    this.element.querySelector("button")?.focus();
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
    this.close();
    document.removeEventListener("pointerdown", this.clickOutside, true);
    window.removeEventListener("keydown", this.keyDown, true);
    window.removeEventListener("resize", this.resize);
    this.unsubscribeLsp?.(); this.unsubscribeTab?.(); this.unsubscribeInventory?.();
    this.element.remove();
  }
  position() {
    if (!this.open) return;
    const anchor = this.anchor.getBoundingClientRect();
    const width = Math.max(0, Math.min(336, window.innerWidth - 16));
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
    const lsp = this.editor.lspController?.getLanguageEnvironment?.(file) || { state: "unknown", servers: [] };
    const values = [runtime.state, runtime.version, runtime.executable, runtime.reason,
      ...lsp.servers.flatMap((server) => [server.id, server.state, server.error, server.progress?.message, server.progress?.percentage])];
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
    const states = [runtime.state, ...(lsp.servers || []).map((server) => server.state)];
    if (states.includes("error")) return "error";
    if (states.includes("checking") || states.includes("starting") || states.includes("initializing") || states.includes("indexing")) return "checking";
    if (states.includes("not-installed") || states.includes("installed-inactive") || states.includes("unavailable")) return "attention";
    if (states.some((state) => state === "unknown")) return "unknown";
    const applicable = states.filter((state) => state !== "not-applicable" && state !== "disabled");
    if (applicable.length && applicable.every((state) => state === "available" || state === "ready")) return "ready";
    return "unknown";
  }
  stateLabel(state) {
    return ({ available: "Available", checking: "Checking…", "not-installed": "Not installed",
      "invalid-configuration": "Invalid configuration", unsupported: "Unsupported", "not-applicable": "Not applicable",
      unavailable: "Unavailable", unknown: "Unable to verify", ready: "Ready", starting: "Starting…",
      initializing: "Initializing…", indexing: "Indexing", "installed-inactive": "Installed · inactive", "not-attached": "Not attached to document",
      disabled: "Disabled", stopped: "Stopped", error: "Error" })[state] || "Unknown";
  }
  render(file, label, runtime, lsp) {
    const fragment = document.createDocumentFragment();
    const heading = document.createElement("header");
    heading.className = "language-environment-heading";
    const eyebrow = document.createElement("span"); eyebrow.textContent = "Language Environment";
    const title = document.createElement("strong"); title.textContent = label;
    heading.append(eyebrow, title); fragment.append(heading);
    const runtimeSection = document.createElement("section");
    runtimeSection.className = "language-environment-section";
    runtimeSection.append(this.sectionTitle("Runtime"));
    const runtimeName = runtime.label || runtime.name || runtime.language;
    runtimeSection.append(this.row(runtimeName ? `${runtimeName}${runtime.version ? ` ${runtime.version}` : ""}` : "Runtime", runtime.state,
      [runtime.source ? this.sourceLabel(runtime.source) : "", runtime.executable || "", runtime.reason || ""].filter(Boolean).join("\n")));
    if (runtime.state === "not-installed")
      runtimeSection.append(this.action(String(file.language).toLowerCase() === "python"
        ? "Install Runtime" : "Manage Environment", () => this.manage(file.language)));
    else if (runtime.state === "invalid-configuration" || runtime.state === "available")
      runtimeSection.append(this.action("Configure Runtime", () => this.configureRuntime(file.language)));
    else if (runtime.state === "unknown" && runtime.canRetry)
      runtimeSection.append(this.action("Retry", () => this.editor.runAction?.invalidateRuntimeAnswers?.()));
    fragment.append(runtimeSection);
    const serverSection = document.createElement("section"); serverSection.className = "language-environment-section";
    serverSection.append(this.sectionTitle("Language Server"));
    if (!lsp.servers?.length) serverSection.append(this.row("Language Server", lsp.state === "disabled" ? "disabled" : "not-applicable"));
    for (const server of lsp.servers || []) {
      const state = server.progress ? "indexing" :
        server.state === "ready" && !server.attached ? "not-attached" : server.state;
      const detail = [server.error, server.root, server.executable, server.progress?.message,
        Number.isFinite(server.progress?.percentage) ? `${server.progress.percentage}%` : ""].filter(Boolean).join("\n");
      const row = this.row(server.name, state, detail);
      if (server.progress) row.dataset.progress = Number.isFinite(server.progress.percentage) ? String(server.progress.percentage) : "indeterminate";
      if (["ready", "error", "stopped", "starting", "initializing"].includes(server.state)) {
        const action = this.action("Restart Language Server", () => this.restart(server));
        action.disabled = this.busy.has(server.id); row.append(action);
      }
      if (server.state === "not-installed")
        row.append(this.action("Install Language Server", () => this.manage(file.language)));
      if (server.state === "disabled") {
        const enable = this.action("Enable Language Server", () => this.enableServer(server));
        enable.disabled = this.busy.has(server.id);
        row.append(enable);
      }
      serverSection.append(row);
    }
    fragment.append(serverSection);
    const footer = document.createElement("footer"); footer.className = "language-environment-footer";
    const manage = this.action("Manage Environment", () => this.manage(file.language)); footer.append(manage); fragment.append(footer);
    this.element.replaceChildren(fragment);
  }
  sectionTitle(text) { const title = document.createElement("h3"); title.textContent = text; return title; }
  row(name, state, detail = "") {
    const row = document.createElement("div"); row.className = "language-environment-row";
    const info = document.createElement("div"); info.className = "language-environment-info";
    const label = document.createElement("strong"); label.textContent = name || "Runtime";
    const status = document.createElement("span"); status.textContent = this.stateLabel(state); status.dataset.state = state;
    info.append(label, status); row.append(info);
    if (detail) { row.title = detail; const details = document.createElement("span"); details.className = "language-environment-details"; details.textContent = detail.split("\n")[0]; row.append(details); }
    return row;
  }
  action(text, callback) { const button = document.createElement("button"); button.type = "button"; button.textContent = text; button.addEventListener("click", callback); return button; }
  sourceLabel(source) { return ({ internal: "Built-in", "version-manager": "Managed", project: "Project", configured: "Configured", system: "System" })[source] || source; }
  async manage(language) {
    this.close();
    await this.editor.openVersionManagerForLanguage?.(language);
  }
  async configureRuntime(language) {
    this.close();
    await this.editor.openSettings?.("Run");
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
