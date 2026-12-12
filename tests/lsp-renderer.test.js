const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadGlobal } = require("./helpers/runtime");

const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");

test("menu LSP availability follows only ready capabilities for the active document routes", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const firstFile = { id: 1, path: "/workspace/a.ts", contentGeneration: 3 };
  const secondFile = { id: 2, path: "/workspace/b.ts", contentGeneration: 1 };
  const firstRecord = {
    filePath: firstFile.path,
    generation: firstFile.contentGeneration,
    servers: [
      { serverId: "typescript", root: "/workspace" },
      { serverId: "eslint", root: "/workspace" },
    ],
  };
  const controller = Object.assign(Object.create(LspController.prototype), {
    api: { openDocument() { assert.fail("menu state must not request LSP data"); } },
    editor: { tabManager: { activeFile: firstFile } },
    documents: new Map([[firstFile.id, firstRecord]]),
    status: {
      enabled: true,
      sessions: [
        {
          serverId: "typescript", root: "/workspace", state: "ready",
          capabilities: { definition: true, declaration: false, implementation: false },
        },
        {
          serverId: "eslint", root: "/workspace", state: "initializing",
          capabilities: { definition: true, declaration: true, implementation: true },
        },
        {
          serverId: "other-workspace", root: "/elsewhere", state: "ready",
          capabilities: { implementation: true },
        },
      ],
    },
  });

  let availability = controller.getMenuCapabilities();
  assert.equal(availability.lsp_definition, true);
  assert.equal(availability.lsp_declaration, false);
  assert.equal(availability.lsp_implementation, false);

  controller.status.sessions[1].state = "ready";
  availability = controller.getMenuCapabilities();
  assert.equal(availability.lsp_declaration, true);
  assert.equal(availability.lsp_implementation, true);

  controller.editor.tabManager.activeFile = secondFile;
  assert.equal(controller.getMenuCapabilities().lsp_definition, false);
  controller.editor.tabManager.activeFile = firstFile;
  firstRecord.generation += 1;
  assert.equal(controller.getMenuCapabilities().lsp_definition, false);
});

test("menu LSP availability is disabled without an enabled ready service", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const file = { id: 1, path: "/workspace/a.py", contentGeneration: 1 };
  const record = {
    filePath: file.path,
    generation: 1,
    servers: [{ serverId: "python", root: "/workspace" }],
  };
  const controller = Object.assign(Object.create(LspController.prototype), {
    api: {},
    editor: { tabManager: { activeFile: file } },
    documents: new Map([[file.id, record]]),
    status: {
      enabled: false,
      sessions: [{
        serverId: "python", root: "/workspace", state: "ready",
        capabilities: { definition: true },
      }],
    },
  });
  assert.equal(controller.getMenuCapabilities().lsp_definition, false);
  controller.status.enabled = true;
  controller.status.sessions[0].state = "starting";
  assert.equal(controller.getMenuCapabilities().lsp_definition, false);
});

test("Edit and Go menu enablement follows each supported active-document capability", () => {
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const capabilities = {
    lsp_definition: true,
    lsp_declaration: false,
    lsp_type_definition: false,
    lsp_implementation: true,
    lsp_references: false,
    lsp_document_symbols: false,
    lsp_workspace_symbols: true,
    lsp_rename: true,
    lsp_format_document: false,
    lsp_code_action: true,
  };
  const binding = Object.assign(Object.create(KeyBinding.prototype), {
    editor: {
      tabManager: { activeTab: null, activeFile: null },
      lspController: {
        getMenuCapabilities: () => capabilities,
        showProblems() {},
      },
    },
    fileActions: new Set(),
  });
  assert.equal(binding.isMenuActionEnabled("lsp_definition"), true);
  assert.equal(binding.isMenuActionEnabled("lsp_declaration"), false);
  assert.equal(binding.isMenuActionEnabled("lsp_implementation"), true);
  assert.equal(binding.isMenuActionEnabled("lsp_rename"), true);
  assert.equal(binding.isMenuActionEnabled("lsp_format_document"), false);
  assert.equal(binding.isMenuActionEnabled("lsp_code_action"), true);
  assert.equal(binding.isMenuActionEnabled("lsp_show_problems"), true,
    "Problems opens the workspace panel even with no active file or diagnostic");
  assert.equal(binding.isActionEnabled("lsp_declaration"), true,
    "existing command-palette and shortcut dispatch remain available outside menu filtering");
  capabilities.lsp_code_action = false;
  assert.equal(binding.isMenuActionEnabled("lsp_code_action"), false,
    "menu state reflects capability removal without an extra server request");
});

test("renderer menu context marks Code Actions shortcut only when it wins resolution", () => {
  const KeyBinding = loadGlobal("src/js/addon/KeyBinding.js", "KeyBinding");
  const binding = Object.assign(Object.create(KeyBinding.prototype), {
    editor: {
      tabManager: { activeTab: null, activeFile: null, canCycleTabs: false },
      lspController: { getMenuCapabilities: () => ({ lsp_code_action: true }) },
      keyBindingManager: {
        getEffectiveShortcut: (action) => action === "lsp_code_action" ? "Mod+." : null,
      },
    },
    fileActions: new Set(),
  });
  assert.equal(binding.getMenuContext().effectiveShortcuts.lsp_code_action, true);
  binding.editor.keyBindingManager.getEffectiveShortcut = () => null;
  assert.equal(binding.getMenuContext().effectiveShortcuts.lsp_code_action, false,
    "a user-configured competing shortcut remains owned by the existing resolver");
});

test("LSP popup placement stays inside the visible editor and flips above near its bottom", () => {
  const LspPopover = loadGlobal("src/js/lsp/LspPopover.js", "LspPopover");
  const root = { left: 0, top: 0, right: 1000, bottom: 800 };
  const viewport = { left: 100, top: 50, right: 800, bottom: 700 };
  const position = LspPopover.calculatePosition({
    root,
    viewport,
    anchor: { left: 400, right: 420, top: 400, bottom: 420 },
    width: 300,
    height: 80,
  });
  assert.deepEqual(plain(position), {
    left: 400,
    top: 426,
    maxWidth: 560,
    maxHeight: 266,
    placement: "below",
  });

  const nearBottom = LspPopover.calculatePosition({
    root,
    viewport,
    anchor: { left: 700, right: 720, top: 660, bottom: 680 },
    width: 200,
    height: 100,
  });
  assert.equal(nearBottom.placement, "above");
  assert.equal(nearBottom.left + 200, 792);
  assert.equal(nearBottom.top, 554);
});

test("LSP popup placement constrains long content to a narrow editor viewport", () => {
  const LspPopover = loadGlobal("src/js/lsp/LspPopover.js", "LspPopover");
  const position = LspPopover.calculatePosition({
    root: { left: 0, top: 0, right: 1000, bottom: 800 },
    viewport: { left: 30, top: 20, right: 200, bottom: 130 },
    anchor: { left: 150, right: 150, top: 70, bottom: 80 },
    width: 500,
    height: 300,
    maxWidth: 560,
    maxHeight: 480,
  });
  assert.equal(position.maxWidth, 154);
  assert.equal(position.maxHeight, 36);
  assert.equal(position.placement, "below");
  assert.equal(position.left, 38);
  assert.equal(position.top, 86);
});

test("shared LSP popup sizing caps content and repositions after measuring", () => {
  const LspPopover = loadGlobal("src/js/lsp/LspPopover.js", "LspPopover");
  const editor = {
    mainSection: {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }),
    },
    editorOBJ: {
      getBoundingClientRect: () => ({ left: 200, top: 100, right: 500, bottom: 300 }),
    },
  };
  const style = {};
  const element = {
    style,
    getBoundingClientRect() {
      return {
        width: Math.min(500, Number.parseFloat(style.maxWidth) || 500),
        height: Math.min(400, Number.parseFloat(style.maxHeight) || 400),
      };
    },
  };
  assert.equal(LspPopover.positionElement(element, editor, {
    left: 470,
    right: 470,
    top: 260,
    bottom: 275,
  }), true);
  assert.equal(style.maxWidth, "284px");
  assert.equal(style.maxHeight, "146px");
  assert.equal(style.left, "208px");
  assert.equal(style.top, "108px");
});

test("LSP help popups choose a free placement before overlapping another widget", () => {
  const LspPopover = loadGlobal("src/js/lsp/LspPopover.js", "LspPopover");
  const editor = {
    mainSection: {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }),
    },
    editorOBJ: {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }),
    },
  };
  const style = {};
  const element = {
    style,
    getBoundingClientRect() {
      return {
        left: Number.parseFloat(style.left) || 0,
        top: Number.parseFloat(style.top) || 0,
        right: (Number.parseFloat(style.left) || 0) + 200,
        bottom: (Number.parseFloat(style.top) || 0) + 80,
        width: 200,
        height: 80,
      };
    },
  };
  const completion = {
    hidden: false,
    getBoundingClientRect: () => ({ left: 350, top: 420, right: 650, bottom: 520, width: 300, height: 100 }),
  };
  assert.equal(LspPopover.positionElement(element, editor, {
    left: 400,
    right: 420,
    top: 400,
    bottom: 420,
  }, { avoid: [completion] }), true);
  assert.equal(style.top, "314px", "the hover/help popup flips above the completion list");
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeFile(text, { finalNewline = true } = {}) {
  const lines = text.split("\n");
  if (finalNewline && lines[lines.length - 1] === "") lines.pop();
  return {
    lines: lines.map((value) => ({ getText: () => value })),
    hasFinalNewline: finalNewline,
  };
}

test("document text matches the edited buffer and exposes LSP positions", () => {
  assert.equal(LspPositions.documentText(makeFile("a\nb")), "a\nb\n");
  assert.equal(LspPositions.documentText(makeFile("a\nb", { finalNewline: false })), "a\nb");
  assert.deepEqual(plain(LspPositions.position(3, 2)), { line: 2, character: 2 });
  assert.deepEqual(plain(LspPositions.range({ row: 1, column: 0 }, { row: 2, column: 3 })), {
    start: { line: 0, character: 0 },
    end: { line: 1, character: 3 },
  });
  assert.deepEqual(
    plain(LspPositions.editorRange({
      start: { line: 1, character: 4 },
      end: { line: 9, character: 2 },
    }, 3)),
    {
      start: { row: 2, column: 4 },
      end: { row: 3, column: 2 },
    },
  );
});

test("edit payloads produce minimal incremental changes", () => {
  const file = makeFile("const value = 1;\nnext");
  assert.deepEqual(plain(LspPositions.changeForEdit(file, {
    beforeRow: 1,
    beforeColumn: 6,
    beforeText: "value",
    afterText: "answer",
  })), [{
    range: {
      start: { line: 0, character: 6 },
      end: { line: 0, character: 11 },
    },
    text: "answer",
  }]);

  assert.deepEqual(plain(LspPositions.changeForEdit(file, {
    beforeRow: 1,
    beforeColumn: 0,
    beforeText: "a\nb\nc",
    afterText: "x",
  })), [{
    range: {
      start: { line: 0, character: 0 },
      end: { line: 2, character: 1 },
    },
    text: "x",
  }]);

  assert.deepEqual(plain(LspPositions.changeForEdit(file, {
    batch: true,
    beforeText: "ignored",
    afterText: "ignored",
  })), [{ text: "const value = 1;\nnext\n" }]);
});

test("word ranges respect Unicode letters and punctuation", () => {
  assert.deepEqual(plain(LspPositions.wordRangeAt("const café = 1", 9)), {
    start: 6,
    end: 10,
    text: "café",
  });
  assert.equal(LspPositions.isWordCharacter("é"), true);
  assert.equal(LspPositions.isWordCharacter("."), false);
  assert.deepEqual(plain(LspPositions.wordRangeAt("value.", 4)), {
    start: 0,
    end: 5,
    text: "value",
  });
});

