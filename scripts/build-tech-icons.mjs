/**
 * Generate the technology logo stylesheet used by the File Explorer.
 *
 * Flaticon ships real logos for about thirty technologies and nothing at all
 * for the rest: no Vue, no Rust, no Go, no C++, no C#, no Kotlin, no Ruby, no
 * Svelte, no Astro, no Markdown, no JSON, no NPM. Recolouring a generic
 * fi-rr-code-simple for those is exactly the problem this replaces.
 *
 * simple-icons is CC0 and carries the official brand path for every one of
 * them, so the missing logos are generated from it at build time instead of
 * being hand-copied into the repository. Each logo becomes a single-colour
 * mask: the SVG carries only the shape, and the stylesheet paints it with the
 * brand colour the resolver already knows. That keeps one colour source and
 * lets a logo follow the theme without a second copy of the artwork.
 *
 * Output: src/assets/tech-icons/ (dev) and assets/tech-icons/ (packaged).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as simpleIcons from "simple-icons";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destinations = [
  path.join(projectRoot, "src/assets/tech-icons"),
  path.join(projectRoot, "assets/tech-icons"),
];

/**
 * Logo key -> simple-icons export name.
 *
 * The key is what FileIconResolver refers to, so it stays stable even if the
 * upstream export is renamed. Only technologies Flaticon cannot draw belong
 * here; anything Flaticon already has keeps its font glyph.
 */
const LOGOS = {
  // Languages
  vue: "Vuedotjs",
  svelte: "Svelte",
  astro: "Astro",
  angular: "Angular",
  rust: "Rust",
  go: "Go",
  cpp: "Cplusplus",
  csharp: "Dotnet",
  kotlin: "Kotlin",
  ruby: "Ruby",
  lua: "Lua",
  dart: "Dart",
  flutter: "Flutter",
  scala: "Scala",
  elixir: "Elixir",
  erlang: "Erlang",
  clojure: "Clojure",
  groovy: "Apachegroovy",
  perl: "Perl",
  ocaml: "Ocaml",
  nim: "Nim",
  zig: "Zig",
  julia: "Julia",
  r: "R",
  fsharp: "Fsharp",
  crystal: "Crystal",
  d: "D",
  fortran: "Fortran",
  haxe: "Haxe",
  elm: "Elm",
  purescript: "Purescript",
  racket: "Racket",
  commonlisp: "Commonlisp",
  rescript: "Rescript",
  solidity: "Solidity",
  graphql: "Graphql",
  markdown: "Markdown",
  json: "Json",
  yaml: "Yaml",
  toml: "Toml",
  xml: "Xml",
  latex: "Latex",
  wasm: "Webassembly",
  assembly: "Assemblyscript",

  // Runtime and tooling
  node: "Nodedotjs",
  npm: "Npm",
  yarn: "Yarn",
  pnpm: "Pnpm",
  bun: "Bun",
  deno: "Deno",
  electron: "Electron",
  tauri: "Tauri",
  vite: "Vite",
  webpack: "Webpack",
  babel: "Babel",
  eslint: "Eslint",
  prettier: "Prettier",
  tailwind: "Tailwindcss",
  nextjs: "Nextdotjs",
  nuxt: "Nuxt",
  jquery: "Jquery",
  bootstrap: "Bootstrap",
  git: "Git",
  github: "Github",
  gitlab: "Gitlab",
  docker: "Docker",
  cmake: "Cmake",
  make: "Make",
  gradle: "Gradle",
  maven: "Apachemaven",
  terraform: "Terraform",

  // Data and storage
  sqlite: "Sqlite",
  mysql: "Mysql",
  postgresql: "Postgresql",
  mongodb: "Mongodb",
  redis: "Redis",

  // Design and platform
  figma: "Figma",
  blender: "Blender",
  unity: "Unity",
  linux: "Linux",
  apple: "Apple",

  // Testing and frameworks worth a real mark
  vitest: "Vitest",
  jest: "Jest",
  cypress: "Cypress",
  storybook: "Storybook",
  threejs: "Threedotjs",
  express: "Express",
  django: "Django",
  flask: "Flask",
  fastapi: "Fastapi",
  tensorflow: "Tensorflow",
  pytorch: "Pytorch",
  pandas: "Pandas",
  numpy: "Numpy",
  jupyter: "Jupyter",
  anaconda: "Anaconda",
  poetry: "Poetry",
  ruff: "Ruff",
  pytest: "Pytest",
  sphinx: "Sphinx",
  docusaurus: "Docusaurus",
  hugo: "Hugo",
  jekyll: "Jekyll",
  gatsby: "Gatsby",
  remix: "Remix",
  qwik: "Qwik",
  solid: "Solid",
  preact: "Preact",
  lit: "Lit",
  redux: "Redux",
  mobx: "Mobx",
  xstate: "Xstate",
  chartjs: "Chartdotjs",
  mapbox: "Mapbox",
  leaflet: "Leaflet",
  ffmpeg: "Ffmpeg",
  obsstudio: "Obsstudio",
  audacity: "Audacity",
  kubernetes: "Kubernetes",
  nginx: "Nginx",
  apache: "Apache",
  ansible: "Ansible",
  prometheus: "Prometheus",
  grafana: "Grafana",
  elasticsearch: "Elasticsearch",
  rabbitmq: "Rabbitmq",
  mariadb: "Mariadb",
  supabase: "Supabase",
  firebase: "Firebase",
  prisma: "Prisma",
  apollographql: "Apollographql",
  hasura: "Hasura",
  strapi: "Strapi",
  ghost: "Ghost",
  drupal: "Drupal",
  joomla: "Joomla",
  shopify: "Shopify",
  wordpress: "Wordpress",
  sketch: "Sketch",
  openjdk: "Openjdk",
  bash: "Gnubash",
};

