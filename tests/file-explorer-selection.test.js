const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");
const FileExplorer = loadGlobal(
  "src/js/sidebar/FileExplorer.Sidebar.js",
  "FileExplorer",
  {
    Sidebar: class {},
    FileOperations: class {},
    NCEPath,
    window: { api: { platform: "linux" } },
  },
);

function makeExplorer({ platform = "linux", files = [], visibleRows = null } = {}) {
  const explorer = Object.create(FileExplorer.prototype);
  explorer.editor = {
    api: { platform },
    tabManager: { openFilePaths: async (paths) => { explorer.openedPaths = paths; } },
  };
  explorer.files = files;
  explorer.visibleRows = visibleRows || files.map((file) => ({ file, depth: 0 }));
  explorer.visibleRowByPath = new Map(explorer.visibleRows
    .map(({ file: entry }) => [entry.path, entry]));
  explorer.visibleRowIndexByPath = new Map(explorer.visibleRows
    .map(({ file }, index) => [NCEPath.comparisonKey(file.path), index]));
  explorer.selectedPaths = new Set();
  explorer.selectionAnchorPath = null;
  explorer.focusedPath = null;
  explorer.activeFilePath = files[0]?.path || null;
  explorer.rootPath = "/project";
  explorer.treeViewport = {
    contains(target) { return target === this; },
    focus() { this.hasFocus = true; },
    setAttribute() {},
    removeAttribute() {},
  };
  explorer.treeLayer = { querySelectorAll: () => [] };
  explorer.localRemovalTargets = new Map();
  explorer.virtualScroller = {
    maxViewRows: 2,
    startIndex: 0,
    rowHeight: 22,
    totalVisibleRows: explorer.visibleRows.length,
    setScrollTop(value) {
      this.lastScrollTop = value;
      this.startIndex = Math.floor(value / this.rowHeight);
    },
  };
  return explorer;
}

