const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { loadGlobal } = require("./helpers/runtime");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const FileIconResolver = loadGlobal("src/js/core/FileIconResolver.js", "FileIconResolver");

/** Every Flaticon class the resolver can emit. */
function emittedGlyphClasses() {
  const classes = new Set();
  for (const entry of Object.values(FileIconResolver.ICONS)) {
    if (!entry.icon.startsWith("fi ")) continue;
    for (const part of entry.icon.split(/\s+/)) {
      if (part.startsWith("fi-")) classes.add(part);
    }
  }
  classes.add("fi-rr-folder");
  classes.add("fi-rr-folder-open");
  return [...classes];
}

/** Every generated logo key the resolver can emit. */
function emittedLogoKeys() {
  const keys = new Set();
  for (const entry of Object.values(FileIconResolver.ICONS)) {
    if (entry.icon.startsWith("tech:")) keys.add(entry.icon.slice("tech:".length));
  }
  return [...keys];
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

const isLogo = (resolved) => resolved.logo === true;
const logoKey = (resolved) => resolved.icon.replace(/^file-icon-tech file-icon-tech-/, "");

test("every Flaticon glyph the resolver emits exists in the shipped build", () => {
  const available = availableGlyphClasses();
  const missing = emittedGlyphClasses().filter((name) => !available.has(name));
  assert.deepEqual(missing, [], `unknown Flaticon classes: ${missing.join(", ")}`);
});

test("every generated logo the resolver emits has an SVG on disk", () => {
  const missing = emittedLogoKeys().filter(
    (key) => !fs.existsSync(path.join(root, "src/assets/tech-icons", `${key}.svg`)),
  );
  assert.deepEqual(missing, [], `logos without an SVG: ${missing.join(", ")}`);
});

test("every generated logo has a mask rule in the generated stylesheet", () => {
  const css = read("src/assets/tech-icons/tech-icons.css");
  const missing = emittedLogoKeys().filter(
    (key) => !css.includes(`.file-icon-tech-${key} {`),
  );
  assert.deepEqual(missing, [], `logos without a CSS rule: ${missing.join(", ")}`);
});

/**
 * The point of this whole refactor: a language must show its own mark, not a
 * generic file glyph that happens to be painted the right colour.
 */
test("languages use their own logo, never a recoloured generic glyph", () => {
  const expected = {
    "index.js": "javascript",
    "app.ts": "typescript",
    "App.tsx": "react",
    "main.vue": "vue",
    "App.svelte": "svelte",
    "page.astro": "astro",
    "main.rs": "rust",
    "main.go": "go",
    "main.cpp": "cpp",
    "Program.cs": "csharp",
    "Main.kt": "kotlin",
    "app.rb": "ruby",
    "main.lua": "lua",
    "app.dart": "dart",
    "main.py": "python",
    "index.html": "html",
    "style.css": "css",
    "variables.scss": "scss",
    "index.php": "php",
    "Main.java": "java",
    "main.c": "c",
    "app.swift": "swift",
    "file.zig": "zig",
    "app.ex": "elixir",
    "main.scala": "scala",
    "test.hs": "haskell",
    "app.clj": "clojure",
    "main.nim": "nim",
    "prog.jl": "julia",
    "x.r": "r",
    "a.fs": "fsharp",
    "b.ml": "ocaml",
    "c.d": "d",
    "d.f90": "fortran",
    "e.hx": "haxe",
    "f.elm": "elm",
    "g.purs": "purescript",
    "h.rkt": "racket",
    "i.res": "rescript",
    "j.tex": "latex",
    "k.wasm": "wasm",
    "schema.graphql": "graphql",
    "notes.md": "markdown",
    "data.json": "json",
    "config.yaml": "yaml",
  };

  const generic = new Set([
    "fi fi-rr-file",
    "fi fi-rr-file-code",
    "fi fi-rr-code-simple",
    "fi fi-rr-script",
    "fi fi-rr-gears",
  ]);

  for (const [name, key] of Object.entries(expected)) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(FileIconResolver.keyFor(name), key, `${name} should resolve to ${key}`);
    assert.ok(
      !generic.has(resolved.icon),
      `${name} must not fall back to a generic glyph (got ${resolved.icon})`,
    );
  }
});