test("renderer applies workspace resource operations through file APIs", async () => {
  const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { NCEPath });
  const calls = [];
  const controller = Object.create(LspController.prototype);
  controller.notify = (message, level) => calls.push(["notify", level, message]);
  controller.editor = {
    api: {
      async createFile(...args) { calls.push(["create", ...args]); return { success: true }; },
      async renameEntry(...args) { calls.push(["rename", ...args]); return { success: true }; },
      async moveToTrash(...args) { calls.push(["delete", ...args]); return { success: true }; },
    },
    tabManager: {
      async updateFilePath(...args) { calls.push(["rename-tab", ...args]); },
      markFileAsDeleted(...args) { calls.push(["delete-tab", ...args]); },
    },
  };
  assert.equal(await controller.applyResourceOperations({
    resources: [
      { kind: "create", path: "/ws/created.ts", uri: "file:///ws/created.ts" },
      { kind: "rename", path: "/ws/renamed.ts", uri: "file:///ws/renamed.ts", oldPath: "/ws/main.ts", oldUri: "file:///ws/main.ts" },
      { kind: "delete", path: "/ws/old.ts", uri: "file:///ws/old.ts" },
    ],
  }), true);
  assert.deepEqual(plain(calls), [
    ["create", "/ws", "created.ts", "", false],
    ["rename", "/ws/main.ts", "/ws/renamed.ts"],
    ["rename-tab", "/ws/main.ts", "/ws/renamed.ts"],
    ["delete", "/ws/old.ts"],
    ["delete-tab", "/ws/old.ts"],
  ]);
  controller.editor.api.createFile = async () => ({
    success: false,
    code: "PERMISSION_DENIED",
    error: "denied",
  });
  assert.equal(await controller.applyResourceOperations({
    resources: [{ kind: "create", path: "/ws/blocked.ts", uri: "file:///ws/blocked.ts" }],
  }), false);
  assert.deepEqual(calls.at(-1), ["notify", "error", "denied"]);
});

test("renderer derives completion and signature trigger characters from session status", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  controller.status = {
    sessions: [
      {
        state: "ready",
        capabilities: {
          completionTriggerCharacters: [".", "<"],
          signatureHelpTriggerCharacters: ["(", ","],
        },
      },
      {
        state: "failed",
        capabilities: {
          completionTriggerCharacters: ["ignored"],
          signatureHelpTriggerCharacters: ["ignored"],
        },
      },
    ],
  };
  assert.deepEqual(plain(controller.getTriggerCharacters("completion")), [".", "<"]);
  assert.deepEqual(plain(controller.getTriggerCharacters("signature")), ["(", ","]);
  controller.status = { sessions: [] };
  assert.deepEqual(plain(controller.getTriggerCharacters("completion")), ["."]);
});

test("typed trigger characters dispatch without throwing on ready sessions", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = { id: 1, path: "/ws/main.ts", lines: makeFile("main").lines };
  const scheduled = [];
  const controller = Object.create(LspController.prototype);
  controller.status = {
    sessions: [{
      state: "ready",
      capabilities: {
        completionTriggerCharacters: [".", "'", '"', "`"],
        signatureHelpTriggerCharacters: ["("],
      },
    }],
  };
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[file.id, { path: file.path }]]);
  controller.completionWidget = { isVisible: false };
  controller.signaturePopover = { isVisible: false };
  controller.queueChange = () => {};
  controller.scheduleAutoCompletion = (_file, character) => scheduled.push(["completion", character]);
  controller.scheduleSignatureHelp = () => scheduled.push(["signature"]);
  controller.hideHover = () => {};
  controller.handleChange({ afterText: ".", beforeText: "" });
  controller.handleChange({ afterText: "(", beforeText: "" });
  controller.handleChange({ afterText: "'", beforeText: "" });
  controller.handleChange({ afterText: '"', beforeText: "" });
  controller.handleChange({ afterText: "`", beforeText: "" });
  controller.handleChange({ afterText: "x", beforeText: "" });
  // A plain identifier character now triggers too: relying on the server's
  // trigger characters alone meant typing `con`, `cons`, `conso` never asked
  // for suggestions. Quotes and backticks still do not trigger.
  assert.deepEqual(scheduled, [["completion", "."], ["signature"], ["completion", "x"]]);
});

test("completion ignores dots typed inside quoted strings", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const makeBuffer = (text, column) => ({
    id: 1,
    path: "/ws/main.ts",
    row: 1,
    column,
    lines: makeFile(text).lines,
  });
  const quoted = makeBuffer("const value = 'a.b';", 17);
  const plain = makeBuffer("value.", 6);
  const scheduled = [];
  controller.status = {
    sessions: [{
      state: "ready",
      capabilities: { completionTriggerCharacters: ["."], signatureHelpTriggerCharacters: [] },
    }],
  };
  controller.editor = { tabManager: { activeFile: quoted } };
  controller.documents = new Map([[1, { path: "/ws/main.ts" }]]);
  controller.completionWidget = { isVisible: false };
  controller.signaturePopover = { isVisible: false };
  controller.queueChange = () => {};
  controller.scheduleAutoCompletion = (_file, character) => scheduled.push(character);
  controller.scheduleSignatureHelp = () => {};
  controller.hideHover = () => {};

  controller.handleChange({ afterText: ".", beforeText: "" });
  assert.deepEqual(scheduled, []);

  controller.editor.tabManager.activeFile = plain;
  controller.handleChange({ afterText: ".", beforeText: "" });
  assert.deepEqual(scheduled, ["."]);
});

test("workspace edits wait for file loading and skip identical text", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const events = [];
  const file = {
    id: 1,
    path: "/ws/main.ts",
    lines: ["const value = 1;", ""].map((text) => ({ getText: () => text })),
    loadingState: { status: "loading" },
  };
  const editor = {
    tabManager: {
      activeFile: null,
      tabs: [],
      get files() {
        return this.tabs;
      },
      async openFileWithPath() {
        events.push("open");
        editor.tabManager.tabs.push(file);
        return file;
      },
      async setFocusTab(target) {
        events.push("focus");
        editor.tabManager.activeFile = target;
      },
    },
    fileLoader: {
      async waitForFileLoaded(target) {
        events.push(["loaded", target.loadingState?.status]);
        target.loadingState = { status: "loaded" };
      },
    },
    writerController: {
      applyRangeEdit(start, end, text, options) {
        events.push(["edit", start.column, end.column, text, options.source]);
        const current = file.lines[start.row - 1].getText();
        const next = current.slice(0, start.column) + text + current.slice(end.column);
        file.lines[start.row - 1] = { getText: () => next };
        return { row: start.row, column: start.column + text.length };
      },
    },
  };
  const controller = Object.create(LspController.prototype);
  controller.editor = editor;
  controller.documents = new Map();
  controller.editQueue = Promise.resolve(true);
  controller.notify = (message, level) => events.push(["notify", level, message]);
  assert.equal(await controller.applyWorkspaceEditNow({
    files: [{
      path: file.path,
      edits: [{
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 16 } },
        newText: "const value = 1;",
      }],
    }],
  }), true);
  assert.deepEqual(events, [
    "open",
    "focus",
    ["loaded", "loading"],
  ]);
  assert.equal(await controller.applyWorkspaceEditNow({
    files: [{
      path: file.path,
      edits: [{
        range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
        newText: "answer",
      }],
    }],
  }), true);
  assert.deepEqual(events.slice(-2), [
    ["loaded", "loaded"],
    ["edit", 6, 11, "answer", "lsp.edit"],
  ]);
  assert.equal(file.lines[0].getText(), "const answer = 1;");
});

test("renderer bundles and preload expose the LSP integration", () => {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "src/js/main/renderer-scripts.json"),
    "utf8",
  ));
  for (const script of [
    "js/lsp/LspPositions.js",
    "js/lsp/LspPopover.js",
    "js/lsp/LspCompletionWidget.js",
    "js/lsp/ProblemsPanel.js",
    "js/lsp/LspController.js",
  ]) {
    assert.ok(manifest.includes(script), `${script} is bundled`);
    assert.ok(
      manifest.indexOf(script) < manifest.indexOf("js/main/Editor.js"),
      `${script} loads before the editor`,
    );
  }
  const preload = fs.readFileSync(
    path.join(__dirname, "..", "src/js/main/Preload.js"),
    "utf8",
  );
  for (const channel of [
    "Lsp:status", "Lsp:openDocument", "Lsp:changeDocument", "Lsp:saveDocument",
    "Lsp:closeDocument", "Lsp:completion", "Lsp:hover", "Lsp:definition",
    "Lsp:references", "Lsp:rename", "Lsp:codeActions", "Lsp:format",
    "Lsp:documentSymbols", "Lsp:workspaceSymbols", "Lsp:signatureHelp",
    "Lsp:restartServer", "Lsp:resolveCompletion", "Lsp:applyEditResult",
  ]) assert.match(preload, new RegExp(`"${channel}"`), `preload exposes ${channel}`);
  assert.match(preload, /ipcRenderer\.removeListener\("Lsp:diagnostics"/);
  assert.match(preload, /ipcRenderer\.removeListener\("Lsp:status"/);
  assert.match(preload, /ipcRenderer\.removeListener\("Lsp:applyEditRequest"/);
  assert.match(preload, /ipcRenderer\.removeListener\("Lsp:progress"/);
  assert.match(preload, /ipcRenderer\.removeListener\("Lsp:message"/);
  const editor = fs.readFileSync(
    path.join(__dirname, "..", "src/js/main/Editor.js"),
    "utf8",
  );
  assert.match(editor, /new LspController\(this\)/);
  assert.match(editor, /lspController\?\.destroy/);
  const lineController = fs.readFileSync(
    path.join(__dirname, "..", "src/js/controller/LineController.js"),
    "utf8",
  );
  assert.match(lineController, /diagnosticsOutputFast/);
  assert.match(lineController, /refreshDiagnosticsOverlay/);
});

test("completion opens the document before the first request", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = {
    id: 7,
    path: "/ws/main.ts",
    row: 1,
    column: 3,
    editVersion: 0,
    lines: makeFile("cons").lines,
  };
  let shown = null;
  let completionPath = null;
  const controller = Object.create(LspController.prototype);
  controller.editor = { tabManager: { activeFile: file }, cD: null };
  controller.api = {
    async completion(payload) {
      completionPath = payload.path;
      return { success: true, items: [{ label: "console" }] };
    },
  };
  controller.documents = new Map();
  controller.changeQueues = new Map();
  controller.syncGeneration = 0;
  controller.ensureDocument = async (target) => {
    controller.documents.set(target.id, {
      fileId: target.id,
      filePath: target.path,
      path: target.path,
      generation: target.contentGeneration,
    });
  };
  controller.requestToken = 0;
  controller.completionWidget = { show: (options) => { shown = options; } };
  controller.notify = () => {};

  const result = await controller.requestCompletion(1);

  assert.equal(result.success, true);
  assert.equal(completionPath, "/ws/main.ts");
  assert.equal(shown.items[0].label, "console");
  assert.equal(shown.session.file, file);
  assert.equal(shown.session.triggerColumn, 0);
  assert.equal(shown.prefix, "con");
});

test("quick panel ownership pauses completion key handling", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  let hidden = 0;
  let handled = 0;
  let invalidated = 0;
  controller.completionWidget = {
    isVisible: true,
    hide() { hidden += 1; this.isVisible = false; },
    handleKeyDown() { handled += 1; return true; },
  };
  controller.invalidateCompletion = () => { invalidated += 1; controller.completionWidget.hide(); };
  controller.hoverPopover = { isVisible: false };
  controller.signaturePopover = { isVisible: false };
  controller.editor = { quickPanel: { isOpen: () => true } };
  controller.handleKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  assert.equal(hidden, 1);
  assert.equal(invalidated, 1);
  assert.equal(handled, 0);

  controller.editor.quickPanel = { isOpen: () => false };
  controller.completionWidget.isVisible = true;
  controller.handleKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  assert.equal(handled, 1);
});

test("empty completion opens the suggestion menu without notifying", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = {
    id: 8,
    path: "/ws/main.ts",
    row: 1,
    column: 0,
    editVersion: 0,
    lines: makeFile("").lines,
  };
  let shown = null;
  const notifications = [];
  const controller = Object.create(LspController.prototype);
  controller.editor = { tabManager: { activeFile: file }, cD: null };
  controller.api = { completion: async () => ({ success: true, items: [] }) };
  controller.documents = new Map([[file.id, {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  }]]);
  controller.changeQueues = new Map();
  controller.syncGeneration = 0;
  controller.requestToken = 0;
  controller.completionWidget = { show: (options) => { shown = options; }, isVisible: true };
  controller.notify = (message, level) => notifications.push([level, message]);

  const result = await controller.requestCompletion(1);

  assert.equal(result.success, true);
  assert.equal(shown.items.length, 0);
  assert.equal(shown.session.record.path, file.path);
  assert.deepEqual(notifications, []);
});

