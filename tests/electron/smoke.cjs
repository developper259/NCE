const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { DirtyBufferRecoveryStore } = require('../../dist/ts/addon/DirtyBufferRecovery.js');

/**
 * Removes a smoke directory once the OS has released it.
 *
 * `child.once('exit')` fires when the process is gone, but on Windows the
 * handles it opened (the user-data profile, the workspace, the PTY) can outlive
 * it by a few milliseconds, and `fs.rm` then fails with EBUSY. Retrying on
 * EBUSY/EPERM waits for the real condition instead of sleeping for a fixed
 * time, and any other error still surfaces.
 */
async function removeSmokeDirectory(directory) {
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      await fs.rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const retriable = error?.code === 'EBUSY' || error?.code === 'EPERM' || error?.code === 'ENOTEMPTY';
      if (!retriable || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function launchElectron(directory, phase, extraEnv = {}) {
  let log = '';
  await new Promise((resolve, reject) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    env.NCE_DISABLE_EXTERNAL_STARTUP_PATHS = '1';
    Object.assign(env, extraEnv);
    const child = spawn(require('electron'), [path.join(__dirname, 'driver.cjs'), directory, phase], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { log += b; }); child.stderr.on('data', b => { log += b; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 90000);
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('exit', (code, signal) => { clearTimeout(timer); code === 0 ? resolve() : reject(Error(`Electron ${phase} ${code}/${signal}: ${log}`)); });
  });
  try {
    assert.equal(await fs.readFile(path.join(directory, `${phase}.ok`), 'utf8'), 'ok');
  } catch (error) {
    throw Error(`Electron ${phase} exited without its completion marker: ${log}`, { cause: error });
  }
}

test('real Electron: preload, editing, Save As, quit and session restore', { timeout: 240000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  async function launch(phase) {
    return launchElectron(directory, phase);
  }
  try {
    if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') {
      await launch('multiwindow');
      return;
    }
    await launch('write');
    const sessionStore = JSON.parse(await fs.readFile(
      path.join(directory, 'profile', 'window-sessions.json'), 'utf8',
    ));
    const state = sessionStore.sessions
      .map(session => session.rendererState)
      .find(rendererState => rendererState?.noWorkspaceState?.tabManager?.tabs?.length);
    assert.equal(sessionStore.version, 1);
    assert.ok(state, 'the window session contains the restored renderer state');
    assert.equal(state.noWorkspaceState.tabManager.tabs.length, 1);
    assert.equal(state.noWorkspaceState.tabManager.tabs[0].type, 'file');
    assert.equal(state.noWorkspaceState.tabManager.tabs[0].path, path.join(directory, 'smoke.js'));
    assert.equal(state.noWorkspaceState.sidebar.rightActiveMenuId, 'agent');
    const recoveryStore = new DirtyBufferRecoveryStore(path.join(directory, 'profile'));
    const recoveryFixture = await recoveryStore.save({
      identity: 'untitled:electron-smoke-recovery',
      kind: 'untitled',
      displayName: 'recovered.txt',
      content: 'recovered by smoke\r\n🙂 end\n',
      lineCount: 2,
      editVersion: 1,
    });
    assert.equal(recoveryFixture.success, true, `recovery fixture is persisted: ${JSON.stringify(recoveryFixture)}`);
    const workspaceTerminalState = JSON.parse(await fs.readFile(
      path.join(directory, 'terminal-workspace-a', '.nce', 'workspace.json'), 'utf8',
    ));
    assert.equal(workspaceTerminalState.version, 2);
    assert.equal(workspaceTerminalState.bottomPanel.visible, true);
    assert.equal(workspaceTerminalState.bottomPanel.terminal.tabs.length, 2);
    assert.equal(
      workspaceTerminalState.bottomPanel.terminal.tabs.some(tab => tab.customLabel === 'Workspace A Dev'),
      true,
      'workspace state persists a custom terminal label',
    );
    assert.doesNotMatch(
      JSON.stringify(workspaceTerminalState.bottomPanel),
      /sessionId|ptyId|command|stdout|stderr|NCE_PTY_FIRST|NCE_LONG_PROCESS_READY/,
      'workspace state stores no process IDs, commands, output, or process state',
    );
    await launch('reload');
    await launch('restore');
    await launch('crash');
    await launch('no-nsh');
    // Earlier smoke phases can persist a platform-specific maximized state.
    // Geometry checks need a known normal, reachable window on headless desktops.
    const sessionPath = path.join(directory, 'profile', 'window-sessions.json');
    const sessions = JSON.parse(await fs.readFile(sessionPath, 'utf8'));
    for (const session of sessions.sessions) {
      session.maximized = false;
      session.fullScreen = false;
      session.bounds = { x: 40, y: 60, width: 900, height: 650 };
    }
    await fs.writeFile(sessionPath, JSON.stringify(sessions, null, 2));
    await launch('tabs');
    await launch('multiwindow');
  } finally { await removeSmokeDirectory(directory); }
});

test('real Electron: notification visual states', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-notifications-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'notifications');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: Agent session list, conversation navigation and draft restoration', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-agent-navigation-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'agent-navigation',
      process.env.NCE_AGENT_NAVIGATION_SCREENSHOT_PATH
        ? {
            NCE_AGENT_NAVIGATION_SCREENSHOT_PATH: process.env.NCE_AGENT_NAVIGATION_SCREENSHOT_PATH,
            NCE_AGENT_NAVIGATION_LIST_SCREENSHOT_PATH: process.env.NCE_AGENT_NAVIGATION_LIST_SCREENSHOT_PATH || '',
            NCE_AGENT_WORK_LOG_SCREENSHOT_PATH: process.env.NCE_AGENT_WORK_LOG_SCREENSHOT_PATH || '',
          }
        : {},
    );
    const workLayout = JSON.parse(await fs.readFile(path.join(directory, 'agent-work-layout.json'), 'utf8'));
    const completedOffset = Math.abs(workLayout.header.top - workLayout.promptMeta.top);
    const runningOffset = Math.abs(workLayout.workingHeader.top - workLayout.promptMeta.top);
    assert.ok(completedOffset <= 2,
      `"Worked for…" must align with the prompt metadata row; geometry: ${JSON.stringify(workLayout)}`);
    assert.ok(runningOffset <= 2,
      `"Working…" must align with the prompt metadata row; geometry: ${JSON.stringify(workLayout)}`);
    assert.ok(parseFloat(workLayout.treeBorderLeftWidth) > 0,
      `the activity tree must retain its hierarchy line; geometry: ${JSON.stringify(workLayout)}`);
    assert.ok(workLayout.tree.top >= workLayout.header.bottom,
      `the hierarchy line must start below "Worked for…"; geometry: ${JSON.stringify(workLayout)}`);
    assert.ok(workLayout.tree.top >= workLayout.workingHeader.bottom,
      `the hierarchy line must start below "Working…"; geometry: ${JSON.stringify(workLayout)}`);
    assert.ok(workLayout.action.top > workLayout.workingHeader.bottom,
      `model actions must remain below the work status; geometry: ${JSON.stringify(workLayout)}`);
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: Source Control visual states', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-source-control-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'source-control');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: File Explorer highlight clears when the last file closes', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-explorer-highlight-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'explorer-highlight');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: Search sidebar design A visual states', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-search-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'search');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: Run button, streaming output and Stop', { timeout: 180000 }, async () => {
  // A real Python and a real Node program, run from a real workspace, with the
  // output read out of the real panel. Skipped where python is unavailable,
  // because the point is a real interpreter and not a stub.
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const python = require("../helpers/python").findPython();
  if (!python) {
    if (process.env.CI) throw new Error("Python is required for the Run & Build journey on CI.");
    console.log("Python is unavailable for the Electron Run journey.");
    return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-run-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'run');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: AltGr characters reach the editor', { timeout: 120000 }, async () => {
  // AltGr is how #, {, | and @ are typed on AZERTY and most European layouts.
  // Chromium reports those keystrokes as Ctrl+Alt, which the keybinding router
  // used to treat as a shortcut and drop.
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-typing-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'typing');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: virtualized code folding keeps document rows and content intact', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-folding-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'folding');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: folding initializes on an active file restored from a multi-tab session and renderer reload', { timeout: 120000 }, async () => {
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-folding-restore-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    await launchElectron(directory, 'folding-session-save');
    const sessionStore = JSON.parse(await fs.readFile(
      path.join(directory, 'profile', 'window-sessions.json'), 'utf8',
    ));
    const state = sessionStore.sessions
      .map(session => session.rendererState)
      .find(rendererState => rendererState?.noWorkspaceState?.tabManager?.tabs?.length);
    assert.ok(state, 'the saved renderer session contains the opened tabs');
    assert.equal(state.noWorkspaceState.tabManager.tabs.length, 2);
    const savedTabs = state.noWorkspaceState.tabManager.tabs;
    const savedActiveTab = savedTabs.find(tab =>
      tab.id === state.noWorkspaceState.tabManager.activeTab?.id);
    assert.equal(
      savedActiveTab?.path,
      path.join(directory, 'folding-active.js'),
      'the folding fixture is the active tab saved to disk',
    );
    await launchElectron(directory, 'folding-session-restore');
  } finally {
    await removeSmokeDirectory(directory);
  }
});

test('real Electron: Version Manager popup lifecycle', { timeout: 120000 }, async () => {
  // The planted Git fixture is a POSIX shell script; Windows coverage lives
  // in the fixture-based PackageManager suites.
  if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === '1' || process.platform === 'win32') return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-electron-version-manager-'));
  await fs.writeFile(path.join(directory, '.nce-smoke'), '');
  try {
    // Keep this integration test focused on Git reconciliation: the full
    // language runtime catalog would add non-empty "Available" sections and
    // change the catalog assertions, which are about Git, not the catalog.
    await launchElectron(directory, 'version-manager', { NCE_VERSION_MANAGER_PACKAGES: 'git' });
  } finally {
    await removeSmokeDirectory(directory);
  }
});