test("TypeScript is never painted with the JavaScript colour or icon", () => {
  const js = FileIconResolver.resolve("index.js");
  const ts = FileIconResolver.resolve("index.ts");
  assert.notEqual(js.color, ts.color);
  assert.notEqual(js.icon, ts.icon);
});

test("JavaScript, TypeScript and React each get their own mark", () => {
  const js = FileIconResolver.resolve("index.js");
  const ts = FileIconResolver.resolve("app.ts");
  const tsx = FileIconResolver.resolve("App.tsx");
  assert.equal(js.icon, "fi fi-brands-js");
  assert.equal(ts.icon, "fi fi-brands-typescript");
  assert.equal(tsx.icon, "fi fi-rr-react");
  assert.equal(new Set([js.icon, ts.icon, tsx.icon]).size, 3);
});

test("extensions resolve to their language icon and colour", () => {
  const cases = [
    ["index.js", "fi fi-brands-js", "#F7DF1E"],
    ["app.ts", "fi fi-brands-typescript", "#3178C6"],
    ["App.tsx", "fi fi-rr-react", "#61DAFB"],
    ["main.py", "fi fi-brands-python", "#3776AB"],
    ["index.html", "fi fi-brands-html5", "#E34F26"],
    ["theme.css", "fi fi-brands-css3", "#1572B6"],
    ["theme.scss", "fi fi-brands-sass", "#CC6699"],
    ["Main.java", "fi fi-brands-java", "#ED8B00"],
    ["index.php", "fi fi-brands-php", "#777BB4"],
    ["main.c", "fi fi-brands-c", "#A8B9CC"],
    ["app.swift", "fi fi-brands-swift", "#F05138"],
  ];
  for (const [name, icon, color] of cases) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(resolved.icon, icon, name);
    assert.equal(resolved.color, color, name);
    assert.equal(resolved.logo, false, `${name} is a font glyph`);
  }
});

test("languages Flaticon cannot draw resolve to a generated brand logo", () => {
  const cases = [
    ["main.vue", "vue", "#41B883"],
    ["App.svelte", "svelte", "#FF3E00"],
    ["main.rs", "rust", "#DEA584"],
    ["main.go", "go", "#00ADD8"],
    ["main.cpp", "cpp"],
    ["Program.cs", "csharp", "#9B4F96"],
    ["Main.kt", "kotlin", "#7F52FF"],
    ["app.rb", "ruby", "#CC342D"],
    ["app.dart", "dart", "#0175C2"],
  ];
  for (const [name, key, color] of cases) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(resolved.logo, true, `${name} should be a logo`);
    assert.equal(logoKey(resolved), key, name);
    if (color) assert.equal(resolved.color, color, name);
  }
});

test("exact file names win over their extension", () => {
  const cases = [
    ["package.json", "npm"],
    ["package-lock.json", "npm"],
    ["tsconfig.json", "typescript"],
    ["vite.config.ts", "vite"],
    ["Dockerfile", "docker"],
    ["docker-compose.yml", "docker"],
    ["README.md", "readme"],
    ["requirements.txt", "python"],
    ["pyproject.toml", "python"],
    ["Cargo.toml", "cargo"],
    ["go.mod", "go"],
    ["CMakeLists.txt", "cmake"],
    ["Makefile", "make"],
    ["build.gradle", "gradle"],
    ["pom.xml", "maven"],
    [".gitignore", "git"],
    ["LICENSE", "license"],
  ];
  for (const [name, key] of cases) {
    assert.equal(FileIconResolver.keyFor(name), key, name);
  }
});

test("a plain .json file is not mistaken for package.json", () => {
  assert.equal(FileIconResolver.keyFor("package.json"), "npm");
  assert.equal(FileIconResolver.keyFor("data.json"), "json");
  assert.equal(FileIconResolver.keyFor("config.production.json"), "json");
  // JSON has its own mark, so the two are visually distinct.
  assert.notEqual(
    FileIconResolver.resolve("package.json").icon,
    FileIconResolver.resolve("data.json").icon,
  );
});

