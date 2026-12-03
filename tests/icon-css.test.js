const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const postcss = require("postcss");
const { root } = require("./helpers/runtime");
const {
  buildFlaticonCss,
  collectFlaticonFontFiles,
  collectIconClasses,
} = require("../scripts/flaticon-css.js");

test("Flaticon CSS retains source and dynamic icons with reproducible mappings", () => {
  const sourcePath = require.resolve("@flaticon/flaticon-uicons/css/all/all.css");
  const destinationPath = path.join(root, "assets/flaticon/all.css");
  const sourceCss = fs.readFileSync(sourcePath, "utf8");
  const css = sourceCss.replaceAll("../uicons-", "./uicons-");
  const sourceMap = fs.readFileSync(`${sourcePath}.map`, "utf8");
  const iconClasses = collectIconClasses(path.join(root, "src"));
  const build = () => buildFlaticonCss({
    css,
    sourceMap,
    sourcePath,
    destinationPath,
    iconClasses,
  });
  const first = build();
  const second = build();

  assert.ok(iconClasses.has("fi-rr-angle-small-down"), "static HTML icon is safelisted");
  assert.ok(iconClasses.has("fi-rr-angle-small-up"), "classList-toggled icon is safelisted");
  assert.ok(iconClasses.has("fi-brands-haskell"), "dynamic file-type config is safelisted");
  assert.ok(iconClasses.has("fi-brands-python"), "language icon is safelisted");
  // The package and language definitions are TypeScript. A `.ts` file that is
  // not scanned contributes no class, and its icon renders as an empty box.
  assert.ok(iconClasses.has("fi-brands-typescript"), "TypeScript definition is scanned");
  assert.ok(iconClasses.has("fi-rr-code-branch"), "a .ts package icon is collected");
  assert.equal(first.css, second.css);
  assert.equal(first.sourceMap, second.sourceMap);

  const originalGlyphs = new Set();
  const emittedGlyphs = new Set();
  const safelistedAvailableGlyphs = new Set();
  postcss.parse(sourceCss).walkRules((rule) => {
    const match = /^\.(fi-[a-z0-9-]+):before$/.exec(rule.selector.trim());
    if (match) originalGlyphs.add(match[1]);
  });
  postcss.parse(first.css).walkRules((rule) => {
    const match = /^\.(fi-[a-z0-9-]+):before$/.exec(rule.selector.trim());
    if (match) emittedGlyphs.add(match[1]);
  });
  for (const iconClass of iconClasses) {
    if (originalGlyphs.has(iconClass)) safelistedAvailableGlyphs.add(iconClass);
  }

  assert.deepEqual(
    [...emittedGlyphs].sort(),
    [...safelistedAvailableGlyphs].sort(),
  );
  assert.equal(first.stats.retainedGlyphRules, safelistedAvailableGlyphs.size);
  assert.equal(
    first.stats.removedGlyphRules,
    originalGlyphs.size - safelistedAvailableGlyphs.size,
  );
  assert.ok(originalGlyphs.has("fi-br-00s-music-disc"));
  assert.equal(emittedGlyphs.has("fi-br-00s-music-disc"), false);

  const fontFaces = (contents) => {
    const faces = [];
    postcss.parse(contents).walkAtRules("font-face", (rule) => {
      faces.push(rule.toString());
    });
    return faces;
  };
  assert.equal(fontFaces(sourceCss).length, 9);
  assert.deepEqual(first.stats.requiredFontFamilies, [
    "uicons-brands",
    "uicons-regular-rounded",
  ]);
  assert.equal(first.stats.retainedFontFaces, 2);
  assert.equal(first.stats.removedFontFaces, 7);
  assert.equal(fontFaces(first.css).length, 2);
  for (const face of fontFaces(first.css)) {
    assert.match(face, /\.woff2/);
    assert.match(face, /format\(["']?woff2["']?\)/);
    assert.doesNotMatch(face, /\.woff(?!2)|\.eot/);
  }
  assert.deepEqual(
    [...collectFlaticonFontFiles(first.css)].sort(),
    [
      "uicons-brands-XJPKRNBN.woff2",
      "uicons-regular-rounded-J3WOUERV.woff2",
    ].sort(),
  );
  assert.match(first.css, /sourceMappingURL=all\.css\.map/);
  const generatedMap = JSON.parse(first.sourceMap);
  assert.ok(generatedMap.sources.length >= 9);
  assert.ok(generatedMap.sourcesContent.some(Boolean));
  assert.ok(generatedMap.mappings.length > 0);
});

test("synced Flaticon assets match the deterministic source-filtered build", () => {
  const sourcePath = require.resolve("@flaticon/flaticon-uicons/css/all/all.css");
  const destinationPath = path.join(root, "assets/flaticon/all.css");
  const generated = buildFlaticonCss({
    css: fs.readFileSync(sourcePath, "utf8").replaceAll("../uicons-", "./uicons-"),
    sourceMap: fs.readFileSync(`${sourcePath}.map`, "utf8"),
    sourcePath,
    destinationPath,
    iconClasses: collectIconClasses(path.join(root, "src")),
  });

  assert.equal(fs.readFileSync(destinationPath, "utf8"), generated.css);
  assert.equal(
    fs.readFileSync(path.join(root, "assets/flaticon/all.css.map"), "utf8"),
    generated.sourceMap,
  );
  assert.equal(
    fs.readFileSync(path.join(root, "src/assets/flaticon/all.css"), "utf8"),
    generated.css,
  );
  const requiredFonts = collectFlaticonFontFiles(generated.css);
  for (const directory of ["assets/flaticon", "src/assets/flaticon"]) {
    const fontFiles = fs.readdirSync(path.join(root, directory))
      .filter((file) => file.startsWith("uicons-"))
      .sort();
    assert.deepEqual(fontFiles, [...requiredFonts].sort());
    for (const file of requiredFonts) {
      assert.ok(fs.existsSync(path.join(root, directory, file)), `${directory}/${file} exists`);
    }
  }
});

// A source map is written for one directory. Copying it to a second one leaves
// every relative `sources` entry pointing at a file that is not there.
test("each Flaticon destination gets a source map relative to itself", () => {
  const directories = ["assets/flaticon", "src/assets/flaticon"];
  const maps = new Map();

  for (const directory of directories) {
    const mapPath = path.join(root, directory, "all.css.map");
    assert.ok(fs.existsSync(mapPath), `${directory}/all.css.map exists`);
    const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    maps.set(directory, map);

    // The CSS points at the map beside it.
    const css = fs.readFileSync(path.join(root, directory, "all.css"), "utf8");
    assert.match(css, /sourceMappingURL=all\.css\.map/);

    // No absolute path from the machine that generated it.
    for (const source of map.sources) {
      assert.doesNotMatch(source, /^(?:[A-Za-z]:[\\/]|\/)/, `${directory}: ${source} is absolute`);
    }
    assert.equal(map.sourceRoot, undefined, `${directory}: no sourceRoot to undo the rebase`);
    // The sources are embedded, so the map is usable even though the package
    // does not ship the upstream CSS the paths name.
    assert.equal(map.sourcesContent.length, map.sources.length);
    assert.ok(map.sourcesContent.every((entry) => typeof entry === "string" && entry.length > 0));
    assert.ok(map.mappings.length > 0);
  }

  // The two maps are not the same file: each describes its own location.
  const [first, second] = directories.map((directory) => maps.get(directory));
  assert.notDeepEqual(first.sources, second.sources);
  // And the same source resolves to the same real file from either directory,
  // which is the whole point of rebasing it.
  for (let index = 0; index < first.sources.length; index += 1) {
    const fromFirst = path.resolve(root, directories[0], first.sources[index]);
    const fromSecond = path.resolve(root, directories[1], second.sources[index]);
    assert.equal(
      fromFirst,
      fromSecond,
      `${first.sources[index]} and ${second.sources[index]} must name one file`,
    );
    assert.match(
      fromFirst.split(path.sep).join("/"),
      /\/node_modules\/@flaticon\/flaticon-uicons\//,
      `${first.sources[index]} resolves outside the package`,
    );
  }
});

// Package and language definitions are the icons the Version Manager renders.
// A class that does not exist in the font is collected, found missing from the
// source CSS and silently dropped, so the icon renders as nothing at all.
// "fi-brands-nodejs" shipped that way: the JavaScript package had no icon.
test("package and language icons exist in the Flaticon font", () => {
  const sourcePath = require.resolve("@flaticon/flaticon-uicons/css/all/all.css");
  const sourceCss = fs.readFileSync(sourcePath, "utf8");
  const declared = new Set(
    [...sourceCss.matchAll(/\.(fi-[a-z0-9-]+):before/g)].map((match) => match[1]),
  );

  const definitionDirs = ["src/ts/packages", "src/ts/languages"];
  const referenced = new Map();
  for (const directory of definitionDirs) {
    for (const entry of fs.readdirSync(path.join(root, directory))) {
      if (path.extname(entry) !== ".ts") continue;
      const contents = fs.readFileSync(path.join(root, directory, entry), "utf8");
      for (const match of contents.matchAll(/icon:\s*"fi ([a-z0-9-]+)"/g)) {
        referenced.set(match[1], `${directory}/${entry}`);
      }
    }
  }

  assert.ok(referenced.size >= 4, "the definitions declare their icons");
  const missing = [...referenced]
    .filter(([iconClass]) => !declared.has(iconClass))
    .map(([iconClass, origin]) => `${iconClass} (${origin})`)
    .sort();
  assert.deepEqual(missing, [], `icons missing from the font: ${missing.join(", ")}`);
});
