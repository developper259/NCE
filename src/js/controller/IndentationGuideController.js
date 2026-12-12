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
    this.visibleRows = [];
    this.cacheFile = null;
    this.cacheLineCount = null;
    this.cacheDiffRows = null;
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
    this.visibleRows = [];
  }

  syncCacheIdentity() {
    const lineController = this.getLineController();
    const file = this.editor?.tabManager?.activeFile || null;
    const lineCount = lineController?.getDisplayLineCount?.() ?? 0;
    const diffRows = lineController?.diffRows || null;
    const changed = file !== this.cacheFile || lineCount !== this.cacheLineCount ||
      diffRows !== this.cacheDiffRows;
    if (changed) {
      this.resetCache();
      this.cacheFile = file;
      this.cacheLineCount = lineCount;
      this.cacheDiffRows = diffRows;
    }
    return changed;
  }

  getRowKey(displayIndex, displayRow, lineNode) {
    const lineController = this.getLineController();
    return lineController?.diffRows?.length
      ? displayRow
      : lineNode || displayRow;
  }

  getRowInfo(displayIndex) {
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

  findNonBlank(displayIndex, direction) {
    const lineController = this.getLineController();
    const count = lineController?.getDisplayLineCount?.() ?? 0;
    for (let index = displayIndex; index >= 0 && index < count; index += direction) {
      const info = this.getRowInfo(index);
      if (info && !info.blank) return { index, info };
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
      return;
    }

    const lineNode = lineController?.lines?.[documentIndex];
    const previous = lineNode && this.lineInfoCache.get(lineNode);
    if (!previous) return;
    const current = this.getRowInfo(documentIndex);
    const indentationChanged = !current || previous.blank !== current.blank ||
      (!current.blank && previous.depth !== current.depth);
    if (!indentationChanged) return;

    for (const run of this.blankRuns) {
      if (
        (documentIndex >= run.startIndex && documentIndex <= run.endIndex) ||
        documentIndex === run.previousIndex || documentIndex === run.nextIndex
      ) {
        run.valid = false;
      }
    }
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
        // Whitespace on a blank row is real document content, so use it as
        // context without changing it. The surrounding rows still provide a
        // floor for empty rows that contain no indentation characters.
        rows[index].depth = Math.max(run.depth, rows[index].info?.depth || 0);
        const key = rows[index].info?.key;
        const info = key && this.lineInfoCache.get(key);
        if (info) info.blankRun = run;
      }
      offset++;
    }

    return rows;
  }

  getDrawableGuideDepth(row) {
    const depth = row?.depth || 0;
    if (!depth) return 0;
    // A blank line has no content edge to anchor its deepest guide. Keep the
    // parent guides continuous and stop the final level for visual rendering.
    if (row.info?.blank) return Math.max(0, depth - 1);
    const step = this.getTabWidth();
    // Keep only guides whose column is still inside the leading whitespace.
    const whitespaceDepth = Math.max(
      0,
      Math.ceil((row.info?.indentColumns || 0) / step) - 1,
    );
    return Math.min(depth, whitespaceDepth);
  }

  getActiveGuideDepth() {
    const cursor = this.editor?.cursorController;
    const lineController = this.getLineController();
    if (!cursor || !lineController) return 0;
    const displayIndex = lineController.getDisplayIndexForCursor?.(cursor.row) ??
      cursor.row - 1;
    const visibleRow = this.visibleRows.find((candidate) =>
      candidate.displayIndex === displayIndex,
    );
    const info = visibleRow?.info || this.getRowInfo(displayIndex);
    if (!info) return 0;
    const rowDepth = visibleRow?.depth ?? (info.blank
      ? Math.max(
        this.resolveBlankRun(displayIndex, displayIndex).depth,
        info.depth,
      )
      : info.depth);
    const row = visibleRow || { info, depth: rowDepth };
    const depth = this.getDrawableGuideDepth(row);
    if (!depth) return 0;
    if (row.info?.blank) return depth;
    const viewColumn = cursor.getViewPosition?.(cursor.row, cursor.column)?.column ??
      cursor.column ?? 0;
    const step = this.getTabWidth();
    if (viewColumn < (row.info?.indentColumns ?? 0)) {
      return Math.min(depth, Math.max(1, Math.ceil(viewColumn / step)));
    }
    return depth;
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
    const activeDepth = this.getActiveGuideDepth();
    const minVisibleLevel = Math.max(
      1,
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
      for (
        let level = minVisibleLevel;
        level <= Math.min(depth, maxVisibleLevel);
        level++
      ) {
        const x = baseX + level * step * letterWidth -
          horizontalOffset * letterWidth;
        const alignedX =
          (Math.round(x * pixelRatio - 0.5) + 0.5) / pixelRatio;
        const path = level === activeDepth ? activePath : normalPath;
        path.moveTo(alignedX, row.top);
        path.lineTo(alignedX, bottom);
        if (level === activeDepth) hasActive = true;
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
