const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { RunConfigurationStore, readConfiguration, substitute } = require("../dist/ts/run/RunConfigurations");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

function configuration(overrides = {}) {
  return {
    id: "local", name: "Local task", executable: process.execPath, cwd: "${workspaceRoot}",
    args: [], environment: {}, mode: "panel", before: null, ...overrides,
  };
}

async function fixture(t) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce tasks ")));
  t.after(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 5 }));
  const workspace = path.join(parent, "workspace");
  const other = path.join(parent, "other");
  const userData = path.join(parent, "user-data");
  await Promise.all([fs.mkdir(workspace), fs.mkdir(other)]);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from([...Buffer.from(value)].reverse()),
    decryptString: (value) => Buffer.from([...value].reverse()).toString(),
  };
  return { workspace, other, userData, storage, store: new RunConfigurationStore(userData, storage) };
}

test("workspace configurations persist edits, selection and removal independently", async (t) => {
  const { workspace, other, userData, storage, store } = await fixture(t);
  const original = configuration({ environment: { CUSTOM_TOKEN: "private-token" }, args: ["space here"] });
  await store.update(workspace, { action: "save", configuration: original });
  await store.update(workspace, { action: "select", id: original.id });
  const restored = new RunConfigurationStore(userData, storage);
  assert.deepEqual(await restored.load(workspace), { version: 1, selected: original.id, configurations: [original] });
  assert.equal((await restored.load(other)).configurations.length, 0);
  const directory = path.join(userData, "run-configurations");
  const [storedFile] = await fs.readdir(directory);
  assert.doesNotMatch(await fs.readFile(path.join(directory, storedFile), "utf8"), /private-token/);
  const edits = await restored.update(workspace, { action: "save", configuration: { ...original, name: "Edit" } });
  assert.equal(edits.configurations[0].name, "Edit");
  assert.deepEqual(await restored.update(workspace, { action: "remove", id: original.id }),
    { version: 1, selected: null, configurations: [] });
});

test("unknown schemas survive failed updates, and invalid values and cycles are refused", async (t) => {
  const { workspace, userData, store } = await fixture(t);
  assert.throws(() => readConfiguration(configuration({ args: "first second" })), { code: "INVALID_CONFIGURATION" });
  assert.throws(() => readConfiguration(configuration({ args: ["${invalid}"] })), { code: "INVALID_VARIABLE" });
  assert.throws(() => readConfiguration(configuration({ environment: { electron_run_as_node: "1" } })), { code: "INVALID_ENVIRONMENT" });
  assert.throws(() => substitute("${file}", { workspaceRoot: workspace }), { code: "FILE_REQUIRED" });
  await store.update(workspace, { action: "save", configuration: configuration() });
  await store.update(workspace, { action: "save", configuration: configuration({ id: "next", before: "local" }) });
  await assert.rejects(store.update(workspace, { action: "save", configuration: configuration({ before: "next" }) }),
    { code: "TASK_CYCLE" });
  const directory = path.join(userData, "run-configurations");
  const storedPath = path.join(directory, (await fs.readdir(directory))[0]);
  const unknown = '{"version":42,"configurations":[]}';
  await fs.writeFile(storedPath, unknown);
  await assert.rejects(store.update(workspace, { action: "remove", id: "local" }), { code: "CONFIGURATIONS_UNREADABLE" });
  assert.equal(await fs.readFile(storedPath, "utf8"), unknown);
});

test("configured execution validates workspace paths, preserves argv and redacts split environment values", async (t) => {
  const { workspace, other, store } = await fixture(t);
  const file = path.join(workspace, "input script.js");
  await fs.writeFile(file, [
    'console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));',
    'process.stdout.write(process.env.CUSTOM_TOKEN.slice(0, 5));',
    'setTimeout(() => console.log(process.env.CUSTOM_TOKEN.slice(5)), 40);',
  ].join("\n"));
  await store.update(workspace, {
    action: "save",
    configuration: configuration({
      args: ["${file}", "argument with spaces", '"; & `echo not-executed`', ""],
      environment: { CUSTOM_TOKEN: "private-token" },
    }),
  });
  const supervisor = new RunProcessSupervisor({
    app: { runConfigurations: store },
    watcher: { getWatchedPath: () => workspace },
  }, { handle() {} });
  t.after(() => supervisor.dispose());
  const request = { workspaceRoot: workspace, id: "local", file };
  assert.equal((await supervisor.startTask({ ...request, workspaceRoot: other })).error.code, "WORKSPACE_CHANGED");
  const outsideFile = path.join(other, "external.js");
  await fs.writeFile(outsideFile, "");
  assert.equal((await supervisor.startTask({ ...request, file: outsideFile })).error.code, "INVALID_TASK_PATH");
  const events = [];
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  supervisor.emit = (event) => {
    events.push(event);
    if (event.type === "exit") finish(event);
  };
  t.after(() => clearTimeout(timer));
  const timer = setTimeout(() => finish(null), 5000);
  const result = await supervisor.startTask(request);
  assert.equal(result.ok && result.value.ok, true);
  assert.equal((await exited)?.exitCode, 0);
  const output = events.filter((event) => event.type === "output").map((event) => event.text).join("");
  assert.deepEqual(JSON.parse(output.split("\n")[0]), {
    args: ["argument with spaces", '"; & `echo not-executed`', ""],
    cwd: await fs.realpath(workspace),
  });
  assert.match(output, /\[redacted\]/);
  assert.doesNotMatch(output, /private-token/);
});

test("a configuration independent of the current file runs while an external file is active", { timeout: 5000 }, async (t) => {
  const { workspace, other, store } = await fixture(t);
  const file = path.join(other, "external.js");
  await fs.writeFile(file, "");
  await store.update(workspace, { action: "save", configuration: configuration({ args: ["-e", 'console.log("project ran")'] }) });
  const supervisor = new RunProcessSupervisor({ app: { runConfigurations: store },
    watcher: { getWatchedPath: () => workspace } }, { handle() {} });
  t.after(() => supervisor.dispose());
  let output = "";
  const exited = new Promise((resolve) => {
    supervisor.emit = (event) => {
      if (event.type === "output") output += event.text;
      if (event.type === "exit") resolve(event);
    };
  });
  const result = await supervisor.startTask({ workspaceRoot: workspace, id: "local", file });
  assert.equal(result.ok && result.value.ok, true, JSON.stringify(result));
  assert.equal((await exited).exitCode, 0);
  assert.match(output, /project ran/);
});