function buildSvg(icon) {
  // viewBox is always 0 0 24 24 in simple-icons. No fill attribute: the shape
  // is used as an alpha mask, so the stylesheet decides the colour.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${icon.path}"/></svg>`;
}

const missing = [];
const written = [];

for (const [key, exportName] of Object.entries(LOGOS)) {
  const icon = simpleIcons[`si${exportName}`];
  if (!icon?.path) {
    missing.push(`${key} (si${exportName})`);
    continue;
  }
  const svg = buildSvg(icon);
  for (const directory of destinations) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${key}.svg`), svg);
  }
  written.push(key);
}

if (missing.length > 0) {
  throw new Error(
    `simple-icons is missing these logos, so the icon set would be incomplete:\n  ${missing.join("\n  ")}`,
  );
}

/**
 * Drop a stale logo whose key was removed from LOGOS, so the directory always
 * matches the table above.
 */
const expected = new Set(written.map((key) => `${key}.svg`));
for (const directory of destinations) {
  for (const file of fs.readdirSync(directory)) {
    if (file.endsWith(".svg") && !expected.has(file)) {
      fs.rmSync(path.join(directory, file));
    }
  }
}

/**
 * The stylesheet. Each rule only names the mask; the colour arrives from the
 * resolver through --file-icon-color, the same custom property the font icons
 * already use. One rule per logo keeps the file readable and lets a missing
 * logo fail loudly instead of rendering a blank box.
 */
const rules = written
  .sort()
  .map((key) => `.file-icon-tech-${key} { --file-icon-mask: url("./${key}.svg"); }`)
  .join("\n");

const css = `/*
 * Generated by scripts/build-tech-icons.mjs. Do not edit by hand.
 *
 * Technology logos that Flaticon does not carry, taken from simple-icons
 * (CC0-1.0, https://simpleicons.org). Each SVG is a single-colour shape used
 * as an alpha mask, so the brand colour comes from FileIconResolver and the
 * logo follows the theme without a second copy of the artwork.
 */
${rules}

/*
 * One class, because this rule has to reach every surface: the explorer adds
 * .file-icon to the element, but the search results and the quick panel do
 * not, so a two-class selector would leave their logos with no mask at all.
 */
.file-icon-tech {
  background-color: var(--file-icon-color, var(--text-secondary));
  -webkit-mask-image: var(--file-icon-mask);
  mask-image: var(--file-icon-mask);
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  /*
   * A masked element paints its own box, so it needs one. 1em matches the
   * font-size the surrounding .file-icon rule already sets, which keeps a
   * generated logo the same optical size as a font glyph next to it.
   */
  width: 1em;
  height: 1em;
  flex-shrink: 0;
}
`;

for (const directory of destinations) {
  fs.writeFileSync(path.join(directory, "tech-icons.css"), css);
}

console.log(
  `[tech-icons] ${written.length} logos written to ${destinations.length} directories`,
);
