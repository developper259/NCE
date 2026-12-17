const INDENTATION_GUIDE_CACHE_LIMIT = 128;

/**
 * Draws indentation guides into one canvas behind the editor text layer.
 * Indentation metrics come from each LineNode's shared TextPositionIndex so
 * tabs follow the exact same columns as hit testing and rendering.
 */
class IndentationGuideController {
  constructor(editor, canvas) {
    this.editor = editor;
    this.canvas = canvas;
    this.context = canvas?.getContext?.("2d", { alpha: true }) || null;
    this.lineInfoCache = new WeakMap();
    this.blankRuns = new Set();
    this.activeGuideBlocks = [];
    this.visibleRows = [];
    this.cacheFile = null;
    this.cacheLineCount = null;
    this.cacheDiffRows = null;
    this.cacheTabWidth = null;
  }

  getLineController() {
    return this.editor?.lineController || null;
  }

  getTabWidth() {
    const configured = Number(
      typeof SETTINGS_GET === "function" ? SETTINGS_GET("editor.tabWidth") : 2,
    );
    return Number.isInteger(configured) && configured >= 1 && configured <= 16
      ? configured
      : 2;
  }

  isEnabled() {
    return typeof SETTINGS_GET !== "function" ||
      SETTINGS_GET("editor.indentationGuides") !== false;
  }

  resetCache() {
    this.lineInfoCache = new WeakMap();
    this.blankRuns.clear();
    this.activeGuideBlocks = [];
    this.visibleRows = [];
  }

  syncCacheIdentity() {
    const lineController = this.getLineController();
    const file = this.editor?.tabManager?.activeFile || null;
    const lineCount = lineController?.getDisplayLineCount?.() ?? 0;
    const diffRows = lineController?.diffRows || null;
    const tabWidth = this.getTabWidth();
    const changed = file !== this.cacheFile || lineCount !== this.cacheLineCount ||
      diffRows !== this.cacheDiffRows || tabWidth !== this.cacheTabWidth;
    if (changed) {
      this.resetCache();
      this.cacheFile = file;
      this.cacheLineCount = lineCount;
      this.cacheDiffRows = diffRows;
      this.cacheTabWidth = tabWidth;
    }
    return changed;
  }

  getRowKey(displayIndex, displayRow, lineNode) {
    const lineController = this.getLineController();
    return lineController?.diffRows?.length
      ? displayRow
      : lineNode || displayRow;
  }

  getCachedRowInfo(displayIndex) {
    const lineController = this.getLineController();
    if (!lineController) return null;
    const diffRows = lineController.diffRows;
    const folding = this.editor?.foldingController;
    const hasCollapsedRanges = Boolean(folding?.getVisibleFolds?.().length);
    const displayRow = diffRows?.length
      ? diffRows[displayIndex]
      : hasCollapsedRanges ? lineController.getDisplayRow?.(displayIndex) : null;
    const documentIndex = Number.isInteger(displayRow?.documentIndex)
      ? displayRow.documentIndex
      : (diffRows?.length || hasCollapsedRanges ? null : displayIndex);
    const lineNode = Number.isInteger(documentIndex) && documentIndex >= 0
      ? lineController.lines[documentIndex]
      : null;
    const key = this.getRowKey(displayIndex, displayRow, lineNode);
    if (!key) return null;
    const cached = this.lineInfoCache.get(key);
    if (!cached) return null;
    const text = displayRow
      ? String(displayRow.text ?? "")
      : String(lineNode?.getText?.() ?? "");
    const textVersion = lineNode?.textVersion ?? null;
    return cached.text === text && cached.textVersion === textVersion &&
      cached.tabWidth === this.getTabWidth()
      ? cached
      : null;
  }

