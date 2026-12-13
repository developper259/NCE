class FileOperations {
  async rename(oldPath, newPath) {
    return window.api.renameEntry(oldPath, newPath);
  }

  async moveToTrash(targetPath) {
    return window.api.moveToTrash(targetPath);
  }

  async permanentlyDelete(targetPath) {
    return window.api.permanentlyDelete(targetPath);
  }

  async createFile(dirPath, fileName, content = "", overwrite = false) {
    return window.api.createFile(dirPath, fileName, content, overwrite);
  }

  async createFolder(dirPath, folderName) {
    return window.api.createFolder(dirPath, folderName);
  }

  async copy(sourcePath, destPath) {
    return window.api.copyEntry(sourcePath, destPath);
  }

  async move(sourcePath, destPath) {
    return window.api.moveEntry(sourcePath, destPath);
  }

  async transferEntries(mode, entries) {
    return window.api.transferEntries(mode, entries);
  }

  async importExternalEntries(paths, destinationFolder) {
    return window.api.importDroppedEntries(paths, destinationFolder);
  }

  async removeEntries(action, paths) {
    return window.api.removeEntries(action, paths);
  }

  async duplicateEntries(paths) {
    return window.api.duplicateEntries(paths);
  }

  async duplicate(targetPath) {
    return window.api.duplicateEntry(targetPath);
  }

  async pathExists(targetPath) {
    return window.api.pathExists(targetPath);
  }

  async pathStatus(targetPath) {
    return window.api.pathStatus(targetPath);
  }

  revealInExplorer(targetPath) {
    return window.api.revealInExplorer(targetPath);
  }

  copyPathToClipboard(filePath, rootPath, relative) {
    return this.copyPathsToClipboard([filePath], rootPath, relative);
  }

  copyPathsToClipboard(filePaths, rootPath, relative) {
    const paths = (filePaths || []).filter((path) => typeof path === "string" && path);
    const values = relative && rootPath
      ? paths.map((filePath) => NCEPath.isInside(filePath, rootPath)
        ? NCEPath.normalize(filePath)
            .slice(NCEPath.normalize(rootPath).length)
            .replace(/^\/+/, "")
        : filePath)
      : paths;
    return navigator.clipboard.writeText(values.join("\n"));
  }
}
