/**
 * Central file and folder icon resolution for the File Explorer.
 *
 * One table, one resolver, one colour per entry. Everything that draws a file
 * icon (the explorer, the search sidebar, Quick Open, the agent context picker)
 * asks this module, so a colour is defined once and never duplicated.
 *
 * Resolution order, highest priority first:
 *   1. exact file name          package.json, Dockerfile, .gitignore
 *   2. name pattern             Dockerfile.dev, tsconfig.build.json, .env.local
 *   3. composite extension      .d.ts
 *   4. simple extension         .ts
 *   5. generic fallback         anything else
 *
 * Matching is case-insensitive and works for dotfiles: a leading dot is not an
 * extension separator, so ".gitignore" is a name, not a file with extension
 * "gitignore".
 *
 * Every icon class below exists in the Flaticon build shipped with NCE. The
 * build prunes unused glyphs (scripts/flaticon-css.js), so a class that is not
 * referenced from the sources would silently render as an empty box.
 */
const FileIconResolver = (() => {
  const DEFAULT_COLOR = "#94A3B8";
  const FOLDER_COLOR = "#E5B94E";

  /**
   * Icons are drawn on a dark sidebar. A colour whose luminance is too low
   * disappears into the background, so very dark brand colours are lifted
   * toward white until they are readable. The hue is preserved; only the
   * lightness moves, and only as far as needed. The threshold is deliberately
   * low: it catches the near-black colours (Lua navy, Gradle, Solidity) and
   * leaves every mid-tone brand colour exactly as specified.
   */
  const MIN_LUMINANCE = 0.1;

  const ICONS = {
    // Languages
    javascript: { icon: "fi fi-rr-javascript", color: "#F7DF1E" },
    typescript: { icon: "fi fi-brands-typescript", color: "#3178C6" },
    react: { icon: "fi fi-rr-react", color: "#61DAFB" },
    vue: { icon: "fi fi-rr-code-simple", color: "#41B883" },
    svelte: { icon: "fi fi-rr-code-simple", color: "#FF3E00" },
    angular: { icon: "fi fi-rr-code-simple", color: "#DD0031" },
    astro: { icon: "fi fi-rr-code-simple", color: "#FF5D01" },
    node: { icon: "fi fi-brands-node-js", color: "#339933" },
    python: { icon: "fi fi-brands-python", color: "#3776AB" },
    html: { icon: "fi fi-brands-html5", color: "#E34F26" },
    css: { icon: "fi fi-brands-css3", color: "#1572B6" },
    scss: { icon: "fi fi-brands-sass", color: "#CC6699" },
    less: { icon: "fi fi-brands-css3", color: "#1D365D" },
    rust: { icon: "fi fi-rr-gears", color: "#DEA584" },
    go: { icon: "fi fi-rr-code-simple", color: "#00ADD8" },
    java: { icon: "fi fi-brands-java", color: "#ED8B00" },
    php: { icon: "fi fi-brands-php", color: "#777BB4" },
    ruby: { icon: "fi fi-rr-gem", color: "#CC342D" },
    c: { icon: "fi fi-brands-c", color: "#A8B9CC" },
    cpp: { icon: "fi fi-rr-code-simple", color: "#00599C" },
    csharp: { icon: "fi fi-rr-code-simple", color: "#9B4F96" },
    swift: { icon: "fi fi-brands-swift", color: "#F05138" },
    kotlin: { icon: "fi fi-rr-code-simple", color: "#7F52FF" },
    dart: { icon: "fi fi-rr-dart", color: "#0175C2" },
    flutter: { icon: "fi fi-rr-dart", color: "#02569B" },
    lua: { icon: "fi fi-rr-script", color: "#000080" },
    r: { icon: "fi fi-rr-chart-pie", color: "#276DC3" },
    scala: { icon: "fi fi-rr-code-simple", color: "#DC322F" },
    elixir: { icon: "fi fi-rr-flask", color: "#6E4A7E" },
    erlang: { icon: "fi fi-rr-flask", color: "#A90533" },
    haskell: { icon: "fi fi-brands-haskell", color: "#5D4F85" },
    clojure: { icon: "fi fi-rr-code-simple", color: "#5881D8" },
    groovy: { icon: "fi fi-rr-code-simple", color: "#4298B8" },
    perl: { icon: "fi fi-rr-script", color: "#39457E" },
    matlab: { icon: "fi fi-rr-file-chart-line", color: "#0076A8" },
    fsharp: { icon: "fi fi-rr-code-simple", color: "#378BBA" },
    vb: { icon: "fi fi-rr-code-simple", color: "#945DB7" },
    objectivec: { icon: "fi fi-rr-code-simple", color: "#438EFF" },
    zig: { icon: "fi fi-rr-code-simple", color: "#F7A41D" },
    nim: { icon: "fi fi-rr-code-simple", color: "#FFE953" },
    julia: { icon: "fi fi-rr-code-simple", color: "#9558B2" },
    ocaml: { icon: "fi fi-rr-code-simple", color: "#EC6813" },
    solidity: { icon: "fi fi-rr-cube", color: "#363636" },
    graphql: { icon: "fi fi-rr-diagram-project", color: "#E10098" },
    proto: { icon: "fi fi-rr-diagram-project", color: "#4285F4" },
    terraform: { icon: "fi fi-rr-cloud", color: "#7B42BC" },
    wasm: { icon: "fi fi-rr-binary", color: "#654FF0" },
    assembly: { icon: "fi fi-rr-microchip", color: "#6E4C13" },
    shell: { icon: "fi fi-rr-terminal", color: "#4EAA25" },
    powershell: { icon: "fi fi-rr-terminal", color: "#5391FE" },
    batch: { icon: "fi fi-rr-terminal", color: "#C1F12E" },
    sql: { icon: "fi fi-rr-database", color: "#38BDF8" },

    // Tooling and project metadata
    npm: { icon: "fi fi-rr-package", color: "#CB3837" },
    yarn: { icon: "fi fi-rr-package", color: "#2C8EBB" },
    pnpm: { icon: "fi fi-rr-package", color: "#F69220" },
    bun: { icon: "fi fi-rr-package", color: "#FBF0DF" },
    docker: { icon: "fi fi-brands-docker", color: "#2496ED" },
    git: { icon: "fi fi-rr-code-branch", color: "#F05032" },
    cargo: { icon: "fi fi-rr-gears", color: "#DEA584" },
    make: { icon: "fi fi-rr-hammer", color: "#6D8086" },
    cmake: { icon: "fi fi-rr-hammer", color: "#064F8C" },
    gradle: { icon: "fi fi-rr-hammer", color: "#02303A" },
    maven: { icon: "fi fi-rr-hammer", color: "#C71A36" },
    composer: { icon: "fi fi-rr-package", color: "#885630" },
    gem: { icon: "fi fi-rr-gem", color: "#CC342D" },
    nuget: { icon: "fi fi-rr-package", color: "#004880" },
    cocoapods: { icon: "fi fi-rr-gem", color: "#EE3322" },
    lock: { icon: "fi fi-rr-lock", color: "#94A3B8" },
    config: { icon: "fi fi-rr-gears", color: "#94A3B8" },
    env: { icon: "fi fi-rr-key", color: "#94A3B8" },

    // Documents
    document: { icon: "fi fi-rr-document", color: "#4B9BE5" },
    text: { icon: "fi fi-rr-text", color: "#4B9BE5" },
    pdf: { icon: "fi fi-rr-file-pdf", color: "#4B9BE5" },
    word: { icon: "fi fi-rr-file-word", color: "#4B9BE5" },
    excel: { icon: "fi fi-rr-file-excel", color: "#4B9BE5" },
    powerpoint: { icon: "fi fi-rr-file-powerpoint", color: "#4B9BE5" },
    readme: { icon: "fi fi-rr-book-font", color: "#4B9BE5" },
    license: { icon: "fi fi-rr-license", color: "#94A3B8" },
    changelog: { icon: "fi fi-rr-file-chart-line", color: "#4B9BE5" },

    // Data
    data: { icon: "fi fi-rr-file-code", color: "#E5B94E" },
    csv: { icon: "fi fi-rr-file-csv", color: "#E5B94E" },
    database: { icon: "fi fi-rr-database", color: "#38BDF8" },

    // Media
    image: { icon: "fi fi-rr-file-image", color: "#A78BFA" },
    video: { icon: "fi fi-rr-file-video", color: "#C084FC" },
    audio: { icon: "fi fi-rr-file-audio", color: "#36B779" },
    archive: { icon: "fi fi-rr-file-zipper", color: "#D6A85F" },
    font: { icon: "fi fi-rr-book-font", color: "#E879A9" },
    design: { icon: "fi fi-rr-file-psd", color: "#A78BFA" },

    // System
    security: { icon: "fi fi-rr-shield", color: "#94A3B8" },
    binary: { icon: "fi fi-rr-file-binary", color: "#94A3B8" },
    unknown: { icon: "fi fi-rr-file", color: DEFAULT_COLOR },
  };

  /** Exact names, matched before anything else. Keys are lower case. */
  const EXACT = {
    // JavaScript / TypeScript
    "package.json": "npm",
    "package-lock.json": "npm",
    "npm-shrinkwrap.json": "npm",
    ".npmrc": "npm",
    ".nvmrc": "npm",
    "yarn.lock": "yarn",
    "pnpm-lock.yaml": "pnpm",
    "pnpm-workspace.yaml": "pnpm",
    "bun.lock": "bun",
    "bun.lockb": "bun",
    "tsconfig.json": "typescript",
    "jsconfig.json": "typescript",
    ".babelrc": "config",
    ".eslintrc": "config",
    ".prettierrc": "config",
    ".editorconfig": "config",
    "vite.config.js": "javascript",
    "vite.config.ts": "typescript",
    "next.config.js": "javascript",
    "next.config.ts": "typescript",
    "webpack.config.js": "javascript",
    "babel.config.js": "javascript",
    "eslint.config.js": "config",
    "prettier.config.js": "config",

    // Python
    "requirements.txt": "python",
    "pyproject.toml": "python",
    "setup.py": "python",
    "setup.cfg": "python",
    "pipfile": "python",
    "pipfile.lock": "python",
    "poetry.lock": "python",
    "uv.lock": "python",
    "tox.ini": "python",
    "pytest.ini": "python",
    "mypy.ini": "python",
    ".python-version": "python",

    // Docker
    dockerfile: "docker",
    ".dockerignore": "docker",
    "docker-compose.yml": "docker",
    "docker-compose.yaml": "docker",
    "compose.yml": "docker",
    "compose.yaml": "docker",

    // Git
    ".gitignore": "git",
    ".gitattributes": "git",
    ".gitmodules": "git",
    ".gitkeep": "git",
    ".gitconfig": "git",

    // Build systems
    makefile: "make",
    gnumakefile: "make",
    justfile: "make",
    "cmakelists.txt": "cmake",
    "cargo.toml": "cargo",
    "cargo.lock": "cargo",
    "go.mod": "go",
    "go.sum": "go",
    "gemfile": "gem",
    "gemfile.lock": "gem",
    "composer.json": "composer",
    "composer.lock": "composer",
    "podfile": "cocoapods",
    "package.swift": "swift",

    // General
    readme: "readme",
    "readme.md": "readme",
    "readme.txt": "readme",
    license: "license",
    "license.md": "license",
    "license.txt": "license",
    licence: "license",
    changelog: "changelog",
    "changelog.md": "changelog",
    "contributing.md": "readme",
    authors: "readme",
    codeowners: "readme",
    ".env": "env",
  };

  /**
   * Name patterns, tried after exact names. Each entry is [regex, key]; the
   * regular expressions run against the lower-cased base name.
   */
  const PATTERNS = [
    [/^dockerfile(\..+)?$/, "docker"],
    [/\.dockerfile$/, "docker"],
    [/^\.env(\..+)?$/, "env"],
    [/^tsconfig(\..+)?\.json$/, "typescript"],
    [/^jsconfig(\..+)?\.json$/, "typescript"],
    [/^requirements[-.].*\.txt$/, "python"],
    [/^pipfile(\..+)?$/, "python"],
    [/^readme([-._].+)?$/, "readme"],
    [/^licen[cs]e([-._].+)?$/, "license"],
    [/^changelog([-._].+)?$/, "changelog"],
    [/^history([-._].+)?$/, "changelog"],
    [/^contributing([-._].+)?$/, "readme"],
    [/^authors([-._].+)?$/, "readme"],
    [/^\.eslintrc(\..+)?$/, "config"],
    [/^\.prettierrc(\..+)?$/, "config"],
    [/^\.babelrc(\..+)?$/, "config"],
    [/^eslint\.config\.[cm]?[jt]s$/, "config"],
    [/^prettier\.config\.[cm]?[jt]s$/, "config"],
    [/^postcss\.config\.[cm]?[jt]s$/, "config"],
    [/^tailwind\.config\.[cm]?[jt]s$/, "config"],
    [/\.config\.ts$/, "typescript"],
    [/\.config\.(js|mjs|cjs)$/, "javascript"],
  ];

  /** Composite extensions, checked before the last segment. */
  const COMPOSITE_EXTENSIONS = {
    "d.ts": "typescript",
    "d.mts": "typescript",
    "d.cts": "typescript",
    "module.ts": "typescript",
    "test.tsx": "react",
    "spec.tsx": "react",
    "test.jsx": "react",
    "spec.jsx": "react",
    "tar.gz": "archive",
    "tar.bz2": "archive",
    "tar.xz": "archive",
    "tar.zst": "archive",
    "min.js": "javascript",
    "min.css": "css",
  };

  /** Simple extensions. */
  const EXTENSIONS = {
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    jsx: "react",
    ts: "typescript",
    mts: "typescript",
    cts: "typescript",
    tsx: "react",
    vue: "vue",
    svelte: "svelte",
    astro: "astro",
    html: "html",
    htm: "html",
    xhtml: "html",
    css: "css",
    scss: "scss",
    sass: "scss",
    less: "less",
    py: "python",
    pyw: "python",
    pyi: "python",
    pyx: "python",
    ipynb: "python",
    rb: "ruby",
    rake: "ruby",
    php: "php",
    java: "java",
    jar: "java",
    war: "java",
    class: "java",
    go: "go",
    rs: "rust",
    c: "c",
    h: "c",
    cpp: "cpp",
    cxx: "cpp",
    cc: "cpp",
    hpp: "cpp",
    hxx: "cpp",
    cs: "csharp",
    csx: "csharp",
    swift: "swift",
    kt: "kotlin",
    kts: "kotlin",
    dart: "dart",
    lua: "lua",
    r: "r",
    rmd: "r",
    scala: "scala",
    sc: "scala",
    ex: "elixir",
    exs: "elixir",
    erl: "erlang",
    hrl: "erlang",
    hs: "haskell",
    lhs: "haskell",
    clj: "clojure",
    cljs: "clojure",
    cljc: "clojure",
    groovy: "groovy",
    gradle: "gradle",
    pl: "perl",
    pm: "perl",
    m: "matlab",
    ml: "ocaml",
    mli: "ocaml",
    fs: "fsharp",
    fsx: "fsharp",
    vb: "vb",
    vbs: "vb",
    mm: "objectivec",
    zig: "zig",
    nim: "nim",
    jl: "julia",
    sol: "solidity",
    gql: "graphql",
    graphql: "graphql",
    proto: "proto",
    tf: "terraform",
    tfvars: "terraform",
    hcl: "terraform",
    wasm: "wasm",
    wat: "wasm",
    asm: "assembly",
    s: "assembly",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    fish: "shell",
    ksh: "shell",
    ps1: "powershell",
    psm1: "powershell",
    bat: "batch",
    cmd: "batch",
    sql: "sql",
    sqlite: "database",
    sqlite3: "database",
    db: "database",
    mdb: "database",
    accdb: "database",

    // Data and configuration
    json: "data",
    jsonc: "data",
    json5: "data",
    xml: "data",
    xsd: "data",
    xsl: "data",
    xslt: "data",
    yaml: "data",
    yml: "data",
    csv: "csv",
    tsv: "csv",
    toml: "config",
    ini: "config",
    cfg: "config",
    conf: "config",
    properties: "config",
    lock: "lock",
    env: "env",

    // Documents
    md: "document",
    markdown: "document",
    mdx: "document",
    txt: "text",
    log: "text",
    rst: "document",
    pdf: "pdf",
    doc: "word",
    docx: "word",
    odt: "word",
    rtf: "word",
    xls: "excel",
    xlsx: "excel",
    ods: "excel",
    ppt: "powerpoint",
    pptx: "powerpoint",
    odp: "powerpoint",

    // Media
    png: "image",
    jpg: "image",
    jpeg: "image",
    gif: "image",
    ico: "image",
    webp: "image",
    bmp: "image",
    tiff: "image",
    tif: "image",
    avif: "image",
    svg: "image",
    psd: "design",
    ai: "design",
    eps: "design",
    mp4: "video",
    mov: "video",
    avi: "video",
    mkv: "video",
    flv: "video",
    webm: "video",
    m4v: "video",
    wmv: "video",
    mpg: "video",
    mpeg: "video",
    mp3: "audio",
    wav: "audio",
    ogg: "audio",
    flac: "audio",
    aac: "audio",
    m4a: "audio",
    wma: "audio",
    opus: "audio",
    zip: "archive",
    rar: "archive",
    tar: "archive",
    gz: "archive",
    tgz: "archive",
    "7z": "archive",
    bz2: "archive",
    xz: "archive",
    zst: "archive",
    ttf: "font",
    otf: "font",
    woff: "font",
    woff2: "font",
    eot: "font",

    // System
    exe: "binary",
    dll: "binary",
    so: "binary",
    dylib: "binary",
    o: "binary",
    a: "binary",
    lib: "binary",
    bin: "binary",
    pem: "security",
    crt: "security",
    cer: "security",
    p12: "security",
    pfx: "security",
    key: "security",
    asc: "security",
    gpg: "security",
  };

  const FOLDER_ICONS = {
    closed: { icon: "fi fi-rr-folder", color: FOLDER_COLOR },
    open: { icon: "fi fi-rr-folder-open", color: FOLDER_COLOR },
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function parseHex(hex) {
    const value = hex.replace("#", "");
    const full = value.length === 3
      ? value.split("").map((character) => character + character).join("")
      : value;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ];
  }

  function toHex(channels) {
    return `#${channels
      .map((channel) => clamp(Math.round(channel), 0, 255).toString(16).padStart(2, "0"))
      .join("")}`;
  }

  /** WCAG relative luminance, used only to keep icons readable. */
  function luminance(hex) {
    const [r, g, b] = parseHex(hex).map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * Lift a colour toward white until it clears MIN_LUMINANCE. A colour that is
   * already readable is returned untouched, so brand colours stay exact.
   */
  function ensureVisible(hex) {
    if (typeof hex !== "string" || !/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex)) {
      return DEFAULT_COLOR;
    }
    const normalized = hex.startsWith("#") ? hex : `#${hex}`;
    if (luminance(normalized) >= MIN_LUMINANCE) return normalized.toUpperCase();

    const channels = parseHex(normalized);
    let ratio = 0;
    let result = normalized;
    while (ratio < 1) {
      ratio = Math.min(1, ratio + 0.05);
      result = toHex(channels.map((channel) => channel + (255 - channel) * ratio));
      if (luminance(result) >= MIN_LUMINANCE) break;
    }
    return result.toUpperCase();
  }

  /** Base name of a path, without touching the filesystem. */
  function baseName(name) {
    if (typeof name !== "string") return "";
    const trimmed = name.trim();
    if (!trimmed) return "";
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || "";
  }

  /**
   * A dotfile keeps its leading dot as part of the name, so ".gitignore" has
   * no extension while "package.json" has "json".
   */
  function splitName(name) {
    const base = baseName(name).toLowerCase();
    if (!base) return { base: "", segments: [] };
    const dot = base.lastIndexOf(".");
    if (dot <= 0) return { base, segments: [] };
    return { base, segments: base.slice(dot + 1).split(".") };
  }

  function keyForExtension(segments) {
    if (segments.length === 0) return null;
    for (let start = 0; start < segments.length; start++) {
      const composite = segments.slice(start).join(".");
      if (COMPOSITE_EXTENSIONS[composite]) return COMPOSITE_EXTENSIONS[composite];
    }
    const last = segments[segments.length - 1];
    return EXTENSIONS[last] || null;
  }

  /** Which table entry describes this file name. */
  function keyFor(fileName) {
    const { base, segments } = splitName(fileName);
    if (!base) return "unknown";
    if (EXACT[base]) return EXACT[base];
    for (const [pattern, key] of PATTERNS) {
      if (pattern.test(base)) return key;
    }
    return keyForExtension(segments) || "unknown";
  }

  function specFor(key) {
    const entry = ICONS[key] || ICONS.unknown;
    return { icon: entry.icon, color: ensureVisible(entry.color) };
  }

  /**
   * Resolve a file name to its icon class and colour.
   * Always returns a usable pair: never an empty class, never a bad colour.
   */
  function resolve(fileName) {
    return specFor(keyFor(fileName));
  }

  /**
   * Resolve a folder. Folders keep one identity on purpose: a tree where every
   * directory has its own colour is harder to read, not easier.
   */
  function resolveFolder(folderName, isOpen = false) {
    const entry = isOpen ? FOLDER_ICONS.open : FOLDER_ICONS.closed;
    return { icon: entry.icon, color: ensureVisible(entry.color) };
  }

  /** Convenience for callers that only need the class string. */
  function iconFor(fileName) {
    return resolve(fileName).icon;
  }

  /** Convenience for callers that only need the colour. */
  function colorFor(fileName) {
    return resolve(fileName).color;
  }

  return Object.freeze({
    resolve,
    resolveFolder,
    iconFor,
    colorFor,
    keyFor,
    ensureVisible,
    luminance,
    DEFAULT_COLOR,
    FOLDER_COLOR,
    MIN_LUMINANCE,
    ICONS,
    EXACT,
    EXTENSIONS,
    COMPOSITE_EXTENSIONS,
  });
})();
