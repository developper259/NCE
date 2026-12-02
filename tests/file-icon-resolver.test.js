const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { loadGlobal } = require("./helpers/runtime");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const FileIconResolver = loadGlobal("src/js/core/FileIconResolver.js", "FileIconResolver");

/** Every icon class the resolver can emit. */
function emittedIconClasses() {
  const classes = new Set();
  for (const entry of Object.values(FileIconResolver.ICONS)) {
    for (const part of entry.icon.split(/\s+/)) {
      if (part.startsWith("fi-")) classes.add(part);
    }
  }
  classes.add("fi-rr-folder");
  classes.add("fi-rr-folder-open");
  return [...classes];
}

/** Glyph classes actually present in the Flaticon stylesheet NCE ships. */
function availableGlyphClasses() {
  const css = fs.readFileSync(
    path.join(root, "node_modules/@flaticon/flaticon-uicons/css/all/all.css"),
    "utf8",
  );
  const available = new Set();
  for (const match of css.matchAll(/\.(fi-[a-z]+-[A-Za-z0-9_-]+):before/g)) {
    available.add(match[1]);
  }
  return available;
}

test("every icon the resolver emits exists in the shipped Flaticon build", () => {
  const available = availableGlyphClasses();
  const missing = emittedIconClasses().filter((name) => !available.has(name));
  assert.deepEqual(missing, [], `unknown Flaticon classes: ${missing.join(", ")}`);
});

test("extensions resolve to their language icon and colour", () => {
  const cases = [
    ["index.js", "fi fi-rr-javascript", "#F7DF1E"],
    ["app.ts", "fi fi-brands-typescript", "#3178C6"],
    ["App.tsx", "fi fi-rr-react", "#61DAFB"],
    ["main.py", "fi fi-brands-python", "#3776AB"],
    ["index.html", "fi fi-brands-html5", "#E34F26"],
    ["theme.css", "fi fi-brands-css3", "#1572B6"],
    ["theme.scss", "fi fi-brands-sass", "#CC6699"],
    ["main.go", "fi fi-rr-code-simple", "#00ADD8"],
    ["lib.rs", "fi fi-rr-gears", "#DEA584"],
    ["Main.java", "fi fi-brands-java", "#ED8B00"],
    ["index.php", "fi fi-brands-php", "#777BB4"],
  ];
  for (const [name, icon, color] of cases) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(resolved.icon, icon, name);
    assert.equal(resolved.color, color, name);
  }
});

test("TypeScript is never painted with the JavaScript colour", () => {
  const js = FileIconResolver.resolve("index.js");
  const ts = FileIconResolver.resolve("index.ts");
  assert.notEqual(js.color, ts.color);
  assert.notEqual(js.icon, ts.icon);
});

test("exact file names win over their extension", () => {
  const cases = [
    ["package.json", "fi fi-rr-package"],
    ["tsconfig.json", "fi fi-brands-typescript"],
    ["Dockerfile", "fi fi-brands-docker"],
    ["docker-compose.yml", "fi fi-brands-docker"],
    ["README.md", "fi fi-rr-book-font"],
    ["requirements.txt", "fi fi-brands-python"],
    ["Cargo.toml", "fi fi-rr-gears"],
    ["go.mod", "fi fi-rr-code-simple"],
    ["CMakeLists.txt", "fi fi-rr-hammer"],
    ["Makefile", "fi fi-rr-hammer"],
    ["LICENSE", "fi fi-rr-license"],
    [".gitignore", "fi fi-rr-code-branch"],
  ];
  for (const [name, icon] of cases) {
    assert.equal(FileIconResolver.resolve(name).icon, icon, name);
  }
});

test("a plain .json file is not mistaken for package.json", () => {
  assert.equal(FileIconResolver.resolve("package.json").icon, "fi fi-rr-package");
  assert.equal(FileIconResolver.resolve("data.json").icon, "fi fi-rr-file-code");
  assert.equal(FileIconResolver.resolve("config.production.json").icon, "fi fi-rr-file-code");
});

test("dotfiles are names, not extensions", () => {
  assert.equal(FileIconResolver.resolve(".gitignore").icon, "fi fi-rr-code-branch");
  assert.equal(FileIconResolver.resolve(".gitattributes").icon, "fi fi-rr-code-branch");
  assert.equal(FileIconResolver.resolve(".gitkeep").icon, "fi fi-rr-code-branch");
  assert.equal(FileIconResolver.resolve(".env").icon, "fi fi-rr-key");
  assert.equal(FileIconResolver.resolve(".env.local").icon, "fi fi-rr-key");
  assert.equal(FileIconResolver.resolve(".env.production").icon, "fi fi-rr-key");
  assert.equal(FileIconResolver.resolve(".npmrc").icon, "fi fi-rr-package");
  assert.equal(FileIconResolver.resolve(".nvmrc").icon, "fi fi-rr-package");
  assert.equal(FileIconResolver.resolve(".python-version").icon, "fi fi-brands-python");
  assert.equal(FileIconResolver.resolve(".editorconfig").icon, "fi fi-rr-gears");
});