function keyEvent(explorer, key, options = {}) {
  return {
    key,
    target: explorer.treeViewport,
    ...options,
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
}

function file(name, path, type = "file") {
  return { name, path, type };
}

test("selection is independent from the active editor file and Mod-click toggles items", () => {
  const first = file("a.js", "/project/a.js");
  const second = file("b.js", "/project/b.js");
  const third = file("c.js", "/project/c.js");
  const explorer = makeExplorer({ files: [first, second, third] });

  explorer.selectRow(first, {});
  explorer.selectRow(second, { ctrlKey: true });
  assert.deepEqual([...explorer.selectedPaths], ["/project/a.js", "/project/b.js"]);
  assert.equal(explorer.activeFilePath, first.path);

  explorer.selectRow(first, { ctrlKey: true });
  assert.deepEqual([...explorer.selectedPaths], ["/project/b.js"]);
  assert.equal(explorer.focusedPath, "/project/a.js");
});

test("macOS uses Command-click for selection and leaves Control-click to the context menu", () => {
  const first = file("a.js", "/project/a.js");
  const second = file("b.js", "/project/b.js");
  const explorer = makeExplorer({ platform: "darwin", files: [first, second] });

  explorer.selectRow(first, {});
  assert.equal(explorer.selectRow(second, { ctrlKey: true }), "context");
  assert.deepEqual([...explorer.selectedPaths], ["/project/a.js"]);
  explorer.selectRow(second, { metaKey: true });
  assert.deepEqual([...explorer.selectedPaths], ["/project/a.js", "/project/b.js"]);
});

test("Shift-click selects the visible row range, including virtualized rows", () => {
  const files = Array.from({ length: 1200 }, (_, index) =>
    file(`${index}.js`, `/project/${index}.js`),
  );
  const explorer = makeExplorer({ files });

  explorer.selectRow(files[9], {});
  explorer.selectRow(files[1109], { shiftKey: true });
  assert.equal(explorer.selectedPaths.size, 1101);
  assert.equal(explorer.selectedPaths.has("/project/9.js"), true);
  assert.equal(explorer.selectedPaths.has("/project/1109.js"), true);
  assert.equal(explorer.selectedPaths.has("/project/1110.js"), false);
});

test("Mod+Shift-click adds a range without discarding earlier selection", () => {
  const files = Array.from({ length: 8 }, (_, index) =>
    file(`${index}.js`, `/project/${index}.js`),
  );
  const explorer = makeExplorer({ files });

  explorer.selectRow(files[0], {});
  explorer.selectRow(files[5], { ctrlKey: true });
  explorer.selectRow(files[2], { ctrlKey: true, shiftKey: true });

  assert.deepEqual([...explorer.selectedPaths], [
    "/project/0.js",
    "/project/5.js",
    "/project/2.js",
    "/project/3.js",
    "/project/4.js",
  ]);
});

test("selection survives collapsed rows and is rebased or pruned with path changes", () => {
  const child = file("helper.js", "/project/src/utils/helper.js");
  const folder = { ...file("utils", "/project/src/utils", "folder"), children: [child] };
  const source = { ...file("src", "/project/src", "folder"), children: [folder] };
  const explorer = makeExplorer({
    files: [source],
    visibleRows: [{ file: source, depth: 0 }, { file: folder, depth: 1 }],
  });

  explorer.selectedPaths.add("/project/src/utils/helper.js");
  assert.equal(explorer.getSelectedEntries()[0], child);
  assert.equal(explorer.visibleRows.some(({ file: row }) => row === child), false);

  explorer.rebaseSelectionPaths("/project/src", "/project/common/src");
  assert.equal(explorer.selectedPaths.has("/project/common/src/utils/helper.js"), true);
  assert.equal(explorer.removePathsFromSelection("/project/common/src"), true);
  assert.equal(explorer.selectedPaths.size, 0);
});

test("selection can be cleared without changing the active file", () => {
  const first = file("a.js", "/project/a.js");
  const explorer = makeExplorer({ files: [first] });
  explorer.selectRow(first, {});

  assert.equal(explorer.clearSelection(), true);
  assert.equal(explorer.selectedPaths.size, 0);
  assert.equal(explorer.activeFilePath, first.path);
});

test("keyboard navigation follows virtual rows and reveals offscreen focus", () => {
  const files = Array.from({ length: 10 }, (_, index) =>
    file(`${index}.js`, `/project/${index}.js`),
  );
  const explorer = makeExplorer({ files });
  explorer.focusedPath = files[0].path;

  for (let index = 0; index < 6; index++) {
    const event = keyEvent(explorer, "ArrowDown");
    assert.equal(explorer.handleTreeKeyDown(event), true);
    assert.equal(event.prevented, true);
  }
  assert.equal(explorer.focusedPath, files[6].path);
  assert.deepEqual([...explorer.selectedPaths], [files[6].path]);
  assert.equal(explorer.virtualScroller.lastScrollTop, 110);
  assert.equal(explorer.treeViewport.hasFocus, true);

  explorer.handleTreeKeyDown(keyEvent(explorer, "Home"));
  assert.equal(explorer.focusedPath, files[0].path);
  explorer.handleTreeKeyDown(keyEvent(explorer, "End"));
  assert.equal(explorer.focusedPath, files[9].path);
});

test("Shift navigation extends the selection and Mod+A selects visible rows", () => {
  const files = Array.from({ length: 5 }, (_, index) =>
    file(`${index}.js`, `/project/${index}.js`),
  );
  const explorer = makeExplorer({ files });
  explorer.focusPath(files[1].path);
  explorer.handleTreeKeyDown(keyEvent(explorer, "ArrowDown", { shiftKey: true }));
  assert.deepEqual([...explorer.selectedPaths], [files[1].path, files[2].path]);

  explorer.handleTreeKeyDown(keyEvent(explorer, "a", { ctrlKey: true }));
  assert.equal(explorer.selectedPaths.size, files.length);
  assert.equal(explorer.focusedPath, files[2].path);

  explorer.handleTreeKeyDown(keyEvent(explorer, "Escape"));
  assert.equal(explorer.selectedPaths.size, 0);
  assert.equal(explorer.focusedPath, files[2].path);
});

test("tree shortcuts ignore keyboard events outside the explorer focus", () => {
  const first = file("a.js", "/project/a.js");
  const explorer = makeExplorer({ files: [first] });
  explorer.focusedPath = first.path;
  const event = keyEvent(explorer, "ArrowDown");
  event.target = { tagName: "TEXTAREA" };

  assert.equal(explorer.handleTreeKeyDown(event), false);
  assert.equal(event.prevented, false);
  assert.equal(explorer.selectedPaths.size, 0);
});

test("Enter opens the selected files through TabManager in selection order", async () => {
  const first = file("a.js", "/project/a.js");
  const second = file("b.js", "/project/b.js");
  const folder = file("folder", "/project/folder", "folder");
  const explorer = makeExplorer({ files: [first, second, folder] });
  explorer.selectRow(first, {});
  explorer.selectRow(second, { ctrlKey: true });

  explorer.handleTreeKeyDown(keyEvent(explorer, "Enter"));
  await Promise.resolve();
  assert.deepEqual(Array.from(explorer.openedPaths), [first.path, second.path]);

  explorer.selectRow(folder, {});
  assert.equal(await explorer.openSelectedFiles([folder]), false);
  assert.deepEqual(Array.from(explorer.openedPaths), [first.path, second.path]);
});

test("multi-selection context menu only enables opening for file-only selections", () => {
  const buildSelectionContextMenu = loadGlobal(
    "src/js/contextMenu/FileExplorer.ContextMenu.js",
    "buildSelectionContextMenu",
  );
  const files = [file("a.js", "/project/a.js"), file("b.js", "/project/b.js")];
  const explorer = {
    openSelectedFiles(entries) { this.opened = entries; },
    copySelectedPaths(relative, entries) { this.copied = { relative, entries }; },
  };
  const menu = buildSelectionContextMenu(explorer);

  assert.equal(menu.openSelected.enabled(files), true);
  assert.equal(menu.openSelected.enabled([files[0], file("src", "/project/src", "folder")]), false);
  assert.equal(menu.openSelected.enabled([]), false);
  menu.openSelected.callback(files);
  assert.equal(explorer.opened, files);
  menu.copyRelativePaths.callback(files);
  assert.deepEqual(explorer.copied, { relative: true, entries: files });
});

test("grouped operations normalize selected parents and keep separate paths distinct", () => {
  const child = file("a.js", "/project/src/a.js");
  const sibling = file("b.js", "/project/src/b.js");
  const folder = { ...file("src", "/project/src", "folder"), children: [child, sibling] };
  const explorer = makeExplorer({ files: [folder] });
  explorer.rootPath = "/project";

  assert.deepEqual(Array.from(explorer.getNormalizedEntries([folder, child, child, sibling])), [folder]);
  assert.deepEqual(Array.from(explorer.getNormalizedEntries([child, sibling])), [child, sibling]);
  assert.equal(explorer.setClipboard([folder, child], "cut"), true);
  assert.equal(explorer.clipboard.entries.length, 1);
  assert.equal(explorer.isCutPath(explorer.pathKey(folder.path)), true);
});

test("multi-item paste uses one IPC transfer and rebases selected open paths on Cut", async () => {
  const first = file("a.js", "/project/a.js");
  const second = file("b.js", "/project/b.js");
  const destination = file("lib", "/project/lib", "folder");
  const explorer = makeExplorer({ files: [first, second, destination] });
  const transfers = [];
  const updatedPaths = [];
  explorer.fileOperations = {
    async transferEntries(mode, requests) {
      transfers.push({ mode, requests });
      return {
        success: true,
        results: requests.map((request) => ({
          ...request,
          success: true,
        })),
      };
    },
  };
  explorer.editor.tabManager.updateFilePath = async (oldPath, newPath) =>
    updatedPaths.push([oldPath, newPath]);
  explorer.refreshFolders = async () => {};
  explorer.selectedPaths = new Set([first.path, second.path]);
  explorer.setClipboard([first, second], "cut");
  explorer.activeFilePath = first.path;

  assert.equal(await explorer.pasteEntry(destination), true);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].mode, "move");
  assert.deepEqual(Array.from(transfers[0].requests, ({ sourcePath, destinationPath }) => [sourcePath, destinationPath]), [
    [first.path, "/project/lib/a.js"],
    [second.path, "/project/lib/b.js"],
  ]);
  assert.equal(updatedPaths.length, 2);
  assert.equal(explorer.selectedPaths.has("/project/lib/a.js"), true);
  assert.equal(explorer.selectedPaths.has("/project/lib/b.js"), true);
  assert.equal(explorer.activeFilePath, "/project/lib/a.js");
  assert.equal(explorer.clipboard, null);
});