test("passive completion yields navigation keys while explicit completion owns its list keys", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const widget = Object.create(LspCompletionWidget.prototype);
  widget.element = { hidden: false };
  widget.visibleItems = [{}];
  widget.session = { interactionMode: "passive" };
  let hidden = 0;
  let moved = 0;
  let accepted = 0;
  widget.hide = () => { hidden += 1; };
  widget.move = () => { moved += 1; };
  widget.acceptSelected = () => { accepted += 1; };
  const event = () => {
    const result = { prevented: false, stopped: false };
    result.preventDefault = () => { result.prevented = true; };
    result.stopPropagation = () => { result.stopped = true; };
    return result;
  };

  const passiveArrow = event();
  assert.equal(widget.handleKeyDown({ key: "ArrowDown", ...passiveArrow }), false);
  assert.equal(passiveArrow.prevented, false);
  assert.equal(passiveArrow.stopped, false);
  assert.equal(hidden, 1, "navigation dismisses a passive list");

  widget.session = { interactionMode: "explicit" };
  const explicitArrow = event();
  assert.equal(widget.handleKeyDown({ key: "ArrowDown", ...explicitArrow }), true);
  assert.equal(explicitArrow.prevented, true);
  assert.equal(moved, 1);
  const horizontal = event();
  assert.equal(widget.handleKeyDown({ key: "ArrowLeft", ...horizontal }), false);
  assert.equal(horizontal.prevented, false, "horizontal navigation remains with the editor");
  const enter = event();
  assert.equal(widget.handleKeyDown({ key: "Enter", ...enter }), true);
  assert.equal(accepted, 1);
  const escape = event();
  assert.equal(widget.handleKeyDown({ key: "Escape", ...escape }), true);
});

async function applyCompletionEdits(text, column, item, resolvedItem = null) {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = {
    id: 9,
    path: "/ws/main.ts",
    row: 1,
    column,
    editVersion: 0,
    lines: makeFile(text).lines,
  };
  const record = { path: file.path };
  const edits = [];
  const controller = Object.create(LspController.prototype);
  controller.editor = {
    tabManager: { activeFile: file },
    writerController: {
      applyRangeEdit(start, end, value, options) {
        edits.push({ start, end, text: value, options });
      },
    },
  };
  controller.documents = new Map([[file.id, record]]);
  controller.api = resolvedItem
    ? { resolveCompletion: async () => ({ success: true, item: resolvedItem }) }
    : {};
  await controller.applyCompletion(item, { file, record, editVersion: 0 });
  return edits;
}

function applyTextEdits(text, edits) {
  let result = text;
  for (const edit of [...edits].sort((left, right) =>
    right.start.column - left.start.column)) {
    result = result.slice(0, edit.start.column) + edit.text + result.slice(edit.end.column);
  }
  return result;
}

test("member completion keeps the dot when resolve omits the text edit", async () => {
  const edits = await applyCompletionEdits("t.", 2, {
    id: "item-1",
    label: "print",
    source: "typescript-language-server",
    textEdit: {
      range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } },
      newText: ".print",
    },
  }, {
    label: "print",
    detail: "(method) Test.print(): void",
  });

  assert.equal(applyTextEdits("t.", edits), "t.print");
  assert.deepEqual(plain(edits.map(({ start, end, text }) => [start, end, text])), [[
    { row: 1, column: 1 },
    { row: 1, column: 2 },
    ".print",
  ]]);
});

test("completion fallback inserts after a trigger character", async () => {
  const afterDot = await applyCompletionEdits("t.", 2, {
    label: "print",
    insertText: "print",
    source: "plain-server",
  });
  assert.equal(applyTextEdits("t.", afterDot), "t.print");
  assert.deepEqual(plain(afterDot.map(({ start, end, text }) => [start, end, text])), [[
    { row: 1, column: 2 },
    { row: 1, column: 2 },
    "print",
  ]]);

  const afterPrefix = await applyCompletionEdits("t.pr", 4, {
    label: "print",
    source: "plain-server",
  });
  assert.equal(applyTextEdits("t.pr", afterPrefix), "t.print");
  assert.deepEqual(plain(afterPrefix.map(({ start, end, text }) => [start, end, text])), [[
    { row: 1, column: 2 },
    { row: 1, column: 4 },
    "print",
  ]]);
});

test("completion annotations show a method class or a value type", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const describe = (item) => LspCompletionWidget.prototype.completionDescription(item);
  assert.equal(describe({ detail: "(method) Greeter.greet(value: string): boolean", kind: 2 }), "Greeter");
  assert.equal(describe({ detail: "Greeter.greet(): void", kind: 2 }), "Greeter");
  assert.equal(describe({ detail: "(method) greet(): void", kind: 2 }), "");
  assert.equal(describe({ detail: "(function) greet(): void", kind: 3 }), "");
  assert.equal(describe({ detail: "(property) Greeter.count: number", kind: 10 }), "number");
  assert.equal(describe({ detail: "const flag: boolean", kind: 6 }), "boolean");
  assert.equal(describe({ detail: "const obj: { a: string; b: number }", kind: 6 }), "object");
  assert.equal(
    describe({ detail: "var AbortController: { new (): AbortController; prototype: AbortController; }", kind: 6 }),
    "AbortController",
  );
  assert.equal(
    describe({ detail: "var Audio: new (src?: string | undefined) => HTMLAudioElement", kind: 6 }),
    "HTMLAudioElement",
  );
  assert.equal(describe({ detail: "var Array: ArrayConstructor", kind: 6 }), "ArrayConstructor");
  assert.equal(describe({ detail: null, kind: 6 }), "");
  assert.equal(describe({}), "");
});

test("completion ranking prefers exact prefixes, segments, partial matches, then fuzzy matches", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const rank = (items, prefix, session = null) =>
    LspCompletionWidget.prototype.rankItems.call(LspCompletionWidget.prototype, items, prefix, session)
      .map((entry) => entry.item.label);
  const items = [
    { label: "isPrivate" },
    { label: "priority" },
    { label: "xpriority" },
    { label: "getPrintValue" },
    { label: "private" },
    { label: "printf" },
    { label: "print" },
    { label: "printValue" },
  ];
  const pri = rank(items, "pri");
  assert.deepEqual(pri.slice(0, 5).sort(), ["print", "printf", "printValue", "private", "priority"].sort());
  assert.ok(pri.indexOf("getPrintValue") > pri.indexOf("priority"));
  assert.ok(pri.indexOf("isPrivate") > pri.indexOf("priority"));
  assert.ok(pri.indexOf("xpriority") > pri.indexOf("getPrintValue"));

  assert.deepEqual(rank([{ label: "getSomething" }, { label: "target_get" }, { label: "forget" }], "get").slice(0, 1), ["getSomething"]);
  assert.deepEqual(rank([{ label: "getUser" }, { label: "GetUser" }, { label: "getUsage" }], "getUs").slice(0, 2), ["getUsage", "getUser"]);
  assert.deepEqual(rank([{ label: "get_user" }, { label: "getUser" }, { label: "prefix_get_user" }], "get_user").slice(0, 2), ["get_user", "getUser"]);
  assert.deepEqual(rank([{ label: "Print" }, { label: "print" }], "Print"), ["Print", "print"]);
  assert.deepEqual(rank([{ label: "print" }, { label: "pit" }, { label: "pint" }], "pit"), ["pit", "pint", "print"]);
});

test("completion ranking respects filterText, replacement ranges, server ordering and context", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const rank = (items, prefix, session = null) =>
    LspCompletionWidget.prototype.rankItems.call(LspCompletionWidget.prototype, items, prefix, session)
      .map((entry) => entry.item.label);
  assert.deepEqual(rank([
    { label: "unrelated", filterText: "print" },
    { label: "print", filterText: "alternate" },
  ], "pri"), ["unrelated"]);

  const file = { row: 1, column: 3, lines: makeFile("prefix").lines };
  assert.deepEqual(rank([
    { label: "answer", filterText: "pref", textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } } },
    { label: "prelude", filterText: "prelude" },
  ], "zz", { file }), ["answer"]);

  assert.deepEqual(rank([
    { label: "printA", source: "server", sortText: "z" },
    { label: "printZ", source: "server", sortText: "a" },
  ], "pri"), ["printZ", "printA"]);
  assert.deepEqual(rank([
    { label: "printA", source: "server", sortText: "a" },
    { label: "printZ", source: "server", sortText: "z", preselect: true },
  ], "pri"), ["printZ", "printA"]);
  assert.deepEqual(rank([
    { label: "value", kind: 6 },
    { label: "method", kind: 2 },
  ], "", { triggerCharacter: "." }), ["method", "value"]);
});

test("completion ranking remains deterministic for large and quickly changing lists", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const rank = (items, prefix) =>
    LspCompletionWidget.prototype.rankItems.call(LspCompletionWidget.prototype, items, prefix)
      .map((entry) => entry.item.label);
  const items = Array.from({ length: 1_000 }, (_, index) => ({ label: `item${index}` }));
  items.push({ label: "getUser" }, { label: "getUsage" });
  assert.deepEqual(rank(items, "getUs").slice(0, 2), ["getUsage", "getUser"]);
  assert.deepEqual(rank(items, "get").slice(0, 2), ["getUsage", "getUser"]);
  assert.deepEqual(rank(items, "getUs"), rank(items, "getUs"));
});

test("completion filtering preserves a deliberate selection only while it still matches", () => {
  const LspCompletionWidget = loadGlobal("src/js/lsp/LspCompletionWidget.js", "LspCompletionWidget");
  const widget = Object.create(LspCompletionWidget.prototype);
  widget.items = [{ label: "print" }, { label: "private" }];
  widget.prefix = "pri";
  widget.session = null;
  widget.visibleItems = widget.items;
  widget.selectedIndex = 0;
  widget.selectionWasExplicit = true;
  widget.render = () => {};

  widget.filter({ preferredIdentity: widget.getItemIdentity(widget.visibleItems[widget.selectedIndex]) });
  assert.equal(widget.visibleItems[widget.selectedIndex].label, "print");
  assert.equal(widget.selectionWasExplicit, true);

  widget.prefix = "priv";
  const preferred = widget.getItemIdentity(widget.visibleItems[widget.selectedIndex]);
  widget.filter({ preferredIdentity: preferred });
  assert.equal(widget.visibleItems[widget.selectedIndex].label, "private");
  assert.equal(widget.selectionWasExplicit, false, "a removed selection falls back to the best result");
});

