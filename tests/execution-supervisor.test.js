const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolverPathLookup } = require("./helpers/python");

/**
 * Real-process tests for the execution features added in the redesign:
 * program arguments, several files running at once, and the terminal command
 * description.
 *
 * These load the compiled supervisor from dist/ and run real programs, so a
 * test that passes here really did execute something with the arguments it
 * claims to have passed.
 */

const root = path.resolve(__dirname, "..");
const supervisorPath = path.join(root, "dist/ts/run/RunProcessSupervisor.js");
const argumentsPath = path.join(root, "dist/ts/run/RunArguments.js");

function loadSupervisor() {
  if (!fs.existsSync(supervisorPath))
    throw new Error(`Compiled supervisor missing at ${supervisorPath}. Run "npm run build:main" first.`);
  // eslint-disable-next-line import/no-dynamic-require
  return require(supervisorPath).RunProcessSupervisor;
}

function loadArguments() {
  if (!fs.existsSync(argumentsPath))
    throw new Error(`Compiled arguments module missing at ${argumentsPath}. Run "npm run build:main" first.`);
  // eslint-disable-next-line import/no-dynamic-require
  return require(argumentsPath);
}

/**
 * Pin runtime resolution for a test.
 *
 * The resolver prefers NCE's embedded runtime and then the PATH, so without
 * this a test would run on whichever Node the host has. These tests are about
 * arguments and lifecycle, not about which Node was chosen; the resolution
 * order has its own test file.
 */
function runtimeOptions() {
  return {
    internalRuntime: async () => null,
    // The same lookup the availability probe used, so a test that decided a
    // runtime is installed cannot then fail to resolve it.
    findOnPath: resolverPathLookup(),
    isExecutable: async (candidate) => {
      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    },
  };
}

function createHarness(workspaceRoot, terminalManager = null) {
  const events = [];
  const waiters = [];
  const supervisor = new (loadSupervisor())(
    { window: null, watcher: { getWatchedPath: () => workspaceRoot }, terminalManager },
    { handle() {} },
    runtimeOptions(),
  );

  supervisor.emit = (event) => {
    events.push(event);
    for (const waiter of [...waiters]) {
      if (waiter.match(event)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(event);
      }
    }
  };

  const waitFor = (match, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const found = events.find(match);
      if (found) return resolve(found);
      const timer = setTimeout(() => {
        reject(new Error(`Timed out. Seen: ${events.map((event) => event.type).join(", ")}`));
      }, timeoutMs);
      waiters.push({
        match,
        resolve: (event) => {
          clearTimeout(timer);
          resolve(event);
        },
      });
    });

  return { supervisor, events, waitFor };
}

function makeWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nce-exec-"));
}

function writeProgram(dir, name, source) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source, "utf8");
  return file;
}

test("Run argument IPC uses the shared main-process parser and validator", async () => {
  const handlers = new Map();
  const Supervisor = loadSupervisor();
  const supervisor = new Supervisor(
    { window: null, watcher: { getWatchedPath: () => "/unused" } },
    { handle: (channel, handler) => handlers.set(channel, handler) },
    runtimeOptions(),
  );
  supervisor.handleIPC();

  assert.deepEqual(await handlers.get("Run:parseArguments")({}, '--name "Ada Lovelace"'), {
    ok: true,
    args: ["--name", "Ada Lovelace"],
  });
  assert.equal((await handlers.get("Run:parseArguments")({}, '--name "Ada')).code,
    "UNTERMINATED_QUOTE");
  supervisor.dispose();
});