test("Copy includes a dirty open working copy in the new destination only", async () => {
  const source = file("dirty.js", "/project/dirty.js");
  const destination = file("lib", "/project/lib", "folder");
  const explorer = makeExplorer({ files: [source, destination] });
  const dirtyFile = {
    path: source.path,
    isLoaded: true,
    isSaved: false,
    serializeContent: () => "unsaved content",
  };
  explorer.editor.tabManager.getFileByPath = () => dirtyFile;
  explorer.fileOperations = {
    async transferEntries(mode, requests) {
      explorer.transfer = { mode, requests };
      return { success: true, results: requests.map((request) => ({ ...request, success: true })) };
    },
  };
  explorer.refreshFolders = async () => {};
  explorer.setClipboard(source, "copy");

  assert.equal(await explorer.pasteEntry(destination), true);
  assert.equal(explorer.transfer.mode, "copy");
  assert.equal(explorer.transfer.requests[0].workingCopy, "unsaved content");
  assert.equal(dirtyFile.path, source.path);
});

test("internal drag validates folders and rejects files, no-op destinations and descendants", () => {
  const sourceFolder = { ...file("src", "/project/src", "folder"), children: [] };
  const child = file("a.js", "/project/src/a.js");
  sourceFolder.children.push(child);
  const destination = { ...file("lib", "/project/lib", "folder"), children: [] };
  const plainFile = file("readme.md", "/project/readme.md");
  const explorer = makeExplorer({
    files: [sourceFolder, destination, plainFile],
    visibleRows: [
      { file: sourceFolder, depth: 0 },
      { file: destination, depth: 0 },
      { file: plainFile, depth: 0 },
    ],
  });
  explorer.rootPath = "/project";
  const entries = [child];

  assert.equal(explorer.isValidInternalDestination(destination.path, entries), true);
  assert.equal(explorer.isValidInternalDestination("/project", entries), true);
  assert.equal(explorer.isValidInternalDestination(plainFile.path, entries), false);
  assert.equal(explorer.isValidInternalDestination("/project/src", entries), false);
  assert.equal(explorer.isValidInternalDestination("/project/src/deep", [sourceFolder]), false);
});