  getRowInfo(displayIndex) {
    const cachedInfo = this.getCachedRowInfo(displayIndex);
    if (cachedInfo) return cachedInfo;
    const lineController = this.getLineController();
    const displayRow = lineController?.getDisplayRow?.(displayIndex);
    if (!displayRow) return null;

    const text = String(displayRow.text ?? "");
    const lineNode = Number.isInteger(displayRow.documentIndex) &&
      displayRow.documentIndex >= 0
      ? lineController.lines[displayRow.documentIndex]
      : null;
    const key = this.getRowKey(displayIndex, displayRow, lineNode);
    const textVersion = lineNode?.textVersion ?? null;
    const tabWidth = this.getTabWidth();
    const cached = key && this.lineInfoCache.get(key);
    if (
      cached && cached.text === text && cached.textVersion === textVersion &&
      cached.tabWidth === tabWidth
    ) {
      return cached;
    }

    let leadingLength = 0;
    while (leadingLength < text.length &&
        (text[leadingLength] === " " || text[leadingLength] === "\t")) {
      leadingLength++;
    }

    let indentColumns = 0;
    if (
      typeof TextPositionIndex === "function" &&
      typeof TextPositionIndex.getVisualLength === "function"
    ) {
      indentColumns = TextPositionIndex.getVisualLength(
        text.slice(0, leadingLength),
        tabWidth,
      );
    } else if (lineNode?.getPositionIndex && text === lineNode.getText?.()) {
      const positionIndex = lineNode.getPositionIndex(tabWidth);
      indentColumns = positionIndex?.realToVisual?.(leadingLength) ?? leadingLength;
    } else {
      indentColumns = leadingLength;
      for (let index = 0; index < leadingLength; index++) {
        if (text[index] === "\t") indentColumns += tabWidth - 1;
      }
    }

    const info = {
      text,
      textVersion,
      tabWidth,
      leadingLength,
      indentColumns,
      blank: leadingLength === text.length,
      depth: Math.floor(indentColumns / tabWidth),
      key,
      lineNode,
      displayRow,
    };
    if (key) this.lineInfoCache.set(key, info);
    return info;
  }

  hasDocumentGap(leftDisplayIndex, rightDisplayIndex) {
    if (rightDisplayIndex !== leftDisplayIndex + 1) return false;
    const lineController = this.getLineController();
    if (!lineController || lineController.diffRows?.length) return false;
    const folding = this.editor?.foldingController;
    if (!folding?.getVisibleFolds?.().length) return false;
    const left = lineController.getDisplayRow?.(leftDisplayIndex)?.documentIndex;
    const right = lineController.getDisplayRow?.(rightDisplayIndex)?.documentIndex;
    return Number.isInteger(left) && Number.isInteger(right) && right !== left + 1;
  }

  findNonBlank(displayIndex, direction) {
    const lineController = this.getLineController();
    const count = lineController?.getDisplayLineCount?.() ?? 0;
    let previousIndex = displayIndex;
    for (let index = displayIndex; index >= 0 && index < count; index += direction) {
      if (index !== displayIndex && this.hasDocumentGap(
        Math.min(index, previousIndex), Math.max(index, previousIndex),
      )) break;
      const info = this.getRowInfo(index);
      if (info && !info.blank) return { index, info };
      previousIndex = index;
    }
    return null;
  }

  isBlankRunValid(run) {
    if (!run?.valid || run.lineCount !== this.cacheLineCount ||
        run.diffRows !== this.cacheDiffRows) return false;
    const previous = run.previousIndex === null
      ? null
      : this.getRowInfo(run.previousIndex);
    const next = run.nextIndex === null
      ? null
      : this.getRowInfo(run.nextIndex);
    return (previous?.blank ?? null) === run.previousBlank &&
      (previous?.depth ?? null) === run.previousDepth &&
      (next?.blank ?? null) === run.nextBlank &&
      (next?.depth ?? null) === run.nextDepth;
  }

  findCachedBlankRun(startIndex, endIndex) {
    for (const run of this.blankRuns) {
      if (!this.isBlankRunValid(run)) {
        run.valid = false;
        this.blankRuns.delete(run);
        continue;
      }
      if (run.startIndex <= startIndex && run.endIndex >= endIndex) return run;
    }
    return null;
  }

  resolveBlankRun(startIndex, endIndex) {
    const cached = this.findCachedBlankRun(startIndex, endIndex);
    if (cached) return cached;

    const previous = this.findNonBlank(startIndex - 1, -1);
    const next = this.findNonBlank(endIndex + 1, 1);
    const previousDepth = previous?.info.depth ?? null;
    const nextDepth = next?.info.depth ?? null;
    // A blank line between two scopes belongs to their shared indentation.
    // Trailing blank lines keep the last scope's guides; leading blank lines
    // do not borrow indentation from code that has not started yet.
    const depth = previousDepth !== null && nextDepth !== null
      ? Math.min(previousDepth, nextDepth)
      : previousDepth ?? 0;
    const run = {
      valid: true,
      startIndex: previous ? previous.index + 1 : 0,
      endIndex: next ? next.index - 1 : this.cacheLineCount - 1,
      lineCount: this.cacheLineCount,
      diffRows: this.cacheDiffRows,
      previousIndex: previous?.index ?? null,
      previousBlank: previous?.info.blank ?? null,
      previousDepth,
      nextIndex: next?.index ?? null,
      nextBlank: next?.info.blank ?? null,
      nextDepth,
      depth,
    };
    if (this.blankRuns.size >= INDENTATION_GUIDE_CACHE_LIMIT) {
      const oldest = this.blankRuns.values().next().value;
      if (oldest) this.blankRuns.delete(oldest);
    }
    this.blankRuns.add(run);
    return run;
  }

