const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Arch, Platform } = require("electron-builder");
const { FuseState, FuseV1Options, getCurrentFuseWire, pathToFuseFile } = require("@electron/fuses");
const afterPack = require("../scripts/after-pack");
const afterSign = require("../scripts/after-sign.cjs");
const { buildTargets, macSigningOptions } = require("../scripts/build-package.cjs");

const expectedFuses = new Map([
  [FuseV1Options.RunAsNode, FuseState.DISABLE],
  [FuseV1Options.EnableCookieEncryption, FuseState.ENABLE],
  [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
  [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
]);

async function fixture(t, platform, arch) {
  const appOutDir = await fs.mkdtemp(path.join(os.tmpdir(), "nce-fuses-"));
  t.after(() => fs.rm(appOutDir, { recursive: true, force: true }));
  const context = {
    electronPlatformName: platform.nodeName,
    arch,
    appOutDir,
    packager: { appInfo: { productFilename: "NCE" }, executableName: "nce" },
  };
  const executable = afterPack.resolveExecutable(context);
  const fuseFile = pathToFuseFile(executable);
  await fs.mkdir(path.dirname(fuseFile), { recursive: true });
  const initialWire = Buffer.from("101110000");
  await fs.writeFile(fuseFile, Buffer.concat([
    Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), Buffer.from([1, initialWire.length]), initialWire,
  ]));
  return { context, executable };
}

for (const [platform, arch] of [
  [Platform.MAC, Arch.arm64],
  [Platform.MAC, Arch.x64],
  [Platform.WINDOWS, Arch.x64],
  [Platform.LINUX, Arch.x64],
]) {
  test(`${platform.nodeName}/${Arch[arch]} flips the production security fuses before builder signing`, async t => {
    const { context, executable } = await fixture(t, platform, arch);
    const env = { CSC_IDENTITY_AUTO_DISCOVERY: "false" };
    const events = [];
    await buildTargets({ targets: new Map([[platform, new Map([[arch, ["dir"]]])]]) }, {
      hostPlatform: platform.nodeName,
      hostArch: "x64",
      env,
      readMacConfig: async () => ({}),
      prepare: async (target, targetArch) => {
        assert.equal(target, platform);
        assert.equal(targetArch, arch);
        events.push("prepared");
      },
      packageApp: async options => {
        await afterPack(context);
        const wire = await getCurrentFuseWire(executable);
        for (const [option, state] of expectedFuses) assert.equal(wire[option], state);
        assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE,
          "unconfigured fuses retain their original state");
        events.push("fuses flipped");
        if (platform === Platform.MAC && arch === Arch.arm64) {
          assert.equal(options.config.mac.identity, "-");
          assert.equal(options.config.mac.forceCodeSigning, true);
        } else {
          assert.equal(options.config, undefined);
          await afterSign(context);
        }
      },
    });
    assert.deepEqual(events, ["prepared", "fuses flipped"]);
  });
}

test("explicit Developer ID credentials retain signing settings and require success", () => {
  const select = (mac, env) => macSigningOptions(Platform.MAC, Arch.arm64, mac, env);
  assert.deepEqual(select({ identity: "Example Corp", notarize: true }, {}), { forceCodeSigning: true });
  assert.deepEqual(select({}, { CSC_LINK: "certificate.p12" }), { forceCodeSigning: true });
  assert.deepEqual(select({}, { CSC_NAME: "Example Corp", CSC_IDENTITY_AUTO_DISCOVERY: "false" }),
    { forceCodeSigning: true });
  assert.throws(() => select({ identity: null }, {}), /requires a final code signature/);
});

test("macOS packaging completes each target before staging the next and propagates signing failure", async () => {
  const options = { targets: new Map([[Platform.MAC, new Map([[Arch.x64, []], [Arch.arm64, []]])]]) };
  const signatureError = new Error("signer failed");
  const events = [];
  let staged;
  await assert.rejects(buildTargets(options, {
    hostPlatform: "darwin",
    hostArch: "arm64",
    env: { CSC_IDENTITY_AUTO_DISCOVERY: "false" },
    readMacConfig: async () => ({}),
    prepare: async (_platform, arch) => {
      staged = arch;
      events.push(`stage ${Arch[arch]}`);
    },
    packageApp: async ({ targets, config }) => {
      assert.deepEqual([...targets.get(Platform.MAC).keys()], [staged]);
      await new Promise(resolve => setImmediate(resolve));
      events.push(`pack ${Arch[staged]}`);
      if (staged === Arch.arm64) {
        assert.equal(config.mac.identity, "-");
        throw signatureError;
      }
    },
  }), error => error === signatureError);
  assert.deepEqual(events, ["stage x64", "pack x64", "stage arm64", "pack arm64"]);
});
