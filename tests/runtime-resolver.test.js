const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

/**
 * Runtime resolution order.
 *
 * These tests exist because the order is the whole feature: NCE's embedded Node
 * must win over the PATH, a project virtualenv must win over both, and a
 * runtime that cannot be found must be an explicit failure rather than a bare
 * command name handed to a launcher.
 *
 * The resolver is loaded from dist/, so the code under test is the production
 * code. Only its filesystem primitives are replaced, which keeps the candidate
 * order and the branching real.
 */

const root = path.resolve(__dirname, "..");
const resolverPath = path.join(root, "dist/ts/run/RuntimeResolver.js");
const shellPath = path.join(root, "dist/ts/run/ShellCommand.js");

function load(modulePath) {
  if (!fs.existsSync(modulePath)) {
    throw new Error(`Compiled module missing at ${modulePath}. Run "npm run build:main" first.`);
  }
  // eslint-disable-next-line import/no-dynamic-require
  return require(modulePath);
}

const { RuntimeResolver, projectRuntimeCandidates } = load(resolverPath);

/** A resolver whose filesystem contains exactly the given paths. */
function resolverWith(existing, options = {}) {
  const present = new Set(existing);
  return new RuntimeResolver({
    isExecutable: async (candidate) => present.has(candidate),
    findOnPath: async () => null,
    ...options,
  });
}

// ---- Priority -------------------------------------------------------------

test("the embedded Node wins over the PATH", async () => {
  const embedded = "C:\\NCE\\resources\\internal-node\\24.22.3\\node.exe";
  const resolver = resolverWith([embedded], {
    internalRuntime: async () => ({ executable: embedded, version: "24.22.3" }),
    findOnPath: async () => "C:\\Program Files\\nodejs\\node.exe",
  });

  const resolved = await resolver.resolve("node", "C:\\project");
  assert.equal(resolved.available, true);
  assert.equal(resolved.runtime.source, "internal");
  assert.equal(resolved.runtime.executablePath, embedded);
  assert.equal(resolved.runtime.version, "24.22.3");
});

test("a managed runtime wins over the embedded one", async () => {
  const managed = "C:\\Users\\me\\AppData\\Roaming\\NCE\\tools\\python\\3.12.16\\python.exe";
  const resolver = resolverWith([managed], {
    managedTools: {
      resolve: async () => ({
        available: true,
        executable: managed,
        version: "3.12.16",
        packageId: "python",
      }),
    },
    internalRuntime: async () => null,
    findOnPath: async () => "C:\\Python313\\python.exe",
  });

  const resolved = await resolver.resolve("python", "C:\\project");
  assert.equal(resolved.runtime.source, "version-manager");
  assert.equal(resolved.runtime.executablePath, managed);
  assert.equal(resolved.runtime.packageId, "python");
});

test("a project virtualenv wins over the Version Manager", async () => {
  const venv = projectRuntimeCandidates("python", "C:\\project", "win32")[0];
  const resolver = resolverWith([venv], {
    platform: "win32",
    managedTools: {
      resolve: async () => ({ available: true, executable: "C:\\managed\\python.exe" }),
    },
  });

  const resolved = await resolver.resolve("python", "C:\\project");
  assert.equal(resolved.runtime.source, "project");
  assert.equal(resolved.runtime.executablePath, venv);
});

test("the PATH is used only when nothing else resolves", async () => {
  const resolver = resolverWith([], {
    internalRuntime: async () => null,
    findOnPath: async (name) => (name === "node" ? "C:\\nodejs\\node.exe" : null),
  });

  const resolved = await resolver.resolve("node", "C:\\project");
  assert.equal(resolved.runtime.source, "system");
  assert.equal(resolved.runtime.executablePath, "C:\\nodejs\\node.exe");
});

test("an explicit configured runtime is reported as configured", async () => {
  const configured = "C:\\tools\\python.exe";
  const resolver = resolverWith([configured], {
    configuredExecutable: () => configured,
    internalRuntime: async () => null,
  });
  const resolved = await resolver.resolve("python", "C:\\project");
  assert.equal(resolved.available, true);
  assert.equal(resolved.runtime.source, "configured");
  assert.equal(resolved.runtime.executablePath, configured);
});

// ---- Failures -------------------------------------------------------------

test("a missing runtime is an explicit failure, never a bare name", async () => {
  const resolver = resolverWith([], {
    internalRuntime: async () => null,
    findOnPath: async () => null,
  });

  const resolved = await resolver.resolve("node", "C:\\project");
  assert.equal(resolved.available, false);
  assert.equal(resolved.error.code, "RUNTIME_UNAVAILABLE");
  assert.ok(resolved.error.message.length > 0);
  // The failure must not carry an executable at all: a caller that ignores
  // `available` must not find something plausible to launch.
  assert.equal(resolved.runtime, undefined);
});