test("completion details resolve only for supporting servers", async () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  const resolved = [];
  let renders = 0;
  let positions = 0;
  const supported = {
    token: 1,
    items: [
      { id: "a", source: "typescript-language-server" },
      { id: "b", source: "typescript-language-server", detail: "const known: string" },
      { id: "c", source: "plain-server" },
    ],
  };
  const plainOnly = { token: 2, items: [{ id: "d", source: "plain-server" }] };
  controller.api = {
    async resolveCompletion({ id }) {
      resolved.push(id);
      return { success: true, item: { detail: "(method) Greeter.greet(): boolean" } };
    },
  };
  controller.status = {
    sessions: [
      {
        serverId: "typescript-language-server",
        state: "ready",
        capabilities: { completionResolve: true },
      },
      { serverId: "plain-server", state: "ready", capabilities: { completionResolve: false } },
    ],
  };
  controller.completionWidget = {
    isVisible: true,
    render: () => { renders += 1; },
    position: () => { positions += 1; },
  };
  controller.completionSession = supported;

  await controller.resolveCompletionDetails(supported);

  assert.deepEqual(resolved, ["a"]);
  assert.equal(supported.items[0].detail, "(method) Greeter.greet(): boolean");
  assert.equal(supported.items[1].detail, "const known: string");
  assert.equal(renders, 1);
  assert.equal(positions, 1);

  resolved.length = 0;
  controller.completionSession = plainOnly;
  await controller.resolveCompletionDetails(plainOnly);
  assert.deepEqual(resolved, []);
  assert.equal(renders, 1);
});

// Hover is automatic after the pointer rests on a symbol, and configurable.
// The manual command stays available whatever the setting says.
test("automatic hover is delayed, cancellable and configurable", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const source = fs.readFileSync(
    path.join(__dirname, "..", "src/js/lsp/LspController.js"),
    "utf8",
  );
  // The manual command is still there.
  assert.match(source, /async hover\(\)/);

  const controller = Object.create(LspController.prototype);
  controller.hoverToken = 0;
  controller.hoverTimer = null;
  controller.hoverCloseTimer = null;
  controller.hoverPointer = null;
  controller.hoverSource = null;
  controller.hoverPopover = { isVisible: false, hide() {} };
  const file = {
    id: 1,
    path: "/ws/a.ts",
    row: 1,
    column: 1,
    editVersion: 0,
    contentGeneration: 1,
    lines: makeFile("alpha\nbeta").lines,
  };
  const record = { fileId: file.id, filePath: file.path, path: file.path, generation: 1 };
  controller.editor = {
    tabManager: { activeFile: file },
    settingsManager: { get: () => ({ hoverAuto: true, hoverDelay: 5 }) },
    cursorController: {
      positionFromClientCoordinates: () => ({ row: 1, column: 2 }),
    },
  };
  controller.documents = new Map([[file.id, record]]);
  const requested = [];
  controller.getActiveContext = () => ({ file: controller.editor.tabManager.activeFile, record });
  controller.requestHover = (_context, position) => { requested.push(position); return Promise.resolve(null); };

  // A pointer move schedules, it does not request immediately.
  controller.handlePointerMove({ clientX: 10, clientY: 10 });
  assert.deepEqual(requested, []);
  assert.ok(controller.hoverTimer, "the request is pending");

  // Small pointer motion within the same symbol keeps the original timer.
  const sameSymbolTimer = controller.hoverTimer;
  controller.editor.cursorController.positionFromClientCoordinates = () => ({ row: 1, column: 4 });
  controller.handlePointerMove({ clientX: 10, clientY: 40 });
  assert.equal(controller.hoverTimer, sameSymbolTimer);

  // Moving to a different symbol cancels the pending request and starts a new delay.
  controller.editor.cursorController.positionFromClientCoordinates = () => ({ row: 2, column: 2 });
  controller.handlePointerMove({ clientX: 10, clientY: 50 });
  assert.equal(requested.length, 0);

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(plain(requested), [{ line: 1, character: 2 }]);

  // Turning the setting off stops the automatic request; the manual one still
  // goes through requestHover.
  controller.editor.settingsManager = { get: () => ({ hoverAuto: false, hoverDelay: 5 }) };
  controller.handlePointerMove({ clientX: 10, clientY: 10 });
  assert.equal(controller.hoverTimer, null);
  assert.equal(controller.autoHoverEnabled(), false);
  controller.editor.settingsManager = { get: () => ({ hoverAuto: true }) };
  assert.equal(controller.autoHoverDelay(), 2_000, "the renderer uses the shared default delay");
});

test("clicking the editor cancels automatic hover without requesting one", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = {
    id: 1,
    path: "/ws/a.ts",
    row: 1,
    column: 1,
    editVersion: 0,
    lines: makeFile("alpha").lines,
  };
  const controller = Object.create(LspController.prototype);
  Object.assign(controller, {
    hoverToken: 0,
    hoverTimer: null,
    hoverCloseTimer: null,
    hoverPointer: null,
    hoverSource: null,
    requestToken: 0,
    completionSession: null,
    hoverPopover: { isVisible: false, hide() {} },
    completionWidget: { isVisible: false, hide() {} },
    editor: {
      tabManager: { activeFile: file },
      editorOBJ: { contains: () => true },
      settingsManager: { get: () => ({ hoverAuto: true, hoverDelay: 5 }) },
      cursorController: { positionFromClientCoordinates: () => ({ row: 1, column: 2 }) },
    },
  });
  controller.scheduleDocumentHighlight = () => {};
  let requests = 0;
  controller.getActiveContext = () => ({ file, record: {} });
  controller.requestHover = () => { requests += 1; return Promise.resolve(null); };

  controller.handlePointerMove({ clientX: 10, clientY: 10 });
  controller.handlePointerDown({ target: {} });
  await new Promise((resolve) => setTimeout(resolve, 15));

  assert.equal(requests, 0);
  assert.equal(controller.hoverTimer, null);
});

test("hover remains open across the symbol-to-popup transition, then closes after leaving", async () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  let hidden = 0;
  Object.assign(controller, {
    hoverToken: 0,
    hoverTimer: null,
    hoverCloseTimer: null,
    hoverPointer: {},
    hoverPointerInsidePopover: false,
    hoverSource: "pointer",
    hoverPopover: { hide() { hidden += 1; } },
  });

  controller.scheduleHoverDismiss();
  controller.handleHoverPopoverEnter();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(hidden, 0, "entering the popup cancels the transition close");

  controller.handleHoverPopoverLeave();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(hidden, 1, "leaving both the symbol and popup closes the hover");
});

test("definition navigation accepts Windows paths with a different drive-letter case", async () => {
  const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    NCEPath,
    LspPositions,
  });
  const controller = Object.create(LspController.prototype);
  const file = {
    id: 4,
    path: "C:\\workspace\\test.ts",
    lines: [
      { getText: () => "class Test {" },
      { getText: () => "  constructor(self, jsp) {" },
      { getText: () => "    self.jsp = jsp;" },
      { getText: () => "  }" },
      { getText: () => "}" },
    ],
  };
  const notifications = [];
  const positions = [];
  let clearedSelections = 0;
  controller.editor = {
    tabManager: {
      activeFile: file,
      openFileWithPath: async () => file,
    },
    cursorController: {
      setCursorPosition(row, column, options) {
        positions.push([row, column, options]);
      },
    },
    selectController: {
      unSelectAll() {
        clearedSelections += 1;
      },
    },
    focusOutput() {},
  };
  controller.documents = new Map([[file.id, { path: file.path }]]);
  controller.notify = (message) => notifications.push(message);

  const navigated = await controller.navigateTo({
    path: "c:\\workspace\\test.ts",
    authorized: true,
    range: {
      start: { line: 1, character: 2 },
      end: { line: 3, character: 3 },
    },
  });

  assert.equal(navigated, true);
  assert.deepEqual(notifications, []);
  assert.equal(clearedSelections, 1);
  assert.deepEqual(plain(positions), [[2, 2, { ensureVisible: true, focus: true }]]);
});

test("definition navigation opens a target and preserves UTF-16 columns after Unicode text", async () => {
  const NCEPath = loadGlobal("src/js/core/Path.js", "NCEPath");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    NCEPath,
    LspPositions,
  });
  const controller = Object.create(LspController.prototype);
  const destination = {
    id: 2,
    path: "/ws/target.ts",
    lines: [{ getText: () => "😀target" }],
  };
  const positions = [];
  controller.documents = new Map();
  controller.editor = {
    tabManager: {
      activeFile: null,
      openFileWithPath: async () => {
        controller.editor.tabManager.activeFile = destination;
        return destination;
      },
    },
    cursorController: {
      setCursorPosition: (...args) => positions.push(args),
    },
    selectController: { unSelectAll() {} },
    focusOutput() {},
  };

  const opened = await controller.navigateTo({
    path: destination.path,
    authorized: true,
    range: { start: { line: 0, character: 2 }, end: { line: 0, character: 8 } },
  });

  assert.equal(opened, true);
  assert.equal(positions[0][0], 1);
  assert.equal(positions[0][1], 2);
  assert.equal(positions[0][2].ensureVisible, true);
  assert.equal(positions[0][2].focus, true);
});

test("Problems status shows progress without server readiness", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  const statuses = [];
  controller.problemsPanel = { setServerStatus: (text) => statuses.push(text) };
  controller.status = {
    enabled: true,
    servers: [{ enabled: true, available: false }, { enabled: true, available: true }],
    sessions: [{ state: "ready" }],
  };
  controller.progressByServer = new Map([
    ["typescript-language-server::/ws", { title: "", message: "analysis", percentage: 50 }],
  ]);
  controller.updateProblemsStatus();
  assert.deepEqual(statuses, ["analysis (50%)"]);
  controller.progressByServer.clear();
  controller.updateProblemsStatus();
  assert.deepEqual(statuses, ["analysis (50%)", ""]);
});

test("problem counts are shared by the Problems panel and the bottom bar", () => {
  const ProblemsPanel = loadGlobal("src/js/lsp/ProblemsPanel.js", "ProblemsPanel");
  const LspController = loadGlobal(
    "src/js/lsp/LspController.js",
    "LspController",
    { ProblemsPanel },
  );
  const documents = [{
    path: "/workspace/a.ts",
    diagnostics: [
      { severity: 1, message: "Error one" },
      { severity: 1, message: "Error two" },
      { severity: 2, message: "Warning one" },
      { severity: 3, message: "Info one" },
      { severity: 4, message: "Hint one" },
    ],
  }, {
    path: "/workspace/b.ts",
    diagnostics: [{ severity: 2, message: "Warning two" }],
  }];
  assert.deepEqual(plain(ProblemsPanel.countDiagnostics(documents)), {
    errors: 2,
    warnings: 2,
    infos: 1,
    hints: 1,
  });

  const controller = Object.create(LspController.prototype);
  controller.diagnosticsDocuments = documents;
  controller.problemsPanel = null;
  controller.updateProblemsStatus = () => {};
  const updates = [];
  controller.editor = {
    bottomBar: {
      refreshProblemCounts(counts) {
        updates.push(counts);
        return true;
      },
    },
  };
  controller.refreshProblems();
  assert.equal(updates.length, 1);
  assert.deepEqual(plain(updates[0]), { errors: 2, warnings: 2, infos: 1, hints: 1 });
});

