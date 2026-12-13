const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const root = path.resolve(__dirname, "..");

const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");

function loadFileExplorer(windowApi = {}, confirmImpl = () => true, runtime = {}) {
  return loadGlobal("src/js/sidebar/FileExplorer.Sidebar.js", "FileExplorer", {
    Sidebar: class {},
    FileOperations: class {},
    NCEPath,
    Events: { ON_OPEN_PROJECT: "open", ON_CLOSE_PROJECT: "close" },
    window: { api: windowApi },
    alert() {},
    confirm: confirmImpl,
    requestAnimationFrame(callback) {
      callback();
    },
    document: {
      createElement() {
        return {};
      },
    },
    buildFileContextMenu() {},
    buildFolderContextMenu() {},
    buildBackgroundContextMenu() {},
    buildProjectContextMenu() {},
    ...runtime,
  });
}

class TestElement {
  constructor(document, tagName = "div") {
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.parentElement = null;
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.open = false;
    this.isConnected = false;
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      child.isConnected = this.isConnected;
      this.children.push(child);
    }
  }

  appendChild(child) {
    this.append(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  addEventListener(type, callback) {
    if (typeof callback !== "function") return;
    const callbacks = this.listeners.get(type) || new Set();
    callbacks.add(callback);
    this.listeners.set(type, callbacks);
  }

  removeEventListener(type, callback) {
    this.listeners.get(type)?.delete(callback);
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...extra,
    };
    for (const callback of this.listeners.get(type) || []) callback(event);
    return event;
  }

  click() {
    if (!this.disabled) this.dispatch("click");
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  showModal() {
    if (!this.isConnected || this.open) throw new Error("Dialog cannot open");
    this.open = true;
  }

  close() {
    this.open = false;
    this.dispatch("close");
  }

  remove() {
    this.parentElement?.children.splice(
      this.parentElement.children.indexOf(this),
      1,
    );
    this.isConnected = false;
    this.parentElement = null;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (selector === "[hidden]" && node.hidden) return node;
      if (selector === '[aria-hidden="true"]' && node.getAttribute("aria-hidden") === "true") return node;
      if (selector === "dialog:not([open])" && node.tagName === "DIALOG" && !node.open) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelector(selector) {
    const matches = (node) => selector.startsWith("#")
      ? node.id === selector.slice(1)
      : selector.startsWith(".")
        ? node.className.split(/\s+/).includes(selector.slice(1))
        : false;
    const visit = (node) => {
      for (const child of node.children) {
        if (matches(child)) return child;
        const nested = visit(child);
        if (nested) return nested;
      }
      return null;
    };
    return visit(this);
  }
}

class TestDocument {
  constructor() {
    this.body = new TestElement(this, "body");
    this.body.isConnected = true;
    this.activeElement = this.body;
  }

  createElement(tagName) {
    return new TestElement(this, tagName);
  }

  createElementNS(_namespace, tagName) {
    return new TestElement(this, tagName);
  }

  querySelectorAll() {
    return [];
  }
}

function deleteExplorerFixture({
  confirmMoveToTrash = true,
  confirmPermanentDelete = true,
  persistSetting = async () => true,
  operationResults = [{ success: true }],
  prepareFilesForDeletion = async () => true,
  file = { name: "example.js", path: "/project/example.js", type: "file" },
  rootPath = "/project",
} = {}) {
  const document = new TestDocument();
  const settings = {
    "files.confirmMoveToTrash": confirmMoveToTrash,
    "files.confirmPermanentDelete": confirmPermanentDelete,
  };
  const settingWrites = [];
  const deleteCalls = [];
  const prepareCalls = [];
  const alerts = [];
  const FileExplorer = loadGlobal(
    "src/js/sidebar/FileExplorer.Sidebar.js",
    "FileExplorer",
    {
      Sidebar: class {},
      FileOperations: class {},
      NCEPath,
      Events: { ON_OPEN_PROJECT: "open", ON_CLOSE_PROJECT: "close" },
      window: { api: {} },
      document,
      SETTINGS_GET(key) { return settings[key]; },
      async SETTINGS_SET(key, value) {
        settingWrites.push([key, value]);
        const saved = await persistSetting(key, value);
        if (saved) settings[key] = value;
        return saved;
      },
      alert(message) { alerts.push(message); },
      requestAnimationFrame(callback) { callback(); },
      setTimeout,
      clearTimeout,
      console: { error() {}, warn() {} },
      buildFileContextMenu() {},
      buildFolderContextMenu() {},
      buildBackgroundContextMenu() {},
      buildProjectContextMenu() {},
    },
  );
  const explorer = Object.create(FileExplorer.prototype);
  const projectHeader = document.createElement("button");
  document.body.append(projectHeader);
  Object.assign(explorer, {
    rootPath,
    workspaceSwitching: false,
    deleteWorkspaceGeneration: 0,
    deleteExplorerDestroyed: false,
    pendingDeleteOperation: null,
    localRemovalTargets: new Map(),
    deleteDialog: null,
    deleteDialogTitle: null,
    deleteDialogMessage: null,
    deleteDialogCheckboxLabel: null,
    deleteDialogCheckbox: null,
    deleteDialogCancelButton: null,
    deleteDialogDeleteButton: null,
    deleteDialogSession: null,
    deleteDialogFocusGeneration: 0,
    projectHeader,
    refreshFolderCalls: [],
    fileOperations: {
      async moveToTrash(path) {
        deleteCalls.push(["trash", path]);
        return operationResults.shift() || { success: true };
      },
      async permanentlyDelete(path) {
        deleteCalls.push(["permanent", path]);
        return operationResults.shift() || { success: true };
      },
    },
    editor: {
      tabManager: {
        async prepareFilesForDeletion(path) {
          prepareCalls.push(path);
          return prepareFilesForDeletion(path);
        },
        markFileAsDeleted(path) { deleteCalls.push(["marked", path]); },
      },
      quickPanel: { isOpen: () => false },
    },
    async refreshFolder(path) { this.refreshFolderCalls.push(path); },
    onDeleteDialogCancel: (event) => {
      event.preventDefault();
      explorer.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    },
    onDeleteDialogClose: () => explorer.completeDeleteConfirmation(),
    onDeleteDialogClick: (event) => {
      if (event.target === explorer.deleteDialog)
        explorer.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    },
    onDeleteDialogCancelClick: () => {
      explorer.finishDeleteConfirmation({ confirmed: false, dontAskAgain: false });
    },
    onDeleteDialogDeleteClick: () => {
      explorer.finishDeleteConfirmation({
        confirmed: true,
        dontAskAgain: explorer.deleteDialogCheckbox?.checked === true,
      });
    },
    onDeleteWindowPageHide: () => {
      explorer.deleteExplorerDestroyed = true;
      explorer.invalidateDeleteContext({ restoreFocus: false });
    },
  });
  return {
    explorer,
    file,
    document,
    settings,
    settingWrites,
    deleteCalls,
    prepareCalls,
    alerts,
  };
}

function explorerFixture(rename) {
  const FileExplorer = loadFileExplorer();
  const calls = { refresh: 0, refreshFolder: 0, updatePath: 0 };
  const explorer = Object.create(FileExplorer.prototype);
  Object.assign(explorer, {
    rootPath: "/project",
    projectName: "project",
    files: [],
    activeFilePath: null,
    isLoaded: true,
    clipboard: null,
    editingState: null,
    fileOperations: {
      rename,
      pathStatus: async () => ({ exists: true, isDirectory: true }),
    },
    refresh() {
      calls.refresh++;
    },
    async refreshFolder() {
      calls.refreshFolder++;
    },
    editor: {
      tabManager: {
        async updateFilePath() {
          calls.updatePath++;
        },
        markFileAsDeleted() {},
      },
      events: { callEvent() {} },
    },
  });
  return { explorer, calls };
}

test("Move to Trash dialog names the item and defaults focus to Cancel", async () => {
  const fixture = deleteExplorerFixture();
  fixture.explorer.projectHeader.focus();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  const dialog = fixture.explorer.deleteDialog;
  assert.equal(dialog.open, true);
  assert.equal(fixture.explorer.deleteDialogTitle.textContent, "Move to Trash");
  assert.equal(fixture.explorer.deleteDialogMessage.textContent, "Move this file to the Trash?");
  assert.equal(fixture.explorer.deleteDialogSubtitle.hidden, true);
  assert.equal(fixture.explorer.deleteDialogItemName.textContent, "example.js");
  assert.equal(fixture.explorer.deleteDialogItemName.title, "example.js");
  assert.match(fixture.explorer.deleteDialogItemIcon.className, /file/);
  assert.equal(dialog.getAttribute("aria-labelledby"), "file-explorer-delete-title");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.hidden, false);
  assert.match(fixture.explorer.deleteDialogCheckboxLabel.className, /nce-checkbox/);
  assert.equal(fixture.explorer.deleteDialogCheckbox.type, "checkbox");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[0], fixture.explorer.deleteDialogCheckbox);
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[1].className, "nce-checkbox-box");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[1].getAttribute("aria-hidden"), "true");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[1].children[0].tagName, "SVG");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[1].children[0].children[0].tagName, "PATH");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.children[2].textContent, "Don't ask again");
  assert.equal(fixture.explorer.deleteDialogDeleteButton.textContent, "Move to Trash");
  assert.equal(fixture.document.activeElement, fixture.explorer.deleteDialogCancelButton);
  fixture.explorer.deleteDialogCancelButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.deleteCalls, []);
  assert.deepEqual(fixture.settingWrites, []);
  assert.equal(fixture.document.activeElement, fixture.explorer.projectHeader);
});

