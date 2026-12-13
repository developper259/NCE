// Internal metadata directories are not user content: .nce holds workspace
// state and .git holds repository internals, so neither belongs in the tree.
const HIDDEN_EXPLORER_ENTRIES = new Set([".nce", ".git"]);

class FileExplorer extends Sidebar {
  constructor(editor) {
    super("file-explorer", "File Explorer", "fi fi-rr-folder", "left", editor);

    this.activeFilePath = null;
    this.files = [];
    this.rootPath = "";
    this.projectName = "";

    this.projectExpanded = true;
    this.isLoaded = false;
    this.isStale = false;
    this.staleFolderPaths = new Set();
    this.loadedFolderPaths = new Set();
    this.workspaceSwitching = false;
    this.pendingScrollTop = 0;
    this.internalDrag = null;
    this.dragTargetPath = null;
    this.dragAutoExpandTimer = null;
    this.dragAutoScrollFrame = null;
    this.dragPointerY = null;
    this.dragPreview = null;
    this.suppressNextTreeClick = false;
    this.onInternalDragWindowBlur = () => this.finishInternalDrag();
    this.onInternalDragKeyDown = (event) => {
      if (!this.internalDrag || event.key !== "Escape") return;
      event.preventDefault?.();
      event.stopPropagation?.();
      this.finishInternalDrag();
    };
    window.addEventListener?.("blur", this.onInternalDragWindowBlur);
    window.addEventListener?.("keydown", this.onInternalDragKeyDown, true);
    this.visibleRows = [];
    this.visibleRowByPath = new Map();
    this.visibleRowIndexByPath = new Map();
    this.selectedPaths = new Set();
    this.selectionAnchorPath = null;
    this.focusedPath = null;
    this.virtualRowStart = -1;
    this.virtualRowCount = 0;
    this.shell = null;
    this.projectHeader = null;
    this.projectArrow = null;
    this.projectTitle = null;
    this.workspaceIndexStats = null;
    this.deleteDialog = null;
    this.deleteDialogTitle = null;
    this.deleteDialogSubtitle = null;
    this.deleteDialogMessage = null;
    this.deleteDialogItemIcon = null;
    this.deleteDialogItemName = null;
    this.deleteDialogCheckboxLabel = null;
    this.deleteDialogCheckbox = null;
    this.deleteDialogCancelButton = null;
    this.deleteDialogDeleteButton = null;
    this.deleteDialogSession = null;
    this.deleteDialogFocusGeneration = 0;
    this.deleteProgressPreviousFocus = null;
    this.deleteWorkspaceGeneration = 0;
    this.pendingDeleteOperation = null;
    this.localRemovalTargets = new Map();
    this.deleteExplorerDestroyed = false;
    this.onDeleteDialogCancel = (event) => {
      event.preventDefault();
      this.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    };
    this.onDeleteDialogClose = () => this.completeDeleteConfirmation();
    this.onDeleteDialogClick = (event) => {
      if (event.target === this.deleteDialog)
        this.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    };
    this.onDeleteDialogCancelClick = () =>
      this.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    this.onDeleteDialogDeleteClick = () =>
      this.finishDeleteConfirmation({
        confirmed: true,
        dontAskAgain: this.deleteDialogCheckbox?.checked === true,
      });
    this.onDeleteWindowPageHide = () => {
      this.deleteExplorerDestroyed = true;
      this.invalidateDeleteContext({ restoreFocus: false });
    };
    window.addEventListener?.("pagehide", this.onDeleteWindowPageHide, { once: true });
    this.treeEmptyState = null;
    this.treeEmptyMessage = null;
    this.openFolderButton = null;
    this.cloneButton = null;
    this.treeViewport = null;
    this.treeLayer = null;
    this.treeLayerFast = null;
    this.virtualScroller = typeof FileExplorerScroller === "function"
      ? new FileExplorerScroller(editor, this) : null;
    this.scrollSaveTimer = null;
    this.onVirtualScroll = () => {
      this.pendingScrollTop = this.virtualScroller?.scrollTop || 0;
      clearTimeout(this.scrollSaveTimer);
      const root = this.rootPath;
      if (!root) return;
      this.scrollSaveTimer = setTimeout(() => {
        this.scrollSaveTimer = null;
        if (root !== this.rootPath) return;
        Promise.resolve(this.editor.statesManager?.saveWorkspaceState?.(root)).catch(() => {});
      }, 250);
    };

    this.clipboard = null;

    this.editingState = null;

    this.fileOperations = new FileOperations();

    this.setupFileSystemWatcher();
    this.unsubscribeWorkspaceIndexStats = window.api.onWorkspaceIndexStats?.((stats) =>
      this.applyWorkspaceIndexStats(stats),
    ) || null;

    this.initContextMenu();
  }

  initContextMenu() {
    this.editor.contextMenuManager.setMenu(
      "file-explorer-file",
      buildFileContextMenu(this),
    );
    this.editor.contextMenuManager.setMenu(
      "file-explorer-folder",
      buildFolderContextMenu(this),
    );
    this.editor.contextMenuManager.setMenu(
      "file-explorer-background",
      buildBackgroundContextMenu(this),
    );
    this.editor.contextMenuManager.setMenu(
      "file-explorer-project",
      buildProjectContextMenu(this),
    );
    this.editor.contextMenuManager.setMenu(
      "file-explorer-selection",
      typeof buildSelectionContextMenu === "function"
        ? buildSelectionContextMenu(this)
        : {},
    );
  }

  setupFileSystemWatcher() {
    this.unsubscribeFileSystemWatcher = window.api.onFileSystemChange((data) => {
      Promise.resolve(this.handleFileSystemChanges(data)).catch((error) =>
        console.error("Error handling filesystem changes:", error),
      );
    });
  }

  async handleFileSystemChanges(changes) {
    if (!this.rootPath || !Array.isArray(changes) || changes.length === 0) {
      return;
    }

    this.editor.quickOpen?.invalidate(this.rootPath);

    const rootDeleted = changes.some((change) =>
      change.event === "root-deleted" &&
      NCEPath.equals(change.filePath, this.rootPath),
    );
    if (rootDeleted) {
      await this.invalidateWorkspace();
      return;
    }
    changes = changes.filter((change) => change.event !== "root-deleted");

    const directoryPaths = new Set();
    for (const change of changes) {
      const isLocalRemoval =
        (change.event === "unlink" || change.event === "unlinkDir") &&
        [...(this.localRemovalTargets?.keys?.() || [])].some((removedPath) =>
          NCEPath.isInside(change.filePath, removedPath),
        );
      if (isLocalRemoval) continue;
      if (change.event === "change") {
        this.editor.agent?.fileKnowledge?.invalidateFile?.(
          change.filePath,
          null,
          "external_change",
        );
        this.editor.tabManager.reloadFileFromDisk(change.filePath);
      } else if (change.event === "add") {
        this.editor.agent?.fileKnowledge?.invalidateFile?.(
          change.filePath,
          null,
          "external_add",
        );
      } else if (change.event === "unlink" || change.event === "unlinkDir") {
        this.removePathsFromSelection(change.filePath);
        if (change.event === "unlink") {
          this.editor.agent?.fileKnowledge?.invalidateFile?.(
            change.filePath,
            null,
            "external_unlink",
          );
        }
        this.editor.tabManager.markFileAsDeleted(change.filePath);
        if (
          this.editingState?.target?.path &&
          NCEPath.isInside(this.editingState.target.path, change.filePath)
        ) {
          this.cancelEdit({ refresh: false });
        }
      }

      if (["add", "unlink", "addDir", "unlinkDir"].includes(change.event)) {
        if (typeof change.dirPath === "string" && change.dirPath)
          directoryPaths.add(change.dirPath);
      } else if (
        change.event === "index-reconciled" &&
        Array.isArray(change.changedDirectories)
      ) {
        for (const dirPath of change.changedDirectories) {
          if (typeof dirPath === "string" && dirPath)
            directoryPaths.add(dirPath);
        }
      }
    }

    const workspaceDirPaths = [...directoryPaths].filter((dirPath) =>
      NCEPath.isInside(dirPath, this.rootPath),
    );
    const rootChanged = workspaceDirPaths.some((dirPath) =>
      NCEPath.equals(dirPath, this.rootPath),
    );
    if (rootChanged) {
      await this.loadFiles(new Set(), { preserveExpandedContents: true });
    }

    const nestedDirectoryPaths = workspaceDirPaths.filter((dirPath) =>
      !NCEPath.equals(dirPath, this.rootPath),
    );
    const refreshed = await Promise.all(nestedDirectoryPaths.map((dirPath) =>
      this.refreshFolderIfLoaded(dirPath),
    ));
    nestedDirectoryPaths.forEach((dirPath, index) => {
      if (!refreshed[index]) {
        if (!this.staleFolderPaths) this.staleFolderPaths = new Set();
        this.staleFolderPaths.add(NCEPath.comparisonKey(dirPath));
      }
    });
    if (rootChanged || refreshed.some(Boolean)) this.refresh();
  }

  refreshFolderIfLoaded(dirPath) {
    const refreshRecursive = async (files) => {
      for (const file of files) {
        if (file.type === "folder" && NCEPath.equals(file.path, dirPath)) {
          if (file.expanded) {
            file.children = await this.loadFolderContent(dirPath);
            return true;
          }
        }
        if (file.children && await refreshRecursive(file.children)) {
          return true;
        }
      }
      return false;
    };

    return refreshRecursive(this.files);
  }

  async loadFiles(expandedPaths = new Set(), { preserveExpandedContents = false } = {}) {
    const rootPath = this.rootPath;
    if (!rootPath) return false;
    this.isStale = true;
    try {
      const status = await this.fileOperations.pathStatus(rootPath);
      if (!status?.exists) {
        if (status?.code !== "SOURCE_NOT_FOUND") {
          console.error("Unable to inspect workspace:", status);
          return false;
        }
        await this.invalidateWorkspace();
        return false;
      }
      if (!status.isDirectory) {
        await this.invalidateWorkspace();
        return false;
      }
      const items = await window.api.getFolderContent(rootPath);
      if (rootPath !== this.rootPath) return false;
      const finalStatus =
        items.length === 0
          ? await this.fileOperations.pathStatus(rootPath)
          : status;
      if (!finalStatus?.exists) {
        if (finalStatus?.code === "SOURCE_NOT_FOUND" && rootPath === this.rootPath) {
          await this.invalidateWorkspace();
        } else if (finalStatus?.code !== "SOURCE_NOT_FOUND") {
          console.error(
            "Unable to verify workspace after refresh:",
            finalStatus,
          );
        }
        return false;
      }
      const existingByPath = preserveExpandedContents
        ? new Map(this.files.map((item) => [item.path, item]))
        : null;
      const newFiles = items
        .filter((item) => !HIDDEN_EXPLORER_ENTRIES.has(item.name))
        .map((item) => {
          const previous = existingByPath?.get(item.path);
          return {
            name: item.name,
            type: item.type,
            path: item.path,
            expanded: previous?.type === "folder" ? previous.expanded : false,
            children: item.type === "folder"
              ? previous?.type === "folder" ? previous.children : []
              : undefined,
          };
        });

      if (expandedPaths.size > 0) {
        await this.restoreExpandedFolders(newFiles, expandedPaths);
      }
      if (rootPath !== this.rootPath) return false;

      this.files = newFiles;
      this.isLoaded = true;
      this.loadedFolderPaths?.add(NCEPath.comparisonKey(rootPath));
      this.isStale = false;
      if (preserveExpandedContents) {
        const rootKey = NCEPath.comparisonKey(rootPath);
        const existingRootFolders = newFiles
          .filter((item) => item.type === "folder")
          .map((item) => NCEPath.comparisonKey(item.path));
        for (const stalePath of this.staleFolderPaths || []) {
          if (
            stalePath === rootKey ||
            !existingRootFolders.some((folderPath) =>
              stalePath === folderPath || stalePath.startsWith(`${folderPath}/`),
            )
          ) this.staleFolderPaths.delete(stalePath);
        }
      } else {
        this.staleFolderPaths?.clear();
      }
      return true;
    } catch (error) {
      console.error("Error loading files:", error);
      const status = await this.fileOperations.pathStatus(rootPath);
      if (!status?.exists && status?.code === "SOURCE_NOT_FOUND") {
        await this.invalidateWorkspace();
      }
      return false;
    }
  }

  async loadProject(projectPath, { deferRefresh = false } = {}) {
    if (!projectPath) return false;
    if (this.rootPath && !NCEPath.equals(projectPath, this.rootPath))
      this.invalidateDeleteContext({ restoreFocus: false });
    const status = await this.fileOperations.pathStatus(projectPath);
    if (!status?.exists || !status.isDirectory) {
      if (status?.code && status.code !== "SOURCE_NOT_FOUND")
        console.error("Unable to open workspace:", status);
      return false;
    }

    if (!NCEPath.equals(projectPath, this.rootPath)) {
      this.clearWorkspaceIndexStats();
    }
    this.rootPath = projectPath;
    this.projectName = NCEPath.basename(projectPath) || "Project";

    try {
      const reservedPath = await window.api.startWatching(projectPath);
      if (typeof reservedPath === "string" && reservedPath) {
        this.rootPath = reservedPath;
        this.projectName = NCEPath.basename(reservedPath) || "Project";
      }
    } catch (error) {
      console.error("Unable to watch workspace:", error);
      await this.invalidateWorkspace();
      return false;
    }

    if (!(await this.loadFiles())) return false;
    this.requestWorkspaceIndexStats(projectPath);
    if (!deferRefresh) this.refresh();

    this.editor.agentSidebar?.manualContextManager?.handleWorkspaceChanged(this.rootPath);

    this.editor.events.callEvent(Events.ON_OPEN_PROJECT, {
      rootPath: this.rootPath,
      projectName: this.projectName,
    });
    this.editor.gitSidebar?.handleWorkspaceChanged?.(this.rootPath);
    return true;
  }

  resetWorkspaceState() {
    this.finishInternalDrag();
    this.clearExternalDropFeedback();
    this.invalidateDeleteContext({ restoreFocus: false });
    this.editor.quickOpen?.invalidate(this.rootPath);
    this.cancelEdit({ refresh: false });
    this.rootPath = "";
    this.projectName = "";
    this.clearWorkspaceIndexStats();
    this.files = [];
    this.activeFilePath = null;
    this.isLoaded = false;
    this.isStale = false;
    this.staleFolderPaths?.clear();
    this.loadedFolderPaths?.clear();
    this.clipboard = null;
    this.selectedPaths?.clear?.();
    this.selectionAnchorPath = null;
    this.focusedPath = null;
    this.pendingScrollTop = 0;
    if (this.virtualScroller) this.virtualScroller.scrollTop = 0;
  }

  async invalidateWorkspace() {
    this.invalidateDeleteContext({ restoreFocus: false });
    if (!this.rootPath) return;
    this.editor.agent?.stop?.();
    const previousRootPath = this.rootPath;
    const previousProjectName = this.projectName;
    try {
      await window.api.stopWatching();
    } catch (error) {
      console.error("Error stopping invalid workspace watcher:", error);
    }
    this.resetWorkspaceState();
    this.refresh();
    if (Events.ON_CLOSE_PROJECT) {
      this.editor.events.callEvent(Events.ON_CLOSE_PROJECT, {
        rootPath: previousRootPath,
        projectName: previousProjectName,
      });
    }
    this.editor.gitSidebar?.handleWorkspaceChanged?.("");
  }

  async loadFolderContent(folderPath) {
    try {
      const items = await window.api.getFolderContent(folderPath);
      this.staleFolderPaths?.delete(NCEPath.comparisonKey(folderPath));
      this.loadedFolderPaths?.add(NCEPath.comparisonKey(folderPath));
      return items
        .filter((item) => !HIDDEN_EXPLORER_ENTRIES.has(item.name))
        .map((item) => ({
          name: item.name,
          type: item.type,
          path: item.path,
          expanded: false,
          children: item.type === "folder" ? [] : undefined,
        }));
    } catch (error) {
      this.staleFolderPaths?.add(NCEPath.comparisonKey(folderPath));
      console.error("Error loading folder content:", error);
      return [];
    }
  }