// A hint is severity 4, not information. Counting it as information made the
// panel overstate the information count and hid the hint count entirely.
test("hints are counted apart from information", () => {
  const ProblemsPanel = loadGlobal("src/js/lsp/ProblemsPanel.js", "ProblemsPanel");
  const counts = ProblemsPanel.countDiagnostics([{
    path: "/workspace/a.ts",
    diagnostics: [
      { severity: 3, message: "Info" },
      { severity: 4, message: "Hint one" },
      { severity: 4, message: "Hint two" },
    ],
  }]);
  assert.deepEqual(plain(counts), { errors: 0, warnings: 0, infos: 1, hints: 2 });
});

// A code action request must describe the diagnostics of the range it asks
// about. Filtering them to the caret's line meant a multi-line selection was
// sent with the diagnostics of one line, so the server could not offer the
// fixes for the rest of it.
test("code actions send the diagnostics of the whole selected range", async () => {
  const file = syncFile({ row: 2, column: 0 });
  const controller = syncFixture(file, {
    codeActions: async (payload) => {
      controller.requested = payload;
      return { success: true, actions: [] };
    },
  });
  controller.documents.set(file.id, { path: file.path, filePath: file.path, generation: 1 });
  // Rows are 1-based in the editor and lines 0-based in LSP, so rows 2 to 5
  // select lines 1 to 4. The caret sits on row 3.
  controller.getEditorSelection = () => ({
    start: { row: 2, column: 0 },
    end: { row: 5, column: 0 },
  });
  controller.diagnosticsByPath.set(file.path, [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, message: "outside above" },
    { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } }, message: "first line" },
    { range: { start: { line: 3, character: 0 }, end: { line: 3, character: 5 } }, message: "middle" },
    { range: { start: { line: 4, character: 0 }, end: { line: 4, character: 5 } }, message: "last line" },
    { range: { start: { line: 9, character: 0 }, end: { line: 9, character: 5 } }, message: "outside below" },
  ]);
  controller.editor.quickPanel = { open: () => {} };

  await controller.codeActions();

  const sent = controller.requested.context.diagnostics.map((entry) => entry.message);
  assert.deepEqual(sent, ["first line", "middle", "last line"]);
  assert.deepEqual(plain(controller.requested.range), {
    start: { line: 1, character: 0 },
    end: { line: 4, character: 0 },
  });
});

// A code action can carry an edit and a command. The command runs after the
// edit because it may expect the document to already hold it. When the edit
// does not land, running the command anyway acts on the old text and reports
// success for an action that did nothing.
test("a code action whose edit failed does not run its command", async () => {
  const file = syncFile({ row: 1, column: 0 });
  let executed = 0;
  const controller = syncFixture(file, {
    resolveCodeAction: async () => ({ success: true, action: controller.action }),
    executeCodeAction: async () => {
      executed += 1;
      return { success: true, edit: null };
    },
  });
  controller.action = {
    id: "action-1",
    title: "Organise imports",
    edit: { files: [{ path: file.path, edits: [] }], resources: [] },
    command: { command: "nce.organise", arguments: [] },
  };
  // The edit cannot be applied: there is nothing to write into.
  controller.applyWorkspaceEdit = async () => false;

  await controller.applyCodeAction(controller.action);

  assert.equal(executed, 0, "the command must not run after a failed edit");
});

// The same rule for rename: an edit that did not land is not a rename, and
// returning it as one makes the caller believe the workspace changed.
test("a rename whose edit failed reports no edit", async () => {
  const file = syncFile({ row: 1, column: 0 });
  const controller = syncFixture(file, {
    prepareRename: async () => ({ success: true, preparation: null }),
    rename: async () => ({
      success: true,
      edit: { files: [{ path: file.path, edits: [] }], resources: [] },
    }),
  });
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents.set(file.id, record);
  controller.getActiveContext = () => ({ file, record });
  controller.getPosition = () => ({ line: 0, character: 0 });
  controller.quickInput = async () => "renamed";
  controller.applyWorkspaceEdit = async () => false;

  const result = await controller.rename();

  assert.equal(result, null, "a failed edit must not be returned as a rename");
});

// A hover answer belongs to the symbol under the caret that asked for it. If
// the caret moved while the server was answering, showing that answer at the
// new position describes the wrong symbol.
test("a hover answer for a caret that has moved is dropped", async () => {
  const file = syncFile({ row: 1, column: 3 });
  let release = null;
  const controller = syncFixture(file, {
    hover: () => new Promise((resolve) => { release = resolve; }),
  });
  controller.hoverToken = 0;
  controller.hoverPopover = { isVisible: false, setContent() {}, showAt() {}, hide() {} };
  controller.renderHover = () => { controller.rendered = true; };
  const record = {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  };
  controller.documents.set(file.id, record);

  const pending = controller.requestHover({ file, record }, { line: 0, character: 3 });
  await Promise.resolve();
  // The caret moves to another symbol before the answer lands.
  file.row = 4;
  release({ success: true, hover: { contents: "old symbol" } });

  assert.equal(await pending, null);
  assert.equal(controller.rendered, undefined, "the stale hover is not rendered");
});

test("a pointer hover answer is dropped after leaving its symbol", async () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    LspPositions,
  });
  const file = syncFile({ row: 1, column: 3 });
  let release = null;
  const controller = syncFixture(file, {
    hover: () => new Promise((resolve) => { release = resolve; }),
  });
  const record = {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  };
  controller.documents.set(file.id, record);
  controller.hoverToken = 0;
  controller.hoverCloseTimer = null;
  controller.hoverPopover = { isVisible: false, hide() {} };
  controller.hideHover = LspController.prototype.hideHover.bind(controller);
  controller.hoverPointer = controller.hoverTargetAt(file, { row: 1, column: 3 }, {
    clientX: 20,
    clientY: 30,
  });
  controller.renderHover = () => { controller.rendered = true; };

  const target = controller.hoverPointer;
  const pending = controller.requestHover({ file, record }, target.position, {
    pointerTarget: target,
  });
  await Promise.resolve();
  controller.hideHover();
  release({ success: true, hover: { contents: "old symbol" } });

  assert.equal(await pending, null);
  assert.equal(controller.rendered, undefined, "the popup is not recreated after pointerleave");
});

// Signature help has the same contract: an answer for a caret that has moved
// belongs to a call the user already left.
test("a signature answer for a caret that has moved is dropped", async () => {
  const file = syncFile({ row: 1, column: 8 });
  let release = null;
  const controller = syncFixture(file, {
    signatureHelp: () => new Promise((resolve) => { release = resolve; }),
  });
  controller.signatureToken = 0;
  const record = {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  };
  controller.signaturePopover = { isVisible: false, setContent() {}, showAt() {}, hide() {} };
  controller.documents.set(file.id, record);

  const pending = controller.signatureHelp();
  await Promise.resolve();
  await Promise.resolve();
  file.row = 5;
  release({ success: true, help: { signatures: [{ label: "f(a, b)" }] } });

  assert.equal(await pending, null);
});

test("a signature answer for an earlier document version is dropped", async () => {
  const file = syncFile({ row: 1, column: 8 });
  let release = null;
  const controller = syncFixture(file, {
    signatureHelp: () => new Promise((resolve) => { release = resolve; }),
  });
  controller.signatureToken = 0;
  controller.signaturePopover = { isVisible: false, setContent() {}, showAt() {}, hide() {} };
  const record = {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  };
  controller.documents.set(file.id, record);

  const pending = controller.signatureHelp();
  await Promise.resolve();
  await Promise.resolve();
  file.editVersion += 1;
  release({ success: true, help: { signatures: [{ label: "f(a, b)" }] } });

  assert.equal(await pending, null);
});

test("completion and help widgets dismiss independently", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  const dismissed = [];
  controller.editor = { quickPanel: { isOpen: () => false } };
  controller.signatureToken = 0;
  controller.signatureTimer = null;
  controller.signatureContext = {};
  controller.signaturePopover = { isVisible: true, hide() { this.isVisible = false; dismissed.push("signature"); } };
  controller.hoverPopover = { isVisible: true };
  controller.hideHover = () => { controller.hoverPopover.isVisible = false; dismissed.push("hover"); };
  controller.completionWidget = {
    isVisible: true,
    handleKeyDown() {
      this.isVisible = false;
      dismissed.push("completion");
      return true;
    },
  };
  const event = () => ({ key: "Escape", preventDefault() {}, stopPropagation() {} });

  controller.handleKeyDown(event());
  assert.deepEqual(dismissed, ["completion"]);
  assert.equal(controller.signaturePopover.isVisible, true);
  assert.equal(controller.hoverPopover.isVisible, true);

  controller.completionWidget.handleKeyDown = () => false;
  controller.handleKeyDown(event());
  assert.deepEqual(dismissed, ["completion", "signature"]);
  assert.equal(controller.hoverPopover.isVisible, true);

  controller.handleKeyDown(event());
  assert.deepEqual(dismissed, ["completion", "signature", "hover"]);
});

test("editor scrolling closes pointer hover while keeping caret-anchored help", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  let repositioned = 0;
  let hoverClosed = 0;
  controller.hideHover = () => { hoverClosed += 1; };
  controller.schedulePopupReposition = () => { repositioned += 1; };
  controller.completionWidget = { isVisible: true };
  controller.signaturePopover = { isVisible: true };

  controller.handleEditorScroll();

  assert.equal(hoverClosed, 1);
  assert.equal(repositioned, 1);
  assert.equal(controller.completionWidget.isVisible, true);
  assert.equal(controller.signaturePopover.isVisible, true);
});

// Typing an identifier is the case the suggestion list exists for. Relying on
// the server's trigger characters alone meant `con`, `cons`, `conso` produced
// nothing until the user pressed Ctrl+Space.
test("typing an identifier asks for suggestions, in code but not in prose", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  controller.status = {
    sessions: [{ state: "ready", capabilities: { completionTriggerCharacters: ["."] } }],
  };
  const buffer = (text, column) => ({
    id: 1, path: "/ws/main.ts", row: 1, column, lines: makeFile(text).lines,
  });

  assert.equal(controller.shouldRequestCompletion("c", buffer("con", 3)), true);
  assert.equal(controller.shouldRequestCompletion("_", buffer("my_", 3)), true);
  // Prose is not code.
  assert.equal(controller.shouldRequestCompletion("c", buffer("// con", 6)), false);
  assert.equal(controller.shouldRequestCompletion("c", buffer("const s = 'con", 13)), false);
  // A block comment opened on an earlier line still counts.
  const block = {
    id: 1, path: "/ws/main.ts", row: 2, column: 4,
    lines: makeFile("/* note\ncon").lines,
  };
  assert.equal(controller.shouldRequestCompletion("n", block), false);
});

// A server that marks its list incomplete is asking to be asked again once the
// prefix moves on. The flag used to be computed in the main process and then
// dropped by the renderer, so the list went stale as the user kept typing.
test("an incomplete list is requested again when the prefix changes", async () => {
  const file = syncFile({ row: 1, column: 3 });
  const controller = syncFixture(file, {
    completion: async () => ({ success: true, items: [{ label: "console" }], incomplete: true }),
  });
  controller.completionWidget = {
    isVisible: true,
    show() {},
    hide() {},
    setPrefix() {},
    position() {},
    render() {},
  };
  controller.resolveCompletionDetails = () => {};
  controller.editor.cD = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }) };
  controller.documents.set(file.id, {
    fileId: file.id,
    filePath: file.path,
    path: file.path,
    generation: file.contentGeneration,
  });
  const scheduled = [];
  controller.scheduleAutoCompletion = () => scheduled.push("completion");

  await controller.requestCompletion(2);
  assert.equal(controller.completionSession.incomplete, true);

  // Typing another character moves the prefix on.
  file.column = 4;
  controller.updateCompletionPrefix(file);
  assert.deepEqual(scheduled, ["completion"]);

  // The same prefix does not ask twice.
  controller.updateCompletionPrefix(file);
  assert.deepEqual(scheduled, ["completion"]);
});