test("dotfiles are names, not extensions", () => {
  assert.equal(FileIconResolver.keyFor(".gitignore"), "git");
  assert.equal(FileIconResolver.keyFor(".gitattributes"), "git");
  assert.equal(FileIconResolver.keyFor(".gitkeep"), "git");
  assert.equal(FileIconResolver.keyFor(".env"), "env");
  assert.equal(FileIconResolver.keyFor(".env.local"), "env");
  assert.equal(FileIconResolver.keyFor(".env.production"), "env");
  assert.equal(FileIconResolver.keyFor(".npmrc"), "npm");
  assert.equal(FileIconResolver.keyFor(".nvmrc"), "npm");
  assert.equal(FileIconResolver.keyFor(".python-version"), "python");
  assert.equal(FileIconResolver.keyFor(".editorconfig"), "config");
});

test("name patterns catch the variants of a known file", () => {
  assert.equal(FileIconResolver.keyFor("Dockerfile.dev"), "docker");
  assert.equal(FileIconResolver.keyFor("app.dockerfile"), "docker");
  assert.equal(FileIconResolver.keyFor("tsconfig.build.json"), "typescript");
  assert.equal(FileIconResolver.keyFor("jsconfig.base.json"), "typescript");
  assert.equal(FileIconResolver.keyFor("requirements-dev.txt"), "python");
  assert.equal(FileIconResolver.keyFor("README.fr.md"), "readme");
  assert.equal(FileIconResolver.keyFor("LICENSE-MIT"), "license");
  assert.equal(FileIconResolver.keyFor("vite.config.ts"), "vite");
  assert.equal(FileIconResolver.keyFor("vite.config.js"), "vite");
  assert.equal(FileIconResolver.keyFor("next.config.mjs"), "nextjs");
  assert.equal(FileIconResolver.keyFor("jest.config.js"), "jest");
  assert.equal(FileIconResolver.keyFor(".eslintrc.json"), "eslint");
});

test("composite extensions resolve before the last segment", () => {
  assert.equal(FileIconResolver.resolve("archive.tar.gz").icon, "fi fi-rr-file-zipper");
  assert.equal(FileIconResolver.resolve("backup.tar.bz2").icon, "fi fi-rr-file-zipper");
  assert.equal(FileIconResolver.keyFor("index.d.ts"), "typescript");
  assert.equal(FileIconResolver.keyFor("component.test.tsx"), "react");
  assert.equal(FileIconResolver.keyFor("app.module.ts"), "typescript");
  assert.equal(FileIconResolver.keyFor("bundle.min.js"), "javascript");
});

test("files with several dots keep the right icon", () => {
  assert.equal(FileIconResolver.keyFor("app.config.production.json"), "json");
  assert.equal(FileIconResolver.keyFor("my.component.spec.tsx"), "react");
  assert.equal(FileIconResolver.keyFor("styles.theme.dark.scss"), "scss");
});

test("detection is case-insensitive", () => {
  assert.equal(FileIconResolver.resolve("INDEX.JS").icon, FileIconResolver.resolve("index.js").icon);
  assert.equal(FileIconResolver.keyFor("Package.JSON"), "npm");
  assert.equal(FileIconResolver.keyFor("DOCKERFILE"), "docker");
  assert.equal(FileIconResolver.keyFor("ReadMe.MD"), "readme");
  assert.equal(FileIconResolver.resolve("App.TSX").icon, "fi fi-rr-react");
  assert.equal(FileIconResolver.keyFor("MAIN.VUE"), "vue");
  assert.equal(FileIconResolver.keyFor("MAIN.RS"), "rust");
});

test("unknown files fall back to a neutral generic icon", () => {
  for (const name of ["fichier-inconnu.xyz", "noextension", "", "   ", "..", "a."]) {
    const resolved = FileIconResolver.resolve(name);
    assert.equal(resolved.icon, "fi fi-rr-file", JSON.stringify(name));
    assert.equal(resolved.color, FileIconResolver.DEFAULT_COLOR, JSON.stringify(name));
  }
});