test("confirmed Move to Trash prepares dirty buffers and calls the trash operation once", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.prepareCalls, [fixture.file.path]);
  assert.deepEqual(fixture.deleteCalls, [
    ["trash", fixture.file.path],
    ["marked", fixture.file.path],
  ]);
  assert.deepEqual(fixture.explorer.refreshFolderCalls, ["/project"]);
});

test("Don't ask again changes only the Move to Trash preference after confirmation", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogCheckbox.checked = true;
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.settingWrites, [["files.confirmMoveToTrash", false]]);
  assert.equal(fixture.settings["files.confirmMoveToTrash"], false);
  assert.equal(fixture.settings["files.confirmPermanentDelete"], true);
  assert.deepEqual(fixture.deleteCalls.slice(0, 1), [["trash", fixture.file.path]]);
});

test("Move to Trash is aborted when saving the confirmation preference fails", async () => {
  const fixture = deleteExplorerFixture({ persistSetting: async () => false });
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogCheckbox.checked = true;
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.settingWrites, [["files.confirmMoveToTrash", false]]);
  assert.equal(fixture.settings["files.confirmMoveToTrash"], true);
  assert.deepEqual(fixture.deleteCalls, []);
  assert.match(fixture.alerts[0], /preference could not be saved/i);
});

test("cancelling with Don't ask again checked leaves preferences and disk unchanged", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogCheckbox.checked = true;
  fixture.explorer.deleteDialogCancelButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.settingWrites, []);
  assert.equal(fixture.settings["files.confirmMoveToTrash"], true);
  assert.deepEqual(fixture.deleteCalls, []);
});

test("disabled Trash confirmation still asks about dirty files before moving", async () => {
  const fixture = deleteExplorerFixture({
    confirmMoveToTrash: false,
    prepareFilesForDeletion: async () => false,
  });
  assert.equal(await fixture.explorer.moveToTrash(fixture.file), false);
  assert.equal(fixture.explorer.deleteDialog, null);
  assert.deepEqual(fixture.prepareCalls, [fixture.file.path]);
  assert.deepEqual(fixture.deleteCalls, []);
});

test("non-empty folders move to Trash in one operation after preparing descendant buffers", async () => {
  const folder = { name: "components", path: "/project/components", type: "folder" };
  const fixture = deleteExplorerFixture({ file: folder });
  const operation = fixture.explorer.moveToTrash(folder);
  assert.equal(fixture.explorer.deleteDialogTitle.textContent, "Move to Trash");
  assert.equal(fixture.explorer.deleteDialogMessage.textContent, "Move this folder and its contents to the Trash?");
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.prepareCalls, [folder.path]);
  assert.deepEqual(fixture.deleteCalls, [["trash", folder.path], ["marked", folder.path]]);
});