// The signature popup used to print every label as plain text and then skip
// every later refresh, so the active parameter stayed on the first one for the
// whole call. It now marks the parameter the caret is on, in both label forms.
test("the signature popup marks the active parameter", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const document = {
    createElement: (tagName) => ({
      tagName: String(tagName).toUpperCase(),
      className: "",
      children: [],
      textContent: "",
      classList: { toggle() {} },
      appendChild(node) { this.children.push(node); return node; },
    }),
    createTextNode: (text) => ({ textContent: String(text), className: "" }),
  };
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    LspPositions,
    document,
  });
  const controller = Object.create(LspController.prototype);
  const help = {
    signatures: [{
      label: "createUser(name, age, email)",
      parameters: [
        { label: [11, 4] },
        { label: [17, 3], documentation: "The age in years." },
        { label: [22, 5] },
      ],
    }],
    activeSignature: 0,
    activeParameter: 1,
    source: "typescript-language-server",
  };
  const content = controller.renderSignatureContent(help);
  const line = content.children[0];
  const emphasised = line.children.find((child) => child.className === "lsp-signature-parameter");
  assert.ok(emphasised, "the active parameter is a distinct element");
  assert.equal(emphasised.textContent, "age");
  // The label is still whole, in order, around the emphasis.
  const text = line.children.map((child) => child.textContent).join("");
  assert.equal(text, "createUser(name, age, email)");
  // The active parameter's own documentation is shown, not the signature's.
  const docs = content.children.find((child) => child.className === "lsp-signature-parameter-documentation");
  assert.equal(docs.textContent, "The age in years.");
});

// A string parameter label is the other form servers send.
test("a string parameter label is located inside the signature", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  assert.deepEqual(
    plain(controller.parameterSpan("f(alpha, beta)", "beta")),
    { start: 9, length: 4 },
  );
  // A label the signature does not contain leaves it plain rather than
  // highlighting the wrong text.
  assert.equal(controller.parameterSpan("f(alpha)", "gamma"), null);
  // An out-of-range offset pair is rejected too.
  assert.equal(controller.parameterSpan("f(a)", [4, 9]), null);
});

// ---- Document highlights ------------------------------------------------------

// A highlight that arrives after the caret moved describes the previous symbol.
// Painting it would underline text that is no longer under the caret.
test("a highlight answer for a caret that moved is dropped", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  controller.highlightToken = 0;
  controller.highlightTimer = null;
  controller.lastHighlightKey = "";
  controller.highlightNodes = [];
  let caret = { line: 0, character: 4 };
  const file = {
    id: 1,
    path: "/ws/a.ts",
    contentGeneration: 1,
    editVersion: 1,
    lines: makeFile("value").lines,
  };
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents = new Map([[file.id, record]]);
  controller.changeQueues = new Map();
  controller.editor = { tabManager: { activeFile: file } };
  controller.getActiveContext = () => ({ file, record });
  controller.getPosition = () => caret;
  let rendered = 0;
  controller.renderDocumentHighlight = () => { rendered += 1; };
  let resolveRequest;
  controller.api = {
    documentHighlight: () => new Promise((resolve) => { resolveRequest = resolve; }),
  };

  const pending = controller.documentHighlight();
  await Promise.resolve();
  // The caret moves before the server answers.
  caret = { line: 0, character: 9 };
  resolveRequest({ success: true, highlights: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } }] });
  assert.equal(await pending, null);
  assert.equal(rendered, 0);

  // The same position is not asked twice.
  controller.getPosition = () => ({ line: 0, character: 9 });
  controller.api.documentHighlight = async () => {
    rendered += 100;
    return { success: true, highlights: [] };
  };
  await controller.documentHighlight();
  const afterFirst = rendered;
  await controller.documentHighlight();
  assert.equal(rendered, afterFirst, "a caret that did not move is not re-asked");
});

test("document highlights are invalidated immediately by edits and cursor changes", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const file = { id: 2, path: "/ws/a.ts" };
  const controller = Object.create(LspController.prototype);
  controller.highlightToken = 4;
  controller.highlightTimer = null;
  controller.lastHighlightKey = "old-context";
  controller.highlightContext = { file };
  controller.highlightNodes = [{ style: { display: "block" } }];
  controller.editor = { tabManager: { activeFile: file } };

  controller.handleCursorChange();
  assert.equal(controller.highlightToken, 5, "the old request is invalidated before the debounce");
  assert.equal(controller.lastHighlightKey, "");
  assert.equal(controller.highlightContext, null);
  assert.equal(controller.highlightNodes[0].style.display, "none");
  controller.clearDocumentHighlight();
});

test("pointer movement outside the highlighted symbol clears only its overlay", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const file = { id: 3 };
  const controller = Object.create(LspController.prototype);
  controller.highlightToken = 0;
  controller.highlightTimer = null;
  controller.lastHighlightKey = "symbol";
  controller.highlightContext = {
    file,
    position: { line: 1, character: 5 },
    symbolRange: { start: 2, end: 8 },
  };
  controller.highlightNodes = [{ style: { display: "block" } }];
  controller.editor = { tabManager: { activeFile: file } };

  controller.clearDocumentHighlightOutsideSymbol({ row: 2, column: 8 });
  assert.equal(controller.highlightContext !== null, true, "moving within the symbol keeps its highlights");
  controller.clearDocumentHighlightOutsideSymbol({ row: 2, column: 9 });
  assert.equal(controller.highlightContext, null);
  assert.equal(controller.highlightNodes[0].style.display, "none");
});

// A server that cannot highlight is not an error worth interrupting for.
test("an unsupported highlight clears the overlay without notifying", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  controller.highlightToken = 0;
  controller.highlightTimer = null;
  controller.lastHighlightKey = "";
  controller.highlightNodes = [{ style: {} }];
  const file = {
    id: 1,
    path: "/ws/a.ts",
    contentGeneration: 1,
    editVersion: 1,
    lines: makeFile("a").lines,
  };
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents = new Map([[file.id, record]]);
  controller.changeQueues = new Map();
  controller.editor = { tabManager: { activeFile: file } };
  controller.getActiveContext = () => ({ file, record });
  controller.getPosition = () => ({ line: 0, character: 0 });
  const notices = [];
  controller.notify = (message) => notices.push(message);
  controller.api = { documentHighlight: async () => ({ success: false, code: "LSP_NO_PROVIDER" }) };

  assert.equal(await controller.documentHighlight(), null);
  assert.deepEqual(notices, []);
  // The overlay is cleared, not left showing the previous symbol.
  assert.equal(controller.highlightNodes[0].style.display, "none");
  assert.equal(controller.lastHighlightKey, "");
});

// ---- Snippets -----------------------------------------------------------------

// A snippet's defaults are what the user would have typed, so expanding them
// gives the same text with the caret where the next decision is.
test("a snippet is expanded and the caret lands on the first stop", async () => {
  const edits = await applyCompletionEdits("", 0, {
    id: "item-snippet",
    label: "function",
    source: "typescript-language-server",
    insertTextFormat: 2,
    insertText: "function ${1:name}(${2:args}) {\n\t$0\n}",
  });
  assert.equal(edits.length, 1);
  assert.equal(edits[0].text, "function name(args) {\n\t\n}");
});

// A snippet that only marks a final stop puts the caret at the end of the
// inserted text, not at its start.
test("a snippet with only a final stop puts the caret at the end", async () => {
  const edits = await applyCompletionEdits("", 0, {
    id: "item-final",
    label: "log",
    source: "typescript-language-server",
    insertTextFormat: 2,
    insertText: "console.log($0)",
  });
  assert.equal(edits[0].text, "console.log()");
});

// Plain text is left exactly as the server sent it, dollar signs included.
test("plain completion text is not treated as a snippet", async () => {
  const edits = await applyCompletionEdits("", 0, {
    id: "item-plain",
    label: "price",
    source: "typescript-language-server",
    insertTextFormat: 1,
    insertText: "$1.00",
  });
  assert.equal(edits[0].text, "$1.00");
});

// The caret offset is relative to the inserted text, so it has to be turned
// into a row and a column inside the span the edit replaced.
test("the caret is placed at the snippet's first stop", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const placed = [];
  controller.editor = { cursorController: { setPosition: (position) => placed.push(position) } };

  // One line: the caret is the start column plus the offset.
  controller.placeCaretAfterEdit({
    start: { row: 3, column: 4 },
    text: "function name() {}",
    caretOffset: 9,
  });
  assert.equal(placed[0].row, 3);
  assert.equal(placed[0].column, 13);

  // Several lines: the caret lands on the last one, at its own column.
  controller.placeCaretAfterEdit({
    start: { row: 1, column: 0 },
    text: "function name() {\n\t\n}",
    caretOffset: 19,
  });
  assert.equal(placed[1].row, 2);
  assert.equal(placed[1].column, 1);

  // An offset past the end is clamped rather than trusted.
  controller.placeCaretAfterEdit({ start: { row: 1, column: 0 }, text: "ab", caretOffset: 99 });
  assert.equal(placed[2].row, 1);
  assert.equal(placed[2].column, 2);
});

// ---- Stale answers -----------------------------------------------------------

// A navigation request is issued against one caret position. If the user moves
// while the server is answering, navigating then takes them somewhere they did
// not ask to go.
test("a navigation answer is dropped when the caret moved", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  controller.navigationToken = 0;
  const file = { id: 1, path: "/ws/a.ts", row: 1, column: 1, contentGeneration: 3 };
  const record = { path: "/ws/a.ts", generation: 3 };
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[1, record]]);
  controller.syncQueues = new Map();
  controller.changeQueues = new Map();
  controller.getActiveContext = () => ({ file, record });
  controller.ensureDocument = async () => {};
  controller.waitForPendingChanges = async () => {};
  controller.getPosition = () => ({ line: 0, character: 0 });
  controller.isRecordCurrent = () => file.contentGeneration === record.generation;
  controller.notify = () => {};
  let navigations = 0;
  controller.navigateTo = async () => { navigations += 1; };
  controller.api = {
    definition: async () => {
      // The user moves the caret while the server is answering.
      file.row = 9;
      file.contentGeneration = 4;
      return { success: true, locations: [{ path: "/ws/b.ts", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] };
    },
  };

  assert.equal(await controller.navigateLocations("definition", "Go to Definition"), null);
  assert.equal(navigations, 0);
});

test("definition waits for document synchronization and sends the captured position", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const file = { id: 1, path: "/ws/a.ts", row: 3, column: 7, editVersion: 4, contentGeneration: 4 };
  const record = { filePath: "/ws/a.ts", path: "/ws/a.ts", generation: 4 };
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[1, record]]);
  controller.navigationToken = 0;
  let synchronized = false;
  controller.ensureDocument = async () => { synchronized = true; };
  controller.waitForPendingChanges = async () => { assert.equal(synchronized, true); };
  controller.getPosition = LspController.prototype.getPosition;
  controller.isRecordCurrent = () => true;
  controller.getActiveContext = () => ({ file, record });
  controller.notify = () => {};
  let request;
  let destination = null;
  controller.api = {
    definition: async (payload) => {
      request = payload;
      return {
        success: true,
        locations: [{
          path: "/ws/definition.ts",
          authorized: true,
          range: { start: { line: 5, character: 3 }, end: { line: 5, character: 9 } },
        }],
      };
    },
  };
  controller.navigateTo = async (location) => { destination = location; return true; };

  const result = await controller.definition();

  assert.equal(request.path, "/ws/a.ts");
  assert.equal(request.position.line, 2);
  assert.equal(request.position.character, 7);
  assert.equal(result.length, 1);
  assert.equal(destination.path, "/ws/definition.ts");
});

