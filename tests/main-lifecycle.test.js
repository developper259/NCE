const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { loadMain } = require("./helpers/main-runtime");

function createWatcherHarness(platformOverride) {
  const nativeSources = [];
  const nativeOptions = [];
  const pollingWatchers = [];
  const warnings = [];
  const errors = [];

  class FakePollingWatcher extends EventEmitter {
    constructor(projectPath, foreground = true) {
      super();
      this.projectPath = projectPath;
      this.foreground = foreground;
      this.foregroundChanges = [];
      pollingWatchers.push(this);
    }
    setForeground(foreground) {
      if (this.foreground === foreground) return;
      this.foreground = foreground;
      this.foregroundChanges.push(foreground);
    }
    async close() {}
  }

  const globals = {
    console: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args),
    },
  };
  if (platformOverride) globals.process = { platform: platformOverride };

  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: {
      watch: (projectPath, options) => {
        const source = new EventEmitter();
        source.close = async () => {};
        nativeSources.push(source);
        nativeOptions.push({ projectPath, ...options });
        return source;
      },
    },
    "./WatcherPolling": { PollingWatcher: FakePollingWatcher },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, globals);

  const window = new EventEmitter();
  window.visible = true;
  window.minimized = false;
  window.focused = true;
  window.isVisible = () => window.visible;
  window.isMinimized = () => window.minimized;
  window.isFocused = () => window.focused;
  window.webContents = { send() {} };

  return {
    watcher: new Watcher(window),
    window,
    nativeSources,
    nativeOptions,
    pollingWatchers,
    warnings,
    errors,
  };
}

test("window chrome is integrated without forced fullscreen on every platform", () => {
  const { getWindowChromeConfig } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  });
  const mac = getWindowChromeConfig("darwin");
  const windows = getWindowChromeConfig("win32");
  const linux = getWindowChromeConfig("linux");
  assert.equal(mac.titleBarStyle, "hiddenInset");
  assert.equal(mac.trafficLightPosition.x, 14);
  assert.equal(mac.trafficLightPosition.y, 11);
  assert.equal(mac.titleBarOverlay, undefined);
  assert.equal(windows.titleBarStyle, "hidden");
  assert.equal(windows.titleBarOverlay.height, 35);
  assert.equal(linux.titleBarStyle, "hidden");
  assert.equal(linux.titleBarOverlay.height, 35);
  assert.equal("fullscreen" in windows, false);
});

test("window icons avoid decoding the oversized source logo", async () => {
  const { getWindowIconPath } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  });
  const root = path.join(__dirname, "..");
  const windows = getWindowIconPath(root, "win32");
  const linux = getWindowIconPath(root, "linux");
  assert.equal(windows, path.join(root, "assets/logo/NCE/dark-logo.ico"));
  assert.equal(linux, path.join(root, "assets/logo/NCE/dark-logo-512.png"));
  assert.equal(getWindowIconPath(root, "darwin"), null);

  const png = await fs.readFile(linux);
  assert.equal(png.toString("ascii", 1, 4), "PNG");
  assert.equal(png.readUInt32BE(16), 512, "Linux window icon width");
  assert.equal(png.readUInt32BE(20), 512, "Linux window icon height");
});

test("native titlebar controls share the workbench background palette", async () => {
  const css = await fs.readFile(
    path.join(__dirname, "..", "src/css/var.css"),
    "utf8",
  );
  const darkBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1];
  const lightBlock = css.match(
    /:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/,
  )?.[1];
  const backgroundColor = (block) =>
    block?.match(/--bg-workbench:\s*(#[0-9a-f]{6})/i)?.[1];
  const darkColor = backgroundColor(darkBlock);
  const lightColor = backgroundColor(lightBlock);
  assert.ok(darkColor);
  assert.ok(lightColor);

  const { getWindowChromeConfig } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  });
  const windows = getWindowChromeConfig("win32");
  const linux = getWindowChromeConfig("linux");
  assert.equal(windows.titleBarOverlay.color, darkColor);
  assert.equal(linux.titleBarOverlay.color, darkColor);

  const { ContextMenu } = loadMain("dist/ts/addon/ContextMenu.js", {
    electron: { nativeTheme: {} },
  });
  const overlays = [];
  const handlers = new Map();
  new ContextMenu(
    { setTitleBarOverlay: (options) => overlays.push(options) },
    { handle: (channel, handler) => handlers.set(channel, handler) },
  ).handleIPC();
  const setNativeSource = handlers.get("Theme:setNativeSource");
  assert.equal(typeof setNativeSource, "function");
  assert.equal(setNativeSource(null, "invalid", "light"), false);
  assert.equal(setNativeSource(null, "system", "light"), true);
  assert.equal(overlays.at(-1).color, lightColor);
  assert.equal(setNativeSource(null, "system", "dark"), true);
  assert.equal(overlays.at(-1).color, darkColor);
});

test("native overlay dims with the modal scrim and restores afterwards", () => {
  const { ContextMenu } = loadMain("dist/ts/addon/ContextMenu.js", {
    electron: { nativeTheme: {} },
  });
  const overlays = [];
  const handlers = new Map();
  new ContextMenu(
    { setTitleBarOverlay: (options) => overlays.push(options) },
    { handle: (channel, handler) => handlers.set(channel, handler) },
  ).handleIPC();
  const setNativeSource = handlers.get("Theme:setNativeSource");
  const setModalScrim = handlers.get("Theme:setModalScrim");
  assert.equal(typeof setModalScrim, "function");

  setNativeSource(null, "dark", "dark");
  const baseColor = overlays.at(-1).color;

  // A scrim owner dims the overlay; the OS-painted block must match the scrim.
  assert.equal(setModalScrim(null, "version-manager", true), true);
  const dimmedColor = overlays.at(-1).color;
  assert.notEqual(dimmedColor, baseColor);
  assert.ok(
    Number.parseInt(dimmedColor.slice(1), 16) <
      Number.parseInt(baseColor.slice(1), 16),
    "dimmed overlay is darker than the base overlay",
  );

  // A second owner must not clear the dimming owned by the first.
  assert.equal(setModalScrim(null, "performance-dashboard", true), true);
  assert.equal(overlays.at(-1).color, dimmedColor);
  assert.equal(setModalScrim(null, "version-manager", false), true);
  assert.equal(overlays.at(-1).color, dimmedColor);
  assert.equal(setModalScrim(null, "performance-dashboard", false), true);
  assert.equal(overlays.at(-1).color, baseColor);

  // A theme change while scrimmed keeps the dimmed variant.
  setModalScrim(null, "version-manager", true);
  setNativeSource(null, "light", "light");
  const dimmedLight = overlays.at(-1).color;
  assert.notEqual(dimmedLight, "#edf0f4");
  setModalScrim(null, "version-manager", false);
  assert.equal(overlays.at(-1).color, "#edf0f4");

  // Malformed calls are rejected instead of corrupting the overlay state.
  assert.equal(setModalScrim(null, "", true), false);
  assert.equal(setModalScrim(null, 42, true), false);
  assert.equal(overlays.at(-1).color, "#edf0f4");
});