test("disabled delete confirmations never flash a progress dialog", async () => {
  let finishTrash;
  const trash = deleteExplorerFixture({
    confirmMoveToTrash: false,
    operationResults: [new Promise((resolve) => { finishTrash = resolve; })],
  });
  const trashOperation = trash.explorer.moveToTrash(trash.file);
  await new Promise(setImmediate);
  assert.equal(trash.explorer.deleteDialog, null, "no dialog exists for an unconfirmed Trash move");
  assert.deepEqual(trash.deleteCalls, [["trash", trash.file.path]]);
  finishTrash({ success: true });
  assert.equal(await trashOperation, true);
  assert.equal(trash.explorer.deleteDialog, null);

  let finishPermanent;
  const permanent = deleteExplorerFixture({
    confirmPermanentDelete: false,
    operationResults: [new Promise((resolve) => { finishPermanent = resolve; })],
  });
  const permanentOperation = permanent.explorer.permanentlyDelete(permanent.file);
  await new Promise(setImmediate);
  assert.equal(permanent.explorer.deleteDialog, null, "no dialog exists for an unconfirmed permanent delete");
  assert.deepEqual(permanent.deleteCalls, [["permanent", permanent.file.path]]);
  finishPermanent({ success: true });
  assert.equal(await permanentOperation, true);
  assert.equal(permanent.explorer.deleteDialog, null);
});

test("a Trash failure reports an error and never falls back to permanent deletion", async () => {
  const fixture = deleteExplorerFixture({
    operationResults: [{ success: false, code: "TRASH_FAILED", error: "The system could not move this item to the Trash." }],
  });
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.deleteCalls, [["trash", fixture.file.path]]);
  assert.deepEqual(fixture.alerts, ["The system could not move this item to the Trash."]);
  assert.equal(fixture.deleteCalls.some(([kind]) => kind === "marked"), false);
  assert.deepEqual(fixture.explorer.refreshFolderCalls, []);
});

test("the removal dialog disables both actions while the OS operation is pending", async () => {
  let finish;
  const operationResult = new Promise((resolve) => { finish = resolve; });
  const fixture = deleteExplorerFixture({ operationResults: [operationResult] });
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogDeleteButton.click();
  await new Promise(setImmediate);
  assert.equal(fixture.explorer.deleteDialog.open, true);
  assert.equal(fixture.explorer.deleteDialog.getAttribute("aria-busy"), "true");
  assert.equal(fixture.explorer.deleteDialogCancelButton.disabled, true);
  assert.equal(fixture.explorer.deleteDialogDeleteButton.disabled, true);
  finish({ success: true });
  assert.equal(await operation, true);
  assert.equal(fixture.explorer.deleteDialog.open, false);
  assert.equal(fixture.explorer.deleteDialogCancelButton.disabled, false);
  assert.equal(fixture.explorer.deleteDialogDeleteButton.disabled, false);
});

test("Delete Permanently has a distinct destructive confirmation", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.permanentlyDelete(fixture.file);
  assert.equal(fixture.explorer.deleteDialogTitle.textContent, "Delete Permanently");
  assert.equal(fixture.explorer.deleteDialogSubtitle.textContent, "This action cannot be undone.");
  assert.equal(fixture.explorer.deleteDialogMessage.textContent, "Permanently delete this file?");
  assert.equal(fixture.explorer.deleteDialogCheckboxLabel.hidden, true);
  assert.equal(fixture.explorer.deleteDialogDeleteButton.textContent, "Delete Permanently");
  assert.match(fixture.explorer.deleteDialogDeleteButton.className, /danger/);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.deleteCalls, [["permanent", fixture.file.path], ["marked", fixture.file.path]]);
  assert.deepEqual(fixture.settingWrites, []);
});

test("permanent confirmation preference can skip a simple file but not dirty-buffer checks", async () => {
  const fixture = deleteExplorerFixture({
    confirmPermanentDelete: false,
    prepareFilesForDeletion: async () => false,
  });
  assert.equal(await fixture.explorer.permanentlyDelete(fixture.file), false);
  assert.equal(fixture.explorer.deleteDialog, null);
  assert.deepEqual(fixture.prepareCalls, [fixture.file.path]);
  assert.deepEqual(fixture.deleteCalls, []);
});

test("folders retain a permanent confirmation when the preference is disabled", async () => {
  const folder = { name: "components", path: "/project/components", type: "folder" };
  const fixture = deleteExplorerFixture({ confirmPermanentDelete: false, file: folder });
  const operation = fixture.explorer.permanentlyDelete(folder);
  assert.equal(fixture.explorer.deleteDialog.open, true);
  assert.match(fixture.explorer.deleteDialogMessage.textContent, /All files and subfolders inside/);
  fixture.explorer.deleteDialogCancelButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.deleteCalls, []);
});

test("a permanent folder deletion prepares every descendant before the explicit operation", async () => {
  const folder = { name: "components", path: "/project/components", type: "folder" };
  const fixture = deleteExplorerFixture({ file: folder });
  const operation = fixture.explorer.permanentlyDelete(folder);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.prepareCalls, [folder.path]);
  assert.deepEqual(fixture.deleteCalls, [["permanent", folder.path], ["marked", folder.path]]);
});

test("Escape cancels and workspace changes invalidate an open confirmation", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  const escape = fixture.explorer.deleteDialog.dispatch("cancel");
  assert.equal(escape.defaultPrevented, true);
  assert.equal(await operation, false);
  const second = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.invalidateDeleteContext();
  assert.equal(await second, false);
  assert.deepEqual(fixture.deleteCalls, []);
  assert.equal(fixture.explorer.deleteDialog.open, false);
});

test("root and outside paths are rejected and missing entries fail quietly", async () => {
  const fixture = deleteExplorerFixture({
    file: { name: "outside", path: "/elsewhere/a.js", type: "file" },
  });
  assert.equal(await fixture.explorer.moveToTrash({ name: "project", path: "/project", type: "folder" }), false);
  assert.equal(await fixture.explorer.moveToTrash(fixture.file), false);
  assert.deepEqual(fixture.deleteCalls, []);
});

test("same-path double clicks share one operation and different paths are serialized", async () => {
  const fixture = deleteExplorerFixture();
  const operation = fixture.explorer.moveToTrash(fixture.file);
  const duplicate = fixture.explorer.moveToTrash(fixture.file);
  const other = fixture.explorer.moveToTrash({ name: "other.js", path: "/project/other.js", type: "file" });
  assert.equal(duplicate, operation);
  assert.equal(await other, false);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.equal(fixture.deleteCalls.filter(([kind, path]) => kind === "trash" && path === fixture.file.path).length, 1);
});

