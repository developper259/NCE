const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

async function scenario(t, extension, source, options = {}) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce native source ")));
  t.after(() => fs.rm(workspace, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(workspace, `main with spaces.${extension}`);
  await fs.writeFile(file, source);
  const supervisor = new RunProcessSupervisor({ watcher: { getWatchedPath: () => workspace } }, { handle() {} }, {
    configuredCompiler: (kind) => process.env[kind === "cpp" ? "NCE_TEST_CXX" : "NCE_TEST_CC"] || null,
    ...options,
  });
  t.after(() => supervisor.dispose());
  return { workspace, file, supervisor };
}

async function start(fixture, action, compileArgs) {
  const { workspace, file, supervisor } = fixture;
  const events = [];
  let done;
  const exited = new Promise((resolve) => { done = resolve; });
  const timer = setTimeout(() => done(null), 20000);
  supervisor.emit = (event) => {
    events.push(event);
    if (event.type === "exit") done(event);
  };
  try {
    const launched = await supervisor.start({
      workspaceRoot: workspace, projectRoot: workspace, target: file, strategy: "compiled-file",
      action, args: ["space here"], compileArgs,
    });
    if (!launched.ok) return { error: launched.error };
    const exit = await exited;
    assert.ok(exit, JSON.stringify(events));
    return { exit, events, output: events.filter((event) => event.type === "output").map((event) => event.text).join("") };
  } finally { clearTimeout(timer); }
}

test("C builds a real executable in a controlled folder, and Build & Run preserves argv", async (t) => {
  const fixture = await scenario(t, "c", [
    '#include "values.h"',
    "#include <stdio.h>",
    'int main(int argc, char **argv) { if (argc != 2) return 7; printf("%d %s\\n", COUNT, argv[1]); return 0; }',
  ].join("\n"));
  const include = path.join(fixture.workspace, "include with spaces");
  await fs.mkdir(include);
  await fs.writeFile(path.join(include, "values.h"), "#define COUNT 42\n");
  const args = ["-I", include, "-Wall"];
  const built = await start(fixture, "build", args);
  assert.equal(built.exit?.exitCode, 0, JSON.stringify(built));
  assert.equal(built.events.some((event) => event.phase === "running"), false);
  const artifact = built.events.find((event) => event.text?.startsWith("Artifact: ")).text.slice(10);
  assert.notEqual(path.dirname(artifact), fixture.workspace);
  assert.ok((await fs.stat(artifact)).isFile());
  const executed = await start(fixture, "build-and-run", args);
  assert.equal(executed.exit?.exitCode, 0, JSON.stringify(executed));
  assert.match(executed.output, /42 space here/);
  assert.deepEqual((await fs.readdir(fixture.workspace)).sort(), ["include with spaces", "main with spaces.c"]);
});

test("C++ really compiles and a subsequent compiler error never starts the program", async (t) => {
  const fixture = await scenario(t, "cxx", [
    "#include <iostream>",
    'int main() { std::cout << "C++ ran" << std::endl; }',
  ].join("\n"));
  const result = await start(fixture, "run", ["-std=c++17"]);
  assert.equal(result.exit?.exitCode, 0, JSON.stringify(result));
  assert.match(result.output, /C\+\+ ran/);
  await fs.writeFile(fixture.file, 'int main() { fail ; }');
  const failed = await start(fixture, "run");
  assert.notEqual(failed.exit?.exitCode, 0);
  assert.match(failed.output, /error:/i);
  assert.equal(failed.events.some((event) => event.phase === "running"), false);
});

test("a missing explicit compiler and output-overriding compiler flags are rejected", async (t) => {
  const fixture = await scenario(t, "c", "int main() { return 0; }");
  const rejected = await start(fixture, "build", ["-o", path.join(fixture.workspace, "forbidden")]);
  assert.equal(rejected.error?.code, "INVALID_BUILD_ARGUMENTS");
  const unavailable = await scenario(t, "c", "int main() { return 0; }", {
    configuredCompiler: () => path.join(fixture.workspace, "missing-compiler"),
  });
  assert.equal((await start(unavailable, "build")).error?.code, "COMPILER_UNAVAILABLE");
});

test("a compiled terminal task hands the new executable to a dedicated PTY only after success", async (t) => {
  const fixture = await scenario(t, "c", "int main() { return 0; }");
  let spawned;
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  const key = "workspace-pty";
  fixture.supervisor.window.terminalManager = {
    getWorkspaceScope: async () => ({ cwd: fixture.workspace, workspaceKey: key }),
    startProgramSession: async (invocation) => {
      assert.ok((await fs.stat(invocation.executable)).isFile());
      spawned = invocation;
      return { success: true, sessionId: "compiled-pty", shell: "Run", cwd: fixture.workspace, workspaceKey: key };
    },
    programResult: () => exited,
    stopProgramSession: async () => { finish({ exitCode: 0, signal: null }); return true; },
  };
  const request = { workspaceRoot: fixture.workspace, projectRoot: fixture.workspace,
    target: fixture.file, strategy: "compiled-file", args: ["space here", "literal & |"],
    requestId: "terminal-fixture" };
  const events = [];
  fixture.supervisor.emit = (event) => events.push(event);
  const started = await fixture.supervisor.startTerminalRun(request, { cols: 80, rows: 24 }, key);
  assert.equal(started.success, true, JSON.stringify(started));
  assert.deepEqual(spawned.args, request.args);
  assert.ok(events.some((event) => event.phase === "building"));
  assert.equal(await fixture.supervisor.stop(started.sessionId), true);
  spawned = null;
  await fs.writeFile(fixture.file, 'int main() { missing; }');
  const rejected = await fixture.supervisor.startTerminalRun(request, { cols: 80, rows: 24 }, key);
  assert.equal(rejected.success, false);
  assert.equal(rejected.error.code, "BUILD_FAILED");
  assert.equal(spawned, null);
});