  async closeProject({ switching = false } = {}) {
    this.invalidateDeleteContext({ restoreFocus: false });
    if (!this.rootPath) return;

    if (!switching) {
      if (!(await this.editor.tabManager.prepareForQuit())) return false;
      if (!(await this.editor.statesManager.saveWorkspaceState(this.rootPath))) return false;
      this.editor.bottomPanelManager?.suspendWorkspaceSwitch?.();
      this.editor.statesManager.persistenceSuspended = true;
      try {
        await this.editor.tabManager.closeFiles({ skipPrepare: true });
      } finally {
        this.editor.statesManager.persistenceSuspended = false;
      }
    }

    this.editor.agent?.stop?.();
    await window.api.stopWatching();

    const previousRootPath = this.rootPath;
    const previousProjectName = this.projectName;

    this.resetWorkspaceState();

    this.editor.agentSidebar?.manualContextManager?.handleWorkspaceChanged(null);

    this.refresh();

    if (Events.ON_CLOSE_PROJECT) {
      this.editor.events.callEvent(Events.ON_CLOSE_PROJECT, {
        rootPath: previousRootPath,
        projectName: previousProjectName,
      });
    }
    this.editor.gitSidebar?.handleWorkspaceChanged?.("");
    if (!switching) {
      await this.editor.statesManager.restoreNoWorkspaceState(
        this.editor.statesManager.noWorkspaceState,
      );
      this.editor.statesManager.lastWorkspace = null;
      await this.editor.statesManager.saveGlobalState();
    }
    return true;
  }

  render() {
    this.ensureShell();
    if (this.activeFilePath) {
      if (!this.editor.tabManager.getFileByPath(this.activeFilePath)) {
        this.activeFilePath = null;
      }
    }

    this.rebuildVisibleRows();
    const hasWorkspace = Boolean(this.rootPath);
    this.projectTitle.textContent = hasWorkspace
      ? (this.projectName || NCEPath.basename(this.rootPath) || "Project").toUpperCase()
      : "EXPLORER";
    this.projectTitle.title = hasWorkspace
      ? `${this.projectName || NCEPath.basename(this.rootPath) || "Project"}\n${this.rootPath}`
      : "EXPLORER";
    this.projectHeader.classList.toggle("has-workspace", hasWorkspace);
    if (hasWorkspace) {
      this.projectHeader.setAttribute("role", "button");
      this.projectHeader.tabIndex = 0;
      this.projectHeader.setAttribute("aria-expanded", String(this.projectExpanded));
    } else {
      this.projectHeader.removeAttribute("role");
      this.projectHeader.removeAttribute("aria-expanded");
      this.projectHeader.tabIndex = -1;
    }
    this.projectArrow.hidden = !hasWorkspace;
    this.projectArrow.classList.toggle("expanded", this.projectExpanded);
    this.projectArrow.setAttribute("aria-hidden", "true");
    this.treeViewport.hidden = hasWorkspace && !this.projectExpanded;

    if (!this.rootPath) {
      this.renderNoFolderState();
    } else if (this.files.length === 0) {
      this.renderEmptyFolderState();
    } else {
      this.treeEmptyState.hidden = true;
      this.treeLayer.hidden = false;
    }
    return this.shell;
  }

  applyWorkspaceIndexStats(stats) {
    if (!stats || typeof stats.root !== "string" || !this.rootPath ||
        !NCEPath.equals(stats.root, this.rootPath) ||
        !Number.isSafeInteger(stats.fileCount) ||
        !Number.isSafeInteger(stats.directoryCount) ||
        !Number.isFinite(stats.totalIndexedBytes)) return false;
    this.workspaceIndexStats = stats;
    return true;
  }

  clearWorkspaceIndexStats() {
    this.workspaceIndexStats = null;
  }

  requestWorkspaceIndexStats(rootPath) {
    if (typeof window.api.getWorkspaceIndexStats !== "function") return;
    Promise.resolve(window.api.getWorkspaceIndexStats(rootPath)).then((stats) => {
      if (NCEPath.equals(this.rootPath, rootPath))
        this.applyWorkspaceIndexStats(stats);
    }).catch(() => {});
  }

  ensureShell() {
    if (this.shell) return this.shell;

    const container = document.createElement("div");
    container.className = "file-explorer-container";

    const projectHeader = document.createElement("div");
    projectHeader.className = "sidebar-main-title sidebar-project-header";
    projectHeader.tabIndex = -1;
    const arrow = document.createElement("i");
    arrow.className = "folder-arrow fi fi-rr-angle-small-right";
    arrow.hidden = !this.rootPath;
    projectHeader.appendChild(arrow);
    const title = document.createElement("span");
    title.className = "sidebar-project-title";
    projectHeader.appendChild(title);
    projectHeader.addEventListener("click", () => {
      if (!this.rootPath) return;
      this.projectExpanded = !this.projectExpanded;
      this.refresh();
    });
    projectHeader.addEventListener("keydown", (event) => {
      if (!this.rootPath || event.target !== projectHeader ||
          (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      this.projectExpanded = !this.projectExpanded;
      this.refresh();
    });
    projectHeader.addEventListener("contextmenu", (event) => {
      if (!this.rootPath) return;
      event.preventDefault();
      event.stopPropagation();
      this.editor.contextMenuManager.openContextMenu(
        "file-explorer-project",
        null,
      );
    });
    projectHeader.addEventListener("dragover", (event) => {
      if (!this.isActiveInternalDrag(event.dataTransfer)) return;
      this.updateInternalDragTarget(event, this.rootPath, projectHeader);
    });
    projectHeader.addEventListener("drop", (event) => this.handleInternalDrop(event, this.rootPath));
    container.appendChild(projectHeader);

    const viewport = document.createElement("div");
    viewport.className = "file-tree file-tree-viewport";
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "tree");
    viewport.setAttribute("aria-label", "File Explorer");
    viewport.setAttribute("aria-multiselectable", "true");
    const emptyState = document.createElement("div");
    emptyState.className = "empty-state-message";
    const emptyMessage = document.createElement("span");
    emptyState.appendChild(emptyMessage);
    const openFolderButton = document.createElement("button");
    openFolderButton.className = "open-folder-btn";
    openFolderButton.textContent = "Open Folder";
    openFolderButton.addEventListener("click", () => this.selectFolder());
    emptyState.appendChild(openFolderButton);
    const cloneButton = document.createElement("button");
    cloneButton.className = "clone-repo-btn";
    cloneButton.textContent = "Clone Repository";
    cloneButton.addEventListener("click", () => void this.editor.gitSidebar.openCloneDialog());
    emptyState.appendChild(cloneButton);
    viewport.appendChild(emptyState);

    const layer = document.createElement("div");
    layer.className = "file-tree-render-layer";
    viewport.appendChild(layer);
    viewport.addEventListener("contextmenu", (event) => {
      if (!event.target.closest?.(".file-item") && this.rootPath) {
        event.preventDefault();
        this.editor.contextMenuManager.openContextMenu(
          "file-explorer-background",
          null,
        );
      }
    });
    viewport.addEventListener("click", (event) => {
      if (this.suppressNextTreeClick) {
        this.suppressNextTreeClick = false;
        event.preventDefault?.();
        return;
      }
      const item = event.target.closest?.(".file-item");
      if (!item) {
        this.clearSelection({ clearFocus: true });
        return;
      }
      if (item.classList.contains("editing")) return;
      const file = this.visibleRowByPath?.get(item.dataset.path);
      if (!file) return;
      event.stopPropagation();
      viewport.focus?.({ preventScroll: true });
      const selectionAction = this.selectRow(file, event);
      if (selectionAction === "context" || selectionAction === "modified") return;
      if (file.type === "folder") this.toggleFolder(file.path);
      else this.openFile(file.path);
    });
    viewport.addEventListener("dragstart", (event) => this.handleInternalDragStart(event));
    viewport.addEventListener("dragover", (event) => this.handleInternalDragOver(event));
    viewport.addEventListener("dragleave", (event) => this.handleInternalDragLeave(event));
    viewport.addEventListener("drop", (event) => this.handleInternalDrop(event));
    viewport.addEventListener("dragend", () => this.finishInternalDrag());
    viewport.addEventListener("contextmenu", (event) => {
      const item = event.target.closest?.(".file-item");
      if (!item) return;
      const file = this.visibleRowByPath?.get(item.dataset.path);
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      viewport.focus?.({ preventScroll: true });
      const key = this.pathKey(file.path);
      if (!this.selectedPaths.has(key)) this.selectRow(file, {});
      this.focusedPath = key;
      this.updateMountedSelectionState();
      const selectedEntries = this.getSelectedEntries();
      if (selectedEntries.length > 1) {
        this.editor.contextMenuManager.openContextMenu(
          "file-explorer-selection",
          this.getNormalizedEntries(selectedEntries),
        );
      } else {
        this.editor.contextMenuManager.openContextMenu(
          file.type === "folder" ? "file-explorer-folder" : "file-explorer-file",
          file,
        );
      }
    });
    viewport.addEventListener("keydown", (event) => this.handleTreeKeyDown(event));
    container.appendChild(viewport);

    this.shell = container;
    this.projectHeader = projectHeader;
    this.projectArrow = arrow;
    this.projectTitle = title;
    this.treeEmptyState = emptyState;
    this.treeEmptyMessage = emptyMessage;
    this.openFolderButton = openFolderButton;
    this.cloneButton = cloneButton;
    this.treeViewport = viewport;
    this.treeLayer = layer;
    this.treeLayerFast = this.editor.domManager.wrapFastNode(layer);
    this.installOutputDropTargets();
    return container;
  }

  installOutputDropTargets() {
    this.onInternalOpenDragOver ||= (event) => this.handleInternalOpenDragOver(event);
    this.onInternalOpenDragLeave ||= (event) => this.handleInternalOpenDragLeave(event);
    this.onInternalOpenDrop ||= (event) => this.handleInternalOpenDrop(event);
    const outputZone = this.editor?.editorOBJ || null;
    const tabZone = this.editor?.fileManagerOBJ?.querySelector?.(".files-ul") || null;
    if (this.outputDropZone !== outputZone) {
      this.outputDropZone?.removeEventListener?.("dragover", this.onInternalOpenDragOver);
      this.outputDropZone?.removeEventListener?.("dragleave", this.onInternalOpenDragLeave);
      this.outputDropZone?.removeEventListener?.("drop", this.onInternalOpenDrop);
      this.outputDropZone = outputZone;
      this.outputDropZone?.addEventListener?.("dragover", this.onInternalOpenDragOver);
      this.outputDropZone?.addEventListener?.("dragleave", this.onInternalOpenDragLeave);
      this.outputDropZone?.addEventListener?.("drop", this.onInternalOpenDrop);
    }
    if (this.tabDropZone !== tabZone) {
      this.tabDropZone?.removeEventListener?.("dragover", this.onInternalOpenDragOver);
      this.tabDropZone?.removeEventListener?.("dragleave", this.onInternalOpenDragLeave);
      this.tabDropZone?.removeEventListener?.("drop", this.onInternalOpenDrop);
      this.tabDropZone = tabZone;
      this.tabDropZone?.addEventListener?.("dragover", this.onInternalOpenDragOver);
      this.tabDropZone?.addEventListener?.("dragleave", this.onInternalOpenDragLeave);
      this.tabDropZone?.addEventListener?.("drop", this.onInternalOpenDrop);
    }
  }

  resolveExternalDropTarget(target) {
    if (!target || !this.shell?.contains?.(target)) return null;
    const row = target.closest?.(".file-item");
    if (row && this.treeViewport?.contains?.(row)) {
      const entry = this.visibleRowByPath?.get(row.dataset?.path);
      return {
        zone: "explorer",
        path: entry?.type === "folder" ? entry.path : null,
        row,
        target,
      };
    }
    const header = target.closest?.(".sidebar-project-header");
    if (header && this.projectHeader?.contains?.(header))
      return { zone: "explorer", path: this.rootPath || null, row: null, target: header };
    if (this.treeViewport?.contains?.(target))
      return { zone: "explorer", path: this.rootPath || null, row: null, target: this.treeViewport };
    return null;
  }

  updateExternalDropFeedback(target, count, valid) {
    this.clearExternalDropFeedback();
    if (!valid || !target?.path || !Number.isInteger(count) || count < 1) return false;
    const label = `Import ${count} item${count === 1 ? "" : "s"}`;
    if (target.row) {
      target.row.classList?.add?.("external-drop-target");
      target.row.dataset.dropLabel = label;
      this.externalDropRow = target.row;
    } else {
      const rootTarget = target.target === this.projectHeader
        ? this.projectHeader : this.treeViewport;
      rootTarget?.classList?.add?.("external-drop-target");
      if (rootTarget?.dataset) rootTarget.dataset.dropLabel = label;
      this.externalDropRootTarget = rootTarget;
    }
    this.externalDropTargetPath = target.path;
    return true;
  }

  clearExternalDropFeedback() {
    if (this.externalDropRow) {
      this.externalDropRow.classList?.remove?.("external-drop-target");
      if (this.externalDropRow.dataset) delete this.externalDropRow.dataset.dropLabel;
    }
    this.externalDropRootTarget?.classList?.remove?.("external-drop-target");
    if (this.externalDropRootTarget?.dataset) delete this.externalDropRootTarget.dataset.dropLabel;
    this.externalDropRow = null;
    this.externalDropRootTarget = null;
    this.externalDropTargetPath = null;
  }

  async importDroppedPaths(paths, destinationFolder) {
    if (!this.rootPath || this.workspaceSwitching || !Array.isArray(paths) ||
        paths.length === 0 || !destinationFolder ||
        !NCEPath.isInside(destinationFolder, this.rootPath)) return false;
    const rootPath = this.rootPath;
    try {
      const result = await this.fileOperations.importExternalEntries(paths, destinationFolder);
      const results = Array.isArray(result?.results) ? result.results : [];
      const successful = results.filter((item) => item.success && !item.noOp);
      const failures = results.filter((item) => !item.success);
      const failureCount = Math.max(failures.length, paths.length - results.length);
      if (this.rootPath !== rootPath) return false;
      if (successful.length > 0) {
        await this.refreshFolders([destinationFolder]);
        const importedPaths = successful.map((item) => item.path || item.destinationPath).filter(Boolean);
        if (importedPaths.length > 0) {
          this.selectedPaths = new Set(importedPaths.map((filePath) => this.pathKey(filePath)));
          this.selectionAnchorPath = this.pathKey(importedPaths[importedPaths.length - 1]);
          this.focusPath(importedPaths[importedPaths.length - 1], { select: false });
        }
      }
      if (failureCount > 0) {
        const skipped = failures.filter((item) => item.skipped).length;
        const canceled = failures.filter((item) => item.canceled).length;
        const failed = Math.max(0, failureCount - skipped - canceled);
        this.notifyUser(
          "warning",
          "Import partially completed",
          `${successful.length} item${successful.length === 1 ? "" : "s"} imported; ${[
            skipped ? `${skipped} skipped` : "",
            canceled ? `${canceled} canceled` : "",
            failed ? `${failed} failed` : "",
          ].filter(Boolean).join(", ") || `${failureCount} items could not be imported`}.`,
        );
      }
      return failureCount === 0;
    } catch (error) {
      console.error("External import failed:", error);
      this.notifyUser("error", "Import failed", error?.message || "The dropped items could not be imported.");
      return false;
    }
  }

  handleInternalOpenDragOver(event) {
    if (!this.isActiveInternalDrag(event.dataTransfer)) return false;
    const zone = event.currentTarget;
    const editable = zone === this.outputDropZone &&
      event.target?.closest?.(".editor-search-bar, input, textarea, [contenteditable='true']");
    event.preventDefault?.();
    event.stopPropagation?.();
    if (editable) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      this.editor.externalFileDropController?.hideOpenFilesFeedback?.();
      return true;
    }
    const filesOnly = this.internalDrag.entries.length > 0 &&
      this.internalDrag.entries.every((entry) => entry.type === "file");
    if (!filesOnly) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      this.editor.externalFileDropController?.hideOpenFilesFeedback?.();
      return true;
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (zone === this.outputDropZone)
      this.editor.externalFileDropController?.showOpenFilesFeedback?.(this.internalDrag.entries.length);
    return true;
  }