test("multiple definition destinations are selected through the Quick Panel", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const file = { id: 1, path: "/ws/a.ts", row: 1, column: 2, editVersion: 0, contentGeneration: 1 };
  const record = { filePath: "/ws/a.ts", path: "/ws/a.ts", generation: 1 };
  controller.editor = { tabManager: { activeFile: file }, fileExplorer: { rootPath: "/ws" } };
  controller.documents = new Map([[1, record]]);
  controller.navigationToken = 0;
  controller.ensureDocument = async () => {};
  controller.waitForPendingChanges = async () => {};
  controller.getPosition = LspController.prototype.getPosition;
  controller.isRecordCurrent = () => true;
  controller.getActiveContext = () => ({ file, record });
  controller.notify = () => {};
  const locations = [1, 2].map((line) => ({
    path: "/ws/definitions.ts",
    authorized: true,
    range: { start: { line, character: 1 }, end: { line, character: 4 } },
  }));
  controller.api = { definition: async () => ({ success: true, locations }) };
  let panel;
  controller.editor.quickPanel = { open: (options) => { panel = options; return true; } };
  let selected = null;
  controller.navigateTo = async (location) => { selected = location; return true; };

  assert.deepEqual(await controller.definition(), locations);
  assert.equal(panel.title, "Go to Definition");
  assert.equal(panel.items.length, 2);
  panel.onAccept(panel.items[1]);
  await Promise.resolve();
  assert.equal(selected, locations[1]);
});

test("the primary modifier shows a definition cursor only over a symbol with a ready provider", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const file = {
    id: 1,
    path: "/ws/a.ts",
    editVersion: 0,
    contentGeneration: 1,
    lines: [{ getText: () => "value " }],
  };
  const toggles = [];
  controller.editor = {
    api: { platform: "win32" },
    tabManager: { activeFile: file },
    editorOBJ: { classList: { toggle: (...args) => toggles.push(args) } },
  };
  controller.documents = new Map([[1, {
    filePath: file.path,
    generation: file.contentGeneration,
    servers: [{ serverId: "typescript-language-server" }],
  }]]);
  controller.status = {
    sessions: [{
      serverId: "typescript-language-server",
      state: "ready",
      capabilities: { definition: true },
    }],
  };
  controller.isRecordCurrent = () => true;

  controller.updateDefinitionIndicator({ ctrlKey: true }, { row: 1, column: 2 });
  assert.deepEqual(toggles.at(-1), ["lsp-definition-mod-hover", true]);

  controller.handleDefinitionModifierRelease({ key: "Control" });
  assert.deepEqual(toggles.at(-1), ["lsp-definition-mod-hover", false]);

  controller.updateDefinitionIndicator({ ctrlKey: true }, { row: 1, column: 6 });
  assert.deepEqual(toggles.at(-1), ["lsp-definition-mod-hover", false]);
});

// A formatting edit computed for text that has since changed would reformat the
// wrong span.
test("a formatting answer is dropped when the text changed", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  controller.formatToken = 0;
  const file = { id: 1, path: "/ws/a.ts", row: 1, column: 1, editVersion: 3, contentGeneration: 3 };
  const record = { path: "/ws/a.ts", filePath: file.path, generation: 3 };
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[1, record]]);
  controller.getActiveContext = () => ({ file, record });
  controller.getEditorSelection = () => null;
  controller.waitForPendingChanges = async () => {};
  let applied = 0;
  controller.applyWorkspaceEdit = async () => { applied += 1; return true; };
  controller.api = {
    format: async () => {
      // Normal edits change editVersion without replacing the open document.
      file.editVersion += 1;
      return { success: true, edit: { files: [] } };
    },
  };

  assert.equal(await controller.formatDocument(), null);
  assert.equal(applied, 0);
});

test("code actions are discarded when the caret moves before the answer arrives", async () => {
  const file = syncFile({ row: 2, column: 1 });
  let release;
  let opened = 0;
  const controller = syncFixture(file, {
    codeActions: () => new Promise((resolve) => { release = resolve; }),
  });
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents.set(file.id, record);
  controller.codeActionsToken = 0;
  controller.selectionVersion = 0;
  controller.getEditorSelection = () => null;
  controller.editor.quickPanel = { open: () => { opened += 1; } };

  const pending = controller.codeActions();
  await new Promise((resolve) => setImmediate(resolve));
  file.column += 1;
  release({ success: true, actions: [{ id: "stale", title: "Stale action" }] });

  assert.equal(await pending, null);
  assert.equal(opened, 0);
});

test("document symbols are discarded after the document is edited", async () => {
  const file = syncFile({ editVersion: 4 });
  let release;
  let opened = 0;
  const controller = syncFixture(file, {
    documentSymbols: () => new Promise((resolve) => { release = resolve; }),
  });
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents.set(file.id, record);
  controller.symbolsToken = 0;
  controller.editor.quickPanel = { open: () => { opened += 1; } };

  const pending = controller.documentSymbols();
  await new Promise((resolve) => setImmediate(resolve));
  file.editVersion += 1;
  release({ success: true, symbols: [{ name: "StaleSymbol", selectionRange: {} }] });

  assert.equal(await pending, null);
  assert.equal(opened, 0);
});

test("rename does not prompt for a symbol after its preparation context moved", async () => {
  const file = syncFile({ row: 1, column: 1 });
  let release;
  let prompts = 0;
  const controller = syncFixture(file, {
    prepareRename: () => new Promise((resolve) => { release = resolve; }),
    rename: async () => ({ success: true, edit: null }),
  });
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.documents.set(file.id, record);
  controller.quickInput = async () => { prompts += 1; return "renamed"; };

  const pending = controller.rename();
  await new Promise((resolve) => setImmediate(resolve));
  file.column += 1;
  release({ success: true, preparation: { placeholder: "New name" } });

  assert.equal(await pending, null);
  assert.equal(prompts, 0);
});

// ---- Inlay hints -------------------------------------------------------------

// Hints are asked for once per document version. Asking again on every
// keystroke would be a whole-document request per character.
test("inlay hints are cached per document version", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const file = { id: 1, path: "/ws/a.ts", editVersion: 4, contentGeneration: 1 };
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.inlayToken = 0;
  controller.inlayTimer = null;
  controller.inlayHints = [];
  controller.inlayNodes = [];
  controller.inlayVersion = -1;
  controller.inlayPath = "";
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[file.id, record]]);
  controller.waitForPendingChanges = async () => {};
  controller.getActiveContext = () => ({ file, record });
  let requests = 0;
  controller.api = {
    inlayHints: async () => {
      requests += 1;
      return { success: true, hints: [{ position: { line: 0, character: 2 }, label: ": string" }] };
    },
  };
  let renders = 0;
  controller.renderInlayHints = () => { renders += 1; };

  await controller.refreshInlayHints();
  assert.equal(requests, 1);
  assert.equal(controller.inlayHints.length, 1);
  assert.equal(controller.inlayVersion, 4);

  // Same version: the cached hints are redrawn, not re-requested.
  await controller.refreshInlayHints();
  assert.equal(requests, 1);
  assert.equal(renders, 2);

  // A new version invalidates the cache.
  file.editVersion = 5;
  await controller.refreshInlayHints();
  assert.equal(requests, 2);
  assert.equal(controller.inlayVersion, 5);
});

test("an inlay answer is ignored after an edit and old decorations are cleared immediately", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = { id: 1, path: "/ws/a.ts", editVersion: 3, contentGeneration: 1 };
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  const controller = Object.create(LspController.prototype);
  Object.assign(controller, {
    editor: { tabManager: { activeFile: file } },
    documents: new Map([[file.id, record]]),
    inlayToken: 0,
    inlayTimer: null,
    inlayHints: [{ label: ": old" }],
    inlayNodes: [{ style: { display: "block" } }],
    inlayVersion: 2,
    inlayPath: file.path,
    waitForPendingChanges: async () => {},
    getActiveContext: () => ({ file, record }),
  });
  let release;
  let rendered = 0;
  controller.renderInlayHints = () => { rendered += 1; };
  controller.api = { inlayHints: () => new Promise((resolve) => { release = resolve; }) };

  const pending = controller.refreshInlayHints();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof release, "function");
  controller.scheduleInlayHints(file);
  clearTimeout(controller.inlayTimer);
  controller.inlayTimer = null;
  assert.equal(controller.inlayHints.length, 0);
  assert.equal(controller.inlayNodes[0].style.display, "none");
  file.editVersion += 1;
  release({ success: true, hints: [{ label: ": stale" }] });

  assert.equal(await pending, null);
  assert.equal(controller.inlayHints.length, 0);
  assert.equal(rendered, 0);
});

test("deleting text invalidates inlay hints even without an inserted character", () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const file = { id: 1, path: "/ws/a.ts", row: 1, column: 2, editVersion: 2, contentGeneration: 1 };
  const controller = Object.create(LspController.prototype);
  Object.assign(controller, {
    editor: { tabManager: { activeFile: file } },
    requestToken: 0,
    signatureToken: 0,
    completionWidget: { isVisible: false },
    signaturePopover: { isVisible: false },
    signatureContext: null,
    signatureTimer: null,
    documents: new Map(),
    scheduleDocumentHighlight() {},
    scheduleInlayHints(target) { this.scheduledFile = target; },
    ensureDocument() {},
    hideHover() {},
  });

  controller.handleChange({ afterText: "", batch: false });

  assert.equal(controller.scheduledFile, file);
});

// A server without the feature clears the hints and says nothing: that is a
// missing capability, not a failure to report.
test("an unsupported inlay hint request stays silent", async () => {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", { LspPositions });
  const controller = Object.create(LspController.prototype);
  const file = { id: 1, path: "/ws/a.ts", editVersion: 3, contentGeneration: 1 };
  const record = { path: file.path, filePath: file.path, generation: file.contentGeneration };
  controller.inlayToken = 0;
  controller.inlayTimer = null;
  controller.inlayHints = [{ position: { line: 0, character: 0 }, label: ": old" }];
  controller.inlayNodes = [{ style: {} }];
  controller.inlayVersion = 2;
  controller.inlayPath = "/ws/a.ts";
  controller.editor = { tabManager: { activeFile: file } };
  controller.documents = new Map([[file.id, record]]);
  controller.waitForPendingChanges = async () => {};
  controller.getActiveContext = () => ({ file, record });
  const notices = [];
  controller.notify = (message) => notices.push(message);
  controller.api = { inlayHints: async () => ({ success: false, code: "LSP_NO_PROVIDER" }) };

  assert.equal(await controller.refreshInlayHints(), null);
  assert.equal(notices.length, 0);
  assert.equal(controller.inlayHints.length, 0);
  assert.equal(controller.inlayNodes[0].style.display, "none");
  assert.equal(controller.inlayVersion, -1);
});

// ---- Teardown ----------------------------------------------------------------

// A debounce that survives destroy fires against a torn-down editor: it reads a
// file that is gone, or it draws into a detached overlay. Only the signature
// timer used to be cleared.
test("destroy clears every debounce the controller owns", () => {
  // destroy() detaches document and window listeners, so the VM context needs
  // them; nothing here asserts on them.
  const noop = () => {};
  const documentStub = { addEventListener: noop, removeEventListener: noop };
  const windowStub = { addEventListener: noop, removeEventListener: noop };
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    LspPositions,
    document: documentStub,
    window: windowStub,
  });
  const controller = Object.create(LspController.prototype);
  Object.assign(controller, {
    unsubscribe: [],
    disposed: false,
    overlayFrame: null,
    requestToken: 0,
    navigationToken: 0,
    referencesToken: 0,
    symbolsToken: 0,
    formatToken: 0,
    inlayToken: 0,
    changeQueues: new Map([[1, Promise.resolve()]]),
    completionSession: { file: {} },
    documents: new Map(),
    editor: { editorOBJ: null, diagnosticsOutput: null },
  });
  // Real timers that would keep the process alive if they were not cleared.
  const fields = [
    "signatureTimer", "hoverTimer", "hoverCloseTimer",
    "autoCompletionTimer", "highlightTimer", "inlayTimer",
  ];
  for (const field of fields) controller[field] = setTimeout(() => {}, 60_000);

  controller.destroy();

  for (const field of fields) assert.equal(controller[field], null, `${field} was not cleared`);
  // A pending answer must not land on the editor being destroyed.
  assert.equal(controller.requestToken, 1);
  assert.equal(controller.inlayToken, 1);
  assert.equal(controller.changeQueues.size, 0);
  assert.equal(controller.completionSession, null);
});

