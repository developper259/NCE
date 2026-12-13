const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");
const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");

test("openFilePaths keeps order, removes duplicate paths and reuses open tabs", async () => {
  class FileNode {
    constructor(editor, id, name, path) {
      Object.assign(this, { editor, id, name, path, type: "file" });
    }
  }
  const TabManager = loadGlobal(
    "src/js/manager/TabManager.js",
    "tabManager",
    {
      NCEPath,
      FileNode,
      TAB_TYPES: { FILE: "file" },
    },
  );
  const existing = { id: 1, name: "open.js", path: "/project/open.js", type: "file" };
  const manager = Object.assign(Object.create(TabManager.prototype), {
    editor: {},
    tabs: [existing],
    idCounter: 1,
    opened: null,
    async openFiles(files, focus) {
      this.opened = { files, focus };
      return files.at(-1);
    },
  });

  await manager.openFilePaths([
    "/project/open.js",
    "/project/new.js",
    "/project/new.js",
  ]);

  assert.equal(manager.opened.focus, true);
  assert.equal(manager.opened.files.length, 2);
  assert.equal(manager.opened.files[0], existing);
  assert.equal(manager.opened.files[1].path, "/project/new.js");
  assert.equal(manager.opened.files[1].name, "new.js");
});