/**
 * The OS paints the window controls itself, so the only way it can match the
 * renderer's scrim is if the dimmed overlay is the theme's --overlay-scrim
 * token composited over the overlay color. Comparing against that token is the
 * assertion that was missing: the old code dimmed every theme with one black
 * alpha, which looked right in Midnight and was visibly too dark in Light.
 */
test("the dimmed overlay matches each theme's own scrim token", () => {
  const css = readFileSync(
    path.join(__dirname, "..", "src", "css", "var.css"),
    "utf8",
  );
  const scrimFor = (theme) => {
    const selector = theme === "light" ? ':root[data-theme="light"] {' : ":root {";
    const start = css.indexOf(selector);
    assert.ok(start >= 0, `var.css declares ${theme} tokens`);
    const end = css.indexOf("}", start);
    const block = css.slice(start, end);
    const match = block.match(/--overlay-scrim:\s*rgba\(([^)]+)\)/);
    assert.ok(match, `var.css declares --overlay-scrim for ${theme}`);
    const [r, g, b, alpha] = match[1].split(",").map((part) => Number(part.trim()));
    return { channels: [r, g, b], alpha };
  };

  const { TITLEBAR_OVERLAY_THEME, TITLEBAR_OVERLAY_THEME_DIMMED } = loadMain(
    "dist/ts/manager/TitleBarTheme.js",
    {},
  );
  const composite = (hex, scrim) => {
    const value = Number.parseInt(hex.slice(1), 16);
    const base = [value >> 16, (value >> 8) & 0xff, value & 0xff];
    return `#${base
      .map((channel, index) =>
        Math.round(channel * (1 - scrim.alpha) + scrim.channels[index] * scrim.alpha)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  };

  for (const theme of ["dark", "light"]) {
    const scrim = scrimFor(theme);
    const base = TITLEBAR_OVERLAY_THEME[theme];
    const dimmed = TITLEBAR_OVERLAY_THEME_DIMMED[theme];
    assert.equal(
      dimmed.color,
      composite(base.color, scrim),
      `${theme}: the dimmed overlay color is the scrim composited over the titlebar`,
    );
    assert.equal(
      dimmed.symbolColor,
      composite(base.symbolColor, scrim),
      `${theme}: the dimmed symbol color follows the same scrim`,
    );
    assert.notEqual(dimmed.color, base.color, `${theme}: dimming changes the color`);
  }

  // The two themes must not collapse onto one value: that is exactly the bug.
  assert.notEqual(
    TITLEBAR_OVERLAY_THEME_DIMMED.light.color,
    TITLEBAR_OVERLAY_THEME_DIMMED.dark.color,
  );
  // Light keeps more of its brightness than dark, because its scrim is weaker.
  assert.ok(
    Number.parseInt(TITLEBAR_OVERLAY_THEME_DIMMED.light.color.slice(1), 16) >
      Number.parseInt(TITLEBAR_OVERLAY_THEME_DIMMED.dark.color.slice(1), 16),
    "the light theme's dimmed overlay stays lighter than the dark one",
  );
});

test("native application menu is kept only on macOS", () => {
  function exercise(platform) {
    const installed = [];
    class Menu {
      constructor() { this.items = []; }
      append(item) { this.items.push(item); }
      static setApplicationMenu(value) {
        installed.push(value);
      }
    }
    class MenuItem {
      constructor(options) {
        Object.assign(this, options);
      }
    }
    const { AppMenu } = loadMain(
      "dist/ts/addon/Menu.js",
      {
        electron: { Menu, MenuItem, dialog: {} },
      },
      { process: { platform } },
    );
    const menu = new AppMenu({ webContents: {} }, { app: {} });
    menu.activate();
    return installed;
  }
  const macMenu = exercise("darwin")[0];
  assert.notEqual(macMenu, null);
  const macLabels = macMenu.items.flatMap((item) =>
    [item.label, ...(item.submenu ?? []).map((child) => child.label)],
  );
  assert.equal(macLabels.includes("Reload Window"), true);
  assert.equal(macLabels.includes("Toggle Developer Tools"), false);
  assert.equal(exercise("win32")[0], null);
  assert.equal(exercise("linux")[0], null);
});

test("window commands reject DevTools while reload, fullscreen and About remain available", async () => {
  const scheduled = [];
  const { Window } = loadMain("dist/ts/Window.js", {
    electron: {},
    "./addon/FileManager": { FileManager: class {} },
    "./addon/Watcher": { Watcher: class {} },
    "./addon/Menu": { AppMenu: class {} },
    "./addon/ContextMenu": { ContextMenu: class {} },
    "./addon/WorkspaceSearch": { WorkspaceSearch: class {} },
    "./App": { App: class {} },
  }, {
    setTimeout: (callback, delay) => {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
  });
  let fullscreen = false;
  let aboutCalls = 0;
  let reloadCalls = 0;
  const win = new Window({});
  win.window = {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: (value) => { fullscreen = value; },
    webContents: {
      isDestroyed: () => false,
      reload: () => { reloadCalls++; },
    },
  };
  win.appMenu = { showAbout: async () => { aboutCalls++; } };

  assert.equal(await win.executeWindowCommand("view.devtools"), false);
  assert.equal(await win.executeWindowCommand("view.fullscreen"), true);
  assert.equal(fullscreen, true);
  assert.equal(await win.executeWindowCommand("view.reload"), true);
  assert.equal(reloadCalls, 0, "reload starts after the IPC command can return");
  assert.equal(win.rendererReady, false);
  assert.equal(win.reloadPending, true);
  assert.equal(await win.executeWindowCommand("view.reload"), false);
  assert.equal(scheduled.length, 1, "concurrent reload requests are ignored");
  assert.equal(scheduled[0].delay, 50);
  scheduled[0].callback();
  assert.equal(reloadCalls, 1);
  assert.equal(await win.executeWindowCommand("help.about"), true);
  assert.equal(aboutCalls, 1);
});

test("native macOS File menu exposes an IPC-backed Auto Save checkbox", () => {
  const sent = [];
  class Menu {
    constructor() { this.items = []; }
    append(item) { this.items.push(item); }
    getMenuItemById(id) {
      for (const top of this.items) {
        const match = top.submenu?.find?.((item) => item.id === id);
        if (match) return match;
      }
      return null;
    }
    static setApplicationMenu() {}
  }
  class MenuItem { constructor(options) { Object.assign(this, options); } }
  const { AppMenu } = loadMain("dist/ts/addon/Menu.js", {
    electron: { Menu, MenuItem, dialog: {} },
  }, { process: { platform: "darwin" } });
  const menu = new AppMenu(
    { webContents: { send: (...args) => sent.push(args) } },
    { app: { settings: { get: () => true } } },
  );
  assert.equal(menu.autoSaveItem.type, "checkbox");
  assert.equal(menu.autoSaveItem.checked, true);
  menu.setAutoSaveState(false);
  assert.equal(menu.autoSaveItem.checked, false);
  menu.autoSaveItem.click();
  assert.deepEqual(sent, [["auto-save-toggle-requested"]]);
});

for (const mode of [
  "not-ready",
  "destroyed",
  "timeout",
  "approve",
  "cancel",
]) {
  test(`main quit handshake: ${mode}`, async () => {
    let timer,
      closed = 0,
      sent = [],
      nativeDialogs = 0;
    const { Window } = loadMain(
      "dist/ts/Window.js",
      {
        electron: {
          dialog: {
            showMessageBox: async () => { nativeDialogs++; return { response: 0 }; },
          },
        },
      },
      {
        setTimeout: (cb) => {
          timer = cb;
          return 1;
        },
        clearTimeout() {},
      },
    );
    const win = new Window({});
    win.rendererReady = mode !== "not-ready";
    win.window = {
      isDestroyed: () => false,
      close: () => closed++,
      webContents: {
        isDestroyed: () => mode === "destroyed",
        send: (...args) => sent.push(args),
      },
    };
    const request = win.requestQuit();
    if (mode === "not-ready") {
      assert.equal(await request, true);
      assert.equal(closed, 1, "startup close does not wait for renderer state restoration");
      assert.equal(sent.length, 0, "startup close skips the renderer save handshake");
      assert.equal(win.preserveSessionOnClose, true, "the persisted session is kept for the next launch");
      return;
    }
    if (mode === "destroyed") {
      assert.equal(await request, true);
      assert.equal(closed, 1);
      assert.equal(sent.length, 0);
      return;
    }
    assert.equal(await win.requestQuit(), false);
    assert.equal(sent.length, 1);
    const requestId = sent[0][1].requestId;
    if (mode === "timeout") {
      timer();
      await new Promise((r) => setImmediate(r));
      assert.equal(closed, 0, "an unresponsive renderer leaves its window open");
      assert.equal(await request, false);
      assert.equal(win.quitState, "failed");
      assert.equal(nativeDialogs, 0, "close timeout does not open a blocking native dialog");
      assert.equal(win.approveQuit(false, requestId), false, "a late renderer response cannot close the timed-out window");
    } else if (mode === "approve") {
      win.approveQuit(false, requestId);
      assert.equal(await request, true);
      assert.equal(closed, 1);
    } else {
      win.cancelQuitRequest(requestId);
      assert.equal(await request, false);
      assert.equal(win.quitState, "idle");
    }
  });
}

test("application quit skips the renderer handshake while startup restoration is incomplete", async () => {
  let closed = 0;
  const sent = [];
  const { Window } = loadMain("dist/ts/Window.js", { electron: { dialog: {} } });
  const win = new Window({});
  win.rendererReady = false;
  win.window = {
    isDestroyed: () => false,
    close: () => { closed++; },
    webContents: { isDestroyed: () => false, send: (...args) => sent.push(args) },
  };

  assert.equal(await win.prepareForApplicationQuit(), true);
  assert.equal(win.quitState, "prepared");
  assert.equal(win.preserveSessionOnClose, true);
  assert.equal(sent.length, 0, "the still-restoring renderer receives no save request");
  assert.equal(await win.commitPreparedClose(), true);
  assert.equal(win.canCloseCommittedWindow(), true);
  assert.equal(win.closeCommittedWindow(), true);
  assert.equal(closed, 1);
});

test("a cancelled startup close restores the normal session-removal policy", async () => {
  const { Window } = loadMain("dist/ts/Window.js", { electron: { dialog: {} } });
  const win = new Window({});
  win.rendererReady = false;
  win.window = {
    isDestroyed: () => false,
    close: () => {},
    webContents: { isDestroyed: () => false, send: () => {} },
  };

  assert.equal(await win.prepareForApplicationQuit(), true);
  assert.equal(win.preserveSessionOnClose, true);
  assert.equal(await win.cancelPreparedClose(), true);
  assert.equal(win.preserveSessionOnClose, false);
  assert.equal(win.quitState, "idle");
});

test("prepared close timeout fails without destroying a healthy renderer and can restore recovery", async () => {
  let timer;
  let closed = 0;
  const sent = [];
  const { Window } = loadMain("dist/ts/Window.js", {}, {
    setTimeout: (callback) => { timer = callback; return 1; },
    clearTimeout() {},
  });
  const win = new Window({});
  win.rendererReady = true;
  win.quitState = "prepared";
  win.window = {
    isDestroyed: () => false,
    close: () => { closed++; },
    webContents: { isDestroyed: () => false, send: (...args) => sent.push(args) },
  };
  const commit = win.commitPreparedClose();
  const commitId = sent[0][1].requestId;
  timer();
  assert.equal(await commit, false);
  assert.equal(closed, 0);
  assert.equal(win.quitState, "failed");
  assert.equal(win.approveQuit(false, commitId, true), false, "late commit acknowledgments are ignored");

  const rollback = win.cancelPreparedClose();
  const rollbackId = sent[1][1].requestId;
  assert.equal(win.approveQuit(false, rollbackId, false, true), true);
  assert.equal(await rollback, true);
  assert.equal(win.quitState, "idle");
  assert.equal(closed, 0);
});

test("application Quit prepares all windows before stopping shared NSH", async () => {
  const app = new EventEmitter();
  app.getPath = () => "/tmp/nce-main-lifecycle";
  app.getVersion = () => "test";
  app.requestSingleInstanceLock = () => true;
  let stopped = 0, quits = 0, prepared = 0, committed = 0, resolvePrepare;
  app.quit = () => {
    quits++;
    app.emit("before-quit", { preventDefault() {} });
  };
  class FakeWindowManager {
    constructor() {
      this.windows = [{
        prepareForApplicationQuit() {
          prepared++;
          return new Promise((resolve) => { resolvePrepare = resolve; });
        },
        cancelPreparedClose() {},
        commitPreparedClose() { committed++; return Promise.resolve(true); },
        waitForDisposal() { return Promise.resolve(); },
        canCloseCommittedWindow() { return true; },
        closeCommittedWindow() {},
      }];
    }
    getAllWindows() { return this.windows; }
    getFocusedWindow() { return this.windows[0] || null; }
    dispose() {}
    updateWindowState() {}
    createEmptyWindow() {}
  }
  class FakeSessionStore { async initialize() { return []; } async flush() { return true; } }
  class FakeManager { async initialize() {} async flush() { return true; } dispose() {} }
  class FakeIpcRouter { dispose() {} forWindow() { return { handle() {} }; } }
  const { App } = loadMain("dist/ts/App.js", {
    electron: { app, BrowserWindow: { getFocusedWindow: () => null }, dialog: {} },
    "./Window": { Window: class {} },
    "nsh/server": {
      NSHServer: class {
        getPort() {
          return 1;
        }
        async stop() {
          stopped++;
        }
      },
    },
    "./manager/IpcRouter": { IpcRouter: FakeIpcRouter },
    "./manager/WindowManager": { WindowManager: FakeWindowManager },
    "./manager/WindowSessionStore": { WindowSessionStore: FakeSessionStore },
    "./manager/SettingsManager": { SettingsManager: FakeManager },
    "./manager/RecentFoldersManager": { RecentFoldersManager: FakeManager },
    "./manager/AgentConversationStore": { AgentConversationStore: FakeManager },
    "./manager/VersionManager": { VersionManager: FakeManager },
  });
  const nce = new App();
  let prevented = false;
  app.emit("before-quit", { preventDefault() { prevented = true; } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.equal(prepared, 1);
  assert.equal(committed, 0);
  assert.equal(stopped, 0);
  resolvePrepare(true);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(committed, 1);
  assert.equal(stopped, 1);
  assert.equal(quits, 1);
  assert.equal(nce.isQuitting, true);
});

test("global Quit waits for every commit acknowledgment before closing any window", async () => {
  const app = new EventEmitter();
  app.getPath = () => "/tmp/nce-global-quit-rollback";
  app.getVersion = () => "test";
  app.requestSingleInstanceLock = () => true;
  app.quit = () => {};
  let commitCount = 0;
  let closedCount = 0;
  let rollbackCount = 0;
  let stopped = 0;
  const makeWindow = () => ({
    preserveSessionOnClose: false,
    async prepareForApplicationQuit() { return true; },
    async commitPreparedClose() { commitCount++; return commitCount === 1; },
    async cancelPreparedClose() { rollbackCount++; return true; },
    canCloseCommittedWindow() { return true; },
    closeCommittedWindow() { closedCount++; },
    async waitForDisposal() {},
  });
  const windows = [makeWindow(), makeWindow()];
  class FakeWindowManager {
    getAllWindows() { return windows; }
    getFocusedWindow() { return null; }
    updateWindowState() {}
    dispose() {}
    createEmptyWindow() {}
  }
  class FakeSessionStore { async initialize() { return []; } async flush() { return true; } }
  class FakeManager { async initialize() {} async flush() { return true; } dispose() {} }
  class FakeIpcRouter { dispose() {} forWindow() { return { handle() {} }; } }
  const { App } = loadMain("dist/ts/App.js", {
    electron: { app, BrowserWindow: { getFocusedWindow: () => null }, dialog: {} },
    "./Window": { Window: class {} },
    "nsh/server": { NSHServer: class { getPort() { return 1; } async stop() { stopped++; } } },
    "./manager/IpcRouter": { IpcRouter: FakeIpcRouter },
    "./manager/WindowManager": { WindowManager: FakeWindowManager },
    "./manager/WindowSessionStore": { WindowSessionStore: FakeSessionStore },
    "./manager/SettingsManager": { SettingsManager: FakeManager },
    "./manager/RecentFoldersManager": { RecentFoldersManager: FakeManager },
    "./manager/AgentConversationStore": { AgentConversationStore: FakeManager },
    "./manager/VersionManager": { VersionManager: FakeManager },
  });
  const runtime = new App();
  assert.equal(await runtime.requestQuitAll(), false);
  assert.equal(commitCount, 2);
  assert.equal(rollbackCount, 2);
  assert.equal(closedCount, 0);
  assert.equal(stopped, 0);
  assert.equal(runtime.isQuitting, false);
});

test("closing the last macOS window does not turn Close Window into app Quit", async () => {
  const app = new EventEmitter();
  app.getPath = () => "/tmp/nce-macos-window-close";
  app.getVersion = () => "test";
  app.requestSingleInstanceLock = () => true;
  let quitRequests = 0;
  class FakeWindowManager {
    getAllWindows() { return []; }
    getFocusedWindow() { return null; }
    createEmptyWindow() {}
    dispose() {}
  }
  class FakeManager { async initialize() {} dispose() {} }
  class FakeIpcRouter { dispose() {} }
  class FakeSessionStore { async initialize() { return []; } }
  const { App } = loadMain("dist/ts/App.js", {
    electron: { app, BrowserWindow: { getFocusedWindow: () => null }, dialog: {} },
    "./Window": { Window: class {} },
    "nsh/server": { NSHServer: class {} },
    "./manager/IpcRouter": { IpcRouter: FakeIpcRouter },
    "./manager/WindowManager": { WindowManager: FakeWindowManager },
    "./manager/WindowSessionStore": { WindowSessionStore: FakeSessionStore },
    "./manager/SettingsManager": { SettingsManager: FakeManager },
    "./manager/RecentFoldersManager": { RecentFoldersManager: FakeManager },
    "./manager/AgentConversationStore": { AgentConversationStore: FakeManager },
    "./manager/VersionManager": { VersionManager: FakeManager },
  }, { process: { platform: "darwin" } });
  const nce = new App();
  nce.requestQuitAll = () => { quitRequests++; return Promise.resolve(true); };

  app.emit("window-all-closed");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quitRequests, 0);
});

test("main runtime exposes the host process to watcher platform selection", async () => {
  const runtime = createWatcherHarness();
  await runtime.watcher.startWatching("/temporary");

  if (process.platform === "darwin") {
    assert.equal(runtime.pollingWatchers.length, 1);
    assert.equal(runtime.nativeSources.length, 0);
  } else {
    assert.equal(runtime.pollingWatchers.length, 0);
    assert.equal(runtime.nativeSources.length, 1);
    assert.equal(runtime.nativeOptions[0].usePolling, false);
  }

  await runtime.watcher.stopWatching();
});

for (const [platform, expectedMode] of [
  ["darwin", "polling"],
  ["linux", "native"],
  ["win32", "native"],
]) {
  test(`watcher selects ${expectedMode} mode on ${platform}`, async () => {
    const runtime = createWatcherHarness(platform);
    await runtime.watcher.startWatching("/temporary");

    if (expectedMode === "polling") {
      assert.equal(runtime.pollingWatchers.length, 1);
      assert.equal(runtime.nativeSources.length, 0);
    } else {
      assert.equal(runtime.pollingWatchers.length, 0);
      assert.equal(runtime.nativeSources.length, 1);
      assert.equal(runtime.nativeOptions[0].usePolling, false);
    }

    await runtime.watcher.stopWatching();
  });
}

test("macOS polling follows window foreground state and detaches from a replaced window", async () => {
  const runtime = createWatcherHarness("darwin");
  await runtime.watcher.startWatching("/temporary");
  const polling = runtime.pollingWatchers[0];
  assert.equal(polling.foreground, true);

  runtime.window.focused = false;
  runtime.window.emit("blur");
  assert.deepEqual(polling.foregroundChanges, [false]);

  runtime.window.focused = true;
  runtime.window.emit("focus");
  assert.deepEqual(polling.foregroundChanges, [false, true]);

  const previousWindow = runtime.window;
  const replacement = new EventEmitter();
  replacement.visible = true;
  replacement.minimized = false;
  replacement.focused = true;
  replacement.isVisible = () => replacement.visible;
  replacement.isMinimized = () => replacement.minimized;
  replacement.isFocused = () => replacement.focused;
  replacement.webContents = { send() {} };
  runtime.watcher.setWindow(replacement);

  previousWindow.focused = false;
  previousWindow.emit("blur");
  assert.deepEqual(polling.foregroundChanges, [false, true]);
  replacement.minimized = true;
  replacement.emit("minimize");
  assert.deepEqual(polling.foregroundChanges, [false, true, false]);
  replacement.minimized = false;
  replacement.emit("restore");
  assert.deepEqual(polling.foregroundChanges, [false, true, false, true]);
  await runtime.watcher.stopWatching();
});

for (const code of ["UNKNOWN", "EPERM", "EBUSY", "EMFILE", "ENFILE", "ENOSPC"]) {
  test(`watcher falls back to polling for recoverable native error ${code}`, async () => {
    const runtime = createWatcherHarness("linux");
    await runtime.watcher.startWatching("/temporary");
    runtime.nativeSources[0].emit("error", { code });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(runtime.nativeSources.length, 1);
    assert.equal(runtime.pollingWatchers.length, 1);
    assert.equal(runtime.watcher.usePolling, true);
    assert.equal(runtime.warnings.length, 1);
    assert.deepEqual(runtime.errors, []);

    await runtime.watcher.stopWatching();
  });
}

test("watcher batches events, matches one committed own save and cleans up timers", async () => {
  const source = new EventEmitter();
  let closed = 0;
  source.close = async () => closed++;
  let timer,
    cancelled = 0;
  const sent = [],
    invalidated = [];
  const indexedEvents = [],
    stoppedRoots = [];
  const { Watcher } = loadMain(
    "dist/ts/addon/Watcher.js",
    {
      electron: {},
      chokidar: { watch: () => source },
      "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
      "node:fs": { statSync: () => ({ dev: 1, ino: 2, size: 3, mtimeMs: 4 }) },
    },
    {
      process: { platform: "linux" },
      setTimeout: (fn, delay) => {
        assert.ok(delay === 150 || delay === 5000);
        if (delay === 150) timer = fn;
        return 1;
      },
      clearTimeout: () => cancelled++,
    },
  );
  const watcher = new Watcher({
    webContents: { send: (...args) => sent.push(args) },
  });
  watcher.onChange = (p) => invalidated.push(p);
  watcher.onWorkspaceEvent = (...args) => indexedEvents.push(args);
  watcher.onWatcherStop = (rootPath) => stoppedRoots.push(rootPath);
  await watcher.startWatching("/temporary");
  source.emit("all", "add", "/temporary/a");
  source.emit("all", "change", "/temporary/a");
  source.emit("all", "unlink", "/temporary/b");
  const token = watcher.beginOwnWrite("/temporary/saved");
  watcher.commitOwnWrite("/temporary/saved", token);
  source.emit("all", "change", "/temporary/saved");
  timer();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].length, 2);
  assert.equal(invalidated.length, 4);
  assert.equal(indexedEvents.length, 3);
  assert.equal(indexedEvents.every(([, , rootPath]) => rootPath === "/temporary"), true);
  source.emit("all", "change", "/temporary/saved");
  timer();
  assert.equal(sent.length, 2);
  assert.equal(indexedEvents.length, 4);
  await watcher.stopWatching();
  assert.deepEqual(stoppedRoots, ["/temporary"]);
  assert.equal(closed, 1);
  assert.equal(watcher.isWatching(), false);
  assert.ok(cancelled);
});

test("watcher ignore rules exclude NCE state and save temps while preserving workspace dotfiles", () => {
  const { isWatcherPathIgnored } = require("../dist/ts/addon/WatcherIgnore.js");
  for (const directory of ["node_modules", "dist", "build", "out", "coverage", ".next", ".cache", ".turbo", "release", ".git", ".svn", ".hg"])
    assert.equal(isWatcherPathIgnored(path.join("workspace", directory, "file.js")), true, directory);
  assert.equal(isWatcherPathIgnored(path.join("workspace", "broken.asar")), true);
  assert.equal(isWatcherPathIgnored(path.join("workspace", ".nce", "workspace.json.123.456.tmp")), true);
  assert.equal(isWatcherPathIgnored(path.join("workspace", ".main.py.nce-123-a1b2c3d4e5f60708.tmp")), true);
  assert.equal(isWatcherPathIgnored(path.join("workspace", ".env")), false);
  assert.equal(isWatcherPathIgnored(path.join("workspace", ".vscode", "settings.json")), false);
  assert.equal(isWatcherPathIgnored(path.join("workspace", "normal.js")), false);
});

test("failed, expired, and concurrent own writes cannot hide a later external change", () => {
  let signature = { dev: 1, ino: 1, size: 10, mtimeMs: 10 };
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {}, chokidar: {},
    "node:fs": { statSync: () => signature },
    "node:fs/promises": {},
  });
  const watcher = new Watcher({ webContents: { send() {} } });
  const failed = watcher.beginOwnWrite("/file");
  watcher.cancelOwnWrite("/file", failed);
  assert.equal(watcher.consumeOwnWrite("/file"), false);

  const expired = watcher.beginOwnWrite("/file");
  watcher.commitOwnWrite("/file", expired);
  watcher.ownWrites.get(path.normalize("/file"))[0].expiresAt = 0;
  assert.equal(watcher.consumeOwnWrite("/file"), false);

  const first = watcher.beginOwnWrite("/file");
  watcher.commitOwnWrite("/file", first);
  signature = { ...signature, size: 20, mtimeMs: 20 };
  const second = watcher.beginOwnWrite("/file");
  watcher.commitOwnWrite("/file", second);
  assert.equal(watcher.consumeOwnWrite("/file"), true);
  signature = { ...signature, size: 21, mtimeMs: 21 };
  assert.equal(watcher.consumeOwnWrite("/file"), false);
});

test("watcher stops and reports a deleted workspace root exactly once", async () => {
  const source = new EventEmitter();
  let closed = 0;
  source.close = async () => closed++;
  const sent = [];
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: () => source },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" } });
  const watcher = new Watcher({
    webContents: { send: (...args) => sent.push(args) },
  });
  await watcher.startWatching("/temporary");
  source.emit("all", "unlinkDir", "/temporary");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.equal(watcher.isWatching(), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1][0].event, "root-deleted");
  await watcher.startWatching("/new-workspace");
  assert.equal(watcher.isWatching(), true);
  assert.equal(watcher.getWatchedPath(), "/new-workspace");
  await watcher.stopWatching();
  assert.equal(closed, 2);
});

test("workspace watcher transitions roll back startup failures and serialize rapid switches", async () => {
  const handlers = new Map();
  const sources = [];
  let slowStatStarted;
  let releaseSlowStat;
  const slowStarted = new Promise((resolve) => { slowStatStarted = resolve; });
  const slowStat = new Promise((resolve) => { releaseSlowStat = resolve; });
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: (root) => {
      const source = new EventEmitter();
      source.root = root;
      source.close = async () => {};
      sources.push(source);
      return source;
    } },
    "node:fs/promises": { stat: async (workspace) => {
      if (workspace === "/workspace-fail") throw Object.assign(new Error("unavailable"), { code: "ENOENT" });
      if (workspace === "/workspace-2") {
        slowStatStarted();
        return slowStat;
      }
      return { isDirectory: () => true };
    } },
  }, { process: { platform: "linux" } });

  const owners = new Map();
  const pending = new Map();
  let current = null;
  let version = 0;
  const ipc = { handle: (channel, callback) => handlers.set(channel, callback) };
  const watcher = new Watcher({ webContents: { send() {} } }, ipc, {
    reserveWorkspace: async (workspace) => {
      const owner = owners.get(workspace);
      if (owner && owner !== "window-a") return { success: false, existingWindowId: owner };
      const token = ++version;
      owners.set(workspace, "window-a");
      pending.set("window-a", { workspace, token });
      return { success: true, path: workspace, token };
    },
    commitWorkspace: (workspace, previous, token) => {
      const reservation = pending.get("window-a");
      if (!reservation || reservation.workspace !== workspace || reservation.token !== token) return false;
      current = workspace;
      pending.delete("window-a");
      if (previous && previous !== workspace) owners.delete(previous);
      return true;
    },
    releaseWorkspace: (workspace, _updateWindow, token) => {
      const reservation = pending.get("window-a");
      if (token !== undefined && (!reservation || reservation.token !== token)) return;
      owners.delete(workspace);
      if (reservation?.workspace === workspace) pending.delete("window-a");
      if (current === workspace) current = null;
    },
  });
  watcher.handleIPC();
  const start = handlers.get("Watcher:startWatching");
  await start({}, "/workspace-1");
  assert.equal(current, "/workspace-1");
  await assert.rejects(start({}, "/workspace-fail"));
  assert.equal(watcher.getWatchedPath(), "/workspace-1", "a failed transition restores the prior watcher");
  assert.equal(current, "/workspace-1");
  assert.deepEqual([...owners.keys()], ["/workspace-1"]);

  const second = start({}, "/workspace-2");
  await slowStarted;
  const third = start({}, "/workspace-3");
  releaseSlowStat({ isDirectory: () => true });
  await Promise.all([second, third]);
  assert.equal(watcher.getWatchedPath(), "/workspace-3");
  assert.equal(current, "/workspace-3");
  assert.deepEqual([...owners.keys()], ["/workspace-3"]);
  await handlers.get("Watcher:stopWatching")({});
  assert.equal(owners.size, 0);
  assert.equal(sources.length, 4, "failed startup does not leave an extra watcher alive");
});

test("watcher close failures retain the live watcher and its workspace ownership", async () => {
  const handlers = new Map();
  const source = new EventEmitter();
  let closeAttempts = 0;
  source.close = async () => {
    closeAttempts++;
    if (closeAttempts === 1) throw new Error("watcher close failed");
  };
  const released = [];
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: () => source },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" } });
  const watcher = new Watcher({ webContents: { send() {} } }, {
    handle: (channel, callback) => handlers.set(channel, callback),
  }, {
    reserveWorkspace: async (workspace) => ({ success: true, path: workspace, token: 1 }),
    commitWorkspace: () => true,
    releaseWorkspace: (...args) => released.push(args),
  });
  watcher.handleIPC();
  await handlers.get("Watcher:startWatching")({}, "/workspace-a");
  await assert.rejects(handlers.get("Watcher:stopWatching")({}));
  assert.equal(watcher.isWatching(), true);
  assert.equal(watcher.getWatchedPath(), "/workspace-a");
  assert.equal(released.length, 0, "ownership stays held while the watcher remains active");
  await handlers.get("Watcher:stopWatching")({});
  assert.equal(watcher.isWatching(), false);
  assert.equal(released.length, 1);
});

test("watcher falls back once for recoverable native errors and stays native for a new workspace", async () => {
  const sources = [];
  const options = [];
  const warnings = [];
  const errors = [];
  class FakePollingWatcher extends EventEmitter {
    constructor() { super(); sources.push(this); options.push({ usePolling: true }); }
    async close() {}
  }
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: (_path, config) => {
      const source = new EventEmitter();
      source.close = async () => {};
      sources.push(source);
      options.push(config);
      return source;
    } },
    "./WatcherPolling": { PollingWatcher: FakePollingWatcher },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" }, console: { warn: (...args) => warnings.push(args), error: (...args) => errors.push(args) } });
  const watcher = new Watcher({ webContents: { send() {} } });
  const changed = [];
  watcher.onChange = (filePath) => changed.push(filePath);

  await watcher.startWatching("/temporary");
  assert.equal(options[0].usePolling, false);
  sources[0].emit("error", { code: "UNKNOWN" });
  sources[0].emit("error", { code: "EPERM" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sources.length, 2);
  assert.equal(options[1].usePolling, true);
  assert.equal(warnings.length, 1);
  for (let index = 0; index < 3; index++) {
    sources[1].emit("error", new Error("Invalid package C:\\temporary\\foo.asar"));
  }
  sources[1].emit("all", "change", "/temporary/normal.js");
  assert.deepEqual(changed, ["/temporary/normal.js"]);
  assert.equal(warnings.length, 2);
  sources[1].emit("error", { code: "EBUSY" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sources.length, 2);

  sources[1].emit("error", { code: "EIO" });
  assert.equal(errors.length, 1);
  await watcher.startWatching("/new-workspace");
  assert.equal(options[2].usePolling, false);
  await watcher.stopWatching();
});

test("polling ignores malformed ASAR files and continues reporting ordinary changes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nce-polling-asar-"));
  const normal = path.join(root, "normal.js");
  const created = path.join(root, "new.js");
  const renamed = path.join(root, "test.js");
  const dotEnv = path.join(root, ".env");
  const transition = path.join(root, "transition.js");
  const ignoredDirectory = path.join(root, "node_modules");
  await fs.writeFile(normal, "const value = 1;\n");
  await fs.writeFile(transition, "const transition = 0;\n");
  await fs.writeFile(path.join(root, "foo.asar"), Buffer.from([1, 2, 3, 4, 5]));
  await fs.writeFile(path.join(root, "FOO.ASAR"), Buffer.from([6, 7, 8]));
  await fs.mkdir(ignoredDirectory);
  const { PollingWatcher } = require("../dist/ts/addon/WatcherPolling.js");
  const watcher = new PollingWatcher(root);
  const events = [];
  const modes = [];
  watcher.on("all", (event, filePath) => events.push([event, filePath]));
  watcher.on("mode", (mode) => modes.push(mode));
  const waitForEvent = async (predicate, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (!events.some(predicate) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(events.some(predicate));
  };
  const waitForMode = async (foreground, afterIndex = 0) => {
    const deadline = Date.now() + 8000;
    while (!modes.slice(afterIndex).some((mode) => mode.foreground === foreground) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const mode = modes.slice(afterIndex).find((candidate) => candidate.foreground === foreground);
    assert.ok(mode, `polling watcher did not settle into ${foreground ? "foreground" : "background"} mode`);
    return mode;
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("polling watcher was not ready")), 5000);
      watcher.once("ready", () => { clearTimeout(timer); resolve(); });
    });
    const initialMode = await waitForMode(true);
    assert.deepEqual([initialMode.interval, initialMode.binaryInterval], [400, 1000]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await fs.writeFile(normal, "const value = 22222;\n");
    await waitForEvent(([event, filePath]) => event === "change" && filePath === normal);
    await fs.writeFile(created, "export {};\n");
    await waitForEvent(([event, filePath]) => event === "add" && filePath === created);
    await fs.rename(normal, renamed);
    await waitForEvent(([, filePath]) => filePath === renamed);
    await fs.unlink(created);
    await waitForEvent(([event, filePath]) => event === "unlink" && filePath === created);
    assert.equal(events.some(([, filePath]) => /\.asar(?:[\\/]|$)/i.test(filePath)), false);
    await fs.writeFile(dotEnv, "VISIBLE=1\n");
    await waitForEvent(([event, filePath]) => event === "add" && filePath === dotEnv);

    const backgroundModePromise = waitForMode(false);
    watcher.setForeground(false);
    const changesBeforeBackgroundTransition = events.filter(([event, filePath]) => event === "change" && filePath === transition).length;
    await fs.writeFile(transition, "const transition = 1;\n");
    const backgroundMode = await backgroundModePromise;
    assert.deepEqual([backgroundMode.interval, backgroundMode.binaryInterval], [2000, 5000]);
    await waitForEvent(([event, filePath]) => event === "change" && filePath === transition, 8000);
    assert.equal(events.filter(([event, filePath]) => event === "change" && filePath === transition).length, changesBeforeBackgroundTransition + 1);

    const foregroundModePromise = waitForMode(true, modes.length);
    watcher.setForeground(true);
    const changesBeforeForegroundTransition = events.filter(([event, filePath]) => event === "change" && filePath === transition).length;
    await fs.writeFile(transition, "const transition = 2;\n");
    const foregroundMode = await foregroundModePromise;
    assert.deepEqual([foregroundMode.interval, foregroundMode.binaryInterval], [400, 1000]);
    await waitForEvent(([event, filePath]) => event === "change" && filePath === transition, 8000);
    assert.equal(events.filter(([event, filePath]) => event === "change" && filePath === transition).length, changesBeforeForegroundTransition + 1);

    await fs.writeFile(path.join(ignoredDirectory, "ignored.js"), "ignored\n");
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(events.some(([, filePath]) => filePath.includes("node_modules")), false);
  } finally {
    await watcher.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("malformed ASAR watcher errors are warned once per normalized path", async () => {
  const native = new EventEmitter();
  native.close = async () => {};
  const warnings = [];
  let polling;
  class FakePollingWatcher extends EventEmitter {
    constructor() { super(); polling = this; }
    async close() {}
  }
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {}, chokidar: { watch: () => native },
    "./WatcherPolling": { PollingWatcher: FakePollingWatcher },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" }, console: { warn: (...args) => warnings.push(args), error() {} } });
  const watcher = new Watcher({ webContents: { send() {} } });
  await watcher.startWatching("C:\\workspace");
  for (let index = 0; index < 3; index++) {
    native.emit("error", new Error("Invalid package C:\\workspace\\foo.asar"));
  }
  await new Promise((resolve) => setImmediate(resolve));
  for (let index = 0; index < 3; index++) {
    polling.emit("error", new Error("Invalid package C:\\workspace\\bar.ASAR"));
  }
  assert.equal(warnings.length, 2);
  assert.equal(watcher.isWatching(), true);
  await watcher.stopWatching();
});

test("stopping or deleting the root while fallback is pending cannot resurrect the watcher", async () => {
  let releaseClose;
  const sources = [];
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: () => {
      const source = new EventEmitter();
      source.close = () => new Promise((resolve) => { releaseClose = resolve; });
      sources.push(source);
      return source;
    } },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" }, console: { warn() {}, error() {} } });
  const watcher = new Watcher({ webContents: { send() {} } });

  await watcher.startWatching("/temporary");
  sources[0].emit("error", { code: "UNKNOWN" });
  const stopping = watcher.stopWatching();
  releaseClose();
  await stopping;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sources.length, 1);
  assert.equal(watcher.isWatching(), false);

  await watcher.startWatching("/temporary");
  sources[1].close = async () => {};
  sources[1].emit("all", "unlinkDir", "/temporary");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sources.length, 2);
  assert.equal(watcher.isWatching(), false);
});

test("a pending fallback from workspace A cannot replace workspace B", async () => {
  let releaseClose;
  const nativeSources = [];
  class FakePollingWatcher extends EventEmitter { async close() {} }
  const { Watcher } = loadMain("dist/ts/addon/Watcher.js", {
    electron: {},
    chokidar: { watch: () => {
      const source = new EventEmitter();
      source.close = nativeSources.length === 0
        ? () => new Promise((resolve) => { releaseClose = resolve; })
        : async () => {};
      nativeSources.push(source);
      return source;
    } },
    "./WatcherPolling": { PollingWatcher: FakePollingWatcher },
    "node:fs/promises": { stat: async () => ({ isDirectory: () => true }) },
  }, { process: { platform: "linux" }, console: { warn() {}, error() {} } });
  const watcher = new Watcher({ webContents: { send() {} } });
  const stoppedRoots = [];
  watcher.onWatcherStop = (rootPath) => stoppedRoots.push(rootPath);
  await watcher.startWatching("/workspace-a");
  nativeSources[0].emit("error", { code: "UNKNOWN" });
  await watcher.startWatching("/workspace-b");
  assert.deepEqual(stoppedRoots, ["/workspace-a"]);
  assert.equal(watcher.getWatchedPath(), "/workspace-b");
  releaseClose();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeSources.length, 2);
  assert.equal(watcher.getWatchedPath(), "/workspace-b");
  await watcher.stopWatching();
  assert.deepEqual(stoppedRoots, ["/workspace-a", "/workspace-b"]);
});

test("case-only rename rolls its temporary path back when commit fails", async () => {
  const renames = [];
  const promises = {
    stat: async () => ({ dev: 1, ino: 2, isDirectory: () => false }),
    rename: async (from, to) => {
      renames.push([from, to]);
      if (renames.length === 2) {
        const error = Error("denied");
        error.code = "EACCES";
        throw error;
      }
    },
  };
  const { FileManager } = loadMain("dist/ts/addon/FileManager.js", {
    electron: {},
    fs: { promises, existsSync: () => true },
    crypto: { randomUUID: () => "unique-id" },
  });
  const manager = new FileManager({});
  const oldPath = "/project/Controller.js";
  const expectedTemporaryPath = path.join(
    path.dirname(path.resolve(oldPath)),
    `.${path.basename(path.resolve(oldPath))}.nce-rename-unique-id`,
  );
  const originalError = console.error; console.error = () => {};
  let result;
  try { result = await manager.renameEntry(oldPath, "/project/controller.js"); }
  finally { console.error = originalError; }
  assert.equal(result.code, "PERMISSION_DENIED");
  assert.equal(renames.length, 3);
  assert.deepEqual(renames[0], [oldPath, expectedTemporaryPath]);
  assert.deepEqual(renames[2], [expectedTemporaryPath, oldPath]);
});

test("API keys use encrypted storage and are removed from editor state", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nce-secrets-"));
  let available = true;
  const safeStorage = {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => "os_crypt",
    encryptString: (s) => Buffer.from(s).map((b) => b ^ 0xa5),
    decryptString: (b) =>
      Buffer.from(b)
        .map((b) => b ^ 0xa5)
        .toString(),
  };
  const { AgentSecretStore } = loadMain("dist/ts/manager/AgentSecretStore.js", {
    electron: { safeStorage },
  });
  const secrets = new AgentSecretStore(root, safeStorage);
  const { FileManager } = loadMain("dist/ts/addon/FileManager.js", {
    electron: { app: { getPath: () => root }, safeStorage },
  });
  const manager = new FileManager({ app: { agentSecrets: secrets } });
  try {
    assert.equal(await manager.setAgentApiKey("mock", "secret-for-test"), true);
    assert.equal(await secrets.get("mock"), "secret-for-test");
    assert.equal(await secrets.has("mock"), true);
    assert.ok(
      !(
        await fs.readFile(path.join(root, "agent-secrets.json"), "utf8")
      ).includes("secret-for-test"),
    );
    await manager.saveState(
      JSON.stringify({ agent: { apiKeys: { mock: "secret-for-test" } } }),
    );
    assert.ok(
      !(await fs.readFile(path.join(root, "state.json"), "utf8")).includes(
        "secret-for-test",
      ),
    );
    available = false;
    assert.equal(await manager.setAgentApiKey("mock", "new"), false);
    assert.equal(await secrets.get("mock"), "");
    await fs.writeFile(path.join(root, "state.json"), "{broken");
    const originalError = console.error; console.error = () => {};
    try { assert.equal(await manager.loadState(), null); }
    finally { console.error = originalError; }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