const hasNode = (() => {
  try {
    return require("node:child_process").spawnSync("node", ["--version"], { timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
})();
/** The stdout of a finished run, joined. */
function stdoutOf(events, runId) {
  return events
    .filter((event) => event.type === "output" && event.runId === runId && event.stream === "stdout")
    .map((event) => event.text)
    .join("");
}

// ---- argument parsing -----------------------------------------------------

test("arguments split on whitespace", () => {
  const { parseProgramArguments } = loadArguments();
  assert.deepEqual(parseProgramArguments("--port 3000 --verbose").args, [
    "--port",
    "3000",
    "--verbose",
  ]);
});

test("quoted values keep their spaces", () => {
  const { parseProgramArguments } = loadArguments();
  assert.deepEqual(parseProgramArguments('--name "Ada Lovelace"').args, ["--name", "Ada Lovelace"]);
  assert.deepEqual(parseProgramArguments("--name 'Ada Lovelace'").args, ["--name", "Ada Lovelace"]);
});

test("an empty quoted string is a real argument", () => {
  const { parseProgramArguments } = loadArguments();
  assert.deepEqual(parseProgramArguments('--label ""').args, ["--label", ""]);
});

test("an escaped quote stays inside the value", () => {
  const { parseProgramArguments } = loadArguments();
  assert.deepEqual(parseProgramArguments('--say "he said \\"hi\\""').args, [
    "--say",
    'he said "hi"',
  ]);
});

test("an unterminated quote is an error, not a truncation", () => {
  const { parseProgramArguments } = loadArguments();
  const result = parseProgramArguments('--name "Ada');
  assert.equal(result.ok, false);
  assert.equal(result.code, "UNTERMINATED_QUOTE");
});

test("shell metacharacters are inert: they stay inside their argument", () => {
  const { parseProgramArguments } = loadArguments();
  const result = parseProgramArguments("--x 'a; rm -rf /' --y $(whoami)");
  assert.equal(result.ok, true);
  // The semicolon and the command substitution are ordinary characters in an
  // argv entry. Nothing here is a shell, so nothing can run them.
  assert.deepEqual(result.args, ["--x", "a; rm -rf /", "--y", "$(whoami)"]);
});

test("a null byte is refused", () => {
  const { parseProgramArguments } = loadArguments();
  const result = parseProgramArguments("--x a\u0000b");
  assert.equal(result.ok, false);
  assert.equal(result.code, "INVALID_ARGUMENTS");
});

test("too many arguments are refused", () => {
  const { parseProgramArguments, MAX_ARGUMENTS } = loadArguments();
  const many = Array.from({ length: MAX_ARGUMENTS + 1 }, (_, index) => `a${index}`).join(" ");
  const result = parseProgramArguments(many);
  assert.equal(result.ok, false);
  assert.equal(result.code, "TOO_MANY_ARGUMENTS");
});

test("an empty string is no arguments at all", () => {
  const { parseProgramArguments } = loadArguments();
  assert.deepEqual(parseProgramArguments("").args, []);
  assert.deepEqual(parseProgramArguments("   ").args, []);
});

// ---- arguments reach the program -----------------------------------------

test("arguments are passed to the program as separate values", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(
    dir,
    "args.js",
    "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
  );
  const { supervisor, events, waitFor } = createHarness(dir);

  const started = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "args.js",
    args: ["--port", "3000", "--name", "Ada Lovelace"],
    mode: "panel",
  });
  assert.equal(started.ok, true);

  await waitFor((event) => event.type === "exit" && event.runId === started.runId);
  assert.deepEqual(JSON.parse(stdoutOf(events, started.runId)), [
    "--port",
    "3000",
    "--name",
    "Ada Lovelace",
  ]);
});

test("an argument that looks like a shell command is not executed", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(
    dir,
    "inert.js",
    "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
  );
  const { supervisor, events, waitFor } = createHarness(dir);

  const started = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "inert.js",
    args: ["; echo pwned", "&& echo pwned"],
    mode: "panel",
  });

  await waitFor((event) => event.type === "exit" && event.runId === started.runId);
  const output = stdoutOf(events, started.runId);
  assert.equal(output.includes("pwned"), true, "the text is echoed as data");
  assert.deepEqual(JSON.parse(output), ["; echo pwned", "&& echo pwned"]);
});

// ---- several files at once ------------------------------------------------

test("two files can run at the same time", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const first = writeProgram(
    dir,
    "slow.js",
    "setTimeout(() => process.stdout.write('slow done'), 400);\n",
  );
  const second = writeProgram(dir, "fast.js", "process.stdout.write('fast done');\n");
  const { supervisor, events, waitFor } = createHarness(dir);

  const a = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: first,
    language: "javascript",
    name: "slow.js",
    mode: "panel",
  });
  const b = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: second,
    language: "javascript",
    name: "fast.js",
    mode: "panel",
  });

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.runId, b.runId);

  await waitFor((event) => event.type === "exit" && event.runId === b.runId);
  await waitFor((event) => event.type === "exit" && event.runId === a.runId);

  assert.equal(stdoutOf(events, a.runId), "slow done");
  assert.equal(stdoutOf(events, b.runId), "fast done");
});

test("the same file cannot run twice at once", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "once.js", "setTimeout(() => {}, 300);\n");
  const { supervisor, waitFor } = createHarness(dir);

  const request = {
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "once.js",
    mode: "panel",
  };

  const first = await supervisor.start(request);
  const second = await supervisor.start(request);

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.error.code, "ALREADY_RUNNING");

  await supervisor.stop(first.runId);
  await waitFor((event) => event.type === "state" && event.state === "cancelled");
});

