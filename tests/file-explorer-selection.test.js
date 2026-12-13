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
  explorer.editor = { api: { platform } };
  explorer.files = files;
  explorer.visibleRows = visibleRows || files.map((file) => ({ file, depth: 0 }));
  explorer.selectedPaths = new Set();
  explorer.selectionAnchorPath = null;
  explorer.focusedPath = null;
  explorer.activeFilePath = files[0]?.path || null;
  return explorer;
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
