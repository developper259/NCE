const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

// A minimal DOM: the panel only creates elements, appends them and sets text.
class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.className = "";
    this.dataset = {};
    this.children = [];
    this._textContent = "";
    this.hidden = false;
    this.listeners = new Map();
  }

  get textContent() {
    return this.children.length
      ? this.children.map((child) => child.textContent).join("")
      : this._textContent;
  }
  set textContent(value) {
    this.children = [];
    this._textContent = String(value ?? "");
  }

  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren(...nodes) {
    this.children = [...nodes];
    this._textContent = "";
  }
  setAttribute(name, value) { this.attributes = { ...(this.attributes || {}), [name]: value }; }
  removeAttribute() {}
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name) { this.listeners.delete(name); }
  querySelector() { return null; }
  focus() {}
  remove() {}
}

function createPanel() {
  const ProblemsPanel = loadGlobal("src/js/lsp/ProblemsPanel.js", "ProblemsPanel", {
    document: { createElement: (tagName) => new FakeElement(tagName) },
  });
  const panel = new ProblemsPanel({ fileExplorer: { rootPath: "/ws" } }, {});
  return { panel, ProblemsPanel };
}

test("the Problems summary preserves spaces between its severity segments", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.ts",
    uri: "file:///ws/a.ts",
    diagnostics: [
      { severity: 1, message: "Error one", range: { start: { line: 0, character: 0 } } },
      { severity: 1, message: "Error two", range: { start: { line: 1, character: 0 } } },
      { severity: 2, message: "Warning one", range: { start: { line: 2, character: 0 } } },
      { severity: 3, message: "Info one", range: { start: { line: 3, character: 0 } } },
    ],
  }]);

  assert.equal(panel.summary.textContent, "2 errors, 1 warning, 1 info, 0 hints");

  const items = panel.summary.children.filter(
    (child) => child.className === "problems-panel-summary-item",
  );
  assert.deepEqual(
    items.map((item) => [item.dataset.severity, item.textContent]),
    [
      ["error", "2 errors"],
      ["warning", "1 warning"],
      ["info", "1 info"],
      ["hint", "0 hints"],
    ],
  );

  // Severity is carried per segment, the way the bottom bar does it.
  assert.equal(items[0].dataset.count, "2");
  assert.equal(items[1].dataset.count, "1");
  // Info has no severity colour in the palette; it stays plain header text.
  assert.equal(items[2].dataset.count, "1");

  // The separators are their own muted spans, so the counts are not one run.
  const separators = panel.summary.children.filter(
    (child) => child.className === "problems-panel-summary-separator",
  );
  assert.deepEqual(separators.map((node) => node.textContent), [", ", ", ", ", "]);
});

// The panel used to be one flat list sorted by severity, so the file a problem
// belonged to was only visible in the trailing meta text. Problems are grouped
// by file now, and the header of a group carries the per-file counts.
test("problems are grouped by file, with per-file counts", () => {
  const { panel } = createPanel();
  panel.render([
    {
      path: "/ws/a.ts",
      uri: "file:///ws/a.ts",
      diagnostics: [
        { severity: 1, message: "Error one", range: { start: { line: 0, character: 0 } } },
        { severity: 2, message: "Warning one", range: { start: { line: 2, character: 0 } } },
      ],
    },
    {
      path: "/ws/b.ts",
      uri: "file:///ws/b.ts",
      diagnostics: [
        { severity: 4, message: "Hint one", range: { start: { line: 5, character: 0 } } },
      ],
    },
  ]);

  const groups = panel.list.children.filter((child) => child.className === "problem-group");
  assert.deepEqual(groups.map((group) => group.dataset.path), ["/ws/a.ts", "/ws/b.ts"]);
  // The group names the file relative to the workspace root.
  const names = groups.map((group) =>
    group.children.find((child) => child.className === "problem-group-name").textContent);
  assert.deepEqual(names, ["a.ts", "b.ts"]);
  // Only the severities present in a group get a badge.
  const badges = (group) => group.children
    .filter((child) => String(child.className).startsWith("problem-group-count"))
    .map((child) => [child.className, child.textContent]);
  assert.deepEqual(badges(groups[0]), [
    ["problem-group-count problem-group-count-error", "1"],
    ["problem-group-count problem-group-count-warning", "1"],
  ]);
  assert.deepEqual(badges(groups[1]), [
    ["problem-group-count problem-group-count-hint", "1"],
  ]);
  // The rows follow their group.
  const rows = panel.list.children.filter((child) => child.className?.startsWith("problem-row"));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].dataset.path, "/ws/a.ts");
  assert.equal(rows[2].dataset.path, "/ws/b.ts");
});

