const path = require("node:path");
const { Arch } = require("electron-builder");
const { verifyMacBundle } = require("./mac-bundle.cjs");

module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== "darwin" || context.arch !== Arch.arm64) return;
  const bundle = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  await verifyMacBundle(bundle, "arm64");
};
