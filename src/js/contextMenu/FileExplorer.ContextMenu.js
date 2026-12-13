function buildFileContextMenu(explorer) {
  return {
    open: {
      name: "Open",
      keys: "Enter",
      callback: (file) => explorer.openFile(file.path),
    },
    sep1: { type: "separator" },
    cut: {
      name: "Cut",
      keys: "Ctrl+X",
      callback: (file) => explorer.setClipboard(file, "cut"),
    },
    copy: {
      name: "Copy",
      keys: "Ctrl+C",
      callback: (file) => explorer.setClipboard(file, "copy"),
    },
    sep2: { type: "separator" },
    copyPath: {
      name: "Copy Path",
      callback: (file) =>
        explorer.fileOperations.copyPathToClipboard(
          file.path,
          explorer.rootPath,
          false,
        ),
    },
    copyRelativePath: {
      name: "Copy Relative Path",
      callback: (file) =>
        explorer.fileOperations.copyPathToClipboard(
          file.path,
          explorer.rootPath,
          true,
        ),
    },
    reveal: {
      name: "Reveal in File Explorer",
      callback: (file) => explorer.fileOperations.revealInExplorer(file.path),
    },
    sep3: { type: "separator" },
    duplicate: {
      name: "Duplicate",
      callback: (file) => explorer.duplicateEntry(file),
    },
    rename: {
      name: "Rename...",
      keys: "F2",
      callback: (file) => explorer.startRename(file),
    },
    moveToTrash: {
      name: "Move to Trash",
      keys: "Delete",
      callback: (file) => explorer.moveToTrash(file),
    },
    permanentlyDelete: {
      name: "Delete Permanently...",
      keys: "Shift+Delete",
      callback: (file) => explorer.permanentlyDelete(file),
    },
  };
}

function buildFolderContextMenu(explorer) {
  return {
    newFile: {
      name: "New File...",
      callback: (folder) => explorer.startCreateEntry(folder.path, "file"),
    },
    newFolder: {
      name: "New Folder...",
      callback: (folder) => explorer.startCreateEntry(folder.path, "folder"),
    },
    sep1: { type: "separator" },
    cut: {
      name: "Cut",
      keys: "Ctrl+X",
      callback: (folder) => explorer.setClipboard(folder, "cut"),
    },
    copy: {
      name: "Copy",
      keys: "Ctrl+C",
      callback: (folder) => explorer.setClipboard(folder, "copy"),
    },
    paste: {
      name: "Paste",
      keys: "Ctrl+V",
      callback: (folder) => explorer.pasteEntry(folder.path),
    },
    sep2: { type: "separator" },
    copyPath: {
      name: "Copy Path",
      callback: (folder) =>
        explorer.fileOperations.copyPathToClipboard(
          folder.path,
          explorer.rootPath,
          false,
        ),
    },
    copyRelativePath: {
      name: "Copy Relative Path",
      callback: (folder) =>
        explorer.fileOperations.copyPathToClipboard(
          folder.path,
          explorer.rootPath,
          true,
        ),
    },
    reveal: {
      name: "Reveal in File Explorer",
      callback: (folder) =>
        explorer.fileOperations.revealInExplorer(folder.path),
    },
    sep3: { type: "separator" },
    duplicate: {
      name: "Duplicate",
      callback: (folder) => explorer.duplicateEntry(folder),
    },
    rename: {
      name: "Rename...",
      keys: "F2",
      callback: (folder) => explorer.startRename(folder),
    },
    moveToTrash: {
      name: "Move to Trash",
      keys: "Delete",
      callback: (folder) => explorer.moveToTrash(folder),
    },
    permanentlyDelete: {
      name: "Delete Permanently...",
      keys: "Shift+Delete",
      callback: (folder) => explorer.permanentlyDelete(folder),
    },
  };
}

function buildBackgroundContextMenu(explorer) {
  return {
    newFile: {
      name: "New File...",
      callback: () => explorer.startCreateEntry(explorer.rootPath, "file"),
    },
    newFolder: {
      name: "New Folder...",
      callback: () => explorer.startCreateEntry(explorer.rootPath, "folder"),
    },
    sep1: { type: "separator" },
    paste: {
      name: "Paste",
      keys: "Ctrl+V",
      callback: () => explorer.pasteEntry(explorer.rootPath),
    },
    sep2: { type: "separator" },
    reveal: {
      name: "Reveal in File Explorer",
      callback: () =>
        explorer.fileOperations.revealInExplorer(explorer.rootPath),
    },
  };
}

function buildProjectContextMenu(explorer) {
  return {
    closeProject: {
      name: "Close Project",
      callback: () => explorer.closeProject(),
    },
    sep1: { type: "separator" },
    newFile: {
      name: "New File...",
      callback: () => explorer.startCreateEntry(explorer.rootPath, "file"),
    },
    newFolder: {
      name: "New Folder...",
      callback: () => explorer.startCreateEntry(explorer.rootPath, "folder"),
    },
    sep2: { type: "separator" },
    paste: {
      name: "Paste",
      keys: "Ctrl+V",
      callback: () => explorer.pasteEntry(explorer.rootPath),
    },
    sep3: { type: "separator" },
    copyPath: {
      name: "Copy Path",
      callback: () =>
        explorer.fileOperations.copyPathToClipboard(
          explorer.rootPath,
          explorer.rootPath,
          false,
        ),
    },
    reveal: {
      name: "Reveal in File Explorer",
      callback: () =>
        explorer.fileOperations.revealInExplorer(explorer.rootPath),
    },
  };
}

function buildSelectionContextMenu(explorer) {
  const isFilesOnly = (entries) => Array.isArray(entries) && entries.length > 0 &&
    entries.every((entry) => entry?.type === "file");
  return {
    openSelected: {
      name: "Open Selected Files",
      enabled: isFilesOnly,
      callback: (entries) => explorer.openSelectedFiles(entries),
    },
    sep1: { type: "separator" },
    cut: {
      name: "Cut",
      keys: "Ctrl+X",
      callback: (entries) => explorer.setClipboard(entries, "cut"),
    },
    copy: {
      name: "Copy",
      keys: "Ctrl+C",
      callback: (entries) => explorer.setClipboard(entries, "copy"),
    },
    duplicate: {
      name: "Duplicate",
      callback: (entries) => explorer.duplicateEntries(entries),
    },
    sep2: { type: "separator" },
    copyPaths: {
      name: "Copy Paths",
      callback: (entries) => explorer.copySelectedPaths(false, entries),
    },
    copyRelativePaths: {
      name: "Copy Relative Paths",
      callback: (entries) => explorer.copySelectedPaths(true, entries),
    },
    sep3: { type: "separator" },
    moveToTrash: {
      name: "Move to Trash",
      keys: "Delete",
      callback: (entries) => explorer.removeSelectedEntries(entries, "trash"),
    },
    permanentlyDelete: {
      name: "Delete Permanently...",
      keys: "Shift+Delete",
      callback: (entries) => explorer.removeSelectedEntries(entries, "permanent-delete"),
    },
  };
}