// ---- Document synchronization races -------------------------------------------

function syncFixture(file, api) {
  const LspPositions = loadGlobal("src/js/lsp/LspPositions.js", "LspPositions");
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController", {
    LspPositions,
    TAB_TYPES: { FILE: "file" },
  });
  const controller = Object.create(LspController.prototype);
  controller.editor = { tabManager: { activeFile: file, files: [file] }, cD: null };
  controller.api = api;
  controller.documents = new Map();
  controller.unsupported = new Map();
  controller.changeQueues = new Map();
  controller.syncQueues = new Map();
  controller.syncGeneration = 0;
  controller.diagnosticsByPath = new Map();
  controller.diagnosticsDocuments = [];
  controller.progressByServer = new Map();
  controller.requestToken = 0;
  controller.referencesToken = 0;
  controller.renameToken = 0;
  controller.codeActionsToken = 0;
  controller.symbolsToken = 0;
  controller.formatToken = 0;
  controller.notifications = [];
  controller.notify = (message, level) => controller.notifications.push([level, message]);
  controller.scheduleDiagnosticsOverlay = () => {};
  controller.refreshProblems = () => {};
  controller.refreshDiagnosticsOverlay = () => {};
  controller.refreshStatus = async () => {};
  controller.completionWidget = { show: () => {}, hide: () => {} };
  controller.hideHover = () => {};
  controller.signaturePopover = { hide: () => {} };
  return controller;
}

function syncFile(overrides = {}) {
  return {
    id: 11,
    type: "file",
    path: "/ws/main.py",
    row: 0,
    column: 0,
    editVersion: 0,
    contentGeneration: 1,
    isLoaded: true,
    loadError: null,
    isDiffView: false,
    largeFileMode: false,
    lines: makeFile("import os").lines,
    ...overrides,
  };
}

test("a stale open response arriving after a reset is not registered", async () => {
  const file = syncFile();
  let release = null;
  const controller = syncFixture(file, {
    openDocument: () => new Promise((resolve) => { release = resolve; }),
  });
  controller.inlayToken = 0;
  controller.inlayHints = [{ label: ": stale" }];
  controller.inlayNodes = [{ style: { display: "block" } }];

  const pending = controller.ensureDocument(file);
  // ensureDocument chains through a microtask before calling openDocument.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(typeof release, "function", "the open is in flight");
  // A reset lands while the open is still in flight.
  controller.handleReset();
  assert.equal(controller.inlayToken, 1);
  assert.equal(controller.inlayHints.length, 0);
  assert.equal(controller.inlayNodes[0].style.display, "none");
  release({ success: true, supported: true, path: file.path, languageId: "python", servers: [] });
  await pending;

  assert.equal(
    controller.documents.has(file.id),
    false,
    "the reset cleared the store, so the stale response must not repopulate it",
  );
});

test("a current open response is registered normally", async () => {
  const file = syncFile();
  const controller = syncFixture(file, {
    openDocument: async () => ({
      success: true, supported: true, path: file.path, languageId: "python",
      servers: [{ serverId: "basedpyright" }],
    }),
  });

  await controller.ensureDocument(file);

  const record = controller.documents.get(file.id);
  assert.ok(record, "the document is registered");
  assert.equal(record.languageId, "python");
  assert.equal(record.generation, 1);
});

test("a document edited while opening is reopened instead of registered stale", async () => {
  const file = syncFile();
  const opens = [];
  const controller = syncFixture(file, {
    async openDocument(payload) {
      opens.push(payload);
      // The buffer changes while the open is in flight.
      file.contentGeneration = 2;
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
  });

  await controller.ensureDocument(file);
  await controller.syncQueues.get(file.id);

  assert.ok(opens.length >= 2, "a second open carries the newer content");
  assert.equal(controller.documents.get(file.id)?.generation, 2);
});

test("completion recovers once from LSP_DOCUMENT_NOT_OPEN", async () => {
  const file = syncFile();
  let completionCalls = 0;
  let openCalls = 0;
  const controller = syncFixture(file, {
    async openDocument() {
      openCalls += 1;
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
    async completion() {
      completionCalls += 1;
      if (completionCalls === 1) {
        return { success: false, code: "LSP_DOCUMENT_NOT_OPEN", error: "not open" };
      }
      return { success: true, items: [{ label: "os" }] };
    },
  });

  await controller.ensureDocument(file);
  const result = await controller.requestCompletion(1);

  assert.equal(result.success, true);
  assert.equal(completionCalls, 2, "exactly one retry");
  assert.equal(openCalls, 2, "the document was resynchronized once");
  assert.equal(controller.notifications.length, 0, "a recovered request reports no error");
});

test("completion replies are dropped after cursor navigation", async () => {
  const file = syncFile({ row: 1, column: 7 });
  let releaseCompletion;
  let shown = 0;
  const controller = syncFixture(file, {
    async openDocument() {
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
    completion() {
      return new Promise((resolve) => { releaseCompletion = resolve; });
    },
  });
  controller.completionWidget = { show() { shown += 1; }, hide() {}, isVisible: false };
  controller.scheduleDocumentHighlight = () => {};
  await controller.ensureDocument(file);

  const request = controller.requestCompletion(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof releaseCompletion, "function", "the request reached the server");
  file.column = 8;
  controller.handleCursorChange();
  releaseCompletion({ success: true, items: [{ label: "os" }] });

  assert.equal(await request, null);
  assert.equal(shown, 0, "a late reply cannot reopen suggestions at the new caret");
});

test("completion replies are dropped after a selection change", async () => {
  const file = syncFile({ row: 1, column: 7 });
  let releaseCompletion;
  let shown = 0;
  const controller = syncFixture(file, {
    async openDocument() {
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
    completion() {
      return new Promise((resolve) => { releaseCompletion = resolve; });
    },
  });
  controller.completionWidget = { show() { shown += 1; }, hide() {}, isVisible: false };
  controller.scheduleDocumentHighlight = () => {};
  await controller.ensureDocument(file);

  const request = controller.requestCompletion(1);
  await new Promise((resolve) => setImmediate(resolve));
  controller.handleSelectionChange();
  releaseCompletion({ success: true, items: [{ label: "os" }] });

  assert.equal(await request, null);
  assert.equal(shown, 0, "a changed selection invalidates the pending completion context");
});

test("Escape cancels an explicit completion request before it renders", async () => {
  const file = syncFile({ row: 1, column: 7 });
  let releaseCompletion;
  let shown = 0;
  const controller = syncFixture(file, {
    async openDocument() {
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
    completion() {
      return new Promise((resolve) => { releaseCompletion = resolve; });
    },
  });
  controller.completionWidget = { show() { shown += 1; }, hide() {}, isVisible: false };
  controller.hoverPopover = { isVisible: false };
  controller.signaturePopover = { isVisible: false };
  controller.editor.quickPanel = { isOpen: () => false };
  await controller.ensureDocument(file);

  const request = controller.requestCompletion(1);
  await new Promise((resolve) => setImmediate(resolve));
  controller.handleKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  releaseCompletion({ success: true, items: [{ label: "os" }] });

  assert.equal(await request, null);
  assert.equal(shown, 0, "Escape keeps a late response from opening the widget");
});

test("a completion that keeps failing surfaces the real error without looping", async () => {
  const file = syncFile();
  let completionCalls = 0;
  const controller = syncFixture(file, {
    async openDocument() {
      return { success: true, supported: true, path: file.path, languageId: "python", servers: [] };
    },
    async completion() {
      completionCalls += 1;
      return { success: false, code: "LSP_DOCUMENT_NOT_OPEN", error: "still not open" };
    },
  });

  await controller.ensureDocument(file);
  const result = await controller.requestCompletion(1);

  assert.equal(result, null);
  assert.equal(completionCalls, 2, "two attempts, never a loop");
  assert.deepEqual(controller.notifications.at(-1), ["error", "still not open"]);
});

test("closing a record does not drop a synchronization that is still running", async () => {
  const file = syncFile();
  let release = null;
  let openCalls = 0;
  const controller = syncFixture(file, {
    openDocument: () => {
      openCalls += 1;
      return new Promise((resolve) => { release = resolve; });
    },
    closeDocument: async () => ({ success: true }),
  });

  const pending = controller.ensureDocument(file);
  const record = { fileId: file.id, filePath: file.path, path: file.path, generation: 1 };
  controller.documents.set(file.id, record);
  await controller.closeRecord(record);

  assert.equal(
    controller.syncQueues.has(file.id),
    true,
    "the running queue keeps its ownership so a second open cannot start",
  );

  release({ success: true, supported: true, path: file.path, languageId: "python", servers: [] });
  await pending;
  assert.equal(openCalls, 1);
});

test("the problems panel only reports servers for the active file's language", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  const lines = [];
  controller.problemsPanel = { setServerStatus: (value) => lines.push(value) };
  controller.progressByServer = new Map();
  controller.editor = { tabManager: { activeFile: { language: "javascript" } } };
  controller.status = {
    servers: [
      { id: "basedpyright", languages: ["python"] },
      { id: "typescript-language-server", languages: ["javascript", "typescript"] },
    ],
    sessions: [
      { serverId: "basedpyright", serverName: "Pyright", state: "failed", documents: 0, error: "Executable not found" },
      { serverId: "typescript-language-server", serverName: "TypeScript", state: "ready", documents: 1, error: null },
    ],
  };

  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "TypeScript: ready, 1 document",
    "a missing Python server is not shown while editing JavaScript");

  controller.editor.tabManager.activeFile.language = "python";
  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "Pyright: Executable not found",
    "the missing Python server is shown once a Python file is active");

  // Without definition data the previous behaviour is preserved.
  controller.status = { sessions: [{ serverId: "basedpyright", serverName: "Pyright", state: "failed", documents: 0, error: "Executable not found" }] };
  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "Pyright: Executable not found");
});

test("the problems panel reports persistent server state, not only progress", () => {
  const LspController = loadGlobal("src/js/lsp/LspController.js", "LspController");
  const controller = Object.create(LspController.prototype);
  const lines = [];
  controller.problemsPanel = { setServerStatus: (value) => lines.push(value) };
  controller.progressByServer = new Map();
  controller.status = {
    sessions: [
      { serverId: "basedpyright", serverName: "BasedPyright", state: "ready", documents: 1, error: null },
      { serverId: "eslint-language-server", serverName: "ESLint", state: "failed", documents: 0, error: "executable not found" },
    ],
  };

  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "BasedPyright: ready, 1 document · ESLint: executable not found");

  // A ready server with nothing attached is the silent case worth surfacing.
  controller.status = {
    sessions: [{ serverId: "basedpyright", serverName: "BasedPyright", state: "ready", documents: 0, error: null }],
  };
  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "BasedPyright: ready, no document attached");

  // Transient progress still wins while it exists.
  controller.progressByServer = new Map([["k", { title: "Analyzing", message: null, percentage: 40 }]]);
  controller.updateProblemsStatus();
  assert.equal(lines.at(-1), "Analyzing (40%)");
});
