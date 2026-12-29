const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const packageJson = require("../package.json");
const test = require("node:test");

test("NCE packaging entry points use the target-aware builder and keep development rebuilds", () => {
  assert.equal(packageJson.build.npmRebuild, false);
  assert.equal(packageJson.build.beforeBuild, undefined);
  for (const script of ["build", "dist", "build:mac", "package:mac:x64", "package:mac:arm64"]) {
    assert.match(packageJson.scripts[script], /build-package\.cjs/);
  }
  for (const script of ["start", "test:electron"]) {
    assert.match(packageJson.scripts[script], /npm run rebuild:native/);
  }
  assert.match(packageJson.scripts["build:mac"], /--mac --x64 --arm64/);
  assert.match(packageJson.scripts["rebuild:native"], /scripts\/rebuild-native\.js/);
  const rebuild = fs.readFileSync(path.join(__dirname, "../scripts/rebuild-native.js"), "utf8");
  assert.match(rebuild, /npm_config_arch/);
  assert.match(rebuild, /--arch/);
  assert.match(rebuild, /post-install\.js/);
});

test("release validates ARM64 DMG and ZIP before uploading the release assets", () => {
  assert.equal(packageJson.build.afterPack, "scripts/after-pack.js");
  assert.equal(packageJson.build.afterSign, "scripts/after-sign.cjs");
  assert.ok(packageJson.build.files.includes("!node_modules/node-pty/bin/**/*"));
  assert.match(packageJson.scripts["test:packaged"], /check-package\.js.*smoke-packaged\.js/);
  assert.match(packageJson.scripts["test:mac-artifacts"], /check-mac-artifacts\.cjs/);

  const release = fs.readFileSync(path.join(__dirname, "../.github/workflows/release-build.yml"), "utf8");
  assert.match(release, /Verify tag matches package version/);
  assert.match(release, /NCE_REQUIRE_MAC_ARCHS/);
  assert.match(release, /npm run build:mac[\s\S]*npm run test:mac-artifacts[\s\S]*uses: actions\/upload-artifact/);
  assert.match(release, /needs: build/);
  for (const workflow of [
    fs.readFileSync(path.join(__dirname, "../.github/workflows/ci.yml"), "utf8"),
    release,
  ]) {
    for (const line of workflow.split("\n").filter((value) => value.includes("uses:"))) {
      assert.match(line, /@[0-9a-f]{40}(?:\s|$)/, line);
    }
  }
});

test("macOS and Windows releases do not require signing credentials", () => {
  const releaseWorkflow = fs.readFileSync(
    path.join(__dirname, "../.github/workflows/release-build.yml"),
    "utf8",
  );
  const steps = releaseWorkflow.split(/^      - /m);
  for (const command of ["npm run build", "npm run build:mac"]) {
    const buildStep = steps.find((step) =>
      step.split("\n").some((line) => line.trim() === `run: ${command}`));
    assert.ok(buildStep, command);
    assert.match(buildStep, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/);
  }
  assert.doesNotMatch(releaseWorkflow, /\b(?:MAC_CERT|WIN_CERT|APPLE_[A-Z_]+)\b/);
  assert.doesNotMatch(releaseWorkflow, /\b(?:WIN_)?CSC_(?:LINK|KEY_PASSWORD)\b/);
  assert.doesNotMatch(releaseWorkflow, /Require .*signing credentials|verify-signing\.js/);
  assert.doesNotMatch(releaseWorkflow, /^\s*if:.*secrets\./m);
});

test("afterPack flips fuses on each platform's packaged executable", () => {
  const { resolveExecutable } = require("../scripts/after-pack.js");
  const appOutDir = path.join("/release", "out");
  const base = {
    appOutDir,
    packager: { appInfo: { productFilename: "NCE" }, executableName: "nce" },
  };
  assert.equal(
    resolveExecutable({ ...base, electronPlatformName: "linux" }),
    path.join(appOutDir, "nce"),
  );
  assert.equal(
    resolveExecutable({ ...base, electronPlatformName: "darwin" }),
    path.join(appOutDir, "NCE.app", "Contents", "MacOS", "NCE"),
  );
  assert.equal(
    resolveExecutable({ ...base, electronPlatformName: "win32" }),
    path.join(appOutDir, "NCE.exe"),
  );
});

test("Windows NSIS offers per-user Open with NCE entries and removes only its own registry keys", () => {
  const nsis = packageJson.build.nsis;
  const installer = fs.readFileSync(path.join(__dirname, "../build/installer.nsh"), "utf8");
  const ci = fs.readFileSync(path.join(__dirname, "../.github/workflows/ci.yml"), "utf8");
  assert.equal(packageJson.build.win.target, "nsis");
  assert.equal(nsis.oneClick, true, "retain electron-builder's one-click installer mode");
  assert.equal(nsis.perMachine, false);
  assert.equal(nsis.include, "build/installer.nsh");
  assert.match(installer, /Software\\Classes\\\*\\shell\\NCE\.OpenWith/);
  assert.match(installer, /Software\\Classes\\Directory\\shell\\NCE\.OpenWith/);
  assert.equal((installer.match(/"MultiSelectModel" "Player"/g) || []).length, 2,
    "both verbs accept multi-selection instead of the shell's single-document default");
  assert.match(installer, /\$\{APP_EXECUTABLE_FILENAME\}.*%1/);
  assert.match(installer, /!macro customUnInstall/);
  assert.equal((installer.match(/DeleteRegKey HKCU/g) || []).length, 2);
  assert.doesNotMatch(installer, /cmd\.exe/i);
  assert.equal(packageJson.build.fileAssociations, undefined, "NCE does not claim default file associations");
  assert.match(packageJson.scripts["test:nsis-install"], /test-nsis-install\.ps1/);
  assert.match(ci, /npm run build -- --win nsis/);
  assert.match(ci, /npm run test:nsis-install/);
  const installSmoke = fs.readFileSync(path.join(__dirname, "../scripts/test-nsis-install.ps1"), "utf8");
  assert.match(installSmoke, /upgrade path/);
  assert.match(installSmoke, /NCE\.UnrelatedSmokeEntry/);
});

test("macOS declares an alternate document handler without claiming default ownership", () => {
  const documentTypes = packageJson.build.mac.extendInfo.CFBundleDocumentTypes;
  assert.ok(documentTypes.length > 0);
  assert.ok(documentTypes.every((type) => type.LSHandlerRank === "Alternate"));
  assert.ok(documentTypes.some((type) =>
    type.CFBundleTypeRole === "Editor" && type.LSItemContentTypes.includes("public.data")));
  const folderType = documentTypes.find((type) => type.LSItemContentTypes.includes("public.folder"));
  assert.deepEqual(folderType, {
    CFBundleTypeName: "NCE Folder",
    CFBundleTypeRole: "Viewer",
    LSHandlerRank: "Alternate",
    LSItemContentTypes: ["public.folder"],
  });
  assert.equal(packageJson.build.mac.fileAssociations, undefined);

});

test("Linux AppImage and DEB desktop entries advertise Open with handlers without selecting defaults", () => {
  const linux = packageJson.build.linux;
  assert.deepEqual(linux.target, ["AppImage", "deb"]);
  assert.equal(packageJson.desktopName, "fr.ndl.nce.desktop");
  assert.equal(linux.syncDesktopName, true);
  assert.ok(linux.mimeTypes.includes("inode/directory"));
  assert.ok(linux.mimeTypes.includes("application/octet-stream"));
  assert.ok(linux.mimeTypes.includes("text/plain"));
  assert.equal(packageJson.build.fileAssociations, undefined);
});
