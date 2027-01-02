const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ProjectTaskDiscovery } = require("../dist/ts/run/ProjectTasks");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

async function execute(t, { terminal, persistent, timeoutMs, manual }) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce-timeout-")));
  const events = [];
  let finishProgram;
  let finishRun;
  let stopCalls = 0;
  const program = new Promise((resolve) => { finishProgram = resolve; });
  const result = new Promise((resolve) => { finishRun = resolve; });
  const supervisor = new RunProcessSupervisor({
    terminalManager: {
      programResult: () => program,
      stopProgramSession: async () => {
        stopCalls += 1;
        finishProgram({ exitCode: null, signal: "SIGTERM" });
        return true;
      },
    },
  }, { handle() {} });
  t.after(async () => {
    supervisor.dispose();
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const command = {
    runtime: { executablePath: process.execPath },
    args: ["-e", "setInterval(() => {}, 1_000)"], cwd: workspace,
  };
  supervisor.emit = (event) => {
    events.push(event);
    if (event.state === "running" && manual) {
      assert.equal(Boolean(supervisor.active.get(event.runId).timeoutTimer), timeoutMs !== undefined);
      void supervisor.stop(event.runId);
    }
    if (event.type === "exit") finishRun(event);
  };
  const id = "timed-task";
  assert.equal(supervisor.spawnRun(id, {
    id, name: id, workspace, targetPath: id, origin: "workspace", kind: "custom",
    mode: terminal ? "terminal" : "panel", programArgs: [], command,
    steps: [{ command, name: id, phase: "running", lifetime: persistent ? "persistent" : "finite", timeoutMs }],
  }, terminal ? {
    open: async () => ({ success: true, sessionId: id }),
    ready() {},
  } : undefined).ok, true);
  // The fake terminal has no PTY handle to keep Node 22 alive. Keep a
  // referenced watchdog until the supervisor's unref'ed deadline settles.
  const watchdog = setTimeout(() => finishRun(null), 6_000);
  let exit;
  try {
    exit = await result;
  } finally {
    clearTimeout(watchdog);
  }
  assert.ok(exit, "The supervisor did not finish the task.");
  assert.equal(exit.cancelled, Boolean(manual));
  assert.equal(exit.timedOut, !manual);
  assert.equal(events.filter((event) => event.type === "exit").length, 1);
  assert.equal(supervisor.active.size, 0);
  assert.equal(stopCalls, terminal ? 1 : 0);
}

test("finite Output task observes its timeout", { timeout: 8000 }, (t) =>
  execute(t, { timeoutMs: 120 }));

test("an explicit timeout wins for persistent Output and PTY tasks", { timeout: 8000 }, async (t) => {
  await execute(t, { timeoutMs: 120, persistent: true });
  await execute(t, { timeoutMs: 20, persistent: true, terminal: true });
});

test("persistent tasks have no deadline by default and manual Stop wins over the deadline", { timeout: 8000 }, async (t) => {
  await execute(t, { persistent: true, terminal: true, manual: true });
  await execute(t, { persistent: true, terminal: true, timeoutMs: 20, manual: true });
});

test("npm detection leaves finite scripts finite", async (t) => {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce-project-timeout-")));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await fs.writeFile(path.join(workspace, "package.json"),
    JSON.stringify({ scripts: { dev: "serve", test: "test", lint: "lint", check: "check" } }));
  const tasks = await new ProjectTaskDiscovery().list(workspace);
  assert.deepEqual(tasks.map(({ script, lifetime }) => [script, lifetime]),
    [["dev", "persistent"], ["test", "finite"], ["lint", "finite"], ["check", "finite"]]);
});