test("a broken embedded runtime is reported, not papered over with the PATH", async () => {
  const resolver = resolverWith([], {
    internalRuntime: async () => {
      throw new Error("Entry node.exe not found in the archive");
    },
    findOnPath: async () => "C:\\nodejs\\node.exe",
  });

  const resolved = await resolver.resolve("node", "C:\\project");
  assert.equal(resolved.available, false);
  assert.equal(resolved.error.code, "RUNTIME_UNAVAILABLE");
  assert.match(resolved.error.message, /node\.exe/);
});

test("a managed entry point that is a script is not treated as a runtime", async () => {
  // The TypeScript package installs a .js entry point. It needs a runtime to
  // launch it, so it cannot satisfy a request for one.
  const resolver = resolverWith(["C:\\managed\\tsserver.js"], {
    managedTools: {
      resolve: async () => ({ available: true, executable: "C:\\managed\\tsserver.js" }),
    },
    internalRuntime: async () => null,
    findOnPath: async () => "C:\\nodejs\\node.exe",
  });

  const resolved = await resolver.resolve("node", "C:\\project");
  assert.equal(resolved.runtime.source, "system");
});

test("an explicit configured runtime that has disappeared is an error", async () => {
  const resolver = resolverWith([], {
    configuredExecutable: () => "C:\\gone\\python.exe",
    findOnPath: async () => "C:\\Python313\\python.exe",
  });

  const resolved = await resolver.resolve("python", "C:\\project");
  assert.equal(resolved.available, false);
  assert.equal(resolved.error.code, "RUNTIME_UNAVAILABLE");
  assert.equal(resolved.error.expectedPath, "C:\\gone\\python.exe");
});

test("an unsupported runtime is refused by name", async () => {
  const resolver = resolverWith([]);
  const resolved = await resolver.resolve("ruby", "C:\\project");
  assert.equal(resolved.available, false);
  assert.equal(resolved.error.code, "UNSUPPORTED_RUNTIME");
});

// ---- Structured terminal invocation --------------------------------------

const { buildTerminalInvocation } = load(shellPath);

test("terminal invocation preserves argv exactly without shell parsing", () => {
  const args = [
    "",
    "two words",
    "it's",
    'say "hello"',
    "\\",
    "many\\\\slashes",
    "C:\\path with spaces\\",
    "雪と🙂",
    "; echo secondary",
    "&|<>^()%PATH%!HOME!$HOME",
    "line one\nline two\tend",
  ];
  const result = buildTerminalInvocation({ executable: "/usr/bin/node", args, cwd: "/work folder" }, "linux");
  assert.equal(result.ok, true);
  assert.equal(result.invocation.executable, "/usr/bin/node");
  assert.equal(result.invocation.cwd, "/work folder");
  assert.deepEqual(result.invocation.args, args);
  assert.notEqual(result.invocation.args, args, "the main process owns a defensive argv copy");
});

test("Windows terminal invocation preserves drive paths and trailing backslashes", () => {
  const args = ["", "C:\\Program Files\\tool\\", 'quote " and slash \\\"', '"quoted phrase"', "雪🙂", "%PATH%!x!&|<>^()"];
  const result = buildTerminalInvocation({
    executable: "C:\\Program Files\\NCE\\node.exe",
    args,
    cwd: "D:\\work folder\\",
  }, "win32");
  assert.equal(result.ok, true);
  assert.equal(result.invocation.executable, "C:\\Program Files\\NCE\\node.exe");
  assert.equal(result.invocation.cwd, "D:\\work folder\\");
  assert.deepEqual(result.invocation.args, args);
});

test("Windows native argv that would exceed CreateProcess limits is refused", () => {
  const argument = '\\"'.repeat(8192);
  const result = buildTerminalInvocation({
    executable: "C:\\NCE\\node.exe",
    args: [argument],
    cwd: "C:\\work",
  }, "win32");
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "ARGUMENTS_TOO_LONG");
});

test("structured invocation rejects invalid paths, argument types, NUL and oversize inputs", () => {
  const valid = { executable: "/usr/bin/node", args: [], cwd: "/work" };
  assert.equal(buildTerminalInvocation({ ...valid, shell: "mystery-shell" }, "linux").error.code, "UNSUPPORTED_SHELL");
  assert.equal(buildTerminalInvocation({ ...valid, executable: "node" }, "linux").error.code, "INVALID_EXECUTABLE");
  assert.equal(buildTerminalInvocation({ ...valid, cwd: "work" }, "linux").error.code, "INVALID_CWD");
  assert.equal(buildTerminalInvocation({ ...valid, args: "--flag" }, "linux").error.code, "INVALID_ARGUMENTS");
  assert.equal(buildTerminalInvocation({ ...valid, args: ["bad\0arg"] }, "linux").error.code, "INVALID_ARGUMENT");
  assert.equal(buildTerminalInvocation({ ...valid, executable: "/bad\nnode" }, "linux").error.code, "INVALID_EXECUTABLE");
  assert.equal(buildTerminalInvocation({ ...valid, cwd: "/bad\rcwd" }, "linux").error.code, "INVALID_CWD");
  assert.equal(buildTerminalInvocation({ ...valid, args: ["x".repeat(16 * 1024 + 1)] }, "linux").error.code, "ARGUMENT_TOO_LONG");
});