test("every resolution returns a usable icon and a valid colour", () => {
  const names = [
    "index.js", "app.ts", "App.tsx", "package.json", "tsconfig.json", "Dockerfile",
    "docker-compose.yml", ".gitignore", ".env.local", "README.md", "requirements.txt",
    "Cargo.toml", "go.mod", "CMakeLists.txt", "archive.tar.gz", "component.test.tsx",
    "fichier-inconnu.xyz", "noext", ".babelrc", "vite.config.ts", "Makefile", "LICENSE",
    "main.vue", "main.rs", "main.go", "main.cpp", "Program.cs", "Main.kt", "app.rb",
    "data.json", "config.yaml", "notes.md", "schema.graphql", "file.zig", "k.wasm",
  ];
  for (const name of names) {
    const resolved = FileIconResolver.resolve(name);
    if (resolved.logo) {
      assert.match(
        resolved.icon,
        /^file-icon-tech file-icon-tech-[a-z0-9]+$/,
        `${name}: ${resolved.icon}`,
      );
    } else {
      assert.match(resolved.icon, /^fi fi-[a-z]+-[A-Za-z0-9_-]+$/, `${name}: ${resolved.icon}`);
    }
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
  const lifted = FileIconResolver.ensureVisible("#000080");
  assert.notEqual(lifted, "#000080");
  assert.ok(
    FileIconResolver.luminance(lifted) >= FileIconResolver.MIN_LUMINANCE,
    `${lifted} should clear the visibility floor`,
  );
  // Mid-tone brand colours are returned untouched, so a brand stays exact.
  for (const color of [
    "#F7DF1E", "#3178C6", "#3776AB", "#E34F26", "#1572B6", "#61DAFB",
    "#41B883", "#DEA584", "#00ADD8", "#CC342D", "#FF3E00", "#7F52FF",
  ]) {
    assert.equal(FileIconResolver.ensureVisible(color), color.toUpperCase());
  }
  assert.equal(FileIconResolver.ensureVisible("not-a-colour"), FileIconResolver.DEFAULT_COLOR);
  assert.equal(FileIconResolver.ensureVisible(undefined), FileIconResolver.DEFAULT_COLOR);
});

test("the explorer no longer paints every icon with the caret colour", () => {
  const css = read("src/css/sidebar/fileExplorer.css");
  const block = css.slice(css.indexOf(".file-icon {"), css.indexOf("}", css.indexOf(".file-icon {")));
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

test("a generated logo is painted with the same colour property as a glyph", () => {
  const css = read("src/assets/tech-icons/tech-icons.css");
  assert.match(css, /\.file-icon-tech \{[\s\S]{0,400}background-color:\s*var\(--file-icon-color/);
  assert.match(css, /mask-image:\s*var\(--file-icon-mask\)/);
  // A masked element paints its own box, so it must have one.
  assert.match(css, /\.file-icon-tech \{[\s\S]{0,600}width:\s*1em/);
  // One class, not two: the search results and the quick panel put the logo
  // class on an element that never carries .file-icon, so a two-class
  // selector would leave their logos with no mask at all.
  assert.doesNotMatch(css, /\.file-icon\.file-icon-tech/);
});

test("the generated stylesheet is loaded by the page", () => {
  const html = read("src/html/index.html");
  assert.match(html, /assets\/tech-icons\/tech-icons\.css/);
  // It must come after Flaticon so it can win when both could apply.
  assert.ok(
    html.indexOf("assets/tech-icons/tech-icons.css") > html.indexOf("assets/flaticon/all.css"),
    "tech-icons.css must load after flaticon/all.css",
  );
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

test("a logo is drawn on an element that can carry a background", () => {
  // A font glyph is an <i>; a mask needs a box, so the consumers pick the tag
  // from the class the resolver returned rather than assuming one.
  assert.match(read("src/js/types/QuickPanel.js"), /file-icon-tech/);
  assert.match(read("src/js/sidebar/Search.Sidebar.js"), /file-icon-tech/);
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

test("the logo generator runs as part of the asset sync", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts["sync-assets"], /build-tech-icons\.mjs/);
});