test("dragging over a folder highlights its mounted subtree and virtual rows inherit the highlight", () => {
  const source = file("source.js", "/project/source.js");
  const destination = { ...file("lib", "/project/lib", "folder"), expanded: true, children: [] };
  const child = file("child.js", "/project/lib/child.js");
  const nestedFolder = { ...file("nested", "/project/lib/nested", "folder"), expanded: true, children: [] };
  const nestedChild = file("deep.js", "/project/lib/nested/deep.js");
  const unrelated = file("other.js", "/project/other.js");
  const files = [source, destination, child, nestedFolder, nestedChild, unrelated];
  const visibleRows = [
    { file: source, depth: 0 },
    { file: destination, depth: 0 },
    { file: child, depth: 1 },
    { file: nestedFolder, depth: 1 },
    { file: nestedChild, depth: 2 },
    { file: unrelated, depth: 0 },
  ];
  const explorer = makeExplorer({ files, visibleRows });
  const makeRow = (entry) => {
    const classes = new Set();
    return {
      dataset: { path: entry.path },
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      hasClass(name) { return classes.has(name); },
    };
  };
  const rows = visibleRows.map(({ file: entry }) => makeRow(entry));
  const rowByPath = new Map(rows.map((row) => [row.dataset.path, row]));
  explorer.treeLayer = {
    children: rows,
    querySelectorAll() {
      return rows.filter((row) => row.hasClass("drop-target") || row.hasClass("drop-target-content"));
    },
  };
  explorer.treeViewport = {
    contains: () => false,
    classList: { add() {}, remove() {} },
    removeAttribute() {},
  };
  explorer.projectHeader = { contains: () => false, classList: { remove() {} } };
  explorer.internalDrag = {
    id: "subtree-highlight",
    rootPath: "/project",
    entries: [source],
    mode: "move",
  };
  const event = {
    dataTransfer: {
      types: ["application/x-nce-file-explorer"],
      getData: () => "",
      dropEffect: "none",
    },
    target: rowByPath.get(destination.path),
    preventDefault() {},
    stopPropagation() {},
  };

  assert.equal(explorer.updateInternalDragTarget(event, destination.path, rowByPath.get(destination.path)), true);
  assert.equal(rowByPath.get(destination.path).hasClass("drop-target"), true);
  for (const entry of [child, nestedFolder, nestedChild])
    assert.equal(rowByPath.get(entry.path).hasClass("drop-target-content"), true, entry.path);
  assert.equal(rowByPath.get(source.path).hasClass("drop-target-content"), false);
  assert.equal(rowByPath.get(unrelated.path).hasClass("drop-target-content"), false);

  const virtualChild = file("offscreen.js", "/project/lib/offscreen.js");
  explorer.visibleRowByPath.set(virtualChild.path, virtualChild);
  assert.equal(explorer.isInternalDropContent(virtualChild.path), true,
    "a row mounted later by the virtual scroller inherits the active folder highlight");
  const fastRows = [];
  explorer.editor.domManager = {
    createFastElement() {
      const classes = new Set();
      const fast = {
        domNode: { dataset: {}, children: [] },
        classes,
        setClassName(value) { value.split(/\s+/).filter(Boolean).forEach((name) => classes.add(name)); },
        setDataset(name, value) { this.domNode.dataset[name] = value; },
        setAttribute(name, value) { this.domNode[name] = value; },
        setCSSVariable() {},
        toggleClass(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
        appendChild(child) { this.domNode.children.push(child?.domNode || child); },
        setTextContent(value) { this.domNode.textContent = value; },
      };
      fastRows.push(fast);
      return fast;
    },
  };
  explorer.getFileIcon = () => "fi fi-rr-document";
  explorer.applyIconColor = () => {};
  explorer.createFileRow(virtualChild, 2);
  assert.equal(fastRows[0].classes.has("drop-target-content"), true,
    "newly rendered virtual rows carry the current subtree highlight class");

  assert.equal(explorer.updateInternalDragTarget(event, source.path, rowByPath.get(source.path)), false);
  assert.equal(rowByPath.get(destination.path).hasClass("drop-target"), false);
  for (const entry of [child, nestedFolder, nestedChild])
    assert.equal(rowByPath.get(entry.path).hasClass("drop-target-content"), false, entry.path);
  assert.equal(explorer.isInternalDropContent(virtualChild.path), false);
});

test("dragging over a file targets and highlights its containing folder", () => {
  const source = file("source.js", "/project/source.js");
  const folder = { ...file("src", "/project/src", "folder"), expanded: true, children: [] };
  const target = file("target.js", "/project/src/target.js");
  const sibling = file("sibling.js", "/project/src/sibling.js");
  const nestedFolder = { ...file("nested", "/project/src/nested", "folder"), expanded: true, children: [] };
  const nestedFile = file("deep.js", "/project/src/nested/deep.js");
  const rootTarget = file("root-target.js", "/project/root-target.js");
  const files = [source, folder, target, sibling, nestedFolder, nestedFile, rootTarget];
  const visibleRows = files.map((entry, index) => ({
    file: entry,
    depth: [2, 3, 4].includes(index) ? 1 : index === 5 ? 2 : 0,
  }));
  const explorer = makeExplorer({ files, visibleRows });
  const makeRow = (entry) => {
    const classes = new Set();
    return {
      dataset: { path: entry.path },
      classes,
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
        toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
      },
      setAttribute() {},
    };
  };
  const rows = files.map(makeRow);
  const rowByPath = new Map(rows.map((row) => [row.dataset.path, row]));
  const highlightedRows = () => rows.filter((row) =>
    row.classList.contains("drop-target") || row.classList.contains("drop-target-content"),
  );
  explorer.treeLayer = {
    children: rows,
    querySelectorAll(selector) {
      return selector === ".file-item" ? rows : highlightedRows();
    },
  };
  explorer.treeViewport = {
    contains(targetNode) { return rows.includes(targetNode); },
    classList: { add() {}, remove() {} },
    setAttribute() {},
    removeAttribute() {},
  };
  explorer.projectHeader = { contains: () => false, classList: { add() {}, remove() {} } };
  explorer.internalDrag = {
    id: "file-parent-target",
    rootPath: "/project",
    entries: [source],
    mode: "move",
  };
  const dataTransfer = {
    types: ["application/x-nce-file-explorer"],
    getData: () => JSON.stringify({ id: "file-parent-target" }),
    dropEffect: "none",
  };
  const eventFor = (targetRow) => ({
    dataTransfer,
    target: { closest: () => targetRow },
    preventDefault() {},
    stopPropagation() {},
  });
  let destination = null;
  explorer.transferEntriesTo = (_entries, path) => { destination = path; };

  explorer.handleInternalDragOver(eventFor(rowByPath.get(target.path)));
  assert.equal(rowByPath.get(folder.path).classList.contains("drop-target"), true);
  for (const entry of [target, sibling, nestedFolder, nestedFile])
    assert.equal(rowByPath.get(entry.path).classList.contains("drop-target-content"), true, entry.path);
  assert.equal(rowByPath.get(source.path).classList.contains("drop-target-content"), false);
  assert.equal(rowByPath.get(rootTarget.path).classList.contains("drop-target-content"), false);

  assert.equal(explorer.handleInternalDrop(eventFor(rowByPath.get(target.path))), true);
  assert.equal(destination, folder.path);

  explorer.internalDrag = {
    id: "root-file-parent-target",
    rootPath: "/project",
    entries: [target],
    mode: "move",
  };
  dataTransfer.getData = () => JSON.stringify({ id: "root-file-parent-target" });
  explorer.handleInternalDragOver(eventFor(rowByPath.get(rootTarget.path)));
  for (const entry of files)
    assert.equal(rowByPath.get(entry.path).classList.contains("drop-target-content"), true, entry.path);
  explorer.handleInternalDrop(eventFor(rowByPath.get(rootTarget.path)));
  assert.equal(destination, "/project");
});

