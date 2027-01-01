const test = require("node:test");
const assert = require("node:assert/strict");
const { CompilerOutput, parseCompilerLine } = require("../dist/ts/run/CompilerDiagnostics");
const { loadGlobals } = require("./helpers/runtime");

test("compiler parsers preserve locations with spaces and Windows drives", () => {
  const ts = parseCompilerLine("typescript",
    "C:\\work with spaces\\main.ts(2,7): error TS2322: Type mismatch.", "C:\\project", "win32");
  assert.deepEqual(ts, { path: "C:\\work with spaces\\main.ts", line: 1, column: 6,
    severity: 1, message: "Type mismatch.", source: "TypeScript", code: "TS2322" });
  assert.equal(parseCompilerLine("gcc", "ld: symbol not found", "/work", "linux"), null);
  assert.deepEqual(parseCompilerLine("gcc", "src/a b.c:2:6: warning: unused", "/work", "linux"),
    { path: "/work/src/a b.c", line: 1, column: 5, severity: 2, message: "unused", source: "GCC" });
  const output = new CompilerOutput("clang", process.cwd());
  output.write("\u001b[31");
  output.write("msrc/a b.c:11:2:\u001b[0m fatal er");
  output.write("ror: header not found\r\nunknown\n");
  assert.equal(output.finish()[0].message, "header not found");
  assert.equal(output.finish()[0].line, 10);
  assert.equal(output.finish()[0].source, "Clang");
});

test("build diagnostics replace only their own task and never overwrite LSP documents", () => {
  const { BuildDiagnostics, LspController } = loadGlobals(
    ["src/js/run/BuildDiagnostics.js", "src/js/lsp/LspController.js"], "({ BuildDiagnostics, LspController })",
    { NCEPath: { equals: (a, b) => a === b } },
  );
  const lsp = [{ path: "lsp-doc", diagnostics: [{ message: "LSP" }] }];
  const editor = { api: {}, fileExplorer: { rootPath: "/workspace" }, lspController: { refreshProblems() {} } };
  const builds = new BuildDiagnostics(editor);
  const event = (id, task, documents, begin = false) => ({
    type: "diagnostics", runId: id, targetPath: task, workspace: "/workspace", begin, documents,
  });
  const first = { path: "first" }, second = { path: "second" };
  builds.update(event("a", "task-a", [], true));
  builds.update(event("a", "task-a", [first]));
  builds.update(event("b", "task-b", [], true));
  builds.update(event("b", "task-b", [second]));
  builds.update(event("c", "task-a", [], true));
  assert.equal(builds.update(event("a", "task-a", [first])), false);
  const problems = LspController.prototype.problemDocuments.call({ diagnosticsDocuments: lsp, editor: { buildDiagnostics: builds } });
  assert.deepEqual(Array.from(problems, (item) => item.path), ["lsp-doc", "second"]);
  editor.fileExplorer.rootPath = "/different";
  builds.clear();
  assert.equal(builds.update(event("d", "task-a", [first], true)), false);
  assert.deepEqual([...builds.documents()], []);
});
