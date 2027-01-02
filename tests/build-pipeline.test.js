const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { RunConfigurationStore } = require("../dist/ts/run/RunConfigurations");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

async function scenario(t, code, timeoutMs) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce pipeline ")));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const store = new RunConfigurationStore(root);
  const artifact = path.join(root, "program.cjs");
  const marker = path.join(root, "ran");
  const setup = { before: null, cwd: root, environment: {}, mode: "panel", executable: process.execPath };
  const write = async (item) => store.update(root, { action: "save", configuration: { ...setup, ...item } });
  await write({ id: "builder", name: "Build fixture", build: true, artifact,
    args: ["-e", code, artifact, marker], ...(timeoutMs ? { timeoutMs } : {}) });
  await write({ id: "program", name: "Run fixture", before: "builder", args: [artifact] });
  const createSupervisor = () => {
    const supervisor = new RunProcessSupervisor({ app: { runConfigurations: store },
      watcher: { getWatchedPath: () => root } }, { handle() {} });
    t.after(() => supervisor.dispose());
    return supervisor;
  };
  return { root, artifact, marker, write, createSupervisor, supervisor: createSupervisor() };
}

const generate = `(${function buildProgram() {
  const marker = JSON.stringify(process.argv[2]);
  require("node:fs").writeFileSync(process.argv[1], 'require("node:fs").writeFileSync(' + marker + ', "ran")');
}.toString()})()`;

async function run(fixture, action, callback) {
  const events = [];
  let resolve;
  const completion = new Promise((finish) => { resolve = finish; });
  fixture.supervisor.emit = (event) => {
    events.push(event);
    if (event.type === "exit") resolve(event);
    callback?.(event);
  };
  const result = await fixture.supervisor.startTask({ workspaceRoot: fixture.root, id: "program", action });
  assert.equal(result.ok && result.value.ok, true, JSON.stringify(result));
  const timeout = setTimeout(() => resolve(null), 8000);
  try {
    const exit = await completion;
    assert.ok(exit, JSON.stringify(events));
    return { exit, events };
  } finally { clearTimeout(timeout); }
}

test("Build creates a fresh artifact without running it, and Build & Run runs the new output", async (t) => {
  const fixture = await scenario(t, generate);
  const build = await run(fixture, "build");
  assert.equal(build.exit.exitCode, 0);
  assert.match(await fs.readFile(fixture.artifact, "utf8"), /writeFileSync/);
  await assert.rejects(fs.stat(fixture.marker), { code: "ENOENT" });
  const chain = await run(fixture, "build-and-run");
  assert.equal(chain.exit.exitCode, 0);
  assert.deepEqual(chain.events.filter((event) => event.type === "phase").map((event) => event.phase), ["building", "running"]);
  assert.equal(await fs.readFile(fixture.marker, "utf8"), "ran");
});

test("exit failure, missing output and stale output each prevent the run phase", async (t) => {
  for (const [code, oldArtifact] of [["process.exit(17)", true], ["", false], ["", true]]) {
    const fixture = await scenario(t, code);
    if (oldArtifact)
      await fs.writeFile(fixture.artifact, `require("fs").writeFileSync(${JSON.stringify(fixture.marker)}, "stale")`);
    const chain = await run(fixture, "build-and-run");
    assert.equal(chain.exit.exitCode, code ? 17 : null);
    assert.equal(chain.events.some((event) => event.phase === "running"), false);
    if (!code) assert.ok(chain.events.some((event) => event.code === "ARTIFACT_NOT_PRODUCED"));
    await assert.rejects(fs.stat(fixture.marker), { code: "ENOENT" });
  }
});

test("cancellation and timeout stop compilation without starting any dependent program", async (t) => {
  const code = "setInterval(() => {}, 1000)";
  const cancelled = await scenario(t, code);
  const outcome = await run(cancelled, "build-and-run", (event) => {
    if (event.state === "building") void cancelled.supervisor.stop(event.runId);
  });
  assert.equal(outcome.exit.cancelled, true);
  assert.equal(outcome.events.some((event) => event.phase === "running"), false);
  const timed = await scenario(t, code, 40);
  const timedOut = await run(timed, "build-and-run");
  assert.equal(timedOut.exit.timedOut, true);
  assert.equal(timedOut.events.some((event) => event.phase === "running"), false);
});