test("the Delete shortcuts are scoped to a focused Explorer row", () => {
  const fixture = deleteExplorerFixture({ confirmMoveToTrash: false, confirmPermanentDelete: false });
  const row = { dataset: { path: fixture.file.path }, classList: { contains: () => false } };
  row.closest = (selector) => selector === ".file-item" ? row : null;
  fixture.explorer.shell = { contains: (element) => element === row };
  fixture.explorer.visibleRowByPath = new Map([[fixture.file.path, fixture.file]]);
  const calls = [];
  fixture.explorer.moveToTrash = (file) => calls.push(["trash", file]);
  fixture.explorer.permanentlyDelete = (file) => calls.push(["permanent", file]);
  const makeEvent = (shiftKey) => ({
    key: "Delete", shiftKey, target: row, preventDefault() {}, stopPropagation() {},
  });
  assert.equal(fixture.explorer.handleFileExplorerRemovalShortcut(makeEvent(false)), true);
  assert.equal(fixture.explorer.handleFileExplorerRemovalShortcut(makeEvent(true)), true);
  assert.deepEqual(calls, [["trash", fixture.file], ["permanent", fixture.file]]);
  const editorTarget = { closest: () => null };
  assert.equal(fixture.explorer.handleFileExplorerRemovalShortcut({
    key: "Delete", shiftKey: true, target: editorTarget,
  }), false);
});

test("grouped removal is one IPC call and retains failed selections after partial success", async () => {
  const fixture = deleteExplorerFixture({ confirmMoveToTrash: false });
  const first = { name: "first.js", path: "/project/first.js", type: "file" };
  const second = { name: "second.js", path: "/project/second.js", type: "file" };
  const calls = [];
  const notices = [];
  fixture.explorer.notifyUser = (...notice) => { notices.push(notice); };
  fixture.explorer.files = [first, second];
  fixture.explorer.selectedPaths = new Set([first.path, second.path]);
  fixture.explorer.refreshFolders = async (paths) => { fixture.explorer.refreshFolderCalls.push(...paths); };
  fixture.explorer.fileOperations.removeEntries = async (action, paths) => {
    calls.push([action, paths]);
    return {
      success: false,
      results: [
        { sourcePath: first.path, success: true },
        { sourcePath: second.path, success: false, code: "PERMISSION_DENIED" },
      ],
    };
  };

  const outcome = await fixture.explorer.removeSelectedEntries([first, second], "trash");
  assert.equal(outcome, false);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0][0], Array.from(calls[0][1])], [
    "trash",
    [first.path, second.path],
  ]);
  assert.deepEqual(fixture.prepareCalls, [first.path, second.path]);
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.match(notices[0][2], /1 item removed; 1 could not be removed/);
  assert.equal(fixture.explorer.selectedPaths.has(first.path), false);
  assert.equal(fixture.explorer.selectedPaths.has(second.path), true);
});

test("a Trash symlink entry follows the same operation path without recursive fallback", async () => {
  const symlink = { name: "linked-folder", path: "/project/linked-folder", type: "file" };
  const fixture = deleteExplorerFixture({ file: symlink });
  const operation = fixture.explorer.moveToTrash(symlink);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, true);
  assert.deepEqual(fixture.deleteCalls.slice(0, 1), [["trash", symlink.path]]);
});

test("permission failures keep tabs and explorer entries intact", async () => {
  const fixture = deleteExplorerFixture({
    operationResults: [{ success: false, code: "PERMISSION_DENIED", error: "NCE does not have permission to move this item to the Trash." }],
  });
  const operation = fixture.explorer.moveToTrash(fixture.file);
  fixture.explorer.deleteDialogDeleteButton.click();
  assert.equal(await operation, false);
  assert.deepEqual(fixture.alerts, ["NCE does not have permission to move this item to the Trash."]);
  assert.equal(fixture.deleteCalls.some(([kind]) => kind === "marked"), false);
  assert.deepEqual(fixture.explorer.refreshFolderCalls, []);
});

test("inline rename recovers from invalid input and a later rename succeeds", async () => {
  let renameCalls = 0;
  const { explorer, calls } = explorerFixture(async () => {
    renameCalls++;
    return { success: true };
  });
  const first = { name: "a.js", path: "/project/a.js", type: "file" };
  explorer.startRename(first);
  let focused = 0;
  explorer.editingState.input = {
    focus() {
      focused++;
    },
    select() {},
  };
  await explorer.commitEdit("../bad", first);
  assert.equal(explorer.editingState.status, "editing");
  assert.equal(renameCalls, 0);
  assert.equal(focused, 1);

  explorer.cancelEdit();
  const second = { name: "b.js", path: "/project/b.js", type: "file" };
  explorer.startRename(second);
  await explorer.commitEdit("renamed.js", second);
  assert.equal(explorer.editingState, null);
  assert.equal(second.name, "renamed.js");
  assert.equal(renameCalls, 1);
  assert.equal(calls.updatePath, 1);
});

test("invalid file and folder creation keeps the editor active without a popup", async () => {
  const alerts = [];
  const FileExplorer = loadGlobal(
    "src/js/sidebar/FileExplorer.Sidebar.js",
    "FileExplorer",
    {
      Sidebar: class {},
      FileOperations: class {},
      NCEPath,
      Events: { ON_OPEN_PROJECT: "open", ON_CLOSE_PROJECT: "close" },
      window: { api: {} },
      alert(message) {
        alerts.push(message);
      },
      confirm: () => true,
      requestAnimationFrame(callback) {
        callback();
      },
      document: {
        createElement() {
          return {};
        },
      },
      buildFileContextMenu() {},
      buildFolderContextMenu() {},
      buildBackgroundContextMenu() {},
      buildProjectContextMenu() {},
    },
  );
  const explorer = Object.create(FileExplorer.prototype);
  const placeholders = [];
  Object.assign(explorer, {
    rootPath: "/project",
    files: placeholders,
    editingState: null,
    fileOperations: {
      async createFile() {
        return { success: false, error: "Invalid file name" };
      },
      async createFolder() {
        return { success: false, error: "Invalid folder name" };
      },
    },
    refresh() {},
  });

  await explorer.startCreateEntry("/project", "file");
  const filePlaceholder = placeholders[0];
  await explorer.commitEdit("bad/name", filePlaceholder);
  assert.equal(explorer.editingState.status, "editing");
  assert.equal(explorer.editingState.invalid, true);
  assert.deepEqual(placeholders, [filePlaceholder]);

  await explorer.startCreateEntry("/project", "folder");
  const folderPlaceholder = placeholders[0];
  await explorer.commitEdit("bad\\name", folderPlaceholder);
  assert.equal(explorer.editingState.status, "editing");
  assert.equal(explorer.editingState.invalid, true);
  assert.deepEqual(placeholders, [folderPlaceholder]);
  assert.deepEqual(alerts, []);

  await explorer.startCreateEntry("/project", "file");
  const emptyPlaceholder = placeholders[0];
  await explorer.commitEdit("", emptyPlaceholder);
  assert.equal(explorer.editingState, null);
  assert.deepEqual(placeholders, []);
  assert.deepEqual(alerts, []);
});