test("stopping one file leaves the other running", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const first = writeProgram(dir, "keep.js", "setTimeout(() => {}, 600);\n");
  const second = writeProgram(dir, "kill.js", "setTimeout(() => {}, 600);\n");
  const { supervisor, events, waitFor } = createHarness(dir);

  const a = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: first,
    language: "javascript",
    name: "keep.js",
    mode: "panel",
  });
  const b = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: second,
    language: "javascript",
    name: "kill.js",
    mode: "panel",
  });

  await waitFor((event) => event.type === "state" && event.runId === b.runId && event.state === "running");
  await supervisor.stop(b.runId);
  await waitFor((event) => event.type === "state" && event.runId === b.runId && event.state === "cancelled");

  // The other process is untouched and still listed.
  const listed = supervisor.list();
  assert.equal(listed.runs.some((run) => run.runId === a.runId), true);
  assert.equal(listed.runs.some((run) => run.runId === b.runId), false);

  await supervisor.stop(a.runId);
  await waitFor((event) => event.type === "state" && event.runId === a.runId && event.state === "cancelled");
  assert.equal(events.some((event) => event.type === "error" && event.runId === a.runId), false);
});

test("the live run list names each file and its mode", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "listed.js", "setTimeout(() => {}, 500);\n");
  const { supervisor, waitFor } = createHarness(dir);

  const started = await supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "listed.js",
    args: ["--flag"],
    mode: "terminal",
  });
  await waitFor((event) => event.type === "state" && event.state === "running");

  const listed = supervisor.list();
  assert.equal(listed.runs.length, 1);
  assert.equal(listed.runs[0].targetPath, path.resolve(file));
  assert.equal(listed.runs[0].mode, "terminal");
  assert.deepEqual(listed.runs[0].args, ["--flag"]);
  assert.equal(listed.runs[0].runId, started.runId);

  await supervisor.stop(started.runId);
  await waitFor((event) => event.type === "state" && event.state === "cancelled");
});

// ---- the terminal command -------------------------------------------------

test("the terminal command is described, not executed", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "described.js", "process.stdout.write('ran');\n");
  const { supervisor, events } = createHarness(dir);

  const described = await supervisor.describeTerminalCommand({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "described.js",
    args: ["--verbose"],
  });

  assert.equal(described.ok, true);
  assert.equal(described.executable, process.execPath);
  assert.equal(path.isAbsolute(described.executable), true);
  assert.equal(described.cwd, path.resolve(dir));
  // The script path and the arguments are separate argv entries.
  assert.equal(described.args.length, 2);
  assert.equal(described.args[0], path.relative(dir, file));
  assert.equal(described.args[1], "--verbose");
  // Nothing was started.
  assert.equal(events.length, 0);
});

test("the terminal command is refused outside the workspace", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const outside = makeWorkspace();
  const file = writeProgram(outside, "outside.js", "");
  const { supervisor } = createHarness(dir);

  const described = await supervisor.describeTerminalCommand({
    strategy: "node-script",
    projectRoot: outside,
    workspaceRoot: outside,
    target: file,
    language: "javascript",
    name: "outside.js",
  });

  assert.equal(described.ok, false);
  assert.equal(described.error.code, "OUTSIDE_WORKSPACE");
});

test("the terminal command refuses a non-array argument list", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "bad.js", "");
  const { supervisor } = createHarness(dir);

  const described = await supervisor.describeTerminalCommand({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "bad.js",
    args: "--verbose",
  });

  assert.equal(described.ok, false);
  assert.equal(described.error.code, "INVALID_REQUEST");
});