  invalidateAt(documentIndex) {
    const lineController = this.getLineController();
    if (!Number.isInteger(documentIndex)) return;
    if (lineController?.diffRows?.length) {
      for (const run of this.blankRuns) run.valid = false;
      this.blankRuns.clear();
      for (const block of this.activeGuideBlocks) block.valid = false;
      return;
    }

    const lineNode = lineController?.lines?.[documentIndex];
    const previous = lineNode && this.lineInfoCache.get(lineNode);
    if (!previous) return;
    const current = this.getRowInfo(documentIndex);
    const indentationChanged = !current || previous.blank !== current.blank ||
      previous.indentColumns !== current.indentColumns;
    if (!indentationChanged) return;

    for (const run of this.blankRuns) {
      if (
        (documentIndex >= run.startIndex && documentIndex <= run.endIndex) ||
        documentIndex === run.previousIndex || documentIndex === run.nextIndex
      ) {
        run.valid = false;
      }
    }
    for (const block of this.activeGuideBlocks) {
      if (
        (documentIndex >= block.startIndex && documentIndex <= block.endIndex) ||
        documentIndex === block.previousBoundaryIndex ||
        documentIndex === block.nextBoundaryIndex
      ) {
        block.valid = false;
      }
    }
  }

  isActiveGuideBlockValid(block) {
    if (!block?.valid || block.lineCount !== this.cacheLineCount ||
        block.diffRows !== this.cacheDiffRows || block.tabWidth !== this.getTabWidth()) {
      return false;
    }
    const threshold = (block.depth - 1) * block.tabWidth;
    const isBoundary = (index) => {
      if (index === null) return true;
      const info = this.getCachedRowInfo(index) || this.getRowInfo(index);
      return Boolean(info && !info.blank && info.indentColumns <= threshold);
    };
    return isBoundary(block.previousBoundaryIndex) &&
      isBoundary(block.nextBoundaryIndex);
  }

  getActiveGuideBlock(displayIndex, depth, activeInfo = null) {
    const lineController = this.getLineController();
    const lineCount = lineController?.getDisplayLineCount?.() ?? 0;
    if (!Number.isInteger(displayIndex) || displayIndex < 0 ||
        displayIndex >= lineCount || !Number.isInteger(depth) || depth <= 0) {
      return null;
    }

    for (let index = this.activeGuideBlocks.length - 1; index >= 0; index--) {
      const block = this.activeGuideBlocks[index];
      if (!this.isActiveGuideBlockValid(block)) {
        block.valid = false;
        this.activeGuideBlocks.splice(index, 1);
        continue;
      }
      if (block.depth === depth && displayIndex >= block.startIndex &&
          displayIndex <= block.endIndex) {
        return block;
      }
    }

    const tabWidth = this.getTabWidth();
    const threshold = (depth - 1) * tabWidth;
    activeInfo ||= this.getCachedRowInfo(displayIndex) || this.getRowInfo(displayIndex);
    if (!activeInfo || (!activeInfo.blank && activeInfo.indentColumns <= threshold))
      return null;

    let startIndex = displayIndex;
    let endIndex = displayIndex;
    let previousBoundaryIndex = null;
    let nextBoundaryIndex = null;
    for (let index = displayIndex - 1; index >= 0; index--) {
      if (this.hasDocumentGap(index, index + 1)) break;
      const info = this.getCachedRowInfo(index) || this.getRowInfo(index);
      if (!info) break;
      if (info.blank) continue;
      if (info.indentColumns <= threshold) {
        previousBoundaryIndex = index;
        startIndex = index + 1;
        break;
      }
      startIndex = index;
    }
    for (let index = displayIndex + 1; index < lineCount; index++) {
      if (this.hasDocumentGap(index - 1, index)) break;
      const info = this.getCachedRowInfo(index) || this.getRowInfo(index);
      if (!info) break;
      if (info.blank) continue;
      if (info.indentColumns <= threshold) {
        nextBoundaryIndex = index;
        endIndex = index - 1;
        break;
      }
      endIndex = index;
    }

    const block = {
      valid: true,
      depth,
      startIndex,
      endIndex,
      previousBoundaryIndex,
      nextBoundaryIndex,
      lineCount,
      diffRows: this.cacheDiffRows,
      tabWidth,
    };
    if (this.activeGuideBlocks.length >= INDENTATION_GUIDE_CACHE_LIMIT)
      this.activeGuideBlocks.shift();
    this.activeGuideBlocks.push(block);
    return block;
  }