test("invalid rename marks the input and valid input clears the mark", async () => {
  const { explorer } = explorerFixture(async () => ({ success: true }));
  const target = { name: "a.js", path: "/project/a.js", type: "file" };
  const classes = new Set();
  const input = {
    classList: {
      add(value) {
        classes.add(value);
      },
      remove(value) {
        classes.delete(value);
      },
    },
    focus() {},
    select() {},
  };
  explorer.startRename(target);
  explorer.editingState.input = input;
  await explorer.commitEdit("../bad", target);
  assert.equal(explorer.editingState.status, "editing");
  assert.equal(classes.has("invalid"), true);
  explorer.editingState.invalid = false;
  input.classList.remove("invalid");
  await explorer.commitEdit("renamed.js", target);
  assert.equal(explorer.editingState, null);
});

test("creation errors keep the new entry editor active", async () => {
  const alerts = [];
  const FileExplorer = loadGlobal(
    "src/js/sidebar/FileExplorer.Sidebar.js",
    "FileExplorer",
    {
      Sidebar: class {},
      FileOperations: class {},
      NCEPath,
      Events: { ON_OPEN_PROJECT: "open", ON_CLOSE_PROJECT: "close" },
      window: { api: {} },
      alert(message) {
        alerts.push(message);
      },
      confirm: () => true,
      requestAnimationFrame(callback) {
        callback();
      },
      document: {
        createElement() {
          return {};
        },
      },
      buildFileContextMenu() {},
      buildFolderContextMenu() {},
      buildBackgroundContextMenu() {},
      buildProjectContextMenu() {},
    },
  );
  const explorer = Object.create(FileExplorer.prototype);
  const placeholders = [];
  Object.assign(explorer, {
    rootPath: "/project",
    files: placeholders,
    editingState: null,
    fileOperations: {
      async createFile() {
        return { success: false, code: "PERMISSION_DENIED", error: "Denied" };
      },
    },
    refresh() {},
  });

  await explorer.startCreateEntry("/project", "file");
  const placeholder = placeholders[0];
  await explorer.commitEdit("new.js", placeholder);
  assert.equal(explorer.editingState.status, "editing");
  assert.deepEqual(placeholders, [placeholder]);
  assert.deepEqual(alerts, ["Denied"]);
});

test("creation failures notify instead of alerting when notifications are available", async () => {
  const alerts = [];
  const notifications = [];
  const FileExplorer = loadFileExplorer({}, () => true, {
    alert(message) { alerts.push(message); },
  });
  const explorer = Object.create(FileExplorer.prototype);
  const placeholders = [];
  Object.assign(explorer, {
    rootPath: "/project",
    files: placeholders,
    editingState: null,
    fileOperations: {
      async createFile() {
        return { success: false, code: "PERMISSION_DENIED", error: "Denied" };
      },
    },
    refresh() {},
    editor: {
      notificationManager: {
        notify(options) {
          notifications.push(options);
          return { id: `notification-${notifications.length}`, ...options };
        },
      },
    },
  });

  await explorer.startCreateEntry("/project", "file");
  const placeholder = placeholders[0];
  await explorer.commitEdit("new.js", placeholder);
  assert.equal(explorer.editingState.status, "editing");
  assert.deepEqual(alerts, []);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, "error");
  assert.equal(notifications[0].title, "Could not create item");
  assert.equal(notifications[0].source, "Files");
  assert.equal(notifications[0].message, "Denied");
});

test("duplicate failures notify with a retry action", async () => {
  const notifications = [];
  const FileExplorer = loadFileExplorer();
  const explorer = Object.create(FileExplorer.prototype);
  let duplicateCalls = 0;
  Object.assign(explorer, {
    fileOperations: {
      async duplicate() {
        duplicateCalls += 1;
        return duplicateCalls === 1
          ? { success: false, error: "Denied" }
          : { success: true };
      },
    },
    async refreshFolder() {},
    editor: {
      notificationManager: {
        notify(options) {
          notifications.push(options);
          return { id: `notification-${notifications.length}`, ...options };
        },
      },
    },
  });

  await explorer.duplicateEntry({ path: "/project/a.js" });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "Duplicate failed");
  assert.equal(notifications[0].source, "Files");
  assert.equal(notifications[0].actions[0].label, "Retry");
  notifications[0].actions[0].action();
  await new Promise(setImmediate);
  assert.equal(duplicateCalls, 2);
});

test("workspace switch failures notify when the folder is unavailable", async () => {
  const notifications = [];
  const FileExplorer = loadFileExplorer();
  const explorer = Object.create(FileExplorer.prototype);
  Object.assign(explorer, {
    workspaceSwitching: false,
    invalidateDeleteContext() {},
    fileOperations: {
      async pathStatus() {
        return { exists: false, code: "SOURCE_NOT_FOUND" };
      },
    },
    editor: {
      api: {
        async removeRecentFolder() {},
      },
      notificationManager: {
        notify(options) {
          notifications.push(options);
          return { id: `notification-${notifications.length}`, ...options };
        },
      },
    },
  });

  assert.equal(
    await explorer.requestWorkspaceSwitch("/missing", { fromRecent: true }),
    false,
  );
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "Folder unavailable");
  assert.equal(notifications[0].source, "Files");
  assert.match(notifications[0].message, /removed from Recent/);
});

test("Enter and blur share one committing guard", async () => {
  let resolveRename;
  let renameCalls = 0;
  const pending = new Promise((resolve) => {
    resolveRename = resolve;
  });
  const { explorer } = explorerFixture(async () => {
    renameCalls++;
    return pending;
  });
  const target = { name: "a.js", path: "/project/a.js", type: "file" };
  explorer.startRename(target);
  const enter = explorer.commitEdit("b.js", target);
  await explorer.commitEdit("b.js", target);
  assert.equal(renameCalls, 1);
  assert.equal(explorer.editingState.status, "committing");
  resolveRename({ success: true });
  await enter;
  assert.equal(explorer.editingState, null);
});

