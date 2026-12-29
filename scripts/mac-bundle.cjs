const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { FuseState, getCurrentFuseWire } = require("@electron/fuses");
const { productName } = require("../package.json");
const { fuseSettings } = require("./after-pack");
const { RESOURCE_DIR, VERSION } = require("./internal-node-config.cjs");

function macTool(command, args) {
  assert.equal(process.platform, "darwin", `${command} requires a macOS host`);
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.error?.message || result.signal || result.status})\n` +
      `${result.stdout || ""}${result.stderr || ""}`,
      { cause: result.error },
    );
  }
  return result;
}

function macExecutable(bundle) {
  return path.join(bundle, "Contents", "MacOS", productName);
}

function lipoArchitectures(file) {
  return macTool("lipo", ["-archs", file]).stdout.trim().split(/\s+/).sort();
}

function verifySignature(file, deep = false) {
  macTool("codesign", ["--verify", ...(deep ? ["--deep"] : []), "--strict", "--verbose=4", file]);
}

function signatureKind(bundle) {
  const { stderr } = macTool("codesign", ["--display", "--verbose=4", bundle]);
  if (/^Signature=adhoc$/m.test(stderr)) return "ad hoc";
  if (/^Authority=Developer ID Application:/m.test(stderr)) return "Developer ID Application";
  return "certificate-based";
}

function* filesUnder(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* filesUnder(file);
    if (entry.isFile()) yield file;
  }
}

const machOMagics = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);

function isMachO(file) {
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(4);
    return fs.readSync(fd, header) === header.length && machOMagics.has(header.readUInt32BE());
  } finally {
    fs.closeSync(fd);
  }
}

async function verifyMacBundle(bundle, expectedArch) {
  const executable = macExecutable(bundle);
  const appArchitectures = lipoArchitectures(executable);
  if (expectedArch) {
    assert.deepEqual(appArchitectures, [expectedArch === "x64" ? "x86_64" : expectedArch],
      `${bundle}: unexpected app architecture`);
  }
  const contents = path.join(bundle, "Contents");
  const resources = path.join(contents, "Resources");
  const frameworks = path.join(contents, "Frameworks");
  const unpacked = path.join(resources, "app.asar.unpacked");
  const nativeRelease = path.join(unpacked, "node_modules/node-pty/build/Release");
  const runtime = path.join(resources, RESOURCE_DIR, VERSION, "node");
  const spawnHelper = path.join(nativeRelease, "spawn-helper");
  const binaries = new Set([runtime, spawnHelper, path.join(nativeRelease, "pty.node")]);
  const executables = new Set([executable, runtime, spawnHelper]);

  if (appArchitectures.includes("arm64")) {
    verifySignature(bundle, true);
    console.log(`${bundle}: valid ${signatureKind(bundle)} signature`);
    binaries.add(path.join(frameworks, "Electron Framework.framework/Versions/Current/Electron Framework"));
    for (const helper of ["", " (GPU)", " (Plugin)", " (Renderer)"]) {
      const name = `${productName} Helper${helper}`;
      executables.add(path.join(frameworks, `${name}.app/Contents/MacOS/${name}`));
    }
    // Code under Resources may be sealed as data by the bundle signature.
    // Verify each Mach-O independently, including dylibs and unpacked addons.
    for (const directory of [frameworks, unpacked]) {
      for (const file of filesUnder(directory)) {
        if (isMachO(file)) binaries.add(file);
      }
    }
    for (const file of new Set([...binaries, ...executables])) verifySignature(file);
  }

  for (const file of executables) fs.accessSync(file, fs.constants.X_OK);
  for (const file of new Set([...binaries, ...executables])) {
    assert.deepEqual(lipoArchitectures(file), appArchitectures, `${file}: architecture must match ${productName}`);
  }

  const wire = await getCurrentFuseWire(executable);
  assert.equal(wire.version, fuseSettings.version, `${bundle}: unexpected fuse wire version`);
  for (const [option, enabled] of Object.entries(fuseSettings)) {
    if (option === "version") continue;
    assert.equal(wire[option], enabled ? FuseState.ENABLE : FuseState.DISABLE,
      `${bundle}: unexpected Electron fuse ${option}`);
  }

  return appArchitectures;
}

module.exports = { macExecutable, macTool, verifyMacBundle, verifySignature };
