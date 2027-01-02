const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { RunProcessSupervisor } = require("../dist/ts/run/RunProcessSupervisor");

async function scenario(t) {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce typescript with spaces ")));
  t.after(() => fs.rm(workspace, { recursive: true, force: true, maxRetries: 5 }));
  const file = path.join(workspace, "main.ts");
  const supervisor = new RunProcessSupervisor({ watcher: { getWatchedPath: () => workspace } }, { handle() {} }, {
    internalRuntime: async () => ({ executable: process.execPath, version: process.version }),
    managedTools: { resolve: async (id, entryPoint) => {
      assert.equal(id, "typescript");
      assert.equal(entryPoint, "lib/typescript.js");
      return { available: true, executable: require.resolve("typescript"), version: require("typescript").version };
    } },
  });
  t.after(() => supervisor.dispose());
  return { workspace, file, supervisor };
}

async function run({ workspace, file, supervisor }, action = "run") {
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  const timer = setTimeout(() => finish(null), 20000);
  const events = [];
  supervisor.emit = (event) => {
    events.push(event);
    if (event.type === "exit") finish(event);
  };
  try {
    const launched = await supervisor.start({
      workspaceRoot: workspace, projectRoot: workspace, target: file, strategy: "compiled-file",
      action, args: ["space here"],
    });
    assert.equal(launched.ok, true, JSON.stringify(launched));
    const exit = await exited;
    assert.ok(exit, JSON.stringify(events));
    return { exit, events, output: events.filter((event) => event.type === "output").map((event) => event.text).join("") };
  } finally { clearTimeout(timer); }
}

test("a standalone TypeScript file is compiled with the SDK before Node receives the structured arguments", async (t) => {
  const fixture = await scenario(t);
  await fs.writeFile(fixture.file, 'declare const process: { argv: string[] }; const label: string = "TS " + process.argv[2]; console.log(label);');
  const result = await run(fixture);
  assert.equal(result.exit.exitCode, 0, result.output);
  assert.match(result.output, /TS space here/);
  assert.deepEqual(result.events.filter((event) => event.type === "phase").map((event) => event.phase), ["building", "running"]);
  assert.deepEqual(await fs.readdir(fixture.workspace), ["main.ts"]);
});

test("TypeScript honors tsconfig output, and noEmit or compilation errors never run an old JS file", async (t) => {
  const fixture = await scenario(t);
  const config = path.join(fixture.workspace, "tsconfig.json");
  const options = { outDir: "custom output", target: "es2022", module: "commonjs", types: [], strict: true };
  await fs.writeFile(config, JSON.stringify({ compilerOptions: options, files: ["main.ts"] }));
  await fs.writeFile(fixture.file, 'const label: string = "typescript project ran"; console.log(label);');
  const build = await run(fixture, "build");
  assert.equal(build.exit.exitCode, 0, build.output);
  assert.ok(await fs.stat(path.join(fixture.workspace, "custom output", "main.js")));
  assert.doesNotMatch(build.output, /typescript project ran/);
  const chain = await run(fixture);
  assert.equal(chain.exit.exitCode, 0, chain.output);
  assert.match(chain.output, /typescript project ran/);
  await fs.writeFile(config, JSON.stringify({ compilerOptions: { ...options, noEmit: true }, files: ["main.ts"] }));
  const noEmit = await run(fixture);
  assert.notEqual(noEmit.exit.exitCode, 0);
  assert.match(noEmit.output, /explicit run configuration/);
  assert.equal(noEmit.events.some((event) => event.phase === "running"), false);
  await fs.writeFile(config, JSON.stringify({ compilerOptions: options, files: ["main.ts"] }));
  await fs.writeFile(fixture.file, "const label: number = 'incorrect'; console.log(label);");
  const failed = await run(fixture);
  assert.notEqual(failed.exit.exitCode, 0);
  assert.match(failed.output, /error TS2322/);
  assert.equal(failed.events.some((event) => event.phase === "running"), false);
});

for (const incrementalOption of ["incremental", "composite"]) {
  test(`TypeScript ${incrementalOption} validates and restores JavaScript without rewriting up-to-date output`, async (t) => {
    const fixture = await scenario(t);
    const sourceDir = path.join(fixture.workspace, "source");
    await fs.mkdir(sourceDir);
    fixture.file = path.join(sourceDir, "main.ts");
    const dep = path.join(sourceDir, "dep.ts");
    const config = path.join(fixture.workspace, "tsconfig.json");
    await fs.writeFile(config, JSON.stringify({
      compilerOptions: { [incrementalOption]: true, rootDir: "source", outDir: "custom output",
        tsBuildInfoFile: "cache/state.tsbuildinfo", target: "es2022", module: "commonjs", types: [],
        strict: true, noEmitOnError: true },
      include: ["source/*.ts"],
    }));
    const program = path.join(fixture.workspace, "custom output", "main.js");
    const dependency = path.join(fixture.workspace, "custom output", "dep.js");
    await fs.writeFile(dep, 'export const message: string = "original dependency";');
    await fs.writeFile(fixture.file, 'import { message } from "./dep"; console.log(message);');
    const first = await run(fixture, "build-and-run");
    assert.equal(first.exit.exitCode, 0, first.output);
    assert.match(first.output, /original dependency/);
    const original = await fs.stat(program, { bigint: true });
    assert.ok((await fs.stat(path.join(fixture.workspace, "cache/state.tsbuildinfo"))).isFile());
    const second = await run(fixture, "build-and-run");
    assert.equal(second.exit.exitCode, 0, second.output);
    assert.match(second.output, /original dependency/);
    assert.equal((await fs.stat(program, { bigint: true })).mtimeNs, original.mtimeNs);

    await fs.writeFile(dep, 'export const message: string = "updated dependency";');
    assert.match((await run(fixture)).output, /updated dependency/);
    await fs.writeFile(fixture.file, 'import { message } from "./dep"; console.log("new source", message);');
    assert.match((await run(fixture)).output, /new source updated dependency/);
    await fs.unlink(program);
    await fs.writeFile(dependency, 'exports.message = "tampered dependency"');
    const recovered = await run(fixture);
    assert.equal(recovered.exit.exitCode, 0, recovered.output);
    assert.match(recovered.output, /new source updated dependency/);
    assert.doesNotMatch(recovered.output, /tampered dependency/);

    await fs.writeFile(dep, 'export const message: string = 42;');
    const failed = await run(fixture);
    assert.notEqual(failed.exit.exitCode, 0);
    assert.match(failed.output, /TS2322/);
    assert.equal(failed.events.some((event) => event.phase === "running"), false);
  });
}