test("a source deleted during rename closes the session and refreshes", async () => {
  const { explorer, calls } = explorerFixture(async () => ({
    success: false,
    code: "SOURCE_NOT_FOUND",
  }));
  const target = { name: "gone.js", path: "/project/gone.js", type: "file" };
  explorer.startRename(target);
  await explorer.commitEdit("new.js", target);
  assert.equal(explorer.editingState, null);
  assert.equal(calls.refreshFolder, 1);
});

test("deleted workspace is invalidated and a new workspace can open", async () => {
  let stopped = 0;
  const api = {
    stopWatching: async () => {
      stopped++;
    },
    startWatching: async () => {},
    getFolderContent: async () => [],
  };
  const FileExplorer = loadFileExplorer(api);
  const explorer = Object.create(FileExplorer.prototype);
  let exists = false;
  Object.assign(explorer, {
    rootPath: "/deleted",
    projectName: "deleted",
    files: [{ name: "old", path: "/deleted/old", type: "file" }],
    activeFilePath: "/deleted/old",
    isLoaded: true,
    clipboard: {},
    editingState: null,
    fileOperations: {
      pathStatus: async () => ({
        exists,
        isDirectory: exists,
        code: exists ? undefined : "SOURCE_NOT_FOUND",
      }),
    },
    refresh() {},
    editor: {
      tabManager: { markFileAsDeleted() {} },
      events: { callEvent() {} },
    },
  });
  await explorer.handleFileSystemChanges([
    { event: "root-deleted", filePath: "/deleted", dirPath: "/" },
  ]);
  assert.equal(stopped, 1);
  assert.equal(explorer.rootPath, "");
  assert.equal(explorer.files.length, 0);

  exists = true;
  assert.equal(await explorer.loadProject("/new-project"), true);
  assert.equal(explorer.rootPath, "/new-project");
  assert.equal(explorer.projectName, "new-project");
});

test("filesystem changes are handled without initializing the Agent runtime", async () => {
  const FileExplorer = loadFileExplorer();
  const calls = { reload: [], deleted: [], invalidations: [], loads: [], refreshes: 0 };
  const editor = {
    agent: null,
    ensureAgent() { assert.fail("filesystem updates must not initialize Agent"); },
    quickOpen: { invalidate(root) { calls.invalidations.push(root); } },
    tabManager: {
      reloadFileFromDisk(path) { calls.reload.push(path); },
      markFileAsDeleted(path) { calls.deleted.push(path); },
    },
  };
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/workspace",
    files: [],
    editingState: null,
    editor,
    async loadFiles(...args) { calls.loads.push(args); },
    refresh() { calls.refreshes++; },
  });

  await explorer.handleFileSystemChanges([
    { event: "change", filePath: "/workspace/edited.js", dirPath: "/workspace" },
    { event: "change", filePath: "/workspace/src/app.js", dirPath: "/workspace/src" },
  ]);

  assert.equal(editor.agent, null);
  assert.deepEqual(calls.reload, ["/workspace/edited.js", "/workspace/src/app.js"]);
  assert.equal(calls.loads.length, 0);
  assert.equal(calls.refreshes, 0);
  assert.deepEqual(calls.invalidations, ["/workspace"]);

  await explorer.handleFileSystemChanges([
    { event: "add", filePath: "/workspace/new.js", dirPath: "/workspace" },
    { event: "unlink", filePath: "/workspace/deleted.js", dirPath: "/workspace" },
  ]);

  assert.deepEqual(calls.deleted, ["/workspace/deleted.js"]);
  assert.equal(calls.loads.length, 1);
  assert.deepEqual(calls.loads[0][0], new Set());
  assert.equal(calls.loads[0][1].preserveExpandedContents, true);
  assert.equal(calls.refreshes, 1);
  assert.deepEqual(calls.invalidations, ["/workspace", "/workspace"]);
});

test("root-only tree refresh preserves loaded descendants without rereading them", async () => {
  const root = "/workspace";
  const reads = [];
  const FileExplorer = loadFileExplorer({
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      return [
        { name: "src", type: "folder", path: `${root}/src` },
        { name: "new.js", type: "file", path: `${root}/new.js` },
      ];
    },
  });
  const oldChild = { name: "app.js", type: "file", path: `${root}/src/app.js` };
  const expandedFolder = {
    name: "src",
    type: "folder",
    path: `${root}/src`,
    expanded: true,
    children: [oldChild],
  };
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: root,
    files: [expandedFolder],
    staleFolderPaths: new Set(),
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    editor: {
      quickOpen: { invalidate() {} },
      tabManager: { markFileAsDeleted() {}, reloadFileFromDisk() {} },
    },
    refresh() {},
  });

  await explorer.handleFileSystemChanges([
    { event: "add", filePath: `${root}/new.js`, dirPath: root },
    { event: "addDir", filePath: `${root}/assets`, dirPath: root },
    { event: "unlinkDir", filePath: `${root}/old-folder`, dirPath: root },
  ]);

  assert.deepEqual(reads, [root]);
  assert.equal(explorer.files.length, 2);
  assert.equal(explorer.files[0].expanded, true);
  assert.equal(explorer.files[0].children[0], oldChild);
  assert.equal(explorer.files[1].name, "new.js");
});

test("index reconciliation refreshes only directories with structural differences", async () => {
  const FileExplorer = loadFileExplorer();
  const refreshedFolders = [];
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/workspace",
    files: [],
    staleFolderPaths: new Set(),
    editingState: null,
    editor: {
      quickOpen: { invalidate() {} },
      tabManager: { reloadFileFromDisk() {}, markFileAsDeleted() {} },
    },
    async refreshFolderIfLoaded(dirPath) {
      refreshedFolders.push(dirPath);
      return true;
    },
    refresh() {},
  });

  await explorer.handleFileSystemChanges([
    { event: "index-reconciled", filePath: "/workspace", changedDirectories: [] },
  ]);
  assert.deepEqual(refreshedFolders, []);

  await explorer.handleFileSystemChanges([
    {
      event: "index-reconciled",
      filePath: "/workspace",
      changedDirectories: ["/workspace/src/components"],
    },
  ]);
  assert.deepEqual(refreshedFolders, ["/workspace/src/components"]);
});