  handleInternalOpenDragLeave(event) {
    if (!this.isActiveInternalDrag(event.dataTransfer)) return false;
    if (event.relatedTarget && event.currentTarget?.contains?.(event.relatedTarget)) return false;
    this.editor.externalFileDropController?.hideOpenFilesFeedback?.();
    return true;
  }

  handleInternalOpenDrop(event) {
    if (!this.isActiveInternalDrag(event.dataTransfer, { requirePayload: true })) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    const drag = this.internalDrag;
    const editable = event.currentTarget === this.outputDropZone &&
      event.target?.closest?.(".editor-search-bar, input, textarea, [contenteditable='true']");
    const filesOnly = !editable && drag.entries.length > 0 &&
      drag.entries.every((entry) => entry.type === "file" && typeof entry.path === "string");
    if (event.dataTransfer) event.dataTransfer.dropEffect = filesOnly ? "copy" : "none";
    this.editor.externalFileDropController?.hideOpenFilesFeedback?.();
    this.finishInternalDrag();
    if (!filesOnly || !NCEPath.equals(drag.rootPath, this.rootPath)) return true;
    const paths = drag.entries.map((entry) => entry.path);
    Promise.resolve(this.editor.tabManager.openFilePaths(paths, true)).catch((error) => {
      console.error("Could not open files from File Explorer drag:", error);
      this.notifyUser("error", "Open failed", error?.message || "The selected files could not be opened.");
    });
    return true;
  }

  refresh() {
    this.pendingScrollTop = this.virtualScroller?.scrollTop ?? this.pendingScrollTop;
    const content = this.render();
    if (this.isOpen && this.element && content.parentNode !== this.element) {
      this.element.replaceChildren(content);
    }
    if (this.isOpen && this.virtualScroller) {
      this.virtualScroller.attach(this.treeViewport, this.treeLayer);
      this.virtualScroller.scrollTop = this.pendingScrollTop;
      this.virtualScroller.invalidateRows();
    }
  }

  hasInternalDragPayload(dataTransfer) {
    return Array.from(dataTransfer?.types || []).includes("application/x-nce-file-explorer");
  }

  isActiveInternalDrag(dataTransfer, { requirePayload = false } = {}) {
    if (!this.internalDrag || !this.hasInternalDragPayload(dataTransfer)) return false;
    try {
      const rawPayload = dataTransfer.getData("application/x-nce-file-explorer");
      if (!rawPayload) return !requirePayload && NCEPath.equals(this.internalDrag.rootPath, this.rootPath);
      const payload = JSON.parse(rawPayload);
      return payload.id === this.internalDrag.id &&
        NCEPath.equals(this.internalDrag.rootPath, this.rootPath);
    } catch {
      return false;
    }
  }

  handleInternalDragStart(event) {
    const row = event.target?.closest?.(".file-item");
    const file = row && !row.classList?.contains?.("editing")
      ? this.visibleRowByPath?.get(row.dataset?.path)
      : null;
    if (!file || file.isNew || !this.rootPath || !event.dataTransfer) {
      event.preventDefault?.();
      return false;
    }
    const key = this.pathKey(file.path);
    if (!this.selectedPaths?.has(key)) this.selectRow(file, {});
    const entries = this.getNormalizedEntries(this.getSelectedEntries());
    if (!entries.length || entries.some((entry) => NCEPath.equals(entry.path, this.rootPath))) {
      event.preventDefault?.();
      return false;
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.internalDrag = {
      id,
      rootPath: this.rootPath,
      entries: entries.map(({ path, type, name }) => ({ path, type, name })),
      mode: "move",
    };
    this.suppressNextTreeClick = true;
    setTimeout(() => { this.suppressNextTreeClick = false; }, 400);
    try {
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("application/x-nce-file-explorer", JSON.stringify({ id }));
      event.dataTransfer.setData("text/plain", entries.length === 1 ? entries[0].name : `${entries.length} items`);
      this.createInternalDragPreview(event.dataTransfer, entries);
    } catch {
      event.preventDefault?.();
      this.finishInternalDrag();
      return false;
    }
    this.updateMountedSelectionState();
    return true;
  }

  createInternalDragPreview(dataTransfer, entries) {
    this.dragPreview?.remove?.();
    const preview = document.createElement("div");
    preview.className = "file-explorer-drag-preview";
    const first = entries[0];
    const icon = document.createElement("i");
    if (first.type === "folder") {
      const resolved = typeof FileIconResolver !== "undefined"
        ? FileIconResolver.resolveFolder(first.name, false)
        : { icon: "fi fi-rr-folder", color: "#E5B94E" };
      icon.className = `${resolved.icon} file-icon`;
      icon.style.setProperty("--file-icon-color", resolved.color);
    } else {
      icon.className = `${this.getFileIcon(first.name)} file-icon`;
    }
    const label = document.createElement("span");
    label.textContent = first.name;
    preview.append(icon, label);
    if (entries.length > 1) {
      const count = document.createElement("span");
      count.className = "file-explorer-drag-count";
      count.textContent = String(entries.length);
      preview.append(count);
    }
    document.body.append(preview);
    this.dragPreview = preview;
    try { dataTransfer.setDragImage(preview, 18, 14); } catch {}
  }

  getInternalDropMode(event) {
    const platform = this.editor?.api?.platform || window.api?.platform;
    return platform === "darwin" ? (event.altKey ? "copy" : "move")
      : (event.ctrlKey ? "copy" : "move");
  }

  isValidInternalDestination(destinationPath, entries, mode = "move") {
    if (!destinationPath || !this.rootPath || !NCEPath.isInside(destinationPath, this.rootPath)) return false;
    const destinationKey = this.pathKey(destinationPath);
    if (!NCEPath.equals(destinationPath, this.rootPath)) {
      const index = this.visibleRowIndexByPath?.get(destinationKey);
      const destination = Number.isInteger(index) ? this.visibleRows?.[index]?.file : null;
      if (destination?.type !== "folder") return false;
    }
    return entries.length > 0 && entries.every((entry) => {
      if (!entry?.path || !["file", "folder"].includes(entry.type) ||
          NCEPath.equals(entry.path, this.rootPath)) return false;
      if (mode === "move" && NCEPath.equals(NCEPath.dirname(entry.path), destinationPath)) return false;
      if (entry.type === "folder" && NCEPath.isInside(destinationPath, entry.path)) return false;
      return true;
    });
  }

  resolveInternalDropTarget(event) {
    const row = event.target?.closest?.(".file-item");
    if (row && this.treeViewport?.contains?.(row)) {
      const entry = this.visibleRowByPath?.get(row.dataset?.path);
      if (!entry) return { path: null, row: null };
      const destinationPath = entry.type === "folder"
        ? entry.path
        : NCEPath.dirname(entry.path);
      const destinationRow = NCEPath.equals(destinationPath, this.rootPath)
        ? null
        : [...(this.treeLayer?.children || [])].find((item) =>
          NCEPath.equals(item.dataset?.path, destinationPath),
        ) || null;
      return { path: destinationPath, row: destinationRow };
    }
    const header = event.target?.closest?.(".sidebar-project-header");
    if (header && this.projectHeader?.contains?.(header)) return { path: this.rootPath, row: null };
    if (!row && this.treeViewport?.contains?.(event.target)) return { path: this.rootPath, row: null };
    return { path: null, row: null };
  }

  updateInternalDragTarget(event, destinationPath, row = null) {
    if (!this.isActiveInternalDrag(event.dataTransfer)) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    const drag = this.internalDrag;
    drag.mode = this.getInternalDropMode(event);
    const valid = this.isValidInternalDestination(destinationPath, drag.entries, drag.mode);
    const targetChanged = !NCEPath.equals(this.dragTargetPath, destinationPath);
    if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? drag.mode : "none";
    if (targetChanged || !valid) this.cancelDragAutoExpand();
    this.applyInternalDropTarget(event, destinationPath, row, valid);
    const folder = valid && row ? this.visibleRowByPath?.get(row.dataset?.path) : null;
    if (folder?.type === "folder" && !folder.expanded && !this.dragAutoExpandTimer)
      this.scheduleDragAutoExpand(folder.path);
    this.dragPointerY = Number.isFinite(event.clientY) ? event.clientY : null;
    this.dragPointerX = Number.isFinite(event.clientX) ? event.clientX : null;
    if (valid && this.treeViewport?.contains?.(event.target)) this.startDragAutoScroll();
    else this.stopDragAutoScroll();
    return valid;
  }

  applyInternalDropTarget(event, destinationPath, row, valid) {
    const drag = this.internalDrag;
    this.clearInternalDropTarget();
    this.dragTargetPath = valid ? destinationPath : null;
    if (!valid || !drag) return;
    const label = `${drag.mode === "copy" ? "Copy" : "Move"} ${drag.entries.length} item${drag.entries.length === 1 ? "" : "s"}`;
    if (row) {
      row.classList?.add?.("drop-target");
      if (row.dataset) row.dataset.dropLabel = label;
    } else if (NCEPath.equals(destinationPath, this.rootPath)) {
      const onHeader = this.projectHeader?.contains?.(event?.target);
      const rootTarget = onHeader ? this.projectHeader : this.treeViewport;
      rootTarget?.classList?.add?.("drop-target");
      if (rootTarget?.dataset) rootTarget.dataset.dropLabel = label;
    }
    for (const mountedRow of this.treeLayer?.children || []) {
      if (this.isInternalDropContent(mountedRow.dataset?.path))
        mountedRow.classList?.add?.("drop-target-content");
    }
  }

  isInternalDropContent(filePath) {
    if (!this.internalDrag || !this.dragTargetPath || !filePath) return false;
    const folderPath = this.dragTargetPath;
    const isWorkspaceRoot = NCEPath.equals(folderPath, this.rootPath);
    const folderIndex = this.visibleRowIndexByPath?.get(this.pathKey(folderPath));
    const folder = isWorkspaceRoot
      ? { path: this.rootPath, type: "folder" }
      : Number.isInteger(folderIndex) ? this.visibleRows?.[folderIndex]?.file : null;
    return folder?.type === "folder" &&
      !NCEPath.equals(filePath, folder.path) &&
      NCEPath.isInside(filePath, folder.path);
  }

  handleInternalDragOver(event) {
    if (!this.isActiveInternalDrag(event.dataTransfer)) return;
    const target = this.resolveInternalDropTarget(event);
    this.updateInternalDragTarget(event, target.path, target.row);
  }

  handleInternalDragLeave(event) {
    if (!this.internalDrag) return;
    if (event.relatedTarget && this.shell?.contains?.(event.relatedTarget)) return;
    this.clearInternalDropTarget();
    this.cancelDragAutoExpand();
    this.stopDragAutoScroll();
    this.dragTargetPath = null;
  }

  handleInternalDrop(event, explicitDestination = undefined) {
    if (!this.isActiveInternalDrag(event.dataTransfer, { requirePayload: true })) return false;
    const target = explicitDestination === undefined
      ? this.resolveInternalDropTarget(event)
      : { path: explicitDestination, row: null };
    const drag = this.internalDrag;
    drag.mode = this.getInternalDropMode(event);
    const destination = target.path;
    const valid = this.isValidInternalDestination(destination, drag.entries, drag.mode);
    event.preventDefault?.();
    event.stopPropagation?.();
    if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? drag.mode : "none";
    this.clearInternalDropTarget();
    this.cancelDragAutoExpand();
    this.stopDragAutoScroll();
    this.internalDrag = null;
    this.dragTargetPath = null;
    this.dragPreview?.remove?.();
    this.dragPreview = null;
    this.updateMountedSelectionState();
    if (!valid || !NCEPath.equals(drag.rootPath, this.rootPath)) return true;
    void this.transferEntriesTo(drag.entries, destination, drag.mode, {
      operationLabel: drag.mode === "copy" ? "Copy" : "Move",
    });
    return true;
  }

  clearInternalDropTarget() {
    for (const row of this.treeLayer?.querySelectorAll?.(
      ".file-item.drop-target, .file-item.drop-target-content",
    ) || []) {
      row.classList.remove("drop-target");
      row.classList.remove("drop-target-content");
      delete row.dataset.dropLabel;
    }
    for (const target of [this.projectHeader, this.treeViewport]) {
      target?.classList?.remove?.("drop-target");
      if (target?.dataset) delete target.dataset.dropLabel;
    }
  }

  scheduleDragAutoExpand(folderPath) {
    this.cancelDragAutoExpand();
    this.dragAutoExpandTimer = setTimeout(async () => {
      this.dragAutoExpandTimer = null;
      if (!this.internalDrag || !NCEPath.equals(this.dragTargetPath, folderPath)) return;
      const folder = this.findFileByPath(this.files, folderPath);
      if (folder?.type === "folder" && !folder.expanded) await this.toggleFolder(folderPath);
    }, 600);
  }

  cancelDragAutoExpand() {
    clearTimeout(this.dragAutoExpandTimer);
    this.dragAutoExpandTimer = null;
  }

  startDragAutoScroll() {
    if (this.dragAutoScrollFrame !== null) return;
    const tick = () => {
      this.dragAutoScrollFrame = null;
      const viewport = this.treeViewport;
      const y = this.dragPointerY;
      if (!this.internalDrag || !viewport || !Number.isFinite(y)) return;
      const rect = viewport.getBoundingClientRect();
      const edge = Math.min(42, rect.height * 0.18);
      let direction = 0;
      let amount = 0;
      if (y < rect.top + edge) {
        direction = -1;
        amount = Math.max(1, ((rect.top + edge - y) / edge) * 13);
      } else if (y > rect.bottom - edge) {
        direction = 1;
        amount = Math.max(1, ((y - (rect.bottom - edge)) / edge) * 13);
      }
      if (direction && this.virtualScroller) {
        const previous = this.virtualScroller.scrollTop;
        this.virtualScroller.setScrollTop(previous + direction * amount);
        if (previous !== this.virtualScroller.scrollTop) {
          const target = document.elementFromPoint?.(this.dragPointerX, y);
          const resolved = this.resolveInternalDropTarget({ target });
          const valid = this.isValidInternalDestination(
            resolved.path, this.internalDrag.entries, this.internalDrag.mode,
          );
          const targetChanged = !NCEPath.equals(this.dragTargetPath, resolved.path);
          if (targetChanged || !valid) this.cancelDragAutoExpand();
          this.applyInternalDropTarget({ target }, resolved.path, resolved.row, valid);
          const folder = valid && resolved.row
            ? this.visibleRowByPath?.get(resolved.row.dataset?.path)
            : null;
          if (folder?.type === "folder" && !folder.expanded && !this.dragAutoExpandTimer)
            this.scheduleDragAutoExpand(folder.path);
        }
        this.dragAutoScrollFrame = requestAnimationFrame(tick);
      }
    };
    this.dragAutoScrollFrame = requestAnimationFrame(tick);
  }

  stopDragAutoScroll() {
    if (this.dragAutoScrollFrame != null && typeof cancelAnimationFrame === "function")
      cancelAnimationFrame(this.dragAutoScrollFrame);
    this.dragAutoScrollFrame = null;
    this.dragPointerY = null;
    this.dragPointerX = null;
  }

  finishInternalDrag() {
    this.internalDrag = null;
    this.dragTargetPath = null;
    this.cancelDragAutoExpand();
    this.stopDragAutoScroll();
    this.clearInternalDropTarget();
    this.editor.externalFileDropController?.hideOpenFilesFeedback?.();
    this.dragPreview?.remove?.();
    this.dragPreview = null;
    this.updateMountedSelectionState();
  }

  restoreScrollState(state, { deferRefresh = false } = {}) {
    this.pendingScrollTop = Number.isFinite(state?.scrollTop)
      ? Math.max(0, state.scrollTop) : 0;
    if (this.virtualScroller) {
      this.virtualScroller.scrollTop = this.pendingScrollTop;
      if (!deferRefresh) this.virtualScroller.refresh();
    }
  }

  rebuildVisibleRows() {
    const rows = [];
    const byPath = new Map();
    const indexByPath = new Map();
    if (this.projectExpanded && this.rootPath) {
      const visit = (files, depth) => {
        for (const file of files) {
          rows.push({ file, depth });
          if (file.path) {
            byPath.set(file.path, file);
            indexByPath.set(this.pathKey(file.path), rows.length - 1);
          }
          if (file.type === "folder" && file.expanded && file.children) {
            visit(file.children, depth + 1);
          }
        }
      };
      visit(this.files || [], 0);
    }
    this.visibleRows = rows;
    this.visibleRowByPath = byPath;
    this.visibleRowIndexByPath = indexByPath;
    return rows;
  }

  renderVirtualRows(startIndex, count, force = false) {
    if (!this.treeLayer) return;

    const previousStart = this.virtualRowStart;
    const previousCount = this.virtualRowCount;
    const delta = startIndex - previousStart;
    const canShift = !force &&
      previousCount === count &&
      previousStart >= 0 &&
      delta !== 0 &&
      Math.abs(delta) < count &&
      this.treeLayer.children.length === count;

    if (canShift) {
      this.shiftVirtualRows(delta, startIndex, count);
    } else {
      this.replaceVirtualRows(startIndex, count);
    }

    this.virtualRowStart = startIndex;
    this.virtualRowCount = count;
    this.updateMountedSelectionState();
  }

  replaceVirtualRows(startIndex, count) {
    const domManager = this.editor.domManager;
    const fragment = domManager.createFragment();
    for (let index = startIndex; index < startIndex + count; index++) {
      const row = this.visibleRows[index];
      if (!row) break;
      fragment.appendChild(this.createVirtualRowNode(row));
    }
    if (this.treeLayerFast) this.treeLayerFast.replaceChildren(fragment);
    else domManager.replaceChildren(this.treeLayer, fragment);
  }

  shiftVirtualRows(delta, startIndex, count) {
    const layer = this.treeLayer;

    if (delta > 0) {
      for (let index = 0; index < delta; index++) {
        const first = layer.firstElementChild;
        if (!first) break;
        layer.appendChild(first);
      }
      for (let screenIndex = count - delta; screenIndex < count; screenIndex++) {
        this.replaceVirtualRow(startIndex + screenIndex, screenIndex);
      }
      return;
    }

    for (let index = 0; index < -delta; index++) {
      const last = layer.lastElementChild;
      const first = layer.firstElementChild;
      if (!last || !first) break;
      layer.insertBefore(last, first);
    }
    for (let screenIndex = 0; screenIndex < -delta; screenIndex++) {
      this.replaceVirtualRow(startIndex + screenIndex, screenIndex);
    }
  }

  replaceVirtualRow(displayIndex, screenIndex) {
    const row = this.visibleRows[displayIndex];
    const current = this.treeLayer.children[screenIndex];

    if (!row) {
      current?.remove();
      return;
    }

    const next = this.createVirtualRowNode(row);
    if (current) current.replaceWith(next);
    else this.treeLayer.appendChild(next);
  }

  createVirtualRowNode(row) {
    if (this.editingState?.target !== row.file) {
      return this.createFileRow(row.file, row.depth);
    }

    const fragment = this.editor.domManager.createFragment();
    this.renderEditableRow(row.file, row.depth, fragment);
    return fragment.firstChild;
  }

  renderNoFolderState() {
    this.treeEmptyMessage.textContent = "You have not yet opened a folder.";
    this.openFolderButton.hidden = false;
    this.cloneButton.hidden = false;
    this.treeEmptyState.hidden = false;
    this.treeLayer.hidden = true;
  }

  renderEmptyFolderState() {
    this.treeEmptyMessage.textContent = "Folder empty";
    this.openFolderButton.hidden = true;
    this.cloneButton.hidden = true;
    this.treeEmptyState.hidden = false;
    this.treeLayer.hidden = true;
  }

  createFileRow(file, depth) {
    const createElement = (tagName) => this.editor.domManager.createFastElement(tagName);
    const key = this.pathKey(file.path);
    const selected = this.selectedPaths?.has?.(key) === true;
    const keyboardFocused = this.focusedPath === key;
    const fileItem = createElement("div");
    fileItem.setClassName(`file-item ${file.type}`);
    fileItem.setDataset("path", file.path);
    fileItem.setAttribute("id", this.rowId(key));
    fileItem.setAttribute("tabindex", "-1");
    fileItem.setAttribute("role", "treeitem");
    fileItem.setAttribute("draggable", "true");
    fileItem.setAttribute("aria-label", `${file.type}: ${file.name}`);
    fileItem.setAttribute("aria-level", String(depth + 1));
    fileItem.setAttribute("aria-selected", String(selected));
    fileItem.toggleClass("selected", selected);
    fileItem.toggleClass("keyboard-focused", keyboardFocused);
    fileItem.toggleClass("cut", this.isCutPath(key));
    fileItem.toggleClass("drag-source", this.isInternalDragSource(key));
    const dropTarget = this.internalDrag && NCEPath.equals(this.dragTargetPath, file.path);
    fileItem.toggleClass("drop-target", dropTarget);
    fileItem.toggleClass("drop-target-content", this.isInternalDropContent(file.path));
    if (dropTarget) {
      fileItem.setDataset("dropLabel", `${this.internalDrag.mode === "copy" ? "Copy" : "Move"} ${this.internalDrag.entries.length} item${this.internalDrag.entries.length === 1 ? "" : "s"}`);
    }
    if (file.type === "folder")
      fileItem.setAttribute("aria-expanded", String(file.expanded === true));
    fileItem.setCSSVariable("--depth", depth);
    fileItem.toggleClass("active-file", file.path === this.activeFilePath);

    if (file.type === "folder") {
      const arrowElement = createElement("i");
      arrowElement.setClassName(`folder-arrow fi fi-rr-angle-small-right ${file.expanded ? "expanded" : ""}`);
      fileItem.appendChild(arrowElement);

      const iconElement = createElement("i");
      const folderIcon = typeof FileIconResolver !== "undefined"
        ? FileIconResolver.resolveFolder(file.name, file.expanded === true)
        : { icon: "fi fi-rr-folder", color: "#E5B94E" };
      iconElement.setClassName(`${folderIcon.icon} file-icon`);
      iconElement.setCSSVariable("--file-icon-color", folderIcon.color);
      fileItem.appendChild(iconElement);
    } else {
      const spacer = createElement("span");
      spacer.setClassName("file-spacer");
      fileItem.appendChild(spacer);

      const iconElement = createElement("i");
      iconElement.setClassName(`${this.getFileIcon(file.name)} file-icon`);
      this.applyIconColor(iconElement, file.name);
      fileItem.appendChild(iconElement);
    }

    const nameElement = createElement("span");
    nameElement.setClassName("file-name");
    nameElement.setTextContent(file.name);
    fileItem.appendChild(nameElement);

    return fileItem.domNode;
  }

  renderEditableRow(file, depth, container) {
    const domManager = this.editor.domManager;
    const fileItemFast = domManager.createFastElement("div");
    fileItemFast.setClassName(`file-item ${file.type} editing`);
    fileItemFast.setCSSVariable("--depth", depth);
    const fileItem = fileItemFast.domNode;

    const spacerFast = domManager.createFastElement("span");
    spacerFast.setClassName("file-spacer");
    fileItemFast.appendChild(spacerFast);

    const iconElement = domManager.createFastElement("i");
    if (file.type === "folder") {
      const folderIcon = typeof FileIconResolver !== "undefined"
        ? FileIconResolver.resolveFolder(file.name, file.expanded === true)
        : { icon: "fi fi-rr-folder", color: "#E5B94E" };
      iconElement.setClassName(`${folderIcon.icon} file-icon`);
      iconElement.setCSSVariable("--file-icon-color", folderIcon.color);
    } else {
      iconElement.setClassName(`${this.getFileIcon(file.name || "")} file-icon`);
      this.applyIconColor(iconElement, file.name || "");
    }
    fileItemFast.appendChild(iconElement);

    const input = document.createElement("input");
    input.type = "text";
    input.className = "file-name-input";
    input.value = file.name || "";
    input.spellcheck = false;
    fileItemFast.appendChild(input);
    container.appendChild(fileItemFast.domNode);

    if (this.editingState?.target === file) this.editingState.input = input;

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.commitEdit(input.value, file);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.cancelEdit();
      }
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("input", () => {
      if (this.editingState?.target !== file) return;
      this.editingState.invalid = false;
      input.classList?.remove?.("invalid");
    });
    input.addEventListener("blur", () => this.commitEdit(input.value, file));

    requestAnimationFrame(() => {
      if (
        this.editingState?.target !== file ||
        this.editingState?.input !== input
      )
        return;
      input.focus();
      const dotIndex = (file.name || "").lastIndexOf(".");
      if (file.type === "file" && dotIndex > 0) {
        input.setSelectionRange(0, dotIndex);
      } else {
        input.select();
      }
    });
  }