test("internal drag honors platform copy modifiers and routes a valid drop through batch transfer", () => {
  const source = file("a.js", "/project/a.js");
  const destination = { ...file("lib", "/project/lib", "folder"), children: [] };
  const explorer = makeExplorer({ files: [source, destination] });
  explorer.visibleRows = [{ file: source, depth: 0 }, { file: destination, depth: 0 }];
  explorer.visibleRowIndexByPath = new Map(explorer.visibleRows
    .map(({ file: entry }, index) => [NCEPath.comparisonKey(entry.path), index]));
  explorer.projectHeader = { classList: { remove() {} } };
  explorer.treeViewport = {
    contains: () => false,
    setAttribute() {},
    removeAttribute() {},
    classList: { remove() {} },
  };
  explorer.treeLayer = { querySelectorAll: () => [] };
  explorer.workspaceSwitching = false;
  explorer.internalDrag = {
    id: "drag-1",
    rootPath: "/project",
    entries: [source],
    mode: "move",
  };
  let transfer = null;
  explorer.transferEntriesTo = (...args) => { transfer = args; };
  const dataTransfer = {
    types: ["application/x-nce-file-explorer"],
    getData: () => JSON.stringify({ id: "drag-1" }),
    dropEffect: "none",
  };
  const event = {
    dataTransfer,
    ctrlKey: true,
    preventDefault() {},
    stopPropagation() {},
  };

  assert.equal(explorer.getInternalDropMode({ ctrlKey: true }), "copy");
  assert.equal(explorer.getInternalDropMode({ ctrlKey: false }), "move");
  assert.equal(explorer.handleInternalDrop(event, destination.path), true);
  assert.equal(dataTransfer.dropEffect, "copy");
  assert.equal(transfer[0][0], source);
  assert.equal(transfer[1], destination.path);
  assert.equal(transfer[2], "copy");
  assert.equal(explorer.internalDrag, null);
});

