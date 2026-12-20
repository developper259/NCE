const FOLDING_RESCAN_DELAY_MS = 250;
const FOLDING_LSP_DEBOUNCE_MS = 500;

function foldingText(line) {
  return typeof line === "string" ? line : line?.getText?.() || "";
}

function foldingIndentColumns(text, tabWidth) {
  let column = 0;
  for (const character of text) {
    if (character === " ") column += 1;
    else if (character === "\t") column += tabWidth - column % tabWidth;
    else break;
  }
  return column;
}

function normalizeFoldingRanges(input, lineCount, sourceLines = null) {
  if (!Array.isArray(input) || !Number.isSafeInteger(lineCount) || lineCount < 0)
    return [];
  const unique = new Map();
  for (const item of input.slice(0, 100000)) {
    const start = Number.isSafeInteger(item?.start) ? item.start : item?.startLine;
    let end = Number.isSafeInteger(item?.endExclusive)
      ? item.endExclusive
      : Number.isSafeInteger(item?.endLine) ? item.endLine + 1 : null;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end > lineCount || end - start < 2) continue;
    if (Array.isArray(sourceLines)) {
      while (end > start + 1 && foldingText(sourceLines[end - 1]).trim() === "")
        end -= 1;
      if (end - start < 2) continue;
    }
    unique.set(start + ":" + end, { start, endExclusive: end });
  }
  const sorted = [...unique.values()].sort((a, b) =>
    a.start - b.start || b.endExclusive - a.endExclusive);
  const accepted = [];
  const parents = [];
  for (const range of sorted) {
    if (accepted.at(-1)?.start === range.start) continue;
    while (parents.length && range.start >= parents[parents.length - 1].endExclusive)
      parents.pop();
    if (parents.length && range.endExclusive > parents[parents.length - 1].endExclusive)
      continue;
    accepted.push(range);
    parents.push(range);
  }
  return accepted;
}