test("watcher refreshes an expanded folder and defers a collapsed folder until expansion", async () => {
  const reads = [];
  const api = {
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      return [{
        name: `fresh-${NCEPath.basename(folderPath)}.js`,
        type: "file",
        path: `${folderPath}/fresh-${NCEPath.basename(folderPath)}.js`,
      }];
    },
  };
  const FileExplorer = loadFileExplorer(api);
  const expanded = {
    name: "src",
    type: "folder",
    path: "/workspace/src",
    expanded: true,
    children: [{ name: "old.js", type: "file", path: "/workspace/src/old.js" }],
  };
  const deletedFiles = [];
  const collapsed = {
    name: "lib",
    type: "folder",
    path: "/workspace/lib",
    expanded: false,
    children: [{ name: "old.js", type: "file", path: "/workspace/lib/old.js" }],
  };
  let refreshes = 0;
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/workspace",
    isLoaded: true,
    files: [expanded, collapsed],
    staleFolderPaths: new Set(),
    editingState: null,
    editor: {
      quickOpen: { invalidate() {} },
      tabManager: {
        reloadFileFromDisk() {},
        markFileAsDeleted(filePath) { deletedFiles.push(filePath); },
      },
    },
    refresh() { refreshes++; },
  });

  await explorer.handleFileSystemChanges([
    { event: "add", filePath: "/workspace/src/new.js", dirPath: "/workspace/src" },
    { event: "addDir", filePath: "/workspace/src/generated", dirPath: "/workspace/src" },
    { event: "unlinkDir", filePath: "/workspace/src/removed", dirPath: "/workspace/src" },
    { event: "unlink", filePath: "/workspace/src/deleted.js", dirPath: "/workspace/src" },
    { event: "add", filePath: "/workspace/lib/new.js", dirPath: "/workspace/lib" },
  ]);
  assert.deepEqual(reads, ["/workspace/src"]);
  assert.deepEqual(deletedFiles, ["/workspace/src/removed", "/workspace/src/deleted.js"]);
  assert.equal(expanded.children[0].name, "fresh-src.js");
  assert.equal(
    explorer.staleFolderPaths.has(NCEPath.comparisonKey("/workspace/lib")),
    true,
  );
  assert.equal(refreshes, 1);

  await explorer.toggleFolder("/workspace/lib");
  assert.deepEqual(reads, ["/workspace/src", "/workspace/lib"]);
  assert.equal(collapsed.children[0].name, "fresh-lib.js");
  assert.equal(
    explorer.staleFolderPaths.has(NCEPath.comparisonKey("/workspace/lib")),
    false,
  );
  assert.equal(refreshes, 2);
});

test("workspace restoration can defer the initial File Explorer refresh", async () => {
  const FileExplorer = loadFileExplorer({
    async startWatching() {},
  });
  const explorer = Object.create(FileExplorer.prototype);
  let refreshes = 0;
  Object.assign(explorer, {
    rootPath: "",
    files: [],
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    async loadFiles() { this.isLoaded = true; return true; },
    refresh() { refreshes++; },
    editor: { events: { callEvent() {} } },
  });

  assert.equal(await explorer.loadProject("/project", { deferRefresh: true }), true);
  assert.equal(explorer.isLoaded, true);
  assert.equal(refreshes, 0);

  assert.equal(await explorer.loadProject("/project"), true);
  assert.equal(refreshes, 1);
});

test("restoring the File Explorer sidebar skips its normal reload hook", async () => {
  const reads = [];
  const FileExplorer = loadFileExplorer({
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      return [];
    },
  });
  const explorer = Object.create(FileExplorer.prototype);
  let refreshes = 0;
  Object.assign(explorer, {
    rootPath: "/project",
    files: [],
    isLoaded: false,
    isStale: false,
    staleFolderPaths: new Set(),
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    refresh() { refreshes++; },
  });

  await explorer.onOpen({ restoring: true });
  assert.deepEqual(reads, []);
  assert.equal(refreshes, 0);

  await explorer.onOpen();
  assert.deepEqual(reads, ["/project"]);
  assert.equal(explorer.isLoaded, true);
  assert.equal(refreshes, 1);

  // Closing and reopening resumes the existing model without reading the root again.
  await explorer.onOpen();
  assert.deepEqual(reads, ["/project"]);
  assert.equal(refreshes, 2);

  explorer.isStale = true;
  await explorer.onOpen();
  assert.deepEqual(reads, ["/project", "/project"]);
  assert.equal(explorer.isStale, false);
  assert.equal(refreshes, 3);
});

test("File Explorer close and reopen reuses the tree built for the active workspace", async () => {
  const reads = [];
  const FileExplorer = loadFileExplorer({
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      return [{ name: "file.js", type: "file", path: `${folderPath}/file.js` }];
    },
  });
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/project",
    files: [],
    isLoaded: false,
    isStale: false,
    staleFolderPaths: new Set(),
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    refresh() {},
  });

  await explorer.loadFiles();
  await explorer.onOpen();
  explorer.isOpen = false;
  await explorer.onOpen();

  assert.deepEqual(reads, ["/project"]);
  assert.equal(explorer.isLoaded, true);
});

test("explicit File Explorer refresh reloads the root and restored expanded folders", async () => {
  const reads = [];
  const FileExplorer = loadFileExplorer({
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      if (folderPath === "/project")
        return [{ name: "src", type: "folder", path: "/project/src" }];
      return [{ name: "index.js", type: "file", path: `${folderPath}/index.js` }];
    },
  });
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/project",
    files: [{
      name: "src",
      type: "folder",
      path: "/project/src",
      expanded: true,
      children: [{ name: "old.js", type: "file", path: "/project/src/old.js" }],
    }],
    isLoaded: true,
    isStale: false,
    staleFolderPaths: new Set(),
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    refresh() {},
  });

  await explorer.refreshFolder("/project");
  assert.deepEqual(reads, ["/project", "/project/src"]);
  assert.equal(explorer.files[0].children[0].name, "index.js");
  assert.equal(explorer.isLoaded, true);
  assert.equal(explorer.isStale, false);
});

