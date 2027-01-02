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

test("npm suggests task purpose and lifetime separately and retains stable identifiers", async (t) => {
  const { workspace, manifest } = await fixture(t);
  const marker = path.join(workspace, "unexpected");
  const scripts = {
    build: ["build", "finite"], "build:prod": ["build", "finite"], compile: ["build", "finite"],
    dev: ["run", "persistent"], start: ["run", "persistent"], test: ["test", "finite"],
    lint: ["lint", "finite"], typecheck: ["check", "finite"], watch: ["custom", "persistent"],
    "test:watch": ["test", "persistent"], "my automation": ["custom", "finite"],
  };
  const manifestFor = (command) => JSON.stringify({
    scripts: Object.fromEntries(Object.keys(scripts).map((name) => [name, command])),
  });
  const discovery = new ProjectTaskDiscovery();
  await fs.writeFile(manifest, manifestFor(`node -e 'require("fs").writeFileSync(${JSON.stringify(marker)}, "bad")'`));
  const before = await discovery.list(workspace);
  assert.deepEqual(before.map(({ script, purpose, lifetime }) => [script, [purpose, lifetime]]), Object.entries(scripts));
  assert.deepEqual(before.filter(({ kind }) => kind === "build").map(({ script }) => script),
    ["build", "build:prod", "compile"]);
  await fs.writeFile(manifest, manifestFor("echo updated"));
  const after = await discovery.list(workspace);
  assert.deepEqual(after.map(({ id }) => id), before.map(({ id }) => id));
  await assert.rejects(fs.access(marker), { code: "ENOENT" });
});

test("saved configurations can override npm purpose and lifetime without changing the discovered task", async (t) => {
  const { RunConfigurationStore } = require("../dist/ts/run/RunConfigurations");
  const { workspace, manifest } = await fixture(t);
  await fs.writeFile(manifest, '{"scripts":{"dev":"node server.cjs"}}');
  const [task] = await new ProjectTaskDiscovery().list(workspace);
  const store = new RunConfigurationStore(workspace);
  const base = { name: "One-shot build", executable: "", projectTask: task.id, cwd: workspace,
    mode: "panel", environment: {}, before: null, args: [] };
  await store.update(workspace, { action: "save", configuration: { ...base, id: "legacy" } });
  await store.update(workspace, { action: "save", configuration: {
    ...base, id: "override", purpose: "build", lifetime: "finite", timeoutMs: 200,
  } });
  const data = await store.load(workspace);
  assert.equal(data.configurations[0].build, undefined);
  assert.equal(data.configurations[1].build, true);
  assert.equal(data.configurations[1].lifetime, "finite");
  assert.equal(task.purpose, "run");
  assert.equal(task.lifetime, "persistent");

  const supervisor = new RunProcessSupervisor({ app: { runConfigurations: store },
    watcher: { getWatchedPath: () => workspace } }, { handle() {} });
  t.after(() => supervisor.dispose());
  const request = { workspaceRoot: workspace, id: "override", action: "build" };
  const plan = await supervisor.withConfiguredPlan(request, false, (resolved) => resolved);
  assert.equal(plan.purpose, "build");
  assert.equal(plan.steps[0].lifetime, "finite");
  assert.equal(plan.steps[0].timeoutMs, 200);
  assert.equal(plan.steps[0].phase, "building");
});