test("an earlier prerequisite's artifact cannot satisfy a later build step", async (t) => {
  const fixture = await scenario(t, generate);
  await fixture.write({ id: "second", name: "Second build", before: "builder", build: true,
    artifact: fixture.artifact, args: ["-e", ""] });
  await fixture.write({ id: "program", name: "Run fixture", before: "second", args: [fixture.artifact] });

  const result = await run(fixture, "build-and-run");
  assert.ok(result.events.some((event) => event.code === "ARTIFACT_NOT_PRODUCED"));
  assert.equal(result.events.some((event) => event.phase === "running"), false);
  await assert.rejects(fs.stat(fixture.marker), { code: "ENOENT" });
});

test("different windows cannot build into the same workspace concurrently", { timeout: 10000 }, async (t) => {
  const fixture = await scenario(t, "setInterval(() => {}, 1000)");
  const otherWindow = fixture.createSupervisor();
  const request = { workspaceRoot: fixture.root, id: "program", action: "build" };
  const first = await fixture.supervisor.startTask(request);
  assert.equal(first.ok && first.value.ok, true, JSON.stringify(first));
  const second = await otherWindow.startTask(request);
  assert.equal(second.value?.error?.code, "BUILD_IN_PROGRESS");
  assert.equal(await otherWindow.stop(first.value.runId), false);

  const exited = new Promise((resolve) => {
    fixture.supervisor.emit = (event) => { if (event.type === "exit") resolve(event); };
  });
  assert.equal(await fixture.supervisor.stop(first.value.runId), true);
  assert.equal((await exited).cancelled, true);
  const otherExited = new Promise((resolve) => {
    otherWindow.emit = (event) => { if (event.type === "exit") resolve(event); };
  });
  const retried = await otherWindow.startTask(request);
  assert.equal(retried.ok && retried.value.ok, true, JSON.stringify(retried));
  assert.equal(await otherWindow.stop(retried.value.runId), true);
  assert.equal((await otherExited).cancelled, true);
});

test("a running program releases the build lock but retains access to its artifact", { timeout: 10000 }, async (t) => {
  const fixture = await scenario(t,
    'require("node:fs").writeFileSync(process.argv[1], "setInterval(() => {}, 1_000)")');
  const unrelated = path.join(fixture.root, "other.cjs");
  const otherWindow = fixture.createSupervisor();
  const running = new Promise((resolve) => {
    fixture.supervisor.emit = (event) => {
      if (event.state === "running") resolve(event.runId);
    };
  });
  assert.equal((await fixture.supervisor.startTask({
    workspaceRoot: fixture.root, id: "program", action: "build-and-run",
  })).value.ok, true);
  const runId = await running;
  const build = { workspaceRoot: fixture.root, action: "build" };
  assert.equal((await otherWindow.startTask({ ...build, id: "builder" })).value.error.code, "ARTIFACT_IN_USE");
  await fixture.write({ id: "independent", name: "Independent build", build: true,
    artifact: unrelated, args: ["-e", generate, unrelated, fixture.marker] });
  const completed = new Promise((resolve) => {
    otherWindow.emit = (event) => { if (event.type === "exit") resolve(event); };
  });
  assert.equal((await otherWindow.startTask({ ...build, id: "independent" })).value.ok, true);
  assert.equal((await completed).exitCode, 0);
  const ended = new Promise((resolve) => {
    fixture.supervisor.emit = (event) => { if (event.type === "exit") resolve(event); };
  });
  await fixture.supervisor.stop(runId);
  assert.equal((await ended).cancelled, true);
  assert.equal((await otherWindow.startTask({ ...build, id: "builder" })).value.ok, true);
});

test("Run must consume an artifact from the completed build", async (t) => {
  const fixture = await scenario(t, generate);
  const other = path.join(fixture.root, "other.cjs");
  await fs.writeFile(other, "process.exit(0)");
  await fixture.write({ id: "program", name: "Run fixture", before: "builder", args: [other] });
  const result = await run(fixture, "build-and-run");
  assert.ok(result.events.some((event) => event.code === "ARTIFACT_MISMATCH"));
  assert.equal(result.events.some((event) => event.phase === "running"), false);
});