  getVisibleRows() {
    const lineController = this.getLineController();
    if (!lineController || !this.editor?.tabManager?.activeFile) return [];
    const lineHeight = lineController.getLineHeight?.() || this.editor.posY || 20;
    const viewportHeight = lineController.getViewportHeight?.() || 0;
    const lineCount = lineController.getDisplayLineCount?.() ?? 0;
    if (lineCount <= 0 || viewportHeight <= 0) return [];

    const start = Math.max(0, Math.floor(lineController.startIndex || 0));
    // One extra row covers the partially visible bottom line while keeping
    // drawing bounded by the viewport rather than the virtualized buffer.
    const count = Math.min(
      lineCount - start,
      Math.ceil(viewportHeight / lineHeight) + 1,
    );
    const rows = [];
    for (let offset = 0; offset < count; offset++) {
      const displayIndex = start + offset;
      const info = this.getRowInfo(displayIndex);
      rows.push({
        displayIndex,
        top: (displayIndex - start) * lineHeight - (lineController.offsetY || 0),
        lineHeight,
        info,
        breakBefore: this.hasDocumentGap(displayIndex - 1, displayIndex),
        depth: info?.blank ? 0 : (info?.depth || 0),
      });
    }

    for (let offset = 0; offset < rows.length;) {
      if (!rows[offset].info?.blank) {
        offset++;
        continue;
      }
      const first = offset;
      while (offset + 1 < rows.length && rows[offset + 1].info?.blank) offset++;
      const last = offset;
      const run = this.resolveBlankRun(
        rows[first].displayIndex,
        rows[last].displayIndex,
      );
      for (let index = first; index <= last; index++) {
        // Blank-row whitespace stays untouched and cannot extend guides past
        // the depth resolved from surrounding non-blank rows.
        rows[index].depth = run.depth;
        const key = rows[index].info?.key;
        const info = key && this.lineInfoCache.get(key);
        if (info) info.blankRun = run;
      }
      offset++;
    }

    return rows;
  }

  getDrawableGuideDepth(row) {
    // Depth is a guide count; blank rows draw every level inferred from their
    // surrounding non-blank rows, including zero-based guide level 0.
    return row?.depth || 0;
  }

  getActiveGuideContext() {
    const cursor = this.editor?.cursorController;
    const lineController = this.getLineController();
    if (!cursor || !lineController) return null;
    const displayIndex = lineController.getDisplayIndexForCursor?.(cursor.row) ??
      cursor.row - 1;
    const visibleRow = this.visibleRows.find((candidate) =>
      candidate.displayIndex === displayIndex,
    );
    const info = visibleRow?.info || this.getRowInfo(displayIndex);
    if (!info) return null;
    const rowDepth = visibleRow?.depth ?? (info.blank
      ? this.resolveBlankRun(displayIndex, displayIndex).depth
      : info.depth);
    const row = visibleRow || { info, depth: rowDepth };
    const depth = this.getDrawableGuideDepth(row);
    if (!depth) return null;
    let activeDepth = depth;
    if (!row.info?.blank) {
      // Active depth stays a one-based guide count; drawing maps it to index
      // `activeDepth - 1` so the first indentation guides can be highlighted.
      const viewColumn = cursor.getViewPosition?.(cursor.row, cursor.column)?.column ??
        cursor.column ?? 0;
      const step = this.getTabWidth();
      if (viewColumn < (row.info?.indentColumns ?? 0)) {
        activeDepth = Math.min(depth, Math.max(1, Math.ceil(viewColumn / step)));
      }
    }
    const block = this.getActiveGuideBlock(displayIndex, activeDepth, row.info);
    return block ? { depth: activeDepth, ...block } : null;
  }

  getActiveGuideDepth() {
    return this.getActiveGuideContext()?.depth ?? 0;
  }

  getCanvasSize() {
    const rect = this.canvas?.getBoundingClientRect?.();
    const lineController = this.getLineController();
    const width = rect?.width || this.editor?.editorOBJ?.clientWidth ||
      ((lineController?.outputWidth || 0) + (this.editor?.baseX || 0));
    const height = rect?.height || this.editor?.editorOBJ?.clientHeight ||
      lineController?.outputHeight || 0;
    return { width: Math.max(0, width), height: Math.max(0, height) };
  }