test("Run in Terminal passes validated executable and argv directly to TerminalManager", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "direct.js", "process.exit(0);\n");
  let captured = null;
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  const terminalManager = {
    async getWorkspaceScope() {
      const cwd = await fs.promises.realpath(dir);
      return { workspaceKey: "workspace-key", cwd: process.platform === "win32" ? cwd.toUpperCase() : cwd + path.sep };
    },
    programResult: () => exited,
    async stopProgramSession(id) {
      assert.equal(id, "pty-run-1");
      finish({ exitCode: null, signal: "15" });
      return true;
    },
    async startProgramSession(invocation, size, workspaceKey) {
      captured = { invocation, size, workspaceKey };
      return { success: true, sessionId: "pty-run-1", shell: "Run", cwd: invocation.cwd, workspaceKey };
    },
  };
  const { supervisor, waitFor } = createHarness(dir, terminalManager);
  const args = ["", "with spaces", 'quote "', "C:\\folder\\", "; echo secondary", "雪🙂"];
  const started = await supervisor.startTerminalRun({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "direct.js",
    args,
  }, { cols: 90, rows: 28 }, "workspace-key");

  assert.equal(started.success, true, JSON.stringify(started));
  assert.equal(captured.invocation.executable, process.execPath);
  assert.deepEqual(captured.invocation.args, [path.relative(dir, file), ...args]);
  assert.equal(captured.invocation.cwd, path.resolve(dir));
  assert.deepEqual(captured.size, { cols: 90, rows: 28 });
  assert.equal(captured.workspaceKey, "workspace-key");
  assert.equal((await supervisor.startTerminalRun({
    strategy: "node-script", projectRoot: dir, workspaceRoot: dir, target: file, language: "javascript",
  }, { cols: 90, rows: 28 }, "workspace-key")).error.code, "ALREADY_RUNNING");
  assert.equal(await supervisor.stop(started.sessionId), true);
  const event = await waitFor((item) => item.type === "exit" && item.sessionId === started.sessionId);
  assert.equal(event.cancelled, true);
  supervisor.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Run in Terminal refuses a request before creating a PTY when target validation fails", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const outside = makeWorkspace();
  const file = writeProgram(outside, "outside.js", "");
  let starts = 0;
  const { supervisor } = createHarness(dir, {
    async startProgramSession() { starts += 1; return { success: true, sessionId: "should-not-exist" }; },
  });
  const refused = await supervisor.startTerminalRun({
    strategy: "node-script", projectRoot: dir, workspaceRoot: dir, target: file,
    language: "javascript", name: "outside.js", args: [],
  }, { cols: 80, rows: 24 }, "workspace-key");
  assert.equal(refused.success, false);
  assert.equal(refused.error.code, "OUTSIDE_WORKSPACE");
  assert.equal(starts, 0);
  supervisor.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("Run in Terminal refuses unknown shell metadata instead of treating it as POSIX", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "direct.js", "");
  let starts = 0;
  const { supervisor } = createHarness(dir, {
    async startProgramSession() { starts += 1; return { success: true, sessionId: "should-not-exist" }; },
  });
  const refused = await supervisor.startTerminalRun({
    strategy: "node-script", projectRoot: dir, workspaceRoot: dir, target: file,
    language: "javascript", name: "direct.js", args: [], shell: "mystery-shell",
  }, { cols: 80, rows: 24 }, "workspace-key");
  assert.equal(refused.success, false);
  assert.equal(refused.error.code, "UNSUPPORTED_SHELL");
  assert.equal(starts, 0);
  supervisor.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("preparation rejects a concurrent launch and cannot survive a workspace change", async (t) => {
  const dir = makeWorkspace();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeProgram(dir, "pending.js", "process.exit(0)");
  let resolved;
  const waiting = new Promise((resolve) => { resolved = resolve; });
  let entered;
  const preparing = new Promise((resolve) => { entered = resolve; });
  const supervisor = new (loadSupervisor())(
    { window: null, watcher: { getWatchedPath: () => dir } },
    { handle() {} },
    {
      ...runtimeOptions(),
      internalRuntime: async () => {
        entered();
        await waiting;
        return { executable: process.execPath, version: process.version };
      },
    },
  );
  t.after(() => supervisor.dispose());
  const request = {
    strategy: "node-script", projectRoot: dir, workspaceRoot: dir, target: file, language: "javascript",
  };
  const pending = supervisor.start(request);
  await preparing;
  assert.equal((await supervisor.start(request)).error.code, "ALREADY_RUNNING");
  supervisor.workspaceChanged();
  resolved();
  assert.equal((await pending).error.code, "WORKSPACE_CHANGED");
  assert.equal(supervisor.getActiveRunId(), null);
});

test("a filename beginning with a dash is a script path, not a runtime option", async (t) => {
  const dir = makeWorkspace();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeProgram(dir, "--version.js", "console.log('script-ran')");
  const { supervisor, waitFor } = createHarness(dir);
  t.after(() => supervisor.dispose());
  const started = await supervisor.start({
    strategy: "node-script", projectRoot: dir, workspaceRoot: dir, target: file, language: "javascript",
  });
  assert.equal(started.ok, true);
  assert.match((await waitFor((event) => event.type === "output")).text, /script-ran/);
  assert.equal((await waitFor((event) => event.type === "exit")).exitCode, 0);
});
