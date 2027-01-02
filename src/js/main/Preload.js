const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("api", {
  platform: process.platform,
  agentFileOperation: (root, operation, args) =>
    ipcRenderer.invoke("Agent:fileOperation", root, operation, args),
  quit: () => ipcRenderer.invoke("App:quit"),
  closeWindow: () => ipcRenderer.invoke("App:closeWindow"),
  appCommand: (command) => ipcRenderer.invoke("App:command", command),
  focusWorkspaceWindow: (folderPath) =>
    ipcRenderer.invoke("Window:focusWorkspace", folderPath),
  openWorkspaceInNewWindow: (folderPath) =>
    ipcRenderer.invoke("Window:openWorkspaceInNewWindow", folderPath),
  readClipboardText: () => ipcRenderer.invoke("Clipboard:readText"),
  writeClipboardText: (text) => ipcRenderer.invoke("Clipboard:writeText", text),
  setMenuShortcutsIgnored: (ignored) =>
    ipcRenderer.invoke("App:setIgnoreMenuShortcuts", ignored === true),
  setMenuContext: (context) => ipcRenderer.invoke("App:setMenuContext", context),
  setAutoSaveState: (enabled) =>
    ipcRenderer.invoke("App:setAutoSaveState", enabled === true),
  getSettings: () => ipcRenderer.invoke("Settings:getAll"),
  getSetting: (key) => ipcRenderer.invoke("Settings:get", key),
  getSettingsPath: () => ipcRenderer.invoke("Settings:getPath"),
  setSetting: (key, value) => ipcRenderer.invoke("Settings:set", key, value),
  getTerminalWorkspaceScope: () => ipcRenderer.invoke("Terminal:getWorkspaceScope"),
  createTerminalSession: (size, workspaceKey) =>
    ipcRenderer.invoke("Terminal:create", { ...size, workspaceKey }),
  writeTerminalSession: (sessionId, workspaceKey, data) =>
    ipcRenderer.invoke("Terminal:write", sessionId, workspaceKey, data),
  resizeTerminalSession: (sessionId, workspaceKey, cols, rows) =>
    ipcRenderer.invoke("Terminal:resize", sessionId, workspaceKey, cols, rows),
  acknowledgeTerminalOutput: (sessionId, workspaceKey, sequence) =>
    ipcRenderer.invoke("Terminal:ack", sessionId, workspaceKey, sequence),
  closeTerminalSession: (sessionId, workspaceKey) =>
    ipcRenderer.invoke("Terminal:close", sessionId, workspaceKey),
  openTerminalExternalLink: (url) =>
    ipcRenderer.invoke("Terminal:openExternalLink", url),
  onTerminalOutput: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("Terminal:output", listener);
    return () => ipcRenderer.removeListener("Terminal:output", listener);
  },
  onTerminalExit: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("Terminal:exit", listener);
    return () => ipcRenderer.removeListener("Terminal:exit", listener);
  },
  onTerminalError: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("Terminal:error", listener);
    return () => ipcRenderer.removeListener("Terminal:error", listener);
  },
  git: {
    isAvailable: () => ipcRenderer.invoke("Git:isAvailable"),
    getVersion: () => ipcRenderer.invoke("Git:version"),
    init: () => ipcRenderer.invoke("Git:init"),
    getRepository: () => ipcRenderer.invoke("Git:repository"),
    isRepository: () => ipcRenderer.invoke("Git:isRepository"),
    getRepositoryRoot: () => ipcRenderer.invoke("Git:repositoryRoot"),
    getStatus: () => ipcRenderer.invoke("Git:status"),
    getDiff: (filePath, options) =>
      ipcRenderer.invoke("Git:diff", filePath, options),
    getFileVersions: (filePath, options) =>
      ipcRenderer.invoke("Git:fileVersions", filePath, options),
    getDiffSummary: (options) => ipcRenderer.invoke("Git:diffSummary", options),
    stageFile: (filePath) => ipcRenderer.invoke("Git:stage", filePath),
    stageAll: () => ipcRenderer.invoke("Git:stageAll"),
    unstageFile: (filePath) => ipcRenderer.invoke("Git:unstage", filePath),
    unstageAll: () => ipcRenderer.invoke("Git:unstageAll"),
    commit: (message) => ipcRenderer.invoke("Git:commit", message),
    discardChanges: (entries) => ipcRenderer.invoke("Git:discardChanges", entries),
    abortOperation: (operation) => ipcRenderer.invoke("Git:abortOperation", operation),
    getBranches: () => ipcRenderer.invoke("Git:branches"),
    getCurrentBranch: () => ipcRenderer.invoke("Git:currentBranch"),
    switchBranch: (name) => ipcRenderer.invoke("Git:switchBranch", name),
    createBranch: (name) => ipcRenderer.invoke("Git:createBranch", name),
    getLog: (options) => ipcRenderer.invoke("Git:log", options),
    getCommitDetail: (hash) => ipcRenderer.invoke("Git:commitDetail", hash),
    getCommitFileVersions: (hash, filePath, options) =>
      ipcRenderer.invoke("Git:commitFileVersions", hash, filePath, options),
    compareCommits: (base, target) =>
      ipcRenderer.invoke("Git:compareCommits", base, target),
    getRemotes: () => ipcRenderer.invoke("Git:remotes"),
    addRemote: (name, url) => ipcRenderer.invoke("Git:addRemote", name, url),
    setRemoteUrl: (name, url, options) =>
      ipcRenderer.invoke("Git:setRemoteUrl", name, url, options),
    removeRemote: (name) => ipcRenderer.invoke("Git:removeRemote", name),
    fetch: (options) => ipcRenderer.invoke("Git:fetch", options),
    pull: (options) => ipcRenderer.invoke("Git:pull", options),
    push: (options) => ipcRenderer.invoke("Git:push", options),
    clone: (options) => ipcRenderer.invoke("Git:clone", options),
    cancelNetworkOperation: () => ipcRenderer.invoke("Git:cancelNetworkOperation"),
    onNetworkProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Git:networkProgress", listener);
      return () => ipcRenderer.removeListener("Git:networkProgress", listener);
    },
  },
  installer: {
    install: (packageId) =>
      ipcRenderer.invoke("Installer:install", { packageId }),
    cancel: (packageId) => ipcRenderer.invoke("Installer:cancel", { packageId }),
    getInstallation: (packageId) =>
      ipcRenderer.invoke("Installer:installation", { packageId }),
    uninstall: (packageId) =>
      ipcRenderer.invoke("Installer:uninstall", { packageId }),
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Installer:progress", listener);
      return () => ipcRenderer.removeListener("Installer:progress", listener);
    },
  },
  versionManager: {
    getState: () => ipcRenderer.invoke("VersionManager:state"),
    refresh: () => ipcRenderer.invoke("VersionManager:refresh"),
    removalCheck: (packageId) =>
      ipcRenderer.invoke("VersionManager:removal-check", { packageId }),
    install: (packageId) =>
      ipcRenderer.invoke("VersionManager:install", { packageId }),
    uninstall: (installationId) =>
      ipcRenderer.invoke("VersionManager:uninstall", { installationId }),
    verify: (installationId) =>
      ipcRenderer.invoke("VersionManager:verify", { installationId }),
    cancel: (packageId) =>
      ipcRenderer.invoke("VersionManager:cancel", { packageId }),
    languages: () => ipcRenderer.invoke("VersionManager:languages"),
    languageView: (languageId, selected) =>
      ipcRenderer.invoke("VersionManager:language-view", { languageId, selected }),
    applyComponents: (languageId, selected) =>
      ipcRenderer.invoke("VersionManager:apply-components", { languageId, selected }),
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("VersionManager:event", listener);
      return () => ipcRenderer.removeListener("VersionManager:event", listener);
    },
  },
  lsp: {
    getStatus: () => ipcRenderer.invoke("Lsp:status"),
    openDocument: (payload) => ipcRenderer.invoke("Lsp:openDocument", payload),
    changeDocument: (payload) => ipcRenderer.invoke("Lsp:changeDocument", payload),
    saveDocument: (payload) => ipcRenderer.invoke("Lsp:saveDocument", payload),
    closeDocument: (payload) => ipcRenderer.invoke("Lsp:closeDocument", payload),
    completion: (payload) => ipcRenderer.invoke("Lsp:completion", payload),
    resolveCompletion: (payload) => ipcRenderer.invoke("Lsp:resolveCompletion", payload),
    hover: (payload) => ipcRenderer.invoke("Lsp:hover", payload),
    definition: (payload) => ipcRenderer.invoke("Lsp:definition", payload),
    declaration: (payload) => ipcRenderer.invoke("Lsp:declaration", payload),
    implementation: (payload) => ipcRenderer.invoke("Lsp:implementation", payload),
    typeDefinition: (payload) => ipcRenderer.invoke("Lsp:typeDefinition", payload),
    references: (payload) => ipcRenderer.invoke("Lsp:references", payload),
    prepareRename: (payload) => ipcRenderer.invoke("Lsp:prepareRename", payload),
    rename: (payload) => ipcRenderer.invoke("Lsp:rename", payload),
    codeActions: (payload) => ipcRenderer.invoke("Lsp:codeActions", payload),
    resolveCodeAction: (payload) => ipcRenderer.invoke("Lsp:resolveCodeAction", payload),
    executeCodeAction: (payload) => ipcRenderer.invoke("Lsp:executeCodeAction", payload),
    format: (payload) => ipcRenderer.invoke("Lsp:format", payload),
    documentSymbols: (payload) => ipcRenderer.invoke("Lsp:documentSymbols", payload),
    foldingRanges: (payload) => ipcRenderer.invoke("Lsp:foldingRanges", payload),
    workspaceSymbols: (payload) => ipcRenderer.invoke("Lsp:workspaceSymbols", payload),
    signatureHelp: (payload) => ipcRenderer.invoke("Lsp:signatureHelp", payload),
    documentHighlight: (payload) => ipcRenderer.invoke("Lsp:documentHighlight", payload),
    inlayHints: (payload) => ipcRenderer.invoke("Lsp:inlayHints", payload),
    restartServer: (payload) => ipcRenderer.invoke("Lsp:restartServer", payload),
    applyEditResult: (payload) => ipcRenderer.invoke("Lsp:applyEditResult", payload),
    onDiagnostics: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:diagnostics", listener);
      return () => ipcRenderer.removeListener("Lsp:diagnostics", listener);
    },
    onStatus: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:status", listener);
      return () => ipcRenderer.removeListener("Lsp:status", listener);
    },
    onReset: (callback) => {
      const listener = () => callback();
      ipcRenderer.on("Lsp:reset", listener);
      return () => ipcRenderer.removeListener("Lsp:reset", listener);
    },
    onApplyEditRequest: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:applyEditRequest", listener);
      return () => ipcRenderer.removeListener("Lsp:applyEditRequest", listener);
    },
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:progress", listener);
      return () => ipcRenderer.removeListener("Lsp:progress", listener);
    },
    onMessage: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:message", listener);
      return () => ipcRenderer.removeListener("Lsp:message", listener);
    },
    onShowDocument: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("Lsp:showDocument", listener);
      return () => ipcRenderer.removeListener("Lsp:showDocument", listener);
    },
  },
  getRecentFolders: () => ipcRenderer.invoke("RecentFolders:getAll"),
  addRecentFolder: (folderPath) =>
    ipcRenderer.invoke("RecentFolders:add", folderPath),
  removeRecentFolder: (folderPath) =>
    ipcRenderer.invoke("RecentFolders:remove", folderPath),
  clearRecentFolders: () => ipcRenderer.invoke("RecentFolders:clear"),
  onAutoSaveToggleRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("auto-save-toggle-requested", listener);
    return () =>
      ipcRenderer.removeListener("auto-save-toggle-requested", listener);
  },
  onOpenSettingsRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("open-settings-requested", listener);
    return () =>
      ipcRenderer.removeListener("open-settings-requested", listener);
  },
  onKeybindingActionRequested: (callback) => {
    const listener = (_event, action, modifiers) =>
      callback(action, modifiers || {});
    ipcRenderer.on("keybinding-action-requested", listener);
    return () =>
      ipcRenderer.removeListener("keybinding-action-requested", listener);
  },
  onOpenRecentFolderRequested: (callback) => {
    const listener = (_event, folderPath) => callback(folderPath);
    ipcRenderer.on("open-recent-folder-requested", listener);
    return () =>
      ipcRenderer.removeListener("open-recent-folder-requested", listener);
  },
  onRecentFoldersChanged: (callback) => {
    const listener = (_event, folders) => callback(folders);
    ipcRenderer.on("recent-folders-changed", listener);
    return () => ipcRenderer.removeListener("recent-folders-changed", listener);
  },
  onWindowActivityChanged: (callback) => {
    const listener = (_event, active) => callback(active === true);
    ipcRenderer.on("Window:activity", listener);
    return () => ipcRenderer.removeListener("Window:activity", listener);
  },
  onSettingsChanged: (callback) => {
    const listener = (_event, settings) => callback(settings);
    ipcRenderer.on("settings-changed", listener);
    return () => ipcRenderer.removeListener("settings-changed", listener);
  },
  approveQuit: (options) => ipcRenderer.invoke("App:approveQuit", options),
  cancelQuit: (requestId) => ipcRenderer.invoke("App:cancelQuit", requestId),
  restoreAfterCancelledQuit: (requestId) =>
    ipcRenderer.invoke("App:restoreAfterCancelledQuit", requestId),
  failedToRestoreAfterCancelledQuit: (requestId) =>
    ipcRenderer.invoke("App:failedToRestoreAfterCancelledQuit", requestId),
  rendererReady: () => ipcRenderer.invoke("App:rendererReady"),
  getPathForDroppedFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  openDroppedFiles: (paths) => ipcRenderer.invoke("ExternalOpen:drop", paths),
  openDroppedFilesOnly: (paths) => ipcRenderer.invoke("ExternalOpen:filesOnly", paths),
  importDroppedEntries: (paths, destinationFolder) =>
    ipcRenderer.invoke("ExternalOpen:import", paths, destinationFolder),
  acknowledgeExternalOpen: (requestId, attempt, result) =>
    ipcRenderer.invoke("ExternalOpen:ack", requestId, attempt, result),
  reportExternalOpenProgress: (requestId, attempt) =>
    ipcRenderer.invoke("ExternalOpen:progress", requestId, attempt),
  onExternalFilesRequested: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("ExternalOpen:files", listener);
    return () => ipcRenderer.removeListener("ExternalOpen:files", listener);
  },
  onExternalOpenResult: (callback) => {
    const listener = (_event, result) => callback(result);
    ipcRenderer.on("ExternalOpen:result", listener);
    return () => ipcRenderer.removeListener("ExternalOpen:result", listener);
  },
  getNshEndpoint: () => ipcRenderer.invoke("NSH:getEndpoint"),
  getAgentConversationStorageStatus: () =>
    ipcRenderer.invoke("AgentConversations:status"),
  loadAgentConversations: () => ipcRenderer.invoke("AgentConversations:load"),
  listAgentConversations: () => ipcRenderer.invoke("AgentConversations:list"),
  loadAgentConversation: (sessionId) =>
    ipcRenderer.invoke("AgentConversations:loadOne", sessionId),
  saveAgentConversation: (snapshot) =>
    ipcRenderer.invoke("AgentConversations:save", snapshot),
  renameAgentConversation: (sessionId, title) =>
    ipcRenderer.invoke("AgentConversations:rename", sessionId, title),
  deleteAgentConversation: (sessionId, nextActiveId) =>
    ipcRenderer.invoke("AgentConversations:delete", sessionId, nextActiveId),
  confirmDeleteAgentConversation: (sessionId, title, running) =>
    ipcRenderer.invoke("AgentConversations:confirmDelete", sessionId, title, running),
  setActiveAgentConversation: (sessionId) =>
    ipcRenderer.invoke("AgentConversations:setActive", sessionId),
  flushAgentConversations: () => ipcRenderer.invoke("AgentConversations:flush"),
  runAgentProcess: (request) => ipcRenderer.invoke("Agent:runProcess", request),
  cancelAgentProcess: (requestId) =>
    ipcRenderer.invoke("Agent:cancelProcess", requestId),
  resolveAgentRuntime: (request) =>
    ipcRenderer.invoke("Agent:resolveRuntime", request),

  // Run: execute one file. The renderer sends a path and a strategy, never a
  // command line; the main process derives and validates everything else.
  onProjectTasksChanged: (callback) => {
    const listener = (_event, root) => callback(root);
    ipcRenderer.on("Tasks:changed", listener);
    return () => ipcRenderer.removeListener("Tasks:changed", listener);
  },
  listFileBuildStrategies: () => ipcRenderer.invoke("Tasks:capabilities"),
  listRunConfigurations: (request) => ipcRenderer.invoke("Tasks:list", request),
  updateRunConfigurations: (request) => ipcRenderer.invoke("Tasks:update", request),
  pickRunWorkingDirectory: (request) => ipcRenderer.invoke("Tasks:pickWorkingDirectory", request),
  startConfiguredTask: (request) => ipcRenderer.invoke("Tasks:start", request),
  startConfiguredTaskTerminal: (request, size, key) =>
    ipcRenderer.invoke("Tasks:startTerminal", request, size, key),
  startRun: (request) => ipcRenderer.invoke("Run:start", request),
  parseRunArguments: (text) => ipcRenderer.invoke("Run:parseArguments", text),
  stopRun: (runId) => ipcRenderer.invoke("Run:stop", runId),
  resolveRun: (request) => ipcRenderer.invoke("Run:resolve", request),
  listRuns: () => ipcRenderer.invoke("Run:list"),
  startTerminalRun: (request, size, workspaceKey) =>
    ipcRenderer.invoke("Run:startTerminal", request, size, workspaceKey),
  onRunEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("Run:event", listener);
    return () => ipcRenderer.removeListener("Run:event", listener);
  },
  respondAgentApproval: (payload) =>
    ipcRenderer.invoke("Agent:respondApproval", payload),
  cancelAgentApproval: (approvalId) =>
    ipcRenderer.invoke("Agent:cancelApproval", approvalId),
  onAgentApprovalRequested: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("Agent:approvalRequested", listener);
    return () =>
      ipcRenderer.removeListener("Agent:approvalRequested", listener);
  },

  selectFile: () => ipcRenderer.invoke("FileManager:selectFile"),

  selectFiles: () => ipcRenderer.invoke("FileManager:selectFiles"),

  selectNewFile: (name) =>
    ipcRenderer.invoke("FileManager:selectNewFile", name),

  getFileContent: (file) =>
    ipcRenderer.invoke("FileManager:getFileContent", file),

  readFileForMerge: (path) =>
    ipcRenderer.invoke("FileManager:readFileForMerge", path),

  saveFile: (path, content, expectedFingerprint) =>
    ipcRenderer.invoke("FileManager:saveFile", path, content, expectedFingerprint),

  saveRecoverySnapshot: (workspaceRoot, snapshot) =>
    ipcRenderer.invoke("FileManager:saveRecoverySnapshot", workspaceRoot, snapshot),
  listRecoverySnapshots: (workspaceRoot) =>
    ipcRenderer.invoke("FileManager:listRecoverySnapshots", workspaceRoot),
  readRecoverySnapshot: (workspaceRoot, id) =>
    ipcRenderer.invoke("FileManager:readRecoverySnapshot", workspaceRoot, id),
  deleteRecoverySnapshot: (workspaceRoot, id) =>
    ipcRenderer.invoke("FileManager:deleteRecoverySnapshot", workspaceRoot, id),
  markRecoverySnapshotCommitted: (workspaceRoot, id, editVersion, diskFingerprint) =>
    ipcRenderer.invoke(
      "FileManager:markRecoverySnapshotCommitted",
      workspaceRoot,
      id,
      editVersion,
      diskFingerprint,
    ),
  confirmUnsavedChanges: (fileId, fileName) =>
    ipcRenderer.invoke("FileManager:confirmUnsavedChanges", fileId, fileName),

  getFolderContent: (dirPath) =>
    ipcRenderer.invoke("FileManager:getFolderContent", dirPath),

  selectFolder: () => ipcRenderer.invoke("FileManager:selectFolder"),

  initializeFile: (filePath) =>
    ipcRenderer.invoke("FileManager:initializeFile", filePath),

  readImageFile: (filePath, context) =>
    ipcRenderer.invoke("FileManager:readImageFile", filePath, context),

  getFileChunk: (filePath, startLine, lineCount) =>
    ipcRenderer.invoke(
      "FileManager:getFileChunk",
      filePath,
      startLine,
      lineCount,
    ),
  releaseFile: (filePath) =>
    ipcRenderer.invoke("FileManager:releaseFile", filePath),

  saveEditorState: (stateString) =>
    ipcRenderer.invoke("FileManager:saveState", stateString),

  loadEditorState: () => ipcRenderer.invoke("FileManager:loadState"),

  saveWorkspaceState: (workspaceRoot, state) =>
    ipcRenderer.invoke("FileManager:saveWorkspaceState", workspaceRoot, state),

  loadWorkspaceState: (workspaceRoot) =>
    ipcRenderer.invoke("FileManager:loadWorkspaceState", workspaceRoot),

  resolveWorkspaceStatePath: (workspaceRoot, relativePath) =>
    ipcRenderer.invoke(
      "FileManager:resolveWorkspaceStatePath",
      workspaceRoot,
      relativePath,
    ),

  hasAgentApiKey: (providerId) =>
    ipcRenderer.invoke("FileManager:hasAgentApiKey", providerId),

  setAgentApiKey: (providerId, apiKey) =>
    ipcRenderer.invoke("FileManager:setAgentApiKey", providerId, apiKey),
  aiChat: (request) => ipcRenderer.invoke("Agent:aiChat", request),
  cancelAgentModelRequest: (requestId) =>
    ipcRenderer.invoke("Agent:cancelModelRequest", requestId),

  startWatching: (projectPath) =>
    ipcRenderer.invoke("Watcher:startWatching", projectPath),

  stopWatching: () => ipcRenderer.invoke("Watcher:stopWatching"),

  openContextMenu: (actions, position) =>
    ipcRenderer.invoke("ContextMenu:show", actions, position),
  setNativeThemeSource: (source, resolvedTheme) =>
    ipcRenderer.invoke("Theme:setNativeSource", source, resolvedTheme),
  setModalScrim: (owner, active) =>
    ipcRenderer.invoke("Theme:setModalScrim", owner, active === true),

  renameEntry: (oldPath, newPath) =>
    ipcRenderer.invoke("FileManager:rename", oldPath, newPath),

  moveToTrash: (targetPath) =>
    ipcRenderer.invoke("FileManager:moveToTrash", targetPath),

  permanentlyDelete: (targetPath) =>
    ipcRenderer.invoke("FileManager:permanentlyDelete", targetPath),

  removeEntries: (action, paths) =>
    ipcRenderer.invoke("FileManager:removeEntries", action, paths),

  createFile: (dirPath, fileName, content = "", overwrite = false) =>
    ipcRenderer.invoke(
      "FileManager:createFile",
      dirPath,
      fileName,
      content,
      overwrite,
    ),

  createFolder: (dirPath, folderName) =>
    ipcRenderer.invoke("FileManager:createFolder", dirPath, folderName),

  copyEntry: (sourcePath, destPath) =>
    ipcRenderer.invoke("FileManager:copy", sourcePath, destPath),

  moveEntry: (sourcePath, destPath) =>
    ipcRenderer.invoke("FileManager:move", sourcePath, destPath),

  transferEntries: (mode, entries) =>
    ipcRenderer.invoke("FileManager:transferEntries", mode, entries),

  duplicateEntry: (targetPath) =>
    ipcRenderer.invoke("FileManager:duplicate", targetPath),

  duplicateEntries: (paths) =>
    ipcRenderer.invoke("FileManager:duplicateEntries", paths),

  revealInExplorer: (targetPath) =>
    ipcRenderer.invoke("FileManager:revealInExplorer", targetPath),

  pathExists: (targetPath) =>
    ipcRenderer.invoke("FileManager:pathExists", targetPath),

  pathStatus: (targetPath) =>
    ipcRenderer.invoke("FileManager:pathStatus", targetPath),

  searchInFiles: (rootPath, query, options = {}) =>
    ipcRenderer.invoke("WorkspaceSearch:search", rootPath, query, options),
  startWorkspaceSearch: (rootPath, query, options = {}) =>
    ipcRenderer.invoke("WorkspaceSearch:startStream", rootPath, query, options),
  onWorkspaceSearchEvent: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("WorkspaceSearch:streamEvent", listener);
    return () => ipcRenderer.removeListener("WorkspaceSearch:streamEvent", listener);
  },

  replaceInFiles: (rootPath, query, replacement, options = {}) =>
    ipcRenderer.invoke(
      "WorkspaceSearch:replace",
      rootPath,
      query,
      replacement,
      options,
    ),

  cancelSearch: (requestId) =>
    ipcRenderer.invoke("WorkspaceSearch:cancel", requestId),

  getProjectMap: (rootPath, targetPath, options = {}) =>
    ipcRenderer.invoke(
      "WorkspaceSearch:projectMap",
      rootPath,
      targetPath,
      options,
    ),

  listProjectFiles: (rootPath, options = {}) =>
    ipcRenderer.invoke("WorkspaceSearch:projectFiles", rootPath, options),

  getWorkspaceIndexStats: (rootPath) =>
    ipcRenderer.invoke("WorkspaceSearch:indexStats", rootPath),
  onWorkspaceIndexStats: (callback) => {
    const listener = (_event, stats) => callback(stats);
    ipcRenderer.on("workspace-index-stats", listener);
    return () => ipcRenderer.removeListener("workspace-index-stats", listener);
  },

  onSaveRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("Request:saveState", listener);
    return () => ipcRenderer.removeListener("Request:saveState", listener);
  },
  onCommitCloseRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("Request:commitClose", listener);
    return () => ipcRenderer.removeListener("Request:commitClose", listener);
  },
  onRollbackCloseRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on("Request:rollbackClose", listener);
    return () => ipcRenderer.removeListener("Request:rollbackClose", listener);
  },

  onLoadState: (callback) =>
    ipcRenderer.on("Request:loadState", (_event, state) => callback(state)),

  onFileSystemChange: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("file-system-change", listener);
    return () => ipcRenderer.removeListener("file-system-change", listener);
  },

  onContextMenuTriggered: (callback) =>
    ipcRenderer.on("ContextMenu:triggered", (_event, actionName) =>
      callback(actionName),
    ),
});
