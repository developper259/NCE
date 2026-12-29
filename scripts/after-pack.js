const path = require("node:path");
const {
  flipFuses,
  FuseVersion,
  FuseV1Options,
} = require("@electron/fuses");

function resolveExecutable(context) {
  const productName = context.packager.appInfo.productFilename;
  if (context.electronPlatformName === "darwin")
    return path.join(context.appOutDir, `${productName}.app`, "Contents", "MacOS", productName);
  if (context.electronPlatformName === "win32")
    return path.join(context.appOutDir, `${productName}.exe`);
  // LinuxPackager lowercases the sanitized product name for its executable.
  return path.join(context.appOutDir, context.packager.executableName);
}

const fuseSettings = Object.freeze({
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

async function afterPack(context) {
  // The macOS ARM64 bundle is signed by electron-builder after this hook.
  await flipFuses(resolveExecutable(context), fuseSettings);
}

module.exports = afterPack;
module.exports.resolveExecutable = resolveExecutable;
module.exports.fuseSettings = fuseSettings;
