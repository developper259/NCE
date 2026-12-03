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
 * ## Two icon sources, one decision
 *
 * A technology icon is either a Flaticon font glyph or a generated brand logo,
 * and the choice is made here, not by the caller:
 *
 *   - Flaticon ships real logos for about thirty technologies (JavaScript,
 *     TypeScript, React, Python, HTML, CSS, Sass, PHP, Java, C, Swift, Node,
 *     Docker, GitHub, Haskell, MySQL, PostgreSQL, Figma, Sketch, Unity...).
 *     Those keep their font glyph.
 *   - Flaticon has nothing at all for Vue, Rust, Go, C++, C#, Kotlin, Ruby,
 *     Svelte, Astro, Markdown, JSON, NPM and roughly a hundred more. For those
 *     the logo is generated from simple-icons (CC0) by
 *     scripts/build-tech-icons.mjs and drawn as a mask painted with the brand
 *     colour below.
 *
 * A generic glyph recoloured to look like a language is exactly what this
 * replaces: a .vue file must show the Vue mark, not a recoloured code icon.
 * When no logo exists anywhere, the entry falls back to a semantic glyph, and
 * only then to the generic file icon.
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

  /**
   * Every entry names its icon with one of three prefixes:
   *   "fi ..."  a Flaticon font glyph
   *   "tech:"   a generated brand logo, resolved to a CSS class below
   * Anything else is a bug, and resolve() will surface it.
   */
  const ICONS = {
    // Languages with a real Flaticon logo
    javascript: { icon: "fi fi-brands-js", color: "#F7DF1E" },
    typescript: { icon: "fi fi-brands-typescript", color: "#3178C6" },
    react: { icon: "fi fi-rr-react", color: "#61DAFB" },
    python: { icon: "fi fi-brands-python", color: "#3776AB" },
    html: { icon: "fi fi-brands-html5", color: "#E34F26" },
    css: { icon: "fi fi-brands-css3", color: "#1572B6" },
    scss: { icon: "fi fi-brands-sass", color: "#CC6699" },
    php: { icon: "fi fi-brands-php", color: "#777BB4" },
    java: { icon: "fi fi-brands-java", color: "#ED8B00" },
    c: { icon: "fi fi-brands-c", color: "#A8B9CC" },
    swift: { icon: "fi fi-brands-swift", color: "#F05138" },
    haskell: { icon: "fi fi-brands-haskell", color: "#5D4F85" },
    node: { icon: "fi fi-brands-node-js", color: "#339933" },

    // Languages with a generated brand logo
    vue: { icon: "tech:vue", color: "#41B883" },
    svelte: { icon: "tech:svelte", color: "#FF3E00" },
    astro: { icon: "tech:astro", color: "#BC52EE" },
    angular: { icon: "tech:angular", color: "#DD0031" },
    rust: { icon: "tech:rust", color: "#DEA584" },
    go: { icon: "tech:go", color: "#00ADD8" },
    cpp: { icon: "tech:cpp", color: "#00599C" },
    csharp: { icon: "tech:csharp", color: "#9B4F96" },
    kotlin: { icon: "tech:kotlin", color: "#7F52FF" },
    ruby: { icon: "tech:ruby", color: "#CC342D" },
    lua: { icon: "tech:lua", color: "#000080" },
    dart: { icon: "tech:dart", color: "#0175C2" },
    flutter: { icon: "tech:flutter", color: "#02569B" },
    scala: { icon: "tech:scala", color: "#DC322F" },
    elixir: { icon: "tech:elixir", color: "#6E4A7E" },
    erlang: { icon: "tech:erlang", color: "#A90533" },
    clojure: { icon: "tech:clojure", color: "#5881D8" },
    groovy: { icon: "tech:groovy", color: "#4298B8" },
    perl: { icon: "tech:perl", color: "#39457E" },
    ocaml: { icon: "tech:ocaml", color: "#EC6813" },
    nim: { icon: "tech:nim", color: "#FFE953" },
    zig: { icon: "tech:zig", color: "#F7A41D" },
    julia: { icon: "tech:julia", color: "#9558B2" },
    r: { icon: "tech:r", color: "#276DC3" },
    fsharp: { icon: "tech:fsharp", color: "#378BBA" },
    crystal: { icon: "tech:crystal", color: "#000000" },
    d: { icon: "tech:d", color: "#B03931" },
    fortran: { icon: "tech:fortran", color: "#734F96" },
    haxe: { icon: "tech:haxe", color: "#DF7900" },
    elm: { icon: "tech:elm", color: "#1293D8" },
    purescript: { icon: "tech:purescript", color: "#14161A" },
    racket: { icon: "tech:racket", color: "#9F1D20" },
    commonlisp: { icon: "tech:commonlisp", color: "#000000" },
    rescript: { icon: "tech:rescript", color: "#E6484F" },
    solidity: { icon: "tech:solidity", color: "#363636" },
    graphql: { icon: "tech:graphql", color: "#E10098" },
    markdown: { icon: "tech:markdown", color: "#4B9BE5" },
    json: { icon: "tech:json", color: "#E5B94E" },
    yaml: { icon: "tech:yaml", color: "#CB171E" },
    toml: { icon: "tech:toml", color: "#9C4121" },
    xml: { icon: "tech:xml", color: "#E5B94E" },
    latex: { icon: "tech:latex", color: "#008080" },
    wasm: { icon: "tech:wasm", color: "#654FF0" },
    assembly: { icon: "tech:assembly", color: "#007ACC" },

    // Languages with neither, kept on a semantic glyph
    matlab: { icon: "fi fi-rr-file-chart-line", color: "#0076A8" },
    vb: { icon: "fi fi-rr-code-simple", color: "#945DB7" },
    objectivec: { icon: "fi fi-rr-code-simple", color: "#438EFF" },
    proto: { icon: "fi fi-rr-diagram-project", color: "#4285F4" },
    terraform: { icon: "tech:terraform", color: "#7B42BC" },
    shell: { icon: "tech:bash", color: "#4EAA25" },
    powershell: { icon: "fi fi-rr-terminal", color: "#5391FE" },
    batch: { icon: "fi fi-rr-terminal", color: "#C1F12E" },
    sql: { icon: "fi fi-rr-database", color: "#38BDF8" },

    // Tooling and project metadata
    npm: { icon: "tech:npm", color: "#CB3837" },
    yarn: { icon: "tech:yarn", color: "#2C8EBB" },
    pnpm: { icon: "tech:pnpm", color: "#F69220" },
    bun: { icon: "tech:bun", color: "#FBF0DF" },
    deno: { icon: "tech:deno", color: "#70FFAF" },
    electron: { icon: "tech:electron", color: "#47848F" },
    tauri: { icon: "tech:tauri", color: "#24C8DB" },
    vite: { icon: "tech:vite", color: "#9135FF" },
    webpack: { icon: "tech:webpack", color: "#8DD6F9" },
    babel: { icon: "tech:babel", color: "#F9DC3E" },
    eslint: { icon: "tech:eslint", color: "#4B32C3" },
    prettier: { icon: "tech:prettier", color: "#F7B93E" },
    tailwind: { icon: "tech:tailwind", color: "#06B6D4" },
    nextjs: { icon: "tech:nextjs", color: "#94A3B8" },
    nuxt: { icon: "tech:nuxt", color: "#00DC82" },
    jquery: { icon: "tech:jquery", color: "#0769AD" },
    bootstrap: { icon: "tech:bootstrap", color: "#7952B3" },
    docker: { icon: "fi fi-brands-docker", color: "#2496ED" },
    git: { icon: "tech:git", color: "#F05032" },
    github: { icon: "fi fi-brands-github", color: "#94A3B8" },
    gitlab: { icon: "tech:gitlab", color: "#FC6D26" },
    cmake: { icon: "tech:cmake", color: "#064F8C" },
    make: { icon: "tech:make", color: "#6D8086" },
    gradle: { icon: "tech:gradle", color: "#02303A" },
    maven: { icon: "tech:maven", color: "#C71A36" },
    cargo: { icon: "tech:rust", color: "#DEA584" },
    composer: { icon: "fi fi-rr-package", color: "#885630" },
    gem: { icon: "tech:ruby", color: "#CC342D" },
    nuget: { icon: "fi fi-rr-package", color: "#004880" },
    cocoapods: { icon: "tech:ruby", color: "#EE3322" },
    lock: { icon: "fi fi-rr-lock", color: "#94A3B8" },
    config: { icon: "fi fi-rr-gears", color: "#94A3B8" },
    env: { icon: "fi fi-rr-key", color: "#94A3B8" },

    // Testing and frameworks
    vitest: { icon: "tech:vitest", color: "#6E9F18" },
    jest: { icon: "tech:jest", color: "#C21325" },
    cypress: { icon: "tech:cypress", color: "#69D3A7" },
    storybook: { icon: "tech:storybook", color: "#FF4785" },
    threejs: { icon: "tech:threejs", color: "#94A3B8" },
    express: { icon: "tech:express", color: "#94A3B8" },
    django: { icon: "tech:django", color: "#092E20" },
    flask: { icon: "tech:flask", color: "#94A3B8" },
    fastapi: { icon: "tech:fastapi", color: "#009688" },
    tensorflow: { icon: "tech:tensorflow", color: "#FF6F00" },
    pytorch: { icon: "tech:pytorch", color: "#EE4C2C" },
    pandas: { icon: "tech:pandas", color: "#150458" },
    numpy: { icon: "tech:numpy", color: "#013243" },
    jupyter: { icon: "tech:jupyter", color: "#F37626" },
    anaconda: { icon: "tech:anaconda", color: "#44A833" },
    poetry: { icon: "tech:poetry", color: "#60A5FA" },
    ruff: { icon: "tech:ruff", color: "#D7FF64" },
    pytest: { icon: "tech:pytest", color: "#0A9EDC" },
    sphinx: { icon: "tech:sphinx", color: "#94A3B8" },
    docusaurus: { icon: "tech:docusaurus", color: "#3ECC5F" },
    hugo: { icon: "tech:hugo", color: "#FF4088" },
    jekyll: { icon: "tech:jekyll", color: "#CC0000" },
    gatsby: { icon: "tech:gatsby", color: "#663399" },
    remix: { icon: "tech:remix", color: "#94A3B8" },
    qwik: { icon: "tech:qwik", color: "#AC7EF4" },
    solid: { icon: "tech:solid", color: "#2C4F7C" },
    preact: { icon: "tech:preact", color: "#673AB8" },
    lit: { icon: "tech:lit", color: "#324FFF" },
    redux: { icon: "tech:redux", color: "#764ABC" },
    mobx: { icon: "tech:mobx", color: "#FF9955" },
    xstate: { icon: "tech:xstate", color: "#2C3E50" },
    chartjs: { icon: "tech:chartjs", color: "#FF6384" },
    mapbox: { icon: "tech:mapbox", color: "#94A3B8" },
    leaflet: { icon: "tech:leaflet", color: "#199900" },
    ffmpeg: { icon: "tech:ffmpeg", color: "#007808" },
    obsstudio: { icon: "tech:obsstudio", color: "#94A3B8" },
    audacity: { icon: "tech:audacity", color: "#0000CC" },
    kubernetes: { icon: "tech:kubernetes", color: "#326CE5" },
    nginx: { icon: "tech:nginx", color: "#009639" },
    apache: { icon: "tech:apache", color: "#D22128" },
    ansible: { icon: "tech:ansible", color: "#EE0000" },
    prometheus: { icon: "tech:prometheus", color: "#E6522C" },
    grafana: { icon: "tech:grafana", color: "#F46800" },
    elasticsearch: { icon: "tech:elasticsearch", color: "#005571" },
    rabbitmq: { icon: "tech:rabbitmq", color: "#FF6600" },
    mariadb: { icon: "tech:mariadb", color: "#003545" },
    supabase: { icon: "tech:supabase", color: "#3FCF8E" },
    firebase: { icon: "tech:firebase", color: "#FFCA28" },
    prisma: { icon: "tech:prisma", color: "#2D3748" },
    apollographql: { icon: "tech:apollographql", color: "#311C87" },
    hasura: { icon: "tech:hasura", color: "#1EB4D4" },
    strapi: { icon: "tech:strapi", color: "#4945FF" },
    ghost: { icon: "tech:ghost", color: "#94A3B8" },
    drupal: { icon: "tech:drupal", color: "#0678BE" },
    joomla: { icon: "tech:joomla", color: "#5091CD" },
    shopify: { icon: "tech:shopify", color: "#7AB55C" },
    wordpress: { icon: "tech:wordpress", color: "#21759B" },
    figma: { icon: "tech:figma", color: "#F24E1E" },
    sketch: { icon: "tech:sketch", color: "#F7B500" },
    blender: { icon: "tech:blender", color: "#E87D0D" },
    unity: { icon: "tech:unity", color: "#94A3B8" },
    linux: { icon: "tech:linux", color: "#FCC624" },
    apple: { icon: "tech:apple", color: "#94A3B8" },
    javaarchive: { icon: "fi fi-brands-java", color: "#ED8B00" },

    // Data and storage
    sqlite: { icon: "tech:sqlite", color: "#003B57" },
    mysql: { icon: "fi fi-brands-mysql", color: "#4479A1" },
    postgresql: { icon: "fi fi-brands-postgre", color: "#4169E1" },
    mongodb: { icon: "tech:mongodb", color: "#47A248" },
    redis: { icon: "tech:redis", color: "#FF4438" },
    database: { icon: "fi fi-rr-database", color: "#38BDF8" },

    // Documents
    document: { icon: "fi fi-rr-document", color: "#4B9BE5" },
    text: { icon: "fi fi-rr-text", color: "#4B9BE5" },
    pdf: { icon: "fi fi-rr-file-pdf", color: "#4B9BE5" },
    word: { icon: "fi fi-rr-file-word", color: "#4B9BE5" },
    excel: { icon: "fi fi-rr-file-excel", color: "#4B9BE5" },
    powerpoint: { icon: "fi fi-rr-file-powerpoint", color: "#4B9BE5" },
    readme: { icon: "tech:markdown", color: "#4B9BE5" },
    license: { icon: "fi fi-rr-license", color: "#94A3B8" },
    changelog: { icon: "fi fi-rr-file-chart-line", color: "#4B9BE5" },

    // Data
    data: { icon: "tech:json", color: "#E5B94E" },
    csv: { icon: "fi fi-rr-file-csv", color: "#E5B94E" },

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
    "deno.json": "deno",
    "deno.jsonc": "deno",
    "tsconfig.json": "typescript",
    "jsconfig.json": "typescript",
    ".babelrc": "babel",
    "babel.config.json": "babel",
    ".eslintrc": "eslint",
    "eslint.config.js": "eslint",
    "eslint.config.mjs": "eslint",
    "eslint.config.ts": "eslint",
    ".prettierrc": "prettier",
    "prettier.config.js": "prettier",
    ".editorconfig": "config",
    "vite.config.js": "vite",
    "vite.config.ts": "vite",
    "vite.config.mjs": "vite",
    "next.config.js": "nextjs",
    "next.config.ts": "nextjs",
    "next.config.mjs": "nextjs",
    "nuxt.config.js": "nuxt",
    "nuxt.config.ts": "nuxt",
    "webpack.config.js": "webpack",
    "webpack.config.ts": "webpack",
    "tailwind.config.js": "tailwind",
    "tailwind.config.ts": "tailwind",
    "postcss.config.js": "config",
    "postcss.config.mjs": "config",

    // Python
    "requirements.txt": "python",
    "pyproject.toml": "python",
    "setup.py": "python",
    "setup.cfg": "python",
    "pipfile": "python",
    "pipfile.lock": "python",
    "poetry.lock": "poetry",
    "uv.lock": "python",
    "tox.ini": "pytest",
    "pytest.ini": "pytest",
    "mypy.ini": "python",
    ".python-version": "python",
    "manage.py": "django",
    "wsgi.py": "python",
    "asgi.py": "python",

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
    ".gitlab-ci.yml": "gitlab",
    ".github": "github",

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
    "build.gradle": "gradle",
    "build.gradle.kts": "gradle",
    "settings.gradle": "gradle",
    "settings.gradle.kts": "gradle",
    "gradlew": "gradle",
    "pom.xml": "maven",
    "build.sbt": "scala",
    "mix.exs": "elixir",
    "rebar.config": "erlang",
    "dune-project": "ocaml",
    "project.clj": "clojure",
    "build.zig": "zig",
    "project.toml": "julia",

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
    [/^\.eslintrc(\..+)?$/, "eslint"],
    [/^\.prettierrc(\..+)?$/, "prettier"],
    [/^\.babelrc(\..+)?$/, "babel"],
    [/^eslint\.config\.[cm]?[jt]s$/, "eslint"],
    [/^prettier\.config\.[cm]?[jt]s$/, "prettier"],
    [/^postcss\.config\.[cm]?[jt]s$/, "config"],
    [/^tailwind\.config\.[cm]?[jt]s$/, "tailwind"],
    [/^vite\.config\.[cm]?[jt]s$/, "vite"],
    [/^next\.config\.[cm]?[jt]s$/, "nextjs"],
    [/^nuxt\.config\.[cm]?[jt]s$/, "nuxt"],
    [/^webpack\.config\.[cm]?[jt]s$/, "webpack"],
    [/^jest\.config\.[cm]?[jt]s$/, "jest"],
    [/^vitest\.config\.[cm]?[jt]s$/, "vitest"],
    [/^cypress\.config\.[cm]?[jt]s$/, "cypress"],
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
    "test.ts": "typescript",
    "spec.ts": "typescript",
    "test.js": "javascript",
    "spec.js": "javascript",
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
    less: "css",
    py: "python",
    pyw: "python",
    pyi: "python",
    pyx: "python",
    ipynb: "jupyter",
    rb: "ruby",
    rake: "ruby",
    gemspec: "ruby",
    php: "php",
    java: "java",
    jar: "javaarchive",
    war: "javaarchive",
    class: "javaarchive",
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
    sbt: "scala",
    ex: "elixir",
    exs: "elixir",
    erl: "erlang",
    hrl: "erlang",
    hs: "haskell",
    lhs: "haskell",
    clj: "clojure",
    cljs: "clojure",
    cljc: "clojure",
    edn: "clojure",
    groovy: "groovy",
    gradle: "gradle",
    pl: "perl",
    pm: "perl",
    m: "matlab",
    ml: "ocaml",
    mli: "ocaml",
    fs: "fsharp",
    fsx: "fsharp",
    fsi: "fsharp",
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
    sqlite: "sqlite",
    sqlite3: "sqlite",
    db: "sqlite",
    mdb: "sqlite",
    accdb: "sqlite",
    cr: "crystal",
    d: "d",
    f: "fortran",
    f90: "fortran",
    f95: "fortran",
    hx: "haxe",
    elm: "elm",
    purs: "purescript",
    rkt: "racket",
    lisp: "commonlisp",
    cl: "commonlisp",
    el: "commonlisp",
    res: "rescript",
    resi: "rescript",
    tex: "latex",
    sty: "latex",
    cls: "latex",
    bib: "latex",

    // Data and configuration
    json: "json",
    jsonc: "json",
    json5: "json",
    xml: "xml",
    xsd: "xml",
    xsl: "xml",
    xslt: "xml",
    yaml: "yaml",
    yml: "yaml",
    csv: "csv",
    tsv: "csv",
    toml: "toml",
    ini: "config",
    cfg: "config",
    conf: "config",
    properties: "config",
    lock: "lock",
    env: "env",

    // Documents
    md: "markdown",
    markdown: "markdown",
    mdx: "markdown",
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
    fig: "figma",
    sketch: "sketch",
    blend: "blender",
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

  /**
   * Turn an entry's icon reference into the classes and attributes a caller
   * needs. A font glyph is a class string on an <i>. A generated logo is a
   * class string plus the tech-icon class that paints the mask, and it must be
   * drawn on an element that can carry a background, so callers get a flag.
   */
  function specFor(key) {
    const entry = ICONS[key] || ICONS.unknown;
    const color = ensureVisible(entry.color);

    if (entry.icon.startsWith("tech:")) {
      const logo = entry.icon.slice("tech:".length);
      return {
        icon: `file-icon-tech file-icon-tech-${logo}`,
        color,
        logo: true,
      };
    }

    return { icon: entry.icon, color, logo: false };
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
    return { icon: entry.icon, color: ensureVisible(entry.color), logo: false };
  }

  /** Convenience for callers that only need the class string. */
  function iconFor(fileName) {
    return resolve(fileName).icon;
  }

  /** Convenience for callers that only need the colour. */
  function colorFor(fileName) {
    return resolve(fileName).color;
  }

  /** True when this file's icon is a generated logo rather than a glyph. */
  function isLogo(fileName) {
    return resolve(fileName).logo;
  }

  return Object.freeze({
    resolve,
    resolveFolder,
    iconFor,
    colorFor,
    isLogo,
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
