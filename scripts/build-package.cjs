const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Arch, Platform, archFromString, build } = require("electron-builder");
// Use the pinned builder's CLI parser so npm build accepts the same target flags.
const { configureBuildCommand, createYargs, normalizeOptions } = require("electron-builder/out/builder");
const { getConfig } = require("app-builder-lib/out/util/config/config");

function macSigningOptions(platform, arch, mac = {}, env = process.env) {
  if (platform !== Platform.MAC || arch !== Arch.arm64) return undefined;
  if (mac.identity === null) throw new Error("macOS ARM64 requires a final code signature");
  if (mac.sign || (mac.identity && mac.identity !== "-") || (!mac.identity && (env.CSC_LINK || env.CSC_NAME))) {
    return { forceCodeSigning: true };
  }
  // An ad-hoc signature has no Team ID. Keep Hardened Runtime and allow it
  // to load the re-signed Electron frameworks and native addon in this build.
  const entitlements = path.join(__dirname, "../build/entitlements.adhoc.plist");
  return {
    identity: "-",
    forceCodeSigning: true,
    entitlements,
    entitlementsInherit: entitlements,
    preAutoEntitlements: false,
    notarize: false,
  };
}

function prepareTarget(platform, arch) {
  const options = { cwd: path.join(__dirname, ".."), stdio: "inherit" };
  execFileSync(process.execPath, [
    "scripts/fetch-internal-node.cjs", `--platform=${platform.nodeName}`, `--arch=${Arch[arch]}`,
  ], options);
  execFileSync(process.execPath, ["scripts/rebuild-native.js", `--arch=${Arch[arch]}`], options);
}

async function buildTargets(options, {
  hostPlatform = process.platform,
  hostArch = process.arch,
  prepare = prepareTarget,
  packageApp = build,
  readMacConfig = getConfig,
  env = process.env,
} = {}) {
  for (const [platform, requested] of options.targets) {
    if (platform === Platform.MAC && hostPlatform !== "darwin") {
      throw new Error("NCE macOS packages must be built on macOS");
    }
    const architectures = requested.size ? requested : new Map([[archFromString(hostArch), []]]);
    for (const [arch, formats] of architectures) {
      const target = { ...options, targets: new Map([[platform, new Map([[arch, formats]])]]) };
      if (platform === Platform.MAC) {
        if (arch !== Arch.arm64 && arch !== Arch.x64) {
          throw new Error(`Unsupported NCE macOS package architecture: ${Arch[arch]}`);
        }
        if (arch === Arch.arm64) {
          const configFile = typeof options.config === "string" ? options.config : undefined;
          const overrides = configFile ? undefined : options.config;
          const effective = await readMacConfig(options.projectDir || process.cwd(), configFile, overrides);
          target.config = {
            ...(configFile ? { extends: configFile } : overrides),
            mac: { ...overrides?.mac, ...macSigningOptions(platform, arch, effective.mac, env) },
          };
        }
      }
      if (!options.prepackaged) await prepare(platform, arch);
      // The staged runtime and node-pty build directory are reused. Finish
      // copying, signing and archiving this target before staging the next.
      await packageApp(target);
    }
  }
}

if (require.main === module) {
  const cli = configureBuildCommand(createYargs()).parseSync();
  buildTargets(normalizeOptions(cli)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { buildTargets, macSigningOptions };
