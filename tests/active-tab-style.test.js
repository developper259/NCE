const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

test("active tabs cover the tab-bar divider with the editor surface", async () => {
  const [html, css] = await Promise.all([
    fs.readFile("src/html/index.html", "utf8"),
    fs.readFile("src/css/tabManager.css", "utf8"),
  ]);
  const tabBar = html.match(/<div class="file-manager ([^"]*)">/);
  const tabList = css.match(/\.file-manager \.files-ul\s*\{([^}]*)\}/s)?.[1] || "";
  const tab = css.match(/\.file-manager \.files-ul \.file-el\s*\{([^}]*)\}/s)?.[1] || "";
  const activeTab = css.match(/\.file-manager \.files-ul \.file-active\s*\{([^}]*)\}/s)?.[1] || "";

  assert.ok(tabBar, "tab bar shell should be present");
  assert.equal(tabBar[1].split(/\s+/).includes("box-bottom"), false);
  assert.match(tabList, /box-shadow:\s*inset 0 -1px 0 var\(--border-secondary\)/);
  assert.match(tab, /border-bottom:\s*1px solid var\(--border-secondary\)/);
  assert.match(activeTab, /background-color:\s*var\(--bg-secondary\)/);
  assert.match(activeTab, /border-bottom-color:\s*var\(--bg-secondary\)/);
  assert.match(activeTab, /z-index:\s*2/);
});

test("tab close glyph uses theme colors and stays legible in light theme", async () => {
  const [tabCss, vars] = await Promise.all([
    fs.readFile("src/css/tabManager.css", "utf8"),
    fs.readFile("src/css/var.css", "utf8"),
  ]);
  assert.match(
    tabCss,
    /\.file-manager \.file-el \.file-el-btn\.file-saved::before\s*\{[^}]*background-color:\s*var\(--tab-close-icon-color\)/s,
  );
  assert.match(
    tabCss,
    /mask:\s*url\("\.\.\/assets\/icons\/close\.svg"\) center \/ 16px 16px no-repeat/,
  );
  const dark = vars.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] || "";
  const light = vars.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] || "";
  assert.match(dark, /--tab-close-icon-color:\s*var\(--text-secondary\)/);
  assert.match(light, /--tab-close-icon-color:\s*#586575/);
});

test("settings navigation keeps the active category visible in light theme", async () => {
  const [settingsCss, vars] = await Promise.all([
    fs.readFile("src/css/settings.css", "utf8"),
    fs.readFile("src/css/var.css", "utf8"),
  ]);
  const active =
    settingsCss.match(/\.settings-nav-item\.active\s*\{([^}]*)\}/s)?.[1] || "";
  assert.match(active, /background:\s*var\(--settings-nav-active-bg\)/);
  const dark = vars.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] || "";
  const light = vars.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] || "";
  assert.match(dark, /--settings-nav-active-bg:\s*var\(--bg-active\)/);
  assert.match(dark, /--bg-active:\s*#25364b/);
  assert.match(light, /--settings-nav-active-bg:\s*#dce8f7/);
});

test("the unsaved dot occupies the close button slot, not a shifted one", async () => {
  const css = await fs.readFile("src/css/tabManager.css", "utf8");
  const button = css.match(/\.file-manager \.file-el \.file-el-btn\s*\{([^}]*)\}/s)?.[1] || "";
  const dot = css.match(/\.file-manager \.file-el \.file-unsaved\s*\{([^}]*)\}/s)?.[1] || "";
  const glyph =
    css.match(/\.file-manager \.file-el \.file-unsaved::before\s*\{([^}]*)\}/s)?.[1] || "";

  // The dot reuses the button box, so it lines up with the close icon and the
  // tab's right edge. A width here would shrink the box and pull the dot left.
  assert.doesNotMatch(dot, /(^|\s)width:/, "the dot must inherit the button width");
  assert.doesNotMatch(dot, /(^|\s)height:/, "the dot must inherit the button height");
  // `right` on a relatively positioned box offsets it out of its slot, which is
  // what pushed the dot over the file name.
  assert.doesNotMatch(dot, /(^|\s)right:\s*(?!auto)/, "the dot must not be offset");
  assert.match(button, /margin-left:\s*8px/);

  // The circle itself is drawn inside the box, centred like the close glyph.
  assert.match(glyph, /width:\s*9px/);
  assert.match(glyph, /height:\s*9px/);
  assert.match(glyph, /border-radius:\s*50%/);
  assert.match(glyph, /transform:\s*translate\(-50%,\s*-50%\)/);
  assert.match(glyph, /background-color:\s*var\(--unsaved-indicator\)/);
});