  getGuideColor(token, fallback) {
    if (typeof getComputedStyle !== "function") return fallback;
    const value = getComputedStyle(this.editor?.editorOBJ || this.canvas)
      .getPropertyValue(token)
      .trim();
    return value || fallback;
  }

  getPixelRatio() {
    return Math.max(1, Number(globalThis.devicePixelRatio) || 1);
  }

  prepareCanvas() {
    if (!this.canvas || !this.context) return null;
    const { width, height } = this.getCanvasSize();
    const ratio = this.getPixelRatio();
    const pixelWidth = Math.max(1, Math.ceil(width * ratio));
    const pixelHeight = Math.max(1, Math.ceil(height * ratio));
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.context.clearRect(0, 0, width, height);
    return { width, height };
  }

  draw() {
    const size = this.prepareCanvas();
    const context = this.context;
    if (!size || !context || !this.isEnabled()) return;

    const lineController = this.getLineController();
    const step = this.getTabWidth();
    const pixelRatio = this.getPixelRatio();
    const letterWidth = this.editor?.domManager?.getLetterWidth?.() ||
      this.editor?.letterSize || 8;
    const baseX = this.editor?.baseX || 0;
    const horizontalOffset = lineController?.offsetX || 0;
    const activeBlock = this.getActiveGuideContext();
    const activeDepth = activeBlock?.depth ?? 0;
    const minVisibleLevel = Math.max(
      0,
      Math.ceil((horizontalOffset * letterWidth - baseX) /
        (step * letterWidth)),
    );
    const maxVisibleLevel = Math.floor(
      (horizontalOffset * letterWidth + size.width - baseX) /
        (step * letterWidth),
    );
    const normalColor = this.getGuideColor(
      "--editor-indent-guide",
      "rgba(117, 129, 148, 0.22)",
    );
    const activeColor = this.getGuideColor(
      "--editor-indent-guide-active",
      "rgba(120, 175, 255, 0.52)",
    );
    const normalPath = new Path2D();
    const activePath = new Path2D();
    let hasNormal = false;
    let hasActive = false;

    for (const row of this.visibleRows) {
      const depth = this.getDrawableGuideDepth(row);
      if (!depth) continue;
      const bottom = row.top + row.lineHeight;
      const rowIsInActiveBlock = activeBlock &&
        row.displayIndex >= activeBlock.startIndex &&
        row.displayIndex <= activeBlock.endIndex;
      for (
        let level = minVisibleLevel;
        level < depth && level <= maxVisibleLevel;
        level++
      ) {
        const x = baseX + level * step * letterWidth -
          horizontalOffset * letterWidth;
        const alignedX =
          (Math.round(x * pixelRatio - 0.5) + 0.5) / pixelRatio;
        const isActive = rowIsInActiveBlock && level + 1 === activeDepth;
        const path = isActive ? activePath : normalPath;
        path.moveTo(alignedX, row.top + (row.breakBefore ? 1 : 0));
        path.lineTo(alignedX, bottom);
        if (isActive) hasActive = true;
        else hasNormal = true;
      }
    }

    // Keep the stroke to one physical pixel. A one CSS pixel stroke becomes
    // two physical pixels on common Retina displays and looks too heavy.
    context.lineWidth = 1 / pixelRatio;
    if (hasNormal) {
      context.strokeStyle = normalColor;
      context.stroke(normalPath);
    }
    if (hasActive) {
      context.strokeStyle = activeColor;
      context.stroke(activePath);
    }
  }

  refresh() {
    if (!this.isEnabled() || !this.editor?.tabManager?.activeFile) {
      this.clear();
      return;
    }
    this.syncCacheIdentity();
    this.visibleRows = this.getVisibleRows();
    this.draw();
  }

  refreshActive() {
    if (!this.isEnabled() || !this.editor?.tabManager?.activeFile) {
      this.clear();
      return;
    }
    if (this.syncCacheIdentity()) {
      this.refresh();
      return;
    }
    if (this.visibleRows.length === 0) {
      this.refresh();
      return;
    }
    this.draw();
  }

  setEnabled(enabled) {
    if (enabled) this.refresh();
    else this.clear();
  }

  clear() {
    this.visibleRows = [];
    const size = this.prepareCanvas();
    if (size && this.context) this.context.clearRect(0, 0, size.width, size.height);
  }
}