/** Conservative local folding detection for files without an LSP provider. */
function detectLocalFoldingRanges(sourceLines, language, tabWidth = 2) {
  const lines = Array.isArray(sourceLines) ? sourceLines.map(foldingText) : [];
  const ranges = [];
  const lang = String(language || "plaintext").toLowerCase();
  const python = ["python", "py", "python3"].includes(lang);
  const braceLanguages = new Set([
    "javascript", "javascriptreact", "typescript", "typescriptreact",
    "json", "jsonc", "css", "scss", "less", "java", "kotlin", "swift",
    "c", "cpp", "csharp", "go", "rust", "php", "dart", "objective-c",
  ]);
  const htmlLanguages = new Set(["html", "xml", "xhtml"]);
  const slashSlashLanguages = new Set([
    "javascript", "javascriptreact", "typescript", "typescriptreact", "jsonc",
    "java", "kotlin", "swift", "c", "cpp", "csharp", "go", "rust", "php",
    "dart", "objective-c",
  ]);

  const regions = [];
  for (let row = 0; row < lines.length; row += 1) {
    const marker = lines[row].trim().match(/^(?:\/\/|#|<!--)\s*(region|endregion)\b/i);
    if (!marker) continue;
    if (marker[1].toLowerCase() === "region") regions.push(row);
    else if (regions.length) {
      const start = regions.pop();
      if (row - start > 1) ranges.push({ start, endExclusive: row + 1 });
    }
  }

  if (python) {
    let tripleQuote = null;
    const codeRows = [];
    for (let row = 0; row < lines.length; row += 1) {
      const text = lines[row];
      let code = "";
      let quote = tripleQuote;
      const beginsString = !quote && /^\s*[rubfRUBF]{0,2}(?:"|'|`)/.test(text);
      let index = 0;
      while (index < text.length) {
        if (quote) {
          const close = text.indexOf(quote, index);
          if (close < 0) { index = text.length; break; }
          index = close + quote.length;
          quote = null;
          continue;
        }
        const character = text[index];
        if (character === "#") break;
        if (character === "\"" || character === "'") {
          if (text.slice(index, index + 3) === character.repeat(3)) {
            quote = character.repeat(3);
            index += 3;
          } else {
            const delimiter = character;
            index += 1;
            while (index < text.length) {
              if (text[index] === "\\") { index += 2; continue; }
              if (text[index++] === delimiter) break;
            }
          }
          continue;
        }
        code += character;
        index += 1;
      }
      tripleQuote = quote;
      if (code.trim() || beginsString) codeRows.push({
        row,
        indent: foldingIndentColumns(text, Math.max(1, tabWidth)),
        code: code.trimEnd(),
      });
    }
    for (let position = 0; position < codeRows.length; position += 1) {
      const header = codeRows[position];
      if (!/:\s*$/.test(header.code)) continue;
      const next = codeRows[position + 1];
      if (!next || next.indent <= header.indent) continue;
      let endExclusive = lines.length;
      for (let index = position + 1; index < codeRows.length; index += 1) {
        if (codeRows[index].indent <= header.indent) {
          endExclusive = codeRows[index].row;
          break;
        }
      }
      if (endExclusive - header.row > 1)
        ranges.push({ start: header.row, endExclusive });
    }
  }
  if (braceLanguages.has(lang) || python || htmlLanguages.has(lang)) {
    const pairs = { "{": "}", "[": "]", "(": ")" };
    const closers = new Set(Object.values(pairs));
    const stack = [];
    let blockComment = false;
    let blockCommentStart = -1;
    let htmlComment = false;
    let htmlCommentStart = -1;
    let multilineQuote = null;
    let rawStringEnd = null;
    for (let row = 0; row < lines.length; row += 1) {
      const text = lines[row];
      let quote = multilineQuote;
      let escaped = false;
      let firstColumn = 0;
      if (rawStringEnd) {
        const close = text.indexOf(rawStringEnd);
        if (close < 0) continue;
        firstColumn = close + rawStringEnd.length;
        rawStringEnd = null;
      }
      for (let column = firstColumn; column < text.length; column += 1) {
        const character = text[column];
        const next = text[column + 1];
        const nextThree = text.slice(column, column + 3);
        if (htmlComment) {
          if (text.slice(column, column + 3) === "-->") {
            htmlComment = false;
            if (row > htmlCommentStart)
              ranges.push({ start: htmlCommentStart, endExclusive: row + 1 });
            htmlCommentStart = -1;
            column += 2;
          }
          continue;
        }
        if (blockComment) {
          if (character === "*" && next === "/") {
            blockComment = false;
            if (row > blockCommentStart)
              ranges.push({ start: blockCommentStart, endExclusive: row + 1 });
            blockCommentStart = -1;
            column += 1;
          }
          continue;
        }
        if (quote) {
          if (escaped) { escaped = false; continue; }
          if (character === "\\") { escaped = true; continue; }
          if (quote.length === 3 && nextThree === quote) {
            quote = null;
            column += 2;
          } else if (quote.length === 1 && character === quote) quote = null;
          continue;
        }
        if (slashSlashLanguages.has(lang) && character === "/" && next === "/") break;
        if (character === "/" && next === "*") {
          blockComment = true;
          blockCommentStart = row;
          column += 1;
          continue;
        }
        if (character === "<" && text.slice(column, column + 4) === "<!--") {
          htmlComment = true;
          htmlCommentStart = row;
          column += 3;
          continue;
        }
        if (python && character === "#") break;
        if ((lang === "cpp" || lang === "c++" || lang === "cxx") && character === "R") {
          const rawStart = /^R"([^ ()\\\t]{0,16})\(/.exec(text.slice(column));
          if (rawStart) {
            const end = ")" + rawStart[1] + '"';
            const contentStart = column + rawStart[0].length;
            const close = text.indexOf(end, contentStart);
            if (close < 0) {
              rawStringEnd = end;
              break;
            }
            column = close + end.length - 1;
            continue;
          }
        }
        if (lang === "rust" && (character === "r" || character === "b")) {
          const rawStart = /^(?:br|r)(#{0,255})"/.exec(text.slice(column));
          if (rawStart) {
            const end = '"' + rawStart[1];
            const contentStart = column + rawStart[0].length;
            const close = text.indexOf(end, contentStart);
            if (close < 0) {
              rawStringEnd = end;
              break;
            }
            column = close + end.length - 1;
            continue;
          }
        }
        if (character === "\"" || character === "'" || character.charCodeAt(0) === 96) {
          quote = text.slice(column, column + 3) === character.repeat(3)
            ? character.repeat(3)
            : character;
          if (quote.length === 3) column += 2;
          continue;
        }
        if (!htmlLanguages.has(lang) && pairs[character]) {
          stack.push({ character, row });
          continue;
        }
        if (!htmlLanguages.has(lang) && closers.has(character) &&
            pairs[stack[stack.length - 1]?.character] === character) {
          const open = stack.pop();
          if (open.row !== row)
            ranges.push({ start: open.row, endExclusive: row + 1 });
        }
      }
      multilineQuote = quote && (quote.length === 3 || quote === "`") ? quote : null;
    }
  }
  return normalizeFoldingRanges(ranges, lines.length, lines);
}

class FoldingController {
  constructor(editor) {
    this.editor = editor;
    this.timers = new Map();
    this.lspTimers = new Map();
    this.lspRequests = new Map();
    this.pendingLspRefresh = new Set();
    this.requestVersions = new Map();
    this.lspCapabilitySignature = null;
    this.onGutterClick = (event) => this.handleGutterClick(event);
    this.onOutputClick = (event) => this.handleOutputClick(event);
    editor.lineNumberOutput?.addEventListener?.("click", this.onGutterClick);
    editor.output?.addEventListener?.("click", this.onOutputClick);
  }

  isEnabled() {
    return typeof SETTINGS_GET !== "function" || SETTINGS_GET("editor.folding") !== false;
  }

  isAvailable(file = this.editor.tabManager?.activeFile) {
    return Boolean(file && file.type === TAB_TYPES.FILE && file.isDiffView !== true &&
      !file.diffRows?.length && this.isEnabled());
  }

  getState(file = this.editor.tabManager?.activeFile) {
    if (!file) return null;
    return file._foldingState ||= {
      language: file.language || "plaintext",
      ranges: [],
      source: "local",
      version: 0,
      visibleFolds: null,
      viewportAnchorDocumentIndex: null,
    };
  }

  getDocumentIdentity(file) {
    return file?.path + "\n" + (file?.language || "plaintext");
  }

  getRanges(file = this.editor.tabManager?.activeFile) {
    return this.getState(file)?.ranges || [];
  }

  getRangeStartingAt(documentIndex, file = this.editor.tabManager?.activeFile) {
    const ranges = this.getRanges(file);
    let low = 0;
    let high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges[middle].start < documentIndex) low = middle + 1;
      else high = middle;
    }
    return ranges[low]?.start === documentIndex ? ranges[low] : null;
  }

  getRangeAt(documentIndex, file = this.editor.tabManager?.activeFile) {
    let best = null;
    for (const range of this.getRanges(file)) {
      if (range.start > documentIndex) break;
      if (documentIndex < range.endExclusive &&
          (!best || range.endExclusive - range.start < best.endExclusive - best.start))
        best = range;
    }
    return best;
  }

  getVisibleFolds(file = this.editor.tabManager?.activeFile) {
    const state = this.getState(file);
    if (!state) return [];
    if (!this.isAvailable(file)) {
      state.hiddenLineCount = 0;
      return [];
    }
    if (state.visibleFolds) return state.visibleFolds;
    const folds = [];
    const parents = [];
    let collapsedParents = 0;
    let hiddenBefore = 0;
    for (const range of state.ranges) {
      while (parents.length && range.start >= parents[parents.length - 1].endExclusive) {
        if (parents.pop().collapsed) collapsedParents -= 1;
      }
      if (range.collapsed && collapsedParents === 0) {
        const hiddenCount = range.endExclusive - range.start - 1;
        folds.push({
          range,
          start: range.start,
          endExclusive: range.endExclusive,
          hiddenCount,
          hiddenBefore,
          headerDisplayIndex: range.start - hiddenBefore,
        });
        hiddenBefore += hiddenCount;
      }
      parents.push(range);
      if (range.collapsed) collapsedParents += 1;
    }
    state.visibleFolds = folds;
    state.hiddenLineCount = hiddenBefore;
    return folds;
  }

  getVisibleLineCount(file = this.editor.tabManager?.activeFile) {
    const folds = this.getVisibleFolds(file);
    const hidden = this.getState(file)?.hiddenLineCount ??
      folds.reduce((count, fold) => count + fold.hiddenCount, 0);
    return Math.max(0, (file?.lines?.length || 0) - hidden);
  }

  getDisplayIndexForDocument(documentIndex, file = this.editor.tabManager?.activeFile) {
    if (!Number.isSafeInteger(documentIndex) || documentIndex < 0 ||
        documentIndex >= (file?.lines?.length || 0)) return null;
    const folds = this.getVisibleFolds(file);
    if (!folds.length) return documentIndex;
    let low = 0;
    let high = folds.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (folds[middle].start < documentIndex) low = middle + 1;
      else high = middle;
    }
    const prior = folds[low - 1];
    if (prior && documentIndex < prior.endExclusive) return null;
    const hidden = prior ? prior.hiddenBefore + prior.hiddenCount : 0;
    return documentIndex - hidden;
  }

  getDocumentIndexForDisplay(displayIndex, file = this.editor.tabManager?.activeFile) {
    if (!Number.isSafeInteger(displayIndex) || displayIndex < 0 ||
        displayIndex >= this.getVisibleLineCount(file)) return null;
    const folds = this.getVisibleFolds(file);
    if (!folds.length) return displayIndex;
    let low = 0;
    let high = folds.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (folds[middle].headerDisplayIndex < displayIndex) low = middle + 1;
      else high = middle;
    }
    const prior = folds[low - 1];
    const hidden = prior ? prior.hiddenBefore + prior.hiddenCount : 0;
    return displayIndex + hidden;
  }

  captureViewportAnchor(file = this.editor.tabManager?.activeFile) {
    const state = this.getState(file);
    const lineController = this.editor.lineController;
    const documentIndex = this.isAvailable(file)
      ? lineController?.getDisplayRow?.(lineController.startIndex || 0)?.documentIndex
      : null;
    if (Number.isSafeInteger(documentIndex)) {
      if (state) state.viewportAnchorDocumentIndex = documentIndex;
      return documentIndex;
    }
    const saved = state?.viewportAnchorDocumentIndex;
    return Number.isSafeInteger(saved) ? saved : 0;
  }

  rememberViewportAnchor(documentIndex, file = this.editor.tabManager?.activeFile) {
    if (!Number.isSafeInteger(documentIndex) || !this.isAvailable(file)) return;
    const state = file?._foldingState;
    if (state) state.viewportAnchorDocumentIndex = documentIndex;
  }

  findContainingCollapsedFold(documentIndex, file = this.editor.tabManager?.activeFile) {
    let best = null;
    for (const fold of this.getVisibleFolds(file)) {
      if (documentIndex > fold.start && documentIndex < fold.endExclusive &&
          (!best || fold.endExclusive - fold.start < best.endExclusive - best.start))
        best = fold.range;
    }
    return best;
  }

  normalizeForFile(input, file, previous = []) {
    const ranges = normalizeFoldingRanges(input, file.lines.length, file.lines);
    const old = new Map();
    for (const range of previous) {
      if (!range.startNode || !range.endNode) continue;
      let ends = old.get(range.startNode);
      if (!ends) old.set(range.startNode, ends = new Map());
      ends.set(range.endNode, range.collapsed === true);
    }
    for (const range of ranges) {
      range.startNode = file.lines[range.start] || null;
      range.endNode = file.lines[range.endExclusive - 1] || null;
      range.collapsed = old.get(range.startNode)?.get(range.endNode) || false;
    }
    return ranges;
  }

  setRanges(file, input, source = "local") {
    const state = this.getState(file);
    if (!state || !this.isAvailable(file) || !Array.isArray(file?.lines)) return false;
    const anchorDocumentIndex = file === this.editor.tabManager?.activeFile
      ? this.captureViewportAnchor(file)
      : null;
    const beforeCount = file === this.editor.tabManager?.activeFile
      ? this.getVisibleLineCount(file)
      : null;
    const previous = state.ranges;
    state.ranges = this.normalizeForFile(input, file, previous);
    state.source = source;
    state.language = file.language || "plaintext";
    if (source !== "lsp") {
      state.sourceEditVersion = null;
      state.sourceDocumentIdentity = null;
    }
    state.version += 1;
    state.visibleFolds = null;
    const changed = beforeCount !== null && beforeCount !== this.getVisibleLineCount(file);
    const mappingChanged = changed || previous.length !== state.ranges.length ||
      previous.some((range, index) => {
        const next = state.ranges[index];
        return !next || range.start !== next.start ||
          range.endExclusive !== next.endExclusive || range.collapsed !== next.collapsed;
      });
    if (mappingChanged && file === this.editor.tabManager?.activeFile)
      this.refreshActiveFile(file, anchorDocumentIndex);
    return true;
  }

  refreshForFile(file, { requestLsp = true, debounceLsp = false } = {}) {
    if (!file || file.type !== TAB_TYPES.FILE || !this.isReadyForFolding(file)) return false;
    const state = this.getState(file);
    if (!state) return false;
    if (file.isDiffView || file.diffRows?.length) return true;
    if (!this.isEnabled()) {
      this.unfoldAll(file, { refresh: file === this.editor.tabManager?.activeFile });
      state.ranges = [];
      state.visibleFolds = null;
      return true;
    }
    const identity = this.getDocumentIdentity(file);
    const lspRangesCurrent = state.source === "lsp" &&
      state.sourceEditVersion === (file.editVersion || 0) &&
      state.sourceDocumentIdentity === identity;
    if (!lspRangesCurrent)
      this.setRanges(file, this.getLocalRanges(file), "local");
    if (requestLsp && file.path && !file.isDiffView && !file.largeFileMode) {
      if (debounceLsp) this.scheduleLspRanges(file);
      else this.requestLspRanges(file);
    }
    return true;
  }

  getLocalRanges(file) {
    return detectLocalFoldingRanges(
      file?.lines || [],
      file?.language,
      Number(typeof SETTINGS_GET === "function" ? SETTINGS_GET("editor.tabWidth") : 2) || 2,
    );
  }

  isReadyForFolding(file) {
    if (!file || file.type !== TAB_TYPES.FILE || file.isLoaded !== true || file.loadError ||
        !Array.isArray(file.lines)) return false;
    const manager = this.editor.tabManager;
    if (typeof manager?.getFileByID === "function" &&
        manager.getFileByID(file.id) !== file) return false;
    const loading = file.loadingState;
    if (!loading) return true;
    if (loading.status !== "loaded") return false;
    const expectedLineCount = Number.isSafeInteger(loading.expectedTotalLines)
      ? loading.expectedTotalLines
      : file.lines.length;
    return loading.loadedLineCount === expectedLineCount &&
      expectedLineCount === file.lines.length;
  }

  onFileOpened(file) {
    if (!this.isReadyForFolding(file)) return false;
    const state = this.getState(file);
    const contentToken = [
      file.contentGeneration || 0,
      this.getDocumentIdentity(file),
      file.editVersion || 0,
      file.lines.length,
    ].join(":");
    if (state.openedContentToken === contentToken) return true;
    const refreshed = this.refreshForFile(file);
    if (refreshed) state.openedContentToken = contentToken;
    return refreshed;
  }

  onLanguageChanged(file) {
    if (file?._foldingState) {
      file._foldingState.ranges = [];
      file._foldingState.visibleFolds = null;
      file._foldingState.language = file.language || "plaintext";
      file._foldingState.lastLspRequestVersion = null;
    }
    return this.refreshForFile(file);
  }

  onLspStatusChanged(status, file = this.editor.tabManager?.activeFile) {
    const providers = Array.isArray(status?.sessions)
      ? status.sessions
        .filter((session) => session?.capabilities?.foldingRange === true)
        .map((session) => [
          session.serverId,
          session.root,
          session.state,
        ])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0])) ||
          String(left[1]).localeCompare(String(right[1])))
      : [];
    const signature = JSON.stringify(providers);
    const previousSignature = this.lspCapabilitySignature;
    const changed = this.lspCapabilitySignature !== signature;
    this.lspCapabilitySignature = signature;
    if (changed && (previousSignature !== null || providers.length > 0) &&
        file?.path && this.isAvailable(file))
      this.scheduleLspRanges(file, { force: true });
  }

  requestLspRanges(file, { force = false } = {}) {
    if (typeof this.editor.lspController?.requestFoldingRanges !== "function") return;
    const state = this.getState(file);
    const version = file.editVersion || 0;
    const identity = this.getDocumentIdentity(file);
    const activeRequest = this.lspRequests.get(file.id);
    if (activeRequest) {
      if (activeRequest.version !== version || force) {
        this.pendingLspRefresh.add(file.id);
        if (force) state.lastLspRequestVersion = null;
      }
      return;
    }
    if (!force && state.lastLspRequestVersion === version &&
        state.lastLspRequestIdentity === identity &&
        state.lastLspCapabilitySignature === this.lspCapabilitySignature) return;
    state.lastLspRequestVersion = version;
    state.lastLspRequestIdentity = identity;
    state.lastLspCapabilitySignature = this.lspCapabilitySignature;
    const requestId = (this.requestVersions.get(file.id) || 0) + 1;
    this.requestVersions.set(file.id, requestId);
    const request = Promise.resolve()
      .then(() => this.editor.lspController.requestFoldingRanges(file))
      .then((result) => {
        const isCurrent = this.requestVersions.get(file.id) === requestId &&
          file.editVersion === version &&
          file === this.editor.tabManager?.getFileByID?.(file.id) &&
          this.isAvailable(file) && !file.isDiffView && !file.diffRows?.length;
        if (!isCurrent) return;
        if (Array.isArray(result?.ranges)) {
          this.setRanges(file, result.ranges, "lsp");
          const currentState = this.getState(file);
          currentState.sourceEditVersion = version;
          currentState.sourceDocumentIdentity = identity;
        } else if (this.getState(file)?.source === "lsp") {
          this.setRanges(file, this.getLocalRanges(file), "local");
        }
      })
      .catch(() => {
        const isCurrent = this.requestVersions.get(file.id) === requestId &&
          file.editVersion === version &&
          file === this.editor.tabManager?.getFileByID?.(file.id) &&
          this.isAvailable(file) && !file.isDiffView && !file.diffRows?.length;
        if (isCurrent && this.getState(file)?.source === "lsp")
          this.setRanges(file, this.getLocalRanges(file), "local");
      })
      .finally(() => {
        if (this.lspRequests.get(file.id)?.promise !== request) return;
        this.lspRequests.delete(file.id);
        if (!this.pendingLspRefresh.delete(file.id) ||
            file !== this.editor.tabManager?.getFileByID?.(file.id)) return;
        this.requestLspRanges(file);
      });
    this.lspRequests.set(file.id, { promise: request, version });
  }

  scheduleLspRanges(file, { force = false } = {}) {
    const previous = this.lspTimers.get(file.id);
    if (previous != null) clearTimeout(previous);
    this.lspTimers.set(file.id, setTimeout(() => {
      this.lspTimers.delete(file.id);
      if (file === this.editor.tabManager?.getFileByID?.(file.id))
        this.requestLspRanges(file, { force });
    }, FOLDING_LSP_DEBOUNCE_MS));
  }

  scheduleRecompute(file, payload = null) {
    if (!file || file.type !== TAB_TYPES.FILE) return;
    this.adjustRangesAfterEdit(file, payload);
    const prior = this.timers.get(file.id);
    if (prior != null) clearTimeout(prior);
    this.timers.set(file.id, setTimeout(() => {
      this.timers.delete(file.id);
      if (file !== this.editor.tabManager?.getFileByID?.(file.id)) return;
      this.refreshForFile(file, { debounceLsp: true });
    }, FOLDING_RESCAN_DELAY_MS));
  }

  adjustRangesAfterEdit(file, payload) {
    const state = this.getState(file);
    if (!state?.ranges.length) return;
    let anchorDocumentIndex = state.viewportAnchorDocumentIndex;
    const updates = Array.isArray(payload?.nshUpdates)
      ? [...payload.nshUpdates]
      : payload?.nshUpdate ? [payload.nshUpdate] : [];
    if (!updates.length) {
      for (const range of state.ranges) range.collapsed = false;
      state.visibleFolds = null;
      if (file.lines.length && Number.isSafeInteger(anchorDocumentIndex))
        state.viewportAnchorDocumentIndex = Math.min(anchorDocumentIndex, file.lines.length - 1);
      if (file === this.editor.tabManager?.activeFile)
        this.refreshActiveFile(file, state.viewportAnchorDocumentIndex);
      return;
    }
    updates.sort((left, right) => (right?.startLine || 0) - (left?.startLine || 0));
    let changed = false;
    for (const update of updates) {
      const start = Number.isSafeInteger(update?.startLine) ? update.startLine : -1;
      const deleted = Number.isSafeInteger(update?.deletedLines) ? update.deletedLines : 0;
      const inserted = Array.isArray(update?.insertedLines) ? update.insertedLines.length : 0;
      if (start < 0) continue;
      const oldEnd = start + deleted;
      const delta = inserted - deleted;
      if (Number.isSafeInteger(anchorDocumentIndex)) {
        if (oldEnd <= anchorDocumentIndex || (deleted === 0 && start <= anchorDocumentIndex))
          anchorDocumentIndex += delta;
        else if (start <= anchorDocumentIndex && anchorDocumentIndex < oldEnd)
          anchorDocumentIndex = start;
      }
      for (const range of state.ranges) {
        if (oldEnd <= range.start || (deleted === 0 && start <= range.start)) {
          range.start += delta;
          range.endExclusive += delta;
          changed = true;
          continue;
        }
        if (start >= range.endExclusive) continue;
        const touchesBoundary =
          (start <= range.start && oldEnd > range.start) ||
          (start <= range.endExclusive - 1 && oldEnd > range.endExclusive - 1);
        if (touchesBoundary) range.collapsed = false;
        range.endExclusive += delta;
        changed = true;
      }
    }
    state.ranges = state.ranges.filter((range) =>
      range.start >= 0 && range.endExclusive <= file.lines.length &&
      range.endExclusive - range.start >= 2);
    for (const range of state.ranges) {
      range.startNode = file.lines[range.start] || null;
      range.endNode = file.lines[range.endExclusive - 1] || null;
    }
    if (Number.isSafeInteger(anchorDocumentIndex) && file.lines.length)
      state.viewportAnchorDocumentIndex = Math.max(0, Math.min(anchorDocumentIndex, file.lines.length - 1));
    state.visibleFolds = null;
    if (changed && file === this.editor.tabManager?.activeFile)
      this.refreshActiveFile(file, state.viewportAnchorDocumentIndex);
  }

  getSelectionProtection(file, range, foldAll = false) {
    const hidden = (row) => row > range.start && row < range.endExclusive;
    const selections = this.editor.multiCursorController?.getSelections?.(file) || [];
    if (selections.length > 1) {
      for (const selection of selections) {
        if (hidden(selection.active.row - 1) || hidden(selection.anchor.row - 1)) return true;
      }
    }
    const selection = this.editor.selectController?.getLogicalSelection?.();
    if (selection) {
      if (hidden(selection.startRow - 1) || hidden(selection.endRow - 1)) return true;
      if (foldAll && selection.startRow - 1 < range.endExclusive &&
          selection.endRow - 1 > range.start) return true;
    }
    return Boolean(foldAll && selections.length <= 1 && hidden(file.row - 1));
  }

  foldRange(range, { foldAll = false, refresh = true } = {}) {
    const file = this.editor.tabManager?.activeFile;
    if (!this.isAvailable(file) || !range || range.collapsed) return false;
    if (this.getSelectionProtection(file, range, foldAll)) return false;
    const anchorDocumentIndex = refresh ? this.captureViewportAnchor(file) : null;
    const cursorLine = (file.row || 1) - 1;
    const cursorHidden = cursorLine > range.start && cursorLine < range.endExclusive;
    const selections = this.editor.multiCursorController?.getSelections?.(file) || [];
    if (cursorHidden && !this.editor.selectController?.hasActiveSelection?.() &&
        selections.length <= 1) {
      this.editor.cursorController.setCursorPosition(range.start + 1, 0, {
        emitEvent: false,
        focus: false,
        revealFolded: false,
      });
    }
    range.collapsed = true;
    const state = this.getState(file);
    state.visibleFolds = null;
    state.version += 1;
    if (refresh) this.refreshActiveFile(file, anchorDocumentIndex);
    return true;
  }

  unfoldRange(range, { refresh = true } = {}) {
    if (!range?.collapsed) return false;
    const file = this.editor.tabManager?.activeFile;
    const anchorDocumentIndex = this.captureViewportAnchor(file);
    range.collapsed = false;
    const state = this.getState(file);
    if (state) { state.visibleFolds = null; state.version += 1; }
    if (refresh) this.refreshActiveFile(file, anchorDocumentIndex);
    return true;
  }

  foldAtCursor() {
    const file = this.editor.tabManager?.activeFile;
    if (!this.isAvailable(file)) return false;
    const row = Math.max(0, (file.row || 1) - 1);
    return this.foldRange(this.getRangeStartingAt(row, file) || this.getRangeAt(row, file));
  }

  unfoldAtCursor() {
    const file = this.editor.tabManager?.activeFile;
    if (!this.isAvailable(file)) return false;
    const row = Math.max(0, (file.row || 1) - 1);
    return this.unfoldRange(this.getRangeStartingAt(row, file) || this.getRangeAt(row, file));
  }

  toggleAtCursor() {
    const file = this.editor.tabManager?.activeFile;
    if (!this.isAvailable(file)) return false;
    const row = Math.max(0, (file.row || 1) - 1);
    const range = this.getRangeStartingAt(row, file) || this.getRangeAt(row, file);
    return range?.collapsed ? this.unfoldRange(range) : this.foldRange(range);
  }

  foldAll() {
    const file = this.editor.tabManager?.activeFile;
    if (!this.isAvailable(file)) return false;
    const anchorDocumentIndex = this.captureViewportAnchor(file);
    let changed = false;
    for (const range of this.getRanges(file))
      changed = this.foldRange(range, { foldAll: true, refresh: false }) || changed;
    if (changed) {
      this.getState(file).visibleFolds = null;
      this.refreshActiveFile(file, anchorDocumentIndex);
    }
    return changed;
  }

  unfoldAll(file = this.editor.tabManager?.activeFile, { refresh = true } = {}) {
    const state = this.getState(file);
    if (!state) return false;
    const anchorDocumentIndex = file === this.editor.tabManager?.activeFile
      ? this.captureViewportAnchor(file)
      : null;
    let changed = false;
    for (const range of state.ranges) {
      if (range.collapsed) { range.collapsed = false; changed = true; }
    }
    state.visibleFolds = null;
    if (changed && refresh && file === this.editor.tabManager?.activeFile)
      this.refreshActiveFile(file, anchorDocumentIndex);
    return changed;
  }

  revealDocumentLine(documentIndex, file = this.editor.tabManager?.activeFile) {
    if (!this.isAvailable(file)) return false;
    const anchorDocumentIndex = this.captureViewportAnchor(file);
    let changed = false;
    for (const range of this.getRanges(file)) {
      if (range.collapsed && documentIndex > range.start &&
          documentIndex < range.endExclusive) {
        range.collapsed = false;
        changed = true;
      }
    }
    if (!changed) return false;
    this.getState(file).visibleFolds = null;
    if (file === this.editor.tabManager?.activeFile)
      this.refreshActiveFile(file, anchorDocumentIndex);
    return true;
  }

  setEnabled(enabled) {
    const manager = this.editor.tabManager;
    const files = manager?.files || [manager?.activeFile].filter(Boolean);
    const file = manager?.activeFile;
    if (!enabled) {
      for (const openFile of files) {
        if (!openFile?.isDiffView && !openFile?.diffRows?.length)
          this.unfoldAll(openFile, { refresh: false });
      }
    }
    if (enabled && file) {
      this.getState(file).lastLspRequestVersion = null;
      this.refreshForFile(file);
    }
    else if (file && !file.isDiffView && !file.diffRows?.length)
      this.refreshActiveFile(file);
  }

  refreshActiveFile(file = this.editor.tabManager?.activeFile, anchorDocumentIndex = null) {
    if (!file || file !== this.editor.tabManager?.activeFile) return;
    const lineController = this.editor.lineController;
    if (!lineController) return;
    if (file.isDiffView || file.diffRows?.length) {
      lineController.refresh(true);
      return;
    }
    const state = this.getState(file);
    const anchor = Number.isSafeInteger(anchorDocumentIndex)
      ? anchorDocumentIndex
      : Number.isSafeInteger(state?.viewportAnchorDocumentIndex)
        ? state.viewportAnchorDocumentIndex
        : lineController.getDisplayRow?.(lineController.startIndex || 0)?.documentIndex ?? 0;
    const offsetY = lineController.offsetY || 0;
    const mapped = this.getDisplayIndexForDocument(anchor, file);
    const containing = this.findContainingCollapsedFold(anchor, file);
    const fallback = containing
      ? this.getDisplayIndexForDocument(containing.start, file)
      : 0;
    const visibleAnchor = Number.isInteger(mapped)
      ? anchor
      : containing?.start ?? 0;
    if (state) state.viewportAnchorDocumentIndex = visibleAnchor;
    lineController.startIndex = Math.min(
      Math.max(0, lineController.getMaxStartIndex?.() || 0),
      mapped ?? fallback ?? 0,
    );
    lineController.offsetY = offsetY;
    lineController.indentationGuides?.resetCache?.();
    lineController.refresh(true);
  }

  handleGutterClick(event) {
    const line = event.target?.closest?.(".line-el");
    if (!line) return;
    const button = event.target?.closest?.(".editor-fold-chevron") ||
      line.querySelector?.(".editor-fold-chevron");
    if (!button?.classList?.contains?.("is-foldable")) return;
    event.preventDefault();
    event.stopPropagation();
    const range = this.getRangeStartingAt(Number(button.dataset.foldLine));
    if (range) range.collapsed ? this.unfoldRange(range) : this.foldRange(range);
  }

  handleOutputClick(event) {
    const button = event.target?.closest?.(".editor-fold-indicator");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const range = this.getRangeStartingAt(Number(button.dataset.foldLine));
    if (range) this.unfoldRange(range);
  }

  closeFile(file) {
    if (file?._foldingState) file._foldingState.lastLspRequestVersion = null;
    const timer = this.timers.get(file?.id);
    if (timer != null) clearTimeout(timer);
    this.timers.delete(file?.id);
    const lspTimer = this.lspTimers.get(file?.id);
    if (lspTimer != null) clearTimeout(lspTimer);
    this.lspTimers.delete(file?.id);
    this.pendingLspRefresh.delete(file?.id);
    this.requestVersions.set(file?.id, (this.requestVersions.get(file?.id) || 0) + 1);
  }

  destroy() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.lspTimers.values()) clearTimeout(timer);
    this.lspTimers.clear();
    this.pendingLspRefresh.clear();
    this.editor.lineNumberOutput?.removeEventListener?.("click", this.onGutterClick);
    this.editor.output?.removeEventListener?.("click", this.onOutputClick);
  }
}
