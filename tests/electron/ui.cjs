module.exports = async function exerciseUI() {
  const check = (condition, message) => { if (!condition) throw Error(message); };
  check(Boolean(document.querySelector('.nce-titlebar')), 'NCE Title Bar');
  check(getComputedStyle(document.querySelector('.nce-titlebar')).webkitAppRegion === 'drag', 'Title Bar drag region');

  const confirmTrashSetting = SettingsView.getSettings().find(
    setting => setting.key === 'files.confirmMoveToTrash',
  );
  const confirmPermanentSetting = SettingsView.getSettings().find(
    setting => setting.key === 'files.confirmPermanentDelete',
  );
  check(confirmTrashSetting?.category === 'Files', 'Confirm Move to Trash Files category');
  check(confirmTrashSetting?.label === 'Confirm Move to Trash', 'Confirm Move to Trash label');
  check(confirmTrashSetting?.description === 'Ask before moving files or folders to the Trash.', 'Confirm Move to Trash description');
  check(confirmPermanentSetting?.category === 'Files', 'Confirm Permanent Deletion Files category');
  check(confirmPermanentSetting?.label === 'Confirm Permanent Deletion', 'Confirm Permanent Deletion label');
  check(confirmPermanentSetting?.description === 'Ask before permanently deleting files or folders.', 'Confirm Permanent Deletion description');
  const confirmationSettingView = Object.create(SettingsView.prototype);
  confirmationSettingView.editor = editor;
  const confirmationControl = confirmationSettingView.createCheckbox(
    confirmTrashSetting,
    'setting-files-confirmMoveToTrash-smoke',
  );
  const confirmationInput = confirmationControl.querySelector('input');
  const nonEmptyControl = confirmationSettingView.createCheckbox(
    confirmPermanentSetting,
    'setting-files-confirmPermanentDelete-smoke',
  );
  const nonEmptyInput = nonEmptyControl.querySelector('input');
  const previousConfirmTrash = SETTINGS_GET('files.confirmMoveToTrash');
  const previousConfirmPermanent = SETTINGS_GET('files.confirmPermanentDelete');
  let autoSaveCallsFromDeletePreference = 0;
  const originalSetAutoSaveState = editor.setAutoSaveState;
  editor.setAutoSaveState = function (...args) {
    autoSaveCallsFromDeletePreference++;
    return originalSetAutoSaveState.apply(this, args);
  };
  document.body.append(confirmationControl);
  document.body.append(nonEmptyControl);
  try {
    const waitForConfirmDelete = async value => {
      const deadline = Date.now() + 3000;
      while ((SETTINGS_GET('files.confirmMoveToTrash') !== value || confirmationInput.disabled) && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 10));
      check(SETTINGS_GET('files.confirmMoveToTrash') === value, `files.confirmMoveToTrash becomes ${value}`);
      check(confirmationInput.checked === value, `checkbox reflects files.confirmMoveToTrash ${value}`);
      check(confirmationInput.disabled === false, 'Confirm File Deletion write settles before another click');
    };
    confirmationInput.click();
    await waitForConfirmDelete(!previousConfirmTrash);
    confirmationInput.click();
    await waitForConfirmDelete(previousConfirmTrash);
    const waitForNonEmpty = async value => {
      const deadline = Date.now() + 3000;
      while ((SETTINGS_GET('files.confirmPermanentDelete') !== value || nonEmptyInput.disabled) && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 10));
      check(SETTINGS_GET('files.confirmPermanentDelete') === value, `files.confirmPermanentDelete becomes ${value}`);
      check(nonEmptyInput.checked === value, `checkbox reflects files.confirmPermanentDelete ${value}`);
      check(SETTINGS_GET('files.confirmMoveToTrash') === previousConfirmTrash, 'permanent-delete preference leaves Trash preference unchanged');
      check(nonEmptyInput.disabled === false, 'Ask for Not Empty Folder write settles before another click');
    };
    nonEmptyInput.click();
    await waitForNonEmpty(!previousConfirmPermanent);
    nonEmptyInput.click();
    await waitForNonEmpty(previousConfirmPermanent);
    check(autoSaveCallsFromDeletePreference === 0, 'Confirm File Deletion never changes Auto Save');
  } finally {
    editor.setAutoSaveState = originalSetAutoSaveState;
    confirmationControl.remove();
    nonEmptyControl.remove();
  }

  if (editor.api.platform === 'darwin') {
    check(getComputedStyle(editor.titleBar.menubar).display === 'none', 'macOS keeps native menus');
    check(
      Number.parseFloat(getComputedStyle(editor.titleBar.root.querySelector('.nce-titlebar-left')).paddingLeft) >= 82,
      'macOS keeps the native traffic-light drag inset',
    );
  }
  const originalTitleBar = editor.titleBar;
  originalTitleBar.destroy();
  let titleBar;
  let layoutFrame;
  const commandCalls = [];
  const recentFolderCalls = [];
  const titleEditor = {
    autoSaveEnabled: false,
    getAutoSaveState() { return this.autoSaveEnabled; },
    toggleAutoSave() { this.autoSaveEnabled = !this.autoSaveEnabled; titleBar.refreshAutoSaveState(); },
    openRecentFolder(folderPath) { recentFolderCalls.push(folderPath); },
    api: {
      platform: 'win32',
      quit: () => commandCalls.push('exit'),
      appCommand: command => commandCalls.push(command),
    },
    tabManager: { activeFile: { name: 'this-is-a-very-long-typescript-file-name-used-for-testing.ts', isSaved: false, isVisuallyDirty() { return !this.isSaved; } } },
    fileExplorer: { projectName: 'A very long NCE project name used for layout testing' },
    keyBindingManager: {
      executeAction: action => commandCalls.push(action),
      getEffectiveShortcut: () => null,
    },
    keyBinding: {
      control_save: () => commandCalls.push('save'),
      control_undo: () => commandCalls.push('undo'),
      control_toggle_file_explorer: () => commandCalls.push('explorer'),
      control_open_command: () => commandCalls.push('palette'),
      control_quit_app: () => commandCalls.push('exit'),
    },
  };
  try {
    titleBar = new TitleBar(titleEditor);
    check(
      JSON.stringify(titleBar.menuButtons.map(button => button.dataset.menu)) ===
        JSON.stringify(['file', 'edit', 'view', 'go', 'run', 'terminal', 'help']),
      'Windows renderer menus appear in the cross-platform order',
    );
    layoutFrame = document.createElement('iframe');
    layoutFrame.setAttribute('aria-hidden', 'true');
    layoutFrame.tabIndex = -1;
    layoutFrame.style.cssText =
      'position:fixed;left:0;top:0;width:1280px;height:60px;border:0;opacity:0;pointer-events:none;z-index:-1';
    const frameLoaded = new Promise((resolve, reject) => {
      layoutFrame.addEventListener('load', resolve, { once: true });
      layoutFrame.addEventListener('error', reject, { once: true });
    });
    layoutFrame.srcdoc = '<!doctype html><html><head></head><body></body></html>';
    document.body.append(layoutFrame);
    await frameLoaded;
    const layoutDocument = layoutFrame.contentDocument;
    const layoutWindow = layoutFrame.contentWindow;
    for (const [name, value] of Array.from(document.documentElement.attributes, attr => [attr.name, attr.value]))
      layoutDocument.documentElement.setAttribute(name, value);
    layoutDocument.documentElement.style.cssText = document.documentElement.style.cssText;
    for (const attr of Array.from(document.body.attributes))
      layoutDocument.body.setAttribute(attr.name, attr.value);
    layoutDocument.body.style.cssText = `${document.body.style.cssText};margin:0`;
    const stylesheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .filter(link => link.href);
    check(stylesheets.length > 0, 'Title Bar layout fixture can load the application stylesheet');
    await Promise.all(stylesheets.map(source => new Promise((resolve, reject) => {
      const link = layoutDocument.createElement('link');
      link.rel = 'stylesheet';
      link.href = source.href;
      link.onload = resolve;
      link.onerror = () => reject(Error(`Could not load Title Bar fixture stylesheet: ${source.href}`));
      layoutDocument.head.append(link);
    })));
    await layoutDocument.fonts.ready;
    let fixtureRoot;
    let content;
    let fixtureMenubar;
    let fixtureTitle;
    let fixtureButtons;
    const syncTitleBarFixture = () => {
      fixtureRoot?.remove();
      fixtureRoot = titleBar.root.cloneNode(true);
      layoutDocument.body.append(fixtureRoot);
      content = fixtureRoot.querySelector('.nce-titlebar-content');
      fixtureMenubar = fixtureRoot.querySelector('.nce-titlebar-menubar');
      fixtureTitle = fixtureRoot.querySelector('.nce-titlebar-title');
      fixtureButtons = Array.from(fixtureRoot.querySelectorAll('.nce-titlebar-menu-button'));
      content.style.left = '0px';
      content.style.right = '0px';
      content.style.width = '100%';
      return fixtureRoot;
    };
    syncTitleBarFixture();
    const waitForStableLayout = requestedWidth => new Promise((resolve, reject) => {
      let previousGeometry = '';
      let stableFrames = 0;
      let frameCount = 0;
      const sample = () => {
        const rects = [content, fixtureMenubar, fixtureTitle, ...fixtureButtons]
          .map(node => {
            const rect = node.getBoundingClientRect();
            return [rect.left, rect.top, rect.right, rect.bottom, rect.width, rect.height]
              .map(value => Math.round(value * 100) / 100).join(',');
          }).join('|');
        if (layoutWindow.innerWidth === requestedWidth && rects === previousGeometry) stableFrames++;
        else stableFrames = 0;
        previousGeometry = rects;
        if (stableFrames >= 2) resolve();
        else if (++frameCount >= 240) reject(Error(
          `Title Bar fixture layout did not settle (requested=${requestedWidth}, fixture=${layoutWindow.innerWidth}, ` +
            `host=${window.innerWidth}, available=${layoutWindow.screen.availWidth}, geometry=${rects})`,
        ));
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    const setFixtureWidth = async width => {
      layoutFrame.style.width = `${width}px`;
      await waitForStableLayout(width);
    };
    const assertMenuGeometry = label => {
      const area = content.getBoundingClientRect();
      const menu = fixtureMenubar.getBoundingClientRect();
      const title = fixtureTitle.getBoundingClientRect();
      const buttons = fixtureButtons.map(button => button.getBoundingClientRect());
      check(buttons.length === 7, `${label}: seven menus remain present`);
      check(fixtureButtons.every(button =>
        button.getClientRects().length > 0 && button.getAttribute('aria-haspopup') === 'true'),
      `${label}: all seven menus remain visible and accessible`);
      check(menu.left >= area.left - 1, `${label}: menus stay inside the usable title bar area`);
      check(menu.right <= title.left + 1,
        `${label}: menus do not overlap the title (menus=${menu.right}, title=${title.left}, area=${area.left}..${area.right})`);
      check(menu.right <= area.right + 1, `${label}: menus do not reach native window controls`);
      check(title.right <= area.right + 1, `${label}: title stays inside the usable title bar area`);
      check(layoutWindow.getComputedStyle(fixtureTitle).textOverflow === 'ellipsis', `${label}: title truncates with ellipsis`);
      check(layoutWindow.getComputedStyle(content).webkitAppRegion === 'drag', `${label}: title bar remains draggable`);
      check(layoutWindow.getComputedStyle(fixtureMenubar).webkitAppRegion === 'no-drag', `${label}: menu bar remains interactive`);
      check(fixtureButtons.every(button => layoutWindow.getComputedStyle(button).webkitAppRegion === 'no-drag'),
        `${label}: menu buttons remain interactive`);
    };
    for (const width of [800, 860, 861, 980, 981, 1280]) {
      await setFixtureWidth(width);
      assertMenuGeometry(`Title Bar at ${width}px`);
    }

    const originalContentStyle = content.style.cssText;
    for (const [left, width] of [[24, 'calc(100% - 96px)'], [32, 'calc(100% - 700px)']]) {
      content.style.left = `${left}px`;
      content.style.right = 'auto';
      content.style.width = width;
      await setFixtureWidth(1280);
      assertMenuGeometry(`Title Bar with Window Controls Overlay inset ${left}px and width ${width}`);
    }
    content.style.cssText = originalContentStyle;
    await setFixtureWidth(1280);

    titleEditor.tabManager.activeFile = {
      name: 'a-very-long-file-name-that-must-be-truncated-by-the-responsive-titlebar.ts',
      isVisuallyDirty() { return true; },
    };
    titleEditor.fileExplorer.projectName = 'A very long project name '.repeat(12);
    titleBar.refreshDocumentTitle();
    syncTitleBarFixture();
    await setFixtureWidth(800);
    check(fixtureTitle.textContent.startsWith('● '), 'long file title retains the dirty indicator');
    check(fixtureTitle.scrollWidth > fixtureTitle.clientWidth, 'long file and project title is ellipsized');
    assertMenuGeometry('Title Bar with a long dirty file and project title');
    titleEditor.tabManager.activeFile = null;
    titleBar.refreshDocumentTitle();
    syncTitleBarFixture();
    check(fixtureTitle.scrollWidth > fixtureTitle.clientWidth, 'long project title is ellipsized');
    titleEditor.tabManager.activeFile = {
      name: 'dirty.ts',
      isVisuallyDirty() { return true; },
    };
    titleBar.refreshDocumentTitle();
    syncTitleBarFixture();

    const assertDropdownAnchor = id => {
      const button = fixtureButtons.find(item => item.dataset.menu === id);
      const group = button.parentElement;
      const dropdown = button.nextElementSibling;
      const groupRect = group.getBoundingClientRect();
      const dropdownRect = dropdown.getBoundingClientRect();
      check(!dropdown.hidden, `${id} dropdown opens at minimum width`);
      check(Math.abs(dropdownRect.left - groupRect.left) <= 1, `${id} dropdown remains aligned to its menu`);
      check(Math.abs(dropdownRect.top - groupRect.bottom + 1) <= 1, `${id} dropdown remains below its menu`);
      check(dropdownRect.right <= layoutWindow.innerWidth + 1, `${id} dropdown stays within the window`);
      check(layoutWindow.getComputedStyle(dropdown).webkitAppRegion === 'no-drag', `${id} dropdown remains interactive`);
    };
    await setFixtureWidth(800);
    titleBar.openMenu('go');
    syncTitleBarFixture();
    assertDropdownAnchor('go');
    titleBar.openMenu('run');
    syncTitleBarFixture();
    assertDropdownAnchor('run');
    await setFixtureWidth(860);
    assertDropdownAnchor('run');
    titleBar.closeMenus({ restoreFocus: false });

    titleBar.openMenu('go');
    check(
      Array.from(titleBar.root.querySelector('[data-menu-panel="go"]')?.querySelectorAll('.nce-titlebar-menu-item') || [])
        .some(item => item.dataset.command === 'quick_open'),
      'Go menu renders navigation commands',
    );
    titleBar.openMenu('run');
    check(
      Array.from(titleBar.root.querySelector('[data-menu-panel="run"]')?.querySelectorAll('.nce-titlebar-menu-item') || [])
        .some(item => item.dataset.command === 'run'),
      'Run menu renders execution commands',
    );
    check(titleBar.root.querySelector('[data-command="open_recent_menu"]'), 'Open Recent renderer submenu');
    check(titleBar.root.querySelector('.nce-titlebar-submenu .nce-titlebar-menu-item')?.disabled === true, 'Empty Open Recent state');
    titleBar.setRecentFolders(['/tmp/workspace']);
    titleBar.openMenu('file');
    const recentTrigger = titleBar.root.querySelector('[data-command="open_recent_menu"]');
    recentTrigger.focus();
    titleBar.handleDocumentKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} });
    check(document.activeElement?.textContent.startsWith('/tmp/workspace'), 'Open Recent keyboard submenu entry');
    titleBar.handleDocumentKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
    check(recentFolderCalls[0] === '/tmp/workspace', 'Open Recent keyboard selection dispatches the configured action');
    titleBar.setRecentFolders([]);
    titleBar.closeMenus({ restoreFocus: false });
    check(!titleBar.root.querySelector('[data-command="view.devtools"]'), 'No renderer DevTools menu item');
    check(titleBar.title.textContent.startsWith('● '), 'Dirty title indicator');
    titleBar.toggleMenu('file'); check(titleBar.openMenuId === 'file', 'Open File menu');
    const autoSaveItem = titleBar.root.querySelector('[data-command="auto_save"]');
    check(autoSaveItem?.getAttribute('role') === 'menuitemcheckbox', 'Auto Save checkbox role');
    check(autoSaveItem.getAttribute('aria-checked') === 'false', 'Auto Save initially off');
    autoSaveItem.click(); check(titleEditor.autoSaveEnabled && autoSaveItem.getAttribute('aria-checked') === 'true', 'Auto Save mouse toggle on');
    titleBar.openMenu('file'); autoSaveItem.focus();
    titleBar.handleDocumentKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
    check(!titleEditor.autoSaveEnabled && autoSaveItem.getAttribute('aria-checked') === 'false', 'Auto Save keyboard toggle off');
    titleBar.openMenu('edit'); check(titleBar.openMenuId === 'edit', 'Switch menu');
    titleBar.handleDocumentKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    check(titleBar.openMenuId === null, 'Escape closes menu');
    titleBar.openMenu('file');
    titleBar.handleDocumentPointerDown({ target: document.body });
    check(titleBar.openMenuId === null, 'Outside click closes menu');
    titleBar.execute('save'); titleBar.execute('undo');
    titleBar.execute('toggle_file_explorer'); titleBar.execute('open_command');
    titleBar.execute('quit_app');
    titleBar.execute('help.about');
    check(commandCalls.join(',') === 'save,undo,toggle_file_explorer,open_command,quit_app,help.about', 'Title Bar command dispatch');
  } finally {
    titleBar?.destroy();
    layoutFrame?.remove();
    editor.titleBar = new TitleBar(editor);
  }

  const file = editor.tabManager.createEmptyFile();
  await editor.tabManager.setFocusFile(file);
  editor.setAutoSaveState(true, { persist: false });
  check(file.autoSave === true, 'Auto Save state reaches FileNode');
  file.setIsSaved(false);
  const autoSaveTab = editor.tabManager.createFileOBJ(file);
  check(autoSaveTab?.querySelector('.file-saved img'), 'Auto Save tab always keeps close button');
  editor.titleBar.refresh();
  check(!editor.titleBar.title.textContent.startsWith('● '), 'Auto Save title never shows dirty indicator');
  file.deletedFromDisk = true;
  const deletedTab = editor.tabManager.createFileOBJ(file);
  check(deletedTab?.querySelector('.file-unsaved'), 'Deleted Auto Save file stays visibly unsaved');
  editor.titleBar.refresh();
  check(editor.titleBar.title.textContent.startsWith('● '), 'Deleted Auto Save file stays dirty in title');
  file.deletedFromDisk = false;
  editor.setAutoSaveState(false, { persist: false });
  file.setIsSaved(true);
  editor.tabManager.refresh();
  editor.writerController.write('one two\nthree');
  editor.selectController.setSelection({ row: 2, column: 3 }, { row: 1, column: 4 });
  check(editor.selectController.containsSelected === 'two\nthr', 'Backward multiline selection');
  editor.writerController.write('replacement');
  check(file.serializeContent() === 'one replacementee', 'Selection replacement');
  await editor.historyController.undo();
  check(file.serializeContent() === 'one two\nthree', 'Undo selection replacement');
  editor.selectController.unSelectAll();
  editor.searchController.search('o');
  check(editor.searchController.results.length === 2, 'Search occurrences');
  editor.searchController.next(); editor.searchController.previous(); editor.searchController.close();
  editor.selectController.selectAll(true);
  check(editor.selectController.containsSelected === 'one two\nthree', 'Select All');
  editor.selectController.unSelectAll();
  editor.cursorController.setCursorPosition(999, 999);
  check(file.row === 2 && file.column === 5, 'Cursor boundaries');
  editor.bottomBar.refresh();
  check(Boolean(editor.bottomBar.cursorOBJ.textContent), 'Bottom bar cursor');

  let accepted;
  const panel = editor.quickPanel;
  panel.open({ items: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], onAccept: item => { accepted = item.id; } });
  const key = key => panel.handleKeyDown({ key, preventDefault() {}, stopPropagation() {} });
  key('ArrowDown'); key('ArrowUp');
  panel.input.value = 'beta'; panel.handleInput();
  check(panel.session.visibleItems.length === 1, 'Quick panel filter');
  key('Enter'); check(accepted === 'b' && !panel.isOpen(), 'Quick panel accept');
  panel.open({ items: [] }); key('Escape'); check(!panel.isOpen(), 'Quick panel Escape');
  editor.keyBinding.control_open_command();
  const paletteItems = Array.from(panel.session.options.items || []);
  const lspPaletteItems = paletteItems.filter((item) => String(item.id).startsWith('lsp_'));
  check(lspPaletteItems.length === 11, 'Command palette exposes 11 language server actions');
  for (const action of ['lsp_completion', 'lsp_hover', 'lsp_signature_help']) {
    check(!lspPaletteItems.some((item) => item.id === action), `${action} stays out of the palette`);
  }
  check(
    lspPaletteItems.some((item) => item.id === 'lsp_format_document' && item.label === 'Language Server: Format Document'),
    'Format Document palette command',
  );
  check(
    lspPaletteItems.some((item) => item.id === 'lsp_show_problems' && item.label === 'Language Server: Show Problems'),
    'Show Problems palette command',
  );
  panel.close();
  const completionWidget = editor.lspController.completionWidget;
  completionWidget.show({
    items: [
      { label: 'Alpha', detail: '(method) Greeter.greet(value: string): boolean', source: 'typescript-language-server' },
      { label: 'Beta', detail: 'const flag: boolean', source: 'typescript-language-server' },
      { label: 'Delta', detail: 'var AbortController: { new (): AbortController; prototype: AbortController; }', source: 'typescript-language-server' },
      { label: 'Gamma', detail: null, source: 'typescript-language-server' },
    ],
    prefix: '',
    session: { file: editor.tabManager.activeFile, interactionMode: 'explicit' },
    anchorRect: null,
  });
  check(Boolean(completionWidget.element.querySelector('.lsp-completion-label')), 'Completion label');
  const completionAnnotations = Array.from(
    completionWidget.element.querySelectorAll('.lsp-completion-annotation'),
    (node) => node.textContent,
  );
  check(
    completionAnnotations.length === 3 &&
      completionAnnotations[0] === 'Greeter' &&
      completionAnnotations[1] === 'boolean' &&
      completionAnnotations[2] === 'AbortController',
    'Completion methods show their class and variables their type',
  );
  check(!completionWidget.element.querySelector('.lsp-completion-source'), 'Completion hides the server name');
  const completionRowBefore = editor.tabManager.activeFile.row;
  editor.editorOBJ.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  check(completionWidget.selectedIndex === 1, 'Completion consumes arrow navigation');
  check(editor.tabManager.activeFile.row === completionRowBefore, 'Completion navigation keeps the caret in place');
  editor.editorOBJ.dispatchEvent(new PointerEvent('pointerleave'));
  check(completionWidget.isVisible, 'Pointer leaving the editor keeps completion open');
  editor.editorOBJ.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  check(!completionWidget.isVisible, 'Clicking outside dismisses completion');
  completionWidget.show({
    items: [{ label: 'Gamma', detail: 'third detail' }],
    prefix: '',
    session: { file: editor.tabManager.activeFile },
    anchorRect: null,
  });
  panel.open({ items: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }], onAccept: () => {} });
  panel.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  check(!completionWidget.isVisible, 'Quick panel takes over completion keys');
  check(panel.session?.selectedIndex === 1, 'Quick panel still handles arrow navigation');
  panel.close();
  completionWidget.show({
    items: [],
    prefix: '',
    session: { file: editor.tabManager.activeFile },
    anchorRect: null,
  });
  check(
    completionWidget.element.querySelector('.lsp-completion-empty')?.textContent === 'No suggestions',
    'Empty completion menu shows No suggestions',
  );
  check(
    completionWidget.handleKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} }) === false,
    'Empty completion leaves Enter to the editor',
  );
  completionWidget.show({
    items: [],
    prefix: '',
    session: { file: editor.tabManager.activeFile, interactionMode: 'explicit' },
    anchorRect: null,
  });
  check(
    completionWidget.handleKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }) === true,
    'Empty completion Escape closes the list',
  );
  check(!completionWidget.isVisible, 'Empty completion list is closed after Escape');
  const problemsPanel = new ProblemsPanel(editor, editor.lspController);
  problemsPanel.render([{
    path: `${editor.fileExplorer.rootPath}/main.ts`,
    uri: 'file:///main.ts',
    diagnostics: [
      {
        severity: 1,
        message: 'Type error',
        source: 'typescript',
        serverName: 'typescript-language-server',
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
      },
      {
        severity: 2,
        message: 'Unused variable',
        source: 'eslint',
        serverName: 'eslint-language-server',
        code: 'no-unused-vars',
        range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } },
      },
    ],
  }]);
  const problemRows = Array.from(problemsPanel.list.querySelectorAll('.problem-row'));
  const problemMetas = problemRows.map((row) =>
    row.querySelector('.problem-meta')?.textContent || '',
  );
  check(
    problemMetas.length === 2 && problemMetas[0] === '1:1',
    'Problems show the position without a code when the diagnostic has none',
  );
  check(
    !problemMetas[0].includes('typescript') &&
      !problemMetas[0].includes('typescript-language-server'),
    'Problems metadata omits diagnostic.source and diagnostic.serverName',
  );
  check(
    problemMetas[1] === '2:3 · no-unused-vars' &&
      !problemMetas[1].includes('eslint') &&
      !problemMetas[1].includes('eslint-language-server'),
    'Problems keep the diagnostic code and position without source or server name',
  );
  check(
    problemsPanel.lastEntries[0].diagnostic.source === 'typescript' &&
      problemsPanel.lastEntries[0].diagnostic.serverName === 'typescript-language-server' &&
      problemsPanel.lastEntries[1].diagnostic.source === 'eslint' &&
      problemsPanel.lastEntries[1].diagnostic.serverName === 'eslint-language-server',
    'Problems retain source and serverName on their internal diagnostic entries',
  );
  const settingsView = editor.getSettingsView();
  const settingsCategories = Array.from(
    settingsView.nav.querySelectorAll('.settings-nav-item'),
    (node) => node.textContent,
  );
  check(
    settingsView.openCategory('Language Manager') === false &&
      !settingsCategories.includes('Language Manager'),
    'Legacy Language Manager settings category is gone',
  );
  check(settingsCategories.includes('Git'), 'Git settings category is available');
  check(settingsView.openCategory('Git') === true, 'Git settings category opens');
  const gitPathButton = settingsView.content.querySelector('#setting-git-path');
  const gitBranchButton = settingsView.content.querySelector('#setting-git-mainBranch');
  check(Boolean(gitPathButton), 'Git settings expose the executable path');
  check(Boolean(gitBranchButton), 'Git settings expose the main branch');
  check(
    settingsView.content.querySelector('.settings-page-description')?.textContent.includes('Git'),
    'Git settings describe their purpose',
  );
  gitPathButton.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  check(
    editor.quickPanel.isOpen('setting-path-git-path'),
    'Git path opens the quick panel input',
  );
  check(
    editor.quickPanel.browseButton?.hidden === false,
    'Git path input exposes a browse action',
  );
  editor.quickPanel.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  gitBranchButton.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  check(
    editor.quickPanel.isOpen('setting-path-git-mainBranch'),
    'Set main branch opens the quick panel input',
  );
  check(
    editor.quickPanel.title.textContent === 'Set Git Main Branch',
    'Set main branch prompt is named for Git',
  );
  check(
    editor.quickPanel.browseButton?.hidden === true,
    'Non-path quick inputs hide the browse action',
  );
  editor.quickPanel.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  check(settingsView.openCategory('Editor') === true, 'Editor settings category opens');
  check(
    !settingsView.content.querySelector('#setting-git-path'),
    'Editor settings no longer expose the Git path',
  );
  const tabWidthButton = settingsView.content.querySelector('#setting-editor-tabWidth');
  check(Boolean(tabWidthButton) && tabWidthButton.tagName === 'BUTTON', 'Tab Width renders an action control');
  check(
    !settingsView.content.querySelector('#setting-editor-tabWidth-trigger'),
    'Tab Width no longer renders an inline dropdown',
  );
  const tabWidthValue = tabWidthButton.querySelector('.setting-select-value');
  check(
    Boolean(tabWidthValue) && tabWidthValue.textContent.trim().length > 0,
    'Tab Width shows its current value',
  );
  const tabWidthArrow = tabWidthButton.querySelector('.setting-select-arrow');
  check(
    Boolean(tabWidthArrow) &&
      getComputedStyle(tabWidthArrow).justifySelf === 'end',
    'Tab Width arrow is right-aligned like dropdown controls',
  );
  tabWidthButton.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  check(
    editor.quickPanel.isOpen('config-space'),
    'Tab Width opens the shared tab size picker',
  );
  check(
    editor.quickPanel.title.textContent === 'Select Tab Size',
    'Tab Width picker matches the bottom bar picker',
  );
  editor.quickPanel.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  check(problemsPanel.summary.textContent.startsWith('1 error'), 'Problems summary counts errors');
  problemsPanel.destroy();
  await editor.bottomPanelManager.openPanel('problems');
  check(
    editor.bottomPanelManager.killButton.hidden === true,
    'Problems tab hides the delete button',
  );
  editor.bottomPanelManager.closePanel();
  for (const id of ['file-explorer', 'search', 'agent']) {
    const menu = editor.sidebarManager.menus.get(id);
    check(Boolean(menu), `Sidebar registration: ${id}`);
    editor.sidebarManager.openMenu(id); check(menu.isOpen, `Sidebar open: ${id}`);
    editor.sidebarManager.toggleMenu(id); check(!menu.isOpen, `Sidebar toggle: ${id}`);
  }

  const container = document.createElement('div'); document.body.append(container);
  const markdown = new MarkdownRenderer({ getHighlightController: () => editor.highlightController });
  markdown.render('# Title\n**bold**\n- item\n\n<h1>Agent HTML stays text</h1>\n<script>window.__nceXss = true</script>\n[jump](javascript:alert(1))\n[web](https://example.com)\n[mail](mailto:test@example.com)\n![image](https://example.com/x.png)\n```javascript\nconst value = 1;\n```', container);
  check(container.querySelector('h1')?.textContent === 'Title', 'Markdown heading');
  check(!Array.from(container.querySelectorAll('h1')).some(node => node.textContent === 'Agent HTML stays text'), 'Agent raw HTML remains strict');
  check(container.querySelector('strong')?.textContent === 'bold', 'Markdown bold');
  check(Boolean(container.querySelector('li')), 'Markdown list');
  check(!container.querySelector('script,img') && !window.__nceXss, 'Markdown XSS and images');
  check(!container.querySelector('a[href^="javascript:"]'), 'Unsafe link');
  check(Boolean(container.querySelector('a[href="https://example.com"]')) && Boolean(container.querySelector('a[href="mailto:test@example.com"]')), 'Safe links');
  const deadline = Date.now() + 5000;
  while (!container.querySelector('[class*="nsh-"]') && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  check(Boolean(container.querySelector('[class*="nsh-"]')), 'Markdown JS highlighting');
  container.remove();

  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const createdMarkdownUrls = [];
  const revokedMarkdownUrls = [];
  const markdownImageReferences = [];
  URL.createObjectURL = function (blob) {
    const url = originalCreateObjectURL.call(URL, blob);
    createdMarkdownUrls.push(url);
    return url;
  };
  URL.revokeObjectURL = function (url) {
    revokedMarkdownUrls.push(url);
    return originalRevokeObjectURL.call(URL, url);
  };
  try {
    const previewContainer = document.createElement('div');
    previewContainer.className = 'markdown-preview-content';
    document.body.append(previewContainer);
    const preview = new MarkdownRenderer({
      readImageFile: async (reference, context) => {
        markdownImageReferences.push({ reference, context });
        return {
          success: true,
          mimeType: 'image/png',
          data: Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='), value => value.charCodeAt(0)),
        };
      },
    });
    const readme = `<p align="center"><img src="./assets/logo/NCE/dark-logo.png" alt="NCE" width="96" onerror="alert(1)" style="position:fixed" data-random="bad"></p>

<h1 align="center">NCE</h1>

<p align="center"><strong>A lightweight editor</strong></p>

## About

**NCE** is a code editor.

- Fast
- Simple

![Markdown Logo](./assets/logo/NCE/dark-logo.png)

Run \`npm install\`.

<pre><code class="language-js">const value = 1;</code></pre>

<script>window.__nceXss = true</script><iframe src="https://evil.example"></iframe>
<a href="javascript:alert(1)">bad</a><a href="https://github.com/">good</a>
<img src="https://tracking.example/pixel.png" alt="remote" width="calc(100%)">`;
    preview.render(readme, previewContainer, {
      mode: MarkdownRenderer.MODES.WORKSPACE_PREVIEW,
      sourcePath: '/project/README.md',
      workspaceRoot: '/project',
    });
    const waitFor = async (condition, message) => {
      const expires = Date.now() + 2000;
      while (!condition() && Date.now() < expires) await new Promise(resolve => setTimeout(resolve, 10));
      check(condition(), message);
    };
    await waitFor(() => previewContainer.querySelectorAll('img[src^="blob:"]').length === 2, 'Markdown local images load through blob URLs');
    check(previewContainer.querySelector('p[align="center"] img[width="96"]'), 'README HTML image and alignment survive sanitization');
    check(previewContainer.querySelector('h1[align="center"]')?.textContent === 'NCE', 'README HTML heading is rendered');
    check(previewContainer.querySelector('strong')?.textContent === 'A lightweight editor', 'README inline HTML formatting is rendered');
    check(previewContainer.querySelector('h2')?.textContent === 'About' && previewContainer.querySelectorAll('li').length === 2, 'Markdown headings and lists still render');
    check(!getComputedStyle(previewContainer).fontFamily.includes('JetBrains Mono'), 'Markdown document uses a sans-serif font');
    check(getComputedStyle(previewContainer.querySelector('h1')).borderBottomStyle === 'solid', 'README title has its document divider');
    check(getComputedStyle(previewContainer.querySelector('code')).fontFamily.includes('monospace'), 'Code remains monospace inside the document');
    check(!previewContainer.querySelector('script,iframe,[onerror],[style],[data-random]') && !window.__nceXss, 'Unsafe HTML and attributes are removed');
    check(!previewContainer.querySelector('a[href^="javascript:"]'), 'Workspace preview blocks unsafe links');
    check(previewContainer.querySelector('a[href="https://github.com/"][target="_blank"][rel="noopener noreferrer"]'), 'Workspace preview keeps safe external links isolated');
    check(!previewContainer.querySelector('img[src^="https://"],img[src^="data:"],img[src^="file:"]'), 'Remote and dangerous image sources never reach the DOM');
    check(markdownImageReferences.length === 2 && markdownImageReferences.every(({ reference, context }) => reference === './assets/logo/NCE/dark-logo.png' && context.sourcePath === '/project/README.md' && context.workspaceRoot === '/project'), 'Both Markdown and HTML images use the source-aware local image API');

    preview.render('![second](./second.png)', previewContainer, {
      mode: MarkdownRenderer.MODES.WORKSPACE_PREVIEW,
      sourcePath: '/project/README.md',
      workspaceRoot: '/project',
    });
    await waitFor(() => previewContainer.querySelector('img[src^="blob:"]')?.alt === 'second', 'Markdown preview rerenders the latest image');
    check(createdMarkdownUrls.length === 3 && revokedMarkdownUrls.includes(createdMarkdownUrls[0]) && revokedMarkdownUrls.includes(createdMarkdownUrls[1]), 'Rerender releases the previous image Blob URLs');
    preview.destroy(previewContainer);
    check(revokedMarkdownUrls.includes(createdMarkdownUrls[2]), 'Destroy releases the active image Blob URL');
    previewContainer.remove();
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }

  const updateContainer = document.createElement('div');
  document.body.append(updateContainer);
  const updateContexts = [];
  const updateRenderer = new MarkdownRenderer({
    readImageFile: async (_reference, context) => {
      updateContexts.push(context);
      return {
        success: true,
        mimeType: 'image/png',
        data: Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='), value => value.charCodeAt(0)),
      };
    },
  });
  const unchangedMarkdown = '![context](./asset.png)';
  updateRenderer.render(unchangedMarkdown, updateContainer, {
    mode: MarkdownRenderer.MODES.WORKSPACE_PREVIEW,
    sourcePath: '/project/README.md',
    workspaceRoot: '/project',
  });
  const waitForUpdate = async () => {
    const expires = Date.now() + 2000;
    while (updateContexts.length < 1 && Date.now() < expires) await new Promise(resolve => setTimeout(resolve, 10));
    check(updateContexts.length === 1, 'Initial workspace image request completes');
  };
  await waitForUpdate();
  updateRenderer.update(unchangedMarkdown, updateContainer, {
    sourcePath: '/project/docs/README.md',
  });
  const updatedExpires = Date.now() + 2000;
  while (updateContexts.length < 2 && Date.now() < updatedExpires) await new Promise(resolve => setTimeout(resolve, 10));
  check(updateContexts.length === 2 && updateContexts[1].sourcePath === '/project/docs/README.md', 'Update rerenders identical Markdown when its source path changes');
  updateRenderer.destroy(updateContainer);
  updateContainer.remove();

  const raceContainer = document.createElement('div');
  document.body.append(raceContainer);
  const pendingImages = new Map();
  const raceRenderer = new MarkdownRenderer({
    readImageFile: (reference) => new Promise(resolve => pendingImages.set(reference, resolve)),
  });
  raceRenderer.render('![old](./old.png)', raceContainer, { mode: MarkdownRenderer.MODES.WORKSPACE_PREVIEW, sourcePath: '/project/README.md', workspaceRoot: '/project' });
  raceRenderer.render('![new](./new.png)', raceContainer, { mode: MarkdownRenderer.MODES.WORKSPACE_PREVIEW, sourcePath: '/project/README.md', workspaceRoot: '/project' });
  const imageData = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='), value => value.charCodeAt(0));
  pendingImages.get('./new.png')({ success: true, mimeType: 'image/png', data: imageData });
  await new Promise(resolve => setTimeout(resolve, 20));
  pendingImages.get('./old.png')({ success: true, mimeType: 'image/png', data: imageData });
  await new Promise(resolve => setTimeout(resolve, 20));
  check(raceContainer.querySelector('img')?.alt === 'new' && raceContainer.querySelector('img')?.getAttribute('src')?.startsWith('blob:'), 'Late image response cannot replace the current preview');
  raceRenderer.destroy(raceContainer);
  raceContainer.remove();
  file.isSaved = true;
  await editor.tabManager.closeFile(file.id);
  return true;
};