test("name patterns catch the variants of a known file", () => {
  assert.equal(FileIconResolver.resolve("Dockerfile.dev").icon, "fi fi-brands-docker");
  assert.equal(FileIconResolver.resolve("app.dockerfile").icon, "fi fi-brands-docker");
  assert.equal(FileIconResolver.resolve("tsconfig.build.json").icon, "fi fi-brands-typescript");
  assert.equal(FileIconResolver.resolve("jsconfig.base.json").icon, "fi fi-brands-typescript");
  assert.equal(FileIconResolver.resolve("requirements-dev.txt").icon, "fi fi-brands-python");
  assert.equal(FileIconResolver.resolve("README.fr.md").icon, "fi fi-rr-book-font");
  assert.equal(FileIconResolver.resolve("LICENSE-MIT").icon, "fi fi-rr-license");
  assert.equal(FileIconResolver.resolve("vite.config.ts").icon, "fi fi-brands-typescript");
  assert.equal(FileIconResolver.resolve("vite.config.js").icon, "fi fi-rr-javascript");
  assert.equal(FileIconResolver.resolve(".eslintrc.json").icon, "fi fi-rr-gears");
});

test("composite extensions resolve before the last segment", () => {
  assert.equal(FileIconResolver.resolve("archive.tar.gz").icon, "fi fi-rr-file-zipper");
  assert.equal(FileIconResolver.resolve("backup.tar.bz2").icon, "fi fi-rr-file-zipper");
  assert.equal(FileIconResolver.resolve("index.d.ts").icon, "fi fi-brands-typescript");
  assert.equal(FileIconResolver.resolve("component.test.tsx").icon, "fi fi-rr-react");
  assert.equal(FileIconResolver.resolve("app.module.ts").icon, "fi fi-brands-typescript");
  assert.equal(FileIconResolver.resolve("bundle.min.js").icon, "fi fi-rr-javascript");
});

test("files with several dots keep the right icon", () => {
  assert.equal(FileIconResolver.resolve("app.config.production.json").icon, "fi fi-rr-file-code");
  assert.equal(FileIconResolver.resolve("my.component.spec.tsx").icon, "fi fi-rr-react");
  assert.equal(FileIconResolver.resolve("styles.theme.dark.scss").icon, "fi fi-brands-sass");
});

test("detection is case-insensitive", () => {
  assert.equal(FileIconResolver.resolve("INDEX.JS").icon, FileIconResolver.resolve("index.js").icon);
  assert.equal(FileIconResolver.resolve("Package.JSON").icon, "fi fi-rr-package");
  assert.equal(FileIconResolver.resolve("DOCKERFILE").icon, "fi fi-brands-docker");
  assert.equal(FileIconResolver.resolve("ReadMe.MD").icon, "fi fi-rr-book-font");
  assert.equal(FileIconResolver.resolve("App.TSX").icon, "fi fi-rr-react");
});

test("unknown files fall back to a neutral generic icon", () => {
  for (const name of ["fichier-inconnu.xyz", "noextension", "", "   ", "..", "a."]) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(resolved.icon, "fi fi-rr-file", JSON.stringify(name));
    assert.equal(resolved.color, FileIconResolver.DEFAULT_COLOR, JSON.stringify(name));
  }
});

