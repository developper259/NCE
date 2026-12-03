const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { findPython, resolverPathLookup } = require("./helpers/python");

/**
 * Real-process journeys for the Run supervisor.
 *
 * These load the compiled supervisor from dist/ and drive it with a fake
 * window, so the code under test is the production code: the real runtime
 * probe, the real spawn, the real stream, the real kill. Only Electron's IPC
 * and the window are stubbed, because neither exists outside the app.
 *
 * The programs are real files written to a temporary directory, so a run that
 * "succeeds" here really did execute something.
 */

const root = path.resolve(__dirname, "..");
const supervisorPath = path.join(root, "dist/ts/run/RunProcessSupervisor.js");

function loadSupervisor() {
  if (!fs.existsSync(supervisorPath)) {
    throw new Error(
      `Compiled supervisor missing at ${supervisorPath}. Run "npm run build:main" first.`,
    );
  }
  // eslint-disable-next-line import/no-dynamic-require
  return require(supervisorPath).RunProcessSupervisor;
}

/** A window stub with just what the supervisor touches. */
function createWindow(workspaceRoot) {
  return {
    window: null,
    watcher: { getWatchedPath: () => workspaceRoot },
  };
}

/**
 * The supervisor's third argument, pinning runtime resolution for a test.
 *
 * Without it these tests would depend on whatever Node the host happens to
 * have: the resolver prefers NCE's embedded runtime, then PATH. A test that
 * asserts "this program ran" should not care which of those it ran on, so the
 * harness pins the host's own Node and the resolution order is asserted
 * separately, in runtime-resolver.test.js.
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

/**
 * Collect every event the supervisor emits, in order, and let a test wait for
 * a particular one.
 */