test("invalid internal drop is consumed with dropEffect none and performs no operation", () => {
  const sourceFolder = { ...file("src", "/project/src", "folder"), children: [] };
  const child = file("a.js", "/project/src/a.js");
  const explorer = makeExplorer({ files: [sourceFolder] });
  explorer.projectHeader = { classList: { remove() {} } };
  explorer.treeViewport = { setAttribute() {}, removeAttribute() {}, classList: { remove() {} } };
  explorer.treeLayer = { querySelectorAll: () => [] };
  explorer.internalDrag = {
    id: "drag-2", rootPath: "/project", entries: [sourceFolder], mode: "move",
  };
  explorer.transferEntriesTo = () => assert.fail("invalid drops must not transfer files");
  const dataTransfer = {
    types: ["application/x-nce-file-explorer"],
    getData: () => JSON.stringify({ id: "drag-2" }),
    dropEffect: "move",
  };
  const event = { dataTransfer, preventDefault() {}, stopPropagation() {} };

  assert.equal(explorer.handleInternalDrop(event, child.path), true);
  assert.equal(dataTransfer.dropEffect, "none");
});

test("Output Editor opens only file selections and silently rejects folders", async () => {
  const first = file("a.js", "/project/a.js");
  const second = file("b.js", "/project/b.js");
  const folder = { ...file("src", "/project/src", "folder"), children: [] };
  const explorer = makeExplorer({ files: [first, second, folder] });
  explorer.internalDrag = {
    id: "open-files", rootPath: "/project", entries: [first, second], mode: "move",
  };
  const feedback = [];
  explorer.outputDropZone = {};
  explorer.editor.externalFileDropController = {
    showOpenFilesFeedback(count) { feedback.push(["show", count]); },
    hideOpenFilesFeedback() { feedback.push(["hide"]); },
  };
  const dataTransfer = {
    types: ["application/x-nce-file-explorer"],
    getData: () => JSON.stringify({ id: "open-files" }),
    dropEffect: "none",
  };
  const overEvent = {
    dataTransfer,
    currentTarget: explorer.outputDropZone,
    target: {},
    preventDefault() {},
    stopPropagation() {},
  };
  explorer.handleInternalOpenDragOver(overEvent);
  assert.equal(dataTransfer.dropEffect, "copy");
  assert.deepEqual(feedback[0], ["show", 2]);

  let prevented = false;
  const dropEvent = {
    dataTransfer,
    preventDefault() { prevented = true; },
    stopPropagation() {},
  };
  explorer.handleInternalOpenDrop(dropEvent);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.deepEqual(explorer.openedPaths, [first.path, second.path]);
  assert.equal(explorer.internalDrag, null);

  explorer.internalDrag = {
    id: "open-folder", rootPath: "/project", entries: [folder], mode: "move",
  };
  dataTransfer.getData = () => JSON.stringify({ id: "open-folder" });
  explorer.handleInternalOpenDragOver(overEvent);
  assert.equal(dataTransfer.dropEffect, "none");
  assert.deepEqual(feedback.at(-1), ["hide"]);
  explorer.openedPaths = [];
  explorer.handleInternalOpenDrop(dropEvent);
  assert.deepEqual(explorer.openedPaths, []);
});

test("Output Editor rejects mixed selections without opening any file", () => {
  const source = file("a.js", "/project/a.js");
  const folder = { ...file("src", "/project/src", "folder"), children: [] };
  const explorer = makeExplorer({ files: [source, folder] });
  explorer.internalDrag = {
    id: "mixed", rootPath: "/project", entries: [source, folder], mode: "move",
  };
  const dataTransfer = {
    types: ["application/x-nce-file-explorer"],
    getData: () => JSON.stringify({ id: "mixed" }),
    dropEffect: "copy",
  };
  explorer.handleInternalOpenDrop({
    dataTransfer,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(dataTransfer.dropEffect, "none");
  assert.deepEqual(explorer.openedPaths, undefined);
});