// Filtering by severity is the shortest path from "too many warnings" to the
// list of errors, so the summary segments are the filter control.
test("a severity filter hides its rows and says so when nothing is left", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.ts",
    uri: "file:///ws/a.ts",
    diagnostics: [
      { severity: 1, message: "Error one", range: { start: { line: 0, character: 0 } } },
      { severity: 2, message: "Warning one", range: { start: { line: 1, character: 0 } } },
    ],
  }]);

  assert.equal(panel.toggleSeverity("warning"), false);
  const rows = panel.list.children.filter((child) => child.className?.startsWith("problem-row"));
  assert.deepEqual(rows.map((row) => row.dataset.path), ["/ws/a.ts"]);
  assert.equal(rows.length, 1);
  assert.match(rows[0].className, /problem-error/);

  // Hiding the last visible severity leaves an explanation, not a blank panel.
  panel.toggleSeverity("error");
  assert.equal(panel.empty.hidden, false);
  assert.equal(panel.empty.textContent, "No problems match the current filter.");

  // Showing a severity again brings its rows back.
  assert.equal(panel.toggleSeverity("error"), true);
  assert.equal(
    panel.list.children.filter((child) => child.className?.startsWith("problem-row")).length,
    1,
  );
});

// A collapsed group keeps its header and its counts, and hides only its rows.
test("a file group collapses and expands", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.ts",
    uri: "file:///ws/a.ts",
    diagnostics: [
      { severity: 1, message: "Error one", range: { start: { line: 0, character: 0 } } },
      { severity: 1, message: "Error two", range: { start: { line: 1, character: 0 } } },
    ],
  }]);

  assert.equal(panel.toggleGroup("/ws/a.ts"), false);
  const groups = panel.list.children.filter((child) => child.className === "problem-group");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].attributes["aria-expanded"], "false");
  assert.equal(
    panel.list.children.filter((child) => child.className?.startsWith("problem-row")).length,
    0,
  );

  assert.equal(panel.toggleGroup("/ws/a.ts"), true);
  assert.equal(
    panel.list.children.filter((child) => child.className?.startsWith("problem-row")).length,
    2,
  );
});

// A hint is severity 4. It used to be counted as information, so a server that
// sent hints reported more information than it had and never reported a hint.
test("hints get their own segment instead of inflating the information count", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.ts",
    uri: "file:///ws/a.ts",
    diagnostics: [
      { severity: 3, message: "Info", range: { start: { line: 0, character: 0 } } },
      { severity: 4, message: "Hint one", range: { start: { line: 1, character: 0 } } },
      { severity: 4, message: "Hint two", range: { start: { line: 2, character: 0 } } },
    ],
  }]);

  const items = panel.summary.children.filter(
    (child) => child.className === "problems-panel-summary-item",
  );
  assert.deepEqual(
    items.map((item) => [item.dataset.severity, item.textContent]),
    [
      ["error", "0 errors"],
      ["warning", "0 warnings"],
      ["info", "1 info"],
      ["hint", "2 hints"],
    ],
  );
  assert.equal(items[3].dataset.count, "2");
});

test("a zero count is not coloured, so an empty severity stays quiet", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.ts",
    uri: "file:///ws/a.ts",
    diagnostics: [
      { severity: 1, message: "Only an error", range: { start: { line: 0, character: 0 } } },
    ],
  }]);

  assert.equal(panel.summary.textContent, "1 error, 0 warnings, 0 infos, 0 hints");
  const items = panel.summary.children.filter(
    (child) => child.className === "problems-panel-summary-item",
  );
  assert.equal(items[0].dataset.count, "1");
  // No data-count means the CSS severity rule cannot match: zero is not a state.
  assert.equal(items[1].dataset.count, undefined);
  assert.equal(items[2].dataset.count, undefined);
  assert.equal(items[3].dataset.count, undefined);
});

// Diagnostic source and serverName stay in the model for other consumers, but
// the Problems row metadata only shows position and, when available, code.
test("problem metadata shows position and code without source or server names", () => {
  const { panel } = createPanel();
  panel.render([{
    path: "/ws/a.py",
    uri: "file:///ws/a.py",
    diagnostics: [
      {
        severity: 1,
        message: "Undefined variable",
        source: "Pyright",
        serverName: "Pyright Language Server",
        range: { start: { line: 3, character: 7 } },
      },
      {
        severity: 2,
        message: "Unused variable",
        source: "eslint",
        serverName: "ESLint Language Server",
        code: "no-unused-vars",
        range: { start: { line: 5, character: 2 } },
      },
    ],
  }]);

  const rows = panel.list.children.filter((child) => child.className?.startsWith("problem-row"));
  assert.equal(rows.length, 2);
  const [withoutCode, withCode] = rows.map((row) =>
    row.children.find((child) => child.className === "problem-meta"),
  );
  assert.ok(withoutCode && withCode, "both rows still carry a meta segment");
  assert.equal(withoutCode.textContent, "4:8");
  assert.ok(!withoutCode.textContent.includes("Pyright"));
  assert.ok(!withoutCode.textContent.includes("Pyright Language Server"));
  assert.equal(withCode.textContent, "6:3 \u00B7 no-unused-vars");
  assert.ok(!withCode.textContent.includes("eslint"));
  assert.ok(!withCode.textContent.includes("ESLint Language Server"));

  assert.equal(panel.lastEntries[0].diagnostic.source, "Pyright");
  assert.equal(panel.lastEntries[0].diagnostic.serverName, "Pyright Language Server");
  assert.equal(panel.lastEntries[1].diagnostic.source, "eslint");
  assert.equal(panel.lastEntries[1].diagnostic.serverName, "ESLint Language Server");
});