test("artifact is checked again after the compiler reports it", async (t) => {
  const fixture = await scenario(t, generate);
  const result = await run(fixture, "build-and-run", (event) => {
    if (event.type === "system" && event.text.startsWith("Artifact:"))
      require("node:fs").unlinkSync(fixture.artifact);
  });
  assert.ok(result.events.some((event) => event.code === "ARTIFACT_CHANGED"));
  assert.equal(result.events.some((event) => event.phase === "running"), false);
});

test("a declared build verification policy can keep an up-to-date artifact", async (t) => {
  const fixture = await scenario(t, "");
  await fs.writeFile(fixture.artifact, 'console.log("verified existing output")');
  await fixture.write({ id: "builder", name: "Verify output", build: true, artifact: fixture.artifact,
    artifactPolicy: "build-verified", args: ["-e", ""] });
  const result = await run(fixture, "build-and-run");
  assert.equal(result.exit.exitCode, 0);
  assert.ok(result.events.some((event) => event.type === "output" && event.text.includes("verified existing output")));
  await fs.rm(fixture.artifact);
  assert.ok((await run(fixture, "build-and-run")).events.some((event) => event.code === "ARTIFACT_NOT_PRODUCED"));
});

test("generic prerequisites need no artifact, including in a chain with a declared output", async (t) => {
  const fixture = await scenario(t, generate);
  await fixture.write({ id: "prepare", name: "Generic prerequisite", before: "builder", args: ["-e", ""] });
  await fixture.write({ id: "program", name: "Run fixture", before: "prepare",
    args: [path.basename(fixture.artifact)] });
  assert.equal((await run(fixture, "build-and-run")).exit.exitCode, 0);
  assert.equal(await fs.readFile(fixture.marker, "utf8"), "ran");
});

test("configured Build & Run restarts into a PTY with the original configuration", { timeout: 10000 }, async (t) => {
  const fixture = await scenario(t,
    'require("node:fs").writeFileSync(process.argv[1], "setInterval(() => {}, 1_000)")');
  const supervisor = fixture.supervisor;
  const phases = [];
  let onRunning;
  let onExit;
  const running = new Promise((resolve) => { onRunning = resolve; });
  const exited = new Promise((resolve) => { onExit = resolve; });
  supervisor.emit = (event) => {
    if (event.type === "phase") phases.push(event.phase);
    if (event.state === "running") onRunning(event.runId);
    if (event.type === "exit") onExit(event);
  };
  const id = "program";
  const request = { workspaceRoot: fixture.root, id, action: "build-and-run" };
  const workdir = path.join(fixture.root, "work dir");
  await fs.mkdir(workdir);
  // Exercise encrypted storage through the same API with a test storage backend.
  const store = supervisor.window.app.runConfigurations;
  store.secrets = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  };
  await fixture.write({ id, name: "Original", before: "builder", args: [fixture.artifact, "original argument"],
    cwd: workdir, environment: { NCE_RESTART_TEST: "original environment" } });
  assert.equal((await supervisor.startTask({ ...request, args: ["extra"] })).value.ok, true);
  const restartOf = await running;
  await fixture.write({ id, name: "Edited", args: ["-e", "process.exit(2)"] });
  await supervisor.stop(restartOf);
  assert.equal((await exited).cancelled, true);
  phases.length = 0;
  let invocation;
  const sessionId = "restart-test-terminal";
  const done = Promise.withResolvers();
  supervisor.window.terminalManager = {
    getWorkspaceScope: async () => ({ cwd: fixture.root, workspaceKey: "test-key" }),
    startProgramSession: async (command, _size, _key, options) => {
      invocation = { command, options };
      return { success: true, sessionId };
    },
    programResult: () => done.promise,
    stopProgramSession: async () => { done.resolve({ exitCode: 0, signal: null }); return true; },
  };
  const started = await supervisor.startTaskTerminal({ ...request, restartOf }, { cols: 80, rows: 25 }, "test-key");
  assert.equal(started.success, true, JSON.stringify(started));
  assert.deepEqual(phases, ["building", "running"]);
  assert.deepEqual(invocation.command.args, [fixture.artifact, "original argument", "extra"]);
  assert.equal(invocation.command.cwd, workdir);
  assert.equal(invocation.options.env.NCE_RESTART_TEST, "original environment");
  await supervisor.stop(sessionId);
});