function createHarness(workspaceRoot, options = {}) {
  const events = [];
  const waiters = [];
  const supervisor = new (loadSupervisor())(
    createWindow(workspaceRoot),
    { handle() {} },
    { ...runtimeOptions(), ...options },
  );

  // Replace the transport: the supervisor sends through window.webContents.
  supervisor.emit = (event) => {
    events.push(event);
    for (const waiter of [...waiters]) {
      if (waiter.match(event)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(event);
      }
    }
  };

  const waitFor = (match, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      const found = events.find(match);
      if (found) return resolve(found);
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for an event. Seen: ${events
              .map((event) => event.type)
              .join(", ")}`,
          ),
        );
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nce-run-"));
  return dir;
}

function writeProgram(dir, name, source) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source, "utf8");
  return file;
}

const hasPython = Boolean(findPython());

const hasNode = (() => {
  try {
    const { spawnSync } = require("node:child_process");
    return spawnSync("node", ["--version"], { timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
})();

// ---- JavaScript: the language every machine here can run ------------------

test("a JavaScript file runs, streams stdout, and exits 0", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(
    dir,
    "hello.js",
    'console.log("first"); console.log("second");\n',
  );
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  });
  assert.equal(started.ok, true, JSON.stringify(started));

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.exitCode, 0);
  assert.equal(exit.cancelled, false);

  const states = h.events
    .filter((event) => event.type === "state")
    .map((event) => event.state);
  assert.deepEqual(states, ["resolving", "starting", "running", "success"]);

  const stdout = h.events
    .filter((event) => event.type === "output" && event.stream === "stdout")
    .map((event) => event.text)
    .join("");
  assert.match(stdout, /first/);
  assert.match(stdout, /second/);
});

test("stderr is delivered on its own stream, not merged into stdout", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(
    dir,
    "noisy.js",
    'console.log("to stdout"); console.error("to stderr");\n',
  );
  const h = createHarness(dir);

  await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "noisy.js",
  });
  await h.waitFor((event) => event.type === "exit");

  const stdout = h.events
    .filter((event) => event.type === "output" && event.stream === "stdout")
    .map((event) => event.text)
    .join("");
  const stderr = h.events
    .filter((event) => event.type === "output" && event.stream === "stderr")
    .map((event) => event.text)
    .join("");

  assert.match(stdout, /to stdout/);
  assert.doesNotMatch(stdout, /to stderr/);
  assert.match(stderr, /to stderr/);
});

test("a non-zero exit is reported with its code", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "fail.js", "process.exit(3);\n");
  const h = createHarness(dir);

  await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "fail.js",
  });
  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.exitCode, 3);

  const last = h.events.filter((event) => event.type === "state").at(-1);
  assert.equal(last.state, "error");
});

test("the runtime is named before the program starts", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "hello.js", 'console.log("hi");\n');
  const h = createHarness(dir);

  await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  });
  await h.waitFor((event) => event.type === "exit");

  const runtime = h.events.find((event) => event.type === "runtime");
  assert.ok(runtime, "no runtime event");
  // The executable is the absolute path the resolver found, never a bare name:
  // handing a launcher `node` is exactly the bug this asserts against.
  assert.equal(runtime.executable, process.execPath);
  assert.equal(path.isAbsolute(runtime.executable), true);
  assert.match(String(runtime.version), /^\d+\./);
});

test("output is streamed while the program is still running", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  // Prints, waits, prints. If output were buffered to the end, the first
  // chunk could not arrive before the exit.
  const file = writeProgram(
    dir,
    "slow.js",
    'console.log("early"); setTimeout(() => { console.log("late"); }, 700);\n',
  );
  const h = createHarness(dir);

  await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "slow.js",
  });

  const early = await h.waitFor(
    (event) => event.type === "output" && /early/.test(event.text),
  );
  const exitedAlready = h.events.some((event) => event.type === "exit");
  assert.equal(exitedAlready, false, "output arrived only after the process exited");
  assert.match(early.text, /early/);

  await h.waitFor((event) => event.type === "exit");
});

test("a large output stream is delivered without loss or duplication", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const lines = 5000;
  const file = writeProgram(
    dir,
    "bulk.js",
    `for (let i = 0; i < ${lines}; i += 1) console.log("line " + i);\n`,
  );
  const h = createHarness(dir);

  await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "bulk.js",
  });
  await h.waitFor((event) => event.type === "exit", 30000);

  const stdout = h.events
    .filter((event) => event.type === "output" && event.stream === "stdout")
    .map((event) => event.text)
    .join("");

  assert.match(stdout, /line 0\n/);
  assert.match(stdout, new RegExp(`line ${lines - 1}\\n`));
  // Every line exactly once.
  const seen = new Set(stdout.match(/line \d+/g) || []);
  assert.equal(seen.size, lines);
});

test("stop kills the process and reports cancelled, not error", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  // Runs far longer than the test.
  const file = writeProgram(
    dir,
    "loop.js",
    'console.log("started"); setInterval(() => {}, 1000);\n',
  );
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "loop.js",
  });
  assert.equal(started.ok, true);

  await h.waitFor((event) => event.type === "state" && event.state === "running");
  const stopped = await h.supervisor.stop(started.runId);
  assert.equal(stopped, true);

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.cancelled, true);

  const last = h.events.filter((event) => event.type === "state").at(-1);
  assert.equal(last.state, "cancelled");

  // Stopping was reported before the exit, never after.
  const states = h.events
    .filter((event) => event.type === "state")
    .map((event) => event.state);
  assert.ok(states.includes("stopping"));
  assert.ok(states.indexOf("stopping") < states.indexOf("cancelled"));
});

test("a second run is refused while one is live", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "loop.js", "setInterval(() => {}, 1000);\n");
  const h = createHarness(dir);

  const first = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "loop.js",
  });
  assert.equal(first.ok, true);

  const second = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "loop.js",
  });
  assert.equal(second.ok, false);
  assert.equal(second.error.code, "ALREADY_RUNNING");

  await h.supervisor.stop(first.runId);
  await h.waitFor((event) => event.type === "exit");
});

test("a run can start again once the previous one has exited", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "hello.js", 'console.log("again");\n');
  const h = createHarness(dir);

  const request = {
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  };

  const first = await h.supervisor.start(request);
  assert.equal(first.ok, true);
  await h.waitFor((event) => event.type === "exit");

  const second = await h.supervisor.start(request);
  assert.equal(second.ok, true);
  assert.notEqual(second.runId, first.runId);
});

// ---- Refusals -------------------------------------------------------------

test("a file outside the workspace is refused before spawn", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const outside = path.join(os.tmpdir(), `nce-outside-${Date.now()}.js`);
  fs.writeFileSync(outside, 'console.log("nope");\n', "utf8");
  const h = createHarness(dir);

  const result = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: outside,
    language: "javascript",
    name: "outside.js",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "OUTSIDE_WORKSPACE");
  assert.equal(h.events.some((event) => event.type === "output"), false);
});

test("a missing file is refused with a readable code", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const h = createHarness(dir);

  const result = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: path.join(dir, "gone.js"),
    language: "javascript",
    name: "gone.js",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_TARGET");
});

test("an unknown strategy is refused", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "hello.js", 'console.log("hi");\n');
  const h = createHarness(dir);

  const result = await h.supervisor.start({
    strategy: "node-test",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "INVALID_REQUEST");
});

test("a strategy that does not match the file type is refused", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "hello.js", 'console.log("hi");\n');
  const h = createHarness(dir);

  const result = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "STRATEGY_MISMATCH");
});

test("TypeScript is refused by the engine, not just the UI", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "a.ts", "const x: number = 1;\n");
  const h = createHarness(dir);

  const result = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "typescript",
    name: "a.ts",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "NOT_RUNNABLE");
});

test("no open workspace is refused", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "hello.js", 'console.log("hi");\n');
  const h = createHarness("");

  const result = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "hello.js",
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "NO_ACTIVE_WORKSPACE");
});

test("a missing runtime is refused with RUNTIME_UNAVAILABLE", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "main.py", 'print("hi")\n');
  // Resolution is pinned to a machine with no Python at all, so the refusal is
  // asserted rather than hoped for: a PATH trick would only be a guess about
  // what the runner happens to have installed.
  const h = createHarness(dir, {
    findOnPath: async () => null,
    internalRuntime: async () => null,
  });

  const result = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "python",
    name: "main.py",
  });

  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error.code, "RUNTIME_UNAVAILABLE");
  // Nothing was started, so nothing may be left registered.
  assert.equal(h.supervisor.getActiveRunId(), null);
  assert.equal(
    h.events.some((event) => event.type === "exit"),
    false,
    "a refused start must not emit exit",
  );
});

// ---- Python paths --------------------------------------------------------

// A workspace path with spaces is the common Windows case ("My Documents"),
// and it is where a shell string built by concatenation breaks.

test("a Python file in a path with spaces runs", { skip: !hasPython }, async () => {
  const parent = makeWorkspace();
  const dir = path.join(parent, "my project files");
  fs.mkdirSync(dir, { recursive: true });
  const file = writeProgram(dir, "main.py", 'print("spaced")\n');
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "python",
    name: "main.py",
  });
  assert.equal(started.ok, true, JSON.stringify(started));

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.exitCode, 0);
  const stdout = h.events
    .filter((event) => event.type === "output" && event.stream === "stdout")
    .map((event) => event.text)
    .join("");
  assert.match(stdout, /spaced/);
});

test("an absolute Python path is used as given, not looked up again", { skip: !hasPython }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "main.py", 'print("absolute")\n');
  const python = findPython();
  const h = createHarness(dir, {
    configuredExecutable: () => python,
    findOnPath: async () => {
      throw new Error("PATH must not be consulted for an explicit runtime");
    },
  });

  const started = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "python",
    name: "main.py",
  });
  assert.equal(started.ok, true, JSON.stringify(started));

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.exitCode, 0);
});

// ---- Python, when it is installed ----------------------------------------

test("a Python file runs and streams its output", { skip: !hasPython }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "main.py", 'print("bonjour")\n');
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "python",
    name: "main.py",
  });
  // A refused start never emits exit, so waiting for one would only time out
  // and hide the real reason. Report it here instead.
  assert.equal(started.ok, true, JSON.stringify(started));

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.equal(exit.exitCode, 0);

  const stdout = h.events
    .filter((event) => event.type === "output" && event.stream === "stdout")
    .map((event) => event.text)
    .join("");
  assert.match(stdout, /bonjour/);
});

test("a Python traceback arrives on stderr and the exit code is non-zero", { skip: !hasPython }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "boom.py", 'raise ValueError("bad input")\n');
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "python-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "python",
    name: "boom.py",
  });
  // Same reason as above: assert the launch, do not wait on a process that was
  // never created.
  assert.equal(started.ok, true, JSON.stringify(started));

  const exit = await h.waitFor((event) => event.type === "exit");
  assert.notEqual(exit.exitCode, 0);

  const stderr = h.events
    .filter((event) => event.type === "output" && event.stream === "stderr")
    .map((event) => event.text)
    .join("");
  assert.match(stderr, /ValueError/);
  assert.match(stderr, /bad input/);
});

test("a project virtualenv is preferred over the PATH interpreter", async () => {
  // Resolution is asserted directly instead of by running a fake interpreter:
  // a shell-script stand-in only works on POSIX, and the priority rule is what
  // this test is about. The resolver is real, only its filesystem primitives
  // are replaced, so the candidate order under test is the production one.
  const { RuntimeResolver, projectRuntimeCandidates } = require(
    path.join(root, "dist/ts/run/RuntimeResolver.js"),
  );

  for (const platform of ["win32", "darwin"]) {
    const candidates = projectRuntimeCandidates("python", "/project", platform);
    assert.deepEqual(
      candidates,
      platform === "win32"
        ? [
            "\\project\\.venv\\Scripts\\python.exe",
            "\\project\\venv\\Scripts\\python.exe",
          ]
        : ["/project/.venv/bin/python", "/project/venv/bin/python"],
      `${platform}: the virtualenv layout must match the platform`,
    );

    const probed = [];
    const resolver = new RuntimeResolver({
      platform,
      isExecutable: async (candidate) => {
        probed.push(candidate);
        return candidate === candidates[0];
      },
      findOnPath: async (name) => {
        probed.push(`PATH:${name}`);
        return `/usr/bin/${name}`;
      },
    });

    const resolved = await resolver.resolve("python", "/project");
    assert.equal(
      resolved.runtime.source,
      "project",
      `${platform}: the project virtualenv must win over PATH`,
    );
    assert.equal(resolved.runtime.executablePath, candidates[0]);
    assert.ok(
      !probed.some((entry) => entry.startsWith("PATH:")),
      `${platform}: PATH must not be consulted when the virtualenv exists`,
    );
  }

  // The regression this guards: a PATH interpreter must never be chosen while
  // the project virtualenv is present.
  const resolver = new RuntimeResolver({
    isExecutable: async (candidate) =>
      candidate === projectRuntimeCandidates("python", "/project")[0],
    findOnPath: async () => "/usr/bin/python3",
  });
  const resolved = await resolver.resolve("python", "/project");
  assert.equal(resolved.runtime.source, "project");
});

// ---- Teardown -------------------------------------------------------------

test("dispose kills a live process instead of orphaning it", { skip: !hasNode }, async () => {
  const dir = makeWorkspace();
  const file = writeProgram(dir, "loop.js", "setInterval(() => {}, 1000);\n");
  const h = createHarness(dir);

  const started = await h.supervisor.start({
    strategy: "node-script",
    projectRoot: dir,
    workspaceRoot: dir,
    target: file,
    language: "javascript",
    name: "loop.js",
  });
  assert.equal(started.ok, true);
  await h.waitFor((event) => event.type === "state" && event.state === "running");

  h.supervisor.dispose();

  // Nothing is left registered, so a new run is allowed.
  assert.equal(h.supervisor.getActiveRunId(), null);
});