test("every resolution returns a usable icon class and a valid colour", () => {
  const names = [
    "index.js", "app.ts", "App.tsx", "package.json", "tsconfig.json", "Dockerfile",
    "docker-compose.yml", ".gitignore", ".env.local", "README.md", "requirements.txt",
    "Cargo.toml", "go.mod", "CMakeLists.txt", "archive.tar.gz", "component.test.tsx",
    "fichier-inconnu.xyz", "noext", ".babelrc", "vite.config.ts", "Makefile", "LICENSE",
  ];
  for (const name of names) {
    const resolved = FileIconResolver.resolve(name);
    assert.match(resolved.icon, /^fi fi-[a-z]+-[A-Za-z0-9_-]+$/, name);
    assert.match(resolved.color, /^#[0-9A-F]{6}$/, name);
  }
});

test("folders keep one identity, closed and open", () => {
  const closed = FileIconResolver.resolveFolder("src", false);
  const open = FileIconResolver.resolveFolder("src", true);
  assert.equal(closed.icon, "fi fi-rr-folder");
  assert.equal(open.icon, "fi fi-rr-folder-open");
  assert.equal(closed.color, "#E5B94E");
  assert.equal(open.color, "#E5B94E");
  // A folder name is never treated as a file, whatever it looks like.
  assert.equal(FileIconResolver.resolveFolder("node_modules", false).icon, "fi fi-rr-folder");
  assert.equal(FileIconResolver.resolveFolder(".git", true).icon, "fi fi-rr-folder-open");
});

test("dark brand colours are lifted just enough to stay visible", () => {
  // Near-black colours would vanish on the dark sidebar.
  const lifted = FileIconResolver.ensureVisible("#000080");
  assert.notEqual(lifted, "#000080");
  assert.ok(
    FileIconResolver.luminance(lifted) >= FileIconResolver.MIN_LUMINANCE,
    `${lifted} should clear the visibility floor`,
  );
  // Mid-tone brand colours are returned untouched.
  for (const color of ["#F7DF1E", "#3178C6", "#3776AB", "#E34F26", "#1572B6", "#61DAFB"]) {
    assert.equal(FileIconResolver.ensureVisible(color), color.toUpperCase());
  }
  // Garbage in, neutral out.
  assert.equal(FileIconResolver.ensureVisible("not-a-colour"), FileIconResolver.DEFAULT_COLOR);
  assert.equal(FileIconResolver.ensureVisible(undefined), FileIconResolver.DEFAULT_COLOR);
});

test("the explorer no longer paints every icon with the caret colour", () => {
  const css = read("src/css/sidebar/fileExplorer.css");
  const block = css.slice(css.indexOf(".file-icon {"), css.indexOf("}", css.indexOf(".file-icon {")));
  // Comments may mention the old rule; what matters is that no declaration
  // assigns the caret colour to the icon any more.
  const declarations = block.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(declarations, /color:\s*var\(--accent-caret\)/);
  assert.match(declarations, /color:\s*var\(--file-icon-color/);
});

test("hover and selection keep the icon colour instead of repainting it", () => {
  const css = read("src/css/sidebar/fileExplorer.css");
  assert.match(css, /\.file-item:hover \.file-icon[\s\S]{0,220}color:\s*var\(--file-icon-color/);
  assert.match(css, /\.file-item\.active-file \.file-icon[\s\S]{0,220}color:\s*var\(--file-icon-color/);
});

test("the search sidebar and Quick Open also use the per-file colour", () => {
  assert.match(read("src/css/sidebar/search.css"), /\.search-sidebar-file-icon[\s\S]{0,220}var\(--file-icon-color/);
  assert.match(read("src/css/quickPanel.css"), /\.quick-panel-item > i\.file-icon[\s\S]{0,120}var\(--file-icon-color/);
});

test("the icon tables live in one module, not in the application config", () => {
  const application = read("src/config/Application.js");
  assert.doesNotMatch(application, /USERCONFIG_FILE_ICONS\s*=/);
  assert.match(application, /FileIconResolver\.js/);

  const resolver = read("src/js/core/FileIconResolver.js");
  assert.match(resolver, /const FileIconResolver = \(\(\) => \{/);
  // The colour of a file type is declared exactly once.
  assert.equal((resolver.match(/"#F7DF1E"/g) || []).length, 1);
  assert.equal((resolver.match(/"#3178C6"/g) || []).length, 1);
});

test("the explorer, search and Quick Open all ask the resolver", () => {
  const explorer = read("src/js/sidebar/FileExplorer.Sidebar.js");
  assert.match(explorer, /FileIconResolver\.iconFor/);
  assert.match(explorer, /FileIconResolver\.resolveFolder/);
  assert.match(explorer, /setCSSVariable\("--file-icon-color"/);

  assert.match(read("src/js/sidebar/Search.Sidebar.js"), /FileIconResolver\.iconFor/);
  assert.match(read("src/js/quickPanel/QuickOpen.js"), /getFileIconColor/);
});

test("the resolver is loaded before the components that use it", () => {
  const scripts = JSON.parse(read("src/js/main/renderer-scripts.json"));
  const resolverIndex = scripts.indexOf("js/core/FileIconResolver.js");
  assert.ok(resolverIndex >= 0, "FileIconResolver.js must be in the renderer manifest");
  for (const consumer of [
    "js/sidebar/FileExplorer.Sidebar.js",
    "js/sidebar/Search.Sidebar.js",
    "js/quickPanel/QuickOpen.js",
    "js/types/QuickPanel.js",
  ]) {
    assert.ok(
      scripts.indexOf(consumer) > resolverIndex,
      `${consumer} must load after FileIconResolver.js`,
    );
  }
});
