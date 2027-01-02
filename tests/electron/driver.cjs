const { app, clipboard, dialog, safeStorage, screen, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { editorReadyExpression, waitForCondition } = require("./wait-for-condition.cjs");
const [directory, phase] = process.argv.slice(2);
if (
  !directory ||
  !path.isAbsolute(directory) ||
  !fs.existsSync(path.join(directory, ".nce-smoke"))
)
  throw Error("Temporary smoke directory required");
app.setPath("userData", path.join(directory, "profile"));
app.setPath("sessionData", path.join(directory, "session"));
app.disableHardwareAcceleration();
const target = path.join(directory, "smoke.js");
dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
dialog.showMessageBox = async () => ({ response: 2 });
let pendingFolderSelection = null;
let pendingFileSelection = null;
dialog.showOpenDialog = async (_window, options = {}) => {
  if (options?.properties?.includes("openFile") && pendingFileSelection) {
    const filePaths = [pendingFileSelection];
    pendingFileSelection = null;
    return { canceled: false, filePaths };
  }
  if (options?.properties?.includes("openDirectory") && pendingFolderSelection) {
    const filePaths = [pendingFolderSelection];
    pendingFolderSelection = null;
    return { canceled: false, filePaths };
  }
  return { canceled: true, filePaths: [] };
};
const timer = setTimeout(() => {
  console.error("Electron smoke timed out");
  app.exit(1);
}, 90000);
const appRoot = process.env.NCE_BENCH_APP_ROOT || path.resolve(__dirname, "../..");
const { App } = require(path.join(appRoot, "dist/ts/App.js"));
const nce = new App();
function findMenuItem(menu, label) {
  for (const item of menu?.items || []) {
    if (item.label === label) return item;
    const nested = findMenuItem(item.submenu, label);
    if (nested) return nested;
  }
  return null;
}
function traceStep(description) {
  console.error(`[electron-smoke] ${phase}: ${description}`);
}
if (phase === "no-nsh")
  nce.nsh.start = async () => {
    throw Error("Injected NSH startup failure");
  };
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const local = /^(file:|devtools:|ws:\/\/127\.0\.0\.1:)/.test(details.url);
    done({ cancel: !local });
  });
  const waitWindow = setInterval(async () => {
    const activeWindow = nce.window;
    const win = activeWindow?.window;
    if (!win || !activeWindow.rendererReady) return;
    clearInterval(waitWindow);
    try {
      const run = async (code) => {
        try {
          return await win.webContents.executeJavaScript(code);
        } catch (error) {
          throw new Error(
            `Renderer smoke expression failed: ${error?.message || error}\nExpression: ${String(code).slice(0, 240)}`,
            { cause: error },
          );
        }
      };
      // Workspace ownership is granted by the native folder dialog, so smoke
      // switches must go through it instead of handing paths to the watcher.
      const selectWorkspace = async (folderPath) => {
        pendingFolderSelection = folderPath;
        return run("editor.fileExplorer.selectFolder()");
      };
      const authorizeWorkspace = async (folderPath) => {
        pendingFolderSelection = folderPath;
        return run("window.api.selectFolder()");
      };
      const authorizeFile = async (filePath) => {
        pendingFileSelection = filePath;
        return run("window.api.selectFile()");
      };
      assert.equal(
        await run(
          'Boolean(window.api && editor && document.querySelector(".file-manager"))',
        ),
        true,
      );
      assert.deepEqual(await run(`(async () => ({
        trash: await window.api.moveToTrash(null),
        permanent: await window.api.permanentlyDelete(null),
        legacyDelete: typeof window.api.deleteEntry,
      }))()`), {
        trash: { success: false, code: "INVALID_PATH", error: "Invalid file path or arguments." },
        permanent: { success: false, code: "INVALID_PATH", error: "Invalid file path or arguments." },
        legacyDelete: "undefined",
      });
      assert.equal(
        await run(`(async () => {
          const regular = await document.fonts.load('16px "uicons-regular-rounded"', '\\uf153');
          const brands = await document.fonts.load('16px "uicons-brands"', '\\uf178');
          return regular.some(font => font.family === 'uicons-regular-rounded') &&
            brands.some(font => font.family === 'uicons-brands');
        })()`),
        true,
        "Flaticon regular and brand WOFF2 fonts load in Chromium",
      );
      // The main-process preload handshake can complete before asynchronous
      // session restoration, especially on Windows CI. Do not snapshot
      // activeFile or dispatch shortcuts while startup is still mutating it.
      await waitForCondition(
        async () => (await run(editorReadyExpression)) === true,
        {
          timeout: 10000,
          description: "editor session restoration to finish",
        },
      );
      traceStep("renderer initialized");
      if (phase !== "write" && phase !== "multiwindow" && phase !== "benchmark" && phase !== "notifications" && phase !== "source-control" && phase !== "explorer-highlight" && phase !== "search" && phase !== "version-manager" && phase !== "run" && phase !== "typing" && phase !== "agent-navigation" && phase !== "folding" && phase !== "folding-session-save" && phase !== "folding-session-restore") {
        await waitForCondition(
          async () => (await run(`typeof AgentSidebar !== "undefined" &&
            editor.agentSidebar instanceof AgentSidebar &&
            editor.agentSidebar.isOpen &&
            editor.sidebarManager.rightActiveMenu === editor.agentSidebar &&
            editor.agentSidebar.sessionListView?.root?.isConnected &&
            (editor.agentSidebar.navigationView === "list"
              ? editor.agentSidebar.messagesScroller === null
              : editor.agentSidebar.messagesScroller?.vScroller?._destroyed === false)`)) === true,
          {
            timeout: 10000,
            description: "restored Agent sidebar to finish lazy initialization",
          },
        );
      }
      assert.equal(win.isVisible(), true);
      win.webContents.setBackgroundThrottling?.(false);
      const prefs = win.webContents.getLastWebPreferences();
      assert.equal(prefs.sandbox, true);
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
      assert.equal(win.webContents.isDevToolsOpened(), false);
      assert.equal(
        await nce.window.executeWindowCommand("view.devtools"),
        false,
      );
      if (phase === "benchmark") {
        const benchmarkFileId = await run(`editor.tabManager.createEmptyFile().id`);
        await waitForCondition(
          async () => (await run(`editor.tabManager.activeFile?.id === ${JSON.stringify(benchmarkFileId)} &&
            editor.tabManager.activeFile?.isLoaded === true &&
            editor.tabManager.activeFile?.lines?.length === 1`)) === true,
          { description: "benchmark document to finish loading" },
        );
        const report = await run(`(async () => {
          const file = editor.tabManager.activeFile;
          const lineCount = 2000;
          const source = Array.from({ length: lineCount }, (_, index) =>
            \`const value\${String(index).padStart(6, "0")} = \${index};\`,
          ).join("\\n");
          editor.cursorController.setCursorPosition(1, 0);
          if (!editor.writerController.write(source)) throw Error("Could not load benchmark source");
          editor.historyController.clear(file);
          editor.historyController.markSaved(file);
          const supportsMultiCursor = typeof editor.multiCursorController?.setSelections === "function";
          const cursorCounts = supportsMultiCursor ? [1, 10, 100, 500, 1000] : [1];
          const warmups = 1;
          const samples = 15;
          const percentile = (values, ratio) => {
            const sorted = [...values].sort((left, right) => left - right);
            return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
          };
          const flushFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const results = [];
          let rendererHeapBeforeBytes = performance.memory?.usedJSHeapSize ?? null;
          for (const cursorCount of cursorCounts) {
            const latenciesMs = [];
            let renderedCarets = 0;
            let renderedSelections = 0;
            for (let iteration = 0; iteration < warmups + samples; iteration++) {
              const selections = Array.from({ length: cursorCount }, (_, index) => {
                const row = cursorCount === 1
                  ? 1
                  : 1 + Math.floor(index * (lineCount - 1) / (cursorCount - 1));
                const column = Math.floor(file.lines[row - 1].getText().length / 2);
                return {
                  id: index + 1,
                  anchor: { row, column },
                  active: { row, column },
                  preferredVisualColumn: column,
                };
              });
              if (supportsMultiCursor) {
                editor.multiCursorController.setSelections(selections, {
                  file,
                  primaryId: 1,
                  render: true,
                });
              } else {
                editor.cursorController.setCursorPosition(
                  selections[0].active.row,
                  selections[0].active.column,
                );
              }
              await flushFrame();
              const started = performance.now();
              if (!editor.writerController.write("x")) throw Error(\`Typing failed at \${cursorCount} cursors\`);
              const latency = performance.now() - started;
              renderedCarets = editor.multiCursorController?.renderedCarets || 0;
              renderedSelections = editor.multiCursorController?.renderedSelections || 0;
              if (iteration >= warmups) latenciesMs.push(latency);
              if (!(await editor.historyController.undo())) throw Error("Benchmark undo failed");
            }
            results.push({
              cursors: cursorCount,
              samples,
              medianTypingMs: Number(percentile(latenciesMs, 0.5).toFixed(3)),
              p95TypingMs: Number(percentile(latenciesMs, 0.95).toFixed(3)),
              visibleSecondaryCarets: renderedCarets,
              visibleSelectionSegments: renderedSelections,
              pooledCaretNodes: document.querySelectorAll(".editor-secondary-caret").length,
              pooledSelectionNodes: document.querySelectorAll(".editor-secondary-selection").length,
            });
          }
          const singleCursorOperations = [];
          const operationSamples = 15;
          const row = Math.floor(lineCount / 2);
          const column = Math.floor(file.lines[row - 1].getText().length / 2);
          for (const operation of ["typing", "backspace", "enter", "undo"]) {
            const latenciesMs = [];
            for (let iteration = 0; iteration < operationSamples; iteration++) {
              if (supportsMultiCursor) {
                editor.multiCursorController.setSelections([{
                  id: 1,
                  anchor: { row, column },
                  active: { row, column },
                  preferredVisualColumn: column,
                }], { file, primaryId: 1, render: true });
              }
              editor.cursorController.setCursorPosition(row, column);
              await flushFrame();
              if (operation === "undo") {
                if (!editor.writerController.write("u")) throw Error("Could not prepare single-cursor undo");
                await flushFrame();
                const started = performance.now();
                if (!(await editor.historyController.undo())) throw Error("Single-cursor undo failed");
                latenciesMs.push(performance.now() - started);
                continue;
              }
              const started = performance.now();
              const changed = operation === "backspace"
                ? editor.writerController.delete(column, row)
                : editor.writerController.write(operation === "enter" ? "\\n" : "u");
              if (!changed) throw Error(\`Single-cursor \${operation} failed\`);
              latenciesMs.push(performance.now() - started);
              if (!(await editor.historyController.undo())) throw Error(\`Single-cursor \${operation} undo failed\`);
            }
            singleCursorOperations.push({
              operation,
              samples: operationSamples,
              medianMs: Number(percentile(latenciesMs, 0.5).toFixed(3)),
              p95Ms: Number(percentile(latenciesMs, 0.95).toFixed(3)),
            });
          }
          const monoCursorMovement = (() => {
            const multi = editor.multiCursorController;
            const movementSamples = 15;
            const movementWarmups = 1;
            const movementsPerSample = 250;
            const movementLatenciesMs = [];
            let movementColumn = column;
            const moveMonoCursor = () => {
              movementColumn = movementColumn === column ? column + 1 : column;
              editor.cursorController.setCursorPosition(row, movementColumn, {
                emitEvent: false,
                ensureVisible: false,
              });
            };
            if (supportsMultiCursor) {
              multi.setSelections([{
                id: 1,
                anchor: { row, column },
                active: { row, column },
                preferredVisualColumn: column,
              }], { file, primaryId: 1, render: false });
            }
            editor.cursorController.setCursorPosition(row, column, {
              emitEvent: false,
              ensureVisible: false,
            });
            for (let iteration = 0; iteration < movementWarmups + movementSamples; iteration++) {
              const started = performance.now();
              for (let move = 0; move < movementsPerSample; move++) moveMonoCursor();
              const perMovementMs = (performance.now() - started) / movementsPerSample;
              if (iteration >= movementWarmups) movementLatenciesMs.push(perMovementMs);
            }

            let normalizeSelectionsCalls = null;
            let overlayRefreshCalls = null;
            if (supportsMultiCursor) {
              normalizeSelectionsCalls = 0;
              overlayRefreshCalls = 0;
              const normalizeSelections = multi.normalizeSelections;
              const refreshOverlays = multi.refreshOverlays;
              multi.normalizeSelections = function (...args) {
                normalizeSelectionsCalls++;
                return normalizeSelections.apply(this, args);
              };
              multi.refreshOverlays = function (...args) {
                overlayRefreshCalls++;
                return refreshOverlays.apply(this, args);
              };
              try {
                for (let move = 0; move < 100; move++) moveMonoCursor();
              } finally {
                multi.normalizeSelections = normalizeSelections;
                multi.refreshOverlays = refreshOverlays;
              }
            }
            return {
              samples: movementSamples,
              movementsPerSample,
              medianMsPerMovement: Number(percentile(movementLatenciesMs, 0.5).toFixed(4)),
              p95MsPerMovement: Number(percentile(movementLatenciesMs, 0.95).toFixed(4)),
              profileMovements: supportsMultiCursor ? 100 : null,
              normalizeSelectionsCalls,
              overlayRefreshCalls,
            };
          })();
          const scrollLatenciesMs = [];
          for (let index = 0; index < 30; index++) {
            const target = index % 2 === 0 ? lineCount - 1 - index : index;
            const started = performance.now();
            editor.lineController.scrollTo(target);
            await flushFrame();
            scrollLatenciesMs.push(performance.now() - started);
          }
          const rendererHeapAfterBytes = performance.memory?.usedJSHeapSize ?? null;
          return {
            benchmark: supportsMultiCursor
              ? "NCE Electron renderer single- and multi-cursor editing"
              : "NCE Electron renderer pre-multi-cursor baseline",
            supportsMultiCursor,
            lineCount,
            warmups,
            samples,
            operationSamples,
            singleCursorOperations,
            monoCursorMovement,
            rendererHeapBeforeBytes,
            rendererHeapAfterBytes,
            scrollToP95Ms: Number(percentile(scrollLatenciesMs, 0.95).toFixed(3)),
            results,
          };
        })()`);
        report.electron = process.versions.electron;
        report.chromium = process.versions.chrome;
        fs.writeFileSync(
          path.join(directory, "multi-cursor-benchmark.json"),
          JSON.stringify(report, null, 2),
        );
        fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
        await nce.requestQuitAll();
        return;
      }
      if (phase === "folding") {
        const foldingPath = path.join(directory, "folding-smoke.js");
        const foldingSource = [
          "function outer() { // " + "x".repeat(160),
          "  const ready = true;",
          "  if (ready) {",
          "    run();",
          "  }",
          "}",
          "const after = true;",
        ].join("\n");
        fs.writeFileSync(foldingPath, foldingSource);
        assert.equal(await authorizeFile(foldingPath), foldingPath);
        await run(`(async () => {
          const manager = editor.tabManager;
          const file = new FileNode(editor, manager.getNextID(), "folding-smoke.js", ${JSON.stringify(foldingPath)});
          await manager.openFile(file);
          return true;
        })()`);
        await waitForCondition(
          async () => (await run(`editor.tabManager.activeFile?.path === ${JSON.stringify(foldingPath)} &&
            editor.tabManager.activeFile?.isLoaded === true &&
            Boolean(editor.foldingController.getRangeStartingAt(0))`)) === true,
          { description: "folding fixture to open and detect its local ranges" },
        );

        const initial = await run(`(() => {
          const file = editor.tabManager.activeFile;
          const source = file.serializeContent();
          const lineCount = editor.lineController.getDisplayLineCount();
          const ordinaryLine = document.querySelector('.line-numbers .line-el[data-line="1"] .editor-fold-chevron');
          const foldButton = document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron');
          const foldChevronOpacities = [...document.querySelectorAll('.line-numbers .editor-fold-chevron.is-foldable')]
            .map(button => getComputedStyle(button).opacity);
          const foldChevronInlineOpacities = [...document.querySelectorAll('.line-numbers .editor-fold-chevron.is-foldable')]
            .map(button => button.style.opacity);
          const firstNumber = document.querySelector('.line-numbers .line-el[data-line="0"] .editor-line-number-value');
          const longerNumber = document.querySelector('.line-numbers .line-el[data-line="6"] .editor-line-number-value');
          const firstChevron = document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron');
          const longerChevron = document.querySelector('.line-numbers .line-el[data-line="6"] .editor-fold-chevron');
          const previousLongerNumber = longerNumber.textContent;
          longerNumber.textContent = '1000';
          const firstNumberRect = firstNumber.getBoundingClientRect();
          const longerNumberRect = longerNumber.getBoundingClientRect();
          const firstChevronRect = firstChevron.getBoundingClientRect();
          const longerChevronRect = longerChevron.getBoundingClientRect();
          longerNumber.textContent = previousLongerNumber;
          return {
            lineCount,
            ordinaryHasChevron: ordinaryLine?.classList.contains('is-foldable') === true,
            parentFoldable: foldButton?.classList.contains('is-foldable') === true,
            foldChevronOpacities,
            foldChevronInlineOpacities,
            chevronAfterNumber: Boolean(firstNumber.compareDocumentPosition(firstChevron) &
              Node.DOCUMENT_POSITION_FOLLOWING) && firstNumberRect.right <= firstChevronRect.left,
            chevronsAligned: Math.abs(firstChevronRect.left - longerChevronRect.left) <= 1,
            chevronGap: firstChevronRect.left - firstNumberRect.right,
            longerNumberWidth: longerNumberRect.width,
            gutterZIndex: Number.parseInt(getComputedStyle(editor.lineNumberOutput).zIndex, 10),
            guideZIndex: Number.parseInt(getComputedStyle(editor.indentationGuideOutput).zIndex, 10),
            isSaved: file.isSaved,
            source,
            baseX: editor.baseX,
          };
        })()`);
        assert.equal(initial.lineCount, 7);
        assert.equal(initial.ordinaryHasChevron, false);
        assert.equal(initial.parentFoldable, true);
        assert.ok(initial.foldChevronOpacities.length >= 2 &&
          initial.foldChevronOpacities.every(opacity => opacity === '1') &&
          initial.foldChevronInlineOpacities.every(opacity => opacity === '1'),
        `all foldable chevrons stay visible without hover: ${JSON.stringify(initial.foldChevronInlineOpacities)}`);
        assert.equal(initial.chevronAfterNumber, true, 'the real chevron follows the line number in the gutter');
        assert.equal(initial.chevronsAligned, true, 'chevrons share one x position across short and long line numbers');
        assert.ok(initial.chevronGap >= 0 && initial.chevronGap <= 3,
          `line number and chevron keep a compact gap: ${JSON.stringify(initial)}`);
        assert.ok(initial.longerNumberWidth > 2 * initial.chevronGap,
          `the alignment check uses a visibly longer line number: ${JSON.stringify(initial)}`);
        assert.ok(initial.gutterZIndex > initial.guideZIndex,
          `chevrons remain above indentation guides: ${JSON.stringify(initial)}`);
        assert.equal(initial.isSaved, true);

        const hoverTarget = await run(`(() => {
          const number = document.querySelector('.line-numbers .line-el[data-line="0"] .editor-line-number-value');
          const rect = number.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
            codeX: editor.output.getBoundingClientRect().left, baseX: editor.baseX,
            chevronColor: getComputedStyle(number.parentElement.querySelector('.editor-fold-chevron')).color };
        })()`);
        win.webContents.sendInputEvent({
          type: 'mouseMove', x: Math.round(hoverTarget.x), y: Math.round(hoverTarget.y),
        });
        await waitForCondition(
          async () => (await run(`(() => {
            const button = document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron');
            return getComputedStyle(button).opacity === '1' &&
              getComputedStyle(button).color !== ${JSON.stringify(hoverTarget.chevronColor)};
          })()`)) === true,
          { description: "line number and folding chevron to share one hover state" },
        );
        assert.deepEqual(await run(`({ codeX: editor.output.getBoundingClientRect().left, baseX: editor.baseX })`),
          { codeX: hoverTarget.codeX, baseX: hoverTarget.baseX },
          'gutter hover does not move the code or overlays');

        await run(`document.querySelector('.line-numbers .line-el[data-line="2"] .editor-fold-chevron').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 5")) === true,
          { description: "nested code block to fold" },
        );
        await run(`document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 2")) === true,
          { description: "parent code block to fold" },
        );
        await waitForCondition(
          async () => (await run(`Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]'))`)) === true,
          { description: "folded parent line to receive its ellipsis" },
        );
        const awayFromGutter = await run(`({ x: Math.max(0, innerWidth - 8), y: Math.max(0, innerHeight - 8) })`);
        win.webContents.sendInputEvent({
          type: 'mouseMove', x: awayFromGutter.x, y: awayFromGutter.y,
        });
        await waitForCondition(
          async () => (await run(`getComputedStyle(document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron')).opacity === '1'`)) === true,
          { description: "collapsed fold chevron to stay visible away from the gutter" },
        );
        const folded = await run(`(() => {
          const rows = [...editor.output.children];
          const numbers = [...document.querySelectorAll('.line-numbers .line-el')];
          return {
            renderedDocuments: rows.map(row => Number(row.dataset.line)),
            renderedNumbers: numbers.map(row => row.querySelector('.editor-line-number-value')?.textContent),
            hasEllipsis: Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]')),
            parentFoldCollapsed: editor.foldingController.getRangeStartingAt(0)?.collapsed,
            parentLineFolded: editor.lineController.isLineFolded(editor.lineController.getDisplayRow(0)),
            parentRenderFolded: editor.output.children[0]?.__nceRenderMeta?.folded,
            indicatorLeft: Number.parseFloat(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]')?.style.left),
            indicatorExpectedLeft: editor.tabManager.activeFile.lines[0].getPositionIndex().visualLength * editor.letterSize + 4,
            visibleLineWidth: editor.lineController.maxCharactersPerLine * editor.letterSize,
            rowGap: rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : null,
            lineHeight: editor.lineController.getLineHeight(),
            source: editor.tabManager.activeFile.serializeContent(),
            isSaved: editor.tabManager.activeFile.isSaved,
            baseX: editor.baseX,
          };
        })()`);
        assert.deepEqual(folded.renderedDocuments, [0, 6]);
        assert.deepEqual(folded.renderedNumbers, ["1", "7"]);
        assert.equal(folded.hasEllipsis, true, `collapsed parent line output: ${JSON.stringify(folded)}`);
        assert.ok(Math.abs(folded.indicatorLeft - folded.indicatorExpectedLeft) <= 1,
          `ellipsis follows the complete line, even when it extends beyond the viewport: ${JSON.stringify(folded)}`);
        assert.ok(folded.indicatorLeft > folded.visibleLineWidth,
          `the long header keeps the ellipsis after its real final character: ${JSON.stringify(folded)}`);
        assert.ok(Math.abs(folded.rowGap - folded.lineHeight) <= 1,
          `folded rows are adjacent in the virtualized viewport: ${JSON.stringify(folded)}`);
        assert.equal(folded.source, initial.source, "folding leaves document content unchanged");
        assert.equal(folded.isSaved, true, "folding does not mark the file dirty");
        assert.equal(folded.baseX, initial.baseX, "gutter hover and folding preserve code alignment");

        const horizontalIndicator = await run(`(() => {
          const line = editor.tabManager.activeFile.lines[0];
          const end = line.getPositionIndex().visualLength;
          const viewportCharacters = Math.floor(editor.lineController.outputWidth / editor.letterSize);
          editor.lineController.offsetX = Math.max(0, end - viewportCharacters + 4);
          editor.lineController.refreshHorizontalViewport();
          const indicator = editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]');
          const indicatorRect = indicator?.getBoundingClientRect();
          const outputRect = editor.output.getBoundingClientRect();
          return {
            offset: editor.lineController.offsetX,
            left: Number.parseFloat(indicator?.style.left),
            expectedLeft: (end - editor.lineController.offsetX) * editor.letterSize + 4,
            visible: indicatorRect?.left >= outputRect.left - 1 && indicatorRect?.right <= outputRect.right + 1,
          };
        })()`);
        assert.ok(horizontalIndicator.offset > 0);
        assert.ok(Math.abs(horizontalIndicator.left - horizontalIndicator.expectedLeft) <= 1,
          `horizontal scrolling keeps the ellipsis next to the line end: ${JSON.stringify(horizontalIndicator)}`);
        assert.equal(horizontalIndicator.visible, true,
          `the ellipsis is visible after scrolling the line end into view: ${JSON.stringify(horizontalIndicator)}`);
        await run(`editor.lineController.offsetX = 0; editor.lineController.refreshHorizontalViewport()`);

        await run(`editor.cursorController.setCursorPosition(1, 0); editor.keyBinding.key_arrow_down(false)`);
        assert.deepEqual(await run(`({
          row: editor.cursorController.row,
          displayIndex: editor.lineController.getDisplayIndexForCursor(editor.cursorController.row),
        })`), { row: 7, displayIndex: 1 }, "ArrowDown follows the next visible row after a folded range");
        await run("editor.keyBinding.key_page_up(false)");
        assert.deepEqual(await run(`({
          row: editor.cursorController.row,
          displayIndex: editor.lineController.getDisplayIndexForCursor(editor.cursorController.row),
        })`), { row: 1, displayIndex: 0 }, "PageUp follows visible display rows");
        await run("editor.keyBinding.key_page_down(false)");
        assert.equal(await run("editor.cursorController.row"), 7,
          "PageDown follows visible display rows");

        await run(`editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 5")) === true,
          { description: "parent block to unfold while preserving child folding" },
        );
        assert.deepEqual(await run(`({
          parentIndicator: Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]')),
          childIndicator: Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="2"]')),
        })`), { parentIndicator: false, childIndicator: true },
        "unfolding immediately removes the parent ellipsis and restores the nested one");
        assert.equal(await run("editor.foldingController.getRangeStartingAt(2).collapsed"), true);
        await run(`editor.output.querySelector('.editor-fold-indicator[data-fold-line="2"]').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 7")) === true,
          { description: "nested block to unfold" },
        );
        assert.equal(await run(`Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="2"]'))`), false,
          "unfolding immediately removes the nested ellipsis");

        await run(`document.querySelector('.line-numbers .line-el[data-line="0"] .editor-line-number-value').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 2")) === true,
          { description: "clicking the line number to fold the parent before revealing a document position" },
        );
        assert.equal(await run(`Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]'))`), true,
          "folding through the line number immediately adds the ellipsis");
        await run(`document.querySelector('.line-numbers .line-el[data-line="0"] .editor-line-number-value').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 7")) === true,
          { description: "clicking a collapsed line number to unfold the parent" },
        );
        assert.equal(await run(`Boolean(editor.output.querySelector('.editor-fold-indicator[data-fold-line="0"]'))`), false,
          "unfolding through the line number immediately removes the ellipsis");
        await run(`document.querySelector('.line-numbers .line-el[data-line="0"] .editor-line-number-value').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 2")) === true,
          { description: "parent block to fold before revealing a document position" },
        );
        await run(`editor.searchController.input.value = "run()"; editor.searchController.onInput()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 7")) === true,
          { description: "search result inside a folded block to reveal its parent" },
        );
        assert.equal(await run("editor.cursorController.row"), 4,
          "search positions the caret on the real document row");
        await run("editor.searchController.clearResults()");
        await run(`document.querySelector('.line-numbers .line-el[data-line="0"] .editor-fold-chevron').click()`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 2")) === true,
          { description: "parent block to fold again before a direct cursor reveal" },
        );
        await run("editor.cursorController.setCursorPosition(4, 0)");
        assert.deepEqual(await run(`({
          row: editor.cursorController.row,
          visibleIndex: editor.lineController.getDisplayIndexForCursor(editor.cursorController.row),
          lineCount: editor.lineController.getDisplayLineCount(),
          content: editor.tabManager.activeFile.serializeContent(),
        })`), {
          row: 4,
          visibleIndex: 3,
          lineCount: 7,
          content: initial.source,
        });
        await run(`editor.cursorController.setCursorPosition(7, 0);
          editor.foldingController.foldRange(editor.foldingController.getRangeStartingAt(0))`);
        await waitForCondition(
          async () => (await run("editor.lineController.getDisplayLineCount() === 2")) === true,
          { description: "parent block to fold with the caret on the following line" },
        );
        await run(`editor.selectController.setSelection({ row: 7, column: 0 }, { row: 7, column: 5 })`);
        const selectedOverlay = await run(`(() => {
          const overlay = editor.selectOutput.querySelector('.selected');
          return {
            text: editor.selectController.getSelectedText(),
            row: overlay?.dataset.line,
            left: Number.parseFloat(overlay?.style.left),
            top: Number.parseFloat(overlay?.style.top),
            expectedLeft: editor.cursorController.columnToX(1),
            expectedTop: editor.cursorController.rowToY(7) - 4,
            cursorDisplayIndex: editor.lineController.getDisplayIndexForCursor(editor.cursorController.row),
          };
        })()`);
        assert.equal(selectedOverlay.text, "const");
        assert.equal(selectedOverlay.row, "6", "selection overlay keeps its document row after folding");
        assert.ok(Math.abs(selectedOverlay.left - selectedOverlay.expectedLeft) <= 1,
          `selection overlay stays aligned with the cursor's code column: ${JSON.stringify(selectedOverlay)}`);
        assert.ok(Math.abs(selectedOverlay.top - selectedOverlay.expectedTop) <= 1,
          `selection overlay follows the folded display row: ${JSON.stringify(selectedOverlay)}`);
        assert.equal(selectedOverlay.cursorDisplayIndex, 1,
          "cursor and selection share the document/display mapping");
        assert.equal(fs.readFileSync(foldingPath, "utf8"), initial.source,
          "saved disk content remains byte-for-byte unchanged");
        fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
        await nce.requestQuitAll();
        return;
      }
      if (phase === "folding-session-save") {
        const inactivePath = path.join(directory, "folding-inactive.js");
        const activePath = path.join(directory, "folding-active.js");
        fs.writeFileSync(inactivePath, "function inactive() {\n  return false;\n}\n");
        fs.writeFileSync(activePath, "function restoredActive() {\n  return true;\n}\n");
        assert.equal(await authorizeFile(inactivePath), inactivePath);
        await run(`(async () => {
          const manager = editor.tabManager;
          await manager.openFile(new FileNode(editor, manager.getNextID(), "folding-inactive.js", ${JSON.stringify(inactivePath)}));
          return true;
        })()`);
        assert.equal(await authorizeFile(activePath), activePath);
        await run(`(async () => {
          const manager = editor.tabManager;
          await manager.openFile(new FileNode(editor, manager.getNextID(), "folding-active.js", ${JSON.stringify(activePath)}));
          return true;
        })()`);
        assert.deepEqual(await run(`({
          tabCount: editor.tabManager.tabs.length,
          activePath: editor.tabManager.activeFile?.path,
          activeLoaded: editor.tabManager.activeFile?.isLoaded,
          activeRange: Boolean(editor.foldingController.getRangeStartingAt(0)),
        })`), {
          tabCount: 2,
          activePath,
          activeLoaded: true,
          activeRange: true,
        });
        fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
        await nce.requestQuitAll();
        return;
      }
      if (phase === "folding-session-restore") {
        const inactivePath = path.join(directory, "folding-inactive.js");
        const activePath = path.join(directory, "folding-active.js");
        const restoredState = async () => run(`(() => {
          const manager = editor.tabManager;
          const inactive = manager.getFileByPath(${JSON.stringify(inactivePath)});
          const active = manager.getFileByPath(${JSON.stringify(activePath)});
          const button = [...document.querySelectorAll('.line-numbers .editor-fold-chevron')]
            .find(candidate => candidate.classList.contains('is-foldable'));
          return {
            tabCount: manager.tabs.length,
            activePath: manager.activeFile?.path,
            activeLoaded: active?.isLoaded === true,
            activeRange: Boolean(editor.foldingController.getRangeStartingAt(0, active)),
            activeChevron: Boolean(button),
            inactiveLoaded: inactive?.isLoaded === true,
          };
        })()`);
        await waitForCondition(async () => {
          const state = await restoredState();
          return state.tabCount === 2 && state.activePath === activePath &&
            state.activeLoaded && state.activeRange && state.activeChevron;
        }, { description: "active restored file to initialize folding without switching tabs" });
        const beforeReload = await restoredState();
        assert.equal(beforeReload.inactiveLoaded, false,
          "session restoration does not load the inactive tab");

        await new Promise(resolve => {
          win.webContents.once("did-finish-load", resolve);
          win.webContents.reload();
        });
        await waitForCondition(async () => {
          if (await run(editorReadyExpression) !== true) return false;
          const state = await restoredState();
          return state.tabCount === 2 && state.activePath === activePath &&
            state.activeLoaded && state.activeRange && state.activeChevron;
        }, { description: "renderer reload to restore active folding immediately" });
        const afterReload = await restoredState();
        assert.equal(afterReload.inactiveLoaded, false,
          "renderer reload leaves the inactive tab unloaded");
        fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
        await nce.requestQuitAll();
        return;
      }
      if (phase === "multiwindow") {
        traceStep("multiwindow workspace setup");
        const workspaceAInput = path.join(directory, "multi-window-a");
        const workspaceBInput = path.join(directory, "multi-window-b");
        fs.mkdirSync(workspaceAInput, { recursive: true });
        fs.mkdirSync(workspaceBInput, { recursive: true });
        const workspaceA = await fs.promises.realpath(workspaceAInput);
        const workspaceB = await fs.promises.realpath(workspaceBInput);
        const fileA = path.join(workspaceA, "window-a.js");
        const fileB = path.join(workspaceB, "window-b.js");
        fs.writeFileSync(fileA, "const owner = 'window-a';\n");
        fs.writeFileSync(fileB, "const owner = 'window-b';\n");

        const initialWindow = nce.windowManager.getAllWindows().find(candidate => candidate.window === win);
        assert.ok(initialWindow, "the initial BrowserWindow is registered");
        assert.equal(await selectWorkspace(workspaceAInput), true);
        await waitForCondition(
          async () => (await run(`editor.fileExplorer.rootPath === ${JSON.stringify(workspaceA)}`)) === true,
          { timeout: 10000, description: "Window A to open its workspace" },
        );

        assert.equal(await nce.windowManager.openWorkspaceInNewWindow(workspaceBInput), true);
        traceStep("second window creation requested");
        let windowA = null;
        let windowB = null;
        await waitForCondition(async () => {
          windowA = nce.windowManager.findWindowByWorkspace(workspaceA);
          windowB = nce.windowManager.findWindowByWorkspace(workspaceB);
          if (!windowA?.window || !windowB?.window || !windowB.rendererReady) return false;
          return windowB.window.webContents.executeJavaScript(
            `editor.isOnInit === false && editor.fileExplorer.rootPath === ${JSON.stringify(workspaceB)}`,
          );
        }, { timeout: 15000, description: "Window B renderer and workspace restoration" });
        traceStep("both workspace renderers ready");

        assert.equal(nce.windowManager.getAllWindows().length, 2);
        assert.notEqual(windowA.id, windowB.id);
        assert.notEqual(windowA.window.webContents, windowB.window.webContents);
        const runA = code => windowA.window.webContents.executeJavaScript(code);
        const runB = code => windowB.window.webContents.executeJavaScript(code);
        assert.deepEqual(await Promise.all([
          runA("editor.fileExplorer.rootPath"),
          runB("editor.fileExplorer.rootPath"),
        ]), [workspaceA, workspaceB]);
        assert.match(windowA.window.getTitle(), /multi-window-a$/);
        assert.match(windowB.window.getTitle(), /multi-window-b$/);

        await Promise.all([
          runA(`editor.tabManager.openFileWithPath(${JSON.stringify(fileA)}).then(() => true)`),
          runB(`editor.tabManager.openFileWithPath(${JSON.stringify(fileB)}).then(() => true)`),
        ]);
        assert.deepEqual(await Promise.all([
          runA("editor.tabManager.tabs.map(tab => tab.path)"),
          runB("editor.tabManager.tabs.map(tab => tab.path)"),
        ]), [[fileA], [fileB]]);

        const workspaceCInput = path.join(directory, "multi-window-c");
        fs.mkdirSync(workspaceCInput, { recursive: true });
        const workspaceC = await fs.promises.realpath(workspaceCInput);
        assert.equal(await nce.windowManager.openWorkspaceInNewWindow(workspaceCInput), true);
        let windowC = null;
        await waitForCondition(async () => {
          windowC = nce.windowManager.findWindowByWorkspace(workspaceC);
          if (!windowC?.window || !windowC.rendererReady) return false;
          return windowC.window.webContents.executeJavaScript(
            `editor.isOnInit === false && editor.fileExplorer.rootPath === ${JSON.stringify(workspaceC)}`,
          );
        }, { timeout: 15000, description: "Window C renderer and workspace restoration" });
        const runC = code => windowC.window.webContents.executeJavaScript(code);

        const externalFile = path.join(directory, "external drop é with spaces.js");
        const externalFileTwo = path.join(directory, "external drop two.js");
        fs.writeFileSync(externalFile, "const external = 'disk';\n", "utf8");
        fs.writeFileSync(externalFileTwo, "const externalTwo = true;\n", "utf8");
        const externalFilePath = await fs.promises.realpath(externalFile);
        const externalFileTwoPath = await fs.promises.realpath(externalFileTwo);
        const dropResult = await runB(
          `window.api.openDroppedFiles(${JSON.stringify([externalFile, externalFileTwo, externalFile])})`,
        );
        assert.equal(dropResult.success, true);
        assert.equal(dropResult.openedFiles, 2, "unique files open once and repeated paths resolve to one tab");
        assert.equal(await windowB.pathAccess.isAuthorized(externalFilePath), true,
          "a drop immediately grants access to the files it opens");
        await waitForCondition(
          async () => (await runB(`editor.tabManager.tabs.filter(tab => [${JSON.stringify(externalFilePath)}, ${JSON.stringify(externalFileTwoPath)}].includes(tab.path)).length`)) === 2,
          { timeout: 10000, description: "external files delivered to the receiving window" },
        );
        assert.deepEqual(await Promise.all([
          runA("editor.tabManager.tabs.map(tab => tab.path)"),
          runB("editor.tabManager.tabs.map(tab => tab.path)"),
          runC("editor.tabManager.tabs.map(tab => tab.path)"),
          runB("editor.fileExplorer.rootPath"),
        ]), [
          [fileA],
          [fileB, externalFilePath, externalFileTwoPath],
          [],
          workspaceB,
        ], "the real IPC sender owns the file drop and its workspace is unchanged");

        const dirtyContents = "const external = 'unsaved';";
        assert.equal(await runB(`(() => {
          const file = editor.tabManager.getFileByPath(${JSON.stringify(externalFilePath)});
          file.lines[0].setText(${JSON.stringify(dirtyContents)});
          file.isSaved = false;
          return file.serializeContent();
        })()`), `${dirtyContents}\n`);
        const redropResult = await runB(
          `window.api.openDroppedFiles(${JSON.stringify([externalFilePath])})`,
        );
        assert.equal(redropResult.openedFiles, 1);
        assert.equal(await runB(`(() => {
          const tabs = editor.tabManager.tabs.filter(tab => tab.path === ${JSON.stringify(externalFilePath)});
          return tabs.length === 1 && tabs[0].isSaved === false &&
            tabs[0].serializeContent() === ${JSON.stringify(`${dirtyContents}\n`)};
        })()`), true, "redropping an open file focuses its unsaved buffer without reloading disk contents");
        await runB(`(() => {
          editor.tabManager.getFileByPath(${JSON.stringify(externalFilePath)}).isSaved = true;
          return true;
        })()`);

        const droppedWorkspaceInput = path.join(directory, "dropped-folder");
        fs.mkdirSync(droppedWorkspaceInput, { recursive: true });
        const droppedWorkspace = await fs.promises.realpath(droppedWorkspaceInput);
        const mixedDropResult = await runB(
          `window.api.openDroppedFiles(${JSON.stringify([externalFilePath, droppedWorkspaceInput])})`,
        );
        assert.equal(mixedDropResult.openedFiles, 1);
        assert.equal(mixedDropResult.openedFolders, 1);
        let droppedWorkspaceWindow = null;
        await waitForCondition(() => {
          droppedWorkspaceWindow = nce.windowManager.findWindowByWorkspace(droppedWorkspace);
          return Boolean(droppedWorkspaceWindow?.window && droppedWorkspaceWindow.rendererReady);
        }, { timeout: 15000, description: "dropped folder to open in its own workspace window" });
        assert.equal(await runB("editor.fileExplorer.rootPath"), workspaceB,
          "dropping a folder does not replace the receiving window workspace");
        assert.deepEqual(await droppedWorkspaceWindow.window.webContents.executeJavaScript(
          "editor.tabManager.tabs.map(tab => tab.path)",
        ), [], "mixed drops keep their files out of folder windows");
        await droppedWorkspaceWindow.requestQuit();
        await droppedWorkspaceWindow.waitForDisposal();
        await windowC.requestQuit();
        await windowC.waitForDisposal();

        traceStep("folder drop into an empty window");
        const emptyWindow = nce.windowManager.createEmptyWindow();
        assert.ok(emptyWindow, "an empty window can be created for drop routing");
        await waitForCondition(() => Boolean(emptyWindow.window && emptyWindow.rendererReady), {
          timeout: 15000,
          description: "empty drop target renderer ready",
        });
        assert.equal(
          await emptyWindow.window.webContents.executeJavaScript("editor.fileExplorer.rootPath"),
          "",
          "the drop target starts without a workspace",
        );
        const emptyDropWorkspaceInput = path.join(directory, "empty-window-drop");
        fs.mkdirSync(emptyDropWorkspaceInput, { recursive: true });
        const emptyDropWorkspace = await fs.promises.realpath(emptyDropWorkspaceInput);
        const emptyWindowOpenFileInput = path.join(directory, "empty-window-open.js");
        fs.writeFileSync(emptyWindowOpenFileInput, "const openBeforeDrop = true;\n", "utf8");
        const emptyWindowOpenFile = await fs.promises.realpath(emptyWindowOpenFileInput);
        const emptyWindowWorkspaceFile = path.join(emptyDropWorkspace, "inside-workspace.js");
        fs.writeFileSync(emptyWindowWorkspaceFile, "const insideWorkspace = true;\n", "utf8");
        assert.equal(await emptyWindow.window.webContents.executeJavaScript(
          `editor.sidebarManager.openMenu("file-explorer"); editor.fileExplorer.isOpen`,
        ), true, "the file explorer sidebar is already open before the folder drop");
        const openedBeforeDrop = await emptyWindow.window.webContents.executeJavaScript(
          `Promise.all([${JSON.stringify(emptyWindowOpenFile)}, ${JSON.stringify(emptyWindowWorkspaceFile)}].map(path => editor.tabManager.openFileWithPath(path))).then(opened => ({ openedFiles: opened.filter(Boolean).length }))`,
        );
        assert.equal(openedBeforeDrop.openedFiles, 2);
        await waitForCondition(async () => {
          if (!emptyWindow.window || !emptyWindow.rendererReady) return false;
          return emptyWindow.window.webContents.executeJavaScript(
            `[${JSON.stringify(emptyWindowOpenFile)}, ${JSON.stringify(emptyWindowWorkspaceFile)}].every(path => editor.tabManager.tabs.some(tab => tab.path === path))`,
          );
        }, { timeout: 10000, description: "files opened in the empty window before the folder drop" });
        const emptyDropResult = await emptyWindow.window.webContents.executeJavaScript(
          `window.api.openDroppedFiles(${JSON.stringify([emptyDropWorkspaceInput])})`,
        );
        assert.equal(emptyDropResult.success, true);
        assert.equal(emptyDropResult.openedFolders, 0,
          "no extra window is requested for a folder dropped into an empty window");
        assert.deepEqual(emptyDropResult.openInTargetFolders, [emptyDropWorkspace],
          "the drop result targets the existing empty window");
        assert.equal(emptyWindow.workspacePath, null,
          "the main process leaves workspace switching to the renderer");
        const windowCountBeforeSwitch = nce.windowManager.getAllWindows().length;
        assert.equal(
          await emptyWindow.window.webContents.executeJavaScript(
            `editor.fileExplorer.requestWorkspaceSwitch(${JSON.stringify(emptyDropWorkspace)})`,
          ),
          true,
          "the empty window opens the dropped folder through its explorer",
        );
        await waitForCondition(async () => {
          if (!emptyWindow.window || !emptyWindow.rendererReady) return false;
          return emptyWindow.window.webContents.executeJavaScript(
            `editor.isOnInit === false && editor.fileExplorer.rootPath === ${JSON.stringify(emptyDropWorkspace)}`,
          );
        }, { timeout: 15000, description: "dropped folder to open in the existing empty window" });
        assert.equal(nce.windowManager.getAllWindows().length, windowCountBeforeSwitch,
          "the existing window is reused instead of creating another workspace window");
        assert.equal(nce.windowManager.findWindowByWorkspace(emptyDropWorkspace)?.id, emptyWindow.id,
          "the dropped folder belongs to the existing empty window");
        assert.equal(emptyWindow.workspacePath, emptyDropWorkspace);
        const emptyWindowAfterDrop = await emptyWindow.window.webContents.executeJavaScript(
          `({
            tabs: editor.tabManager.tabs.map(tab => tab.path),
            visiblePaths: editor.fileExplorer.visibleRows.map(row => row.file.path),
          })`,
        );
        assert.equal(emptyWindowAfterDrop.tabs.includes(emptyWindowOpenFile), false,
          "files opened before the drop are closed when the empty window adopts a workspace");
        assert.equal(emptyWindowAfterDrop.tabs.includes(emptyWindowWorkspaceFile), false,
          "a fresh workspace does not inherit file tabs from the empty window");
        assert.equal(emptyWindowAfterDrop.visiblePaths.includes(emptyWindowWorkspaceFile), true,
          "the file explorer refreshes immediately when the dropped folder becomes the workspace");
        await emptyWindow.requestQuit();
        await emptyWindow.waitForDisposal();

        if (process.env.NCE_ELECTRON_SMOKE_EXTERNAL_ONLY === "1") {
          fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
          traceStep("external file and folder routing checks passed");
          assert.equal(await nce.requestQuitAll(), true, "external open smoke windows quit cleanly");
          return;
        }

        const initialAutoSave = await runA("window.api.getSetting('files.autoSave')");
        await runB(`(() => {
          window.__multiWindowSettingsChange = new Promise(resolve => {
            window.__multiWindowSettingsUnsubscribe = window.api.onSettingsChanged(resolve);
            setTimeout(() => resolve(null), 5000);
          });
          return true;
        })()`);
        assert.equal(await runA(`window.api.setSetting('files.autoSave', ${JSON.stringify(!initialAutoSave)})`), true);
        const changedSettings = await runB("window.__multiWindowSettingsChange");
        assert.equal(changedSettings?.files?.autoSave, !initialAutoSave,
          "global settings changes broadcast to the other live window");
        await runB("window.__multiWindowSettingsUnsubscribe?.(); true");

        await Promise.all([
          runA('editor.bottomPanelManager.openPanel("terminal")'),
          runB('editor.bottomPanelManager.openPanel("terminal")'),
        ]);
        await waitForCondition(async () => {
          const sessions = await Promise.all([
            runA("[...editor.terminalPanel.sessions.keys()]"),
            runB("[...editor.terminalPanel.sessions.keys()]"),
          ]);
          return sessions.every(value => Array.isArray(value) && value.length === 1);
        }, { timeout: 15000, description: "independent terminal sessions in both windows" });
        traceStep("both window-owned PTYs started");
        const [terminalA, terminalB] = await Promise.all([
          runA("[...editor.terminalPanel.sessions.keys()][0]"),
          runB("[...editor.terminalPanel.sessions.keys()][0]"),
        ]);
        assert.notEqual(terminalA, terminalB, "each window creates a distinct PTY session");
        assert.equal(windowA.terminalManager.sessions.has(terminalA), true);
        assert.equal(windowA.terminalManager.sessions.has(terminalB), false);
        assert.equal(windowB.terminalManager.sessions.has(terminalB), true);
        assert.equal(windowB.terminalManager.sessions.has(terminalA), false);

        const countBeforeDuplicate = nce.windowManager.getAllWindows().length;
        assert.equal(await nce.windowManager.openWorkspaceInNewWindow(workspaceAInput), true);
        assert.equal(nce.windowManager.getAllWindows().length, countBeforeDuplicate,
          "opening an already-open workspace focuses its existing window");
        await waitForCondition(
          () => nce.windowManager.getFocusedWindow() === windowA,
          { timeout: 5000, description: "existing workspace window to receive focus" },
        );

        const windowBId = windowB.id;
        const windowBProcess = windowB.terminalManager;
        traceStep("closing Window B");
        windowB.window.close();
        await waitForCondition(
          () => !nce.windowManager.windows.has(windowBId),
          { timeout: 15000, description: "native close button to close only Window B" },
        );
        await windowB.waitForDisposal();
        assert.equal(nce.windowManager.getAllWindows().length, 1);
        assert.equal(nce.windowManager.getAllWindows()[0], windowA);
        assert.equal(windowA.window.isDestroyed(), false);
        assert.equal(windowA.terminalManager.sessions.size, 1,
          "closing B preserves Window A's live PTY");
        assert.equal(windowBProcess.sessions.size, 0,
          "closing B releases only its PTY resources");
        assert.equal(nce.windowManager.windows.has(windowBId), false);

        fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
        traceStep("Window B closed; quitting Window A");
        assert.equal(await nce.requestQuitAll(), true, "the remaining windows quit cleanly");
        return;
      }
      if (phase === "write") {
        traceStep("cold-start and settings checks started");
        assert.equal(
          await run('typeof Agent === "undefined" && typeof AgentSidebar === "undefined" && typeof MarkdownRenderer === "undefined" && typeof window.NCE_TERMINAL_RUNTIME === "undefined"'),
          true,
          "cold startup must not load Agent, Markdown, or xterm code",
        );
        const settingsOpen = await run(`(async () => {
          window.__agentSettingsRendererErrors = [];
          window.__agentSettingsOnError = event => window.__agentSettingsRendererErrors.push(event.message);
          window.__agentSettingsOnRejection = event => window.__agentSettingsRendererErrors.push(String(event.reason));
          window.addEventListener("error", window.__agentSettingsOnError);
          window.addEventListener("unhandledrejection", window.__agentSettingsOnRejection);
          const settingsTab = await editor.openSettings("Agent");
          const modelInput = document.querySelector(".agent-model-setting input[type=checkbox]");
          if (!modelInput) throw Error("Agent Models settings rendered no models");
          const firstProvider = AgentProviderCatalog.getProviders()[0];
          const firstModel = Object.values(firstProvider.models)[0];
          window.__agentSettingsTestTabId = settingsTab.id;
          window.__agentSettingsModelInput = modelInput;
          window.__agentSettingsModelKey = AgentProviderCatalog.getModelKey(firstProvider.id, firstModel.id);
          window.__agentSettingsModelWasVisible = modelInput.checked;
          return {
            tabType: settingsTab.type,
            modelCount: document.querySelectorAll(".agent-model-setting").length,
            category: SETTINGS_GET("ui.settingsCategory"),
          };
        })()`);
        assert.equal(settingsOpen.tabType, "settings");
        assert.ok(settingsOpen.modelCount > 0);
        assert.equal(settingsOpen.category, "Agent");
        await waitForCondition(
          async () => (await run('window.api.getSettings()'))?.ui?.settingsCategory === "Agent",
          { description: "Agent Settings category to persist before restart" },
        );
        const modelKey = await run("window.__agentSettingsModelKey");
        const modelWasVisible = await run("window.__agentSettingsModelWasVisible");
        await run("window.__agentSettingsModelInput.click()");
        await waitForCondition(
          async () => (await run("window.api.getSettings()"))?.agent?.hiddenModels?.includes(modelKey) === modelWasVisible,
          { description: "Agent model visibility setting to persist after a cold-start toggle" },
        );
        await run("window.__agentSettingsModelInput.click()");
        await waitForCondition(
          async () => (await run("window.api.getSettings()"))?.agent?.hiddenModels?.includes(modelKey) === !modelWasVisible,
          { description: "Agent model visibility setting to return to its original state" },
        );
        const settingsColdStart = await run(`(async () => {
          document.querySelector("#agent-settings-tab-providers").click();
          const providerCount = document.querySelectorAll(".agent-provider-setting").length;
          const apiKeyControlCount = document.querySelectorAll(".agent-provider-key-actions button").length;
          if (!providerCount || !apiKeyControlCount)
            throw Error("Agent Providers settings did not render provider controls");
          document.querySelector(".agent-provider-key-actions button:not(.agent-provider-remove)").click();
          const apiKeyPromptOpened = editor.quickPanel.isOpen("agent-api-key");
          if (!apiKeyPromptOpened)
            throw Error("Cold-start provider API key control did not open its input prompt");
          editor.quickPanel.close();
          document.querySelector("#agent-settings-tab-models").click();
          const result = {
            providerCount,
            apiKeyControlCount,
            apiKeyPromptOpened,
            category: SETTINGS_GET("ui.settingsCategory"),
            agentBundleLoaded: typeof AgentAI !== "undefined",
            markdownBundleLoaded: typeof MarkdownRenderer !== "undefined",
            rendererErrors: window.__agentSettingsRendererErrors,
          };
          window.removeEventListener("error", window.__agentSettingsOnError);
          window.removeEventListener("unhandledrejection", window.__agentSettingsOnRejection);
          const settingsTab = editor.tabManager.tabs.find(tab => tab.id === window.__agentSettingsTestTabId);
          if (!(await editor.tabManager.closeTab(settingsTab)))
            throw Error("Cold-start Agent Settings tab did not close cleanly");
          return result;
        })()`);
        assert.ok(settingsColdStart.providerCount > 0);
        assert.ok(settingsColdStart.apiKeyControlCount > 0);
        assert.equal(settingsColdStart.apiKeyPromptOpened, true);
        assert.equal(settingsColdStart.category, "Agent");
        assert.equal(settingsColdStart.agentBundleLoaded, false);
        assert.equal(settingsColdStart.markdownBundleLoaded, false);
        assert.deepEqual(settingsColdStart.rendererErrors, []);
        traceStep("Agent settings cold-start checks passed");
        const settingsLeftmost = await run(`(async () => {
          const jsonTab = await editor.openSettingsJson();
          if (!jsonTab) throw Error("Settings JSON tab did not open for the leftmost-pin check");
          const settingsTab = await editor.openSettings();
          const tabs = editor.tabManager.tabs;
          const strip = document.querySelector(".file-manager .files-ul");
          const entry = editor.tabManager.tabElements.get(String(settingsTab.id));
          const result = {
            pinnedFirst: tabs[0] === settingsTab,
            domFirst: strip.children[0] === entry.element,
            jsonStillOpen: tabs.includes(jsonTab),
          };
          await editor.tabManager.closeTab(jsonTab);
          await editor.tabManager.closeTab(settingsTab);
          return result;
        })()`);
        assert.equal(settingsLeftmost.pinnedFirst, true,
          "the Settings tab must occupy the leftmost slot even when opened after a file tab");
        assert.equal(settingsLeftmost.domFirst, true,
          "the tab strip must render the Settings tab first");
        assert.equal(settingsLeftmost.jsonStillOpen, true);
        traceStep("Settings leftmost-pin checks passed");
        const largeWorkspaceRootA = JSON.stringify(path.join(directory, "workspace-a"));
        const largeWorkspaceRootB = JSON.stringify(path.join(directory, "workspace-b"));
        const workspaceHeader = await run(`(() => {
          const explorer = editor.fileExplorer;
          explorer.rootPath = ${largeWorkspaceRootA};
          explorer.projectName = "Workspace A";
          explorer.files = [];
          explorer.isLoaded = true;
          editor.sidebarManager.openMenu("file-explorer");
          explorer.refresh();
          const shell = explorer.shell;
          const stats = {
            root: explorer.rootPath,
            ready: false,
            fileCount: 12001,
            directoryCount: 1600,
            totalIndexedBytes: 3 * 1024 ** 3,
            pressureScore: 3,
            largeWorkspaceMode: true,
            generatedAt: Date.now(),
          };
          if (!explorer.applyWorkspaceIndexStats(stats))
            throw Error("Large workspace stats were rejected for the active workspace");
          const titleRect = explorer.projectTitle.getBoundingClientRect();
          const arrowRect = explorer.projectArrow.getBoundingClientRect();
          const headerRect = explorer.projectHeader.getBoundingClientRect();
          const outsideRect = explorer.treeViewport.getBoundingClientRect();
          const originalName = explorer.projectName;
          explorer.projectName = "Workspace Name ".repeat(16);
          explorer.refresh();
          const longName = {
            text: explorer.projectTitle.textContent,
            tooltip: explorer.projectTitle.title,
            overflow: getComputedStyle(explorer.projectTitle).textOverflow,
            whiteSpace: getComputedStyle(explorer.projectTitle).whiteSpace,
          };
          explorer.projectName = originalName;
          explorer.refresh();
          return {
            title: { x: titleRect.x, y: titleRect.y, width: titleRect.width, height: titleRect.height },
            arrow: { x: arrowRect.x, y: arrowRect.y, width: arrowRect.width, height: arrowRect.height },
            header: { x: headerRect.x, y: headerRect.y, width: headerRect.width, height: headerRect.height },
            outside: { x: outsideRect.x, y: outsideRect.y, width: outsideRect.width, height: outsideRect.height },
            headerCount: shell.querySelectorAll(".sidebar-project-header").length,
            mainTitleCount: shell.querySelectorAll(".sidebar-main-title").length,
            duplicateTitleCount: shell.querySelectorAll(".sidebar-main-title:not(.sidebar-project-header)").length,
            badgeCount: shell.querySelectorAll(".file-explorer-large-workspace").length,
            dialogCount: document.querySelectorAll("#file-explorer-large-workspace-dialog").length,
            headerName: explorer.projectTitle.textContent,
            headerPathTooltip: explorer.projectTitle.title,
            headerRole: explorer.projectHeader.getAttribute("role"),
            headerExpanded: explorer.projectHeader.getAttribute("aria-expanded"),
            longName,
          };
        })()`);
        await waitForCondition(
          async () => (await run(
            'getComputedStyle(document.querySelector(".sidebar-left")).transform',
          )) === "matrix(1, 0, 0, 1, 0, 0)",
          { description: "the File Explorer sidebar transition to settle" },
        );
        Object.assign(workspaceHeader, await run(`(() => {
          const rect = (element) => {
            const box = element.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          };
          const explorer = editor.fileExplorer;
          return {
            title: rect(explorer.projectTitle),
            arrow: rect(explorer.projectArrow),
            header: rect(explorer.projectHeader),
            outside: rect(explorer.treeViewport),
          };
        })()`));
        assert.equal(workspaceHeader.headerCount, 1);
        assert.equal(workspaceHeader.mainTitleCount, 1);
        assert.equal(workspaceHeader.duplicateTitleCount, 0);
        assert.equal(workspaceHeader.badgeCount, 0);
        assert.equal(workspaceHeader.dialogCount, 0);
        assert.equal(workspaceHeader.headerName, "WORKSPACE A");
        assert.equal(workspaceHeader.headerPathTooltip, `Workspace A\n${path.join(directory, "workspace-a")}`);
        assert.equal(workspaceHeader.headerRole, "button");
        assert.equal(workspaceHeader.headerExpanded, "true");
        assert.equal(workspaceHeader.longName.text, "WORKSPACE NAME ".repeat(16));
        assert.match(workspaceHeader.longName.tooltip, /Workspace Name .*\n/);
        assert.equal(workspaceHeader.longName.overflow, "ellipsis");
        assert.equal(workspaceHeader.longName.whiteSpace, "nowrap");
        traceStep("workspace header checks passed");
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
        win.webContents.focus();
        await waitForCondition(() => win.isFocused(), {
          description: "window focus before workspace header mouse input",
        });
        const moveMouseTo = (rect) => win.webContents.sendInputEvent({
          type: "mouseMove",
          x: Math.round(rect.x + rect.width / 2),
          y: Math.round(rect.y + rect.height / 2),
        });
        assert.deepEqual(await run(`(() => {
          const header = editor.fileExplorer.projectHeader;
          header.click();
          const collapsed = {
            expanded: header.getAttribute("aria-expanded"),
            viewportHidden: editor.fileExplorer.treeViewport.hidden,
          };
          header.click();
          return {
            collapsed,
            expanded: header.getAttribute("aria-expanded"),
            viewportHidden: editor.fileExplorer.treeViewport.hidden,
          };
        })()`), {
          collapsed: { expanded: "false", viewportHidden: true },
          expanded: "true",
          viewportHidden: false,
        });

        const workspaceContextMenu = await run(`(() => {
          const manager = editor.contextMenuManager;
          const openContextMenu = manager.openContextMenu;
          let opened = null;
          manager.openContextMenu = (...args) => { opened = args; };
          try {
            const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
            editor.fileExplorer.projectHeader.dispatchEvent(event);
            return { opened, prevented: event.defaultPrevented };
          } finally {
            manager.openContextMenu = openContextMenu;
          }
        })()`);
        assert.deepEqual(workspaceContextMenu, {
          opened: ["file-explorer-project", null],
          prevented: true,
        });

        await waitForCondition(
          async () => {
            moveMouseTo(workspaceHeader.outside);
            return (await run("!editor.fileExplorer.projectHeader.matches(':hover')")) === true;
          },
          { description: "pointer to leave the workspace header" },
        );
        const workspaceNameRestingColor = await run(
          "getComputedStyle(editor.fileExplorer.projectTitle).color",
        );
        const headerRestingBackground = await run(
          "getComputedStyle(editor.fileExplorer.projectHeader).backgroundColor",
        );
        await waitForCondition(
          async () => {
            moveMouseTo(workspaceHeader.title);
            return (await run(`editor.fileExplorer.projectTitle.matches(':hover') &&
              getComputedStyle(editor.fileExplorer.projectTitle).color !== ${JSON.stringify(workspaceNameRestingColor)}`)) === true;
          },
          { description: "pointer to hover the workspace name" },
        );
        assert.notEqual(
          await run("getComputedStyle(editor.fileExplorer.projectTitle).color"),
          workspaceNameRestingColor,
          "hover changes only the workspace name appearance",
        );
        assert.equal(
          await run("getComputedStyle(editor.fileExplorer.projectHeader).backgroundColor"),
          headerRestingBackground,
          "hover does not draw a box across the workspace header",
        );
        await waitForCondition(
          async () => {
            moveMouseTo(workspaceHeader.arrow);
            return (await run(`!editor.fileExplorer.projectTitle.matches(':hover') &&
              getComputedStyle(editor.fileExplorer.projectTitle).color === ${JSON.stringify(workspaceNameRestingColor)}`)) === true;
          },
          { description: "pointer to leave the workspace name" },
        );
        assert.equal(
          await run("getComputedStyle(editor.fileExplorer.projectTitle).color"),
          workspaceNameRestingColor,
          "hover styling does not extend from the title to the header",
        );
        assert.equal(
          await run("getComputedStyle(editor.fileExplorer.projectHeader).backgroundColor"),
          headerRestingBackground,
        );

        const largeWorkspaceB = await run(`(() => {
          const explorer = editor.fileExplorer;
          explorer.rootPath = ${largeWorkspaceRootB};
          explorer.projectName = "Workspace B";
          explorer.refresh();
          return {
            oldStatsAccepted: explorer.applyWorkspaceIndexStats({
              root: ${largeWorkspaceRootA}, ready: true, fileCount: 1,
              directoryCount: 1, totalIndexedBytes: 1, largeWorkspaceMode: true,
            }),
            currentStatsAccepted: explorer.applyWorkspaceIndexStats({
              root: explorer.rootPath, ready: true, fileCount: 24000,
              directoryCount: 2600, totalIndexedBytes: 5 * 1024 ** 3,
              largeWorkspaceMode: true,
            }),
            headerName: explorer.projectTitle.textContent,
            headerPath: explorer.projectTitle.title,
            headerCount: explorer.shell.querySelectorAll(".sidebar-project-header").length,
            duplicateTitleCount: explorer.shell.querySelectorAll(".sidebar-main-title:not(.sidebar-project-header)").length,
            badgeCount: explorer.shell.querySelectorAll(".file-explorer-large-workspace").length,
            dialogCount: document.querySelectorAll("#file-explorer-large-workspace-dialog").length,
          };
        })()`);
        assert.deepEqual(largeWorkspaceB, {
          oldStatsAccepted: false,
          currentStatsAccepted: true,
          headerName: "WORKSPACE B",
          headerPath: `Workspace B\n${path.join(directory, "workspace-b")}`,
          headerCount: 1,
          duplicateTitleCount: 0,
          badgeCount: 0,
          dialogCount: 0,
        });
        await run(`(() => {
          const explorer = editor.fileExplorer;
          explorer.clearWorkspaceIndexStats();
          explorer.rootPath = "";
          explorer.projectName = "";
          explorer.projectExpanded = false;
          explorer.refresh();
        })()`);
        assert.deepEqual(await run(`(() => {
          const explorer = editor.fileExplorer;
          let opened = null;
          const manager = editor.contextMenuManager;
          const openContextMenu = manager.openContextMenu;
          manager.openContextMenu = (...args) => { opened = args; };
          let event;
          try {
            event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
            explorer.projectHeader.dispatchEvent(event);
          } finally {
            manager.openContextMenu = openContextMenu;
          }
          const snapshot = {
            title: explorer.projectTitle.textContent,
            headerCount: explorer.shell.querySelectorAll(".sidebar-project-header").length,
            duplicateTitleCount: explorer.shell.querySelectorAll(".sidebar-main-title:not(.sidebar-project-header)").length,
            role: explorer.projectHeader.getAttribute("role"),
            expanded: explorer.projectHeader.getAttribute("aria-expanded"),
            arrowHidden: explorer.projectArrow.hidden,
            tabIndex: explorer.projectHeader.tabIndex,
            viewportHidden: explorer.treeViewport.hidden,
            openFolderHidden: explorer.openFolderButton.hidden,
            contextMenu: opened,
            defaultPrevented: event.defaultPrevented,
          };
          explorer.projectHeader.click();
          snapshot.expandedAfterClick = explorer.projectExpanded;
          return snapshot;
        })()`), {
          title: "EXPLORER",
          headerCount: 1,
          duplicateTitleCount: 0,
          role: null,
          expanded: null,
          arrowHidden: true,
          tabIndex: -1,
          viewportHidden: false,
          openFolderHidden: false,
          contextMenu: ["sidebar-title", { menuId: "file-explorer" }],
          defaultPrevented: true,
          expandedAfterClick: false,
        });
        assert.deepEqual(
          await run(`(async () => {
            editor.sidebarManager.openMenu("agent");
            editor.sidebarManager.closeMenu("agent");
            editor.sidebarManager.openMenu("agent");
            await editor.ensureAgentSidebar();
            const sidebar = editor.agentSidebar;
            if (sidebar.navigationView === "list") sidebar.startNewConversation();
            const scroller = sidebar.messagesScroller;
            const listenerCount = sidebar.globalListeners.size;
            const sessions = sidebar.sessions;
            const activeSession = sidebar.getActiveSession();
            if (activeSession) activeSession.draft = "reopen draft";
            for (let index = 0; index < 10; index += 1) {
              editor.sidebarManager.closeMenu("agent");
              if (editor.agentSidebar !== sidebar) return false;
              editor.sidebarManager.openMenu("agent");
              if (!sidebar.isOpen || sidebar.messagesScroller !== scroller) return false;
            }
            editor.sidebarManager.openMenu("search");
            await new Promise(requestAnimationFrame);
            editor.sidebarManager.openMenu("agent");
            await new Promise(requestAnimationFrame);
            return {
              registered: editor.sidebarManager.menus.get("agent") === sidebar,
              active: editor.sidebarManager.rightActiveMenu === sidebar,
              currentScroller: editor.sidebarManager.rightScroller === sidebar.messagesScroller,
              wrapperStable: sidebar.messagesScroller === scroller,
              scrollerAlive: sidebar.messagesScroller.vScroller?._destroyed === false,
              agentBundleLoads: document.querySelectorAll(
                'script[data-nce-renderer-bundle="agent"]',
              ).length,
              scrollerCount: editor.scrollerManager.scrollers.filter(
                item => item.parentOBJ === sidebar.messagesViewport,
              ).length,
              sessionsPreserved: sidebar.sessions === sessions,
              draftPreserved: activeSession ? activeSession.draft === "reopen draft" : true,
              listenerCountPreserved: sidebar.globalListeners.size === listenerCount,
              listenersAttached: [...sidebar.globalListeners.values()].every(entry => entry.attached),
            };
          })()`),
          {
            registered: true,
            active: true,
            currentScroller: true,
            wrapperStable: true,
            scrollerAlive: true,
            agentBundleLoads: 1,
            scrollerCount: 1,
            sessionsPreserved: true,
            draftPreserved: true,
            listenerCountPreserved: true,
            listenersAttached: true,
          },
          "Agent can reopen repeatedly and after switching sidebars without duplicating lifecycle resources",
        );
        assert.equal(
          await run(`(async () => {
            await ensureMarkdownBundle();
            await ensureAgentBundle();
            return typeof Agent === "function" &&
              typeof AgentSidebar === "function" &&
              typeof MarkdownRenderer === "function";
          })()`),
          true,
        );
      }
      const quickOpenModifier =
        process.platform === "darwin" ? "meta" : "control";
      traceStep("quick-open keyboard checks started");
      if (process.platform === "darwin") {
        const quickOpenMenuItem = findMenuItem(
          nce.window.appMenu.menu,
          "Go to File...",
        );
        assert.ok(
          quickOpenMenuItem,
          "Go to File menu item should exist on macOS",
        );
        quickOpenMenuItem.click(undefined, win, undefined);
      } else {
        win.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "P",
          modifiers: [quickOpenModifier],
        });
        win.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "P",
          modifiers: [quickOpenModifier],
        });
      }
      await waitForCondition(
        async () =>
          (await run('editor.quickPanel.isOpen("quick-open")')) === true,
        { description: "Quick Open to open after its shortcut" },
      );
      assert.equal(await run('editor.quickPanel.isOpen("quick-open")'), true);
      assert.equal(
        await run('document.querySelector(".quick-panel-empty").textContent'),
        "Open a project first.",
      );
      assert.equal(
        await run(
          'document.activeElement === document.querySelector(".quick-panel-input")',
        ),
        true,
      );
      win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await waitForCondition(
        async () =>
          (await run('editor.quickPanel.isOpen("quick-open")')) === false,
        { description: "Quick Open to close after Escape" },
      );
      assert.equal(await run('editor.quickPanel.isOpen("quick-open")'), false);
      const hasActiveFile = await run("Boolean(editor.tabManager.activeFile)");
      if (process.platform === "darwin") {
        const goToLineMenuItem = findMenuItem(
          nce.window.appMenu.menu,
          "Go to Line...",
        );
        if (hasActiveFile) {
          assert.ok(
            goToLineMenuItem,
            "Go to Line menu item should exist on macOS",
          );
          goToLineMenuItem.click(undefined, win, undefined);
        }
      } else {
        win.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "G",
          modifiers: [quickOpenModifier],
        });
        win.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "G",
          modifiers: [quickOpenModifier],
        });
      }
      if (hasActiveFile) {
        await waitForCondition(
          async () =>
            (await run('editor.quickPanel.isOpen("go-to-line")')) === true,
          { description: "Go to Line to open from a file tab" },
        );
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        await waitForCondition(
          async () =>
            (await run('editor.quickPanel.isOpen("go-to-line")')) === false,
          { description: "Go to Line to close after Escape" },
        );
      } else {
        assert.equal(
          await run('editor.quickPanel.isOpen("go-to-line")'),
          false,
        );
      }
      if (process.platform === "darwin") {
        await waitForCondition(
          async () =>
            findMenuItem(nce.window.appMenu.menu, "Go to Line...").enabled ===
            hasActiveFile,
          { description: "native file actions to match the active tab" },
        );
      }
      assert.equal(
        await run(
          'CONFIG_KEYBINDING_GET_ACTION("reload_window")?.key === "Mod+R"',
        ),
        true,
      );
      if (phase === "write") {
        traceStep("quick-open and modal keyboard checks passed");
        if (process.platform === "darwin") {
          assert.equal(
            await run(`(async () => {
            const result = await SETTINGS_SET("keybindings.open_command", "Mod+Alt+P");
            const input = document.createElement("input");
            input.id = "native-menu-keybinding-smoke";
            document.body.appendChild(input);
            input.focus();
            return result.success && document.activeElement === input;
          })()`),
            true,
          );

          const updatedCommand = findMenuItem(
            nce.window.appMenu.menu,
            "Command Palette",
          );
          assert.equal(updatedCommand.accelerator, "CommandOrControl+Alt+P");
          assert.notEqual(
            updatedCommand.accelerator,
            "CommandOrControl+Shift+P",
          );
          updatedCommand.click(undefined, win, undefined);
          await waitForCondition(
            async () =>
              (await run('editor.quickPanel.isOpen("command-palette")')) ===
              true,
            {
              description:
                "Command Palette to open from its rebuilt native menu item",
            },
          );
          win.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: "Escape",
          });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
          await waitForCondition(
            async () =>
              (await run('editor.quickPanel.isOpen("command-palette")')) ===
              false,
            {
              description:
                "Command Palette to close before resetting its shortcut",
            },
          );

          assert.equal(
            await run(`(async () => {
            const result = await SETTINGS_SET("keybindings.open_command", "Mod+Shift+P");
            document.querySelector("#native-menu-keybinding-smoke")?.focus();
            return result.success;
          })()`),
            true,
          );
          const resetCommand = findMenuItem(
            nce.window.appMenu.menu,
            "Command Palette",
          );
          assert.equal(resetCommand.accelerator, "CommandOrControl+Shift+P");
          resetCommand.click(undefined, win, undefined);
          await waitForCondition(
            async () =>
              (await run('editor.quickPanel.isOpen("command-palette")')) ===
              true,
            {
              description:
                "Command Palette to open with its reset native accelerator",
            },
          );
          win.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: "Escape",
          });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
          await waitForCondition(
            async () =>
              (await run('editor.quickPanel.isOpen("command-palette")')) ===
              false,
            {
              description:
                "Command Palette to close after native accelerator reset",
            },
          );
          await run(
            'document.querySelector("#native-menu-keybinding-smoke")?.remove()',
          );
        }
        await run(`(${require("./ui.cjs").toString()})()`);
        const editorOverlayScreenshotPath = process.env.NCE_EDITOR_OVERLAY_SCREENSHOT_PATH;
        if (editorOverlayScreenshotPath) {
          const overlayState = await run(`(async () => {
            const file = editor.tabManager.createEmptyFile();
            await editor.tabManager.setFocusFile(file);
            editor.writerController.write("const selected = 'overlayProbe';\\nconst repeated = overlayProbe;\\n");
            editor.selectController.setSelection(
              { row: 1, column: 7 },
              { row: 1, column: 15 },
            );
            editor.searchController.open();
            editor.searchController.search("overlayProbe");
            return {
              content: file.serializeContent(),
              selectionCount: editor.selectOutput.querySelectorAll(".selected").length,
              searchCount: editor.searchOutput.querySelectorAll(".search-match").length,
            };
          })()`);
          assert.match(overlayState.content, /overlayProbe/);
          assert.ok(overlayState.selectionCount > 0, "selection overlay is rendered for the visual capture");
          assert.ok(overlayState.searchCount > 0, "search overlays are rendered for the visual capture");
          await run(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
          await new Promise((resolve) => setTimeout(resolve, 220));
          fs.writeFileSync(
            editorOverlayScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
          await run(`(() => {
            editor.searchController.close();
            editor.selectController.unSelectAll();
            return true;
          })()`);
          await run(`(async () => {
            editor.tabManager.activeFile?.setIsSaved?.(true);
            await editor.tabManager.closeActiveFile();
            return true;
          })()`);
        }
        const deleteDialogOpened = await run(`(() => {
          const focusTarget = document.createElement("button");
          focusTarget.id = "delete-confirmation-focus-target";
          document.body.appendChild(focusTarget);
          focusTarget.focus();
          window.__deleteConfirmationResult = null;
          window.__deleteConfirmationPromise = editor.fileExplorer
            .showDeleteConfirmation({ type: "file", name: "keyboard.js" })
            .then(result => { window.__deleteConfirmationResult = result; });
          const dialog = editor.fileExplorer.deleteDialog;
          return {
            open: dialog.open,
            title: editor.fileExplorer.deleteDialogTitle.textContent,
            message: editor.fileExplorer.deleteDialogMessage.textContent,
            role: dialog.getAttribute("role"),
            modal: dialog.getAttribute("aria-modal"),
            initialFocus: document.activeElement === editor.fileExplorer.deleteDialogCancelButton,
            deleteButtonClass: editor.fileExplorer.deleteDialogDeleteButton.className,
            width: dialog.getBoundingClientRect().width,
            borderRadius: getComputedStyle(dialog).borderRadius,
            trashIcon: dialog.querySelector(".file-explorer-delete-trash-badge i")?.className,
          };
        })()`);
        assert.equal(deleteDialogOpened.open, true);
        assert.equal(deleteDialogOpened.title, "Move to Trash");
        assert.equal(deleteDialogOpened.message, "Move this file to the Trash?");
        assert.equal(deleteDialogOpened.role, "dialog");
        assert.equal(deleteDialogOpened.modal, "true");
        assert.equal(deleteDialogOpened.initialFocus, true);
        assert.doesNotMatch(deleteDialogOpened.deleteButtonClass, /danger/);
        assert.ok(deleteDialogOpened.width <= 400);
        assert.equal(deleteDialogOpened.borderRadius, "6px");
        assert.match(deleteDialogOpened.trashIcon, /fi-rr-trash/);
        const checkboxPresentation = await run(`(() => {
          const root = document.documentElement;
          const oldTheme = root.getAttribute("data-theme");
          const label = editor.fileExplorer.deleteDialogCheckboxLabel;
          const input = editor.fileExplorer.deleteDialogCheckbox;
          const box = label.querySelector(".nce-checkbox-box");
          const settleTransitions = () => {
            for (const transition of box.getAnimations({ subtree: true }))
              transition.finish();
          };
          const rect = box.getBoundingClientRect();
          root.setAttribute("data-theme", "dark");
          settleTransitions();
          const darkUnchecked = getComputedStyle(box).backgroundColor;
          input.checked = true;
          settleTransitions();
          const darkChecked = getComputedStyle(box).backgroundColor;
          const darkTickOpacity = getComputedStyle(box.querySelector("svg")).opacity;
          root.setAttribute("data-theme", "light");
          settleTransitions();
          input.checked = false;
          settleTransitions();
          const lightUnchecked = getComputedStyle(box).backgroundColor;
          input.checked = true;
          settleTransitions();
          const lightChecked = getComputedStyle(box).backgroundColor;
          const lightTickOpacity = getComputedStyle(box.querySelector("svg")).opacity;
          input.checked = false;
          settleTransitions();
          const result = {
            type: input.type,
            tabIndex: input.tabIndex,
            appearance: getComputedStyle(input).appearance,
            opacity: getComputedStyle(input).opacity,
            width: rect.width,
            height: rect.height,
            darkUnchecked,
            darkChecked,
            lightUnchecked,
            lightChecked,
            darkTickOpacity,
            lightTickOpacity,
            svgPath: box.querySelector("path")?.getAttribute("d"),
          };
          if (oldTheme === null) root.removeAttribute("data-theme");
          else root.setAttribute("data-theme", oldTheme);
          return result;
        })()`);
        assert.equal(checkboxPresentation.type, "checkbox");
        assert.equal(checkboxPresentation.tabIndex, 0);
        assert.equal(checkboxPresentation.appearance, "none");
        assert.equal(checkboxPresentation.opacity, "0");
        assert.equal(checkboxPresentation.width, 20);
        assert.equal(checkboxPresentation.height, 20);
        assert.notEqual(checkboxPresentation.darkUnchecked, checkboxPresentation.darkChecked);
        assert.notEqual(checkboxPresentation.lightUnchecked, checkboxPresentation.lightChecked);
        assert.notEqual(checkboxPresentation.darkUnchecked, checkboxPresentation.lightUnchecked);
        assert.notEqual(checkboxPresentation.darkChecked, checkboxPresentation.lightChecked);
        assert.equal(checkboxPresentation.darkTickOpacity, "1");
        assert.equal(checkboxPresentation.lightTickOpacity, "1");
        assert.match(checkboxPresentation.svgPath, /^M/);
        const checkboxClickBehavior = await run(`(() => {
          const input = editor.fileExplorer.deleteDialogCheckbox;
          const text = editor.fileExplorer.deleteDialogCheckboxLabel.querySelector(".nce-checkbox-text");
          window.__nceCheckboxChangeCount = 0;
          input.addEventListener("change", () => window.__nceCheckboxChangeCount++);
          text.click();
          const afterText = { checked: input.checked, changes: window.__nceCheckboxChangeCount };
          input.click();
          const afterInput = { checked: input.checked, changes: window.__nceCheckboxChangeCount };
          input.disabled = true;
          text.click();
          input.click();
          const disabled = { checked: input.checked, changes: window.__nceCheckboxChangeCount };
          const disabledOpacity = getComputedStyle(editor.fileExplorer.deleteDialogCheckboxLabel).opacity;
          input.disabled = false;
          return { afterText, afterInput, disabled, disabledOpacity };
        })()`);
        assert.deepEqual(checkboxClickBehavior.afterText, { checked: true, changes: 1 });
        assert.deepEqual(checkboxClickBehavior.afterInput, { checked: false, changes: 2 });
        assert.deepEqual(checkboxClickBehavior.disabled, { checked: false, changes: 2 });
        assert.notEqual(checkboxClickBehavior.disabledOpacity, "1");
        assert.equal(
          await run('editor.fileExplorer.deleteDialogSubtitle.textContent'),
          "This action cannot be undone.",
        );
        assert.equal(
          await run('editor.fileExplorer.deleteDialogCheckboxLabel.textContent.trim()'),
          "Don't ask again",
        );
        assert.equal(
          await run('getComputedStyle(editor.fileExplorer.deleteDialogItemName).textOverflow'),
          "ellipsis",
        );
        await run("editor.fileExplorer.deleteDialogCancelButton.focus()");
        win.focus();
        const sendKeyboardKey = (keyCode, modifiers = []) => {
          const options = { keyCode };
          if (modifiers.length > 0) options.modifiers = modifiers;
          win.webContents.sendInputEvent({ type: "keyDown", ...options });
          win.webContents.sendInputEvent({ type: "keyUp", ...options });
        };
        sendKeyboardKey("Tab");
        await waitForCondition(
          async () => (await run("document.activeElement === editor.fileExplorer.deleteDialogDeleteButton")) === true,
          { description: "Delete dialog Tab navigation to the destructive action" },
        );
        sendKeyboardKey("Tab");
        await waitForCondition(
          async () => (await run("document.activeElement === editor.fileExplorer.deleteDialogCheckbox")) === true,
          { description: "Delete dialog focus trap to wrap to its checkbox" },
        );
        assert.equal(
          await run("document.activeElement === editor.fileExplorer.deleteDialogCheckbox"),
          true,
        );
        sendKeyboardKey("Space");
        await waitForCondition(
          async () => (await run("editor.fileExplorer.deleteDialogCheckbox.checked")) === true,
          { description: "Space toggles the focused NCE checkbox" },
        );
        assert.equal(await run("window.__nceCheckboxChangeCount"), 3);
        sendKeyboardKey("Space");
        await waitForCondition(
          async () => (await run("editor.fileExplorer.deleteDialogCheckbox.checked")) === false,
          { description: "Space toggles the focused NCE checkbox off" },
        );
        assert.equal(await run("window.__nceCheckboxChangeCount"), 4);
        await run("editor.fileExplorer.deleteDialogDeleteButton.focus()");
        await waitForCondition(
          async () => (await run("document.activeElement === editor.fileExplorer.deleteDialogDeleteButton")) === true,
          { description: "Delete dialog focus on the destructive action" },
        );
        sendKeyboardKey("Enter");
        await waitForCondition(
          async () => (await run("window.__deleteConfirmationResult?.confirmed === true")) === true,
          { description: "Enter to confirm the focused Delete action" },
        );
        await waitForCondition(
          async () => (await run('document.activeElement?.id === "delete-confirmation-focus-target"')) === true,
          { description: "focus to return after closing the delete confirmation" },
        );
        const deleteDialogReopened = await run(`(() => {
          window.__deleteConfirmationResult = null;
          editor.fileExplorer.showDeleteConfirmation(
            { type: "folder", name: "components" }, { action: "permanent-delete" })
            .then(result => { window.__deleteConfirmationResult = result; });
          return {
            open: editor.fileExplorer.deleteDialog.open,
            title: editor.fileExplorer.deleteDialogTitle.textContent,
            message: editor.fileExplorer.deleteDialogMessage.textContent,
            button: editor.fileExplorer.deleteDialogDeleteButton.textContent,
          };
        })()`);
        assert.equal(deleteDialogReopened.open, true);
        assert.equal(deleteDialogReopened.title, "Delete Permanently");
        assert.equal(
          deleteDialogReopened.message,
          "Permanently delete this folder? All files and subfolders inside will also be permanently deleted.",
        );
        assert.equal(deleteDialogReopened.button, "Delete Permanently");
        assert.equal(
          await run("editor.fileExplorer.deleteDialogCheckboxLabel.hidden"),
          true,
        );
        win.focus();
        sendKeyboardKey("Escape");
        await waitForCondition(
          async () => (await run("window.__deleteConfirmationResult?.confirmed === false")) === true,
          { description: "Escape to cancel the reopened delete confirmation" },
        );
        const longFolderName = `folder-${"long-name-".repeat(16)}`;
        const longFolderDialog = await run(`(() => {
          window.__deleteConfirmationResult = null;
          const name = ${JSON.stringify(longFolderName)};
          editor.fileExplorer.showDeleteConfirmation(
            { type: "folder", name }, { action: "permanent-delete" })
            .then(result => { window.__deleteConfirmationResult = result; });
          const itemName = editor.fileExplorer.deleteDialogItemName;
          return {
            open: editor.fileExplorer.deleteDialog.open,
            title: itemName.title,
            textOverflow: getComputedStyle(itemName).textOverflow,
            overflowed: itemName.scrollWidth > itemName.clientWidth,
          };
        })()`);
        assert.equal(longFolderDialog.open, true);
        assert.equal(longFolderDialog.title, longFolderName);
        assert.equal(longFolderDialog.textOverflow, "ellipsis");
        assert.equal(longFolderDialog.overflowed, true);
        win.focus();
        sendKeyboardKey("Escape");
        await waitForCondition(
          async () => (await run("window.__deleteConfirmationResult?.confirmed === false")) === true,
          { description: "Escape to cancel the long folder name confirmation" },
        );
        await run('document.querySelector("#delete-confirmation-focus-target")?.remove()');
        await run(`(async () => {
          const file = editor.tabManager.createEmptyFile();
          await editor.tabManager.setFocusFile(file);
          editor.writerController.write('const value = 1;');
          await editor.historyController.undo();
          if (file.serializeContent() !== '') throw Error('Undo failed');
          await editor.historyController.redo();
          if (file.serializeContent() !== 'const value = 1;') throw Error('Redo failed');
          if (!(await file.saveAs())) throw Error('Save As failed');
          return true;
        })()`);
        assert.equal(fs.readFileSync(target, "utf8"), "const value = 1;");
        const multiCursorFileId = await run(`(() => {
          const file = editor.tabManager.createEmptyFile();
          return file.id;
        })()`);
        await waitForCondition(
          async () => (await run(`editor.tabManager.activeFile?.id === ${JSON.stringify(multiCursorFileId)} &&
            editor.tabManager.activeFile.isLoaded &&
            editor.tabManager.activeFile.lines?.length === 1 &&
            typeof editor.tabManager.activeFile.lines[0]?.getText === "function" &&
            editor.lineController.lines[0] === editor.tabManager.activeFile.lines[0]`)) === true,
          { description: "multi-cursor Electron fixture to finish loading" },
        );
        assert.equal(await run(`(() => {
          const file = editor.tabManager.activeFile;
          editor.cursorController.setCursorPosition(1, 0);
          editor.writerController.write("red\\nred\\nred");
          editor.cursorController.setCursorPosition(1, 3);
          return file.serializeContent();
        })()`), "red\nred\nred");
        for (const row of [2, 3]) {
          const point = await run(`(() => {
            const row = ${row};
            const column = 3;
            const editor = window.editor;
            const controller = editor.cursorController;
            const lines = editor.lineController;
            const rect = editor.domManager.getOutputRect();
            const screenRow = lines.getDisplayIndexForCursor(row) - lines.startIndex;
            const baseX = rect.left + column * editor.letterSize + editor.letterSize * 0.1;
            const baseY = rect.top + controller.mY + editor.baseY +
              (screenRow + 0.1) * editor.posY - lines.getScrollOffsetY();
            for (let dy = -8; dy <= 8; dy++) {
              for (let dx = -8; dx <= 8; dx++) {
                const x = baseX + dx;
                const y = baseY + dy;
                const position = controller.positionFromClientCoordinates(x, y, true);
                if (position?.row === row && position.column === column)
                  return { x, y, position };
              }
            }
            return null;
          })()`);
          assert.ok(point, `a visible mouse coordinate maps to row ${row}, column 3`);
          win.focus();
          win.webContents.sendInputEvent({
            type: "mouseDown", x: Math.round(point.x), y: Math.round(point.y),
            button: "left", modifiers: ["alt"],
          });
          win.webContents.sendInputEvent({
            type: "mouseUp", x: Math.round(point.x), y: Math.round(point.y),
            button: "left", modifiers: ["alt"],
          });
          await waitForCondition(
            async () => (await run("editor.multiCursorController.getSelections().length")) === row,
            { description: `Option-click to add the cursor on row ${row}` },
          );
        }
        assert.deepEqual(await run("editor.multiCursorController.getSelections().map(selection => selection.active)"), [
          { row: 1, column: 3 }, { row: 2, column: 3 }, { row: 3, column: 3 },
        ]);
        const multiTyping = await run(`(() => {
          const handled = editor.smartTypingController.handleCharacter("x", { key: "x" });
          return {
            handled,
            content: editor.tabManager.activeFile.serializeContent().split(String.fromCharCode(10)).join("|"),
            selections: editor.multiCursorController.getSelections().map(selection => selection.active),
          };
        })()`);
        assert.equal(multiTyping.handled, true);
        assert.equal(multiTyping.content, "redx|redx|redx", "Smart Typing inserts at all three Electron cursors");
        assert.equal(await run("editor.historyController.undo()"), true);
        assert.equal(await run("editor.tabManager.activeFile.serializeContent()"), "red\nred\nred");
        assert.equal(await run("editor.historyController.redo()"), true);
        assert.equal(await run("editor.tabManager.activeFile.serializeContent()"), "redx\nredx\nredx");
        const savedFileId = await run(`editor.tabManager.tabs.find(file => file.path === ${JSON.stringify(target)})?.id`);
        assert.ok(savedFileId, "the previously saved file remains open while the multi-cursor fixture is active");
        assert.equal(await run(`(async () => {
          const manager = editor.tabManager;
          const fixture = manager.activeFile;
          await manager.setFocusTab(manager.tabs.find(file => file.id === ${JSON.stringify(savedFileId)}));
          await manager.setFocusTab(fixture);
          return editor.multiCursorController.getSelections().length;
        })()`), 3, "switching tabs restores the fixture's own cursors");
        assert.equal(await run("editor.historyController.undo()"), true);
        assert.equal(await run("editor.historyController.undo()"), true);
        assert.equal(await run("editor.tabManager.activeFile.serializeContent()"), "");
        assert.equal(await run("editor.tabManager.closeTab(editor.tabManager.activeFile)"), true);
        await run(`editor.tabManager.setFocusTab(editor.tabManager.tabs.find(file => file.path === ${JSON.stringify(target)}))`);
        if (process.platform === "darwin") {
          await waitForCondition(
            async () =>
              findMenuItem(nce.window.appMenu.menu, "Go to Line...")
                .enabled === true,
            { description: "file menu actions to enable after opening a file" },
          );
        }
        traceStep("editor UI and Save As checks passed");
      } else if (phase === "agent-navigation") {
        traceStep("Agent session navigation checks started");
        await run(`(async () => {
          const status = await window.api?.getAgentConversationStorageStatus?.().catch?.(() => null);
          window.__nceAgentRealStoreStatus = status ? {
            available: status.available === true,
            reason: typeof status.reason === "string" ? status.reason : null,
            storageBackend: typeof status.storageBackend === "string" ? status.storageBackend : null,
          } : null;
          return true;
        })()`);
        const storeStatusDiagnostic = await run(`window.__nceAgentRealStoreStatus`);
        traceStep(`Agent conversation store status ${JSON.stringify(storeStatusDiagnostic)}`);
        const agentDiagnosticHooks = await run(`(() => {
          window.__nceAgentRendererErrors = [];
          window.__nceAgentPersistenceCalls = [];
          window.addEventListener("error", (event) => {
            window.__nceAgentRendererErrors.push({
              kind: "error",
              name: event.error?.name || "Error",
              source: event.filename || "",
              line: Number(event.lineno) || 0,
            });
          });
          window.addEventListener("unhandledrejection", (event) => {
            window.__nceAgentRendererErrors.push({
              kind: "unhandledrejection",
              name: event.reason?.name || "Error",
              code: typeof event.reason?.code === "string" ? event.reason.code : null,
            });
          });
          const instrumented = [];
          for (const method of ["listAgentConversations", "loadAgentConversations"]) {
            const original = window.api?.[method];
            if (typeof original !== "function") continue;
            try {
              const wrapped = (...args) => {
                const call = { method, state: "pending" };
                window.__nceAgentPersistenceCalls.push(call);
                let result;
                try {
                  result = Reflect.apply(original, window.api, args);
                } catch (error) {
                  call.state = "rejected";
                  call.errorName = error?.name || "Error";
                  call.errorCode = typeof error?.code === "string" ? error.code : null;
                  throw error;
                }
                return Promise.resolve(result).then((value) => {
                  call.state = "resolved";
                  call.available = value?.status?.available === true;
                  call.reason = typeof value?.status?.reason === "string"
                    ? value.status.reason : null;
                  call.summaryCount = Array.isArray(value?.summaries)
                    ? value.summaries.length : null;
                  return value;
                }, (error) => {
                  call.state = "rejected";
                  call.errorName = error?.name || "Error";
                  call.errorCode = typeof error?.code === "string" ? error.code : null;
                  throw error;
                });
              };
              window.api[method] = wrapped;
              if (window.api[method] === wrapped) instrumented.push(method);
              else window.__nceAgentPersistenceCalls.push({ method, state: "not-instrumentable" });
            } catch {
              window.__nceAgentPersistenceCalls.push({ method, state: "not-instrumentable" });
            }
          }
          return instrumented;
        })()`);
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1100, height: 760 });
        await run(`(async () => {
          editor.sidebarManager.openMenu("agent");
          await editor.ensureAgentSidebar();
          const sidebar = editor.agentSidebar;
          if (!sidebar.isOpen) editor.sidebarManager.openMenu("agent");
          return true;
        })()`);
        try {
          await waitForCondition(
            async () => (await run(`Boolean(editor.agentSidebar?.sessionListView?.root?.isConnected &&
              !editor.agentSidebar.sessionListView.root.hidden &&
              !editor.agentSidebar.sessionListLoading)`)) === true,
            { timeout: 10000, description: "Agent session list to render on first open" },
          );
        } catch (error) {
          const diagnostics = await run(`(async () => {
            const sidebar = editor.agentSidebar;
            const menuState = menu => menu ? {
              id: menu.id || null,
              type: menu.constructor?.name || null,
              isOpen: menu.isOpen === true,
              elementConnected: menu.element?.isConnected === true,
            } : null;
            let storageStatus = null;
            let storageStatusError = null;
            if (typeof window.api?.getAgentConversationStorageStatus === "function") {
              try {
                const status = await Promise.race([
                  window.api.getAgentConversationStorageStatus(),
                  new Promise(resolve => setTimeout(() => resolve({ pending: true }), 750)),
                ]);
                storageStatus = status?.pending ? { pending: true } : {
                  available: status?.available === true,
                  reason: typeof status?.reason === "string" ? status.reason : null,
                  storageBackend: typeof status?.storageBackend === "string" ? status.storageBackend : null,
                };
              } catch (statusError) {
                storageStatusError = {
                  name: statusError?.name || "Error",
                  code: typeof statusError?.code === "string" ? statusError.code : null,
                };
              }
            }
            const root = sidebar?.sessionListView?.root;
            const manager = editor.sidebarManager;
            const menuContainer = document.querySelector(".sidebar-right .sidebar-menu");
            return {
              sidebar: {
                type: sidebar?.constructor?.name || null,
                isOpen: sidebar?.isOpen === true,
                navigationView: sidebar?.navigationView || null,
                hasSessionListView: Boolean(sidebar?.sessionListView),
                rootConnected: root?.isConnected === true,
                rootHidden: root?.hidden ?? null,
                sessionListLoading: sidebar?.sessionListLoading ?? null,
                sessionListError: sidebar?.sessionListError?.reason || null,
                conversationPersistenceReady: sidebar?.conversationPersistenceReady ?? null,
                conversationPersistenceAvailable: sidebar?.conversationPersistenceAvailable ?? null,
                summaryCount: Array.isArray(sidebar?.sessionSummaries) ? sidebar.sessionSummaries.length : null,
              },
              manager: {
                activeMenu: menuState(manager?.activeMenu),
                rightActiveMenu: menuState(manager?.rightActiveMenu),
                registeredAgentMenu: menuState(manager?.menus?.get("agent")),
              },
              dom: {
                rightSidebarOpen: document.querySelector(".sidebar-right")?.classList.contains("open") === true,
                menuContainerConnected: menuContainer?.isConnected === true,
                menuContainerChildCount: menuContainer?.childElementCount ?? null,
                menuContainerFirstClass: menuContainer?.firstElementChild?.className || null,
                agentRoots: document.querySelectorAll(".agent-sidebar-container").length,
              },
              persistenceCalls: window.__nceAgentPersistenceCalls || [],
              persistenceStorageStatus: storageStatus,
              persistenceStorageStatusError: storageStatusError,
              actualStoreStatus: window.__nceAgentRealStoreStatus || null,
              rendererErrors: window.__nceAgentRendererErrors || [],
            };
          })()`);
          throw new Error(`${error.message}; Agent first-open diagnostics: ${JSON.stringify({
            ...diagnostics,
            diagnosticHooks: agentDiagnosticHooks,
          })}`);
        }
        assert.deepEqual(await run(`(() => {
          const sidebar = editor.agentSidebar;
          return {
            navigationView: sidebar.navigationView,
            agentHeaderVisible: getComputedStyle(sidebar.container.querySelector(".agent-sidebar-header")).display !== "none",
            listVisible: !sidebar.sessionListView.root.hidden,
            conversationHidden: sidebar.conversationViewElement.hidden,
            newSession: Boolean(sidebar.container.querySelector(".agent-session-new-button")),
            search: sidebar.sessionListView.searchInput?.placeholder,
            oldTabs: Boolean(sidebar.container.querySelector(".agent-sidebar-tabs")),
          };
        })()`), {
          navigationView: "list",
          agentHeaderVisible: true,
          listVisible: true,
          conversationHidden: true,
          newSession: true,
          search: "Search sessions...",
          oldTabs: false,
        });
        const persistenceAvailable = await run(`editor.agentSidebar.conversationPersistenceAvailable`);
        const assertSessionListState = async (label, expectedSessionIds) => {
          const actual = await run(`(() => {
            const sidebar = editor.agentSidebar;
            const view = sidebar.sessionListView;
            const visible = element => {
              if (!element || element.hidden) return false;
              const style = getComputedStyle(element);
              return style.display !== "none" && style.visibility !== "hidden" &&
                element.getClientRects().length > 0;
            };
            const warning = view.persistenceWarning;
            const warningRetry = warning?.querySelector(".agent-session-retry-button");
            const emptyError = view.listElement.querySelector(".agent-session-empty-error");
            const emptyErrorTitle = emptyError?.querySelector(".agent-session-empty-title");
            const emptyErrorDescription = emptyError?.querySelector(".agent-session-empty-description");
            const emptyErrorRetry = emptyError?.querySelector(".agent-session-retry-button");
            const retryIsAccessibleButton = retry => Boolean(retry &&
              retry.tagName === "BUTTON" && retry.type === "button" &&
              retry.textContent.trim() === "Retry" && retry.getAttribute("aria-hidden") !== "true");
            const regularEmpty = [...view.listElement.querySelectorAll(".agent-session-empty-state")]
              .find(element => !element.classList.contains("agent-session-empty-error"));
            const regularEmptyTitle = regularEmpty?.querySelector(".agent-session-empty-title");
            const newSession = sidebar.container.querySelector(".agent-session-new-button");
            return {
              navigationView: sidebar.navigationView,
              loading: sidebar.sessionListLoading,
              persistenceAvailable: sidebar.conversationPersistenceAvailable,
              sessionListError: sidebar.sessionListError?.reason || null,
              visibleSessionIds: [...view.listElement.querySelectorAll(".agent-session-open")]
                .filter(visible).map(button => button.dataset.sessionId).sort(),
              warning: {
                visible: visible(warning),
                hidden: warning?.hidden ?? null,
                message: view.persistenceWarningMessage?.textContent || "",
                retryVisible: visible(warningRetry),
                retryEnabled: warningRetry ? !warningRetry.disabled : false,
                retryAccessible: retryIsAccessibleButton(warningRetry),
              },
              emptyError: {
                visible: visible(emptyError),
                title: visible(emptyErrorTitle) ? emptyErrorTitle.textContent : null,
                description: visible(emptyErrorDescription) ? emptyErrorDescription.textContent : null,
                retryVisible: visible(emptyErrorRetry),
                retryEnabled: emptyErrorRetry ? !emptyErrorRetry.disabled : false,
                retryAccessible: retryIsAccessibleButton(emptyErrorRetry),
              },
              regularEmpty: {
                visible: visible(regularEmpty),
                title: visible(regularEmptyTitle) ? regularEmptyTitle.textContent : null,
              },
              newSessionVisible: visible(newSession),
              newSessionEnabled: newSession ? !newSession.disabled : false,
            };
          })()`);
          assert.equal(actual.navigationView, "list", `${label}: Agent remains on the session list`);
          assert.equal(actual.loading, false, `${label}: the list has finished loading`);
          assert.deepEqual(actual.visibleSessionIds, [...expectedSessionIds].sort(),
            `${label}: only visible session rows satisfy the assertion; state: ${JSON.stringify(actual)}`);
          assert.equal(actual.newSessionVisible, true, `${label}: New session is visible`);
          assert.equal(actual.newSessionEnabled, true, `${label}: New session is enabled`);
          if (persistenceAvailable) {
            assert.equal(actual.persistenceAvailable, true, `${label}: secure persistence remains available`);
            assert.equal(actual.sessionListError, null, `${label}: no persistence error is active`);
            assert.equal(actual.warning.visible, false, `${label}: no persistence warning is visible`);
            assert.equal(actual.emptyError.visible, false, `${label}: no empty error replaces the list`);
            if (expectedSessionIds.length) {
              assert.equal(actual.regularEmpty.visible, false, `${label}: session rows replace the empty state`);
            } else {
              assert.equal(actual.regularEmpty.visible, true, `${label}: the normal empty state is visible`);
              assert.equal(actual.regularEmpty.title, "No sessions yet");
            }
          } else {
            assert.equal(actual.persistenceAvailable, false, `${label}: sessions are local only`);
            assert.ok(actual.sessionListError, `${label}: the storage error stays observable`);
            if (expectedSessionIds.length) {
              assert.equal(actual.warning.visible, true, `${label}: the persistence warning is visible`);
              assert.match(actual.warning.message, /won't be saved after NCE closes/);
              assert.equal(actual.warning.retryVisible, true, `${label}: warning Retry is visible`);
              assert.equal(actual.warning.retryEnabled, true, `${label}: warning Retry is enabled`);
              assert.equal(actual.warning.retryAccessible, true, `${label}: warning Retry is an accessible button`);
              assert.equal(actual.emptyError.visible, false, `${label}: the error state does not replace local rows`);
              assert.equal(actual.regularEmpty.visible, false, `${label}: local rows replace the empty state`);
            } else {
              assert.equal(actual.warning.visible, false, `${label}: the list banner is hidden while empty`);
              assert.equal(actual.warning.hidden, true, `${label}: empty state keeps the banner hidden`);
              assert.equal(actual.emptyError.visible, true, `${label}: the storage-specific empty state is visible`);
              assert.equal(actual.emptyError.title, "Conversation storage unavailable");
              assert.match(actual.emptyError.description, /won't be saved after NCE closes/);
              assert.equal(actual.emptyError.retryVisible, true, `${label}: empty state Retry is visible`);
              assert.equal(actual.emptyError.retryEnabled, true, `${label}: empty state Retry is enabled`);
              assert.equal(actual.emptyError.retryAccessible, true, `${label}: empty state Retry is an accessible button`);
              assert.equal(actual.regularEmpty.visible, false, `${label}: the normal empty state is not shown for a storage error`);
            }
          }
          return actual;
        };
        await assertSessionListState("initial Agent list", []);
        assert.deepEqual(await run(`(() => {
          const input = editor.agentSidebar.sessionListView.searchInput;
          input.focus();
          const inputStyle = getComputedStyle(input);
          const wrapperStyle = getComputedStyle(input.parentElement);
          const result = {
            inputOutline: inputStyle.outlineStyle,
            inputBorderWidth: inputStyle.borderTopWidth,
            wrapperBorderWidth: wrapperStyle.borderTopWidth,
          };
          input.blur();
          return result;
        })()`), {
          inputOutline: "none",
          inputBorderWidth: "0px",
          wrapperBorderWidth: "1px",
        });
        await run(`(() => editor.agentSidebar.container.querySelector(".agent-session-new-button").click())()`);
        await waitForCondition(
          async () => (await run(`editor.agentSidebar.navigationView === "conversation" &&
            editor.agentSidebar.sessionListView.root.hidden &&
            !editor.agentSidebar.conversationViewElement.hidden`)) === true,
          { description: "New session to open the conversation view" },
        );
        assert.deepEqual(await run(`(() => {
          const sidebar = editor.agentSidebar;
          return {
            agentHeaderHeight: sidebar.container.querySelector(".agent-sidebar-header").getBoundingClientRect().height,
            conversationHeaderHeight: sidebar.container.querySelector(".agent-conversation-header").getBoundingClientRect().height,
          };
        })()`), { agentHeaderHeight: 0, conversationHeaderHeight: 34 });
        const firstSessionId = await run(`editor.agentSidebar.activeSessionId`);
        const workHeaderLayout = await run(`(async () => {
          const sidebar = editor.agentSidebar;
          const session = sidebar.getSession(sidebar.activeSessionId);
          const original = {
            messages: session.messages,
            segments: session.segments,
            workState: session.workState,
            runId: session.runId,
            isGenerating: session.isGenerating,
          };
          const startedAt = Date.now() - 4000;
          const finishedAt = Date.now();
          const group = {
            id: "smoke-work-group",
            role: "activity",
            type: "activity",
            sessionId: session.id,
            runId: 9001,
            status: "success",
            startedAt,
            finishedAt,
            durationMs: finishedAt - startedAt,
            items: [{
              id: "smoke-model-action",
              toolName: "model_status",
              type: "model",
              title: "Model request",
              detail: "Completed",
              status: "success",
              startedAt,
              finishedAt,
            }],
          };
          session.messages = [{ role: "user", content: "Review these changes", timestamp: "10:00" }, group];
          session.segments = [group];
          session.workState = { runId: 9001, startedAt, finishedAt, status: "success" };
          session.runId = null;
          session.isGenerating = false;
          sidebar.conversationMessageIndexes.delete(session);
          sidebar.renderMessages(sidebar.messagesElement);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const row = sidebar.messagesElement.querySelector(".agent-work-log");
          const header = row?.querySelector(".agent-work-header");
          const tree = row?.querySelector(".agent-work-tree");
          const action = tree?.querySelector(".agent-work-node-row");
          const prompt = sidebar.messagesElement.querySelector(".agent-sidebar-message-user");
          const promptMeta = prompt?.querySelector(".agent-sidebar-message-meta");
          const rect = (element) => {
            const bounds = element.getBoundingClientRect();
            return { top: bounds.top, bottom: bounds.bottom, left: bounds.left, height: bounds.height };
          };
          const completedHeader = rect(header);
          session.isGenerating = true;
          session.runId = group.runId;
          session.workState = { runId: group.runId, startedAt, finishedAt: null, status: "running" };
          group.status = "running";
          sidebar.updateWorkHeader(session, group, Date.now());
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const workingHeader = row.querySelector(".agent-work-header");
          sidebar.__smokeWorkHeaderFixture = { session, original };
          return {
            header: completedHeader,
            tree: rect(tree),
            treeBorderLeftWidth: getComputedStyle(tree).borderLeftWidth,
            action: rect(action),
            promptMeta: rect(promptMeta),
            workingHeader: rect(workingHeader),
          };
        })()`);
        traceStep(`Agent work-header geometry ${JSON.stringify(workHeaderLayout)}`);
        fs.writeFileSync(path.join(directory, "agent-work-layout.json"), JSON.stringify(workHeaderLayout));
        const workLogScreenshotPath = process.env.NCE_AGENT_WORK_LOG_SCREENSHOT_PATH;
        if (workLogScreenshotPath)
          fs.writeFileSync(workLogScreenshotPath, (await win.capturePage()).toPNG());
        await run(`(() => {
          const sidebar = editor.agentSidebar;
          const fixture = sidebar.__smokeWorkHeaderFixture;
          if (!fixture) return false;
          Object.assign(fixture.session, fixture.original);
          delete sidebar.__smokeWorkHeaderFixture;
          sidebar.conversationMessageIndexes.delete(fixture.session);
          sidebar.renderMessages(sidebar.messagesElement);
          return true;
        })()`);
        await run(`(() => {
          const input = editor.agentSidebar.container.querySelector(".agent-sidebar-input");
          input.value = "Draft from the first session";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          editor.agentSidebar.container.querySelector(".agent-conversation-back").click();
        })()`);
        await waitForCondition(
          async () => (await run(`editor.agentSidebar.navigationView === "list" &&
            !editor.agentSidebar.sessionListView.root.hidden &&
            !editor.agentSidebar.sessionListLoading`)) === true,
          { description: "Back to sessions to return to the list" },
        );
        assert.equal(await run(`getComputedStyle(editor.agentSidebar.container.querySelector(".agent-sidebar-header")).display !== "none"`), true);
        await assertSessionListState("after the first conversation", [firstSessionId]);
        await run(`(() => editor.agentSidebar.container.querySelector(".agent-session-new-button").click())()`);
        const secondSessionId = await run(`editor.agentSidebar.activeSessionId`);
        assert.notEqual(secondSessionId, firstSessionId);
        await run(`(() => {
          const input = editor.agentSidebar.container.querySelector(".agent-sidebar-input");
          input.value = "Draft from the second session";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        await run(`(() => editor.agentSidebar.container.querySelector(".agent-conversation-back").click())()`);
        try {
          await waitForCondition(
            async () => (await run(`editor.agentSidebar.navigationView === "list" &&
            !editor.agentSidebar.sessionListView.root.hidden &&
            !editor.agentSidebar.sessionListLoading &&
            [${JSON.stringify(firstSessionId)}, ${JSON.stringify(secondSessionId)}].every(sessionId =>
              [...editor.agentSidebar.sessionListView.listElement.querySelectorAll(".agent-session-open")]
                .some(button => button.dataset.sessionId === sessionId))`)) === true,
            { timeout: 10000, description: "session list to render after the second conversation" },
          );
        } catch (error) {
          const diagnostics = await run(`(async () => {
            const sidebar = editor.agentSidebar;
            const root = sidebar?.sessionListView?.root;
            const list = sidebar?.sessionListView?.listElement;
            const menuState = menu => menu ? {
              id: menu.id || null,
              type: menu.constructor?.name || null,
              isOpen: menu.isOpen === true,
              elementConnected: menu.element?.isConnected === true,
            } : null;
            let storageStatus = null;
            let storageStatusError = null;
            if (typeof window.api?.getAgentConversationStorageStatus === "function") {
              try {
                const status = await Promise.race([
                  window.api.getAgentConversationStorageStatus(),
                  new Promise(resolve => setTimeout(() => resolve({ pending: true }), 750)),
                ]);
                storageStatus = status?.pending ? { pending: true } : {
                  available: status?.available === true,
                  reason: typeof status?.reason === "string" ? status.reason : null,
                  storageBackend: typeof status?.storageBackend === "string" ? status.storageBackend : null,
                };
              } catch (statusError) {
                storageStatusError = {
                  name: statusError?.name || "Error",
                  code: typeof statusError?.code === "string" ? statusError.code : null,
                };
              }
            }
            const sessions = Array.isArray(sidebar?.sessions) ? sidebar.sessions : [];
            const summaries = Array.isArray(sidebar?.sessionSummaries) ? sidebar.sessionSummaries : [];
            const search = sidebar?.sessionListView?.searchInput;
            const manager = editor.sidebarManager;
            const menuContainer = document.querySelector(".sidebar-right .sidebar-menu");
            return {
              sidebar: {
                type: sidebar?.constructor?.name || null,
                isOpen: sidebar?.isOpen === true,
                navigationView: sidebar?.navigationView || null,
                activeSessionId: sidebar?.activeSessionId || null,
                hasSessionListView: Boolean(sidebar?.sessionListView),
                sessionListLoading: sidebar?.sessionListLoading ?? null,
                sessionListError: sidebar?.sessionListError?.reason || null,
                conversationPersistenceAvailable: sidebar?.conversationPersistenceAvailable ?? null,
                conversationPersistenceReady: sidebar?.conversationPersistenceReady ?? null,
                sessionIdsInMemory: sessions.map(session => session?.id).filter(id => typeof id === "string"),
                sessionSummariesIds: summaries.map(summary => summary?.id).filter(id => typeof id === "string"),
                drafts: sessions.map(session => ({
                  id: session?.id || null,
                  hasDraft: typeof session?.draft === "string" && session.draft.length > 0,
                  draftLength: typeof session?.draft === "string" ? session.draft.length : 0,
                })),
              },
              storage: {
                storeStatus: window.__nceAgentRealStoreStatus || null,
                rendererStatus: storageStatus,
                statusError: storageStatusError,
              },
              filter: {
                active: Boolean(search?.value?.trim()),
                length: typeof search?.value === "string" ? search.value.length : 0,
              },
              listDom: {
                rootConnected: root?.isConnected === true,
                rootHidden: root?.hidden ?? null,
                listConnected: list?.isConnected === true,
                listChildCount: list?.childElementCount ?? null,
                renderedSessionIds: [...(list?.querySelectorAll?.(".agent-session-open") || [])]
                  .map(button => button.dataset?.sessionId || null),
                persistenceWarningHidden: sidebar?.sessionListView?.persistenceWarning?.hidden ?? null,
              },
              manager: {
                activeMenu: menuState(manager?.activeMenu),
                rightActiveMenu: menuState(manager?.rightActiveMenu),
                registeredAgentMenu: menuState(manager?.menus?.get("agent")),
              },
              dom: {
                rightSidebarOpen: document.querySelector(".sidebar-right")?.classList.contains("open") === true,
                menuContainerConnected: menuContainer?.isConnected === true,
                menuContainerChildCount: menuContainer?.childElementCount ?? null,
                agentRoots: document.querySelectorAll(".agent-sidebar-container").length,
              },
              persistenceCalls: window.__nceAgentPersistenceCalls || [],
              rendererErrors: window.__nceAgentRendererErrors || [],
            };
          })()`);
          throw new Error(`${error.message}; Agent navigation diagnostics: ${JSON.stringify(diagnostics)}`);
        }
        await assertSessionListState("after the second conversation", [firstSessionId, secondSessionId]);
        const listScreenshotPath = process.env.NCE_AGENT_NAVIGATION_LIST_SCREENSHOT_PATH;
        if (listScreenshotPath)
          fs.writeFileSync(listScreenshotPath, (await win.capturePage()).toPNG());
        assert.equal(await run(`(() => {
          const button = [...editor.agentSidebar.sessionListView.listElement.querySelectorAll(".agent-session-open")]
            .find(item => item.dataset.sessionId === ${JSON.stringify(firstSessionId)});
          if (!button) return false;
          button.click();
          return true;
        })()`), true, "the first session button exists before it is clicked");
        await waitForCondition(
          async () => (await run(`editor.agentSidebar.activeSessionId === ${JSON.stringify(firstSessionId)} &&
            editor.agentSidebar.navigationView === "conversation"`)) === true,
          { description: "reopening the first session" },
        );
        assert.equal(await run(`editor.agentSidebar.inputElement.value`), "Draft from the first session");
        assert.equal(await run(`editor.agentSidebar.getSession(${JSON.stringify(secondSessionId)}).draft`), "Draft from the second session");
        assert.equal(await run(`Object.keys(editor.contextMenuManager.registeredMenus.get("agent-conversation") || {}).join(",")`), "rename,delete");
        assert.equal(await run(`Object.keys(editor.contextMenuManager.registeredMenus.get("agent-session") || {}).join(",")`), "open,rename,delete");
        assert.equal(await run(`(() => {
          const menu = editor.contextMenuManager.registeredMenus.get("agent-conversation");
          const summary = editor.agentSidebar.summaryForSession(editor.agentSidebar.getActiveSession());
          return menu.rename.callback(summary);
        })()`), true);
        assert.equal(await run(`document.activeElement?.className`), "agent-conversation-rename-input");
        await run(`(() => {
          const input = editor.agentSidebar.container.querySelector(".agent-conversation-rename-input");
          input.value = "Renamed from conversation";
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        })()`);
        await waitForCondition(
          async () => (await run(`editor.agentSidebar.getSession(${JSON.stringify(firstSessionId)})?.title`)) === "Renamed from conversation",
          { description: "conversation title rename to complete without leaving the conversation" },
        );
        assert.equal(await run(`editor.agentSidebar.navigationView`), "conversation");
        assert.equal(await run(`editor.agentSidebar.sessions.length`), 2);
        const screenshotPath = process.env.NCE_AGENT_NAVIGATION_SCREENSHOT_PATH;
        if (screenshotPath)
          fs.writeFileSync(screenshotPath, (await win.capturePage()).toPNG());
        traceStep("list, conversation, draft restoration and screenshot checks passed");
      } else if (phase === "notifications") {
        traceStep("notification visual regression checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1100, height: 760 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "notification visual fixture viewport" },
        );
        const notificationVisualResult = await run(
          `(${require("./notifications-ui.cjs").toString()})()`,
        );
        assert.equal(notificationVisualResult.toasts, 4);
        assert.equal(notificationVisualResult.surfaces, 4);
        assert.equal(notificationVisualResult.centerOpen, true);
        const notificationScreenshotPath =
          process.env.NCE_NOTIFICATION_SCREENSHOT_PATH;
        if (notificationScreenshotPath) {
          fs.writeFileSync(
            notificationScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        await run(`(() => {
          editor.notificationManager.clearHistory();
          editor.notificationCenterView.close({ restoreFocus: false });
          editor.notificationManager.flushPersist?.();
          return true;
        })()`);
        traceStep("notification visual regression checks passed");
      } else if (phase === "source-control") {
        traceStep("Source Control visual checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1100, height: 760 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "Source Control visual fixture viewport" },
        );
        // The Settings button must open the native menu snug against the button
        // (left edge at the button right edge) with its bottom level with the
        // icon bottom, not a custom panel and not the cursor.
        // Spy on openContextMenu so no real native menu pops during the phase.
        const settingsMenuProbe = await run(`(() => {
          const manager = editor.contextMenuManager;
          const original = manager.openContextMenu.bind(manager);
          const opened = [];
          manager.openContextMenu = (name, context, position) => {
            opened.push([name, context, position]);
            return Promise.resolve();
          };
          const button = editor.sidebarManager.tabSelector
            .querySelector(".sidebar-settings-icon");
          const icon = button.querySelector("i");
          const buttonRect = button.getBoundingClientRect();
          const iconRect = icon.getBoundingClientRect();
          button.click();
          manager.openContextMenu = original;
          return {
            opened: JSON.parse(JSON.stringify(opened)),
            customPanel: Boolean(document.querySelector(".sidebar-settings-menu")),
            anchor: {
              x: buttonRect.right,
              y: iconRect.bottom,
              verticalAlign: "bottom",
            },
            buttonRight: buttonRect.right,
            iconBottom: iconRect.bottom,
          };
        })()`);
        assert.equal(settingsMenuProbe.opened.length, 1);
        assert.equal(settingsMenuProbe.opened[0][0], "sidebar-settings");
        assert.equal(settingsMenuProbe.opened[0][1], null);
        assert.deepEqual(settingsMenuProbe.opened[0][2], settingsMenuProbe.anchor);
        assert.equal(
          settingsMenuProbe.anchor.x,
          settingsMenuProbe.buttonRight,
          "the settings menu left edge is snug against the button right edge",
        );
        assert.equal(
          settingsMenuProbe.anchor.y,
          settingsMenuProbe.iconBottom,
          "the settings menu bottom aligns with the icon bottom",
        );
        assert.equal(settingsMenuProbe.anchor.verticalAlign, "bottom");
        assert.equal(settingsMenuProbe.customPanel, false);
        const sourceControlNoWorkspace = await run(
          `(${require("./source-control-ui.cjs").toString()})("", "no-workspace")`,
        );
        assert.equal(sourceControlNoWorkspace.mode, "no-workspace");
        const explorerNoWorkspaceScreenshotPath =
          process.env.NCE_EXPLORER_NOWORKSPACE_SCREENSHOT_PATH;
        if (explorerNoWorkspaceScreenshotPath) {
          await run(`(() => {
            editor.sidebarManager.openMenu("file-explorer");
            return true;
          })()`);
          // Let the compositor paint the switched sidebar before capture.
          await new Promise((resolve) => setTimeout(resolve, 500));
          fs.writeFileSync(
            explorerNoWorkspaceScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        const noWorkspaceScreenshotPath =
          process.env.NCE_SOURCE_CONTROL_NOWORKSPACE_SCREENSHOT_PATH;
        if (noWorkspaceScreenshotPath) {
          await run(`(() => {
            editor.sidebarManager.openMenu("git");
            return true;
          })()`);
          // The sidebar was just reopened; let the compositor paint it before
          // capture or the PNG keeps the previous (closed) surface.
          await new Promise((resolve) => setTimeout(resolve, 500));
          fs.writeFileSync(
            noWorkspaceScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        const sourceControlWorkspaceInput = path.join(
          directory,
          "source-control-workspace",
        );
        fs.mkdirSync(sourceControlWorkspaceInput, { recursive: true });
        assert.equal(
          await selectWorkspace(sourceControlWorkspaceInput),
          true,
          "Source Control fixture workspace opens",
        );
        const sourceControlWorkspace = await fs.promises.realpath(
          sourceControlWorkspaceInput,
        );
        await waitForCondition(
          async () =>
            (await run(
              `editor.fileExplorer.rootPath === ${JSON.stringify(sourceControlWorkspace)}`,
            )) === true,
          { timeout: 10000, description: "Source Control workspace to become active" },
        );
        const noRepoScreenshotPath =
          process.env.NCE_SOURCE_CONTROL_NOREPO_SCREENSHOT_PATH;
        const sourceControlNoRepo = await run(
          `(${require("./source-control-ui.cjs").toString()})(${JSON.stringify(sourceControlWorkspace)}, "no-repository")`,
        );
        assert.equal(sourceControlNoRepo.mode, "no-repository");
        // The Source Control "more options" button opens its native menu at a
        // static diagonal anchor (button bottom-right), not below it and not
        // at the mouse cursor.
        const gitMenuAnchorProbe = await run(`(() => {
          const manager = editor.contextMenuManager;
          const original = manager.openContextMenu.bind(manager);
          const opened = [];
          manager.openContextMenu = (name, context, position) => {
            opened.push([name, position == null ? null : position]);
            return Promise.resolve();
          };
          const button = editor.gitSidebar.menuButton;
          const rect = button.getBoundingClientRect();
          button.click();
          manager.openContextMenu = original;
          return {
            opened: JSON.parse(JSON.stringify(opened)),
            expected: { x: rect.right, y: rect.bottom },
          };
        })()`);
        assert.equal(gitMenuAnchorProbe.opened.length, 1);
        assert.equal(gitMenuAnchorProbe.opened[0][0], "git-header");
        assert.deepEqual(
          gitMenuAnchorProbe.opened[0][1],
          gitMenuAnchorProbe.expected,
          "the more-options menu opens diagonally at the button bottom-right",
        );
        if (noRepoScreenshotPath) {
          // Git was just remounted after the explorer checks; let the
          // compositor paint it before capture.
          await new Promise((resolve) => setTimeout(resolve, 500));
          fs.writeFileSync(
            noRepoScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        const explorerEmptyScreenshotPath =
          process.env.NCE_EXPLORER_EMPTY_SCREENSHOT_PATH;
        if (explorerEmptyScreenshotPath) {
          await run(`(() => {
            editor.sidebarManager.openMenu("file-explorer");
            return true;
          })()`);
          // Let the compositor paint the switched sidebar before capture.
          await new Promise((resolve) => setTimeout(resolve, 500));
          fs.writeFileSync(
            explorerEmptyScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        const sourceControlInit = await run(
          `(${require("./source-control-ui.cjs").toString()})(${JSON.stringify(sourceControlWorkspace)}, "initialize")`,
        );
        assert.equal(sourceControlInit.mode, "clean");
        assert.ok(sourceControlInit.branch, "Source Control displays its branch");
        // CI machines have no global Git identity; keep the fixture hermetic.
        for (const [key, value] of [
          ["user.name", "NCE Test"],
          ["user.email", "nce@example.invalid"],
          ["commit.gpgsign", "false"],
          ["core.autocrlf", "false"],
        ]) {
          execFileSync(
            "git",
            ["-C", sourceControlWorkspace, "config", key, value],
            { stdio: "ignore" },
          );
        }
        // Branch switching needs a commit so the default branch ref exists.
        fs.writeFileSync(
          path.join(sourceControlWorkspace, "source-control-base.txt"),
          "base\n",
        );
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "add", "--", "source-control-base.txt"],
          { stdio: "ignore" },
        );
        execFileSync(
          "git",
          [
            "-C", sourceControlWorkspace,
            "commit", "-q", "-m", "Seed Source Control fixture",
          ],
          { stdio: "ignore" },
        );
        // Enough commits to exercise progressive history loading in the sidebar.
        for (let index = 0; index < 54; index += 1) {
          execFileSync(
            "git",
            [
              "-C", sourceControlWorkspace,
              "commit", "-q", "--allow-empty",
              "-m", `Fixture history ${String(index + 1).padStart(2, "0")}`,
            ],
            { stdio: "ignore" },
          );
        }
        const sourceControlResult = await run(
          `(${require("./source-control-ui.cjs").toString()})(${JSON.stringify(sourceControlWorkspace)}, "repository")`,
        );
        assert.equal(sourceControlResult.mode, "clean");
        assert.ok(sourceControlResult.branch, "Source Control displays its branch");
        // The app stores workspace state in .nce/; keep it out of the fixture status.
        fs.appendFileSync(
          path.join(sourceControlWorkspace, ".git", "info", "exclude"),
          "\n.nce/\n",
        );
        // A real merge conflict must surface the abort banner and recover cleanly.
        const fixtureBranch = execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "rev-parse", "--abbrev-ref", "HEAD"],
          { encoding: "utf8" },
        ).trim();
        const fixtureBasePath = path.join(
          sourceControlWorkspace,
          "source-control-base.txt",
        );
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "checkout", "-q", "-b", "abort-side"],
          { stdio: "ignore" },
        );
        fs.writeFileSync(fixtureBasePath, "side change\n");
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "commit", "-q", "-am", "Side change"],
          { stdio: "ignore" },
        );
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "checkout", "-q", fixtureBranch],
          { stdio: "ignore" },
        );
        fs.writeFileSync(fixtureBasePath, "main change\n");
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "commit", "-q", "-am", "Main change"],
          { stdio: "ignore" },
        );
        let fixtureMergeConflict = false;
        try {
          execFileSync(
            "git",
            ["-C", sourceControlWorkspace, "merge", "--no-edit", "abort-side"],
            { stdio: "ignore" },
          );
        } catch {
          fixtureMergeConflict = true;
        }
        assert.ok(fixtureMergeConflict, "the fixture merge produces a real conflict");
        const sourceControlAbort = await run(`(async () => {
          const git = editor.gitSidebar;
          await git.refresh({ reason: "manual" });
          const detectDeadline = Date.now() + 5000;
          while (git.status?.merging !== true && Date.now() < detectDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          if (git.status?.merging !== true)
            return { ok: false, reason: "merge state not detected" };
          if (git.operationBanner.hidden !== false)
            return { ok: false, reason: "abort banner is hidden" };
          const label = git.operationBannerButton.textContent;
          git.operationBannerButton.click();
          if (git.operationDialog?.open !== true)
            return { ok: false, reason: "abort confirmation did not open" };
          const mode = git.operationDialog.dataset.mode;
          const title = git.operationDialogTitle.textContent;
          git.operationDialogConfirmButton.click();
          const abortDeadline = Date.now() + 8000;
          // A status snapshot can straddle the abort (entries read before the
          // worktree reset, MERGE_HEAD checked after), so force fresh refreshes
          // until the converged snapshot is clean instead of trusting the first.
          while (Date.now() < abortDeadline) {
            if (!git.aborting && git.status?.merging === false) {
              if ((git.status?.entries?.length ?? -1) === 0) break;
              await git.refresh({ reason: "manual" });
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          return {
            ok: git.status?.merging === false && git.operationBanner.hidden === true,
            label,
            mode,
            title,
            notice: git.notice,
            entries: git.status?.entries?.length ?? -1,
          };
        })()`);
        assert.equal(
          sourceControlAbort.ok,
          true,
          `merge abort recovers: ${JSON.stringify(sourceControlAbort)}`,
        );
        assert.equal(sourceControlAbort.label, "Abort Merge");
        assert.equal(sourceControlAbort.mode, "abort");
        assert.equal(sourceControlAbort.title, "Abort Merge");
        assert.equal(sourceControlAbort.entries, 0, "the worktree is clean after abort");
        assert.equal(
          execFileSync(
            "git",
            ["-C", sourceControlWorkspace, "status", "--porcelain"],
            { encoding: "utf8" },
          ).trim(),
          "",
          "git reports a clean worktree after the abort",
        );
        assert.ok(
          !fs.existsSync(path.join(sourceControlWorkspace, ".git", "MERGE_HEAD")),
          "MERGE_HEAD is removed by the abort",
        );
        // A real bare remote exercises the sync strip (push/fetch) and remotes dialog.
        const sourceControlRemote = path.join(directory, "source-control-remote.git");
        execFileSync("git", ["init", "-q", "--bare", sourceControlRemote], { stdio: "ignore" });
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "remote", "add", "origin", sourceControlRemote],
          { stdio: "ignore" },
        );
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "push", "-q", "-u", "origin", fixtureBranch],
          { stdio: "ignore" },
        );
        // A bare init sets HEAD to the platform default branch, which may not be the
        // pushed one; point it at the pushed branch so clones can check out a worktree.
        execFileSync(
          "git",
          ["-C", sourceControlRemote, "symbolic-ref", "HEAD", `refs/heads/${fixtureBranch}`],
          { stdio: "ignore" },
        );
        execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "commit", "-q", "--allow-empty", "-m", "Sync fixture local commit"],
          { stdio: "ignore" },
        );
        const syncLocalHead = execFileSync(
          "git",
          ["-C", sourceControlWorkspace, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).trim();
        const sourceControlSync = await run(`(async () => {
          const git = editor.gitSidebar;
          await git.refresh({ reason: "manual" });
          const upstreamDeadline = Date.now() + 5000;
          while (!git.status?.branch?.upstream && Date.now() < upstreamDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          if (!git.status?.branch?.upstream)
            return { ok: false, reason: "upstream not detected" };
          if (git.syncStrip?.hidden !== false)
            return { ok: false, reason: "sync strip is hidden" };
          const pushBadge = git.syncPushCount.hidden === false ? git.syncPushCount.textContent : null;
          const aheadBefore = git.status.branch.ahead;
          git.syncPushButton.click();
          const pushDeadline = Date.now() + 8000;
          while ((git.syncing || git.status?.branch?.ahead !== 0) && Date.now() < pushDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          const pushNotice = git.notice;
          const aheadAfterPush = git.status?.branch?.ahead;
          git.syncFetchButton.click();
          const fetchDeadline = Date.now() + 8000;
          while (!/Fetched/.test(git.notice || "") && Date.now() < fetchDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          const fetchNotice = git.notice;
          const opening = git.openRemotesDialog();
          const dialogDeadline = Date.now() + 5000;
          while (git.remotesDialog?.open !== true && Date.now() < dialogDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          if (git.remotesDialog?.open !== true)
            return { ok: false, reason: "remotes dialog did not open" };
          const rows = Array.from(git.remotesList.children, (row) => row.dataset.remote);
          const defaultTag =
            git.remotesList.children[0]?.children[0]?.children[0]?.children?.length === 1;
          git.remotesCloseButton.click();
          await opening;
          return {
            ok: true,
            pushBadge,
            aheadBefore,
            aheadAfterPush,
            pushNotice,
            fetchNotice,
            rows,
            defaultTag,
            dialogClosed: git.remotesDialog.open === false,
          };
        })()`);
        assert.equal(
          sourceControlSync.ok,
          true,
          `sync strip and remotes dialog work: ${JSON.stringify(sourceControlSync)}`,
        );
        assert.equal(sourceControlSync.pushBadge, "1", "the push badge shows the ahead count");
        assert.equal(sourceControlSync.aheadBefore, 1);
        assert.equal(sourceControlSync.aheadAfterPush, 0, "push clears the ahead count");
        assert.match(sourceControlSync.pushNotice, /Pushed/);
        assert.match(sourceControlSync.fetchNotice, /Fetched/);
        assert.deepEqual(sourceControlSync.rows, ["origin"]);
        assert.equal(sourceControlSync.defaultTag, true, "the default remote is tagged");
        assert.equal(sourceControlSync.dialogClosed, true);
        assert.equal(
          execFileSync(
            "git",
            ["-C", sourceControlRemote, "rev-parse", fixtureBranch],
            { encoding: "utf8" },
          ).trim(),
          syncLocalHead,
          "the sync strip push published the local commit to the real remote",
        );
        // A real clone through the dialog must clone the bare remote and open the
        // result through the existing project system, not just render a dialog.
        const cloneDestinationInput = path.join(directory, "source-control-clone-dest");
        fs.mkdirSync(cloneDestinationInput, { recursive: true });
        await authorizeWorkspace(cloneDestinationInput);
        const cloneDestination = await fs.promises.realpath(cloneDestinationInput);
        const clonedExpected = path.join(cloneDestination, "cloned-fixture");
        const sourceControlClone = await run(`(async () => {
          const git = editor.gitSidebar;
          const opening = git.openCloneDialog();
          const openDeadline = Date.now() + 5000;
          while (git.cloneDialog?.open !== true && Date.now() < openDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          if (git.cloneDialog?.open !== true)
            return { ok: false, reason: "clone dialog did not open" };
          git.cloneUrlInput.value = ${JSON.stringify(sourceControlRemote)};
          git.cloneDestination = ${JSON.stringify(cloneDestination)};
          git.cloneFolderInput.value = "cloned-fixture";
          await git.submitClone();
          const expected = ${JSON.stringify(clonedExpected)};
          const switchDeadline = Date.now() + 15000;
          while (editor.fileExplorer.rootPath !== expected && Date.now() < switchDeadline)
            await new Promise((resolve) => setTimeout(resolve, 50));
          const settleDeadline = Date.now() + 10000;
          while (
            (git.loading || git.getViewState().mode === "loading") &&
            Date.now() < settleDeadline
          )
            await new Promise((resolve) => setTimeout(resolve, 50));
          await opening;
          return {
            ok: editor.fileExplorer.rootPath === expected,
            rootPath: editor.fileExplorer.rootPath,
            expected,
            mode: git.getViewState().mode,
            branch: git.getBranchLabel?.() || null,
            dialogClosed: git.cloneDialog?.open === false,
            cloneError: git.cloneError?.textContent || "",
          };
        })()`);
        assert.equal(
          sourceControlClone.ok,
          true,
          `the clone dialog cloned and opened the repository: ${JSON.stringify(sourceControlClone)}`,
        );
        assert.equal(sourceControlClone.dialogClosed, true, "the clone dialog closes on success");
        assert.ok(
          ["clean", "changes"].includes(sourceControlClone.mode),
          `the cloned repository opens as a repository: ${JSON.stringify(sourceControlClone)}`,
        );
        assert.ok(sourceControlClone.branch, "the cloned repository displays its branch");
        assert.equal(
          execFileSync(
            "git",
            ["-C", clonedExpected, "rev-parse", "--is-inside-work-tree"],
            { encoding: "utf8" },
          ).trim(),
          "true",
          "the cloned folder is a real Git worktree",
        );
        assert.equal(
          execFileSync(
            "git",
            ["-C", clonedExpected, "rev-parse", "HEAD"],
            { encoding: "utf8" },
          ).trim(),
          syncLocalHead,
          "the clone fetched the real commit from the bare remote",
        );
        // Restore the fixture workspace so the visual phase is unchanged.
        assert.equal(await selectWorkspace(sourceControlWorkspaceInput), true);
        await waitForCondition(
          async () =>
            (await run(
              `editor.fileExplorer.rootPath === ${JSON.stringify(sourceControlWorkspace)}`,
            )) === true,
          { timeout: 10000, description: "Source Control fixture workspace restored after clone" },
        );
        await run(`(() => {
          editor.notificationManager.clearHistory();
          editor.notificationManager.flushPersist?.();
          return true;
        })()`);
        await new Promise((resolve) => setTimeout(resolve, 220));
        const sourceControlScreenshotPath =
          process.env.NCE_SOURCE_CONTROL_SCREENSHOT_PATH;
        if (sourceControlScreenshotPath) {
          fs.writeFileSync(
            sourceControlScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        await run(`editor.sidebarManager.closeSidebar("left")`);
        traceStep("Source Control visual checks passed");
      } else if (phase === "tabs") {
        traceStep("large-file and tab-scroll checks started");
        const gutterSmokePath = path.join(directory, "gutter-large.js");
        const gutterSmokeLine = `const gutterSmokeValue = "${"x".repeat(90)}";`;
        fs.writeFileSync(
          gutterSmokePath,
          Array.from({ length: 12000 }, () => gutterSmokeLine).join("\n"),
        );
        assert.equal(await authorizeFile(gutterSmokePath), gutterSmokePath);
        await waitForCondition(
          async () =>
            (await run("!editor.tabManager.activeFile || editor.tabManager.activeFile.isLoaded")) === true,
          { description: "the restored tab to load before exercising tab scrolling" },
        );
        const gutterLoad = await run(`(async () => {
          const manager = editor.tabManager;
          const originalFile = manager.activeFile;
          const originalTabs = [...manager.tabs];
          const queuedIdleCallbacks = [];
          const requestIdleCallback = window.requestIdleCallback;
          window.__gutterSmokeOriginalFile = originalFile;
          window.__gutterSmokeOriginalTabs = originalTabs;
          window.requestIdleCallback = (callback) => {
            queuedIdleCallbacks.push(callback);
            return queuedIdleCallbacks.length;
          };
          try {
            const File = originalFile.constructor;
            const largeFile = new File(
              editor,
              manager.getNextID(),
              "gutter-large.js",
              ${JSON.stringify(gutterSmokePath)},
            );
            window.__gutterSmokeFile = largeFile;
            await manager.openFile(largeFile);
            const state = largeFile.loadingState;
            if (state?.status !== "loading" || state.expectedTotalLines !== 12000 ||
                largeFile.lines.length >= state.expectedTotalLines || !queuedIdleCallbacks.length) {
              throw Error("Large gutter fixture did not remain in progressive loading");
            }

            const layer = document.querySelector(".line-numbers");
            const context = document.createElement("canvas").getContext("2d");
            context.font = getComputedStyle(layer).font;
            const longestNumberWidth = context.measureText("88888").width;
            const layerWidth = layer.getBoundingClientRect().width;
            if (layerWidth + 0.5 < longestNumberWidth + 15) {
              throw Error("Progressive gutter clipped expected 5-digit labels: " + layerWidth + "px");
            }
            if (Math.abs(editor.baseX - layerWidth - 10) > 0.5 ||
                editor.output.style.left !== editor.baseX + "px") {
              throw Error("Editor output did not move with the initial gutter width");
            }
            return { layerWidth, longestNumberWidth, loadedLines: largeFile.lines.length };
          } finally {
            window.requestIdleCallback = requestIdleCallback;
            for (const callback of queuedIdleCallbacks) {
              requestIdleCallback(callback, { timeout: 100 });
            }
          }
        })()`);
        assert.ok(gutterLoad.layerWidth + 0.5 >= gutterLoad.longestNumberWidth + 15);
        assert.ok(gutterLoad.loadedLines < 12000);
        await waitForCondition(
          async () =>
            (await run('window.__gutterSmokeFile?.loadingState?.status === "loaded"')) === true,
          { timeout: 15000, description: "progressive gutter fixture to finish loading" },
        );
        const fullGutterState = await run(`(() => {
          const file = window.__gutterSmokeFile;
          editor.cursorController.setCursorPosition(12000, 0);
          const layer = document.querySelector(".line-numbers");
          const line = [...layer.children].find((element) => element.textContent === "12000");
          if (!line) throw Error("Last 5-digit line number was not rendered");
          const layerRect = layer.getBoundingClientRect();
          const lineRect = line.getBoundingClientRect();
          const context = document.createElement("canvas").getContext("2d");
          context.font = getComputedStyle(layer).font;
          return {
            lineCount: file.lines.length,
            lineNumber: line.textContent,
            layerWidth: layerRect.width,
            lineLeft: lineRect.left,
            lineRight: lineRect.right,
            layerLeft: layerRect.left,
            layerRight: layerRect.right,
            requiredWidth: context.measureText("88888").width + 15,
          };
        })()`);
        assert.equal(fullGutterState.lineCount, 12000);
        assert.ok(fullGutterState.layerWidth + 0.5 >= fullGutterState.requiredWidth);
        assert.ok(fullGutterState.lineLeft >= fullGutterState.layerLeft - 0.5);
        assert.ok(fullGutterState.lineRight <= fullGutterState.layerRight + 0.5);
        const smallFileGutterWidth = await run(`(async () => {
          const manager = editor.tabManager;
          await manager.setFocusTab(window.__gutterSmokeOriginalFile);
          const smallWidth = document.querySelector(".line-numbers").getBoundingClientRect().width;
          await manager.setFocusTab(window.__gutterSmokeFile);
          return smallWidth;
        })()`);
        assert.equal(smallFileGutterWidth, 50);
        const mixedTabNavigation = await run(`(async () => {
          const manager = editor.tabManager;
          const file = window.__gutterSmokeFile;
          const originalTabs = window.__gutterSmokeOriginalTabs;
          const settings = {
            id: manager.getNextID(),
            type: "settings",
            name: "Settings",
          };
          const frame = () => new Promise(requestAnimationFrame);
          manager.tabs = [file, settings];
          manager.activeTab = file;
          manager.refresh();

          await editor.keyBinding.control_next_tab();
          const fileToView = manager.activeTab === settings &&
            manager.activeFile === null &&
            editor.editorOBJ.classList.contains("editor-settings-active") &&
            getComputedStyle(editor.cD).display === "none";

          await editor.keyBinding.control_previous_tab();
          const viewToFile = manager.activeTab === file &&
            manager.activeFile === file &&
            !editor.editorOBJ.classList.contains("editor-settings-active") &&
            getComputedStyle(editor.cD).display !== "none";

          await editor.keyBinding.control_next_tab();
          await editor.keyBinding.control_next_tab();
          const nextWraps = manager.activeTab === file;
          await editor.keyBinding.control_previous_tab();
          const previousWraps = manager.activeTab === settings;

          manager.tabs = [settings];
          manager.activeTab = settings;
          manager.refresh();
          const oneViewDisablesCycling = manager.canCycleTabs === false &&
            editor.keyBinding.isActionEnabled("next_tab") === false &&
            editor.keyBinding.isActionEnabled("previous_tab") === false;
          editor.keyBinding.exec({ action: "next_tab" }, {});
          const disabledActionKeepsView = manager.activeTab === settings;

          manager.tabs = [...originalTabs, file];
          await manager.setFocusTab(file);
          await frame();
          return { fileToView, viewToFile, nextWraps, previousWraps,
            oneViewDisablesCycling, disabledActionKeepsView };
        })()`);
        assert.equal(mixedTabNavigation.fileToView, true);
        assert.equal(mixedTabNavigation.viewToFile, true);
        assert.equal(mixedTabNavigation.nextWraps, true);
        assert.equal(mixedTabNavigation.previousWraps, true);
        assert.equal(mixedTabNavigation.oneViewDisablesCycling, true);
        assert.equal(mixedTabNavigation.disabledActionKeepsView, true);
        await waitForCondition(
          () => nce.window.appMenu?.canCycleTabs === true,
          { description: "native tab cycling to enable with multiple tabs" },
        );
        if (process.platform === "darwin") {
          assert.equal(nce.window.appMenu.menu.getMenuItemById("next-tab").enabled, true);
          assert.equal(nce.window.appMenu.menu.getMenuItemById("previous-tab").enabled, true);
        }
        const gutterSidebarWidths = await run(`(async () => {
          const manager = editor.sidebarManager;
          const layer = document.querySelector(".line-numbers");
          const getWidth = () => layer.getBoundingClientRect().width;
          const frame = () => new Promise(requestAnimationFrame);
          const originalLeft = document.querySelector(".sidebar-left").classList.contains("open");
          const originalRight = document.querySelector(".sidebar-right").classList.contains("open");
          const result = {};
          try {
            manager.closeSidebar("left");
            manager.closeSidebar("right");
            await frame();
            result.none = getWidth();
            manager.openSidebar("left");
            await frame();
            result.left = getWidth();
            manager.closeSidebar("left");
            manager.openSidebar("right");
            await frame();
            result.right = getWidth();
            manager.openSidebar("left");
            await frame();
            result.both = getWidth();
          } finally {
            if (originalLeft) manager.openSidebar("left");
            else manager.closeSidebar("left");
            if (originalRight) manager.openSidebar("right");
            else manager.closeSidebar("right");
            await frame();
          }
          return result;
        })()`);
        for (const width of Object.values(gutterSidebarWidths)) {
          assert.ok(Math.abs(width - fullGutterState.layerWidth) <= 0.5);
        }
        const emptyLineCaretPath = path.join(directory, "empty-line-caret.js");
        fs.writeFileSync(
          emptyLineCaretPath,
          "const first = 1;\n\nconst third = 3;\n",
        );
        assert.equal(await authorizeFile(emptyLineCaretPath), emptyLineCaretPath);
        const emptyLineCaret = await run(`(async () => {
          const manager = editor.tabManager;
          const File = window.__gutterSmokeOriginalFile.constructor;
          const file = new File(
            editor,
            manager.getNextID(),
            "empty-line-caret.js",
            ${JSON.stringify(emptyLineCaretPath)},
          );
          await manager.openFile(file);
          editor.cursorController.setCursorPosition(2, 0);
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          const line = editor.output.children[1];
          const caretRect = editor.cD.getBoundingClientRect();
          const outputRect = editor.output.getBoundingClientRect();
          const gutterRect = document.querySelector(".line-numbers").getBoundingClientRect();
          const state = {
            lineText: line?.textContent,
            display: getComputedStyle(editor.cD).display,
            opacity: getComputedStyle(editor.cD).opacity,
            caretLeft: caretRect.left,
            outputLeft: outputRect.left,
            gutterRight: gutterRect.right,
            row: file.row,
            column: file.column,
          };
          await manager.closeFile(file.id);
          return state;
        })()`);
        assert.equal(emptyLineCaret.lineText, "");
        assert.equal(emptyLineCaret.row, 2);
        assert.equal(emptyLineCaret.column, 0);
        assert.equal(emptyLineCaret.display, "block");
        assert.equal(emptyLineCaret.opacity, "1");
        assert.ok(
          emptyLineCaret.caretLeft >= emptyLineCaret.gutterRight,
          `Empty-line caret is hidden under the gutter: ${JSON.stringify(emptyLineCaret)}`,
        );
        assert.ok(
          Math.abs(emptyLineCaret.caretLeft - emptyLineCaret.outputLeft) <= 1,
          `Empty-line caret is not at the text origin: ${JSON.stringify(emptyLineCaret)}`,
        );
        const tabScrollState = await run(`(async () => {
          const manager = editor.tabManager;
          let file = manager.activeFile;
          if (!file) {
            file = manager.createEmptyFile();
            await manager.setFocusFile(file);
          }
          const tabs = [file, ...Array.from({ length: 28 }, (_, index) => ({
            id: 10000 + index,
            type: "settings",
            name: \`scroller tab \${String(index + 1).padStart(2, "0")}\`,
          }))];
          manager.tabs = tabs;
          manager.activeTab = file;
          manager.refresh();

          const list = document.querySelector(".file-manager .files-ul");
          const container = document.querySelector(".file-manager");
          const tabScroller = manager.tabScroller;
          const scroller = tabScroller?.hScroller;
          if (!list || !container || !scroller) throw Error("Tab scroller did not initialize");
          if (list.scrollWidth <= list.clientWidth) throw Error("Test tabs did not overflow the tab bar");
          if (!scroller.active || !scroller.scrollerFast.hasClass("page-scroller-compact")) {
            throw Error("NCE tab scroller is not active in compact mode");
          }

          const tabNodes = [...list.children];
          window.__tabScrollerTestNodes = tabNodes;
          const lastTab = tabNodes.at(-1);
          tabScroller.ensureElementVisible(lastTab);
          const listRect = list.getBoundingClientRect();
          const activeRect = lastTab.getBoundingClientRect();
          if (activeRect.left < listRect.left - 1 || activeRect.right > listRect.right + 1) {
            throw Error("ensureElementVisible did not reveal the target tab");
          }

          tabScroller.ensureElementVisible(tabNodes[0]);
          const trackRect = scroller.scrollerOBJ.getBoundingClientRect();
          const thumbRect = scroller.itemOBJ.getBoundingClientRect();
          return {
            visibleWidth: list.clientWidth,
            totalWidth: list.scrollWidth,
            compactHeight: getComputedStyle(scroller.scrollerOBJ).height,
            trackLeft: trackRect.left,
            trackWidth: trackRect.width,
            thumbLeft: thumbRect.left,
            thumbTop: thumbRect.top,
            thumbWidth: thumbRect.width,
            thumbHeight: thumbRect.height,
          };
        })()`);
        assert.ok(tabScrollState.totalWidth > tabScrollState.visibleWidth);
        assert.equal(tabScrollState.compactHeight, "6px");
        traceStep("large-file and tab-scroll checks passed");

        const sidebarOriginalBounds = win.getBounds();
        const sidebarWasMaximized = win.isMaximized();
        traceStep(`sidebar layout checks started (maximized=${sidebarWasMaximized}, bounds=${JSON.stringify(sidebarOriginalBounds)})`);
        const restoreNativeWindowState = async (description) => {
          if (win.isMinimized()) win.restore();
          if (process.platform === "darwin") app.focus({ steal: true });
          win.show();
          win.focus();
          if (win.isFullScreen()) {
            win.setFullScreen(false);
            await waitForCondition(
              () => !win.isFullScreen(),
              { timeout: 10000, description: `${description}: window to leave fullscreen` },
            );
          }
          if (win.isMaximized()) {
            win.unmaximize();
            try {
              await waitForCondition(
                () => !win.isMaximized(),
                { timeout: 10000, description },
              );
            } catch (error) {
              const bounds = win.getBounds();
              throw new Error(`${error.message}; BrowserWindow=${JSON.stringify({
                maximized: win.isMaximized(),
                fullscreen: win.isFullScreen(),
                minimized: win.isMinimized(),
                focused: win.isFocused(),
                bounds,
                normalBounds: win.getNormalBounds(),
              })}`, { cause: error });
            }
          }
        };
        const readSidebarLayout = () => run(`(() => {
          const sidebarManager = editor.sidebarManager;
          const fileManager = document.querySelector(".file-manager");
          const editorElement = document.querySelector(".editor");
          const bottomBar = document.querySelector(".bottomBar");
          const mainSection = document.querySelector(".main-section");
          const list = document.querySelector(".file-manager .files-ul");
          const tabScroller = editor.tabManager.tabScroller;
          const scroller = tabScroller.hScroller;
          const leftSidebar = document.querySelector(".sidebar-left");
          const rightSidebar = document.querySelector(".sidebar-right");
          const editorRect = editorElement.getBoundingClientRect();
          const bottomBarRect = bottomBar.getBoundingClientRect();
          const boundaryElement = document.elementFromPoint(
            editorRect.left + 25,
            bottomBarRect.top + 0.5,
          );
          const proportion = scroller.calculProp();
          const hasMeasurableRatio = list.scrollWidth > 0 && list.clientWidth > 0;
          return {
            mainWidth: mainSection.clientWidth,
            minEditorWidth: sidebarManager.constructor.MIN_EDITOR_CONTENT_WIDTH,
            editorLeft: editorElement.getBoundingClientRect().left - mainSection.getBoundingClientRect().left,
            editorRight: mainSection.getBoundingClientRect().right - editorElement.getBoundingClientRect().right,
            editorWidth: editorElement.clientWidth,
            fileLeft: fileManager.getBoundingClientRect().left - mainSection.getBoundingClientRect().left,
            fileRight: mainSection.getBoundingClientRect().right - fileManager.getBoundingClientRect().right,
            fileWidth: fileManager.clientWidth,
            inlineLeft: fileManager.style.left,
            inlineRight: fileManager.style.right,
            inlineWidth: fileManager.style.width,
            listWidth: list.clientWidth,
            leftOpen: leftSidebar.classList.contains("open"),
            rightOpen: rightSidebar.classList.contains("open"),
            bottomBarOwnsEditorBoundary: boundaryElement?.closest(".bottomBar") === bottomBar,
            leftWidth: leftSidebar.getBoundingClientRect().width,
            rightWidth: rightSidebar.getBoundingClientRect().width,
            effectiveLeftWidth: leftSidebar.classList.contains("open")
              ? leftSidebar.getBoundingClientRect().width : 0,
            effectiveRightWidth: rightSidebar.classList.contains("open")
              ? rightSidebar.getBoundingClientRect().width : 0,
            nodesPreserved: window.__tabScrollerTestNodes.every(
              (node, index) => list.children[index] === node,
            ),
            overflow: list.scrollWidth > list.clientWidth,
            proportion,
            expectedProportion: hasMeasurableRatio
              ? (list.clientWidth / list.scrollWidth) * 100 : null,
            tabScrollerWidth: tabScroller.clientWidth,
            // The tab strip is the scrollable list plus the action zone beside
            // it, so the list is narrower than the strip by the zone's width.
            // Measured here as well as in the sidebar snapshot, because the
            // narrow and wide viewport states are read through this one.
            actionZoneWidth: document.querySelector(".file-manager .tab-strip-actions")
              ?.getBoundingClientRect().width ?? 0,
            actionZoneVisible: (() => {
              const zone = document.querySelector(".file-manager .tab-strip-actions");
              if (!zone) return false;
              const rect = zone.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            })(),
            runControlOutsideList: (() => {
              const control = document.querySelector(".execution-button");
              if (!control) return true;
              return !list.contains(control);
            })(),
            gutterWidth: document.querySelector(".line-numbers").getBoundingClientRect().width,
            thumbWidth: scroller.itemOBJWidth,
            expectedThumbWidth: Math.max(
              scroller.scrollerOBJWidth * (proportion / 100),
              20,
            ),
            trackWidth: scroller.scrollerOBJWidth,
          };
        })()`);
        const waitForSidebarLayout = async (description) => {
          await waitForCondition(async () => {
            const state = await readSidebarLayout();
            return (
              Math.abs(state.mainWidth - win.getContentBounds().width) <= 1 &&
              state.fileWidth >= state.minEditorWidth &&
              state.listWidth > 0 &&
              state.trackWidth > 0 &&
              Math.abs(state.listWidth - state.trackWidth) < 1
            );
          }, { timeout: 5000, description }).catch(async (error) => {
            // Name which of the five conditions failed and what the renderer
            // actually measured. "Timed out" alone says nothing about whether
            // the layout lagged, the sidebar was too narrow, or the scroll
            // track disagreed with the list it scrolls.
            const state = await readSidebarLayout();
            const contentWidth = win.getContentBounds().width;
            const failures = [];
            if (Math.abs(state.mainWidth - contentWidth) > 1)
              failures.push(`mainWidth ${state.mainWidth} != content ${contentWidth}`);
            if (state.fileWidth < state.minEditorWidth)
              failures.push(`fileWidth ${state.fileWidth} < min ${state.minEditorWidth}`);
            if (!(state.listWidth > 0)) failures.push(`listWidth ${state.listWidth}`);
            if (!(state.trackWidth > 0)) failures.push(`trackWidth ${state.trackWidth}`);
            if (Math.abs(state.listWidth - state.trackWidth) >= 1)
              failures.push(
                `scroll track ${state.trackWidth} != list ${state.listWidth}`,
              );
            throw new Error(
              `${error.message}: ${failures.join("; ")} ` +
                `(leftOpen=${state.leftOpen} rightOpen=${state.rightOpen} ` +
                `leftWidth=${state.leftWidth} rightWidth=${state.rightWidth})`,
              { cause: error },
            );
          });
          return readSidebarLayout();
        };
        const setSidebarTestWindowWidth = async (width, description) => {
          await restoreNativeWindowState(`${description}: window to unmaximize`);
          const bounds = win.getBounds();
          const workArea = screen.getDisplayMatching(bounds).workArea;
          const targetWidth = Math.min(width, Math.max(1, workArea.width - 20));
          win.setBounds({ ...bounds, x: workArea.x, width: targetWidth });
          await waitForCondition(
            () => !win.isMaximized() && win.getBounds().width === targetWidth,
            { timeout: 5000, description: `${description}: BrowserWindow width ${targetWidth}` },
          );
          return waitForSidebarLayout(`${description}: renderer layout to settle`);
        };
        const restoreSidebarTestWindow = async () => {
          if (sidebarWasMaximized) {
            if (!win.isMaximized()) win.maximize();
            await waitForCondition(
              () => win.isMaximized(),
              { description: "BrowserWindow to restore maximized state" },
            );
          } else {
            if (win.isMaximized()) {
              win.unmaximize();
              await waitForCondition(
                () => !win.isMaximized(),
                { description: "BrowserWindow to unmaximize before restoring bounds" },
              );
            }
            win.setBounds(sidebarOriginalBounds);
            await waitForCondition(
              () => {
                const bounds = win.getBounds();
                return bounds.x === sidebarOriginalBounds.x &&
                  bounds.y === sidebarOriginalBounds.y &&
                  bounds.width === sidebarOriginalBounds.width &&
                  bounds.height === sidebarOriginalBounds.height;
              },
              { description: "BrowserWindow to restore original bounds" },
            );
          }
          await waitForSidebarLayout("renderer layout to follow restored window bounds");
        };

        let sidebarLayoutStates;
        let narrowSidebarLayout;
        let narrowLeftResize;
        let narrowRightResize;
        let expandedSidebarLayout;
        let restoredSidebarLayout;
        try {
          if (sidebarWasMaximized) {
            await restoreNativeWindowState("BrowserWindow to unmaximize for sidebar layout test");
          }
          traceStep("sidebar layout checks started");
          const wideLayout = await setSidebarTestWindowWidth(
            1400,
            "wide sidebar layout",
          );
          const sidebarCapacity = wideLayout.mainWidth - 48 - wideLayout.minEditorWidth;
          const sidebarScale = Math.min(1, sidebarCapacity / (400 + 420));
          const sidebarLeftTarget = Math.floor(400 * sidebarScale);
          const sidebarRightTarget = Math.floor(420 * sidebarScale);
          const sidebarInitialLeft = Math.floor(sidebarLeftTarget * 0.75);
          const sidebarInitialRight = Math.floor(sidebarRightTarget * (250 / 420));
          assert.ok(
            sidebarCapacity >= 400,
            `Controlled sidebar test width is insufficient: ${JSON.stringify(wideLayout)}`,
          );

          sidebarLayoutStates = await run(`(async () => {
          const sidebarManager = editor.sidebarManager;
          const sidebarResizer = editor.sidebarResizer;
          const nextLayout = async () => {
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
          };
          const snapshot = () => {
            const sidebarManager = editor.sidebarManager;
            const fileManager = document.querySelector(".file-manager");
            const editorElement = document.querySelector(".editor");
            const bottomBar = document.querySelector(".bottomBar");
            const mainSection = document.querySelector(".main-section");
            const list = document.querySelector(".file-manager .files-ul");
            const tabScroller = editor.tabManager.tabScroller;
            const scroller = tabScroller.hScroller;
            const leftSidebar = document.querySelector(".sidebar-left");
            const rightSidebar = document.querySelector(".sidebar-right");
            const editorRect = editorElement.getBoundingClientRect();
            const bottomBarRect = bottomBar.getBoundingClientRect();
            const boundaryElement = document.elementFromPoint(
              editorRect.left + 25,
              bottomBarRect.top + 0.5,
            );
            const proportion = scroller.calculProp();
            const hasMeasurableRatio = list.scrollWidth > 0 && list.clientWidth > 0;
            return {
              mainWidth: mainSection.clientWidth,
              minEditorWidth: sidebarManager.constructor.MIN_EDITOR_CONTENT_WIDTH,
              editorLeft: editorElement.getBoundingClientRect().left - mainSection.getBoundingClientRect().left,
              editorRight: mainSection.getBoundingClientRect().right - editorElement.getBoundingClientRect().right,
              editorWidth: editorElement.clientWidth,
              fileLeft: fileManager.getBoundingClientRect().left - mainSection.getBoundingClientRect().left,
              fileRight: mainSection.getBoundingClientRect().right - fileManager.getBoundingClientRect().right,
              fileWidth: fileManager.clientWidth,
              inlineLeft: fileManager.style.left,
              inlineRight: fileManager.style.right,
              inlineWidth: fileManager.style.width,
              listWidth: list.clientWidth,
              leftOpen: leftSidebar.classList.contains("open"),
              rightOpen: rightSidebar.classList.contains("open"),
              bottomBarOwnsEditorBoundary: boundaryElement?.closest(".bottomBar") === bottomBar,
              leftWidth: leftSidebar.getBoundingClientRect().width,
              rightWidth: rightSidebar.getBoundingClientRect().width,
              effectiveLeftWidth: leftSidebar.classList.contains("open")
                ? leftSidebar.getBoundingClientRect().width : 0,
              effectiveRightWidth: rightSidebar.classList.contains("open")
                ? rightSidebar.getBoundingClientRect().width : 0,
              nodesPreserved: window.__tabScrollerTestNodes.every(
                (node, index) => list.children[index] === node,
              ),
              overflow: list.scrollWidth > list.clientWidth,
              proportion,
              expectedProportion: hasMeasurableRatio
                ? (list.clientWidth / list.scrollWidth) * 100 : null,
              tabScrollerWidth: tabScroller.clientWidth,
              // The tab strip holds the scrollable list and, beside it, the
              // action zone that carries the Run control. The zone is a flex
              // sibling with flex:0 0 auto, so the list is narrower than the
              // strip by exactly the zone's width. Both are measured so the
              // assertions can state that relationship instead of assuming the
              // list fills the whole strip.
              actionZoneWidth: document.querySelector(".file-manager .tab-strip-actions")
                ?.getBoundingClientRect().width ?? 0,
              actionZoneVisible: (() => {
                const zone = document.querySelector(".file-manager .tab-strip-actions");
                if (!zone) return false;
                const rect = zone.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              })(),
              runControlOutsideList: (() => {
                const control = document.querySelector(".execution-button");
                if (!control) return true;
                return !list.contains(control);
              })(),
              gutterWidth: document.querySelector(".line-numbers").getBoundingClientRect().width,
              thumbWidth: scroller.itemOBJWidth,
              expectedThumbWidth: Math.max(
                scroller.scrollerOBJWidth * (proportion / 100),
                20,
              ),
              trackWidth: scroller.scrollerOBJWidth,
            };
          };

          sidebarManager.closeSidebar("left");
          sidebarManager.closeSidebar("right");
          await nextLayout();
          sidebarResizer.applyWidth(${sidebarInitialLeft}, "left");
          sidebarResizer.applyWidth(${sidebarInitialRight}, "right");
          await nextLayout();
          const none = snapshot();

          sidebarManager.openSidebar("left");
          await nextLayout();
          const left = snapshot();

          sidebarManager.closeSidebar("left");
          await nextLayout();
          sidebarManager.openSidebar("right");
          await nextLayout();
          const right = snapshot();

          sidebarManager.openSidebar("left");
          await nextLayout();
          const both = snapshot();

          sidebarResizer.applyWidth(${sidebarLeftTarget}, "left");
          await nextLayout();
          const resizedLeft = snapshot();

          sidebarResizer.applyWidth(${sidebarRightTarget}, "right");
          await nextLayout();
          const resizedRight = snapshot();

          return { none, left, right, both, resizedLeft, resizedRight };
        })()`);
        const assertSidebarLayout = (state) => {
          const closeTo = (actual, expected, tolerance = 1) =>
            Math.abs(actual - expected) <= tolerance;
          const left = 48 + state.effectiveLeftWidth;
          const right = state.effectiveRightWidth;
          assert.ok(state.fileWidth >= state.minEditorWidth, JSON.stringify(state));
          assert.ok(state.editorWidth >= state.minEditorWidth, JSON.stringify(state));
          // The minimum applies to the tab strip, which is what the editor
          // content is sized from. The list is the strip minus the action zone,
          // so on a narrow viewport it is legitimately a little under the
          // minimum while the strip itself still respects it.
          assert.ok(state.listWidth + state.actionZoneWidth >= state.minEditorWidth, JSON.stringify(state));
          assert.ok(state.listWidth > 0, JSON.stringify(state));
          assert.equal(state.bottomBarOwnsEditorBoundary, true, JSON.stringify(state));
          assert.ok(closeTo(state.fileLeft, left), JSON.stringify(state));
          assert.ok(closeTo(state.fileRight, right), JSON.stringify(state));
          assert.ok(closeTo(state.editorLeft, left), JSON.stringify(state));
          assert.ok(closeTo(state.editorRight, right), JSON.stringify(state));
          assert.ok(closeTo(Number.parseFloat(state.inlineLeft), left), JSON.stringify(state));
          assert.ok(closeTo(Number.parseFloat(state.inlineRight), right), JSON.stringify(state));
          assert.equal(state.inlineWidth, "");
          // The tab strip is the scrollable list plus, beside it, the action
          // zone that holds the Run control. The list takes the remaining
          // width, so it equals the strip minus that zone. Asserting the two
          // were equal was written before the zone existed and could only
          // pass while the Run control lived elsewhere.
          assert.ok(state.actionZoneVisible, JSON.stringify(state));
          assert.ok(
            closeTo(state.listWidth + state.actionZoneWidth, state.fileWidth),
            `the tab list and the action zone must fill the strip: ${JSON.stringify(state)}`,
          );
          assert.equal(state.runControlOutsideList, true, JSON.stringify(state));
          assert.ok(closeTo(state.listWidth, state.tabScrollerWidth), JSON.stringify(state));
          assert.ok(closeTo(state.fileWidth, state.editorWidth), JSON.stringify(state));
          // The scroll track spans the tab list, not the whole tab bar: the bar
          // also holds the Run control in its own zone, and a track under that
          // control would measure and draw the thumb against the wrong width.
          assert.ok(closeTo(state.listWidth, state.trackWidth), JSON.stringify(state));
          // The track must not reach into the zone. Comparing it with the strip
          // width was the old way of saying that, and it only held while the
          // list filled the strip; the zone is what the track must stay clear
          // of, so the zone is what it is compared with.
          assert.ok(
            state.trackWidth <= state.listWidth + 1,
            `the scroll track must not span the tab-strip action zone: ${JSON.stringify(state)}`,
          );
          if (state.listWidth > 0 && state.expectedProportion !== null) {
            assert.ok(closeTo(state.proportion, state.expectedProportion, 0.01), JSON.stringify(state));
          }
          assert.ok(
            closeTo(state.thumbWidth, state.expectedThumbWidth, 1),
            JSON.stringify(state),
          );
          assert.equal(state.overflow, true);
          assert.equal(state.nodesPreserved, true);
        };
        for (const state of Object.values(sidebarLayoutStates)) {
          assertSidebarLayout(state);
          assert.ok(
            Math.abs(state.gutterWidth - fullGutterState.layerWidth) <= 0.5,
            `Gutter width changed with sidebar layout: ${JSON.stringify(state)}`,
          );
        }
        const assertSidebarWidth = (actual, expected, label) => assert.ok(
          Math.abs(actual - expected) <= 0.5,
          `${label}: expected ${expected}px, got ${actual}px`,
        );
        assertSidebarWidth(sidebarLayoutStates.none.effectiveLeftWidth, 0, "closed left sidebar");
        assertSidebarWidth(sidebarLayoutStates.none.effectiveRightWidth, 0, "closed right sidebar");
        assertSidebarWidth(sidebarLayoutStates.left.effectiveLeftWidth, sidebarInitialLeft, "initial left sidebar");
        assertSidebarWidth(sidebarLayoutStates.left.effectiveRightWidth, 0, "closed right sidebar");
        assertSidebarWidth(sidebarLayoutStates.right.effectiveLeftWidth, 0, "closed left sidebar");
        assertSidebarWidth(sidebarLayoutStates.right.effectiveRightWidth, sidebarInitialRight, "initial right sidebar");
        assertSidebarWidth(sidebarLayoutStates.resizedLeft.effectiveLeftWidth, sidebarLeftTarget, "resized left sidebar");
        assertSidebarWidth(sidebarLayoutStates.resizedLeft.effectiveRightWidth, sidebarInitialRight, "initial right sidebar beside resized left");
        assertSidebarWidth(sidebarLayoutStates.resizedRight.effectiveLeftWidth, sidebarLeftTarget, "resized left sidebar beside resized right");
        assertSidebarWidth(sidebarLayoutStates.resizedRight.effectiveRightWidth, sidebarRightTarget, "resized right sidebar");

        const narrowViewport = await setSidebarTestWindowWidth(
          800,
          "narrow sidebar layout",
        );
        narrowSidebarLayout = await waitForSidebarLayout(
          "sidebars to clamp at minimum window width",
        );
        assertSidebarLayout(narrowSidebarLayout);
        assert.ok(
          narrowSidebarLayout.effectiveLeftWidth + narrowSidebarLayout.effectiveRightWidth <=
            narrowViewport.mainWidth - 48 - narrowSidebarLayout.minEditorWidth + 1,
          JSON.stringify(narrowSidebarLayout),
        );
        assert.ok(
          narrowSidebarLayout.effectiveLeftWidth < sidebarLeftTarget ||
            narrowSidebarLayout.effectiveRightWidth < sidebarRightTarget,
          JSON.stringify(narrowSidebarLayout),
        );

        const requestedRightBeforeLeftResize = narrowSidebarLayout.effectiveRightWidth;
        await run("editor.sidebarResizer.applyWidth(500, 'left')");
        narrowLeftResize = await waitForSidebarLayout(
          "left sidebar resize to preserve the open right sidebar",
        );
        assertSidebarLayout(narrowLeftResize);
        assert.ok(narrowLeftResize.effectiveLeftWidth <=
          narrowLeftResize.mainWidth - 48 - requestedRightBeforeLeftResize -
            narrowLeftResize.minEditorWidth + 1);
        assert.ok(Math.abs(
          narrowLeftResize.effectiveRightWidth - requestedRightBeforeLeftResize,
        ) < 1);

        const requestedLeftBeforeRightResize = narrowLeftResize.effectiveLeftWidth;
        await run("editor.sidebarResizer.applyWidth(500, 'right')");
        narrowRightResize = await waitForSidebarLayout(
          "right sidebar resize to preserve the open left sidebar",
        );
        assertSidebarLayout(narrowRightResize);
        assert.ok(narrowRightResize.effectiveRightWidth <=
          narrowRightResize.mainWidth - 48 - requestedLeftBeforeRightResize -
            narrowRightResize.minEditorWidth + 1);
        assert.ok(Math.abs(
          narrowRightResize.effectiveLeftWidth - requestedLeftBeforeRightResize,
        ) < 1);

        await run(`(async () => {
          editor.sidebarResizer.applyWidth(${sidebarLeftTarget}, "left");
          editor.sidebarResizer.applyWidth(${sidebarRightTarget}, "right");
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        })()`);
        await setSidebarTestWindowWidth(1400, "expanded sidebar layout");
        expandedSidebarLayout = await waitForSidebarLayout(
          "sidebars to restore requested widths after window expand",
        );
        assertSidebarLayout(expandedSidebarLayout);
        assertSidebarWidth(expandedSidebarLayout.effectiveLeftWidth, sidebarLeftTarget, "expanded left sidebar");
        assertSidebarWidth(expandedSidebarLayout.effectiveRightWidth, sidebarRightTarget, "expanded right sidebar");

        const sidebarScreenshotPath = process.env.NCE_SIDEBAR_SCREENSHOT_PATH;
        if (sidebarScreenshotPath) {
          fs.writeFileSync(sidebarScreenshotPath, (await win.capturePage()).toPNG());
        }
        restoredSidebarLayout = await run(`(async () => {
          editor.sidebarManager.closeSidebar("left");
          editor.sidebarManager.closeSidebar("right");
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          const fileManager = document.querySelector(".file-manager");
          const mainSection = document.querySelector(".main-section");
          const list = document.querySelector(".file-manager .files-ul");
          return {
            left: fileManager.style.left,
            right: fileManager.style.right,
            width: list.clientWidth,
            // The tab strip is the list plus the action zone beside it, so the
            // list is expected to be the strip's width minus that zone.
            actionZoneWidth: document.querySelector(".file-manager .tab-strip-actions")
              ?.getBoundingClientRect().width ?? 0,
            expectedWidth: mainSection.clientWidth - 48,
            minEditorWidth: editor.sidebarManager.constructor.MIN_EDITOR_CONTENT_WIDTH,
            nodesPreserved: window.__tabScrollerTestNodes.every(
              (node, index) => list.children[index] === node,
            ),
          };
        })()`);
        assert.equal(restoredSidebarLayout.left, "48px");
        assert.equal(restoredSidebarLayout.right, "0px");
        assert.ok(restoredSidebarLayout.width >= restoredSidebarLayout.minEditorWidth);
        assert.ok(
          Math.abs(
            restoredSidebarLayout.width +
              restoredSidebarLayout.actionZoneWidth -
              restoredSidebarLayout.expectedWidth,
          ) <= 1,
        );
        assert.equal(restoredSidebarLayout.nodesPreserved, true);
        } finally {
          await restoreSidebarTestWindow();
        }

        const tabThumb = await run(`(() => {
          const scroller = editor.tabManager.tabScroller.hScroller;
          const rect = scroller.itemOBJ.getBoundingClientRect();
          return {
            active: scroller.active,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            visible: rect.width > 0 && rect.height > 0,
          };
        })()`);
        assert.equal(tabThumb.active, true);
        assert.equal(tabThumb.visible, true,
          "the tab thumb is measured after restoring the window layout");
        const dragY = Math.round(tabThumb.top + tabThumb.height / 2);
        const thumbCenterX = Math.round(tabThumb.left + tabThumb.width / 2);
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
        win.webContents.focus();
        await waitForCondition(
          () => win.isFocused() && win.webContents.isFocused(),
          { description: "the Electron window to own pointer focus before the tab thumb drag" },
        );
        let hoverAttempt = 0;
        await waitForCondition(
          async () => {
            win.webContents.sendInputEvent({
              type: "mouseMove",
              x: thumbCenterX + (hoverAttempt++ % 2),
              y: dragY,
            });
            return (await run("editor.tabManager.tabScroller.hScroller.itemOBJ.matches(':hover')")) === true;
          },
          {
            timeout: 3000,
            interval: 50,
            description: "the tab thumb to receive pointer hover after the window layout is restored",
          },
        );
        win.webContents.sendInputEvent({
          type: "mouseDown",
          x: thumbCenterX,
          y: dragY,
          button: "left",
        });
        await waitForCondition(
          async () =>
            (await run("editor.tabManager.tabScroller.hScroller.isDragging")) === true,
          {
            timeout: 3000,
            description: "the tab scroller to begin a thumb drag",
          },
        );
        win.webContents.sendInputEvent({
          type: "mouseUp",
          x: thumbCenterX,
          y: dragY,
          button: "left",
        });

        const tabScrollSync = await run(`(async () => {
          const manager = editor.tabManager;
          const tabScroller = manager.tabScroller;
          const list = document.querySelector(".file-manager .files-ul");
          const scroller = tabScroller.hScroller;
          const maxScroll = list.scrollWidth - list.clientWidth;
          list.scrollLeft = maxScroll * 0.25;
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          if (Math.abs(scroller.scrollRatio - 0.25) > 0.04) {
            throw Error("Native tab-list scrolling did not synchronize the thumb");
          }
          if (window.__tabScrollerTestNodes.some((node, index) => list.children[index] !== node)) {
            throw Error("Scrolling replaced tab DOM nodes");
          }

          tabScroller.ensureElementVisible(window.__tabScrollerTestNodes[0]);
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          return {
            thumbOpacity: scroller.scrollerOBJ.style.opacity,
            visibleWidth: list.clientWidth,
            totalWidth: list.scrollWidth,
          };
        })()`);
        assert.equal(tabScrollSync.thumbOpacity, "1");
        assert.ok(tabScrollSync.totalWidth > tabScrollSync.visibleWidth);

        const wheelDispatch = await run(`(() => {
          const scroller = editor.tabManager.tabScroller.hScroller;
          const event = new WheelEvent("wheel", {
            deltaX: 120,
            deltaY: 0,
            bubbles: true,
            cancelable: true,
          });
          scroller.itemOBJ.dispatchEvent(event);
          return {
            prevented: event.defaultPrevented,
            ratio: scroller.scrollRatio,
            targetRatio: scroller.targetScrollRatio,
          };
        })()`);
        assert.equal(wheelDispatch.prevented, true);
        assert.ok(
          wheelDispatch.targetRatio > wheelDispatch.ratio,
          `The tab scroller did not accept its wheel delta: ${JSON.stringify(wheelDispatch)}`,
        );
        await waitForCondition(
          async () =>
            (await run("editor.tabManager.tabScroller.hScroller.targetScrollRatio")) >
            wheelDispatch.ratio,
          {
            timeout: 3000,
            description: "a wheel event over the tab thumb to reach its scroller",
          },
        );
        await waitForCondition(
          async () =>
            Math.abs(
              (await run("editor.tabManager.tabScroller.hScroller.scrollRatio")) -
                wheelDispatch.ratio,
            ) > 0.02,
          {
            timeout: 3000,
            description: "the tab scroller to render its wheel movement",
          },
        );
        assert.ok(
          (await run('document.querySelector(".file-manager .files-ul").scrollLeft')) > 0,
        );

        const wasMaximized = win.isMaximized();
        const originalBounds = win.getBounds();
        traceStep(`window resize checks started (maximized=${wasMaximized}, bounds=${JSON.stringify(originalBounds)})`);
        const readResizeState = () => run(`(() => {
          const fileManager = document.querySelector(".file-manager");
          const list = document.querySelector(".file-manager .files-ul");
          const scroller = editor.tabManager.tabScroller.hScroller;
          const maxScroll = list.scrollWidth - list.clientWidth;
          const proportion = scroller.calculProp();
          const expectedThumbWidth = Math.max(
            scroller.scrollerOBJWidth * (proportion / 100),
            20,
          );
          return {
            innerWidth: window.innerWidth,
            documentWidth: document.documentElement.clientWidth,
            gutterWidth: document.querySelector(".line-numbers").getBoundingClientRect().width,
            fileManagerWidth: fileManager.clientWidth,
            listWidth: list.clientWidth,
            scrollWidth: list.scrollWidth,
            trackWidth: scroller.scrollerOBJWidth,
            trackDOMWidth: scroller.scrollerOBJ.clientWidth,
            thumbWidth: scroller.itemOBJWidth,
            thumbDOMWidth: scroller.itemOBJ.clientWidth,
            proportion,
            expectedProportion: list.scrollWidth > 0
              ? (list.clientWidth / list.scrollWidth) * 100
              : 100,
            expectedThumbWidth,
            ratio: scroller.scrollRatio,
            expectedRatio: maxScroll > 0 ? list.scrollLeft / maxScroll : 0,
            scrollLeft: list.scrollLeft,
          };
        })()`);
        const readWindowState = () => ({
          isMaximized: win.isMaximized(),
          size: win.getSize(),
          bounds: win.getBounds(),
          contentBounds: win.getContentBounds(),
        });
        const waitForResizeStep = async (check, description) => {
          try {
            await waitForCondition(check, {
              timeout: 5000,
              description,
            });
          } catch (error) {
            let rendererState;
            try {
              rendererState = await readResizeState();
            } catch (readError) {
              rendererState = { readError: readError.message };
            }
            throw new Error(
              `${error.message}; BrowserWindow=${JSON.stringify(readWindowState())}; renderer=${JSON.stringify(rendererState)}`,
              { cause: error },
            );
          }
        };
        const waitForStableBounds = async (
          description,
          expectedMaximized = false,
        ) => {
          let previousBounds = null;
          let stableSamples = 0;
          await waitForResizeStep(() => {
            if (win.isMaximized() !== expectedMaximized) {
              previousBounds = null;
              stableSamples = 0;
              return false;
            }
            const bounds = win.getBounds();
            if (
              previousBounds &&
              bounds.x === previousBounds.x &&
              bounds.y === previousBounds.y &&
              bounds.width === previousBounds.width &&
              bounds.height === previousBounds.height
            ) {
              stableSamples += 1;
            } else {
              stableSamples = 0;
            }
            previousBounds = bounds;
            return stableSamples >= 2;
          }, description);
        };
        const waitForRendererResize = async (
          previousState,
          description,
          expectChange = true,
        ) => {
          const steps = [
            [
              "renderer viewport width",
              (state) =>
                Math.abs(state.innerWidth - win.getContentBounds().width) <= 1 &&
                (!expectChange || state.innerWidth !== previousState.innerWidth),
            ],
            [
              "document client width",
              (state) =>
                state.documentWidth > 0 &&
                (!expectChange || state.documentWidth !== previousState.documentWidth),
            ],
            [
              "file manager client width",
              (state) =>
                state.fileManagerWidth > 0 &&
                (!expectChange || state.fileManagerWidth !== previousState.fileManagerWidth),
            ],
            [
              "tab list client width",
              (state) =>
                state.listWidth > 0 &&
                (!expectChange || state.listWidth !== previousState.listWidth),
            ],
            [
              "tab scroller track width",
              (state) =>
                state.trackWidth > 0 &&
                (!expectChange || state.trackWidth !== previousState.trackWidth),
            ],
            [
              "tab scroller thumb geometry",
              (state) =>
                Math.abs(state.trackWidth - state.trackDOMWidth) < 1 &&
                Math.abs(state.proportion - state.expectedProportion) < 1 &&
                Math.abs(state.thumbWidth - state.expectedThumbWidth) < 2 &&
                Math.abs(state.thumbDOMWidth - state.expectedThumbWidth) < 2 &&
                Math.abs(state.ratio - state.expectedRatio) < 0.04,
            ],
          ];
          for (const [step, check] of steps) {
            await waitForResizeStep(
              async () => check(await readResizeState()),
              `${description}: ${step}`,
            );
          }
          return readResizeState();
        };
        const setWindowWidth = async (width, description) => {
          const bounds = win.getBounds();
          const workArea = screen.getDisplayMatching(bounds).workArea;
          const rightmostX = workArea.x + workArea.width - width;
          const x = Math.max(workArea.x, Math.min(bounds.x, rightmostX));
          const expectedChange = win.getSize()[0] !== width;
          win.setBounds({ ...bounds, x, width });
          await waitForResizeStep(
            () => !win.isMaximized() && win.getSize()[0] === width,
            `${description}: BrowserWindow width to become ${width}`,
          );
          return expectedChange;
        };

        const beforeUnmaximize = await readResizeState();
        try {
          if (wasMaximized) {
            await restoreNativeWindowState("BrowserWindow to leave maximized state");
            await waitForStableBounds("restored BrowserWindow bounds to settle");
            await waitForRendererResize(
              beforeUnmaximize,
              "renderer layout to follow unmaximize",
            );
          }

          const workArea = screen.getDisplayMatching(win.getBounds()).workArea;
          const expandedWidth = Math.min(1050, workArea.width - 40);
          const baselineWidth = Math.min(900, expandedWidth - 150);
          const shrunkWidth = Math.max(801, baselineWidth - 50);
          assert.ok(
            baselineWidth > 800 &&
              shrunkWidth < baselineWidth &&
              expandedWidth > baselineWidth,
            `Display work area is too narrow for three distinct resize states: ${JSON.stringify({
              workArea,
              baselineWidth,
              expandedWidth,
              shrunkWidth,
            })}`,
          );

          const beforeBaseline = await readResizeState();
          const baselineChanged = await setWindowWidth(
            baselineWidth,
            "baseline resize",
          );
          const baseline = await waitForRendererResize(
            beforeBaseline,
            "tab scroller to settle at baseline width",
            baselineChanged,
          );
          assert.equal(win.getSize()[0], baselineWidth);
          assert.ok(baseline.listWidth > 0);
          assert.ok(Math.abs(baseline.gutterWidth - fullGutterState.layerWidth) <= 0.5);

          const expandFrom = baseline;
          const expandedChanged = await setWindowWidth(
            expandedWidth,
            "expanded resize",
          );
          assert.ok(expandedChanged, "expanded BrowserWindow width must change");
          const afterExpand = await waitForRendererResize(
            expandFrom,
            "tab scroller to grow after expand",
          );
          assert.ok(afterExpand.innerWidth > baseline.innerWidth);
          assert.ok(afterExpand.listWidth > baseline.listWidth);
          assert.ok(afterExpand.trackWidth > baseline.trackWidth);
          assert.ok(afterExpand.proportion > baseline.proportion);
          assert.equal(afterExpand.scrollLeft, baseline.scrollLeft);
          assert.ok(Math.abs(afterExpand.gutterWidth - fullGutterState.layerWidth) <= 0.5);

          const shrinkFrom = afterExpand;
          const shrunkChanged = await setWindowWidth(
            shrunkWidth,
            "shrunk resize",
          );
          assert.ok(shrunkChanged, "shrunk BrowserWindow width must change");
          const afterShrink = await waitForRendererResize(
            shrinkFrom,
            "tab scroller to shrink after expand",
          );
          assert.ok(afterShrink.innerWidth < afterExpand.innerWidth);
          assert.ok(afterShrink.listWidth < afterExpand.listWidth);
          assert.ok(afterShrink.trackWidth < afterExpand.trackWidth);
          assert.ok(afterShrink.proportion < afterExpand.proportion);
          assert.equal(afterShrink.scrollLeft, baseline.scrollLeft);
          assert.ok(Math.abs(afterShrink.gutterWidth - fullGutterState.layerWidth) <= 0.5);
        } finally {
          if (wasMaximized) {
            const beforeRestore = await readResizeState();
            if (!win.isMaximized()) win.maximize();
            await waitForResizeStep(
              () => win.isMaximized(),
              "BrowserWindow to return to its original maximized state",
            );
            await waitForStableBounds(
              "maximized BrowserWindow bounds to settle",
              true,
            );
            const maximizeChangesRendererWidth =
              Math.abs(win.getContentBounds().width - beforeRestore.innerWidth) > 1;
            await waitForRendererResize(
              beforeRestore,
              "renderer layout to follow restored maximize",
              maximizeChangesRendererWidth,
            );
          } else {
            const beforeRestore = await readResizeState();
            const restoreChangesWidth =
              win.getSize()[0] !== originalBounds.width;
            if (win.isMaximized()) {
              win.unmaximize();
              await waitForResizeStep(
                () => !win.isMaximized(),
                "BrowserWindow to leave maximized state before restoring bounds",
              );
            }
            win.setBounds(originalBounds);
            await waitForResizeStep(
              () =>
                !win.isMaximized() &&
                win.getBounds().x === originalBounds.x &&
                win.getBounds().y === originalBounds.y &&
                win.getBounds().width === originalBounds.width &&
                win.getBounds().height === originalBounds.height,
              "BrowserWindow to return to its original bounds",
            );
            await waitForStableBounds("original BrowserWindow bounds to settle");
            await waitForRendererResize(
              beforeRestore,
              "renderer layout to follow restored bounds",
              restoreChangesWidth,
            );
          }
        }

        const screenshotPath = process.env.NCE_SCROLLER_SCREENSHOT_PATH;
        if (screenshotPath) {
          fs.writeFileSync(screenshotPath, (await win.capturePage()).toPNG());
        }
      } else if (phase === "explorer-highlight") {
        traceStep("File Explorer highlight checks started");
        const highlightWorkspaceInput = path.join(directory, "explorer-highlight-workspace");
        fs.mkdirSync(highlightWorkspaceInput, { recursive: true });
        const highlightFileInput = path.join(highlightWorkspaceInput, "highlight.js");
        fs.writeFileSync(highlightFileInput, "const highlight = true;\n");
        assert.equal(await selectWorkspace(highlightWorkspaceInput), true);
        const highlightWorkspace = await fs.promises.realpath(highlightWorkspaceInput);
        const highlightFile = await fs.promises.realpath(highlightFileInput);
        await waitForCondition(
          async () =>
            (await run(`editor.fileExplorer.rootPath === ${JSON.stringify(highlightWorkspace)}`)) === true,
          { timeout: 10000, description: "highlight workspace to become active" },
        );
        await run('editor.sidebarManager.openMenu("file-explorer")');
        await waitForCondition(
          async () => (await run(`(() => {
            const explorer = editor.fileExplorer;
            if (!explorer.isOpen || !explorer.treeLayer) return false;
            return [...explorer.treeLayer.querySelectorAll(".file-item")]
              .some(item => item.dataset.path === ${JSON.stringify(highlightFile)});
          })()`)) === true,
          { timeout: 10000, description: "the file row to mount in the explorer tree" },
        );
        await run(`editor.tabManager.openFileWithPath(${JSON.stringify(highlightFile)}).then(() => true)`);
        await waitForCondition(
          async () => (await run(`(() => {
            const explorer = editor.fileExplorer;
            const item = [...explorer.treeLayer.querySelectorAll(".file-item")]
              .find(node => node.dataset.path === ${JSON.stringify(highlightFile)});
            return Boolean(item) && item.classList.contains("active-file") &&
              explorer.activeFilePath === ${JSON.stringify(highlightFile)} &&
              editor.tabManager.tabs.length === 1;
          })()`)) === true,
          { timeout: 10000, description: "the open file to highlight its explorer row" },
        );
        const closedLastFile = await run(`(async () => {
          const file = editor.tabManager.getFileByPath(${JSON.stringify(highlightFile)});
          return editor.tabManager.closeFile(file.id);
        })()`);
        assert.equal(closedLastFile, true, "closing the only open file succeeds");
        await waitForCondition(
          async () => (await run(`(() => {
            const explorer = editor.fileExplorer;
            return explorer.activeFilePath === null &&
              editor.tabManager.tabs.length === 0 &&
              ![...explorer.treeLayer.querySelectorAll(".file-item")]
                .some(node => node.classList.contains("active-file"));
          })()`)) === true,
          { timeout: 10000, description: "closing the last file to clear the explorer highlight" },
        );
        traceStep("File Explorer highlight checks passed");
      } else if (phase === "search") {
        traceStep("Search sidebar visual checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1100, height: 760 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "Search visual fixture viewport" },
        );
        const searchWorkspaceInput = path.join(directory, "search-workspace");
        fs.mkdirSync(searchWorkspaceInput, { recursive: true });
        fs.writeFileSync(
          path.join(searchWorkspaceInput, "alpha.js"),
          "const nceSearchFixture = 1;\nconst nceSearchFixture = 2;\n",
        );
        fs.writeFileSync(
          path.join(searchWorkspaceInput, "beta.js"),
          "let nceSearchFixture = 3;\n",
        );
        assert.equal(await selectWorkspace(searchWorkspaceInput), true);
        const searchWorkspace = await fs.promises.realpath(searchWorkspaceInput);
        await waitForCondition(
          async () =>
            (await run(
              `editor.fileExplorer.rootPath === ${JSON.stringify(searchWorkspace)}`,
            )) === true,
          { timeout: 10000, description: "search workspace to become active" },
        );
        const searchResult = await run(
          `(${require("./search-ui.cjs").toString()})("nceSearchFixture")`,
        );
        assert.equal(searchResult.headerTitle, "SEARCH");
        assert.equal(searchResult.filtersHiddenByDefault, true);
        assert.equal(searchResult.filtersOpenActive, true);
        assert.equal(searchResult.filtersClosedInactive, true);
        assert.equal(searchResult.totalMatches, 3);
        assert.equal(searchResult.fileHeaders, 2);
        assert.equal(searchResult.matchRows, 3);
        assert.equal(searchResult.noCountBadge, true);
        assert.equal(searchResult.headerChildren, 3);
        assert.equal(searchResult.collapseHidesMatches, true);
        assert.equal(searchResult.caretRotates, true);
        assert.equal(searchResult.expandRestoresMatches, true);
        assert.equal(searchResult.keyboardCollapse, true);
        assert.equal(searchResult.replaceRowShown, true);
        assert.equal(searchResult.replaceSameHeight, true);
        assert.equal(searchResult.replaceIcon, true);
        assert.equal(searchResult.titleBarMatchesSourceControl, true);
        const searchScreenshotPath = process.env.NCE_SEARCH_SCREENSHOT_PATH;
        if (searchScreenshotPath) {
          fs.writeFileSync(
            searchScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        traceStep("Search sidebar visual checks passed");
      } else if (phase === "run") {
        traceStep("Run UI checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1200, height: 800 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "Run fixture viewport" },
        );

        // A real workspace with real programs, so the run is a real run.
        const runWorkspace = path.join(directory, "run-workspace");
        fs.mkdirSync(runWorkspace, { recursive: true });
        fs.writeFileSync(path.join(runWorkspace, ".nce-smoke"), "");
        const pythonFile = path.join(runWorkspace, "main.py");
        fs.writeFileSync(pythonFile, 'print("bonjour")\n', "utf8");
        const failingFile = path.join(runWorkspace, "boom.py");
        fs.writeFileSync(failingFile, 'raise ValueError("bad input")\n', "utf8");
        const jsFile = path.join(runWorkspace, "loop.js");
        fs.writeFileSync(
          jsFile,
          'console.log("started"); setInterval(() => {}, 1000);\n',
          "utf8",
        );
        const argvFile = path.join(runWorkspace, "argv.js");
        const argvMarker = path.join(runWorkspace, "secondary-command-ran");
        const argvInjection = process.platform === "win32"
          ? `& echo NCE_PWN > "${argvMarker}"`
          : `; touch "${argvMarker}"`;
        const terminalArgs = [
          "",
          "two words",
          "[brackets]",
          "it's",
          'say "hello"',
          '"quoted phrase"',
          "\\",
          "many\\\\slashes",
          `C:\\work with spaces\\`,
          "雪🙂",
          argvInjection,
          "&|<>^()%PATH%!HOME!$HOME",
          "line one\nline two\tend\u0001",
        ];
        fs.writeFileSync(
          argvFile,
          'process.stdout.write("NCE_ARGV_BEGIN" + JSON.stringify(process.argv.slice(2)) + "NCE_ARGV_END");\n',
          "utf8",
        );
        const tsFile = path.join(runWorkspace, "typed.ts");
        fs.writeFileSync(tsFile, "const value: number = 1;\n", "utf8");

        await selectWorkspace(runWorkspace);
        // macOS resolves /tmp to /private/tmp, so compare the real path.
        const realRunWorkspace = await fs.promises.realpath(runWorkspace);
        await waitForCondition(
          async () =>
            (await run(
              `editor.fileExplorer?.rootPath === ${JSON.stringify(realRunWorkspace)}`,
            )) === true,
          { timeout: 15000, description: "Run workspace to become active" },
        );

        const runResult = await run(
          `(${require("./run-ui.cjs").toString()})(${JSON.stringify({
            workspace: realRunWorkspace,
            pythonFile: await fs.promises.realpath(pythonFile),
            jsFile: await fs.promises.realpath(jsFile),
            failingFile: await fs.promises.realpath(failingFile),
            argvFile: await fs.promises.realpath(argvFile),
            terminalArgs,
          })})`,
        );
        const workingDirectory = path.join(realRunWorkspace, "config work");
        fs.mkdirSync(workingDirectory);
        fs.writeFileSync(path.join(realRunWorkspace, "package.json"),
          JSON.stringify({ scripts: { "inspect config": "node argv.js" } }));
        pendingFileSelection = await fs.promises.realpath(argvFile);
        const showOpenDialog = dialog.showOpenDialog;
        const directorySelections = [path.dirname(realRunWorkspace), workingDirectory];
        dialog.showOpenDialog = (owner, options) => options?.title === "Select Working Directory"
          ? Promise.resolve({ canceled: false, filePaths: [directorySelections.shift()] })
          : showOpenDialog(owner, options);
        try {
          await run(`(${require("./task-configurations.cjs").toString()})(${JSON.stringify({
            argvFile: pendingFileSelection,
            encryptionAvailable: safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== "basic_text",
          })})`);
          assert.equal(directorySelections.length, 0, "both working directory selections were exercised");
        } finally {
          dialog.showOpenDialog = showOpenDialog;
        }

        await run("editor.runTasks.edit()");
        const configurationLayout = () => run(`(() => {
          const dialog = document.querySelector(".execution-config-dialog[open]");
          const columns = dialog.querySelector(".run-configuration-columns");
          const [left, right] = Array.from(columns.children, (node) => node.getBoundingClientRect());
          const body = dialog.querySelector(".run-configuration-body");
          const save = dialog.querySelector('[type="submit"]').getBoundingClientRect();
          return { sideBySide: left.right < right.left, stacked: left.bottom < right.top,
            bodyScrolls: body.scrollHeight > body.clientHeight, saveVisible: save.bottom <= innerHeight };
        })()`);
        assert.equal((await configurationLayout()).sideBySide, true, "Run configuration has two columns on desktop");
        const configurationScreenshot = process.env.NCE_RUN_CONFIGURATION_SCREENSHOT_PATH;
        if (configurationScreenshot) {
          await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
          fs.writeFileSync(configurationScreenshot, (await win.capturePage()).toPNG());
        }
        try {
          win.webContents.setZoomFactor(1.9);
          await waitForCondition(async () => (await configurationLayout()).stacked,
            { description: "configuration columns to stack in a narrow viewport" });
          const compact = await configurationLayout();
          assert.equal(compact.bodyScrolls && compact.saveVisible, true, "configuration footer stays visible while the form scrolls");
          const compactScreenshot = process.env.NCE_RUN_CONFIGURATION_COMPACT_SCREENSHOT_PATH;
          if (compactScreenshot) {
            await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
            fs.writeFileSync(compactScreenshot, (await win.capturePage()).toPNG());
          }
          await run(`document.querySelector('.execution-config-dialog [name="source"][value="executable"]').focus()`);
          win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Right" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Right" });
          await waitForCondition(() => run('document.querySelector(\'.execution-config-dialog [name="source"]:checked\').value === "project"'),
            { description: "source selector to move to Project task with the keyboard" });
          win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
          await waitForCondition(() => run('!document.querySelector(".execution-config-dialog[open]")'),
            { description: "configuration dialog to close with Escape" });
        } finally {
          win.webContents.setZoomFactor(1);
        }
        assert.equal(runResult.actionPresent, true);
        assert.equal(runResult.actionAligned, true, "the Run control sits in the tab strip");
        // The lifecycle really passed through these, in this order. The
        // listener attaches after the click, so early states may be missed;
        // what matters is that running came before success and nothing
        // reported a state out of order.
        const seen = runResult.lifecycle;
        assert.ok(seen.includes("success"), `the run never reported success: ${seen}`);
        if (seen.includes("running")) {
          assert.ok(
            seen.indexOf("running") < seen.indexOf("success"),
            `running came after success: ${seen}`,
          );
        }
        assert.equal(runResult.stdoutRendered, true);
        // The header shows the version; the executable name is in the tooltip.
        assert.match(runResult.runtimeShown, /\d+\.\d+/);
        // The panel no longer draws a status label: the run's state lives on
        // the controller and in the control's own mode, which the helper reads.
        assert.equal(runResult.successState, "success");
        assert.equal(runResult.errorState, "error");
        assert.equal(runResult.cancelledState, "cancelled");
        assert.equal(runResult.stopWorked, true);
        assert.equal(runResult.closeKeptRunning, true);
        assert.equal(runResult.clearKeptRunning, true);
        assert.equal(runResult.typescriptHidden, true);
        assert.deepEqual(runResult.terminalArgv, terminalArgs);
        assert.equal(fs.existsSync(argvMarker), false,
          "Run in Terminal does not execute shell-looking arguments as a secondary command");
        const runScreenshotPath = process.env.NCE_RUN_SCREENSHOT_PATH;
        if (runScreenshotPath) {
          fs.writeFileSync(runScreenshotPath, (await win.capturePage()).toPNG());
        }

        // Geometry and colour, read from the live DOM. A screenshot cannot
        // fail a build; these can.
        const layout = await run(
          `(${require("./run-layout.cjs").toString()})(${JSON.stringify({
            pythonFile: await fs.promises.realpath(pythonFile),
          })})`,
        );
        assert.deepEqual(
          layout.failed,
          [],
          `Run layout audit failures:\n${layout.failed.join("\n")}`,
        );
        traceStep(`Run layout audit: ${layout.findings.length} checks passed`);
        const native = path.join(realRunWorkspace, "program with spaces.c");
        const broken = path.join(realRunWorkspace, "broken program.c");
        const persistentMarker = path.join(realRunWorkspace, "project-runs.log");
        const projectTreeMarker = path.join(realRunWorkspace, "project-tree.log");
        fs.writeFileSync(native, [
          "#include <stdio.h>",
          "int main(int argc, char **argv) {",
          '  if (argc > 1) { char value[80]; puts("input-ready"); fflush(stdout);',
          '    if (!fgets(value, sizeof value, stdin)) return 3; printf("received: %s", value); }',
          '  puts("native program ran"); return 0;',
          "}",
        ].join("\n"));
        fs.writeFileSync(broken, 'int main(void) {\n  return missing_symbol;\n}\n');
        fs.writeFileSync(tsFile, 'const label: string = "compiled TypeScript ran"; console.log(label);');
        const compilerPackage = path.dirname(require.resolve("typescript/package.json"));
        fs.cpSync(compilerPackage, path.join(realRunWorkspace, "node_modules", "typescript"), { recursive: true });
        fs.writeFileSync(path.join(realRunWorkspace, "package.json"),
          JSON.stringify({ scripts: {
            start: "node project-entry.cjs", "terminal smoke": "node project-entry.cjs --terminal",
            "serve smoke": "node smoke-task.cjs",
          } }));
        fs.writeFileSync(path.join(realRunWorkspace, "project-entry.cjs"), [
          'if (process.argv.includes("--terminal")) { console.log("project entry point ran"); process.exit(0); }',
          'const fs = require("node:fs");',
          'if (fs.existsSync("project-tree.log") && fs.readFileSync("project-tree.log", "utf8").trim().split("\\n").length >= 2) {',
          '  console.error("project entry point failed"); process.exit(7);',
          '}',
          'const { spawn } = require("node:child_process");',
          'const child = spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); process.send(\'ready\'); setInterval(() => {}, 1000);"],',
          '  { stdio: ["ignore", "ignore", "ignore", "ipc"] });',
          'child.once("message", () => {',
          '  fs.appendFileSync("project-tree.log", `${process.pid} ${child.pid}\\n`);',
          '  console.log("project entry point ran");',
          '});',
        ].join("\n"));
        fs.writeFileSync(path.join(realRunWorkspace, "smoke-task.cjs"),
          'require("node:fs").appendFileSync("project-runs.log", process.pid + "\\n"); console.log("project-task-ready"); setInterval(() => {}, 1000);');
        const build = await run(`(${require("./run-build.cjs").toString()})(${JSON.stringify({
          native, broken, typed: await fs.promises.realpath(tsFile), terminalProgram: await fs.promises.realpath(jsFile),
        })})`);
        const pids = fs.readFileSync(persistentMarker, "utf8").trim().split(/\r?\n/).map(Number);
        assert.equal(new Set(pids).size, 2, "npm task restarts in a new child process");
        const projectTreePids = fs.readFileSync(projectTreeMarker, "utf8").trim().split(/\s+/).map(Number);
        assert.equal(new Set(projectTreePids).size, 4, "Run Project relaunched with a new parent and child");
        await waitForCondition(() => [...pids, ...projectTreePids].every((pid) => {
          try { process.kill(pid, 0); return false; }
          catch (error) { return error.code === "ESRCH"; }
        }), { timeout: 10000, description: "npm tasks and their children to exit after Restart and Stop" });
        const otherWorkspace = path.join(directory, "other-run-workspace");
        fs.mkdirSync(otherWorkspace);
        await selectWorkspace(otherWorkspace);
        await waitForCondition(() => run("editor.runTasks.selected === null"), {
          timeout: 15000, description: "the other workspace to have no selected configuration",
        });
        await selectWorkspace(runWorkspace);
        await waitForCondition(() => run(`editor.runTasks.selected?.id === ${JSON.stringify(build.selected)}`), {
          timeout: 15000, description: "restoring the selected npm configuration after a workspace switch",
        });
        traceStep("Run UI checks passed");
      } else if (phase === "typing") {
        traceStep("AltGr typing checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
        win.webContents.focus();
        win.setBounds({ width: 1100, height: 760 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "typing fixture viewport" },
        );
        await waitForCondition(() => win.isFocused(), {
          timeout: 10000,
          description: "the window to be focused before typing",
        });

        const typingWorkspace = path.join(directory, "typing-workspace");
        fs.mkdirSync(typingWorkspace, { recursive: true });
        fs.writeFileSync(path.join(typingWorkspace, ".nce-smoke"), "");
        const typingFile = path.join(typingWorkspace, "notes.py");
        fs.writeFileSync(typingFile, "", "utf8");
        assert.equal(await selectWorkspace(typingWorkspace), true);
        const realTypingWorkspace = await fs.promises.realpath(typingWorkspace);
        await waitForCondition(
          async () =>
            (await run(
              `editor.fileExplorer?.rootPath === ${JSON.stringify(realTypingWorkspace)}`,
            )) === true,
          { timeout: 15000, description: "typing workspace to become active" },
        );

        await run(
          `editor.tabManager.openFileWithPath(${JSON.stringify(typingFile)}).then(() => true)`,
        );
        await waitForCondition(
          async () =>
            (await run(`(() => {
              const file = editor.tabManager.activeFile;
              return Boolean(file) && file.isLoaded === true &&
                file.path === ${JSON.stringify(typingFile)};
            })()`)) === true,
          { timeout: 15000, description: "the typing fixture to load" },
        );

        // Put the caret in the editor and give the window real focus, because
        // KeyBindingManager ignores keystrokes when the document is unfocused.
        await run(`(() => {
          editor.cursorController.setCursorPosition(1, 0);
          editor.setSelected(true);
          return document.hasFocus();
        })()`);
        win.focus();
        await waitForCondition(
          async () => (await run("document.hasFocus()")) === true,
          { timeout: 10000, description: "the window to hold keyboard focus" },
        );

        // AltGr+3 is how # is typed on AZERTY and most European layouts. The
        // browser reports it as Ctrl+Alt with key "#", and it must reach the
        // buffer as text rather than being swallowed as a shortcut.
        //
        // A real AltGr press produces two things: a keydown that the shortcut
        // router must not consume, and the text the layout engine then emits.
        //
        // sendInputEvent does not run the layout engine, so the text half has to
        // be produced explicitly. A synthetic `char` event cannot do it: its
        // keyCode has to be an accelerator key code, and "#" is not one, so the
        // event is dropped on Linux and the character never arrives. insertText
        // is the documented way to deliver text as if it had been typed, and it
        // goes through the same input pipeline on every platform.
        const sendAltGraph = (character) => {
          win.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: character,
            modifiers: ["control", "alt"],
          });
          win.webContents.insertText(character);
          win.webContents.sendInputEvent({
            type: "keyUp",
            keyCode: character,
            modifiers: ["control", "alt"],
          });
        };
        const buffer = () =>
          run('editor.tabManager.activeFile?.serializeContent?.() ?? ""');

        // The reported bug: the keydown was consumed as an unbound shortcut and
        // # did nothing. Assert the router leaves it alone.
        await run(`(() => {
          window.__nceAltGrPrevented = null;
          document.addEventListener("keydown", (event) => {
            if (event.key === "#")
              window.__nceAltGrPrevented = event.defaultPrevented;
          }, true);
          return true;
        })()`);
        sendAltGraph("#");
        await waitForCondition(async () => (await buffer()) === "#", {
          timeout: 5000,
          description: "# to be typed into the buffer",
        });
        assert.equal(
          await run("window.__nceAltGrPrevented"),
          false,
          "the AltGr keydown must not be cancelled as a shortcut",
        );

        // The rest of the AltGr class behaves the same way. { auto-pairs, which
        // is the editor's existing smart-typing behaviour, so only the
        // characters themselves are asserted.
        for (const character of ["|", "@", "{"]) sendAltGraph(character);
        await waitForCondition(
          async () => {
            const text = await buffer();
            return ["#", "|", "@", "{"].every((character) =>
              text.includes(character),
            );
          },
          {
            timeout: 5000,
            description: "the remaining AltGr characters to be typed",
          },
        );
        const typed = await buffer();
        for (const character of ["#", "|", "@", "{"])
          assert.ok(
            typed.includes(character),
            `AltGr character ${character} must be typed, got ${JSON.stringify(typed)}`,
          );

        // A real Ctrl+Alt shortcut must still work, so the fix is not simply
        // "ignore Ctrl+Alt forever".
        await run(
          'SETTINGS_SET("keybindings.open_command", "Ctrl+Alt+P").then(result => result.success)',
        );
        assert.equal(
          await run(
            'CONFIG_KEYBINDING_GET_ACTION("open_command")?.key === "Ctrl+Alt+P"',
          ),
          true,
          "the Ctrl+Alt shortcut must be configured",
        );
        win.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "P",
          modifiers: ["control", "alt"],
        });
        win.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "P",
          modifiers: ["control", "alt"],
        });
        await waitForCondition(
          async () =>
            (await run('editor.quickPanel.isOpen("command-palette")')) === true,
          { timeout: 10000, description: "Ctrl+Alt+P to still open the Command Palette" },
        ).catch(async (error) => {
          const diagnostic = await run(`(() => {
            const seen = [];
            const onKey = (event) => seen.push({
              key: event.key,
              code: event.code,
              ctrl: event.ctrlKey,
              alt: event.altKey,
              defaultPrevented: event.defaultPrevented,
            });
            document.addEventListener("keydown", onKey, true);
            return JSON.stringify({
              binding: CONFIG_KEYBINDING_GET_KEY("Ctrl+Alt+P")?.action ?? null,
              eventKey: CONFIG_KEYBINDING_EVENT_KEY({
                key: "p", code: "KeyP", ctrlKey: true, altKey: true,
              }),
              physical: CONFIG_KEYBINDING_PHYSICAL_KEY({
                key: "p", code: "KeyP", ctrlKey: true, altKey: true,
              }),
              shortcutKey: manager.getShortcutKey(
                CONFIG_KEYBINDING_EVENT_KEY({ key: "p", code: "KeyP", ctrlKey: true, altKey: true }),
                { ctrlKey: true, altKey: true },
              ),
              selected: editor.selected === true,
              activeElement: document.activeElement?.className || document.activeElement?.tagName,
            });
          })()`);
          throw new Error(`${error.message}\ndiagnostic: ${diagnostic}`);
        });
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        await waitForCondition(
          async () =>
            (await run('editor.quickPanel.isOpen("command-palette")')) === false,
          { timeout: 10000, description: "the Command Palette to close" },
        );
        await run(
          'SETTINGS_SET("keybindings.open_command", "Mod+Shift+P").then(result => result.success)',
        );
        const nativePasteText = "nce_native_input_clipboard_paste";
        clipboard.writeText(nativePasteText);
        assert.equal(await run(`(() => {
          const input = document.createElement("input");
          input.type = "text";
          input.id = "nce-native-input-clipboard-smoke";
          input.value = "prefix-REPLACE-suffix";
          input.setSelectionRange(7, 14);
          input.dataset.inputEvents = "0";
          input.addEventListener("input", () => {
            input.dataset.inputEvents = String(Number(input.dataset.inputEvents) + 1);
          });
          document.body.append(input);
          input.focus();
          return document.activeElement === input;
        })()`), true, "the real text input receives focus before clipboard paste");
        const nativePasteModifiers = process.platform === "darwin"
          ? ["meta"]
          : ["control"];
        win.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "V",
          modifiers: nativePasteModifiers,
        });
        win.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "V",
          modifiers: nativePasteModifiers,
        });
        await waitForCondition(
          async () => (await run(`document.querySelector(
            "#nce-native-input-clipboard-smoke",
          )?.value`)) === `prefix-${nativePasteText}-suffix`,
          { timeout: 5000, description: "the real native input to receive clipboard text" },
        );
        assert.deepEqual(await run(`(() => {
          const input = document.querySelector("#nce-native-input-clipboard-smoke");
          const result = {
            value: input?.value,
            inputEvents: Number(input?.dataset.inputEvents),
            stillFocused: document.activeElement === input,
          };
          input?.remove();
          return result;
        })()`), {
          value: `prefix-${nativePasteText}-suffix`,
          inputEvents: 1,
          stillFocused: true,
        }, "a real Cmd/Ctrl+V replaces the selected text and dispatches input once");
        traceStep("real native input clipboard paste passed");
        traceStep("AltGr typing checks passed");
        // Leave no unsaved edits: TabManager refuses to quit with dirty files.
        await run(`(() => {
          const file = editor.tabManager.activeFile;
          if (file) editor.historyController.markSaved(file);
          return true;
        })()`);
      } else if (phase === "version-manager") {
        traceStep("Version Manager popup checks started");
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.webContents.setBackgroundThrottling?.(false);
        win.show();
        win.focus();
        win.setBounds({ width: 1100, height: 760 });
        await waitForCondition(
          async () =>
            (await run("window.innerWidth >= 900 && window.innerHeight >= 600")) === true,
          { timeout: 10000, description: "Version Manager fixture viewport" },
        );
        // Plant a pre-existing managed Git installation so opening the popup
        // reconciles it without any network download. The folder is named
        // 9.9.9 but the binary reports 2.56.1: the version must come from the
        // executable, never from the directory name.
        const plantedGitDir = path.join(directory, "profile", "tools", "git", "9.9.9");
        fs.mkdirSync(path.join(plantedGitDir, "bin"), { recursive: true });
        fs.writeFileSync(
          path.join(plantedGitDir, "bin", "git"),
          '#!/bin/sh\necho "git version 2.56.1"\n',
          { mode: 0o755 },
        );
        const versionManagerResult = await run(
          `(${require("./version-manager-ui.cjs").toString()})(${JSON.stringify(plantedGitDir)})`,
        );
        traceStep(`Version Manager restored detail layout ${JSON.stringify({
          window: versionManagerResult.shortDetailDiagnostic?.window,
          shortPopup: versionManagerResult.shortDetailDiagnostic?.popup,
          shortSections: versionManagerResult.shortDetailDiagnostic?.sections,
          externalInstallationDetected: versionManagerResult.externalDetailDiagnostic?.externalInstallationDetected,
          externalOverflows: versionManagerResult.externalDetailOverflows,
          externalContentAccessible: versionManagerResult.externalDetailAccessible,
        })}`);
        assert.equal(versionManagerResult.opened, true);
        assert.equal(
          versionManagerResult.compactSize,
          true,
          `the popup matches its compact size (${versionManagerResult.dialogWidth}x${versionManagerResult.dialogHeight})`,
        );
        assert.equal(versionManagerResult.paletteClosed, true, "opening the command palette closes the popup");
        assert.equal(versionManagerResult.goToLineClosed, true, "opening Go to Line closes the popup");
        assert.equal(versionManagerResult.sidebarClosed, true, "opening a sidebar closes the popup");
        assert.equal(versionManagerResult.settingsTabClosed, true, "opening a tab closes the popup");
        assert.equal(versionManagerResult.dialogBlur, "none", "the popup itself is never blurred");
        assert.equal(versionManagerResult.sectionsOrdered, true, "only non-empty sections render, Installed above Available");
        assert.equal(versionManagerResult.noNavigation, true, "the single page has no section navigation");
        assert.equal(versionManagerResult.versionFromBinary, true);
        assert.equal(versionManagerResult.searchWorks, true);
        assert.equal(versionManagerResult.filtersWork, true);
        assert.equal(versionManagerResult.collapseWorks, true, "the Available section collapses and expands");
        assert.equal(versionManagerResult.uninstalled, true);
        assert.equal(versionManagerResult.escapeClosed, true);
        assert.equal(versionManagerResult.sidebarReopened, true);
        assert.equal(versionManagerResult.singleColumn, true, "the detail page renders one unified column");
        assert.equal(versionManagerResult.sectionsStacked, true, "the detail sections stack in that column");
        assert.equal(versionManagerResult.homepageLink, true, "the homepage opens as a real external link");
        assert.equal(
          fs.existsSync(plantedGitDir),
          false,
          "the real uninstall removed the planted installation directory",
        );
        assert.equal(
          fs.existsSync(path.join(directory, "profile", "tools", "git")),
          false,
          "the empty package root is cleaned up after the last installation",
        );
        const versionManagerScreenshotPath = process.env.NCE_VERSION_MANAGER_SCREENSHOT_PATH;
        if (versionManagerScreenshotPath) {
          fs.writeFileSync(
            versionManagerScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
        }
        const versionManagerDetailScreenshotPath = process.env.NCE_VERSION_MANAGER_DETAIL_SCREENSHOT_PATH;
        if (versionManagerDetailScreenshotPath) {
          // capturePage() can return the last committed frame: let the detail
          // paint settle, then prove the catalog is gone before capturing.
          const settleDetailPaint = async () => {
            await run(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            await new Promise((resolve) => setTimeout(resolve, 250));
            assert.equal(
              await run(`Boolean(document.querySelector(".nce-vm-detail-name")) && document.querySelectorAll(".nce-vm-group-title").length === 0`),
              true,
              "the detail page is painted before the screenshot",
            );
          };
          await run(`(() => { editor.versionManager.openDetail("git"); return true; })()`);
          await waitForCondition(async () => {
            try {
              return await run(`Boolean(document.querySelector(".nce-vm-detail-name"))`);
            } catch {
              return false;
            }
          });
          await settleDetailPaint();
          fs.writeFileSync(
            versionManagerDetailScreenshotPath,
            (await win.capturePage()).toPNG(),
          );
          const versionManagerStackedScreenshotPath = process.env.NCE_VERSION_MANAGER_STACKED_SCREENSHOT_PATH;
          if (versionManagerStackedScreenshotPath) {
            await run(`window.resizeTo(800, 700)`);
            await waitForCondition(async () => (await run("window.innerWidth")) === 800, {
              timeout: 10000,
              description: "the stacked screenshot viewport",
            });
            await settleDetailPaint();
            fs.writeFileSync(
              versionManagerStackedScreenshotPath,
              (await win.capturePage()).toPNG(),
            );
            await run(`window.resizeTo(1100, 760)`);
            await waitForCondition(async () => (await run("window.innerWidth")) === 1100, {
              timeout: 10000,
              description: "the restored screenshot viewport",
            });
          }
          await run(`(() => { editor.versionManager.closeDetail(); return true; })()`);
        }
        traceStep("Version Manager popup checks passed");
      } else {
        await waitForCondition(
          async () => {
            try {
              return await run(`(() => {
                const file = editor.tabManager.getFileByPath(${JSON.stringify(target)});
                return file?.isLoaded === true &&
                  file.path === ${JSON.stringify(target)} &&
                  file.serializeContent() === 'const value = 1;';
              })()`);
            } catch {
              return false;
            }
          },
          {
            timeout: 10000,
            description: `${phase} session path and text to restore`,
          },
        );
      }
      if (phase === "reload") {
        const recovered = await run(`(() => {
          const file = editor.tabManager.tabs.find(tab =>
            tab.type === "file" && !tab.path &&
            tab.recoveryUntitledId === "electron-smoke-recovery");
          return file ? {
            content: file.serializeContent(),
            dirty: file.isSaved === false,
            noConfirmationApi: typeof window.api.confirmRecoverySnapshot === "undefined",
          } : null;
        })()`);
        assert.deepEqual(recovered, {
          content: "recovered by smoke\r\n🙂 end\n",
          dirty: true,
          noConfirmationApi: true,
        }, "Electron automatically restores an untitled recovery buffer as dirty");
        assert.equal(
          fs.readFileSync(target, "utf8"),
          "const value = 1;",
          "recovery does not overwrite an existing disk file",
        );
        const windowId = win.id;
        let finishedLoads = 0;
        let renderProcessGone = null;
        const onDidFinishLoad = () => { finishedLoads += 1; };
        const onRenderProcessGone = (_event, details) => {
          renderProcessGone = details;
        };
        win.webContents.on("did-finish-load", onDidFinishLoad);
        win.webContents.once("render-process-gone", onRenderProcessGone);
        try {
          // Reload follows the normal unsaved-buffer workflow; choosing
          // Don't Save discards this buffer's recovery snapshot.
          dialog.showMessageBox = async () => ({ response: 1 });
          assert.equal(
            await run("editor.keyBinding.control_reload_window()"),
            true,
            "the configured reload action completes its unsaved-buffer workflow",
          );
          await waitForCondition(
            () => finishedLoads === 1,
            { timeout: 10000, description: "window reload to finish loading" },
          );
          await waitForCondition(
            async () => {
              try {
                return await run(editorReadyExpression);
              } catch {
                return false;
              }
            },
            { timeout: 10000, description: "renderer startup after window reload" },
          );
          await run(`(async () => {
            const file = editor.tabManager.getFileByPath(${JSON.stringify(target)});
            if (!file) return false;
            await editor.tabManager.setFocusFile(file);
            return true;
          })()`);
          await waitForCondition(
            async () => (await run(`(() => {
              const file = editor.tabManager.getFileByPath(${JSON.stringify(target)});
              return file?.isLoaded === true && file.serializeContent() === "const value = 1;";
            })()`)) === true,
            { timeout: 10000, description: "saved file contents to load after renderer reload" },
          );
          assert.equal(win.id, windowId, "reload keeps the BrowserWindow alive");
          assert.equal(renderProcessGone, null, "reload must not crash the renderer");
          assert.equal(
            await run(`editor.tabManager.getFileByPath(${JSON.stringify(target)})?.serializeContent() === 'const value = 1;'`),
            true,
            "reload restores the saved editor session",
          );
          const bufferAfterReload = await run(`(() => {
              const file = editor.tabManager.tabs.find(tab =>
                tab.type === "file" && !tab.path &&
                tab.recoveryUntitledId === "electron-smoke-recovery");
              return file ? { content: file.serializeContent(), dirty: file.isSaved === false } : null;
            })()`);
          assert.deepEqual(
            bufferAfterReload,
            { content: "", dirty: false },
            "Don't Save discards recovered content instead of restoring it after reload",
          );
        } finally {
          win.webContents.removeListener("did-finish-load", onDidFinishLoad);
          win.webContents.removeListener("render-process-gone", onRenderProcessGone);
        }
      }
      if (phase === "write") {
        traceStep("terminal isolation checks started");
        assert.equal(
          await run(`(async () => {
            editor.sidebarManager.openMenu("agent");
            await editor.ensureAgentSidebar();
            const settingsTab = await editor.openSettings("Agent");
            const settingsWorksAfterAgentLoad =
              document.querySelectorAll(".agent-model-setting").length > 0;
            if (!(await editor.tabManager.closeTab(settingsTab))) return false;
            return settingsWorksAfterAgentLoad && editor.agentSidebar.isOpen &&
              editor.sidebarManager.rightActiveMenu === editor.agentSidebar;
          })()`),
          true,
          "Agent Settings works before and after lazy Agent initialization",
        );
        traceStep("Agent Settings lazy-load check passed");
        const terminalWorkspaceA = path.join(directory, "terminal-workspace-a");
        const terminalWorkspaceB = path.join(directory, "terminal-workspace-b");
        fs.mkdirSync(terminalWorkspaceA, { recursive: true });
        fs.mkdirSync(terminalWorkspaceB, { recursive: true });
        const canonicalTerminalWorkspaceA = await fs.promises.realpath(terminalWorkspaceA);
        const canonicalTerminalWorkspaceB = await fs.promises.realpath(terminalWorkspaceB);
        assert.equal(
          await selectWorkspace(terminalWorkspaceA),
          true,
          "the terminal isolation smoke test opens workspace A through the real switch flow",
        );
        assert.equal(
          await run('editor.bottomPanelManager.openPanel("terminal")'),
          true,
          "opening the Bottom Panel loads the lazy terminal view",
        );
        traceStep("workspace A terminal panel opened");
        await waitForCondition(
          async () => (await run(`(() => {
            const panel = editor.terminalPanel;
            return typeof window.NCE_TERMINAL_RUNTIME?.createPanel === "function" &&
              panel?.sessions?.size === 1 &&
              [...panel.sessions.values()][0]?.id;
          })()`)),
          { timeout: 15000, description: "lazy Terminal bundle and first PTY session" },
        );
        const firstTerminal = await run(`(() => {
          const record = [...editor.terminalPanel.sessions.values()][0];
          return {
            id: record.id,
            workspaceKey: record.workspaceKey,
            terminal: Boolean(record.terminal),
            shell: record.shell,
            cwd: record.cwd,
            displayLabel: record.displayLabel,
          };
        })()`);
        assert.equal(firstTerminal.terminal, true, "the renderer creates an xterm instance");
        assert.ok(firstTerminal.shell, "the active system shell is identified");
        assert.equal(firstTerminal.cwd, canonicalTerminalWorkspaceA, "new PTYs start in the canonical active workspace root");
        assert.doesNotMatch(firstTerminal.displayLabel, /\(\d+\)$/,
          "the first terminal keeps its unsuffixed label");
        traceStep("first xterm and PTY initialized");
        const terminalSurfaces = await run(`(() => {
          const themeManager = editor.themeManager;
          const originalPreference = themeManager.getPreference();
          const record = [...editor.terminalPanel.sessions.values()][0];
          const results = {};
          const measure = () => {
            const panel = editor.terminalPanel.element;
            const view = panel.querySelector(".terminal-view");
            const instance = record.wrapper;
            const xterm = instance.querySelector(".xterm");
            const viewport = xterm.querySelector(".xterm-viewport");
            const screen = xterm.querySelector(".xterm-screen");
            return {
              colors: [panel, view, instance, xterm, viewport, screen]
                .map(element => getComputedStyle(element).backgroundColor),
              themedBackground: record.terminal.options.theme.background,
              cursorBlink: record.terminal.options.cursorBlink,
              themeToken: getComputedStyle(document.documentElement)
                .getPropertyValue("--bg-panel").trim(),
              rects: [view, instance, xterm, viewport].map(element => {
                const rect = element.getBoundingClientRect();
                return { width: rect.width, height: rect.height };
              }),
            };
          };
          try {
            for (const preference of ["dark", "light", "system"]) {
              themeManager.syncFromSettings(preference);
              results[preference] = measure();
            }
          } finally {
            themeManager.syncFromSettings(originalPreference);
          }
          return results;
        })()`);
        for (const [theme, result] of Object.entries(terminalSurfaces)) {
          assert.ok(result.colors.every(color => color === result.colors[0]),
            `${theme} theme gives the terminal surface, xterm, viewport, and screen one background`);
          assert.equal(result.themedBackground, result.themeToken,
            `${theme} xterm canvas theme uses the NCE surface token`);
          assert.equal(result.cursorBlink, false,
            `${theme} terminal cursor stays fixed`);
          for (const rect of result.rects.slice(1)) {
            assert.ok(Math.abs(rect.width - result.rects[0].width) <= 1,
              `${theme} xterm viewport spans the terminal content width`);
            assert.ok(Math.abs(rect.height - result.rects[0].height) <= 1,
              `${theme} xterm viewport spans the terminal content height`);
          }
        }
        const terminalLayout = await run(`(() => {
          const panel = document.querySelector(".bottom-panel").getBoundingClientRect();
          const editorBounds = document.querySelector(".editor").getBoundingClientRect();
          const bottomBar = document.querySelector(".bottomBar").getBoundingClientRect();
          const leftSidebar = document.querySelector(".sidebar-left").getBoundingClientRect();
          const rightSidebar = document.querySelector(".sidebar-right").getBoundingClientRect();
          return {
            panelLeft: panel.left,
            panelRight: panel.right,
            editorLeft: editorBounds.left,
            editorRight: editorBounds.right,
            editorBottom: editorBounds.bottom,
            panelTop: panel.top,
            panelBottom: panel.bottom,
            bottomBarTop: bottomBar.top,
            leftSidebarBottom: leftSidebar.bottom,
            rightSidebarBottom: rightSidebar.bottom,
          };
        })()`);
        assert.ok(Math.abs(terminalLayout.panelLeft - terminalLayout.editorLeft) <= 1);
        assert.ok(Math.abs(terminalLayout.panelRight - terminalLayout.editorRight) <= 1);
        assert.ok(Math.abs(terminalLayout.editorBottom - terminalLayout.panelTop) <= 1);
        assert.ok(Math.abs(terminalLayout.panelBottom - terminalLayout.bottomBarTop) <= 1);
        assert.ok(Math.abs(terminalLayout.leftSidebarBottom - terminalLayout.bottomBarTop) <= 1);
        assert.ok(Math.abs(terminalLayout.rightSidebarBottom - terminalLayout.bottomBarTop) <= 1);
        const resizerGeometry = await run(`(() => {
          const sidebar = document.querySelector(".sidebar-resizer-left");
          const bottom = document.querySelector(".bottom-panel-resize-handle");
          const panel = document.querySelector(".bottom-panel");
          window.__ncePreviousSidebarResizerDisplay = sidebar.style.display;
          sidebar.style.display = "block";
          const bounds = element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
          };
          return {
            sidebar: bounds(sidebar),
            bottom: bounds(bottom),
            panel: bounds(panel),
            sidebarRest: getComputedStyle(sidebar).backgroundColor,
            bottomRest: getComputedStyle(bottom).backgroundColor,
            sidebarTransition: getComputedStyle(sidebar).transitionDuration,
            bottomTransition: getComputedStyle(bottom).transitionDuration,
            reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
            panelOverflow: getComputedStyle(panel).overflow,
          };
        })()`);
        assert.equal(resizerGeometry.sidebar.width, 4);
        assert.equal(resizerGeometry.bottom.height, 4);
        assert.equal(resizerGeometry.sidebarRest, resizerGeometry.bottomRest);
        const expectedResizerTransition = resizerGeometry.reducedMotion ? "0s" : "0.12s";
        assert.equal(resizerGeometry.sidebarTransition, expectedResizerTransition);
        assert.equal(resizerGeometry.bottomTransition, expectedResizerTransition);
        assert.equal(resizerGeometry.panelOverflow, "hidden");
        assert.ok(Math.abs(resizerGeometry.bottom.top - resizerGeometry.panel.top) <= 1,
          "the horizontal handle starts at the unclipped panel edge");
        assert.ok(resizerGeometry.bottom.top + resizerGeometry.bottom.height <=
          resizerGeometry.panel.top + resizerGeometry.panel.height,
        "the horizontal resizer hit area remains inside the clipped panel");
        const movePointerTo = async (x, y) => {
          win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(x), y: Math.round(y) });
        };
        if (process.platform === "darwin") app.focus({ steal: true });
        win.focus();
        win.webContents.focus();
        win.moveTop?.();
        await movePointerTo(
          resizerGeometry.bottom.left + resizerGeometry.bottom.width / 2,
          resizerGeometry.bottom.top + resizerGeometry.bottom.height / 2,
        );
        await waitForCondition(
          async () => (await run('document.querySelector(".bottom-panel-resize-handle").matches(":hover")')) === true,
          { description: "Bottom Panel resizer hover state" },
        );
        const bottomHoverColor = await run(`(async () => {
          const element = document.querySelector(".bottom-panel-resize-handle");
          let previous = "";
          let stableFrames = 0;
          for (let frame = 0; frame < 120 && stableFrames < 3; frame++) {
            await new Promise(requestAnimationFrame);
            const color = getComputedStyle(element).backgroundColor;
            stableFrames = color === previous ? stableFrames + 1 : 0;
            previous = color;
          }
          return previous;
        })()`);
        await movePointerTo(
          resizerGeometry.sidebar.left + resizerGeometry.sidebar.width / 2,
          resizerGeometry.sidebar.top + resizerGeometry.sidebar.height / 2,
        );
        await waitForCondition(
          async () => (await run('document.querySelector(".sidebar-resizer-left").matches(":hover")')) === true,
          { description: "Sidebar resizer hover state" },
        );
        const sidebarHoverColor = await run(`(async () => {
          const element = document.querySelector(".sidebar-resizer-left");
          let previous = "";
          let stableFrames = 0;
          for (let frame = 0; frame < 120 && stableFrames < 3; frame++) {
            await new Promise(requestAnimationFrame);
            const color = getComputedStyle(element).backgroundColor;
            stableFrames = color === previous ? stableFrames + 1 : 0;
            previous = color;
          }
          return previous;
        })()`);
        assert.equal(bottomHoverColor, sidebarHoverColor,
          "the Bottom Panel and sidebar resizers render the same computed hover color");
        traceStep("terminal layout and styling checks passed");
        await run(`document.querySelector(".sidebar-resizer-left").style.display = window.__ncePreviousSidebarResizerDisplay`);
        const getTerminalText = (id) => `(() => {
          const record = editor.terminalPanel.sessions.get(${JSON.stringify(id)}) ||
            window.__terminalWorkspaceARecords?.get(${JSON.stringify(id)});
          const buffer = record?.terminal.buffer.active;
          if (!buffer) return "";
          let text = "";
          for (let index = 0; index < buffer.length; index++) {
            const line = buffer.getLine(index);
            if (index > 0 && !line?.isWrapped) text += "\\n";
            text += line?.translateToString(true) || "";
          }
          return text;
        })()`;
        const readTerminalText = (id) => run(getTerminalText(id));
        const getLastNonEmptyTerminalLine = async (id) => {
          const text = await readTerminalText(id);
          return text.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) || "";
        };
        const getTerminalCursorState = (id) => `(() => {
          const record = editor.terminalPanel.sessions.get(${JSON.stringify(id)}) ||
            window.__terminalWorkspaceARecords?.get(${JSON.stringify(id)});
          const buffer = record?.terminal.buffer.active;
          if (!buffer) return { row: -1, text: "" };
          const row = buffer.baseY + buffer.cursorY;
          return {
            row,
            text: buffer.getLine(row)?.translateToString(true) || "",
          };
        })()`;
        assert.equal(await run(`(() => {
          const primary = getComputedStyle(editor.cD);
          const secondary = getComputedStyle(editor.multiCursorCaretOutput);
          return primary.animationName === "none" &&
            secondary.animationName === "none" &&
            primary.opacity === "1" && secondary.opacity === "1";
        })()`), true, "primary and secondary editor carets stay visible without animation");

        const previousOpenFolderShortcut = await run('SETTINGS_GET("keybindings.open_folder")');
        assert.deepEqual(
          await run('SETTINGS_SET("keybindings.open_folder", "Space")'),
          { success: true },
          "the Space shortcut can be configured for regression coverage",
        );
        if (process.platform === "darwin") {
          assert.equal(
            findMenuItem(nce.window.appMenu.menu, "Open Folder...")?.accelerator == null,
            true,
            "a native menu accelerator never captures unmodified Space",
          );
        }
        const originalShowOpenDialog = dialog.showOpenDialog;
        let openFolderDialogCalls = 0;
        dialog.showOpenDialog = async () => {
          openFolderDialogCalls++;
          return { canceled: true, filePaths: [] };
        };
        const terminalManager = nce.window.terminalManager;
        const terminalSession = terminalManager?.sessions?.get(firstTerminal.id);
        assert.ok(terminalSession, "the main process owns the active PTY session");
        const ptyInputData = [];
        const ptyOutputData = [];
        const originalTerminalWrite = terminalManager.write;
        const originalTerminalEnqueue = terminalSession.enqueue;
        let terminalStage = "terminal focus";
        terminalManager.write = function (event, sessionId, workspaceKey, data) {
          if (sessionId === firstTerminal.id && typeof data === "string")
            ptyInputData.push(data);
          return originalTerminalWrite.call(this, event, sessionId, workspaceKey, data);
        };
        terminalSession.enqueue = function (data) {
          if (typeof data === "string") ptyOutputData.push(data);
          return originalTerminalEnqueue.call(this, data);
        };
        const terminalDiagnostics = async () => {
          const renderer = await run(`(() => {
            const active = document.activeElement;
            return {
              documentFocused: document.hasFocus(),
              activeElement: active ? {
                tag: active.tagName,
                className: typeof active.className === "string" ? active.className : "",
                insideTerminal: Boolean(active.closest?.(".xterm")),
              } : null,
              terminalFocused: Boolean(
                active?.classList?.contains("xterm-helper-textarea"),
              ),
              xtermInput: window.__nceTerminalInput || [],
              keyboardEvents: window.__nceTerminalKeyEvents || [],
            };
          })()`).catch(error => ({ rendererError: String(error) }));
          renderer.buffer = await readTerminalText(firstTerminal.id)
            .catch(error => String(error));
          return {
            stage: terminalStage,
            shell: firstTerminal.shell,
            windowFocused: win.isFocused(),
            webContentsFocused: win.webContents.isFocused(),
            renderer,
            ptyInput: ptyInputData,
            ptyOutput: ptyOutputData,
            openFolderDialogCalls,
          };
        };
        const waitForTerminalCondition = async (condition, options) => {
          terminalStage = options.description;
          try {
            await waitForCondition(condition, options);
          } catch (error) {
            const diagnostics = await terminalDiagnostics();
            throw new Error(`${error.message}\nTerminal diagnostics: ${JSON.stringify(diagnostics)}`, {
              cause: error,
            });
          }
        };
        try {
          await run(`editor.terminalPanel.getActiveSession().terminal.focus()`);
          if (process.platform === "darwin") app.focus({ steal: true });
          win.focus();
          await waitForTerminalCondition(
            async () => (await readTerminalText(firstTerminal.id)).trim().length > 0,
            { timeout: 10000, description: "the selected shell to initialize terminal output" },
          );
          await run(`(() => {
            const terminal = editor.terminalPanel.getActiveSession().terminal;
            window.__nceTerminalInput = [];
            window.__nceTerminalKeyEvents = [];
            window.__nceTerminalInputSubscription = terminal.onData(data =>
              window.__nceTerminalInput.push(data),
            );
            window.__nceTerminalKeyProbe = event => {
              if (!event.target?.closest?.(".xterm")) return;
              window.__nceTerminalKeyEvents.push({
                key: event.key,
                repeat: event.repeat,
                shift: event.shiftKey,
                prevented: event.defaultPrevented,
              });
            };
            document.addEventListener("keydown", window.__nceTerminalKeyProbe, true);
          })()`);
          await waitForTerminalCondition(
            async () => (await run('Boolean(document.activeElement?.closest?.(".xterm"))')) === true,
            { timeout: 5000, description: "xterm to own keyboard focus" },
          );
          const sendPhysicalKey = (keyCode, { char, modifiers = [], repeats = 0 } = {}) => {
            win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
            if (char !== undefined)
              win.webContents.sendInputEvent({ type: "char", keyCode: char, modifiers });
            for (let index = 0; index < repeats; index++) {
              const repeatedModifiers = [...modifiers, "isautorepeat"];
              win.webContents.sendInputEvent({
                type: "keyDown",
                keyCode,
                modifiers: repeatedModifiers,
              });
              if (char !== undefined)
                win.webContents.sendInputEvent({
                  type: "char",
                  keyCode: char,
                  modifiers: repeatedModifiers,
                });
            }
            win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
          };
          const typePhysicalText = async (value) => {
            let expected = "";
            for (const character of value) {
              if (character === " ") {
                sendPhysicalKey("Space", { char: " " });
              } else {
                const shifted = "!@#$%^&*()_+{}|:\"<>?~".includes(character);
                const keyCode = /^[a-z]$/i.test(character)
                  ? character.toUpperCase()
                  : character;
                sendPhysicalKey(keyCode, {
                  char: character,
                  modifiers: shifted ? ["shift"] : [],
                });
              }
              expected += character;
              await waitForTerminalCondition(
                async () => (await run('window.__nceTerminalInput.join("")')) === expected,
                { timeout: 5000, description: `physical ${JSON.stringify(character)} key to reach xterm` },
              );
              await waitForTerminalCondition(
                async () => ptyInputData.join("") === expected,
                { timeout: 5000, description: `physical ${JSON.stringify(character)} key to reach the PTY` },
              );
            }
          };
          const pressTerminalInterrupt = () =>
            sendPhysicalKey("C", { modifiers: ["control"] });
          const waitForTypedInput = async (expected, description) => {
            await waitForTerminalCondition(
              async () => (await run('window.__nceTerminalInput.join("")')) === expected,
              { timeout: 5000, description },
            );
            await waitForTerminalCondition(
              async () => ptyInputData.join("") === expected,
              { timeout: 5000, description: `${description} to reach the PTY` },
            );
          };
          const interruptAndWaitForFreshShellLine = async (expectedInput, description) => {
            const cursorBeforeInterrupt = await run(
              getTerminalCursorState(firstTerminal.id),
            );
            pressTerminalInterrupt();
            await waitForTypedInput(expectedInput, description);
            await waitForTerminalCondition(
              async () => {
                const cursor = await run(getTerminalCursorState(firstTerminal.id));
                return cursor.row > cursorBeforeInterrupt.row &&
                  cursor.text.trim().length > 0;
              },
              {
                timeout: 10000,
                description: description + " to render the next shell input line",
              },
            );
          };

          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0; window.__nceTerminalKeyEvents.length = 0");
          terminalStage = "Shift+Arrow terminal text selection";
          await typePhysicalText("nce_shift_arrow");
          await waitForTerminalCondition(
            async () => (await getLastNonEmptyTerminalLine(firstTerminal.id)).endsWith("nce_shift_arrow"),
            { timeout: 5000, description: "the shell to echo the input before extending its terminal selection" },
          );
          sendPhysicalKey("Left", { modifiers: ["shift"] });
          sendPhysicalKey("Left", { modifiers: ["shift"] });
          await waitForTerminalCondition(
            async () => (await run('editor.terminalPanel.getActiveSession().terminal.getSelection()')) === "ow",
            { timeout: 5000, description: "Shift+ArrowLeft to select the last two terminal input characters" },
          );
          const shiftedArrowInput = "nce_shift_arrow\u001b[D\u001b[D";
          await waitForTerminalCondition(
            async () => (await run('window.__nceTerminalInput.join("")')) === shiftedArrowInput &&
              ptyInputData.join("") === shiftedArrowInput,
            { timeout: 5000, description: "plain left arrows to reach the PTY and move the shell caret" },
          );
          assert.equal(await run('window.__nceTerminalInput.join("")'), shiftedArrowInput,
            "Shift+Arrow sends plain arrow input without the Shift modifier");
          assert.equal(ptyInputData.join(""), shiftedArrowInput,
            "Shift+Arrow moves the shell caret without sending deletion sequences");
          assert.equal(
            await run('window.__nceTerminalKeyEvents.some(event => event.key === "ArrowLeft" && event.shift) && window.__nceTerminalKeyEvents.filter(event => event.key === "ArrowLeft" && event.shift).every(event => event.prevented)'),
            true,
            "the global terminal key handler consumes Shift+Arrow before xterm forwards it",
          );
          await run(`(() => {
            editor.terminalPanel.resetKeyboardSelection?.();
            editor.terminalPanel.getActiveSession().terminal.clearSelection();
            return true;
          })()`);
          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0");
          await interruptAndWaitForFreshShellLine(
            "\u0003",
            "Ctrl+C to discard the selected test command",
          );
          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0; window.__nceTerminalKeyEvents.length = 0");

          terminalStage = "Space, Shift+Space, and held Space key events";
          sendPhysicalKey("Space", { char: " " });
          sendPhysicalKey("Space", { char: " ", modifiers: ["shift"] });
          sendPhysicalKey("Space", { char: " ", repeats: 2 });
          await waitForTypedInput("     ", "xterm to emit five physical space key events once");
          assert.equal(
            await run('window.__nceTerminalKeyEvents.some(event => event.key === " " && event.repeat)'),
            true,
            "holding Space produces a repeated keyboard event",
          );
          assert.equal(openFolderDialogCalls, 0,
            "ordinary and held Space never open the folder picker");
          await interruptAndWaitForFreshShellLine(
            "     \u0003",
            "Ctrl+C to clear the terminal input line",
          );

          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0; window.__nceTerminalKeyEvents.length = 0");
          const command = 'echo "nce_space_input_hello  nce_space_input_world"';
          terminalStage = "physical command text containing consecutive spaces";
          await typePhysicalText(command);
          await waitForTerminalCondition(
            async () => (await run('window.__nceTerminalInput.join("")')) === command,
            { timeout: 5000, description: "xterm to emit the exact physically typed command once" },
          );
          assert.equal(
            await run('window.__nceTerminalInput.join("")'),
            command,
            "xterm forwards both consecutive command spaces once to the PTY input stream",
          );
          await waitForTerminalCondition(
            async () => ptyInputData.join("") === command,
            { timeout: 5000, description: "the exact xterm input to reach the main-process PTY" },
          );
          await waitForTerminalCondition(
            async () => {
              const lastLine = await getLastNonEmptyTerminalLine(firstTerminal.id);
              return lastLine.endsWith(command);
            },
            { timeout: 5000, description: "the shell to render the full typed command before Enter" },
          );
          const outputStart = ptyOutputData.length;
          terminalStage = "command Enter key";
          sendPhysicalKey("Enter");
          await waitForTerminalCondition(
            async () => {
              const output = ptyOutputData.slice(outputStart).join("");
              return output.includes("nce_space_input_hello") &&
                output.includes("nce_space_input_world");
            },
            { timeout: 10000, description: "the shell to execute the command and return both output markers" },
          );
          const output = ptyOutputData.slice(outputStart).join("");
          assert.ok(output.includes("nce_space_input_hello"),
            "the PTY output contains the first marker returned by the executed command");
          assert.ok(output.includes("nce_space_input_world"),
            "the PTY output contains the second marker returned by the executed command");
          assert.ok(output.includes("nce_space_input_hello  nce_space_input_world"),
            "the shell preserves consecutive spaces in its output across supported shells");
          await waitForTerminalCondition(
            async () => {
              const text = await readTerminalText(firstTerminal.id);
              return text.includes("nce_space_input_hello") &&
                text.includes("nce_space_input_world");
            },
            { timeout: 5000, description: "xterm to render both PTY output markers" },
          );
          assert.equal(ptyInputData.join(""), `${command}\r`,
            "the PTY receives the exact command and Enter exactly once");
          assert.equal(openFolderDialogCalls, 0,
            "Space in terminal input never opens the folder picker");

          const platformModifier = process.platform === "darwin" ? "meta" : "control";
          const pressConfiguredShortcut = (key) =>
            sendPhysicalKey(key, { modifiers: [platformModifier] });
          const terminalRecord = `editor.terminalPanel.sessions.get(${JSON.stringify(firstTerminal.id)})`;
          terminalStage = "configured Select All, Copy, and Cut shortcuts in xterm";
          await run(`${terminalRecord}.terminal.clearSelection(); ${terminalRecord}.terminal.selectAll()`);
          pressConfiguredShortcut("A");
          await waitForTerminalCondition(
            async () => (await run(`Boolean(${terminalRecord}.terminal.getSelection())`)) === true,
            { timeout: 5000, description: "the configured Select All shortcut to select terminal output" },
          );
          clipboard.clear();
          pressConfiguredShortcut("C");
          await waitForTerminalCondition(
            async () => clipboard.readText().includes("nce_space_input_hello"),
            { timeout: 5000, description: "the configured Copy shortcut to copy selected terminal output" },
          );
          assert.ok(clipboard.readText().includes("nce_space_input_world"),
            "Copy places the selected terminal text on the system clipboard");
          const terminalBufferBeforeCut = await run(getTerminalText(firstTerminal.id));
          clipboard.clear();
          pressConfiguredShortcut("X");
          await waitForTerminalCondition(
            async () => clipboard.readText().includes("nce_space_input_hello") &&
              clipboard.readText().includes("nce_space_input_world"),
            { timeout: 5000, description: "the configured Cut shortcut to copy selected terminal output" },
          );
          const terminalBufferAfterCut = await run(getTerminalText(firstTerminal.id));
          const preservedLines = terminalBufferBeforeCut
            .split("\n")
            .map(line => line.trimEnd())
            .filter(Boolean);
          const remainingLines = terminalBufferAfterCut
            .split("\n")
            .map(line => line.trimEnd())
            .filter(Boolean);
          let preservedIndex = 0;
          for (const line of remainingLines) {
            if (line === preservedLines[preservedIndex]) preservedIndex++;
          }
          assert.equal(preservedIndex, preservedLines.length,
            "Cut copies terminal output without deleting scrollback");

          terminalStage = "configured Paste shortcut in xterm";
          clipboard.writeText("nce_clipboard_paste");
          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0");
          pressConfiguredShortcut("V");
          await waitForTerminalCondition(
            async () => {
              const input = await run('window.__nceTerminalInput.join("")');
              return input.includes("nce_clipboard_paste") &&
                input.split("nce_clipboard_paste").length === 2;
            },
            { timeout: 5000, description: "the configured Paste shortcut to send clipboard text through xterm once" },
          );
          const pastedInput = await run('window.__nceTerminalInput.join("")');
          await waitForTerminalCondition(
            async () => ptyInputData.join("").includes("nce_clipboard_paste") &&
              ptyInputData.join("").split("nce_clipboard_paste").length === 2,
            { timeout: 5000, description: "the exact configured paste data to reach the PTY once" },
          );
          assert.equal(ptyInputData.join(""), pastedInput,
            "the PTY receives the same paste bytes that xterm emitted");
          await interruptAndWaitForFreshShellLine(
            `${pastedInput}\u0003`,
            "Ctrl+C after terminal paste to interrupt the shell line",
          );
          traceStep("configured terminal Select All, Copy, Cut and Paste shortcuts passed");

          ptyInputData.length = 0;
          await run("window.__nceTerminalInput.length = 0; window.__nceTerminalKeyEvents.length = 0");
          terminalStage = "printable characters, Backspace, navigation, and Tab";
          await typePhysicalText("nce_special_!?");
          sendPhysicalKey("Backspace");
          sendPhysicalKey("Left");
          sendPhysicalKey("Right");
          sendPhysicalKey("Up");
          sendPhysicalKey("Down");
          sendPhysicalKey("Home");
          sendPhysicalKey("End");
          sendPhysicalKey("Tab");
          const specialInput = "nce_special_!?\u001b[D\u001b[C\u001b[A\u001b[B\u001b[H\u001b[F\t";
          await waitForTypedInput(specialInput, "xterm to forward ordinary, special, editing, and navigation keys once");
          const specialKeys = await run('window.__nceTerminalKeyEvents.map(event => event.key)');
          for (const key of ["n", "_", "!", "?", "Backspace", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Tab"])
            assert.ok(specialKeys.includes(key), `the real ${key} keydown reaches the terminal`);
          assert.equal(openFolderDialogCalls, 0,
            "ordinary, special, navigation, and Tab input never opens the folder picker");
          pressTerminalInterrupt();
          await waitForTypedInput(`${specialInput}\u0003`, "Ctrl+C to interrupt the shell navigation input");

          await run(`SETTINGS_SET("keybindings.open_folder", "Ctrl+Shift+O")`);
          terminalStage = "explicit Ctrl+Shift+O shortcut from terminal focus";
          sendPhysicalKey("O", { modifiers: ["control", "shift"] });
          await waitForTerminalCondition(
            async () => openFolderDialogCalls === 1,
            { timeout: 5000, description: "the explicit modified Open Folder shortcut to run once" },
          );
        } finally {
          await run(`window.__nceTerminalInputSubscription?.dispose();
            if (window.__nceTerminalKeyProbe)
              document.removeEventListener("keydown", window.__nceTerminalKeyProbe, true);
            delete window.__nceTerminalKeyProbe;
            delete window.__nceTerminalInputSubscription;
            delete window.__nceTerminalKeyEvents;
            delete window.__nceTerminalInput`);
          terminalManager.write = originalTerminalWrite;
          terminalSession.enqueue = originalTerminalEnqueue;
          dialog.showOpenDialog = originalShowOpenDialog;
          await run(`SETTINGS_SET("keybindings.open_folder", ${JSON.stringify(previousOpenFolderShortcut)})`);
        }
        await run(`window.api.writeTerminalSession(${JSON.stringify(firstTerminal.id)}, editor.terminalPanel.sessions.get(${JSON.stringify(firstTerminal.id)}).workspaceKey, ${JSON.stringify("echo NCE_PTY_FIRST\r")})`);
        await waitForCondition(
          async () => (await readTerminalText(firstTerminal.id)).includes("NCE_PTY_FIRST"),
          { timeout: 10000, description: "first real PTY shell output" },
        );
        traceStep("first PTY output received");

        assert.equal(
          await run("editor.terminalPanel.createTerminal()"),
          true,
          "the Terminal panel can create an additional session",
        );
        const secondTerminal = await run(`(() => {
          const records = [...editor.terminalPanel.sessions.values()];
          return records.length === 2 ? {
            id: records[1].id,
            labels: records.map(record => record.displayLabel),
          } : null;
        })()`);
        assert.ok(secondTerminal?.id, "two independent terminal tabs are present");
        assert.deepEqual(secondTerminal.labels, [
          firstTerminal.displayLabel,
          `${firstTerminal.displayLabel} (1)`,
        ], "adding a duplicate leaves the primary unchanged and suffixes only the new tab");
        await run(`window.api.writeTerminalSession(${JSON.stringify(secondTerminal.id)}, editor.terminalPanel.sessions.get(${JSON.stringify(secondTerminal.id)}).workspaceKey, ${JSON.stringify("echo NCE_PTY_SECOND\r")})`);
        await waitForCondition(
          async () => (await readTerminalText(secondTerminal.id)).includes("NCE_PTY_SECOND"),
          { timeout: 10000, description: "second real PTY shell output" },
        );
        traceStep("both PTY sessions produced independent output");
        const firstTerminalOutputAfterSecond = await run(
          getTerminalText(firstTerminal.id),
        );
        assert.equal(
          firstTerminalOutputAfterSecond.includes("NCE_PTY_SECOND"),
          false,
          `terminal output stays with its session (first=${firstTerminal.id}, second=${secondTerminal.id}; first buffer=${JSON.stringify(firstTerminalOutputAfterSecond)})`,
        );

        await run(`window.__terminalWorkspaceA = new Map(
          [...editor.terminalPanel.sessions].map(([id, record]) => [id, record.terminal]),
        ); window.__terminalWorkspaceARecords = new Map(editor.terminalPanel.sessions); true`);
        assert.equal(await authorizeWorkspace(terminalWorkspaceB), terminalWorkspaceB);
        const cancelledSwitch = await run(`(async () => {
          const tabs = editor.tabManager;
          const prepare = tabs.prepareForQuit;
          tabs.prepareForQuit = async () => false;
          try {
            return await editor.fileExplorer.requestWorkspaceSwitch(${JSON.stringify(terminalWorkspaceB)});
          } finally {
            tabs.prepareForQuit = prepare;
          }
        })()`);
        assert.equal(
          cancelledSwitch,
          false,
          "canceling workspace preparation leaves workspace A active",
        );
        assert.equal(await run(`editor.fileExplorer.rootPath === ${JSON.stringify(canonicalTerminalWorkspaceA)} &&
          editor.terminalPanel.sessions.size === 2 &&
          editor.terminalPanel.sessions.has(${JSON.stringify(firstTerminal.id)})`), true,
        "a canceled switch preserves A's terminal tabs and live sessions");
        dialog.showMessageBox = async () => ({ response: 1 });
        assert.equal(
          await selectWorkspace(terminalWorkspaceB),
          true,
          "workspace A can switch to workspace B while both A PTYs remain live",
        );
        assert.equal(await run(`editor.fileExplorer.rootPath === ${JSON.stringify(canonicalTerminalWorkspaceB)}`), true,
          "workspace roots use the filesystem's canonical path after switching");
        assert.equal(await run("editor.terminalPanel.sessions.size === 0"), true, "workspace B never displays workspace A sessions");
        await run('editor.bottomPanelManager.openPanel("terminal")');
        await waitForCondition(
          async () => (await run("Boolean(editor.terminalPanel.sessions.size === 1 && [...editor.terminalPanel.sessions.values()][0].id)")) === true,
          { timeout: 15000, description: "workspace B's independent first terminal" },
        );
        let workspaceBTerminal = await run(`(() => {
          const [id, record] = [...editor.terminalPanel.sessions.entries()][0];
          return { id, workspaceKey: record.workspaceKey };
        })()`);
        assert.notEqual(workspaceBTerminal.id, firstTerminal.id);
        assert.notEqual(workspaceBTerminal.id, secondTerminal.id);
        traceStep("workspace B PTY started");
        await run(`window.__terminalWorkspaceB = editor.terminalPanel.sessions.get(${JSON.stringify(workspaceBTerminal.id)}).terminal; true`);

        const respawnIds = new Set([workspaceBTerminal.id]);
        const fdCount = () => process.platform === "darwin"
          ? fs.readdirSync("/dev/fd").length
          : null;
        for (let index = 0; index < 20; index++) {
          const previousId = workspaceBTerminal.id;
          const previousFdCount = fdCount();
          const previousPid = process.platform === "darwin"
            ? nce.window.terminalManager.sessions.get(previousId)?.process?.pid
            : null;
          if (process.platform === "darwin")
            assert.ok(previousPid, `cycle ${index} has a live native PTY process`);
          assert.equal(
            await run(`editor.terminalPanel.closeSession(${JSON.stringify(previousId)})`),
            true,
            `cycle ${index} closes the last terminal tab`,
          );
          let closeState;
          try {
            await waitForCondition(
              async () => {
                closeState = {
                  renderer: await run(`({
                    sessions: editor.terminalPanel.sessions.size,
                    panelVisible: editor.bottomPanelManager.visible,
                    initialOpenAttempted: editor.terminalPanel.currentState.initialOpenAttempted,
                  })`),
                  mainSessions: nce.window.terminalManager.sessions.size,
                  pendingCreates: nce.window.terminalManager.pendingCreates.size,
                };
                return closeState.renderer.sessions === 0 &&
                  closeState.renderer.panelVisible === false &&
                  closeState.renderer.initialOpenAttempted === false &&
                  !nce.window.terminalManager.sessions.has(previousId) &&
                  closeState.mainSessions === 2 && closeState.pendingCreates === 0;
              },
              { timeout: 5000, description: `cycle ${index} removes the last terminal session` },
            );
          } catch (error) {
            throw new Error(`${error.message}; last state=${JSON.stringify(closeState)}`, { cause: error });
          }
          if (process.platform === "darwin") {
            await waitForCondition(() => {
              try { process.kill(previousPid, 0); return false; }
              catch (error) { return error?.code === "ESRCH"; }
            }, { timeout: 5000, description: `cycle ${index} reaps PTY process ${previousPid}` });
          }

          assert.equal(await run('editor.bottomPanelManager.openPanel("terminal")'), true,
            `cycle ${index} reopens Terminal`);
          await waitForCondition(
            async () => (await run(`editor.terminalPanel.sessions.size === 1 &&
              [...editor.terminalPanel.sessions.values()].every(record => Boolean(record.id))`)) === true &&
              nce.window.terminalManager.sessions.size === 3 &&
              nce.window.terminalManager.pendingCreates.size === 0,
            { timeout: 10000, description: `cycle ${index} creates one workspace B PTY` },
          );
          workspaceBTerminal = await run(`(() => {
            const [id, record] = [...editor.terminalPanel.sessions.entries()][0];
            return { id, workspaceKey: record.workspaceKey };
          })()`);
          assert.equal(nce.window.terminalManager.sessions.has(workspaceBTerminal.id), true,
            `cycle ${index} registers the new PTY in the main process`);
          assert.equal(respawnIds.has(workspaceBTerminal.id), false,
            `cycle ${index} receives a fresh PTY ID`);
          respawnIds.add(workspaceBTerminal.id);
          const marker = `NCE_PTY_RESPAWN_${index}`;
          await run(`window.api.writeTerminalSession(
            ${JSON.stringify(workspaceBTerminal.id)},
            ${JSON.stringify(workspaceBTerminal.workspaceKey)},
            ${JSON.stringify(`echo ${marker}\r`)}
          )`);
          await waitForCondition(
            async () => (await readTerminalText(workspaceBTerminal.id)).includes(marker),
            { timeout: 10000, description: `cycle ${index} receives real shell stdout` },
          );
          await run(`window.__terminalWorkspaceB = editor.terminalPanel.sessions.get(${JSON.stringify(workspaceBTerminal.id)}).terminal; true`);
          if (previousFdCount !== null) {
            await waitForCondition(() => fdCount() <= previousFdCount + 2, {
              timeout: 5000,
              description: `cycle ${index} releases native PTY descriptors`,
            });
          }
        }
        assert.equal(respawnIds.size, 21, "all 20 respawns use distinct PTY IDs");
        traceStep("20 PTY close and respawn cycles passed");

        assert.equal(
          await selectWorkspace(terminalWorkspaceA),
          true,
          "returning to workspace A restores its workspace state",
        );
        assert.equal(await run(`editor.terminalPanel.sessions.size === 2 &&
          editor.terminalPanel.sessions.has(${JSON.stringify(firstTerminal.id)}) &&
          editor.terminalPanel.sessions.has(${JSON.stringify(secondTerminal.id)})`), true);
        assert.equal(await run(`editor.terminalPanel.sessions.get(${JSON.stringify(firstTerminal.id)}).terminal ===
          window.__terminalWorkspaceA.get(${JSON.stringify(firstTerminal.id)})`), true, "workspace A reuses its existing xterm instance");
        assert.equal(await run(`editor.terminalPanel.activeSessionId === ${JSON.stringify(secondTerminal.id)}`), true, "workspace A restores its selected terminal");

        assert.equal(
          await selectWorkspace(terminalWorkspaceB),
          true,
          "workspace B can be restored after switching back to A",
        );
        assert.equal(await run(`editor.terminalPanel.sessions.size === 1 &&
          editor.terminalPanel.sessions.has(${JSON.stringify(workspaceBTerminal.id)})`), true);
        assert.equal(await run(`editor.terminalPanel.sessions.get(${JSON.stringify(workspaceBTerminal.id)}).terminal ===
          window.__terminalWorkspaceB`), true, "workspace B reuses its original xterm instance");
        await run(`window.api.writeTerminalSession(${JSON.stringify(firstTerminal.id)}, ${JSON.stringify(firstTerminal.workspaceKey || "")}, ${JSON.stringify("echo NCE_HIDDEN_WORKSPACE_OUTPUT\r")})`);
        await waitForCondition(
          async () => (await readTerminalText(firstTerminal.id)).includes("NCE_HIDDEN_WORKSPACE_OUTPUT"),
          { timeout: 10000, description: "workspace A PTY output while workspace B is active" },
        );
        assert.equal(await run("editor.terminalPanel.sessions.size === 1"), true, "background A output cannot add a tab to B");
        assert.equal(
          await selectWorkspace(terminalWorkspaceA),
          true,
        );

        assert.equal(await run('editor.bottomPanelManager.openPanel("terminal")'), true,
          "workspace A's restored Terminal view is activated before resize validation");
        const initialPanelHeight = await run("editor.bottomPanelManager.height");
        assert.equal(await run(`editor.bottomPanelManager.resize(${initialPanelHeight + 24})`), true,
          "the Bottom Panel accepts a height change within its bounds");
        await waitForCondition(
          async () => (await run(`(() => {
            const panel = document.querySelector(".bottom-panel");
            const manager = editor.bottomPanelManager;
            return manager.visible && !panel.hidden &&
              Math.round(panel.getBoundingClientRect().height) === manager.height;
          })()`)) === true,
          { timeout: 3000, description: "Bottom Panel resize layout" },
        );
        await run("editor.bottomPanelManager.closePanel()");
        assert.equal(nce.window.terminalManager.sessions.size, 3,
          "hiding the panel preserves A's PTYs and B's background PTY");
        assert.equal(await run("editor.terminalPanel.sessions.size === 2 && editor.bottomPanelManager.visible === false"), true);
        assert.equal(await run("window.api.getSettings().then(settings => settings.terminal.shell === '')"), true, "the renderer remains responsive while the panel is hidden");
        await run('editor.bottomPanelManager.openPanel("terminal")');
        assert.equal(await run("editor.terminalPanel.sessions.size === 2"), true, "reopening does not recreate terminal sessions");
        await run(`window.__smokeTerminalInstance = editor.terminalPanel.sessions.get(${JSON.stringify(firstTerminal.id)}).terminal; true`);
        assert.equal(await run(`window.__smokeTerminalInstance === editor.terminalPanel.sessions.get(${JSON.stringify(firstTerminal.id)}).terminal`), true, "the same xterm instance remains mounted");

        const longCommand = 'node -e "console.log(\'NCE_LONG_PROCESS_READY\');setTimeout(()=>{},30000)"\r';
        await run(`window.api.writeTerminalSession(${JSON.stringify(secondTerminal.id)}, editor.terminalPanel.sessions.get(${JSON.stringify(secondTerminal.id)}).workspaceKey, ${JSON.stringify(longCommand)})`);
        await waitForCondition(
          async () => (await readTerminalText(secondTerminal.id)).includes("NCE_LONG_PROCESS_READY"),
          { timeout: 10000, description: "long-running terminal process startup" },
        );
        await run("editor.bottomPanelManager.closePanel()");
        assert.equal(nce.window.terminalManager.sessions.get(secondTerminal.id).isExited, false, "a long-running PTY survives hiding the panel");
        assert.equal(await run("editor.tabManager.tabs.length >= 0"), true, "the editor stays responsive beside a long-running process");
        await run('editor.bottomPanelManager.openPanel("terminal")');
        assert.equal(await run(`editor.terminalPanel.closeSession(${JSON.stringify(firstTerminal.id)})`), true);
        assert.equal(nce.window.terminalManager.sessions.size, 2,
          "closing one terminal ends only that A session while B stays alive");
        assert.equal(await run("editor.terminalPanel.createTerminal()"), true, "a closed tab can be replaced without losing the running process");
        assert.equal(await run(`(() => {
          const record = editor.terminalPanel.getActiveSession();
          const button = [...document.querySelectorAll(".terminal-tab-select")]
            .find(candidate => candidate.getAttribute("aria-selected") === "true");
          if (!record || !button) return false;
          button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
          const input = document.querySelector(".terminal-tab-rename");
          if (!input) return false;
          input.value = "Workspace A Dev";
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          return record.customLabel === "Workspace A Dev";
        })()`), true, "terminal tab names can be customized and are persisted by workspace");
        fs.writeFileSync(
          path.join(directory, "terminal-previous-ids.json"),
          JSON.stringify(await run("[...editor.terminalPanel.sessions.keys()]")),
        );
        assert.equal(await run(`editor.bottomPanelManager.workspaceKey ===
          editor.terminalPanel.currentWorkspaceKey &&
          editor.fileExplorer.rootPath === ${JSON.stringify(canonicalTerminalWorkspaceA)} &&
          editor.bottomPanelManager.getPanelState().visible === true`), true,
        "workspace A is active and its Bottom Panel is visible before persisting");
        assert.equal(await run("editor.fileExplorer.closeProject()"), true, "the terminal smoke test returns to No Workspace without reassigning its live PTY");
        traceStep("terminal close, switch, and persistence checks passed");
        dialog.showMessageBox = async () => ({ response: 1 });
        traceStep("write phase complete; requesting clean quit");
        // The remaining long-running PTY is intentionally left for the window-close
        // lifecycle assertion below; closing the renderer must reap it.
      }
      if (phase === "reload") {
        assert.equal(
          await run('SETTINGS_GET("ui.settingsCategory")'),
          "Agent",
          "Agent Settings category persists across renderer restart",
        );
        await waitForCondition(
          async () => (await run(`typeof AgentSidebar !== "undefined" &&
            editor.agentSidebar instanceof AgentSidebar &&
            editor.agentSidebar.isOpen &&
            editor.sidebarManager.rightActiveMenu === editor.agentSidebar &&
            editor.agentSidebar.sessionListView?.root?.isConnected &&
            !editor.agentSidebar.sessionListView.root.hidden &&
            editor.agentSidebar.navigationView === "list" &&
            editor.agentSidebar.messagesScroller === null`)) === true,
          {
            timeout: 10000,
            description: "restored Agent sidebar to finish lazy initialization",
          },
        );
        assert.equal(await run('typeof window.NCE_TERMINAL_RUNTIME === "undefined"'), true,
          "renderer startup does not load terminal UI eagerly");
        assert.equal(nce.window.terminalManager.sessions.size, 0,
          "cold startup does not create restored PTYs before opening their workspace");
        dialog.showMessageBox = async () => ({ response: 1 });
        const terminalWorkspaceA = path.join(directory, "terminal-workspace-a");
        const canonicalTerminalWorkspaceA = await fs.promises.realpath(terminalWorkspaceA);
        const previousTerminalIds = JSON.parse(fs.readFileSync(
          path.join(directory, "terminal-previous-ids.json"), "utf8",
        ));
        assert.equal(await selectWorkspace(terminalWorkspaceA), true,
          "workspace switching restores terminal metadata from disk");
        await waitForCondition(
          async () => (await run(`editor.terminalPanel?.sessions?.size === 2 &&
            [...editor.terminalPanel.sessions.values()].every(record => Boolean(record.id))`)) === true,
          { timeout: 15000, description: "new PTYs lazily restore the persisted workspace tabs" },
        );
        const restoredTerminals = await run(`(() => {
          const records = [...editor.terminalPanel.sessions.values()];
          return records.map(record => ({
            id: record.id,
            customLabel: record.customLabel,
            cwd: record.cwd,
            text: Array.from({ length: record.terminal.buffer.active.length }, (_, index) =>
              record.terminal.buffer.active.getLine(index)?.translateToString(true) || "",
            ).join("\\n"),
          }));
        })()`);
        assert.equal(restoredTerminals.length, 2);
        assert.equal(restoredTerminals.some(record => previousTerminalIds.includes(record.id)), false,
          "restart creates fresh PTY identifiers");
        assert.equal(restoredTerminals.some(record => record.customLabel === "Workspace A Dev"), true,
          "custom terminal names survive restart");
        assert.equal(restoredTerminals.every(record => record.cwd === canonicalTerminalWorkspaceA), true);
        assert.equal(restoredTerminals.some(record =>
          /NCE_PTY_FIRST|NCE_PTY_SECOND|NCE_LONG_PROCESS_READY|NCE_HIDDEN_WORKSPACE_OUTPUT/.test(record.text),
        ), false, "restart does not replay old commands or terminal output");
        assert.equal(await run("editor.fileExplorer.closeProject()"), true,
          "the terminal restore phase returns to No Workspace for the remaining smoke phases");
        traceStep("terminal restart and restore checks passed");
      }
      fs.writeFileSync(path.join(directory, `${phase}.ok`), "ok");
      if (phase === "write") {
        const terminalManager = nce.window.terminalManager;
        const prepareForQuit = nce.window.prepareForApplicationQuit.bind(nce.window);
        nce.window.prepareForApplicationQuit = async () => {
          const result = await prepareForQuit();
          traceStep(`application quit preparation resolved: ${result} (${nce.window.quitState})`);
          return result;
        };
        const commitPreparedClose = nce.window.commitPreparedClose.bind(nce.window);
        nce.window.commitPreparedClose = async () => {
          const result = await commitPreparedClose();
          traceStep(`application window close commit resolved: ${result} (${nce.window.quitState})`);
          return result;
        };
        win.once("closed", () => {
          traceStep("native BrowserWindow closed");
          if (terminalManager.sessions.size !== 0) {
            console.error("Terminal PTYs were left alive after the BrowserWindow closed");
            app.exit(1);
          }
        });
      }
      if (phase === "crash") {
        const crashedWindow = nce.window;
        win.webContents.once("render-process-gone", () => {
          void (async () => {
            await crashedWindow.waitForDisposal();
            await nce.requestQuitAll();
          })();
        });
        win.webContents.forcefullyCrashRenderer();
      } else {
        void nce.requestQuitAll().then(
          (result) => {
            traceStep(`requestQuitAll resolved: ${result} (${activeWindow.quitState})`);
            if (!result) app.exit(1);
          },
          (error) => console.error("requestQuitAll failed", error),
        );
      }
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  }, 20);
});
app.on("will-quit", () => clearTimeout(timer));