  handleInlineEditKeyDown(event) {
    const session = this.editingState;
    if (
      event?.key !== "Escape" ||
      !session?.input ||
      event.target !== session.input
    ) return false;

    event.preventDefault();
    event.stopPropagation();
    this.cancelEdit();
    return true;
  }

  setActiveFile(path) {
    if (!this.rootPath) return;
    const previous = this.activeFilePath;
    this.activeFilePath = path;
    const mounted = this.treeLayer
      ? this.editor.domManager?.getElements?.(".file-item", this.treeLayer) || [] : [];
    for (const item of mounted) {
      const fastItem = this.editor.domManager.wrapFastNode(item);
      if (item.dataset.path === previous) fastItem?.toggleClass("active-file", false);
      if (item.dataset.path === path) fastItem?.toggleClass("active-file", true);
    }
  }

  pathKey(value) {
    return typeof value === "string" && value
      ? NCEPath.comparisonKey(value)
      : "";
  }

  rowId(key) {
    return `file-explorer-row-${encodeURIComponent(key || "")}`;
  }

  isPrimarySelectionModifier(event) {
    const platform = this.editor?.api?.platform || globalThis.window?.api?.platform;
    return platform === "darwin"
      ? event?.metaKey === true
      : event?.ctrlKey === true;
  }

  focusPath(path, { select = true, extend = false, additive = false } = {}) {
    const key = this.pathKey(path);
    const index = this.visibleRowIndexByPath?.get(key);
    if (!key || !Number.isInteger(index) || this.visibleRows[index]?.file?.isNew) return false;
    const row = this.visibleRows[index];

    if (extend) {
      if (!this.selectionAnchorPath) this.selectionAnchorPath = this.focusedPath || key;
      this.selectVisibleRange(this.selectionAnchorPath, key, { additive });
    } else if (select) {
      this.selectedPaths.clear();
      this.selectedPaths.add(key);
      this.selectionAnchorPath = key;
    }
    this.focusedPath = key;

    const scroller = this.virtualScroller;
    if (scroller) {
      scroller.totalVisibleRows = this.visibleRows.length;
      const visibleCount = scroller.maxViewRows;
      if (visibleCount > 0) {
        const last = scroller.startIndex + visibleCount - 1;
        if (index < scroller.startIndex) scroller.setScrollTop(index * scroller.rowHeight);
        else if (index > last)
          scroller.setScrollTop((index - visibleCount + 1) * scroller.rowHeight);
      }
    }
    this.treeViewport?.focus?.({ preventScroll: true });
    this.updateMountedSelectionState();
    return row;
  }

  getTreeFocusPath(event) {
    const target = event?.target;
    const row = target?.closest?.(".file-item");
    if (row?.classList?.contains?.("editing")) return null;
    const isInTree = Boolean(
      (this.treeViewport && (
        target === this.treeViewport || this.treeViewport.contains?.(target)
      )) || (row && this.shell?.contains?.(row))
    );
    if (!isInTree) return null;
    const targetPath = row?.dataset?.path;
    return this.pathKey(targetPath || this.focusedPath) || null;
  }

  handleTreeKeyDown(event) {
    const currentKey = this.getTreeFocusPath(event);
    if (!currentKey) return false;
    const target = event.target;
    if (target?.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName)) return false;

    const primary = this.isPrimarySelectionModifier(event);
    const rowIndex = this.visibleRowIndexByPath?.get(currentKey);
    const currentRow = Number.isInteger(rowIndex) ? this.visibleRows[rowIndex] : null;
    const finish = () => {
      event.preventDefault?.();
      event.stopPropagation?.();
      return true;
    };

    if (event.key === "Escape") {
      if (!this.selectedPaths?.size) return false;
      this.clearSelection();
      return finish();
    }

    if (primary && event.key.toLowerCase() === "a") {
      this.selectedPaths = new Set(this.visibleRows
        .map(({ file }) => file?.isNew ? "" : this.pathKey(file?.path))
        .filter(Boolean));
      this.selectionAnchorPath = currentKey;
      this.focusedPath = currentKey;
      this.updateMountedSelectionState();
      return finish();
    }

    if (primary && ["c", "x"].includes(event.key.toLowerCase())) {
      const entries = this.getOperationEntries();
      if (entries.length)
        this.setClipboard(entries, event.key.toLowerCase() === "x" ? "cut" : "copy");
      return finish();
    }

    if (primary && event.key.toLowerCase() === "v") {
      if (this.clipboard) {
        const targetEntry = this.getFocusedEntry();
        void this.pasteEntry(targetEntry || this.rootPath);
      }
      return finish();
    }

