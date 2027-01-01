const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ProjectTaskDiscovery } = require("../dist/ts/run/ProjectTasks");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

async function fixture(t) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce npm task ")));
  t.after(() => fs.rm(workspace, { recursive: true, force: true, maxRetries: 5 }));
  const manifest = path.join(workspace, "package.json");
  return { workspace, manifest };
}

test("npm discovery is bounded to the root, refreshes on edits and never runs scripts", async (t) => {
  const { workspace, manifest } = await fixture(t);
  const discovery = new ProjectTaskDiscovery();
  assert.deepEqual(await discovery.list(workspace), []);
  await fs.writeFile(manifest, '{"scripts":');
  assert.deepEqual(await discovery.list(workspace), []);
  await fs.writeFile(manifest, JSON.stringify({
    scripts: { start: "node server.js", "verify custom": "exit 5", build: "tsc", ignored: {} },
  }));
  const tasks = await discovery.list(workspace);
  assert.deepEqual(tasks.map((task) => [task.name, task.kind]), [
    ["npm start", "run-project"], ["npm run verify custom", "run-project"], ["npm run build", "build"],
  ]);
  await fs.writeFile(manifest, '{"scripts":{"test":"node test.js"}}');
  assert.deepEqual((await discovery.list(workspace)).map((task) => task.name), ["npm test"]);
  const nested = path.join(workspace, "node_modules");
  await fs.mkdir(nested);
  assert.deepEqual(await discovery.list(nested), []);
});

test("npm runs a real custom script with literal arguments and stops a persistent task", async (t) => {
  const { workspace, manifest } = await fixture(t);
  await fs.writeFile(manifest, JSON.stringify({
    scripts: { "test custom": "node task.cjs" },
  }));
  await fs.writeFile(path.join(workspace, "task.cjs"), [
    "console.log(JSON.stringify(process.argv.slice(2)));",
    "setInterval(() => {}, 1000);",
  ].join("\n"));
  const [task] = await new ProjectTaskDiscovery().list(workspace);
  const supervisor = new RunProcessSupervisor({ watcher: { getWatchedPath: () => workspace } }, { handle() {} });
  t.after(() => supervisor.dispose());
  let output = "";
  let ready;
  let done;
  const printed = new Promise((resolve) => { ready = resolve; });
  const exited = new Promise((resolve) => { done = resolve; });
  const timeout = setTimeout(() => { ready(); done(null); }, 12000);
  t.after(() => clearTimeout(timeout));
  supervisor.emit = (event) => {
    if (event.type === "output") {
      output += event.text;
      if (output.includes('["with spaces"')) ready();
    }
    if (event.type === "exit") done(event);
  };
  const args = ["with spaces", "&|^;%!$", "--literal", 'quote " here'];
  const started = await supervisor.startTask({ workspaceRoot: workspace, id: task.id, args });
  assert.equal(started.ok && started.value.ok, true, JSON.stringify(started));
  await printed;
  assert.ok(output.includes(JSON.stringify(args)), output);
  assert.equal(supervisor.getActiveRunId(), started.value.runId);
  assert.equal(await supervisor.stop(started.value.runId), true);
  assert.equal((await exited)?.cancelled, true);
});
