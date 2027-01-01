const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const { GitManager } = require("../dist/ts/manager/GitManager.js");
const { PathAccess } = require("../dist/ts/manager/PathAccess.js");

let gitAvailable = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  gitAvailable = false;
}
const gitSkip = !gitAvailable && "Git CLI is required for Git clone tests";

const configRoot = fsSync.mkdtempSync(path.join(os.tmpdir(), "nce-git-clone-config-"));
test.after(() => removeAll(configRoot));
const emptyConfig = path.join(configRoot, "config");
fsSync.writeFileSync(emptyConfig, "");
const isolatedEnv = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
};
const fixtureEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  ...isolatedEnv,
  GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
};

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: fixtureEnv,
  });
}

function managerFor(workspace, options = {}) {
  return new GitManager({
    getWorkspaceRoot: () => workspace,
    pathAccess: new PathAccess(() => workspace),
    env: isolatedEnv,
    ...options,
  });
}

async function makeTemp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function configureIdentity(root) {
  git(root, ["config", "user.name", "NCE Test"]);
  git(root, ["config", "user.email", "nce@example.invalid"]);
  git(root, ["config", "commit.gpgsign", "false"]);
  git(root, ["config", "core.autocrlf", "false"]);
}

/** A bare repository with real history, like a remote another developer pushed to. */
async function createSourceBare({ files = 1, name = "source.git" } = {}) {
  const parent = await makeTemp("nce-git-clone-bare-");
  const work = path.join(parent, "work");
  const bare = path.join(parent, name);
  try {
    await fs.mkdir(work);
    git(work, ["init", "-q", "--template=", "--initial-branch=main"]);
    configureIdentity(work);
    for (let index = 0; index < files; index += 1)
      await fs.writeFile(path.join(work, `file-${index}.txt`), `content ${index}\n`.repeat(20));
    git(work, ["add", "."]);
    git(work, ["commit", "-q", "-m", "initial"]);
    // A local push transfers the committed objects without copying loose object files.
    git(parent, ["init", "-q", "--bare", "--template=", "--initial-branch=main", bare]);
    git(work, ["push", "-q", "--", bare, "refs/heads/main"]);
    await removeAll(work);
    return { bare, parent };
  } catch (error) {
    // Preserve the setup error if cleanup also fails.
    await removeAll(parent).catch(() => {});
    throw error;
  }
}

async function removeAll(...directories) {
  for (const directory of directories)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 });
}

function createRegistrar() {
  const handlers = new Map();
  return {
    handlers,
    handle: (channel, listener) => handlers.set(channel, listener),
  };
}