    if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
        event.key === "Home" || event.key === "End") {
      if (!this.visibleRows.length) return false;
      let nextIndex = rowIndex;
      if (event.key === "ArrowUp") nextIndex = Math.max(0, rowIndex - 1);
      else if (event.key === "ArrowDown") nextIndex = Math.min(this.visibleRows.length - 1, rowIndex + 1);
      else if (event.key === "Home") nextIndex = 0;
      else nextIndex = this.visibleRows.length - 1;
      const next = this.visibleRows[nextIndex]?.file;
      if (!next) return false;
      this.focusPath(next.path, {
        select: !primary && !event.shiftKey,
        extend: event.shiftKey,
        additive: primary && event.shiftKey,
      });
      return finish();
    }

    if (event.key === "ArrowRight" && currentRow?.file?.type === "folder") {
      const folder = currentRow.file;
      if (!folder.expanded) {
        void this.toggleFolder(folder.path).then(() => {
          const updatedIndex = this.visibleRowIndexByPath?.get(currentKey);
          const next = Number.isInteger(updatedIndex) ? this.visibleRows[updatedIndex + 1] : null;
          if (next && next.depth > currentRow.depth) this.focusPath(next.file.path);
        });
      } else {
        const next = this.visibleRows[rowIndex + 1];
        if (next && next.depth > currentRow.depth) this.focusPath(next.file.path);
      }
      return finish();
    }

    if (event.key === "ArrowLeft" && currentRow) {
      const folder = currentRow.file;
      if (folder.type === "folder" && folder.expanded) {
        void this.toggleFolder(folder.path);
      } else {
        let parent = null;
        for (let index = rowIndex - 1; index >= 0; index--) {
          const row = this.visibleRows[index];
          if (row.depth < currentRow.depth) {
            if (row.depth === currentRow.depth - 1 && row.file.type === "folder") parent = row;
            break;
          }
        }
        if (parent) this.focusPath(parent.file.path);
      }
      return finish();
    }

    if (event.key === "Enter") {
      if (currentRow?.file?.type === "folder") {
        void this.toggleFolder(currentRow.file.path);
      } else {
        const selected = this.getSelectedEntries();
        if (selected.length > 0 && selected.every((file) => file.type === "file"))
          void this.openSelectedFiles(selected);
        else if (currentRow?.file?.type === "file") void this.openFile(currentRow.file.path);
      }
      return finish();
    }

    if (event.key === "F2") {
      const selected = this.getSelectedEntries();
      const targetFile = selected.length === 1
        ? selected[0]
        : selected.length === 0 ? currentRow?.file : null;
      if (targetFile && !targetFile.isNew) this.startRename(targetFile);
      else if (selected.length > 1) return finish();
      if (targetFile) return finish();
    }

    return false;
  }

  async openSelectedFiles(entries = this.getSelectedEntries()) {
    if (!Array.isArray(entries) || entries.length === 0 ||
        entries.some((entry) => entry?.type !== "file" || !entry.path)) return false;
    const paths = [...new Set(entries.map((entry) => entry.path))];
    if (typeof this.editor.tabManager.openFilePaths === "function")
      await this.editor.tabManager.openFilePaths(paths, true);
    else {
      for (const path of paths) await this.editor.tabManager.openFileWithPath(path);
    }
    this.setActiveFile(paths[paths.length - 1] || null);
    return true;
  }

  async copySelectedPaths(relative = false, entries = this.getSelectedEntries()) {
    const paths = (entries || []).map((entry) => entry?.path).filter(Boolean);
    return this.fileOperations.copyPathsToClipboard(paths, this.rootPath, relative);
  }

  selectRow(file, event = {}) {
    const key = this.pathKey(file?.path);
    if (!key || file?.isNew) return "ignored";

    this.selectedPaths ||= new Set();
    const isMac = (this.editor?.api?.platform || globalThis.window?.api?.platform) === "darwin";
    // macOS reserves Control-click for the native context menu.
    if (isMac && event.ctrlKey) return "context";

    const modified = this.isPrimarySelectionModifier(event);
    if (event.shiftKey) {
      if (!this.selectionAnchorPath) this.selectionAnchorPath = key;
      this.selectVisibleRange(this.selectionAnchorPath, key, {
        additive: modified,
      });
      this.focusedPath = key;
      this.updateMountedSelectionState();
      return "modified";
    }

    if (modified) {
      if (this.selectedPaths.has(key)) this.selectedPaths.delete(key);
      else this.selectedPaths.add(key);
      this.selectionAnchorPath = key;
      this.focusedPath = key;
      event.preventDefault?.();
      this.updateMountedSelectionState();
      return "modified";
    }

    this.selectedPaths.clear();
    this.selectedPaths.add(key);
    this.selectionAnchorPath = key;
    this.focusedPath = key;
    this.updateMountedSelectionState();
    return "selected";
  }

  selectVisibleRange(anchorPath, targetPath, { additive = false } = {}) {
    const anchorKey = this.pathKey(anchorPath);
    const targetKey = this.pathKey(targetPath);
    const indexByPath = this.visibleRowIndexByPath;
    const anchorIndex = indexByPath?.has(anchorKey)
      ? indexByPath.get(anchorKey)
      : this.visibleRows.findIndex(({ file }) => this.pathKey(file?.path) === anchorKey);
    const targetIndex = indexByPath?.has(targetKey)
      ? indexByPath.get(targetKey)
      : this.visibleRows.findIndex(({ file }) => this.pathKey(file?.path) === targetKey);
    if (anchorIndex < 0 || targetIndex < 0) {
      if (!additive) this.selectedPaths.clear();
      if (targetKey) this.selectedPaths.add(targetKey);
      return false;
    }

    if (!additive) this.selectedPaths.clear();
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    for (let index = start; index <= end; index++) {
      const file = this.visibleRows[index]?.file;
      const key = file?.isNew ? "" : this.pathKey(file?.path);
      if (key) this.selectedPaths.add(key);
    }
    return true;
  }

  clearSelection({ clearFocus = false } = {}) {
    this.selectedPaths ||= new Set();
    if (!this.selectedPaths.size && !this.selectionAnchorPath &&
        (!clearFocus || !this.focusedPath)) return false;
    this.selectedPaths.clear();
    this.selectionAnchorPath = null;
    if (clearFocus) this.focusedPath = null;
    this.updateMountedSelectionState();
    return true;
  }

  removePathsFromSelection(removedPath) {
    this.selectedPaths ||= new Set();
    const removedKey = this.pathKey(removedPath);
    if (!removedKey) return false;
    let changed = false;
    for (const selectedPath of this.selectedPaths) {
      if (!NCEPath.isInside(selectedPath, removedKey)) continue;
      this.selectedPaths.delete(selectedPath);
      changed = true;
    }
    if (this.selectionAnchorPath &&
        NCEPath.isInside(this.selectionAnchorPath, removedKey)) {
      this.selectionAnchorPath = null;
      changed = true;
    }
    if (this.focusedPath && NCEPath.isInside(this.focusedPath, removedKey)) {
      this.focusedPath = null;
      changed = true;
    }
    if (this.clipboard) {
      const entries = this.clipboard.entries || [this.clipboard];
      const remaining = entries.filter((entry) =>
        !NCEPath.isInside(entry?.path, removedPath),
      );
      if (remaining.length !== entries.length) {
        changed = true;
        if (remaining.length === 0) this.clipboard = null;
        else {
          this.clipboard.entries = remaining;
          this.clipboard.path = remaining[0].path;
          this.clipboard.name = remaining[0].name;
          this.clipboard.type = remaining[0].type;
        }
      }
    }
    if (changed) this.updateMountedSelectionState();
    return changed;
  }

  updateMountedSelectionState() {
    this.selectedPaths ||= new Set();
    const rows = this.treeLayer?.querySelectorAll?.(".file-item") || [];
    for (const row of rows) {
      const key = this.pathKey(row.dataset?.path);
      const selected = this.selectedPaths.has(key);
      row.setAttribute?.("aria-selected", String(selected));
      row.classList?.toggle?.("selected", selected);
      row.classList?.toggle?.("keyboard-focused", this.focusedPath === key);
      row.classList?.toggle?.("cut", this.isCutPath(key));
      row.classList?.toggle?.("drag-source", this.isInternalDragSource(key));
    }
    const activeIndex = this.visibleRowIndexByPath?.get(this.focusedPath);
    const activeRow = Number.isInteger(activeIndex)
      ? this.visibleRows?.[activeIndex]?.file
      : null;
    const activeKey = activeRow ? this.pathKey(activeRow.path) : "";
    const mountedActiveRow = activeKey
      ? [...rows].find((row) => this.pathKey(row.dataset?.path) === activeKey)
      : null;
    if (mountedActiveRow?.id) {
      this.treeViewport?.setAttribute?.("aria-activedescendant", mountedActiveRow.id);
    } else {
      this.treeViewport?.removeAttribute?.("aria-activedescendant");
    }
  }

  isInternalDragSource(pathKey) {
    return (this.internalDrag?.entries || []).some((entry) =>
      NCEPath.isInside(entry.path, pathKey),
    );
  }

  getSelectedEntries() {
    this.selectedPaths ||= new Set();
    const selected = this.selectedPaths;
    const entries = [];
    const visit = (files) => {
      for (const file of files || []) {
        if (selected.has(this.pathKey(file.path))) entries.push(file);
        if (file.children) visit(file.children);
      }
    };
    visit(this.files);
    return entries;
  }

  getNormalizedEntries(entries = this.getSelectedEntries()) {
    if (!Array.isArray(entries)) return [];
    const unique = [];
    const seen = new Set();
    for (const entry of entries) {
      if (!entry || !["file", "folder"].includes(entry.type) || entry.isNew ||
          typeof entry.path !== "string" || !entry.path ||
          !this.rootPath || !NCEPath.isInside(entry.path, this.rootPath) ||
          NCEPath.equals(entry.path, this.rootPath)) continue;
      const key = this.pathKey(entry.path);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push(entry);
    }
    const selectedFolders = unique
      .filter((entry) => entry.type === "folder")
      .map((entry) => this.pathKey(entry.path));
    return unique.filter((entry) => !selectedFolders.some((folderPath) =>
      folderPath !== this.pathKey(entry.path) &&
      NCEPath.isInside(entry.path, folderPath),
    ));
  }

  getFocusedEntry() {
    if (!this.focusedPath) return null;
    const index = this.visibleRowIndexByPath?.get(this.focusedPath);
    return (Number.isInteger(index) ? this.visibleRows?.[index]?.file : null) ||
      this.getSelectedEntries().find((entry) => this.pathKey(entry.path) === this.focusedPath) ||
      null;
  }

  getOperationEntries() {
    const selected = this.getNormalizedEntries();
    if (selected.length > 0) return selected;
    const focused = this.getFocusedEntry();
    return focused ? this.getNormalizedEntries([focused]) : [];
  }

  isCutPath(pathKey) {
    if (this.clipboard?.mode !== "cut") return false;
    return (this.clipboard.entries || [this.clipboard]).some((entry) =>
      this.pathKey(entry?.path) === pathKey,
    );
  }

  setClipboardSelection(mode) {
    const entries = this.getOperationEntries();
    return this.setClipboard(entries, mode);
  }

  rebaseClipboardPaths(oldPath, newPath) {
    if (!this.clipboard) return false;
    const entries = this.clipboard.entries || [this.clipboard];
    let changed = false;
    for (const entry of entries) {
      if (!NCEPath.isInside(entry.path, oldPath)) continue;
      entry.path = NCEPath.rebase(entry.path, oldPath, newPath);
      entry.name = NCEPath.basename(entry.path);
      changed = true;
    }
    if (this.clipboard.path && NCEPath.isInside(this.clipboard.path, oldPath)) {
      this.clipboard.path = NCEPath.rebase(this.clipboard.path, oldPath, newPath);
      this.clipboard.name = NCEPath.basename(this.clipboard.path);
      changed = true;
    }
    if (changed) this.updateMountedSelectionState();
    return changed;
  }

  rebaseSelectionPaths(oldPath, newPath) {
    const oldKey = this.pathKey(oldPath);
    const newKey = this.pathKey(newPath);
    if (!oldKey || !newKey) return false;
    let changed = false;
    const rebased = new Set();
    for (const selectedPath of this.selectedPaths || []) {
      if (NCEPath.isInside(selectedPath, oldKey)) {
        rebased.add(this.pathKey(NCEPath.rebase(selectedPath, oldKey, newKey)));
        changed = true;
      } else {
        rebased.add(selectedPath);
      }
    }
    this.selectedPaths = rebased;
    this.rebaseClipboardPaths(oldPath, newPath);
    if (this.selectionAnchorPath &&
        NCEPath.isInside(this.selectionAnchorPath, oldKey)) {
      this.selectionAnchorPath = this.pathKey(
        NCEPath.rebase(this.selectionAnchorPath, oldKey, newKey),
      );
      changed = true;
    }
    if (this.focusedPath && NCEPath.isInside(this.focusedPath, oldKey)) {
      this.focusedPath = this.pathKey(
        NCEPath.rebase(this.focusedPath, oldKey, newKey),
      );
      changed = true;
    }
    if (changed) this.updateMountedSelectionState();
    return changed;
  }

  revealRow(file) {
    const scroller = this.virtualScroller;
    if (!scroller || !scroller.maxViewRows) return;
    const index = this.visibleRowIndexByPath?.get(this.pathKey(file?.path)) ?? -1;
    if (index < 0) return;
    scroller.totalVisibleRows = this.visibleRows.length;
    const last = scroller.startIndex + scroller.maxViewRows - 1;
    if (index < scroller.startIndex) scroller.setScrollTop(index * scroller.rowHeight);
    else if (index > last) {
      scroller.setScrollTop((index - scroller.maxViewRows + 1) * scroller.rowHeight);
    }
  }

  async onOpen({ restoring = false } = {}) {
    if (restoring) return;
    if (this.rootPath && (!this.isLoaded || this.isStale)) {
      const expandedSet = this.getExpandedPaths(this.files);
      await this.loadFiles(expandedSet);
    }
    this.refresh();
  }

  destroy() {
    this.finishInternalDrag();
    this.clearExternalDropFeedback();
    this.outputDropZone?.removeEventListener?.("dragover", this.onInternalOpenDragOver);
    this.outputDropZone?.removeEventListener?.("dragleave", this.onInternalOpenDragLeave);
    this.outputDropZone?.removeEventListener?.("drop", this.onInternalOpenDrop);
    this.tabDropZone?.removeEventListener?.("dragover", this.onInternalOpenDragOver);
    this.tabDropZone?.removeEventListener?.("dragleave", this.onInternalOpenDragLeave);
    this.tabDropZone?.removeEventListener?.("drop", this.onInternalOpenDrop);
    this.outputDropZone = null;
    this.tabDropZone = null;
    this.deleteExplorerDestroyed = true;
    this.invalidateDeleteContext({ restoreFocus: false });
    window.removeEventListener?.("pagehide", this.onDeleteWindowPageHide);
    window.removeEventListener?.("blur", this.onInternalDragWindowBlur);
    window.removeEventListener?.("keydown", this.onInternalDragKeyDown, true);
    this.destroyDeleteDialog();
    for (const timer of this.localRemovalTargets?.values?.() || [])
      clearTimeout(timer);
    this.localRemovalTargets?.clear?.();
    this.unsubscribeFileSystemWatcher?.();
    this.unsubscribeFileSystemWatcher = null;
    this.unsubscribeWorkspaceIndexStats?.();
    this.unsubscribeWorkspaceIndexStats = null;
    clearTimeout(this.scrollSaveTimer);
    this.scrollSaveTimer = null;
    this.virtualScroller?.destroy();
    this.virtualScroller = null;
    this.shell?.remove();
    this.shell = null;
    this.treeViewport = null;
    this.treeLayer = null;
    this.treeLayerFast = null;
  }

  async selectFolder() {
    const folderPath = await window.api.selectFolder();
    if (!folderPath) return false;
    return this.requestWorkspaceSwitch(folderPath);
  }

  async openRecentFolder(folderPath) {
    return this.requestWorkspaceSwitch(folderPath, { fromRecent: true });
  }

  async requestWorkspaceSwitch(folderPath, { fromRecent = false } = {}) {
    if (!folderPath || this.workspaceSwitching) return false;
    this.invalidateDeleteContext({ restoreFocus: false });
    this.workspaceSwitching = true;

    try {
      return await this.performWorkspaceSwitch(folderPath, { fromRecent });
    } finally {
      this.workspaceSwitching = false;
    }
  }

  async performWorkspaceSwitch(folderPath, { fromRecent = false } = {}) {
    const status = await this.fileOperations.pathStatus(folderPath);
    if (!status?.exists || !status.isDirectory || status.readable === false) {
      const removedRecent =
        fromRecent &&
        ((!status?.exists && status?.code === "SOURCE_NOT_FOUND") ||
          (status?.exists && !status.isDirectory));
      if (removedRecent) await this.editor.api.removeRecentFolder?.(folderPath);
      this.notifyUser(
        "error",
        "Folder unavailable",
        removedRecent
          ? "The selected folder is no longer available and was removed from Recent."
          : "The selected folder could not be opened.",
      );
      return false;
    }

    if (await this.editor.api.focusWorkspaceWindow?.(folderPath)) return false;

    if (this.rootPath && NCEPath.equals(folderPath, this.rootPath)) {
      await this.editor.api.addRecentFolder?.(folderPath);
      return true;
    }

    if (!(await this.editor.tabManager.prepareForQuit())) return false;

    const previousRoot = this.rootPath;
    const previousPanelKey = this.editor.bottomPanelManager?.workspaceKey ||
      (previousRoot ? NCEPath.comparisonKey(previousRoot) : "no-workspace");
    const previousPanelState = this.editor.bottomPanelManager?.getPanelState?.() || null;
    if (previousRoot) {
      // Persist the current workspace while its tabs, explorer and sidebar are
      // still intact. A failed snapshot must not partially switch workspaces.
      const saved =
        await this.editor.statesManager.saveWorkspaceState(previousRoot);
      if (saved === false) {
        this.notifyUser(
          "error",
          "Workspace not switched",
          "The current workspace could not be saved, so the switch was cancelled.",
        );
        return false;
      }
    } else {
      this.editor.statesManager.noWorkspaceState =
        this.editor.statesManager.getNoWorkspaceState();
    }
    this.editor.bottomPanelManager?.suspendWorkspaceSwitch?.();
    this.editor.statesManager.persistenceSuspended = true;
    let opened = false;
    try {
      await this.editor.tabManager.closeFiles({ skipPrepare: true });
      this.editor.searchSidebar?.resetWorkspace?.();
      if (this.rootPath) await this.closeProject({ switching: true });

      this.isLoaded = false;
      opened = await this.loadProject(folderPath, { deferRefresh: true });
    } finally {
      this.editor.statesManager.persistenceSuspended = false;
    }

    if (!opened) {
      if (previousRoot) {
        const restoredRoot = await this.loadProject(previousRoot, { deferRefresh: true });
        if (restoredRoot) {
          await this.editor.statesManager.loadWorkspaceState(previousRoot);
        } else if (previousPanelState) {
          this.editor.bottomPanelManager?.restoreState?.(
            previousPanelState,
            previousPanelKey,
            previousRoot,
          );
        }
      } else {
        if (this.rootPath) await this.closeProject({ switching: true });
        await this.editor.statesManager.restoreNoWorkspaceState(
          this.editor.statesManager.noWorkspaceState,
        );
      }
      this.notifyUser(
        "error",
        "Could not open folder",
        previousRoot
          ? "The folder could not be opened. The previous workspace was restored."
          : "The folder could not be opened.",
      );
      return false;
    }

    const activeWorkspacePath = this.rootPath || folderPath;
    await this.editor.statesManager.loadWorkspaceState(activeWorkspacePath);
    // loadProject deferred its render until the restored expansion and scroll
    // state were applied, so an already-open explorer must render now.
    this.refresh();
    this.editor.statesManager.lastWorkspace = activeWorkspacePath;
    const stateSaved = await this.editor.statesManager.saveGlobalState();
    await this.editor.api.addRecentFolder?.(activeWorkspacePath);
    if (stateSaved === false) {
      this.notifyUser(
        "warning",
        "Workspace opened",
        "The workspace opened, but its session could not be saved.",
      );
    }
    return stateSaved !== false;
  }

  async toggleFolder(folderPath) {
    const toggle = async (files) => {
      for (const file of files) {
        if (NCEPath.equals(file.path, folderPath) && file.type === "folder") {
          file.expanded = !file.expanded;
          if (!file.expanded) {
            if (this.focusedPath && !NCEPath.equals(this.focusedPath, folderPath) &&
                NCEPath.isInside(this.focusedPath, folderPath))
              this.focusedPath = this.pathKey(folderPath);
            if (this.selectionAnchorPath &&
                !NCEPath.equals(this.selectionAnchorPath, folderPath) &&
                NCEPath.isInside(this.selectionAnchorPath, folderPath))
              this.selectionAnchorPath = this.pathKey(folderPath);
          }
          if (
            file.expanded &&
            (!this.loadedFolderPaths?.has(NCEPath.comparisonKey(file.path)) ||
              this.staleFolderPaths?.has(NCEPath.comparisonKey(file.path))) &&
            (!Array.isArray(file.children) || file.children.length === 0 ||
              this.staleFolderPaths?.has(NCEPath.comparisonKey(file.path)))
          ) {
            file.children = await this.loadFolderContent(folderPath);
          }
          return true;
        }
        if (file.children && (await toggle(file.children))) {
          return true;
        }
      }
      return false;
    };
    await toggle(this.files);
    this.refresh();
  }

  async openFile(filePath) {
    this.editor.tabManager.openFileWithPath(filePath);
    this.setActiveFile(filePath);
  }

  async restoreExpandedFolders(files, expandedSet) {
    if (!expandedSet || !files || expandedSet.size === 0) return;
    // Siblings are independent, so their folder listings are requested at the
    // same time. Awaiting each one before starting the next turned a workspace
    // with a deep expanded tree into a chain of round trips.
    const expandedFolders = files.filter(
      (file) => file.type === "folder" && expandedSet.has(file.path),
    );
    if (expandedFolders.length === 0) return;
    await Promise.all(expandedFolders.map(async (file) => {
      file.expanded = true;
      file.children = await this.loadFolderContent(file.path);
    }));
    await Promise.all(expandedFolders.map((file) =>
      file.children && file.children.length > 0
        ? this.restoreExpandedFolders(file.children, expandedSet)
        : undefined,
    ));
  }

  getExpandedPaths(files, pathsSet = new Set()) {
    if (!files) return pathsSet;
    for (const file of files) {
      if (file.type === "folder" && file.expanded) {
        pathsSet.add(file.path);
        if (file.children) {
          this.getExpandedPaths(file.children, pathsSet);
        }
      }
    }
    return pathsSet;
  }

  /**
   * Icon class for a file name. The resolution itself lives in
   * FileIconResolver so the explorer, the search sidebar, Quick Open and the
   * agent picker cannot drift apart.
   */
  getFileIcon(filename) {
    if (typeof FileIconResolver !== "undefined") {
      return FileIconResolver.iconFor(filename);
    }
    return USERCONFIG_FILE_ICONS.default;
  }

  /** Icon colour for a file name, as a CSS colour string. */
  getFileIconColor(filename) {
    if (typeof FileIconResolver !== "undefined") {
      return FileIconResolver.colorFor(filename);
    }
    return "var(--text-secondary)";
  }

  /**
   * Paint a file icon element with its own colour.
   *
   * The colour travels as a CSS custom property rather than an inline `color`
   * so the stylesheet stays in charge of how it is applied, and so a hover or
   * selected row cannot repaint the icon through a broader `color` rule.
   *
   * A generated brand logo is a mask painted with that same property, so it
   * needs the colour too; the class already carries the mask. Nothing else
   * differs, which is why both icon kinds go through this one method.
   */
  applyIconColor(iconElement, fileName) {
    if (!iconElement?.setCSSVariable) return;
    iconElement.setCSSVariable("--file-icon-color", this.getFileIconColor(fileName));
  }

  findFileByPath(files, targetPath) {
    for (const file of files) {
      if (NCEPath.equals(file.path, targetPath)) return file;
      if (file.children) {
        const found = this.findFileByPath(file.children, targetPath);
        if (found) return found;
      }
    }
    return null;
  }

  removePlaceholder(target) {
    const removeRecursive = (files) => {
      const idx = files.indexOf(target);
      if (idx !== -1) {
        files.splice(idx, 1);
        return true;
      }
      for (const f of files) {
        if (f.children && removeRecursive(f.children)) return true;
      }
      return false;
    };
    removeRecursive(this.files);
  }

  async refreshFolder(folderPath) {
    if (NCEPath.equals(folderPath, this.rootPath)) {
      await this.loadFiles(this.getExpandedPaths(this.files));
    } else {
      const folder = this.findFileByPath(this.files, folderPath);
      if (folder) {
        folder.children = await this.loadFolderContent(folderPath);
      }
    }
    this.refresh();
  }

  async expandPathSegments(basePath, segments) {
    let currentPath = basePath;

    for (const segment of segments) {
      currentPath = `${currentPath}/${segment}`;
      const folder = this.findFileByPath(this.files, currentPath);
      if (!folder) break;
      folder.expanded = true;
      folder.children = await this.loadFolderContent(currentPath);
    }

    this.refresh();
  }

  async startCreateEntry(parentPath, entryType) {
    this.cancelEdit({ refresh: false });
    let childrenArray;

    if (parentPath === this.rootPath) {
      childrenArray = this.files;
    } else {
      const folder = this.findFileByPath(this.files, parentPath);
      if (!folder) return;
      if (!folder.expanded) {
        folder.expanded = true;
        folder.children = await this.loadFolderContent(parentPath);
      }
      childrenArray = folder.children;
    }

    const placeholder = {
      name: "",
      type: entryType,
      path: null,
      isNew: true,
      parentPath,
      expanded: false,
      children: entryType === "folder" ? [] : undefined,
    };

    childrenArray.unshift(placeholder);
    this.editingState = {
      mode: "create",
      status: "editing",
      target: placeholder,
      input: null,
    };
    this.refresh();
    this.revealRow(placeholder);
  }

  startRename(file) {
    this.cancelEdit({ refresh: false });
    this.editingState = {
      mode: "rename",
      status: "editing",
      target: file,
      input: null,
    };
    this.refresh();
    this.revealRow(file);
  }

  cancelEdit({ refresh = true } = {}) {
    const target = this.editingState?.target;
    this.editingState = null;
    if (target?.isNew) this.removePlaceholder(target);
    if (refresh) this.refresh();
  }

  notifyUser(type, title, message, options = {}) {
    const { fallbackMessage = null, ...notificationOptions } = options;
    const manager = this.editor?.notificationManager;
    if (manager && typeof manager.notify === "function") {
      manager.notify({ type, title, message, source: "Files", ...notificationOptions });
      return true;
    }
    if (fallbackMessage !== null && typeof alert === "function")
      alert(fallbackMessage);
    return false;
  }

  recoverEdit(message) {
    const session = this.editingState;
    if (!session) return;
    session.status = "recovering";
    this.notifyUser(
      "error",
      session.mode === "rename" ? "Could not rename item" : "Could not create item",
      message,
      { fallbackMessage: message },
    );
    if (this.editingState !== session) return;
    session.status = "editing";
    session.input?.focus();
    session.input?.select();
  }

  markEditInvalid(message) {
    const session = this.editingState;
    if (!session) return;
    session.status = "editing";
    session.invalid = true;
    session.error = message || "Invalid file name";
    session.input?.classList?.add?.("invalid");
    session.input?.focus?.();
    session.input?.select?.();
  }

  isInvalidNameError(result) {
    const code = String(result?.code || "").toLowerCase();
    const message = String(result?.error || "").toLowerCase();
    return (
      code.includes("name") ||
      code.includes("path") ||
      (message.includes("invalid") &&
        (message.includes("name") || message.includes("path")))
    );
  }

  async commitEdit(rawValue, target) {
    const session = this.editingState;
    if (!session || session.target !== target || session.status !== "editing")
      return;
    session.status = "committing";
    const name = rawValue.trim();

    if (!name) {
      if (target.isNew) {
        this.cancelEdit();
        return;
      }
      this.markEditInvalid("Invalid file name");
      return;
    }

    if (target.isNew) {
      const parentPath = target.parentPath;
      try {
        const result =
          target.type === "folder"
            ? await this.fileOperations.createFolder(parentPath, name)
            : await this.fileOperations.createFile(parentPath, name);

        if (!result?.success) {
          const message = result?.error || "Impossible de créer l’élément.";
          if (this.isInvalidNameError(result)) {
            this.markEditInvalid(message);
            return;
          }
          this.recoverEdit(message);
          return;
        }

        this.editingState = null;
        await this.refreshFolder(parentPath);

        const segments = name.split("/").filter(Boolean);
        const foldersToExpand =
          target.type === "folder" ? segments : segments.slice(0, -1);
        if (foldersToExpand.length > 0) {
          await this.expandPathSegments(parentPath, foldersToExpand);
        }

        if (target.type === "file") {
          this.openFile(result.path);
        }
      } catch (error) {
        console.error("Error creating entry:", error);
        this.recoverEdit(error?.message || "Impossible de créer l'élément.");
      }
      return;
    }

    if (name === target.name) {
      this.cancelEdit();
      return;
    }

    if (name === "." || name === ".." || /[\\/\0]/.test(name)) {
      this.markEditInvalid("Invalid file name");
      return;
    }

    const parentDir = NCEPath.dirname(target.path);
    const separator = String(target.path).includes("\\") ? "\\" : "/";
    const newPath = `${parentDir}${parentDir.endsWith(separator) ? "" : separator}${name}`;

    try {
      const result = await this.fileOperations.rename(target.path, newPath);
      if (!result?.success) {
        if (result?.code === "SOURCE_NOT_FOUND") {
          this.cancelEdit({ refresh: false });
          await this.refreshFolder(parentDir);
          return;
        }
        if (this.isInvalidNameError(result)) {
          this.markEditInvalid(result?.error || "Invalid file name");
          return;
        }
        this.recoverEdit(result?.error || "Impossible de renommer l'élément.");
        return;
      }

      const oldPath = target.path;
      this.rebaseSelectionPaths(oldPath, newPath);
      if (NCEPath.isInside(this.activeFilePath, oldPath))
        this.activeFilePath = NCEPath.rebase(
          this.activeFilePath,
          oldPath,
          newPath,
        );
      await this.editor.tabManager.updateFilePath(oldPath, newPath);

      target.name = name;
      target.path = newPath;
      this.editingState = null;
      await this.refreshFolder(parentDir);
      this.refresh();
    } catch (error) {
      console.error("Error renaming entry:", error);
      this.cancelEdit();
    }
  }

  ensureDeleteDialog() {
    if (this.deleteDialog) return this.deleteDialog;
    if (!document.body || typeof document.createElement !== "function")
      return null;

    const dialog = document.createElement("dialog");
    dialog.className = "file-explorer-delete-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "file-explorer-delete-title");
    dialog.setAttribute(
      "aria-describedby",
      "file-explorer-delete-subtitle file-explorer-delete-message",
    );

    const content = document.createElement("div");
    content.className = "file-explorer-delete-dialog-content";
    const heading = document.createElement("div");
    heading.className = "file-explorer-delete-heading";
    const trashBadge = document.createElement("span");
    trashBadge.className = "file-explorer-delete-trash-badge";
    trashBadge.setAttribute("aria-hidden", "true");
    const trashIcon = document.createElement("i");
    trashIcon.className = "fi fi-rr-trash";
    trashBadge.appendChild(trashIcon);
    const titleGroup = document.createElement("div");
    titleGroup.className = "file-explorer-delete-title-group";
    const title = document.createElement("h2");
    title.id = "file-explorer-delete-title";
    const subtitle = document.createElement("p");
    subtitle.id = "file-explorer-delete-subtitle";
    subtitle.className = "file-explorer-delete-subtitle";
    subtitle.textContent = "This action cannot be undone.";
    titleGroup.append(title, subtitle);
    heading.append(trashBadge, titleGroup);
    const message = document.createElement("p");
    message.className = "file-explorer-delete-description";
    message.id = "file-explorer-delete-message";

    const item = document.createElement("div");
    item.className = "file-explorer-delete-item";
    const itemIcon = document.createElement("i");
    itemIcon.setAttribute("aria-hidden", "true");
    const itemName = document.createElement("span");
    itemName.className = "file-explorer-delete-item-name";
    item.append(itemIcon, itemName);

    const checkboxLabel = document.createElement("label");
    checkboxLabel.className = "nce-checkbox file-explorer-delete-checkbox";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = false;
    const checkboxBox = document.createElement("span");
    checkboxBox.className = "nce-checkbox-box";
    checkboxBox.setAttribute("aria-hidden", "true");
    const checkboxIcon = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    checkboxIcon.setAttribute("viewBox", "0 0 16 16");
    checkboxIcon.setAttribute("focusable", "false");
    const checkboxTick = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "path",
    );
    checkboxTick.setAttribute("d", "M3.25 8.25 6.5 11.5 12.75 4.75");
    checkboxIcon.appendChild(checkboxTick);
    checkboxBox.appendChild(checkboxIcon);
    const checkboxText = document.createElement("span");
    checkboxText.className = "nce-checkbox-text";
    checkboxText.textContent = "Don't ask again";
    checkboxLabel.append(checkbox, checkboxBox, checkboxText);

    const actions = document.createElement("div");
    actions.className = "file-explorer-delete-actions";
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "file-explorer-delete-cancel";
    cancelButton.textContent = "Cancel";
    cancelButton.autofocus = true;
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "file-explorer-delete-confirm danger";
    deleteButton.textContent = "Delete";
    actions.append(cancelButton, deleteButton);
    content.append(heading, message, item, checkboxLabel, actions);
    dialog.appendChild(content);

    dialog.addEventListener("cancel", this.onDeleteDialogCancel);
    dialog.addEventListener("close", this.onDeleteDialogClose);
    dialog.addEventListener("click", this.onDeleteDialogClick);
    cancelButton.addEventListener("click", this.onDeleteDialogCancelClick);
    deleteButton.addEventListener("click", this.onDeleteDialogDeleteClick);
    document.body.appendChild(dialog);

    this.deleteDialog = dialog;
    this.deleteDialogTitle = title;
    this.deleteDialogSubtitle = subtitle;
    this.deleteDialogMessage = message;
    this.deleteDialogItemIcon = itemIcon;
    this.deleteDialogItemName = itemName;
    this.deleteDialogCheckboxLabel = checkboxLabel;
    this.deleteDialogCheckbox = checkbox;
    this.deleteDialogCancelButton = cancelButton;
    this.deleteDialogDeleteButton = deleteButton;
    return dialog;
  }

  showDeleteConfirmation(file, { action = "trash" } = {}) {
    const dialog = this.ensureDeleteDialog();
    if (!dialog || dialog.open || this.deleteDialogSession) {
      return Promise.resolve({ confirmed: false, dontAskAgain: false });
    }

    const entries = Array.isArray(file) ? file : [file];
    const isMultiple = entries.length > 1;
    const isFolder = !isMultiple && entries[0]?.type === "folder";
    const isTrash = action === "trash";
    this.deleteDialog.setAttribute("data-mode", isTrash ? "trash" : "permanent");
    this.deleteDialogTitle.textContent = isTrash
      ? "Move to Trash"
      : "Delete Permanently";
    this.deleteDialogSubtitle.hidden = isTrash;
    this.deleteDialogSubtitle.textContent = "This action cannot be undone.";
    this.deleteDialogSubtitle.removeAttribute("aria-live");
    this.deleteDialogMessage.textContent = isMultiple
      ? isTrash
        ? `Move these ${entries.length} items and their contents to the Trash?`
        : `Permanently delete these ${entries.length} items and their contents?`
      : isTrash
        ? isFolder
          ? "Move this folder and its contents to the Trash?"
          : "Move this file to the Trash?"
        : isFolder
          ? "Permanently delete this folder? All files and subfolders inside will also be permanently deleted."
          : "Permanently delete this file?";
    this.deleteDialogItemIcon.className = isFolder
      ? "fi fi-rr-folder file-explorer-delete-folder-icon"
      : "fi fi-rr-file file-explorer-delete-file-icon";
    const itemLabel = isMultiple
      ? `${entries.length} items selected`
      : entries[0]?.name || NCEPath.basename(entries[0]?.path || "");
    this.deleteDialogItemName.textContent = itemLabel;
    this.deleteDialogItemName.title = itemLabel;
    this.deleteDialogCheckboxLabel.hidden = !isTrash;
    this.deleteDialogDeleteButton.textContent = isTrash
      ? "Move to Trash"
      : "Delete Permanently";
    this.deleteDialogDeleteButton.className = isTrash
      ? "file-explorer-delete-confirm"
      : "file-explorer-delete-confirm danger";
    this.deleteDialogCheckbox.checked = false;
    this.deleteDialogCancelButton.disabled = false;
    this.deleteDialogDeleteButton.disabled = false;

    return new Promise((resolve) => {
      const session = {
        resolve,
        result: null,
        previousFocus: document.activeElement,
        restoreFocus: true,
        completed: false,
      };
      this.deleteDialogSession = session;
      try {
        dialog.showModal();
        this.deleteDialogCancelButton.focus({ preventScroll: true });
      } catch (error) {
        console.error("Unable to open delete confirmation:", error);
        session.result = { confirmed: false, dontAskAgain: false };
        this.completeDeleteConfirmation();
      }
    });
  }

  handleDeleteDialogKeyDown(event) {
    if (!this.deleteDialog?.open) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
      this.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    } else if (
      event.key === "Enter" &&
      (event.target === this.deleteDialogCancelButton ||
        event.target === this.deleteDialogDeleteButton)
    ) {
      event.preventDefault();
      event.target.click();
    }
    return true;
  }

  showDeleteProgress(action) {
    const dialog = this.ensureDeleteDialog();
    if (!dialog || dialog.open || this.deleteDialogSession) return false;
    const isTrash = action === "trash";
    this.deleteProgressPreviousFocus = document.activeElement;
    dialog.setAttribute("data-mode", isTrash ? "trash" : "permanent");
    dialog.setAttribute("aria-busy", "true");
    this.deleteDialogTitle.textContent = isTrash
      ? "Moving to Trash"
      : "Deleting Permanently";
    this.deleteDialogSubtitle.hidden = false;
    this.deleteDialogSubtitle.setAttribute("aria-live", "polite");
    this.deleteDialogSubtitle.textContent = isTrash
      ? "Moving item to the system Trash…"
      : "Deleting item permanently…";
    this.deleteDialogCheckboxLabel.hidden = true;
    this.deleteDialogCancelButton.disabled = true;
    this.deleteDialogDeleteButton.disabled = true;
    this.deleteDialogDeleteButton.textContent = isTrash ? "Moving…" : "Deleting…";
    try {
      dialog.showModal();
      return true;
    } catch (error) {
      dialog.removeAttribute("aria-busy");
      this.deleteProgressPreviousFocus = null;
      console.warn("Unable to show file-removal progress:", error);
      return false;
    }
  }

  closeDeleteProgress() {
    const dialog = this.deleteDialog;
    if (!dialog?.hasAttribute?.("aria-busy")) return false;
    if (dialog.open) dialog.close();
    dialog.removeAttribute("aria-busy");
    this.deleteDialogCancelButton.disabled = false;
    this.deleteDialogDeleteButton.disabled = false;
    const previousFocus = this.deleteProgressPreviousFocus;
    this.deleteProgressPreviousFocus = null;
    if (previousFocus) this.restoreDeleteDialogFocus({ previousFocus });
    return true;
  }

  handleFileExplorerRemovalShortcut(event) {
    if (event?.altKey || event?.repeat) return false;
    const isMac = (this.editor?.api?.platform || globalThis.window?.api?.platform) === "darwin";
    const backspaceDelete = isMac && event?.key === "Backspace" && event.metaKey && !event.ctrlKey;
    const deleteKey = event?.key === "Delete" && !event.ctrlKey && !event.metaKey;
    if (!backspaceDelete && !deleteKey) return false;
    const key = this.getTreeFocusPath(event);
    if (!key) return false;
    const index = this.visibleRowIndexByPath?.get(key);
    const focusedFile = Number.isInteger(index)
      ? this.visibleRows?.[index]?.file
      : this.visibleRowByPath?.get(event.target?.closest?.(".file-item")?.dataset?.path) || null;
    const selected = this.getNormalizedEntries(this.getSelectedEntries());
    const entries = selected.length > 1
      ? selected
      : selected.length === 1 ? selected : focusedFile ? [focusedFile] : [];
    const file = entries[0];
    if (!file) return false;
    event.preventDefault();
    event.stopPropagation?.();
    const action = event.shiftKey ? "permanent-delete" : "trash";
    if (entries.length > 1) void this.removeSelectedEntries(entries, action);
    else if (action === "permanent-delete") void this.permanentlyDelete(file);
    else void this.moveToTrash(file);
    return true;
  }

  finishDeleteConfirmation(result, { restoreFocus = true } = {}) {
    const session = this.deleteDialogSession;
    if (!session || session.result) return false;
    session.result = result;
    session.restoreFocus = restoreFocus;
    if (this.deleteDialog?.open) this.deleteDialog.close();
    else this.completeDeleteConfirmation();
    return true;
  }

  completeDeleteConfirmation() {
    const session = this.deleteDialogSession;
    if (!session || session.completed) return false;
    this.deleteDialogSession = null;
    session.completed = true;
    const result = session.result || {
      confirmed: false,
      dontAskAgain: false,
    };
    if (session.restoreFocus) this.restoreDeleteDialogFocus(session);
    session.resolve(result);
    return true;
  }

  restoreDeleteDialogFocus(session) {
    const generation = this.deleteDialogFocusGeneration =
      (this.deleteDialogFocusGeneration || 0) + 1;
    const schedule = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (callback) => setTimeout(callback, 0);
    schedule(() => {
      if (generation !== this.deleteDialogFocusGeneration || this.deleteDialog?.open)
        return;
      if (this.editor?.quickPanel?.isOpen?.()) return;
      const activeModal = [...(document.querySelectorAll?.(
        '[aria-modal="true"]:not(dialog), dialog[open]',
      ) || [])].some((modal) => {
        if (modal.open === true) return true;
        if (modal.hidden || modal.getAttribute?.("aria-hidden") === "true")
          return false;
        return !modal.closest?.('[hidden], [aria-hidden="true"]');
      });
      if (activeModal) return;

      const available = (element) => element?.isConnected &&
        !element.hidden &&
        !element.closest?.('[hidden], [aria-hidden="true"], dialog:not([open])');
      const focusTarget = available(session.previousFocus)
        ? session.previousFocus
        : available(this.projectHeader) ? this.projectHeader : null;
      const activeElement = document.activeElement;
      if (activeElement !== document.body &&
          activeElement !== session.previousFocus &&
          activeElement !== focusTarget &&
          !activeElement?.closest?.("dialog:not([open])")) return;
      focusTarget?.focus?.({ preventScroll: true });
    });
  }

  cancelDeleteConfirmation({ restoreFocus = true } = {}) {
    return this.finishDeleteConfirmation(
      { confirmed: false, dontAskAgain: false },
      { restoreFocus },
    );
  }

  invalidateDeleteContext({ restoreFocus = false } = {}) {
    this.deleteWorkspaceGeneration = (this.deleteWorkspaceGeneration || 0) + 1;
    this.cancelDeleteConfirmation({ restoreFocus });
  }

  destroyDeleteDialog() {
    const dialog = this.deleteDialog;
    if (!dialog) return;
    const session = this.deleteDialogSession;
    this.deleteDialogSession = null;
    if (session && !session.completed) {
      session.completed = true;
      session.resolve({ confirmed: false, dontAskAgain: false });
    }
    if (dialog.open) dialog.close();
    dialog.removeEventListener("cancel", this.onDeleteDialogCancel);
    dialog.removeEventListener("close", this.onDeleteDialogClose);
    dialog.removeEventListener("click", this.onDeleteDialogClick);
    this.deleteDialogCancelButton?.removeEventListener(
      "click",
      this.onDeleteDialogCancelClick,
    );
    this.deleteDialogDeleteButton?.removeEventListener(
      "click",
      this.onDeleteDialogDeleteClick,
    );
    dialog.remove();
    this.deleteDialog = null;
    this.deleteDialogTitle = null;
    this.deleteDialogSubtitle = null;
    this.deleteDialogMessage = null;
    this.deleteDialogItemIcon = null;
    this.deleteDialogItemName = null;
    this.deleteDialogCheckboxLabel = null;
    this.deleteDialogCheckbox = null;
    this.deleteDialogCancelButton = null;
    this.deleteDialogDeleteButton = null;
  }

  isDeleteRequestCurrent(rootPath, generation) {
    return !this.deleteExplorerDestroyed &&
      !this.workspaceSwitching &&
      generation === this.deleteWorkspaceGeneration &&
      NCEPath.equals(this.rootPath, rootPath);
  }

  async persistDeleteConfirmationChoice(settingKey, confirmation) {
    if (!confirmation?.dontAskAgain) return true;
    try {
      const saved = await SETTINGS_SET(settingKey, false);
      if (!saved)
        console.error(`[Settings] Could not save ${settingKey}.`);
      return saved;
    } catch (error) {
      console.error(`[Settings] Could not save ${settingKey}.`, error);
      return false;
    }
  }

  moveToTrash(file) {
    return this.runFileRemoval(file, "trash");
  }

  permanentlyDelete(file) {
    return this.runFileRemoval(file, "permanent-delete");
  }

  runFileRemoval(file, action) {
    if (
      !file ||
      !["file", "folder"].includes(file.type) ||
      typeof file.path !== "string" ||
      !file.path ||
      !this.rootPath ||
      this.workspaceSwitching ||
      this.deleteExplorerDestroyed ||
      NCEPath.equals(file.path, this.rootPath) ||
      !NCEPath.isInside(file.path, this.rootPath)
    ) return Promise.resolve(false);

    if (this.pendingDeleteOperation) {
      return NCEPath.equals(this.pendingDeleteOperation.path, file.path) &&
        this.pendingDeleteOperation.action === action
        ? this.pendingDeleteOperation.promise
        : Promise.resolve(false);
    }

    const rootPath = this.rootPath;
    const generation = this.deleteWorkspaceGeneration || 0;
    let promise;
    promise = this.performFileRemoval(file, action, rootPath, generation)
      .catch((error) => {
        console.error("Error deleting entry:", error);
        return false;
      })
      .finally(() => {
        if (this.pendingDeleteOperation?.promise === promise)
          this.pendingDeleteOperation = null;
      });
    this.pendingDeleteOperation = { path: file.path, action, promise };
    return promise;
  }

  removeSelectedEntries(entries = this.getOperationEntries(), action = "trash") {
    const normalized = this.getNormalizedEntries(entries);
    if (normalized.length === 0) return Promise.resolve(false);
    if (normalized.length === 1)
      return this.runFileRemoval(normalized[0], action);
    return this.runFileRemovalGroup(normalized, action);
  }

  runFileRemovalGroup(entries, action) {
    if (!this.rootPath || this.workspaceSwitching || this.deleteExplorerDestroyed ||
        !["trash", "permanent-delete"].includes(action)) return Promise.resolve(false);
    if (this.pendingDeleteOperation) return Promise.resolve(false);
    const rootPath = this.rootPath;
    const generation = this.deleteWorkspaceGeneration || 0;
    const key = entries.map((entry) => this.pathKey(entry.path)).join("\n");
    let promise;
    promise = this.performFileRemovalGroup(entries, action, rootPath, generation)
      .catch((error) => {
        console.error("Error deleting selected entries:", error);
        this.notifyUser(
          "error",
          "Removal failed",
          error?.message || "The selected items could not be removed.",
        );
        return false;
      })
      .finally(() => {
        if (this.pendingDeleteOperation?.promise === promise)
          this.pendingDeleteOperation = null;
      });
    this.pendingDeleteOperation = { path: key, action, promise };
    return promise;
  }

  async performFileRemovalGroup(entries, action, rootPath, generation) {
    if (!this.isDeleteRequestCurrent(rootPath, generation)) return false;
    const confirmTrash = action === "trash" &&
      SETTINGS_GET("files.confirmMoveToTrash") !== false;
    const confirmPermanent = action === "permanent-delete" &&
      (entries.some((entry) => entry.type === "folder") ||
        SETTINGS_GET("files.confirmPermanentDelete") !== false);
    const needsConfirmation = confirmTrash || confirmPermanent;
    if (needsConfirmation) {
      const confirmation = await this.showDeleteConfirmation(entries, { action });
      if (!this.isDeleteRequestCurrent(rootPath, generation) || !confirmation?.confirmed)
        return false;
      if (action === "trash") {
        const preferenceSaved = await this.persistDeleteConfirmationChoice(
          "files.confirmMoveToTrash",
          confirmation,
        );
        if (confirmation.dontAskAgain && !preferenceSaved) {
          this.notifyUser(
            "warning",
            "Confirmation preference not saved",
            "The preference could not be saved. No items were moved, and confirmations remain enabled.",
          );
          return false;
        }
      }
    }

    for (const entry of entries) {
      if (typeof this.editor.tabManager.prepareFilesForDeletion === "function" &&
          !(await this.editor.tabManager.prepareFilesForDeletion(entry.path))) return false;
      if (!this.isDeleteRequestCurrent(rootPath, generation)) return false;
    }

    entries.forEach((entry) => this.markLocalRemovalTarget(entry.path));
    if (needsConfirmation) this.showDeleteProgress(action);
    let result;
    try {
      result = await this.fileOperations.removeEntries(
        action,
        entries.map((entry) => entry.path),
      );
    } catch (error) {
      console.warn("Batch file removal IPC failed", { action, code: error?.code || "IPC_ERROR" });
      result = { success: false, results: [] };
    } finally {
      if (needsConfirmation) this.closeDeleteProgress();
    }

    const results = Array.isArray(result?.results) ? result.results : [];
    const successful = results.filter((item) => item.success && !item.noOp);
    const successfulPaths = new Set(successful.map((item) => this.pathKey(item.sourcePath)));
    const failures = results.filter((item) => !item.success);
    const failureCount = Math.max(failures.length, entries.length - results.length);
    for (const entry of entries) {
      if (!successfulPaths.has(this.pathKey(entry.path))) {
        this.clearLocalRemovalTarget(entry.path);
        continue;
      }
      this.editor.agent?.fileKnowledge?.invalidateFile?.(
        entry.path,
        null,
        "external_unlink",
      );
      this.editor.quickOpen?.invalidate?.(rootPath);
      this.editor.tabManager.markFileAsDeleted(entry.path);
      this.removePathsFromSelection(entry.path);
    }
    if (this.isDeleteRequestCurrent(rootPath, generation) && successful.length > 0) {
      await this.refreshFolders(successful.map((item) => NCEPath.dirname(item.sourcePath)));
    }
    if (failureCount > 0) {
      this.notifyUser(
        "warning",
        "Removal partially completed",
        `${successful.length} item${successful.length === 1 ? "" : "s"} removed; ${failureCount} could not be removed.`,
      );
    }
    return failureCount === 0 && successful.length === entries.length;
  }

  async performFileRemoval(file, action, rootPath, generation) {
    if (!this.isDeleteRequestCurrent(rootPath, generation)) return false;

    const confirmMove = action === "trash" &&
      SETTINGS_GET("files.confirmMoveToTrash") !== false;
    // Keep a confirmation for every folder while confirmation is enabled, and
    // always for folders when disabled because their contents may be recursive.
    const confirmPermanent = action === "permanent-delete" &&
      (file.type === "folder" ||
        SETTINGS_GET("files.confirmPermanentDelete") !== false);
    const needsConfirmation = confirmMove || confirmPermanent;
    if (needsConfirmation) {
      const confirmation = await this.showDeleteConfirmation(file, { action });
      if (!this.isDeleteRequestCurrent(rootPath, generation) ||
          !confirmation?.confirmed) return false;
      if (action === "trash") {
        const preferenceSaved = await this.persistDeleteConfirmationChoice(
          "files.confirmMoveToTrash",
          confirmation,
        );
        if (confirmation.dontAskAgain && !preferenceSaved) {
          const message = "The confirmation preference could not be saved. The item was not moved, and confirmations remain enabled.";
          this.notifyUser("warning", "Confirmation preference not saved", message, {
            fallbackMessage: message,
          });
          return false;
        }
      }
      if (!this.isDeleteRequestCurrent(rootPath, generation)) return false;
    }

    if (
      typeof this.editor.tabManager.prepareFilesForDeletion === "function" &&
      !(await this.editor.tabManager.prepareFilesForDeletion(file.path))
    ) return false;
    if (!this.isDeleteRequestCurrent(rootPath, generation)) return false;

    if (needsConfirmation) this.showDeleteProgress(action);
    let result;
    this.markLocalRemovalTarget(file.path);
    try {
      result = action === "trash"
        ? await this.fileOperations.moveToTrash(file.path)
        : await this.fileOperations.permanentlyDelete(file.path);
    } catch (error) {
      console.warn("File removal IPC failed", {
        action,
        code: error?.code || "IPC_ERROR",
      });
      result = {
        success: false,
        code: "OPERATION_FAILED",
        error: action === "trash"
          ? "The system could not move this item to the Trash."
          : "The item could not be permanently deleted.",
      };
    } finally {
      if (needsConfirmation) this.closeDeleteProgress();
    }
    if (!result?.success) {
      this.clearLocalRemovalTarget(file.path);
      if (result?.code === "SOURCE_NOT_FOUND") return false;
      const message = result?.error || (action === "trash"
        ? "Unable to move the item to the Trash."
        : "Unable to permanently delete the item.");
      this.notifyUser(
        "error",
        action === "trash" ? "Could not move item to Trash" : "Could not delete item",
        message,
        {
          fallbackMessage: message,
          actions: [{
            label: "Retry",
            action: () => {
              if (!this.deleteExplorerDestroyed)
                void this.runFileRemoval(file, action);
            },
          }],
        },
      );
      return false;
    }

    const removedPath = file.path;
    this.editor.quickOpen?.invalidate?.(rootPath);
    this.editor.tabManager.markFileAsDeleted(file.path);
    this.removePathsFromSelection(removedPath);
    if (this.isDeleteRequestCurrent(rootPath, generation))
      await this.refreshFolder(NCEPath.dirname(file.path));
    return true;
  }

  setClipboard(fileOrEntries, mode) {
    if (!["cut", "copy"].includes(mode)) return false;
    const sourceEntries = Array.isArray(fileOrEntries)
      ? fileOrEntries
      : fileOrEntries ? [fileOrEntries] : [];
    const entries = this.getNormalizedEntries(sourceEntries).map((entry) => ({
      path: entry.path,
      type: entry.type,
      name: entry.name || NCEPath.basename(entry.path),
    }));
    if (entries.length === 0) return false;
    this.clipboard = {
      ...entries[0],
      mode,
      entries,
    };
    this.updateMountedSelectionState();
    return true;
  }

  resolvePasteDestination(target) {
    if (!this.rootPath) return null;
    if (target && typeof target === "object" && target.path) {
      return target.type === "file" ? NCEPath.dirname(target.path) : target.path;
    }
    if (typeof target !== "string" || !target) return this.rootPath;
    const rowIndex = this.visibleRowIndexByPath?.get(this.pathKey(target));
    const entry = Number.isInteger(rowIndex) ? this.visibleRows?.[rowIndex]?.file : null;
    if (entry?.type === "file") return NCEPath.dirname(entry.path);
    return target;
  }

  joinPath(parentPath, name) {
    const separator = String(parentPath).includes("\\") ? "\\" : "/";
    return `${parentPath}${parentPath.endsWith(separator) ? "" : separator}${name}`;
  }

  markLocalRemovalTarget(removedPath) {
    clearTimeout(this.localRemovalTargets.get(removedPath));
    let timer;
    timer = setTimeout(() => {
      if (this.localRemovalTargets.get(removedPath) === timer)
        this.localRemovalTargets.delete(removedPath);
    }, 5000);
    timer?.unref?.();
    this.localRemovalTargets.set(removedPath, timer);
  }

  clearLocalRemovalTarget(removedPath) {
    const timer = this.localRemovalTargets.get(removedPath);
    if (!timer) return false;
    clearTimeout(timer);
    this.localRemovalTargets.delete(removedPath);
    return true;
  }

  async refreshFolders(paths) {
    const originals = new Map((paths || []).filter(Boolean).map((path) =>
      [NCEPath.comparisonKey(path), path],
    ));
    const unique = [...originals.values()];
    if (unique.some((path) => NCEPath.equals(path, this.rootPath))) {
      await this.loadFiles(this.getExpandedPaths(this.files));
      this.refresh();
      return;
    }
    await Promise.all(unique.map(async (dirPath) => {
      const folder = this.findFileByPath(this.files, dirPath);
      if (!folder || folder.type !== "folder") return;
      if (folder.expanded) folder.children = await this.loadFolderContent(dirPath);
      else this.staleFolderPaths.add(this.pathKey(dirPath));
    }));
    this.refresh();
  }

  async pasteEntry(target = null) {
    if (!this.clipboard || !this.rootPath || this.workspaceSwitching) return false;
    const destinationFolder = this.resolvePasteDestination(target);
    if (!destinationFolder || !NCEPath.isInside(destinationFolder, this.rootPath)) return false;
    const clipboardEntries = this.getNormalizedEntries(
      this.clipboard.entries || [this.clipboard],
    );
    if (clipboardEntries.length === 0) {
      this.clipboard = null;
      this.updateMountedSelectionState();
      return false;
    }
    for (const entry of clipboardEntries) {
      if (entry.type === "folder" && NCEPath.isInside(destinationFolder, entry.path)) {
        this.notifyUser("error", "Cannot paste folder", "You can't paste a folder into itself.", {
          fallbackMessage: "You can't paste a folder into itself.",
        });
        return false;
      }
    }
    const mode = this.clipboard.mode === "cut" ? "move" : "copy";
    return this.transferEntriesTo(clipboardEntries, destinationFolder, mode, {
      operationLabel: "Paste",
      consumeClipboard: mode === "move",
    });
  }

  async transferEntriesTo(entries, destinationFolder, mode, {
    operationLabel = "Transfer",
    consumeClipboard = false,
  } = {}) {
    const clipboardEntries = this.getNormalizedEntries(entries);
    if (!this.rootPath || this.workspaceSwitching ||
        !["copy", "move"].includes(mode) || clipboardEntries.length === 0 ||
        !destinationFolder || !NCEPath.isInside(destinationFolder, this.rootPath)) return false;
    const requests = [];
    for (const entry of clipboardEntries) {
      if (entry.type === "folder" && NCEPath.isInside(destinationFolder, entry.path))
        return false;
      if (mode === "move" && NCEPath.equals(NCEPath.dirname(entry.path), destinationFolder))
        return false;
      const request = {
        sourcePath: entry.path,
        destinationPath: this.joinPath(destinationFolder, entry.name || NCEPath.basename(entry.path)),
      };
      if (mode === "copy" && entry.type === "file") {
        const sourceFile = this.editor.tabManager.getFileByPath?.(entry.path);
        if (sourceFile?.isSaved === false) {
          if (sourceFile.loadingState?.status === "loading") {
            try { await this.editor.fileLoader.waitForFileLoaded(sourceFile); }
            catch {
              this.notifyUser("warning", "Working copy not ready", "The open working copy could not be copied safely.");
              return false;
            }
          }
          if (!sourceFile.isLoaded || sourceFile.loadError ||
              typeof sourceFile.serializeContent !== "function") {
            this.notifyUser("warning", "Working copy not ready", "The open working copy could not be copied safely.");
            return false;
          }
          request.workingCopy = sourceFile.serializeContent();
        }
      }
      requests.push(request);
    }

    const rootPath = this.rootPath;
    if (mode === "move")
      clipboardEntries.forEach((entry) => this.markLocalRemovalTarget(entry.path));
    try {
      const result = await this.fileOperations.transferEntries(mode, requests);
      const results = Array.isArray(result?.results) ? result.results : [];
      const successful = results.filter((item) => item.success && !item.noOp);
      const successfulBySource = new Map(successful.map((item) =>
        [this.pathKey(item.sourcePath), item],
      ));
      const failures = results.filter((item) => !item.success);
      const failureCount = Math.max(failures.length, requests.length - results.length);
      const skippedCount = failures.filter((item) => item.skipped).length;
      const canceledCount = failures.filter((item) => item.canceled).length;

      if (mode === "move") {
        for (const item of successful) {
          await this.editor.tabManager.updateFilePath(item.sourcePath, item.destinationPath);
          if (NCEPath.isInside(this.activeFilePath, item.sourcePath))
            this.activeFilePath = NCEPath.rebase(this.activeFilePath, item.sourcePath, item.destinationPath);
          this.rebaseSelectionPaths(item.sourcePath, item.destinationPath);
        }
        if (consumeClipboard && this.clipboard?.mode === "cut") {
          const currentEntries = this.clipboard.entries || [this.clipboard];
          const remaining = currentEntries.filter((entry) =>
            ![...successfulBySource.values()].some((item) =>
              this.pathKey(item.destinationPath) === this.pathKey(entry.path),
            ),
          );
          if (remaining.length === 0 && successful.length > 0) this.clipboard = null;
          else if (this.clipboard) {
            this.clipboard.entries = remaining;
            const first = this.clipboard.entries[0];
            if (first) Object.assign(this.clipboard, first);
          }
        }
        for (const entry of clipboardEntries) {
          if (!successfulBySource.has(this.pathKey(entry.path)))
            this.clearLocalRemovalTarget(entry.path);
        }
      }

      const refreshPaths = [];
      for (const item of successful) {
        refreshPaths.push(NCEPath.dirname(item.sourcePath), NCEPath.dirname(item.destinationPath));
      }
      if (this.rootPath === rootPath && refreshPaths.length > 0)
        await this.refreshFolders(refreshPaths);
      if (failureCount > 0) {
        const remainingFailureCount = Math.max(0, failureCount - skippedCount - canceledCount);
        const details = [
          skippedCount ? `${skippedCount} skipped` : "",
          canceledCount ? `${canceledCount} canceled` : "",
          remainingFailureCount ? `${remainingFailureCount} failed` : "",
        ].filter(Boolean).join(", ");
        const message = `${successful.length} item${successful.length === 1 ? "" : "s"} completed; ${details || `${failureCount} could not be transferred`}. Existing destinations were kept.`;
        this.notifyUser("warning", `${operationLabel} partially completed`, message);
      }
      this.updateMountedSelectionState();
      return failureCount === 0;
    } catch (error) {
      clipboardEntries.forEach((entry) => this.clearLocalRemovalTarget(entry.path));
      console.error(`${operationLabel} entries failed:`, error);
      this.notifyUser("error", `${operationLabel} failed`, error?.message || "The items could not be transferred.");
      return false;
    }
  }

  async duplicateEntry(file) {
    if (Array.isArray(file)) return this.duplicateEntries(file);
    try {
      const result = await this.fileOperations.duplicate(file.path);
      if (!result?.success) {
        const message = result?.error || "The item could not be duplicated.";
        this.notifyUser("error", "Duplicate failed", message, {
          fallbackMessage: message,
          actions: [{
            label: "Retry",
            action: () => { void this.duplicateEntry(file); },
          }],
        });
        return;
      }
      const parentPath = NCEPath.dirname(file.path);
      await this.refreshFolder(parentPath);
    } catch (error) {
      console.error("Error duplicating entry:", error);
      this.notifyUser(
        "error",
        "Duplicate failed",
        error?.message || "The item could not be duplicated.",
      );
    }
  }

  async duplicateEntries(entries = this.getSelectedEntries()) {
    const normalized = this.getNormalizedEntries(entries);
    if (normalized.length === 0) return false;
    if (normalized.length === 1) return this.duplicateEntry(normalized[0]);
    try {
      const result = await this.fileOperations.duplicateEntries(
        normalized.map((entry) => entry.path),
      );
      const results = Array.isArray(result?.results) ? result.results : [];
      const successful = results.filter((item) => item.success && item.path);
      const failures = results.filter((item) => !item.success);
      const failureCount = Math.max(failures.length, normalized.length - results.length);
      if (successful.length > 0 && this.rootPath) {
        await this.refreshFolders(successful.map((item) => NCEPath.dirname(item.path)));
        this.selectedPaths = new Set(successful.map((item) => this.pathKey(item.path)));
        const last = successful[successful.length - 1].path;
        this.selectionAnchorPath = this.pathKey(last);
        this.focusPath(last, { select: false });
      }
      if (failureCount > 0) {
        this.notifyUser(
          "warning",
          "Duplicate partially completed",
          `${successful.length} item${successful.length === 1 ? "" : "s"} duplicated; ${failureCount} could not be duplicated.`,
        );
      }
      return failureCount === 0;
    } catch (error) {
      console.error("Error duplicating entries:", error);
      this.notifyUser("error", "Duplicate failed", error?.message || "The items could not be duplicated.");
      return false;
    }
  }
}
FileExplorer.ROW_HEIGHT = 22;
