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
  const supervisor = new RunProcessSupervisor({ app: { runConfigurations: store },
    watcher: { getWatchedPath: () => root } }, { handle() {} });
  t.after(() => supervisor.dispose());
  return { root, artifact, marker, supervisor };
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