function createSender() {
  const sent = [];
  return {
    sent,
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
}

async function exists(target) {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

test("clone creates a working repository and derives the folder name from the URL", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ name: "my-project.git" });
  const destination = await makeTemp("nce-git-clone-dest-");
  const realDestination = await fs.realpath(destination);
  const manager = managerFor(destination);
  try {
    const progress = [];
    const result = await manager.clone(
      { url: bare, destination },
      { onProgress: (event) => progress.push(event) },
    );
    assert.equal(result.success, true);
    assert.equal(result.folderName, "my-project", "the .git suffix is stripped from the derived name");
    assert.equal(result.path, path.join(realDestination, "my-project"));
    assert.equal(
      await fs.readFile(path.join(result.path, "file-0.txt"), "utf8"),
      "content 0\n".repeat(20),
      "the worktree is checked out",
    );
    assert.equal(git(result.path, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(), "main");
    assert.equal(
      git(result.path, ["log", "-1", "--format=%s"]).trim(),
      "initial",
      "the cloned history is present",
    );
    assert.equal(
      git(result.path, ["remote", "get-url", "origin"]).trim(),
      bare,
      "the source becomes the origin remote",
    );
    assert.ok(progress.every((event) => event.operation === "clone"), "progress is tagged as clone");
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone honours an explicit folder name and branch", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare();
  const destination = await makeTemp("nce-git-clone-dest-");
  const realDestination = await fs.realpath(destination);
  const manager = managerFor(destination);
  try {
    const result = await manager.clone({ url: bare, destination, folderName: "custom-name", branch: "main" });
    assert.equal(result.success, true);
    assert.equal(result.folderName, "custom-name");
    assert.equal(result.path, path.join(realDestination, "custom-name"));
    assert.equal(await exists(path.join(destination, "custom-name", ".git")), true);
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone validates the URL, destination and folder name in the main process", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare();
  const destination = await makeTemp("nce-git-clone-dest-");
  const manager = managerFor(destination);
  try {
    for (const url of ["", "--upload-pack=evil", "javascript:alert(1)", "https://example.com/repo\n--upload-pack=evil", 42])
      assert.equal((await manager.clone({ url, destination })).code, "INVALID_ARGUMENT", `url ${url}`);
    for (const folderName of ["../escape", "a/b", "", "-evil", ".", "..", "bad:name", "x".repeat(256)])
      assert.equal((await manager.clone({ url: bare, destination, folderName })).code, "INVALID_ARGUMENT", `folder ${folderName}`);
    assert.equal((await manager.clone({ url: bare, destination: path.join(destination, "missing") })).code, "INVALID_PATH");
    assert.equal((await manager.clone({ url: bare, destination: "relative/path" })).code, "INVALID_PATH");
    assert.equal((await manager.clone({ url: bare })).code, "INVALID_PATH");
    const file = path.join(destination, "a-file.txt");
    await fs.writeFile(file, "x");
    assert.equal((await manager.clone({ url: bare, destination: file })).code, "INVALID_PATH");
    assert.equal((await manager.clone({ url: bare, destination, branch: "bad branch" })).code, "INVALID_ARGUMENT");
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone refuses a non-empty destination and preserves its data", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ name: "occupied.git" });
  const destination = await makeTemp("nce-git-clone-dest-");
  const occupied = path.join(destination, "occupied");
  await fs.mkdir(occupied);
  await fs.writeFile(path.join(occupied, "precious.txt"), "do not delete\n");
  const manager = managerFor(destination);
  try {
    const result = await manager.clone({ url: bare, destination });
    assert.equal(result.success, false);
    assert.equal(result.code, "CLONE_DESTINATION_EXISTS");
    assert.equal(
      await fs.readFile(path.join(occupied, "precious.txt"), "utf8"),
      "do not delete\n",
      "pre-existing data is never touched",
    );
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone refuses when a file already occupies the target name", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ name: "blocked.git" });
  const destination = await makeTemp("nce-git-clone-dest-");
  await fs.writeFile(path.join(destination, "blocked"), "not a directory\n");
  const manager = managerFor(destination);
  try {
    const result = await manager.clone({ url: bare, destination });
    assert.equal(result.code, "CLONE_DESTINATION_EXISTS");
    assert.equal(await fs.readFile(path.join(destination, "blocked"), "utf8"), "not a directory\n");
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("a failed clone removes only the destination it created", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare();
  const destination = await makeTemp("nce-git-clone-dest-");
  const manager = managerFor(destination);
  try {
    const created = await manager.clone({ url: bare, destination, folderName: "fresh", branch: "no-such-branch" });
    assert.equal(created.success, false);
    assert.equal(await exists(path.join(destination, "fresh")), false, "the partial clone it created is cleaned up");

    const preexisting = path.join(destination, "preexisting");
    await fs.mkdir(preexisting);
    const kept = await manager.clone({ url: bare, destination, folderName: "preexisting", branch: "no-such-branch" });
    assert.equal(kept.success, false);
    assert.equal(await exists(preexisting), true, "a pre-existing empty folder is never deleted");
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone reports progress for a repository with many objects", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ files: 200 });
  const destination = await makeTemp("nce-git-clone-dest-");
  const manager = managerFor(destination);
  try {
    assert.equal(git(bare, ["rev-parse", "--is-bare-repository"]).trim(), "true");
    git(bare, ["fsck", "--full", "--strict"]);
    assert.equal(git(bare, ["ls-tree", "-r", "--name-only", "HEAD"]).trim().split("\n").length, 200);
    const progress = [];
    const result = await manager.clone(
      { url: pathToFileURL(bare).href, destination },
      { onProgress: (event) => progress.push(event) },
    );
    assert.equal(result.success, true);
    assert.equal(
      git(result.path, ["rev-parse", "HEAD"]).trim(),
      git(bare, ["rev-parse", "refs/heads/main"]).trim(),
      "the cloned history matches the source branch",
    );
    assert.ok(progress.length > 0, "clone emits progress events");
    assert.ok(progress.every((event) => event.operation === "clone"));
    assert.ok(progress.some((event) => event.percent === 100), "progress reaches completion");
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});

test("clone can be cancelled and times out without leaving a partial destination", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ files: 200 });
  const destination = await makeTemp("nce-git-clone-dest-");
  const manager = managerFor(destination);
  const timed = managerFor(destination, { networkTimeoutMs: 1 });
  try {
    const controller = new AbortController();
    controller.abort();
    const preAborted = await manager.clone(
      { url: bare, destination, folderName: "pre-aborted" },
      { signal: controller.signal },
    );
    assert.equal(preAborted.success, false);
    assert.equal(preAborted.code, "OPERATION_CANCELLED");
    assert.equal(await exists(path.join(destination, "pre-aborted")), false, "a pre-aborted clone creates nothing");

    const pendingIpc = manager.clone({ url: bare, destination, folderName: "ipc-cancel" });
    const ipcDeadline = Date.now() + 5000;
    let ipcCancelled = false;
    while (Date.now() < ipcDeadline) {
      if (manager.cancelNetworkOperation()) { ipcCancelled = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(ipcCancelled, true, "a running clone can be cancelled over IPC");
    const cancelled = await pendingIpc;
    assert.equal(cancelled.code, "OPERATION_CANCELLED");
    assert.equal(await exists(path.join(destination, "ipc-cancel")), false, "the cancelled clone is cleaned up");
    assert.equal(manager.cancelNetworkOperation(), false, "nothing left to cancel");

    const timeoutStarted = Date.now();
    const timedOut = await timed.clone({ url: bare, destination, folderName: "timed" });
    assert.equal(timedOut.code, "GIT_TIMEOUT");
    assert.ok(Date.now() - timeoutStarted < 8000, "the network timeout applies to clone");
    assert.equal(await exists(path.join(destination, "timed")), false, "the timed-out clone is cleaned up");
  } finally {
    manager.dispose();
    timed.dispose();
    await removeAll(destination, parent);
  }
});

test("clone IPC is registered and routes progress to the requesting window", { skip: gitSkip }, async () => {
  const { bare, parent } = await createSourceBare({ files: 150, name: "ipc-source.git" });
  const destination = await makeTemp("nce-git-clone-dest-");
  const manager = managerFor(destination);
  try {
    const ipc = createRegistrar();
    manager.handleIPC(ipc);
    assert.ok(ipc.handlers.has("Git:clone"), "Git:clone is registered");
    const sender = createSender();
    const result = await ipc.handlers.get("Git:clone")(
      { sender },
      { url: pathToFileURL(bare).href, destination },
    );
    assert.equal(result.success, true);
    assert.equal(result.folderName, "ipc-source");
    const events = sender.sent.filter((message) => message.channel === "Git:networkProgress");
    assert.ok(events.length > 0, "progress events reach the requesting window");
    assert.ok(events.every((message) => message.payload.operation === "clone"));
  } finally {
    manager.dispose();
    await removeAll(destination, parent);
  }
});