test("File Explorer hides .git and .nce from the root and expanded folders", async () => {
  const FileExplorer = loadFileExplorer({
    async getFolderContent(folderPath) {
      if (folderPath === "/project")
        return [
          { name: ".git", type: "folder", path: "/project/.git" },
          { name: ".nce", type: "folder", path: "/project/.nce" },
          { name: "src", type: "folder", path: "/project/src" },
          { name: "README.md", type: "file", path: "/project/README.md" },
        ];
      // A nested worktree exposes .git as a file; hide it by name regardless.
      return [
        { name: ".git", type: "file", path: `${folderPath}/.git` },
        { name: "index.js", type: "file", path: `${folderPath}/index.js` },
      ];
    },
  });
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/project",
    files: [{
      name: "src",
      type: "folder",
      path: "/project/src",
      expanded: true,
      children: [],
    }],
    isLoaded: true,
    isStale: false,
    staleFolderPaths: new Set(),
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    refresh() {},
  });

  await explorer.refreshFolder("/project");
  assert.deepEqual(
    explorer.files.map((item) => item.name),
    ["src", "README.md"],
    "the root tree omits .git and .nce",
  );
  assert.deepEqual(
    explorer.files[0].children.map((item) => item.name),
    ["index.js"],
    "an expanded folder omits its .git entry",
  );
});

test("switching workspaces loads the new tree once and keeps it on sidebar reopen", async () => {
  const reads = [];
  const refreshedPaths = [];
  const api = {
    async startWatching() {},
    async stopWatching() {},
    async getFolderContent(folderPath) {
      reads.push(folderPath);
      return [{ name: "file.js", type: "file", path: `${folderPath}/file.js` }];
    },
  };
  const FileExplorer = loadFileExplorer(api);
  const editor = {
    api: { async addRecentFolder() {} },
    tabManager: {
      async prepareForQuit() { return true; },
      async closeFiles() { return true; },
    },
    searchSidebar: { resetWorkspace() {} },
    quickOpen: { invalidate() {} },
    agentSidebar: { manualContextManager: { handleWorkspaceChanged() {} } },
    statesManager: {
      persistenceSuspended: false,
      noWorkspaceState: null,
      lastWorkspace: null,
      getNoWorkspaceState() { return {}; },
      async saveWorkspaceState() { return true; },
      async loadWorkspaceState() {},
      async saveGlobalState() { return true; },
    },
    events: { callEvent() {} },
  };
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "",
    projectName: "",
    files: [],
    isLoaded: false,
    isStale: false,
    staleFolderPaths: new Set(),
    workspaceSwitching: false,
    editingState: null,
    fileOperations: {
      async pathStatus() { return { exists: true, isDirectory: true }; },
    },
    editor,
    refresh() {
      refreshedPaths.push((this.files || []).map((file) => file.path));
    },
  });

  assert.equal(await explorer.requestWorkspaceSwitch("/first"), true);
  assert.deepEqual(refreshedPaths.at(-1), ["/first/file.js"],
    "the explorer renders the adopted workspace immediately");
  await explorer.onOpen();
  assert.equal(await explorer.requestWorkspaceSwitch("/second"), true);
  assert.deepEqual(refreshedPaths.at(-1), ["/second/file.js"],
    "the explorer renders the replacement workspace immediately");
  await explorer.onOpen();

  assert.deepEqual(reads, ["/first", "/second"]);
  assert.equal(explorer.rootPath, "/second");
  assert.equal(explorer.files[0].path, "/second/file.js");
  assert.equal(explorer.isLoaded, true);
});

test("workspace UI restoration never reopens the project", async () => {
  const StatesManager = loadGlobal(
    "src/js/manager/StatesManager.js",
    "StatesManager",
    { FileNode: class {}, window: { api: {} } },
  );
  let attempts = 0;
  const manager = Object.create(StatesManager.prototype);
  manager.editor = {
    fileExplorer: {
      projectExpanded: true,
      async loadProject() {
        attempts++;
        return false;
      },
    },
  };
  await manager.loadFileExplorerState({
    rootPath: "/missing",
    expandedPaths: ["/missing/sub"],
  });
  assert.equal(attempts, 0);
});

test("large workspace index stats stay scoped without badge or popup UI", () => {
  const FileExplorer = loadFileExplorer();
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    rootPath: "/project-a",
    workspaceIndexStats: null,
  });
  const largeStats = {
    root: "/project-a",
    ready: true,
    fileCount: 18000,
    directoryCount: 2400,
    totalIndexedBytes: 3 * 1024 ** 3,
    pressureScore: 3.9,
    largeWorkspaceMode: true,
    generatedAt: 1,
  };

  assert.equal(explorer.applyWorkspaceIndexStats(largeStats), true);
  assert.equal(explorer.workspaceIndexStats, largeStats);
  assert.equal(explorer.workspaceModeBadge, undefined);
  assert.equal(explorer.workspaceModeDialog, undefined);
  assert.equal(typeof explorer.showWorkspaceModeDialog, "undefined");
  assert.equal(typeof explorer.restoreWorkspaceModeDialogFocus, "undefined");

  explorer.rootPath = "/project-b";
  assert.equal(explorer.applyWorkspaceIndexStats(largeStats), false);
  explorer.clearWorkspaceIndexStats();
  assert.equal(explorer.workspaceIndexStats, null);
});

test("Open Folder button honors hidden despite its display:block rule", () => {
  const css = fs.readFileSync(
    path.join(root, "src/css/sidebar/fileExplorer.css"),
    "utf8",
  );
  assert.match(css, /\.open-folder-btn\s*\{[^}]*display:\s*block/);
  assert.match(
    css,
    /\.open-folder-btn\[hidden\]\s*\{\s*display:\s*none;?\s*\}/,
  );
  assert.match(css, /\.clone-repo-btn\s*\{[^}]*display:\s*block/);
  assert.match(
    css,
    /\.clone-repo-btn\[hidden\]\s*\{\s*display:\s*none;?\s*\}/,
  );
});

test("Explorer no-folder state offers Open Folder and Clone; empty workspace hides both", () => {
  const FileExplorer = loadFileExplorer();
  const explorer = Object.assign(Object.create(FileExplorer.prototype), {
    treeEmptyMessage: {},
    openFolderButton: {},
    cloneButton: {},
    treeEmptyState: {},
    treeLayer: {},
  });
  explorer.renderNoFolderState();
  assert.equal(
    explorer.treeEmptyMessage.textContent,
    "You have not yet opened a folder.",
  );
  assert.equal(explorer.openFolderButton.hidden, false);
  assert.equal(explorer.cloneButton.hidden, false);
  assert.equal(explorer.treeEmptyState.hidden, false);
  assert.equal(explorer.treeLayer.hidden, true);
  explorer.renderEmptyFolderState();
  assert.equal(explorer.treeEmptyMessage.textContent, "Folder empty");
  assert.equal(explorer.openFolderButton.hidden, true);
  assert.equal(explorer.cloneButton.hidden, true);
  assert.equal(explorer.treeEmptyState.hidden, false);
});
