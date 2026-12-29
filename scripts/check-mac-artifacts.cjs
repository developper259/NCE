const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { version, productName } = require("../package.json");
const { checkArchive, checkMacDocumentTypes } = require("./check-package.js");
const { macTool, verifyMacBundle } = require("./mac-bundle.cjs");
const { assertNativeArm64, smokeMacBundle } = require("./smoke-mac-bundle.cjs");

async function copyFromDmg(artifact, bundle, temp) {
  macTool("hdiutil", ["verify", artifact]);
  // Use a canonical, unique mount point so cleanup cannot detach another volume.
  const mount = path.join(await fs.realpath(temp), "mounted");
  await fs.mkdir(mount);
  let attached = false;
  try {
    macTool("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, artifact]);
    attached = true;
    macTool("ditto", [path.join(mount, `${productName}.app`), bundle]);
  } finally {
    if (attached || macTool("mount", []).stdout.includes(` on ${mount} (`)) {
      try { macTool("hdiutil", ["detach", mount]); }
      catch { macTool("hdiutil", ["detach", "-force", mount]); }
    }
  }
}

async function checkArtifact(artifact) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nce-mac-artifact-"));
  const bundle = path.join(temp, `${productName}.app`);
  try {
    if (artifact.endsWith(".dmg")) {
      await copyFromDmg(artifact, bundle, temp);
    } else {
      macTool("unzip", ["-tq", artifact]);
      macTool("ditto", ["-x", "-k", artifact, temp]);
    }
    await verifyMacBundle(bundle, "arm64");
    checkArchive(path.join(bundle, "Contents", "Resources", "app.asar"));
    checkMacDocumentTypes(bundle);
    await smokeMacBundle(bundle);
    console.log(`Validated release artifact: ${artifact}`);
  } finally {
    // Never traverse the mounted volume during cleanup, even if detach fails.
    await fs.rm(bundle, { recursive: true, force: true, maxRetries: 3 });
    await fs.rmdir(path.join(temp, "mounted")).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  assertNativeArm64();
  const release = path.resolve(process.argv[2] || "release");
  const prefix = `${productName}-${version}`;
  for (const name of [`${prefix}-arm64.dmg`, `${prefix}-arm64-mac.zip`]) {
    const artifact = path.join(release, name);
    assert.ok((await fs.stat(artifact)).isFile(), `Missing release artifact: ${artifact}`);
    await checkArtifact(artifact);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
