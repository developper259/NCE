class ExternalFileDropController {
  constructor(editor) {
    this.editor = editor;
    this.api = editor.api;
    this.dragDepth = 0;
    this.state = "hidden";
    this.overlayKind = "file";
    this.dragOperationId = 0;
    this.statusTimer = null;
    this.statusGeneration = 0;
    this.destroyed = false;
    this.overlay = this.createOverlay();

    this.onDragEnter = this.handleDragEnter.bind(this);
    this.onDragOver = this.handleDragOver.bind(this);
    this.onDragLeave = this.handleDragLeave.bind(this);
    this.onDrop = this.handleDrop.bind(this);
    this.onWindowBlur = () => {
      this.dragOperationId += 1;
      this.hideOverlay();
    };
    this.onUnload = this.destroy.bind(this);
    this.externalFileOpenQueue = Promise.resolve();
    this.onExternalFiles = (request) => {
      this.externalFileOpenQueue = this.externalFileOpenQueue
        .then(() => this.openExternalFiles(request))
        .catch((error) => console.error("[External Open] Delivery failed", error));
    };
    this.onExternalResult = (result) => this.showResult(result);
    window.addEventListener("dragenter", this.onDragEnter, true);
    window.addEventListener("dragover", this.onDragOver, true);
    window.addEventListener("dragleave", this.onDragLeave, true);
    window.addEventListener("drop", this.onDrop, true);
    window.addEventListener("blur", this.onWindowBlur);
    window.addEventListener("unload", this.onUnload, { once: true });
    this.unsubscribeExternalFiles = this.api.onExternalFilesRequested?.(this.onExternalFiles) || null;
    this.unsubscribeExternalResult = this.api.onExternalOpenResult?.(this.onExternalResult) || null;
  }

  createOverlay() {
    const overlay = document.createElement("div");
    overlay.className = "nce-external-drop-overlay";
    overlay.setAttribute("aria-hidden", "true");
    const card = document.createElement("div");
    card.className = "nce-external-drop-card";
    const title = document.createElement("strong");
    title.className = "nce-external-drop-title";
    title.textContent = "Drop files to open";
    const details = document.createElement("span");
    details.className = "nce-external-drop-details";
    details.textContent = "Files open in this window.";
    card.append(title, details);
    overlay.append(card);
    this.editor.mainSection.append(overlay);
    return overlay;
  }

  getDroppedItemKind(dataTransfer, canReadEntries = false) {
    const kinds = [];
    for (const item of Array.from(dataTransfer?.items || [])) {
      if (item?.kind !== "file") continue;
      const type = String(item.type || "").toLowerCase();
      if (type === "inode/directory" || type === "application/x-directory") {
        kinds.push("directory");
        continue;
      }
      if (canReadEntries) {
        try {
          const entry = item.webkitGetAsEntry?.();
          if (entry?.isDirectory) {
            kinds.push("directory");
            continue;
          }
          if (entry?.isFile) {
            kinds.push("file");
            continue;
          }
        } catch {}
      }
      if (!type || type === "application/octet-stream") {
        kinds.push("unknown");
        continue;
      }
      kinds.push("file");
    }
    if (kinds.includes("directory")) return "directory";
    if (!kinds.length || kinds.includes("unknown")) return "unknown";
    return "file";
  }

  resolveDropRoute(target) {
    const explorerTarget = this.editor.fileExplorer?.resolveExternalDropTarget?.(target);
    if (explorerTarget) return { kind: "explorer", ...explorerTarget };
    const tabStrip = this.editor.fileManagerOBJ?.querySelector?.(".files-ul");
    if (tabStrip?.contains?.(target)) return { kind: "open", zone: "tabs" };
    if (this.editor.editorOBJ?.contains?.(target)) return { kind: "open", zone: "editor" };
    return { kind: "generic" };
  }

  getDropCount(dataTransfer) {
    return Math.max(
      Array.from(dataTransfer?.items || []).filter((item) => item?.kind === "file").length,
      Array.from(dataTransfer?.files || []).length,
      1,
    );
  }

  updateRoutedDropFeedback(event) {
    const explorer = this.editor.fileExplorer;
    explorer?.clearExternalDropFeedback?.();
    const route = this.resolveDropRoute(event.target);
    const kind = this.getDroppedItemKind(event.dataTransfer, true);
    if (route.kind === "explorer") {
      const valid = Boolean(route.path);
      if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? "copy" : "none";
      if (valid) {
        event.preventDefault?.();
        explorer?.updateExternalDropFeedback?.(route, this.getDropCount(event.dataTransfer), true);
      } else {
        this.hideOverlay();
      }
      return route;
    }
    if (route.kind === "open") {
      const editable = route.zone === "editor" &&
        event.target?.closest?.(".editor-search-bar, input, textarea, [contenteditable='true']");
      const valid = !editable && kind === "file";
      if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? "copy" : "none";
      if (valid) {
        event.preventDefault?.();
        if (route.zone === "editor")
          this.showOpenFilesFeedback(this.getDropCount(event.dataTransfer));
        else this.hideOverlay();
      } else {
        this.hideOverlay();
      }
      return { ...route, editable: Boolean(editable), valid };
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    this.showOverlay(event.dataTransfer);
    return route;
  }

  updateOverlayCopy(kind, force = false) {
    const overlayKind = ["directory", "file", "unknown"].includes(kind) ? kind : "unknown";
    if (!force && overlayKind === this.overlayKind) return;
    this.overlayKind = overlayKind;
    const title = this.overlay?.querySelector(".nce-external-drop-title");
    const details = this.overlay?.querySelector(".nce-external-drop-details");
    const copy = this.overlayKind === "directory"
      ? {
          title: "Drop folders to open",
          details: "Folders open here when this window is empty, otherwise in a new window.",
        }
      : this.overlayKind === "file"
        ? { title: "Drop files to open", details: "Files open in this window." }
        : { title: "Drop item to open", details: "" };
    if (title && title.textContent !== copy.title) title.textContent = copy.title;
    if (details && details.textContent !== copy.details) details.textContent = copy.details;
  }

  updateOverlayBounds() {
    const container = this.editor.mainSection;
    const fileManager = this.editor.fileManagerOBJ;
    const editor = this.editor.editorOBJ;
    if (!container || !editor || !this.overlay) return;

    const containerRect = container.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    const fileManagerRect = fileManager?.getBoundingClientRect();
    if (!containerRect.width || !containerRect.height || !editorRect.height) return;

    const overlayTop = fileManagerRect?.height ? fileManagerRect.top : editorRect.top;
    const intersectsOverlayVertically = (rect) =>
      rect.bottom > overlayTop && rect.top < editorRect.bottom;

    let left = Math.max(0, editorRect.left - containerRect.left);
    let right = Math.max(0, containerRect.right - editorRect.right);

    const leftSidebarRect = container.querySelector(".sidebar-left")?.getBoundingClientRect();
    if (leftSidebarRect && intersectsOverlayVertically(leftSidebarRect)) {
      left = Math.max(left, leftSidebarRect.right - containerRect.left + 2);
    }

    const rightSidebarRect = container.querySelector(".sidebar-right")?.getBoundingClientRect();
    if (rightSidebarRect && intersectsOverlayVertically(rightSidebarRect)) {
      right = Math.max(right, containerRect.right - rightSidebarRect.left + 2);
    }

    left = Math.min(containerRect.width, Math.max(0, left));
    right = Math.min(containerRect.width - left, Math.max(0, right));
    this.overlay.style.top = `${Math.max(0, overlayTop - containerRect.top)}px`;
    this.overlay.style.bottom = `${Math.max(0, containerRect.bottom - editorRect.bottom)}px`;
    this.overlay.style.left = `${left}px`;
    this.overlay.style.right = `${right}px`;
  }

  isSystemFileDrag(dataTransfer) {
    if (!dataTransfer) return false;
    const types = Array.from(dataTransfer.types || []);
    if (types.includes("Files")) return true;
    return Array.from(dataTransfer.items || []).some((item) => item?.kind === "file");
  }

  getFilePaths(dataTransfer) {
    const files = Array.from(dataTransfer?.files || []);
    return files.map((file) => {
      try {
        const filePath = this.api.getPathForDroppedFile?.(file);
        return typeof filePath === "string" ? filePath : "";
      } catch (error) {
        console.warn("[External Open] Electron could not resolve a dropped path", error);
        return "";
      }
    });
  }

  handleDragEnter(event) {
    if (!this.isSystemFileDrag(event.dataTransfer)) return;
    this.dragDepth += 1;
    this.updateRoutedDropFeedback(event);
  }

  handleDragOver(event) {
    if (!this.isSystemFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    this.updateRoutedDropFeedback(event);
  }

  handleDragLeave(event) {
    if (this.dragDepth === 0) return;
    const target = event.relatedTarget;
    if (target?.nodeType && document.documentElement.contains(target)) return;
    this.dragDepth = 0;
    this.dragOperationId += 1;
    this.editor.fileExplorer?.clearExternalDropFeedback?.();
    this.hideOverlay();
  }

  handleDrop(event) {
    if (!this.isSystemFileDrag(event.dataTransfer)) return;
    const route = this.resolveDropRoute(event.target);
    const kind = this.getDroppedItemKind(event.dataTransfer, true);
    const paths = this.getFilePaths(event.dataTransfer);
    // Consume only real file drops. Text, links and NCE's internal drag payloads
    // continue through the application's existing handlers.
    if (!Array.from(event.dataTransfer?.files || []).length) {
      this.dragDepth = 0;
      this.dragOperationId += 1;
      this.hideOverlay();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const operationId = this.dragOperationId;
    this.dragDepth = 0;
    this.editor.fileExplorer?.clearExternalDropFeedback?.();
    this.hideOverlay();
    if (route.kind === "explorer") {
      if (!route.path) return;
      Promise.resolve(this.editor.fileExplorer?.importDroppedPaths?.(paths, route.path)).catch((error) => {
        console.error("[External Import] Drop request failed", error);
        this.editor.fileExplorer?.notifyUser?.(
          "error", "Import failed", error?.message || "The dropped items could not be imported.",
        );
      });
      return;
    }
    if (route.kind === "open") {
      const editable = route.zone === "editor" &&
        event.target?.closest?.(".editor-search-bar, input, textarea, [contenteditable='true']");
      if (editable || kind === "directory") return;
      Promise.resolve(this.api.openDroppedFilesOnly?.(paths)).then(async (result) => {
        if (operationId !== this.dragOperationId || result?.accepted !== true ||
            !Array.isArray(result.paths) || result.paths.length === 0) {
          if (result?.code && !["NOT_FILES", "INVALID_PATHS"].includes(result.code) &&
              operationId === this.dragOperationId) {
            this.showStatus("NCE could not open the dropped files.");
          }
          return;
        }
        try {
          await this.editor.tabManager.openFilePaths(result.paths, true);
        } catch (error) {
          console.error("[External Open] Could not open dropped files", error);
          if (operationId === this.dragOperationId)
            this.showStatus("NCE could not open the dropped files.");
        }
      }).catch((error) => {
        console.error("[External Open] File-only drop failed", error);
        if (operationId === this.dragOperationId)
          this.showStatus("NCE could not open the dropped files.");
      });
      return;
    }
    Promise.resolve(this.api.openDroppedFiles?.(paths)).then(
      (result) => this.applyDropResult(result, operationId),
      (error) => {
        console.error("[External Open] Drop request failed", error);
        if (operationId === this.dragOperationId) {
          this.showStatus("NCE could not process the dropped items.");
        }
      },
    );
  }

  async applyDropResult(result, operationId) {
    if (operationId !== this.dragOperationId) return;
    const inTargetFolders = Array.isArray(result?.openInTargetFolders)
      ? result.openInTargetFolders
      : [];
    if (inTargetFolders.length) {
      try {
        const opened = await this.editor.fileExplorer?.requestWorkspaceSwitch?.(
          inTargetFolders[0],
        );
        if (!opened) {
          if (operationId === this.dragOperationId) {
            this.showStatus("NCE could not open the dropped folder.");
          }
          return;
        }
      } catch (error) {
        console.error("[External Open] Could not open the dropped folder", error);
        if (operationId === this.dragOperationId) {
          this.showStatus("NCE could not open the dropped folder.");
        }
        return;
      }
      if (operationId !== this.dragOperationId) return;
    }
    this.showResult(result);
  }

  async openExternalFiles(request) {
    if (!request || typeof request.requestId !== "string" || !Array.isArray(request.paths)) return;
    const openedPaths = [];
    const failures = [];
    for (const filePath of request.paths) {
      if (typeof filePath !== "string") {
        failures.push({ path: "", message: "NCE received an invalid file path." });
        await this.reportExternalOpenProgress(request.requestId, request.attempt);
        continue;
      }
      try {
        const opened = await this.editor.tabManager.openFileWithPath(filePath);
        if (!opened) throw new Error("NCE did not open this file.");
        openedPaths.push(filePath);
      } catch (error) {
        const message = error?.message || "The file could not be opened.";
        failures.push({ path: filePath, message });
        console.warn("[External Open] Failed to open file", filePath, error);
      }
      await this.reportExternalOpenProgress(request.requestId, request.attempt);
    }
    try {
      await this.api.acknowledgeExternalOpen?.(
        request.requestId,
        request.attempt,
        { openedPaths, failures },
      );
    } catch (error) {
      console.error("[External Open] Failed to acknowledge opened files", error);
    }
  }

  async reportExternalOpenProgress(requestId, attempt) {
    try {
      await this.api.reportExternalOpenProgress?.(requestId, attempt);
    } catch (error) {
      console.warn("[External Open] Failed to report delivery progress", error);
    }
  }

  showOverlay(dataTransfer) {
    if (this.destroyed || !this.overlay) return;
    this.overlay.classList.remove("nce-open-files-feedback");
    this.updateOverlayCopy(this.getDroppedItemKind(dataTransfer));
    if (this.state === "dragging") return;
    this.updateOverlayBounds();
    this.dragOperationId += 1;
    this.clearStatusTimer();
    this.resetStatusContent();
    this.state = "dragging";
    this.overlay.classList.remove("nce-external-drop-result");
    this.overlay.classList.add("nce-external-drop-visible");
  }

  hideOverlay() {
    this.dragDepth = 0;
    if (!this.overlay) return;
    this.clearStatusTimer();
    this.state = "hidden";
    this.overlay.classList.remove(
      "nce-external-drop-visible",
      "nce-external-drop-result",
      "nce-open-files-feedback",
    );
    this.resetStatusContent();
  }

  showOpenFilesFeedback(count) {
    if (this.destroyed || !this.overlay || !Number.isInteger(count) || count < 1) return;
    if (this.overlay.classList.contains("nce-open-files-feedback")) return;
    this.updateOverlayBounds();
    const title = this.overlay.querySelector(".nce-external-drop-title");
    const details = this.overlay.querySelector(".nce-external-drop-details");
    if (title) title.textContent = `Open ${count} file${count === 1 ? "" : "s"}`;
    if (details) details.textContent = "";
    this.state = "internal-open";
    this.overlay.classList.remove("nce-external-drop-result");
    this.overlay.classList.add("nce-external-drop-visible", "nce-open-files-feedback");
  }

  hideOpenFilesFeedback() {
    if (!this.overlay?.classList.contains("nce-open-files-feedback")) return;
    this.hideOverlay();
  }

  showResult(result) {
    const failures = Array.isArray(result?.failures) ? result.failures : [];
    if (!failures.length) return;
    const firstFailure = failures[0];
    const detail = typeof firstFailure?.message === "string" ? firstFailure.message : "Some items could not be opened.";
    this.showStatus(`Could not open ${failures.length} item${failures.length === 1 ? "" : "s"}: ${detail}`);
  }

  showStatus(message) {
    if (this.destroyed || !this.overlay) return;
    this.updateOverlayBounds();
    const title = this.overlay.querySelector(".nce-external-drop-title");
    const details = this.overlay.querySelector(".nce-external-drop-details");
    if (title) title.textContent = message;
    if (details) details.textContent = "";
    this.state = "error";
    this.overlay.classList.add("nce-external-drop-visible", "nce-external-drop-result");
    this.clearStatusTimer();
    const generation = this.statusGeneration;
    this.statusTimer = setTimeout(() => {
      if (generation !== this.statusGeneration) return;
      this.statusTimer = null;
      this.hideOverlay();
    }, 3500);
  }

  clearStatusTimer() {
    this.statusGeneration += 1;
    clearTimeout(this.statusTimer);
    this.statusTimer = null;
  }

  resetStatusContent() {
    this.updateOverlayCopy(this.overlayKind, true);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.state = "hidden";
    this.dragDepth = 0;
    this.clearStatusTimer();
    window.removeEventListener("dragenter", this.onDragEnter, true);
    window.removeEventListener("dragover", this.onDragOver, true);
    window.removeEventListener("dragleave", this.onDragLeave, true);
    window.removeEventListener("drop", this.onDrop, true);
    window.removeEventListener("blur", this.onWindowBlur);
    window.removeEventListener("unload", this.onUnload);
    this.unsubscribeExternalFiles?.();
    this.unsubscribeExternalResult?.();
    this.overlay?.remove();
    this.overlay = null;
  }
}
