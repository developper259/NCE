const OUTPUT_SCROLL_BUFFER_LINES = 4;

class LineController {
  constructor(editor) {
    this.editor = editor;
    const wrapFastNode = (node) => editor.domManager?.wrapFastNode?.(node) || null;
    this.outputFast = wrapFastNode(editor.output);
    this.primaryCaretFast = wrapFastNode(editor.cD);
    this.lineNumberFast = wrapFastNode(editor.lineNumberOutput);
    this.selectOutputFast = wrapFastNode(editor.selectOutput);
    this.secondarySelectionFast = wrapFastNode(editor.multiCursorSelectionOutput);
    this.secondaryCaretFast = wrapFastNode(editor.multiCursorCaretOutput);
    this.searchOutputFast = wrapFastNode(editor.searchOutput);
    this.highlightOutputFast = wrapFastNode(editor.highlightOutput);
    this.diagnosticsOutputFast = wrapFastNode(editor.diagnosticsOutput);
    this.indentationGuides = new IndentationGuideController(
      editor,
      editor.indentationGuideOutput,
    );

    this.outputWidth = 0;
    this.outputHeight = 0;

    this.dirtyLines = new Set();
    this.diffSegmentOffsetCache = new WeakMap();
    this.diffRowPositionIndexes = new WeakMap();
    this.diffMaxLineLength = 0;
    this.diffDisplayIndexRows = null;
    this.diffDisplayIndexMap = null;
    this.diffMetricsTabWidth = null;
    this.indexedDiffRows = null;
    this.renderGeneration = 0;
    this.scrollBufferLines = OUTPUT_SCROLL_BUFFER_LINES;
    this._renderStartIndex = null;
    this._renderedLineCount = null;
    this._renderWindowTotalLines = null;

    this.marginChars = 10;
    this.marginLines = 3;
    this.lastLineNumberWidth = null;

    this.outputScroller = new OutputScroller(editor);
    this.outputScroller.setLineController(this);

    this.syncDimensions();
  }

  get lines() {
    if (!this.editor.tabManager.activeFile) {
      return [];
    }

    return this.editor.tabManager.activeFile.lines || [];
  }

  get diffRows() {
    return this.editor.tabManager.activeFile?.diffRows || null;
  }

  getDisplayRows() {
    if (Array.isArray(this.diffRows) && this.diffRows.length > 0) {
      return this.diffRows;
    }
    const rows = [];
    for (let displayIndex = 0; displayIndex < this.getDisplayLineCount(); displayIndex++)
      rows.push(this.getDisplayRow(displayIndex));
    return rows;
  }

  getDisplayRow(displayIndex) {
    if (this.diffRows?.length) return this.diffRows[displayIndex] || null;
    const folding = this.editor.foldingController;
    const documentIndex = typeof folding?.getDocumentIndexForDisplay === "function"
      ? folding.getDocumentIndexForDisplay(displayIndex)
      : displayIndex;
    if (!Number.isInteger(documentIndex)) return null;
    const line = this.lines[documentIndex];
    return line
      ? {
          type: "unchanged",
          text: line.getText(),
          documentIndex,
          folded: this.editor.foldingController?.getRangeStartingAt?.(documentIndex)?.collapsed === true,
        }
      : null;
  }

  getDisplayIndexForDocument(documentIndex) {
    if (!this.diffRows?.length) {
      const folding = this.editor.foldingController;
      return typeof folding?.getDisplayIndexForDocument === "function"
        ? folding.getDisplayIndexForDocument(documentIndex)
        : documentIndex;
    }
    if (this.diffDisplayIndexRows !== this.diffRows) {
      this.diffDisplayIndexRows = this.diffRows;
      this.diffDisplayIndexMap = new Map();
      for (let index = 0; index < this.diffRows.length; index += 1) {
        const row = this.diffRows[index];
        if (Number.isInteger(row?.documentIndex))
          this.diffDisplayIndexMap.set(row.documentIndex, index);
      }
    }
    return this.diffDisplayIndexMap?.get(documentIndex) ?? documentIndex;
  }

  getDisplayIndexForCursor(documentRow) {
    return this.getDisplayIndexForDocument(documentRow - 1);
  }

  getDocumentIndexForDisplay(displayIndex) {
    if (this.diffRows?.length) {
      const row = this.diffRows[displayIndex];
      return Number.isInteger(row?.documentIndex) ? row.documentIndex : null;
    }
    const folding = this.editor.foldingController;
    return typeof folding?.getDocumentIndexForDisplay === "function"
      ? folding.getDocumentIndexForDisplay(displayIndex)
      : displayIndex;
  }

  getDisplayLineCount() {
    if (this.diffRows?.length) return this.diffRows.length;
    return this.editor.foldingController?.getVisibleLineCount?.() ?? this.lines.length;
  }

  getAdjacentDocumentIndex(documentIndex, direction) {
    const displayIndex = this.getDisplayIndexForDocument(documentIndex);
    if (!Number.isInteger(displayIndex)) return null;
    const folding = this.editor.foldingController;
    return typeof folding?.getDocumentIndexForDisplay === "function"
      ? folding.getDocumentIndexForDisplay(displayIndex + Math.sign(direction))
      : documentIndex + Math.sign(direction);
  }

  refreshIndentationGuides() {
    this.indentationGuides?.refresh?.();
  }

  setIndentationGuidesEnabled(enabled) {
    this.indentationGuides?.setEnabled?.(enabled);
  }

  refreshActiveIndentationGuide() {
    if (this.dirtyLines?.size) return;
    this.indentationGuides?.refreshActive?.();
  }

  set lines(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.lines = value;
  }

  get index() {
    if (!this.editor.tabManager.activeFile) {
      return 0;
    }

    return this.editor.tabManager.activeFile.index || 0;
  }

  set index(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.index = value;
  }

  get maxLineLength() {
    const file = this.editor.tabManager.activeFile;
    if (!file) return 0;
    this.ensureLineLengthIndex(file);
    this.syncDiffRowCache();
    const maxLength = this.peekMaxLineLength(file);
    const diffMax = this.diffRows?.length ? this.diffMaxLineLength : 0;
    file.maxLineLength = Math.max(maxLength, diffMax);
    return file.maxLineLength;
  }

  set maxLineLength(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.maxLineLength = value;
    this.editor.tabManager.activeFile.maxLineLengthDirty = false;
  }

  get totalLines() {
    if (!this.editor.tabManager.activeFile) {
      return 0;
    }

    return this.editor.tabManager.activeFile.totalLines ?? 0;
  }

  set totalLines(value) {
    const file = this.editor.tabManager.activeFile;
    if (!file) return;

    const expectedTotalLines = file.loadingState?.status === "loading"
      ? file.loadingState.expectedTotalLines
      : 0;
    file.totalLines = Number.isSafeInteger(expectedTotalLines)
      ? Math.max(value, expectedTotalLines)
      : value;
  }

  get startIndex() {
    if (!this.editor.tabManager.activeFile) {
      return 0;
    }

    return this.editor.tabManager.activeFile.startIndex ?? 0;
  }

  set startIndex(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.startIndex = value;
  }

  get offsetY() {
    if (!this.editor.tabManager.activeFile) {
      return 0;
    }

    return this.editor.tabManager.activeFile.offsetY ?? 0;
  }

  set offsetY(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.offsetY = value;
  }

  get offsetX() {
    if (!this.editor.tabManager.activeFile) {
      return 0;
    }

    return this.editor.tabManager.activeFile.offsetX ?? 0;
  }

  set offsetX(value) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.editor.tabManager.activeFile.offsetX = value;
  }

  syncDimensions() {
    const dimensions = this.editor.domManager;

    if (!dimensions) {
      return;
    }

    this.outputWidth = dimensions.getOutputWidth();

    this.outputHeight = dimensions.getOutputHeight();
  }

  get maxCharactersPerLine() {
    const letterWidth = this.editor.domManager
      ? this.editor.domManager.getLetterWidth()
      : this.editor.letterSize;

    return parseInt(this.outputWidth / letterWidth) + (this.marginChars || 0);
  }

  get maxViewLines() {
    return Math.max(
      1,
      Math.ceil(this.getViewportHeight() / this.getLineHeight()),
    );
  }

  get renderStartIndex() {
    if (this._renderStartIndex == null ||
        this._renderWindowTotalLines !== this.getDisplayLineCount())
      return this.getRenderWindow().start;
    return this._renderStartIndex;
  }

  get renderedLineCount() {
    if (this._renderedLineCount == null ||
        this._renderWindowTotalLines !== this.getDisplayLineCount())
      return this.getRenderWindow().count;
    return this._renderedLineCount;
  }

  getScrollViewportLines() {
    const maxViewLines = this.maxViewLines;
    if (Number.isFinite(maxViewLines) && maxViewLines > 0) {
      return Math.max(1, maxViewLines);
    }
    return Number.isFinite(this._renderedLineCount) && this._renderedLineCount > 0
      ? this._renderedLineCount
      : 1;
  }

  getRenderBufferLines() {
    return Number.isFinite(this.scrollBufferLines)
      ? Math.max(0, this.scrollBufferLines)
      : OUTPUT_SCROLL_BUFFER_LINES;
  }

  getRenderWindow(visibleStart = this.startIndex) {
    const total = this.getDisplayLineCount();
    if (total <= 0) return { start: 0, count: 0 };

    const buffer = this.getRenderBufferLines();
    const viewport = this.getScrollViewportLines();
    const count = Math.max(1, Math.min(total, viewport + buffer * 2));
    const maxStart = Math.max(0, total - count);
    const chunk = Math.max(1, buffer);
    const desired = Math.max(0, visibleStart - buffer);
    const start = Math.max(
      0,
      Math.min(Math.floor(desired / chunk) * chunk, maxStart),
    );

    return { start, count };
  }

  updateRenderWindow(visibleStart = this.startIndex) {
    const next = this.getRenderWindow(visibleStart);

    this._renderStartIndex = next.start;
    this._renderedLineCount = next.count;
    this._renderWindowTotalLines = this.getDisplayLineCount();

    return next;
  }

  resetRenderWindow() {
    this._renderStartIndex = null;
    this._renderedLineCount = null;
    this._renderWindowTotalLines = null;
  }

  get maxCharacters() {
    const letterWidth = this.editor.domManager
      ? this.editor.domManager.getLetterWidth()
      : this.editor.letterSize;

    return Math.max(0, parseInt(this.outputWidth / letterWidth) - 1);
  }

  get maxLines() {
    return Math.max(
      1,
      Math.floor(this.getViewportHeight() / this.getLineHeight()),
    );
  }

  getLineHeight() {
    const measuredHeight = this.editor.domManager?.getLineHeight?.() ??
      this.editor.posY;

    return Number.isFinite(measuredHeight) && measuredHeight > 0
      ? measuredHeight
      : 23;
  }

  getFastNode(node) {
    return this.editor.domManager?.wrapFastNode?.(node) || null;
  }

  getViewportHeight() {
    const horizontalHeight =
      this.outputScroller?.getHorizontalScrollbarHeight?.() || 0;

    return Math.max(0, this.outputHeight - horizontalHeight);
  }

  getScrollOffsetY() {
    const lineHeight = this.getLineHeight();

    return this.startIndex * lineHeight + this.offsetY;
  }

  getMaxStartIndex() {
    if (this.totalLines === 0) {
      return 0;
    }

    const overflow =
      this.getDisplayLineCount() + this.getBottomScrollMargin() - this.maxLines;

    return Math.max(0, overflow);
  }

  getBottomScrollMargin() {
    if (this.getDisplayLineCount() <= this.maxLines) {
      return 0;
    }

    return Math.min(this.marginLines, Math.max(0, this.maxLines - 1));
  }

  getLineTop(screenIndex) {
    const baseY = this.editor.domManager
      ? this.editor.domManager.getOutputY()
      : this.editor.baseY;

    const lineHeight = this.getLineHeight();

    return lineHeight * screenIndex;
  }
  getOutputTransform() {
    const lineHeight = this.getLineHeight();
    const y = (this.renderStartIndex - this.startIndex) * lineHeight - this.offsetY;

    return `translate(0px, ${y}px)`;
  }

  getRenderedLayerHeight() {
    return this.renderedLineCount * this.getLineHeight();
  }

  applyOutputTransform() {
    const transform = this.getOutputTransform();

    const renderedHeight = this.getRenderedLayerHeight();
    const height = `${renderedHeight}px`;
    const lineNumberHeight = `${Math.max(0, renderedHeight - 1)}px`;

    this.outputFast?.setHeight(height);
    this.lineNumberFast?.setHeight(lineNumberHeight);
    this.selectOutputFast?.setHeight(height);
    this.secondarySelectionFast?.setHeight(height);
    this.secondaryCaretFast?.setHeight(height);
    this.searchOutputFast?.setHeight(height);
    this.highlightOutputFast?.setHeight(height);
    this.diagnosticsOutputFast?.setHeight(height);

    this.outputFast?.setTransform(transform);
    this.lineNumberFast?.setTransform(transform);
    this.selectOutputFast?.setTransform(transform);
    this.secondarySelectionFast?.setTransform(transform);
    this.secondaryCaretFast?.setTransform(transform);
    this.searchOutputFast?.setTransform(transform);
    this.highlightOutputFast?.setTransform(transform);
    this.diagnosticsOutputFast?.setTransform(transform);
    this.primaryCaretFast?.setTransform(transform);
  }

  isSized() {
    return this.outputHeight !== 0 && this.outputWidth !== 0;
  }

  applyScrollTransform() {
    this.outputScroller.applyScrollTransform();
  }

  resetScroll() {
    this.outputScroller.resetScroll();
  }

  clampScrollState() {
    return this.outputScroller.clampScrollState();
  }

  recalculateMaxLineLength() {
    this.rebuildLineLengthIndex();
    return this.peekMaxLineLength();
  }

  ensureLineLengthIndex(file = this.editor.tabManager.activeFile) {
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    if (!file) return;
    if (
      !file._lineLengthRecords ||
      file.maxLineLengthDirty === true ||
      file._lineMetricsTabWidth !== tabWidth ||
      file._lineLengthCount !== file.lines.length
    ) this.rebuildLineLengthIndex(file);
  }

  rebuildLineLengthIndex(file = this.editor.tabManager.activeFile) {
    if (!file) return 0;
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    file._lineLengthRecords = new Map();
    file._lineLengthHeap = [];
    file._lineMetricsTabWidth = tabWidth;
    for (const line of file.lines || []) this.updateLineLengthRecord(line, file);
    file._lineLengthCount = file.lines?.length || 0;
    file.maxLineLengthDirty = false;
    file.maxLineLength = this.peekMaxLineLength(file);
    return file.maxLineLength;
  }

  updateLineLengthRecord(line, file = this.editor.tabManager.activeFile) {
    if (!file || !line) return;
    if (!file._lineLengthRecords) file._lineLengthRecords = new Map();
    if (!file._lineLengthHeap) file._lineLengthHeap = [];
    const previous = file._lineLengthRecords.get(line);
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    const index = line.positionIndex;
    const length = index && index.textVersion === line.textVersion && index.tabWidth === tabWidth
      ? index.visualLength
      : this.getViewTextLength(line.getText());
    if (previous) {
      previous.length = length;
      this.heapFixAt(file._lineLengthHeap, previous.index);
    } else {
      const record = { line, length, index: -1 };
      file._lineLengthRecords.set(line, record);
      this.heapPush(file._lineLengthHeap, record);
    }
  }

  syncLineLengthsForEdit(startIndex, removedLines, replacementLines) {
    const file = this.editor.tabManager.activeFile;
    this.syncLogicalLineLengthsForEdit(startIndex, replacementLines);
    if (!file?._lineLengthRecords || file._lineMetricsTabWidth !== SETTINGS_GET("editor.tabWidth")) {
      if (file) file.maxLineLengthDirty = true;
      return;
    }
    const retained = new Set(replacementLines);
    for (const line of removedLines) {
      if (!retained.has(line)) this.removeLineLengthRecord(line);
    }
    for (const line of replacementLines) this.updateLineLengthRecord(line);
    file._lineLengthCount = this.lines.length;
    file.maxLineLengthDirty = false;
    file.maxLineLength = this.peekMaxLineLength();
  }

  syncLineLengthsForBatch(groups, previousLineCount) {
    const file = this.editor.tabManager.activeFile;
    if (!file || !Array.isArray(groups)) return;
    const lineCountChanged = groups.some((group) =>
      group.removed.length !== group.replacementNodes.length,
    );
    if (lineCountChanged) {
      file._logicalLineLengths = null;
      file._logicalLengthTree = null;
      file._logicalLengthCount = -1;
    } else {
      for (const group of groups)
        this.syncLogicalLineLengthsForEdit(group.startIndex, group.replacementNodes);
    }

    const tabWidth = SETTINGS_GET("editor.tabWidth");
    if (
      !file._lineLengthRecords || !file._lineLengthHeap ||
      file.maxLineLengthDirty === true ||
      file._lineMetricsTabWidth !== tabWidth ||
      file._lineLengthCount !== previousLineCount
    ) {
      file.maxLineLengthDirty = true;
      file._lineLengthCount = -1;
      return;
    }

    for (const group of groups) {
      const retained = new Set(group.replacementNodes);
      for (const line of group.removed) {
        if (!retained.has(line)) this.removeLineLengthRecord(line, file);
      }
      for (const line of group.replacementNodes) this.updateLineLengthRecord(line, file);
    }
    file._lineLengthCount = this.lines.length;
    file.maxLineLengthDirty = false;
    file.maxLineLength = this.peekMaxLineLength(file);
  }

  syncLineLengthsForAppend(file, startIndex, appendedLines) {
    if (!file) return;
    if (
      !file._lineLengthRecords || !file._lineLengthHeap ||
      file.maxLineLengthDirty === true ||
      file._lineMetricsTabWidth !== SETTINGS_GET("editor.tabWidth") ||
      file._lineLengthCount !== startIndex
    ) {
      file.maxLineLengthDirty = true;
      return;
    }

    for (const line of appendedLines) this.updateLineLengthRecord(line, file);
    file._lineLengthCount = file.lines.length;
    file.maxLineLengthDirty = false;
    file.maxLineLength = this.peekMaxLineLength(file);
  }

  ensureLogicalLineLengthIndex(file = this.editor.tabManager.activeFile) {
    if (!file) return;
    if (
      file._logicalLineLengths && file._logicalLengthTree &&
      file._logicalLengthCount === file.lines.length
    ) return;

    const count = file.lines.length;
    const values = new Array(count);
    const tree = new Array(count + 1).fill(0);
    for (let index = 0; index < count; index++) {
      const length = file.lines[index]?.getText?.().length || 0;
      values[index] = length;
      const treeIndex = index + 1;
      tree[treeIndex] += length;
      const parent = treeIndex + (treeIndex & -treeIndex);
      if (parent <= count) tree[parent] += tree[treeIndex];
    }
    file._logicalLineLengths = values;
    file._logicalLengthTree = tree;
    file._logicalLengthCount = count;
  }

  fenwickPrefixSum(tree, count) {
    let sum = 0;
    for (let index = Math.max(0, Math.min(count, tree.length - 1)); index > 0; index -= index & -index)
      sum += tree[index];
    return sum;
  }

  syncLogicalLineLengthsForAppend(file, startIndex, appendedLines) {
    if (!file?._logicalLineLengths || !file._logicalLengthTree) return;
    if (
      file._logicalLengthCount !== startIndex ||
      file._logicalLineLengths.length !== startIndex ||
      file._logicalLengthTree.length !== startIndex + 1
    ) {
      file._logicalLineLengths = null;
      file._logicalLengthTree = null;
      file._logicalLengthCount = -1;
      return;
    }

    const values = file._logicalLineLengths;
    const tree = file._logicalLengthTree;
    for (const line of appendedLines) {
      const length = line?.getText?.().length || 0;
      const treeIndex = values.length + 1;
      const rangeStart = treeIndex - (treeIndex & -treeIndex);
      const previousRangeLength = this.fenwickPrefixSum(tree, treeIndex - 1) -
        this.fenwickPrefixSum(tree, rangeStart);
      values.push(length);
      tree.push(previousRangeLength + length);
      file._logicalLengthCount = treeIndex;
    }
  }

  syncLogicalLineLengthsForEdit(startIndex, replacementLines) {
    const file = this.editor.tabManager.activeFile;
    if (!file?._logicalLineLengths || !file._logicalLengthTree) return;
    if (file._logicalLengthCount !== this.lines.length) {
      file._logicalLineLengths = null;
      file._logicalLengthTree = null;
      file._logicalLengthCount = -1;
      return;
    }
    for (let offset = 0; offset < replacementLines.length; offset++) {
      const index = startIndex + offset;
      const line = replacementLines[offset];
      if (this.lines[index] !== line) {
        file._logicalLineLengths = null;
        file._logicalLengthTree = null;
        file._logicalLengthCount = -1;
        return;
      }
      const nextLength = line?.getText?.().length || 0;
      const delta = nextLength - file._logicalLineLengths[index];
      if (!delta) continue;
      file._logicalLineLengths[index] = nextLength;
      for (let treeIndex = index + 1; treeIndex < file._logicalLengthTree.length;) {
        file._logicalLengthTree[treeIndex] += delta;
        treeIndex += treeIndex & -treeIndex;
      }
    }
  }

  sumLineTextLengths(startIndex, endIndex) {
    this.ensureLogicalLineLengthIndex();
    const tree = this.editor.tabManager.activeFile?._logicalLengthTree;
    if (!tree) return 0;
    return this.fenwickPrefixSum(tree, endIndex) - this.fenwickPrefixSum(tree, startIndex);
  }

  heapPush(heap, entry) {
    let index = heap.length;
    heap.push(entry);
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (heap[parent].length >= entry.length) break;
      heap[index] = heap[parent];
      heap[index].index = index;
      index = parent;
    }
    heap[index] = entry;
    entry.index = index;
  }

  heapFixAt(heap, index) {
    if (index < 0 || index >= heap.length) return;
    let entry = heap[index];
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (heap[parent].length >= entry.length) break;
      heap[index] = heap[parent];
      heap[index].index = index;
      index = parent;
    }
    heap[index] = entry;
    entry.index = index;

    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= heap.length) break;
      const child = right < heap.length && heap[right].length > heap[left].length ? right : left;
      if (heap[child].length <= entry.length) break;
      heap[index] = heap[child];
      heap[index].index = index;
      index = child;
    }
    heap[index] = entry;
    entry.index = index;
  }

  removeLineLengthRecord(line, file = this.editor.tabManager.activeFile) {
    const record = file?._lineLengthRecords?.get(line);
    if (!record) return;
    file._lineLengthRecords.delete(line);
    const heap = file._lineLengthHeap;
    const index = record.index;
    if (!heap || index < 0 || heap[index] !== record) return;
    const last = heap.pop();
    record.index = -1;
    if (index < heap.length) {
      heap[index] = last;
      last.index = index;
      this.heapFixAt(heap, index);
    }
  }

  peekMaxLineLength(file = this.editor.tabManager.activeFile) {
    const heap = file?._lineLengthHeap || [];
    return heap[0]?.length || 0;
  }

  getScrollRatioFromState() {
    return this.outputScroller.getVerticalScrollRatioFromState();
  }

  restoreScroll() {
    this.outputScroller.restoreScroll();
  }

  applyScrollFromRatio(scrollRatio) {
    this.outputScroller.applyVerticalScrollFromRatio(scrollRatio);
  }

  applyHorizontalScrollFromRatio(scrollRatio) {
    this.outputScroller.applyHorizontalScrollFromRatio(scrollRatio);
  }

  scrollTo(row, column) {
    this.outputScroller.scrollTo(row, column);
  }

  measureOutputWidth() {
    if (this.editor.domManager) {
      return this.editor.domManager.getOutputWidth();
    }

    return this.outputWidth;
  }

  resizeWidth() {
    this.syncDimensions();

    this.markDirtyAll();

    this.editor.scrollerManager?.invalidateScroller?.(
      this.outputScroller?.vScroller,
    );
    this.editor.scrollerManager?.invalidateScroller?.(
      this.outputScroller?.hScroller,
    );

    this.refresh();
  }

  resize({ deferScrollerRefresh = false } = {}) {
    this.syncDimensions();

    if (this.outputScroller) {
      this.outputScroller.measureHorizontalScrollbarHeight?.();
      this.outputScroller.clampScrollState();
    }

    if (!this.editor.isOnRefresh) {
      this.markDirtyAll();

      this.refresh(true, { deferScrollerRefresh });
    }
  }

  loadContent(content, totalLines) {
    const textLines = content.split("\n");

    this.lines = textLines.map((text) => new LineNode(text));
    this.indentationGuides?.resetCache?.();
    const activeFile = this.editor.tabManager.activeFile;
    if (activeFile) {
      activeFile._logicalLineLengths = null;
      activeFile._logicalLengthTree = null;
      activeFile._logicalLengthCount = -1;
    }
    if (this.editor.tabManager.activeFile)
      this.editor.tabManager.activeFile.syntaxMetrics = null;
    if (this.editor.tabManager.activeFile) {
      this.editor.tabManager.activeFile.diffRows = null;
    }

    this.totalLines = totalLines || this.lines.length;
    this.rebuildLineLengthIndex();

    this.updateLineNumberWidth();

    if (this.outputScroller) {
      this.outputScroller.updateNbItem();
      this.outputScroller.refresh();
    }
  }

  setTotalLines(totalLines) {
    this.totalLines = totalLines;
  }

  appendLines(newLines) {
    const lineNodes = newLines.map((text) => new LineNode(text));
    const file = this.editor.tabManager.activeFile;
    if (!file) return;
    this.appendLoadedLineNodes(file, lineNodes);

    if (this.outputScroller) {
      this.outputScroller.updateNbItem();
    }
  }

  appendLoadedLines(file, texts) {
    const lineNodes = texts.map((text) => new LineNode(text));
    this.appendLoadedLineNodes(file, lineNodes);
  }

  appendLoadedLineNodes(file, lineNodes) {
    if (!file || !lineNodes.length) return;
    const startIndex = file.lines.length;
    file.lines.push(...lineNodes);
    this.syncLineLengthsForAppend(file, startIndex, lineNodes);
    this.syncLogicalLineLengthsForAppend(file, startIndex, lineNodes);
    const expectedTotalLines = file.loadingState?.status === "loading"
      ? file.loadingState.expectedTotalLines
      : 0;
    file.totalLines = Number.isSafeInteger(expectedTotalLines)
      ? Math.max(file.lines.length, expectedTotalLines)
      : file.lines.length;
    file.syntaxMetrics = null;
    if (file === this.editor.tabManager?.activeFile)
      this.syncRenderWindowToContent();
  }

  syncRenderWindowToContent() {
    if (this._renderStartIndex == null) return;
    const previousStart = this._renderStartIndex;
    const previousCount = this._renderedLineCount;
    const next = this.updateRenderWindow();
    if (next.start === previousStart && next.count === previousCount) return;

    this.initLineOutput();
    this.refreshNumberLines();
    this.applyOutputTransform();
    this.editor.cursorController?.updateCaretPosition?.();
    this.editor.selectController?.refreshSelectionDOM?.();
    this.editor.multiCursorController?.refreshOverlays?.();
    this.editor.searchController?.refreshSelectionDOM?.();
    this.editor.lspController?.refreshDiagnosticsOverlay?.();
    this.refreshIndentationGuides();
  }

  getContent() {
    return this.lines.map((line) => line.getText()).join("\n");
  }

  getLineLength(row) {
    if (row >= this.lines.length || !this.lines[row]) {
      return 0;
    }

    const l = this.lines[row].getText().replace(/ |	/g, "");

    return l.length;
  }

  getViewLineLength(i) {
    if (i < 0 || i >= this.lines.length || !this.lines[i]) {
      return 0;
    }

    const line = this.lines[i];
    const index = line.positionIndex;
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    return index && index.textVersion === line.textVersion && index.tabWidth === tabWidth
      ? index.visualLength
      : this.getViewTextLength(line.getText());
  }

  getViewTextLength(text) {
    const value = typeof text === "string" ? text : "";
    if (typeof TextPositionIndex === "function")
      return TextPositionIndex.getVisualLength(value, SETTINGS_GET("editor.tabWidth"));
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    let visualLength = 0;
    for (let index = 0; index < value.length; index++)
      visualLength += value[index] === "\t" ? tabWidth : 1;
    return visualLength;
  }

  getViewNumberLines() {
    if (!this.lines) {
      return 0;
    }

    const visibleLines = this.getDisplayLineCount() - this.renderStartIndex;

    return Math.max(0, Math.min(visibleLines, this.renderedLineCount));
  }

  setFocusLine(index) {
    this.index = index;

    const selectedLines =
      this.editor.lineNumberOutput?.querySelectorAll(".line-selected");
    if (selectedLines) {
      selectedLines.forEach((line) => this.getFastNode(line)?.toggleClass("line-selected", false));
    }

    const newLine = this.getLineNumberOBJ(index - 1);

    if (newLine == null) {
      return;
    }

    this.getFastNode(newLine)?.toggleClass("line-selected", true);
  }

  clearDiffRows() {
    if (this.editor.tabManager.activeFile) {
      this.editor.tabManager.activeFile.diffRows = null;
    }
    this.diffMaxLineLength = 0;
    this.diffDisplayIndexRows = null;
    this.diffDisplayIndexMap = null;
    this.diffMetricsTabWidth = null;
    this.indexedDiffRows = null;
  }

  syncDiffRowCache() {
    const rows = this.diffRows;
    const tabWidth = SETTINGS_GET("editor.tabWidth");
    if (rows !== this.indexedDiffRows || tabWidth !== this.diffMetricsTabWidth) {
      this.indexedDiffRows = rows;
      this.diffRowPositionIndexes = new WeakMap();
      this.diffMaxLineLength = 0;
      this.diffMetricsTabWidth = tabWidth;
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        const text = String(row?.text ?? "");
        const lineNode = Number.isInteger(row?.documentIndex)
          ? this.lines[row.documentIndex]
          : null;
        const cachedIndex = lineNode?.positionIndex;
        const index = lineNode?.getText?.() === text && cachedIndex &&
          cachedIndex.textVersion === lineNode.textVersion &&
          cachedIndex.tabWidth === Number(tabWidth)
          ? cachedIndex
          : null;
        this.diffMaxLineLength = Math.max(
          this.diffMaxLineLength,
          index?.visualLength ?? this.getViewTextLength(text),
        );
      }
    }
  }

  recalculatePersistentDiff() {
    const file = this.editor.tabManager.activeFile;
    if (!file || !file.diffActive || file.diffSnapshot === null) {
      return;
    }
    const currentContent = this.getContent();
    const agent = this.editor.agent || this.editor.api?.agent;
    if (agent && typeof agent.markFileDiffHighlights === "function") {
      agent.markFileDiffHighlights(file.diffSnapshot, currentContent, file);
      this.markDirtyAll();
      if (this.outputScroller) {
        this.outputScroller.updateNbItem();
      }
      this.refresh(true);
    }
  }

  addLine(txt, index) {
    if (this.editor.tabManager.activeFile?.isDiffView) return;
    const line = new LineNode(txt);
    this.lines.splice(index, 0, line);
    this.syncLineLengthsForEdit(index, [], [line]);

    this.markDirtyFrom(index);
  }

  changeLine(txt, index) {
    if (this.editor.tabManager.activeFile?.isDiffView) return;
    if (index >= 0 && index < this.lines.length) {
      const line = this.lines[index];
      line.setText(txt);
      this.syncLineLengthsForEdit(index, [line], [line]);

      this.markDirty(index);
    }
  }

  supLine(index) {
    if (this.editor.tabManager.activeFile?.isDiffView) return;
    if (index >= 0 && index < this.lines.length) {
      const [removed] = this.lines.splice(index, 1);
      this.syncLineLengthsForEdit(index, [removed], []);

      this.markDirtyFrom(index);
    }
  }

  clear() {
    this.lines = [new LineNode("")];
    const file = this.editor.tabManager.activeFile;
    if (file) {
      file._logicalLineLengths = null;
      file._logicalLengthTree = null;
      file._logicalLengthCount = -1;
    }
    this.rebuildLineLengthIndex();

    this.markDirtyFrom(0);
  }

  markDirtyAll() {
    if (this.lines.length === 0) {
      return;
    }

    this.setTotalLines(this.lines.length);

    this.markDirtyFrom(0, false);

    this.editor.highlightController.markDirtyAll(true);
  }

  markDirtyFrom(dataIndex, isHighlight = true) {
    if (this.lines.length === 0) {
      return;
    }

    this.setTotalLines(this.lines.length);
    this.indentationGuides?.invalidateAt?.(dataIndex);

    const renderStartIndex = this.renderStartIndex;
    const displayLineCount = this.getDisplayLineCount();
    const end = Math.min(displayLineCount, renderStartIndex + this.renderedLineCount);
    if (this.diffRows?.length || displayLineCount === this.lines.length) {
      for (let index = Math.max(dataIndex, renderStartIndex); index < end; index++)
        this.dirtyLines.add(this.lines[index]);
    } else {
      for (let displayIndex = renderStartIndex; displayIndex < end; displayIndex++) {
        const documentIndex = this.getDisplayRow(displayIndex)?.documentIndex;
        if (Number.isInteger(documentIndex) && documentIndex >= dataIndex)
          this.dirtyLines.add(this.lines[documentIndex]);
      }
    }

    if (isHighlight) {
      this.editor.highlightController.markDirtyFrom(dataIndex);
    }
  }

  markDirty(index) {
    if (this.lines.length === 0) {
      return;
    }

    this.setTotalLines(this.lines.length);
    this.indentationGuides?.invalidateAt?.(index);

    this.dirtyLines.add(this.lines[index]);

    this.editor.highlightController.markDirty(index);
  }

  getSlicedLine(line, lineNode = null, displayRow = null) {
    this.syncDiffRowCache();
    let index = lineNode?.getText?.() === line ? lineNode.getPositionIndex?.() : null;
    if (!index && displayRow && typeof TextPositionIndex === "function") {
      let cached = this.diffRowPositionIndexes.get(displayRow);
      if (
        !cached || cached.text !== line ||
        cached.index.tabWidth !== SETTINGS_GET("editor.tabWidth")
      ) {
        cached = {
          text: line,
          index: new TextPositionIndex(line, SETTINGS_GET("editor.tabWidth")),
        };
        this.diffRowPositionIndexes.set(displayRow, cached);
      }
      index = cached.index;
    }
    if (!index && typeof TextPositionIndex === "function")
      index = new TextPositionIndex(line, SETTINGS_GET("editor.tabWidth"));
    if (index) {
      const slice = {
        ...index.sliceVisualRange(this.offsetX, this.maxCharactersPerLine),
        visualLength: index.visualLength,
      };
      return slice;
    }

    const startChar = Math.min(this.offsetX, line.length);
    const endChar = Math.min(line.length, startChar + this.maxCharactersPerLine);
    return { text: line.slice(startChar, endChar), displayText: line.slice(startChar, endChar), startChar, endChar, segments: [], visualLength: line.length };
  }

  refreshOutput() {
    if (this.dirtyLines.size === 0) {
      return;
    }

    // Only rendered rows can produce DOM work. Avoid indexOf across the entire
    // file for each dirty line when editing near the end of a large document.
    const renderStartIndex = this.renderStartIndex;
    const end = Math.min(
      this.getDisplayLineCount(),
      renderStartIndex + this.renderedLineCount,
    );
    for (
      let displayIndex = renderStartIndex;
      displayIndex < end;
      displayIndex++
    ) {
      const documentIndex = this.diffRows?.length
        ? this.diffRows[displayIndex]?.documentIndex
        : displayIndex;
      if (this.dirtyLines.has(this.lines[documentIndex])) {
        this.refreshLineOutput(displayIndex - renderStartIndex);
      }
    }

    const firstEmptyIndex = Math.max(
      0,
      this.getDisplayLineCount() - renderStartIndex,
    );

    const outputLength = this.editor.output.children.length;

    for (
      let screenIndex = firstEmptyIndex;
      screenIndex < outputLength;
      screenIndex++
    ) {
      const child = this.editor.output.children[screenIndex];

      if (!child) {
        continue;
      }

      const childFast = this.getFastNode(child);
      childFast?.removeChildren();
      childFast?.removeAttribute("data-line");
    }

    this.dirtyLines.clear();
  }

  isLineOutputCurrent(child, displayRow, folded = this.isLineFolded(displayRow)) {
    if (!child || !displayRow) return false;

    const documentIndex = displayRow.documentIndex;
    const lineNode = documentIndex === null ? null : this.lines[documentIndex];
    const mappedDocumentIndex = documentIndex === null
      ? ""
      : String(documentIndex);
    const renderMeta = child.__nceRenderMeta;
    const tabWidth = typeof SETTINGS_GET === "function"
      ? SETTINGS_GET("editor.tabWidth")
      : 4;

    return child.dataset.line === mappedDocumentIndex &&
      renderMeta?.documentIndex === documentIndex &&
      renderMeta.lineNode === lineNode &&
      renderMeta.displayText === displayRow.text &&
      renderMeta.textVersion === (lineNode?.textVersion || 0) &&
      renderMeta.tokenVersion === (lineNode?.tokensVersion || 0) &&
      renderMeta.diffVersion === (lineNode?.diffVersion || 0) &&
      renderMeta.diffState === (displayRow.type || null) &&
      renderMeta.folded === folded &&
      renderMeta.horizontalOffset === this.offsetX &&
      renderMeta.maxCharactersPerLine === this.maxCharactersPerLine &&
      renderMeta.tabWidth === tabWidth;
  }

  isLineFolded(displayRow) {
    if (!Number.isInteger(displayRow?.documentIndex)) return false;
    const folding = this.editor.foldingController;
    return folding?.getRangeStartingAt?.(displayRow.documentIndex)?.collapsed === true &&
      folding?.isAvailable?.() === true;
  }

  refreshForVerticalScroll(previousStartIndex) {
    if (!this.editor.tabManager.activeFile) {
      this.indentationGuides?.clear?.();
      return;
    }
    if (this.editor.tabManager.activeFile.loadError) {
      this.indentationGuides?.clear?.();
      this.refresh();
      return;
    }

    if (this._renderStartIndex == null) {
      const prior = this.getRenderWindow(
        Number.isInteger(previousStartIndex)
          ? previousStartIndex
          : this.startIndex,
      );
      this._renderStartIndex = prior.start;
      this._renderedLineCount = prior.count;
      this._renderWindowTotalLines = this.getDisplayLineCount();
    }

    // Read the RAW cache (the window the DOM actually holds), not the
    // self-healing getters: once an edit changes the line count those getters
    // recompute the current window, erasing the scroll delta and skipping every
    // repaint while the DOM still shows the previous window.
    const previousRenderStart = this._renderStartIndex ?? this.startIndex;
    const previousRenderCount = this._renderedLineCount ?? 0;
    const staleWindow =
      this._renderWindowTotalLines !== this.getDisplayLineCount();
    const renderWindow = this.updateRenderWindow();
    const foldingController = this.editor.foldingController;
    if (foldingController?.getVisibleFolds?.().length) {
      const viewportRow = this.getDisplayRow(Math.max(0, Math.floor(this.startIndex)));
      if (Number.isSafeInteger(viewportRow?.documentIndex))
        foldingController.rememberViewportAnchor?.(viewportRow.documentIndex);
    }
    const delta = renderWindow.start - previousRenderStart;
    const children = this.editor.output.children;
    const rowCount = renderWindow.count;
    const newlyVisibleDocumentIndexes = [];
    const collectBlankRow = (displayRow) => {
      if (!Number.isInteger(displayRow?.documentIndex)) return;
      const lineNode = this.lines[displayRow.documentIndex];
      if (lineNode && lineNode.getTokens() === null &&
          lineNode.getText().trim() !== "")
        newlyVisibleDocumentIndexes.push(displayRow.documentIndex);
    };
    // A changed line count or a DOM/window row-count desync (e.g. an emptied
    // output) cannot be repaired by rotating existing rows; rebuild instead.
    const fullInit = staleWindow ||
      children.length !== rowCount ||
      previousRenderCount !== rowCount ||
      Math.abs(delta) >= rowCount;

    if (fullInit) {
      this.initLineOutput();
      for (let screenIndex = 0; screenIndex < rowCount; screenIndex++) {
        const displayRow = this.getDisplayRow(this.renderStartIndex + screenIndex);
        if (Number.isInteger(displayRow?.documentIndex))
          newlyVisibleDocumentIndexes.push(displayRow.documentIndex);
      }
    } else if (delta !== 0) {
      if (delta > 0) {
        for (let index = 0; index < delta; index++) {
          const first = this.editor.output.firstElementChild;
          if (!first) break;
          this.editor.output.appendChild(first);
        }
      } else {
        for (let index = 0; index < -delta; index++) {
          const last = this.editor.output.lastElementChild;
          const first = this.editor.output.firstElementChild;
          if (!last || !first) break;
          this.editor.output.insertBefore(last, first);
        }
      }

      this.editor.highlightController.lineNodes.clear();
      for (let screenIndex = 0; screenIndex < rowCount; screenIndex++) {
        const displayIndex = this.renderStartIndex + screenIndex;
        const displayRow = this.getDisplayRow(displayIndex);
        const child = this.editor.output.children[screenIndex];
        if (!child) continue;

        if (!displayRow || !this.isLineOutputCurrent(child, displayRow)) {
          this.refreshLineOutput(screenIndex);
        } else if (Number.isInteger(displayRow.documentIndex)) {
          this.editor.highlightController.setLineNode(
            displayRow.documentIndex,
            child,
          );
        }

        const row = this.editor.output.children[screenIndex];
        const rowFast = this.getFastNode(row);
        rowFast?.setTop(this.getLineTop(screenIndex));
        rowFast?.setDataset("displayLine", displayIndex);

        collectBlankRow(displayRow);
      }
    } else {
      // The render window can already cover the rows the viewport is scrolling
      // into: they were rendered as overscan while the viewport sat lower, so
      // the DOM rows are correct and the branch above never runs. Those rows
      // still never received tokens, and a restored scroll position leaves them
      // blank until something else asks for the range. Report whatever the
      // viewport now covers, not only the rows that were just rebuilt.
      const visibleEnd = Math.min(
        this.getDisplayLineCount(),
        Math.max(0, Math.floor(this.startIndex)) + this.getScrollViewportLines(),
      );
      for (
        let displayIndex = Math.max(0, Math.floor(this.startIndex));
        displayIndex < visibleEnd;
        displayIndex++
      ) {
        collectBlankRow(this.getDisplayRow(displayIndex));
      }
    }

    this.applyOutputTransform();

    if (delta !== 0 || fullInit) {
      this.refreshNumberLines(false, previousRenderStart);
    }

    this.editor.cursorController.updateCaretPosition();
    this.editor.selectController.refreshSelectionDOM();
    this.editor.multiCursorController?.refreshOverlays?.();
    this.editor.searchController.refreshSelectionDOM();
    this.editor.lspController?.refreshDiagnosticsOverlay?.();
    this.refreshIndentationGuides();

    if (newlyVisibleDocumentIndexes.length > 0)
      this.editor.highlightController.refreshForVerticalScroll(
        newlyVisibleDocumentIndexes,
      );
  }

  refreshHorizontalViewport() {
    const visibleCount = Math.min(
      this.renderedLineCount,
      this.getDisplayLineCount() - this.renderStartIndex,
      this.editor.output?.children?.length || 0,
    );
    for (let screenIndex = 0; screenIndex < visibleCount; screenIndex++)
      this.refreshLineOutput(screenIndex);
    this.editor.cursorController.updateCaretPosition();
    this.editor.selectController.refreshSelectPositions();
    this.editor.multiCursorController?.refreshOverlays?.();
    this.editor.searchController.refreshSelectionDOM();
    this.editor.lspController?.refreshDiagnosticsOverlay?.();
    this.refreshIndentationGuides();
  }

  refreshLineOutput(screenIndex) {
    if (screenIndex >= this.renderedLineCount) {
      return;
    }

    const displayIndex = this.renderStartIndex + screenIndex;
    const displayRow = this.getDisplayRow(displayIndex);

    const child = this.editor.output.children[screenIndex];

    if (!child) {
      return;
    }

    const childFast = this.getFastNode(child);

    if (!displayRow) {
      childFast?.removeChildren();
      childFast?.removeAttribute("data-line");

      return;
    }

    const documentIndex = displayRow.documentIndex;
    const lineNode = documentIndex === null ? null : this.lines[documentIndex];
    const fullText = displayRow.text;
    const folded = this.isLineFolded(displayRow);

    if (this.isLineOutputCurrent(child, displayRow, folded)) {
      if (documentIndex !== null)
        this.editor.highlightController.setLineNode(documentIndex, child);
      return;
    }

    let line = this.getSlicedLine(fullText, lineNode, displayRow);
    const mappedDocumentIndex =
      documentIndex === null ? "" : String(documentIndex);
    const mappingChanged = child.dataset.line !== mappedDocumentIndex;

    const tokenVersion = lineNode?.tokensVersion || 0;
    const diffVersion = lineNode?.diffVersion || 0;
    const renderMeta = child.__nceRenderMeta;
    const needsRender = mappingChanged || !renderMeta ||
      renderMeta.documentIndex !== documentIndex ||
      renderMeta.lineNode !== lineNode ||
      renderMeta.displayText !== fullText ||
      renderMeta.startChar !== line.startChar ||
      renderMeta.endChar !== line.endChar ||
      renderMeta.startVisual !== line.startVisual ||
      renderMeta.endVisual !== line.endVisual ||
      renderMeta.horizontalOffset !== this.offsetX ||
      renderMeta.maxCharactersPerLine !== this.maxCharactersPerLine ||
      renderMeta.tabWidth !== (typeof SETTINGS_GET === "function"
        ? SETTINGS_GET("editor.tabWidth")
        : 4) ||
      renderMeta.textVersion !== (lineNode?.textVersion || 0) ||
      renderMeta.tokenVersion !== tokenVersion ||
      renderMeta.diffVersion !== diffVersion ||
      renderMeta.diffState !== (displayRow.type || null) ||
      renderMeta.folded !== folded;

    if (needsRender) {
      let lineOBJ = this.createLineOBJ(line, screenIndex);

      if (!lineOBJ) {
        return;
      }

      const lineFast = this.getFastNode(lineOBJ);
      lineFast?.setDataset("line", documentIndex === null ? "" : documentIndex);
      lineFast?.setDataset("displayLine", displayIndex);
      lineFast?.setDataset("renderGeneration", this.renderGeneration);
      lineOBJ.__nceRenderMeta = {
        documentIndex,
        lineNode,
        displayText: fullText,
        startChar: line.startChar,
        endChar: line.endChar,
        startVisual: line.startVisual,
        endVisual: line.endVisual,
        horizontalOffset: this.offsetX,
        maxCharactersPerLine: this.maxCharactersPerLine,
        tabWidth: typeof SETTINGS_GET === "function"
          ? SETTINGS_GET("editor.tabWidth")
          : 4,
        textVersion: lineNode?.textVersion || 0,
        tokenVersion,
        diffVersion,
        diffState: displayRow.type || null,
        folded,
      };

      childFast?.replaceWith(lineOBJ);

      if (documentIndex !== null) {
        this.editor.highlightController.setLineNode(documentIndex, lineOBJ);
      }

    } else if (documentIndex !== null) {
      this.editor.highlightController.setLineNode(documentIndex, child);
    }
  }

  initLineOutput() {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    this.resetRenderWindow();
    this.updateRenderWindow();
    this.renderGeneration += 1;

    const fragment = document.createDocumentFragment();
    this.editor.highlightController.lineNodes.clear();

    const loadError = this.editor.tabManager.activeFile.loadError;
    if (loadError) {
      const message = document.createElement("div");
      message.className = "editor-load-error";
      message.textContent =
        loadError.code === "BINARY_FILE"
          ? "Binary file can't be opened"
          : loadError.code === "FILE_TOO_LARGE"
            ? "File is too large to be opened"
            : loadError.code === "GIT_DIFF_EMPTY"
              ? "No differences to show"
              : loadError.code === "GIT_DIFF_ERROR"
                ? "Git diff can't be shown"
                : "File can't be opened";
      fragment.appendChild(message);
      if (this.outputFast) this.outputFast.replaceChildren(fragment);
      else this.editor.output.replaceChildren(fragment);
      this.editor.highlightController.lineNodes.clear();
      return;
    }

    for (let i = 0; i < this.renderedLineCount; i++) {
      const displayIndex = this.renderStartIndex + i;
      const displayRow = this.getDisplayRow(displayIndex);

      let lineOBJ;

      if (!displayRow) {
        lineOBJ = this.createLineOBJ(null, i);
      } else {
        const documentIndex = displayRow.documentIndex;
        const fullText = displayRow.text;
        const lineNode = displayRow.documentIndex === null
          ? null
          : this.lines[displayRow.documentIndex];
        const line = this.getSlicedLine(fullText, lineNode, displayRow);
        const currentLineLength = line.visualLength ?? this.getViewTextLength(fullText);

        lineOBJ = this.createLineOBJ(line, i);

        const lineFast = this.getFastNode(lineOBJ);
        lineFast?.setDataset("line", documentIndex === null ? "" : documentIndex);
        lineFast?.setDataset("displayLine", displayIndex);
        lineFast?.setDataset("renderGeneration", this.renderGeneration);
        lineOBJ.__nceRenderMeta = {
          documentIndex,
          lineNode,
          displayText: fullText,
          startChar: line.startChar,
          endChar: line.endChar,
          startVisual: line.startVisual,
          endVisual: line.endVisual,
          horizontalOffset: this.offsetX,
          maxCharactersPerLine: this.maxCharactersPerLine,
          tabWidth: typeof SETTINGS_GET === "function"
            ? SETTINGS_GET("editor.tabWidth")
            : 4,
          textVersion: lineNode?.textVersion || 0,
          tokenVersion: lineNode?.tokensVersion || 0,
          diffVersion: lineNode?.diffVersion || 0,
          diffState: displayRow.type || null,
          folded: this.isLineFolded(displayRow),
        };

        if (documentIndex !== null) {
          this.editor.highlightController.setLineNode(documentIndex, lineOBJ);
        }
      }

      fragment.appendChild(lineOBJ);
    }

    this.editor.highlightController.markDirtyAll(true);

    if (this.outputFast) this.outputFast.replaceChildren(fragment);
    else this.editor.output.replaceChildren(fragment);
  }

  refreshNumberLines(updateWidth = true, previousRenderStart = null) {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    let children = this.editor.lineNumberOutput.children;

    const targetCount = this.getViewNumberLines();

    const diff = children.length - targetCount;

    if (diff > 0) {
      for (let i = 0; i < diff; i++) {
        this.getFastNode(this.editor.lineNumberOutput.lastElementChild)?.remove();
      }
    } else if (diff < 0) {
      const fragment = document.createDocumentFragment();

      const currentLength = children.length;

      for (let i = 0; i < diff * -1; i++) {
        const screenIndex = currentLength + i;

        const lNode = this.createNumberLineOBJ(
          screenIndex,
          this.renderStartIndex + screenIndex,
        );

        fragment.appendChild(lNode);
      }

      if (this.lineNumberFast) this.lineNumberFast.appendChild(fragment);
      else this.editor.lineNumberOutput.appendChild(fragment);
    }

    const delta = Number.isInteger(previousRenderStart)
      ? this.renderStartIndex - previousRenderStart
      : 0;
    const reuseRows = diff === 0 && delta !== 0 && Math.abs(delta) < targetCount;

    if (reuseRows) {
      this.shiftNumberLineRows(delta);
    }

    children = this.editor.lineNumberOutput.children;

    for (let i = 0; i < children.length; i++) {
      const enteringRow = reuseRows &&
        (delta > 0 ? i >= children.length - delta : i < -delta);
      this.syncNumberLineRow(
        children[i],
        i,
        this.renderStartIndex + i,
        !reuseRows || enteringRow,
      );
    }

    if (updateWidth) this.updateLineNumberWidth();
  }

  shiftNumberLineRows(delta) {
    const output = this.editor.lineNumberOutput;

    if (delta > 0) {
      for (let index = 0; index < delta; index++) {
        const first = output.firstElementChild;
        if (!first) break;
        output.appendChild(first);
      }
      return;
    }

    for (let index = 0; index < -delta; index++) {
      const last = output.lastElementChild;
      const first = output.firstElementChild;
      if (!last || !first) break;
      output.insertBefore(last, first);
    }
  }

  syncNumberLineRow(span, screenIndex, displayIndex, updateText = true) {
    const spanFast = this.getFastNode(span);
    if (!spanFast) return;

    spanFast.setTop(this.getLineTop(screenIndex));
    spanFast.setDataset("displayLine", displayIndex);

    if (!updateText) return;

    const displayRow = this.getDisplayRow(displayIndex);
    const number = displayRow
      ? Number.isInteger(displayRow.newLineNumber)
        ? displayRow.newLineNumber
        : Number.isInteger(displayRow.oldLineNumber)
          ? displayRow.oldLineNumber
          : displayRow.documentIndex === null
            ? ""
            : displayRow.documentIndex + 1
      : "";
    const numberNode = span.querySelector?.(".editor-line-number-value");
    if (numberNode) numberNode.textContent = number;
    else spanFast.setTextContent(number);
    spanFast.toggleClass("line-number-added", displayRow?.type === "added");
    spanFast.toggleClass("line-number-removed", displayRow?.type === "removed");

    const lineNumber = displayRow?.documentIndex === null
      ? ""
      : (displayRow?.documentIndex ?? "");
    spanFast.setDataset("line", lineNumber);
    spanFast.toggleClass("line-selected", displayRow?.documentIndex === this.index - 1);

    const foldButton = span.querySelector?.(".editor-fold-chevron");
    if (foldButton) {
      const foldRange = Number.isInteger(displayRow?.documentIndex)
        ? this.editor.foldingController?.getRangeStartingAt?.(displayRow.documentIndex)
        : null;
      const foldable = Boolean(foldRange && this.editor.foldingController?.isAvailable?.());
      foldButton.classList.toggle("is-foldable", foldable);
      foldButton.classList.toggle("is-folded", foldable && foldRange.collapsed);
      const foldButtonOpacity = foldable ? "1" : "";
      if (foldButton.style.opacity !== foldButtonOpacity)
        foldButton.style.opacity = foldButtonOpacity;
      spanFast.toggleClass("has-fold-chevron", foldable);
      foldButton.dataset.foldLine = foldable ? String(displayRow.documentIndex) : "";
      foldButton.tabIndex = foldable ? 0 : -1;
      foldButton.setAttribute("aria-hidden", foldable ? "false" : "true");
      if (foldable) {
        foldButton.setAttribute("aria-expanded", String(!foldRange.collapsed));
        foldButton.setAttribute("aria-label", foldRange.collapsed
          ? "Unfold code block at line " + (displayRow.documentIndex + 1)
          : "Fold code block at line " + (displayRow.documentIndex + 1));
      } else {
        foldButton.removeAttribute("aria-expanded");
        foldButton.removeAttribute("aria-label");
      }
    }
  }

  initNumberLines() {
    if (!this.editor.tabManager.activeFile) {
      return;
    }

    const fragment = document.createDocumentFragment();

    const l = this.getViewNumberLines();

    for (let i = 0; i < l; i++) {
      const lNode = this.createNumberLineOBJ(i, this.renderStartIndex + i);

      fragment.appendChild(lNode);
    }

    if (this.lineNumberFast) this.lineNumberFast.replaceChildren(fragment);
    else this.editor.lineNumberOutput.replaceChildren(fragment);

    this.updateLineNumberWidth();
  }

  createNumberLineOBJ(screenIndex, dataIndex) {
    const spanFast = this.editor.domManager.createFastElement("span");
    const span = spanFast.domNode;
    spanFast.addClass("line-el");
    spanFast.addClass("editor-el");

    const foldButton = document.createElement("button");
    foldButton.className = "editor-fold-chevron";
    foldButton.type = "button";
    foldButton.tabIndex = -1;
    foldButton.setAttribute("aria-hidden", "true");
    foldButton.setAttribute("aria-label", "Fold code block");
    const icon = document.createElement("span");
    icon.className = "editor-fold-chevron-icon";
    icon.setAttribute("aria-hidden", "true");
    foldButton.appendChild(icon);

    const number = document.createElement("span");
    number.className = "editor-line-number-value";
    span.append(number, foldButton);

    this.syncNumberLineRow(span, screenIndex, dataIndex);

    return span;
  }

  calculateLineNumberWidth() {
    const file = this.editor.tabManager.activeFile;
    const loadingState = file?.loadingState;
    const knownTotalLines = loadingState?.status === "loading"
      ? Math.max(
        this.lines.length,
        Number.isSafeInteger(loadingState.expectedTotalLines)
          ? loadingState.expectedTotalLines
          : 0,
      )
      : Math.max(
        this.lines.length,
        Number.isSafeInteger(file?.totalLines) ? file.totalLines : 0,
      );
    const maxDigits = Math.max(1, knownTotalLines).toString().length;
    const characterWidth = Number.isFinite(this.editor.letterSize) &&
      this.editor.letterSize > 0
      ? this.editor.letterSize
      : 10.8;

    // Line numbers use the editor's real monospace character metric. Keep
    // the CSS right offset (10px) plus a small breathing gap in the gutter.
    // Diff views reserve an extra column for the +/- change markers.
    const markerExtra = file?.isDiffView === true ? 14 : 0;
    const foldingExtra = this.editor.foldingController?.isAvailable?.(file) ? 18 : 0;
    return Math.max(50, Math.ceil(maxDigits * characterWidth) + 15 + markerExtra + foldingExtra);
  }

  updateLineNumberWidth() {
    const width = this.calculateLineNumberWidth();
    if (width === this.lastLineNumberWidth) return width;

    this.lastLineNumberWidth = width;
    this.lineNumberFast?.setWidth(width);

    this.editor.updateBaseX(width);
    return width;
  }

  getVisibleTokens(tokens, slicedLine) {
    if (!tokens || !slicedLine) return null;
    const startChar = slicedLine.startChar || 0;
    const endChar = slicedLine.endChar ?? (startChar + slicedLine.text.length);
    const displayText = slicedLine.displayText ?? slicedLine.text;
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const token = tokens[mid];
      if ((token.column - 1) + token.value.length <= startChar) low = mid + 1;
      else high = mid;
    }

    const visible = [];
    const sourceSegments = slicedLine.segments?.length ? slicedLine.segments : null;
    if (!sourceSegments) {
      for (let index = low; index < tokens.length; index++) {
        const token = tokens[index];
        const tokenStart = (Number(token.column) || 1) - 1;
        if (tokenStart >= endChar) break;
        const tokenEnd = tokenStart + String(token.value || "").length;
        const from = Math.max(startChar, tokenStart);
        const to = Math.min(endChar, tokenEnd);
        if (from >= to) continue;
        const displayStart = from - startChar;
        visible.push({
          ...token,
          value: displayText.slice(displayStart, displayStart + (to - from)),
          column: displayStart + 1,
        });
      }
      return visible;
    }

    let tokenIndex = low;
    for (const segment of sourceSegments) {
      while (tokenIndex < tokens.length) {
        const token = tokens[tokenIndex];
        const tokenEnd = token.column - 1 + String(token.value || "").length;
        if (tokenEnd > segment.realStart) break;
        tokenIndex++;
      }
      for (let index = tokenIndex; index < tokens.length; index++) {
        const token = tokens[index];
        const tokenStart = (Number(token.column) || 1) - 1;
        if (tokenStart >= segment.realEnd) break;
        const tokenEnd = tokenStart + String(token.value || "").length;
        const from = Math.max(segment.realStart, tokenStart);
        const to = Math.min(segment.realEnd, tokenEnd);
        if (from >= to) continue;
        const value = displayText.slice(segment.displayStart, segment.displayEnd);
        const previous = visible[visible.length - 1];
        if (
          previous && previous._sourceToken === token &&
          previous.column - 1 + previous.value.length === segment.displayStart
        ) {
          previous.value += value;
        } else {
          visible.push({ ...token, value, column: segment.displayStart + 1, _sourceToken: token });
        }
      }
    }
    return visible.map(({ _sourceToken, ...token }) => token);
  }

  createLineOBJ(slicedLine, screenIndex) {
    const displayIndex = this.renderStartIndex + screenIndex;
    const displayRow = this.getDisplayRow(displayIndex);
    const lineNode =
      displayRow?.documentIndex === null
        ? null
        : this.lines[displayRow?.documentIndex];
    const displayText = slicedLine?.displayText ?? slicedLine?.text ?? displayRow?.text ?? "";
    const diffSegments =
      displayRow?.type === "removed" &&
      this.editor.tabManager.activeFile?.isDiffView !== true
        ? [{ type: "removed", text: displayText }]
        : this.getVisibleDiffSegments(lineNode?.diffSegments, slicedLine);
    const diffState = displayRow?.type || null;
    const tokens = lineNode?.getTokens();
    const visibleTokens = this.getVisibleTokens(tokens, slicedLine);

    const lineOBJ = this.editor.writerController.textToOBJ(
      displayText,
      visibleTokens,
      diffSegments,
    );

    const folded = this.isLineFolded(displayRow);
    if (folded) {
      const indicator = document.createElement("button");
      indicator.className = "editor-fold-indicator";
      indicator.type = "button";
      indicator.textContent = "…";
      indicator.dataset.foldLine = String(displayRow.documentIndex);
      indicator.setAttribute("aria-label", "Unfold code block at line " + (displayRow.documentIndex + 1));
      const startVisual = Number.isFinite(slicedLine?.startVisual)
        ? slicedLine.startVisual
        : this.offsetX;
      const lineEndVisual = Number.isFinite(slicedLine?.visualLength)
        ? slicedLine.visualLength
        : this.getViewTextLength(displayText) + startVisual;
      indicator.style.left = (lineEndVisual - startVisual) *
        this.editor.letterSize + 4 + "px";
      lineOBJ.appendChild(indicator);
    }

    if (diffState) {
      this.getFastNode(lineOBJ)?.addClass(`line-${diffState}`);
    }

    const lineFast = this.getFastNode(lineOBJ);
    lineFast?.setStyle("position", "absolute");
    lineFast?.setTop(this.getLineTop(screenIndex));
    lineFast?.setLeft(0);

    return lineOBJ;
  }

  getVisibleDiffSegments(segments, slicedLine) {
    if (!Array.isArray(segments) || segments.length === 0 || !slicedLine)
      return null;
    const start = slicedLine.startChar || 0;
    const end = slicedLine.endChar ?? (start + slicedLine.text.length);
    this.diffSegmentOffsetCache ||= new WeakMap();
    let cached = this.diffSegmentOffsetCache.get(segments);
    if (!cached || cached.count !== segments.length) {
      const starts = [];
      let offset = 0;
      for (const segment of segments) {
        starts.push(offset);
        offset += String(segment.text ?? "").length;
      }
      cached = { count: segments.length, starts, ends: offset };
      this.diffSegmentOffsetCache.set(segments, cached);
    }
    if (slicedLine.segments?.length) {
      let segmentIndex = 0;
      let low = 0;
      let high = segments.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const segmentEnd = cached.starts[mid] + String(segments[mid].text ?? "").length;
        if (segmentEnd <= start) low = mid + 1;
        else high = mid;
      }
      segmentIndex = low;
      const visible = [];
      for (const source of slicedLine.segments) {
        while (segmentIndex < segments.length) {
          const sourceEnd = cached.starts[segmentIndex] + String(segments[segmentIndex].text ?? "").length;
          if (sourceEnd > source.realStart) break;
          segmentIndex++;
        }
        const text = slicedLine.displayText.slice(source.displayStart, source.displayEnd);
        if (!text) continue;
        const type = segments[segmentIndex]?.type;
        const previous = visible[visible.length - 1];
        if (previous && previous.type === type) previous.text += text;
        else visible.push({ type, text });
      }
      return visible.length ? visible : null;
    }

    let low = 0;
    let high = segments.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const segmentEnd = cached.starts[mid] + String(segments[mid].text ?? "").length;
      if (segmentEnd <= start) low = mid + 1;
      else high = mid;
    }
    const visible = [];
    let offset = cached.starts[low] || 0;
    for (let index = low; index < segments.length; index++) {
      const segment = segments[index];
      const text = String(segment.text ?? "");
      const from = Math.max(start, offset);
      const to = Math.min(end, offset + text.length);
      if (from < to)
        visible.push({ ...segment, text: text.slice(from - offset, to - offset) });
      offset += text.length;
      if (offset >= end) break;
    }
    return visible.length && visible.map((segment) => segment.text).join("") === slicedLine.text
      ? visible
      : null;
  }

  getLineOBJ(row) {
    return this.editor.output.children[row - 1];
  }

  getLineNumberOBJ(dataIndex) {
    const displayIndex = this.getDisplayIndexForDocument(dataIndex);
    if (!Number.isInteger(displayIndex)) return null;
    const screenIndex = displayIndex - this.renderStartIndex;

    if (
      screenIndex >= 0 &&
      screenIndex < this.editor.lineNumberOutput.children.length
    ) {
      return this.editor.lineNumberOutput.children[screenIndex];
    }

    return null;
  }

  getWordsOBJ(row) {
    if (row === undefined) {
      return;
    }

    const l = this.getLineOBJ(row);

    return l ? l.children : undefined;
  }

  getWordOBJ(row, index) {
    if (row == null || index == null) {
      return;
    }

    const l = this.getLineOBJ(row);

    if (!l) {
      return;
    }

    return l.children[index];
  }

  refresh(forcedInit = false, { deferScrollerRefresh = false } = {}) {
    if (!this.editor.tabManager.activeFile) {
      this.indentationGuides?.clear?.();
      return;
    }

    if (this.editor.tabManager.activeFile.loadError) {
      this.indentationGuides?.clear?.();
      this.renderLoadError();
      return;
    }
    this.lineNumberFast?.setDisplay("block");
    this.outputFast?.setDisplay("block");
    this.outputFast?.removeClass("editor-load-error-output");
    this.selectOutputFast?.setDisplay("block");
    this.searchOutputFast?.setDisplay("block");

    if (this.lines.length === 0) {
      this.lines = [new LineNode("")];
    }

    // The model may have shrunk since the last frame. Clamp before choosing
    // dirty rows so the DOM is always projected from the current viewport.
    let needsInit = forcedInit;
    if (this.outputScroller.clampScrollState()) {
      this.editor.highlightController.lineNodes.clear();
      this.resetRenderWindow();
      this.markDirtyAll();
      needsInit = true;
    } else if (!needsInit) {
      // The document can grow or shrink without a scroll event. Recompute the
      // render window so the rendered rows keep covering the viewport.
      const previousStart = this._renderStartIndex;
      const previousCount = this._renderedLineCount;
      const next = this.updateRenderWindow();
      if (next.start !== previousStart || next.count !== previousCount ||
          this.editor.output.children.length !== next.count) {
        this.editor.highlightController.lineNodes.clear();
        this.dirtyLines.clear();
        needsInit = true;
      }
    }

    if (this.index !== this.editor.cursorController.row) {
      this.index = this.editor.cursorController.row;
    }

    if (needsInit) {
      this.initLineOutput();
    } else {
      this.refreshOutput();
    }

    this.refreshNumberLines();
    this.updateLineNumberWidth();

    this.outputScroller.updateNbItem();
    this.outputScroller.refresh({ deferScrollerRefresh });
    this.applyScrollTransform();

    this.editor.cursorController.updateCaretPosition();

    this.editor.selectController.refreshSelectionDOM();
    this.editor.multiCursorController?.refreshOverlays?.();

    this.editor.searchController.refreshSelectionDOM();
    this.editor.lspController?.refreshDiagnosticsOverlay?.();

    this.editor.highlightController.refresh();
    this.refreshIndentationGuides();
  }

  onClickNumberLine(e) {
    try {
      const lineElement = e.target?.closest?.(".line-el") || e.target;
      const i = parseInt(lineElement?.dataset?.line, 10);

      if (isNaN(i)) {
        return;
      }

      const isLineSelected = this.editor.selectController.hasLineSelection?.(i) ??
        this.editor.selectController.selectedLines.has(i);

      this.editor.selectController.unSelectAll();

      if (!isLineSelected) {
        this.editor.selectController.selectLine(i, true);
      } else {
        this.editor.cursorController.setCursorPosition(i + 1, 0);
      }
    } catch (error) {
      console.error(error);
    }
  }

  hide() {
    this.lineNumberFast?.removeChildren();
    this.outputFast?.removeChildren();
    this.lineNumberFast?.setDisplay("none");
    this.outputFast?.setDisplay("none");
    this.editor.cursorController?.caretFast?.setDisplay("none");
    this.selectOutputFast?.removeChildren();

    // The guide canvas is its own layer, above the editor surface, so hiding
    // the text layers does not clear it. With no active file the guides would
    // stay painted over the empty menu: clear them with everything else.
    this.indentationGuides?.clear?.();

    this.outputScroller.hide();
  }

  renderLoadError() {
    const file = this.editor.tabManager.activeFile;
    if (!file?.loadError) return;

    this.lineNumberFast?.removeChildren();
    this.lineNumberFast?.setDisplay("none");
    this.outputFast?.setDisplay("block");
    this.outputFast?.addClass("editor-load-error-output");
    this.outputFast?.removeChildren();

    const message = this.editor.domManager.createFastElement("div");
    message.setClassName("editor-load-error");
    message.setTextContent(
      file.loadError.code === "BINARY_FILE"
        ? "Binary file can't be opened"
        : file.loadError.code === "FILE_TOO_LARGE"
          ? "File is too large to be opened"
          : "File can't be opened",
    );
    this.outputFast?.appendChild(message);

    this.selectOutputFast?.removeChildren();
    this.selectOutputFast?.setDisplay("none");
    this.secondarySelectionFast?.setDisplay("none");
    this.secondaryCaretFast?.setDisplay("none");
    this.searchOutputFast?.removeChildren();
    this.searchOutputFast?.setDisplay("none");
    this.editor.cursorController?.caretFast?.setDisplay("none");
    this.outputScroller.hide();
  }

  show() {
    if (this.editor.tabManager.activeFile?.loadError) {
      this.renderLoadError();
      return;
    }
    this.lineNumberFast?.setDisplay("block");
    this.outputFast?.setDisplay("block");
    this.selectOutputFast?.setDisplay("block");
    this.secondarySelectionFast?.setDisplay("block");
    this.secondaryCaretFast?.setDisplay("block");
    this.searchOutputFast?.setDisplay("block");
    this.outputFast?.removeClass("editor-load-error-output");

    this.editor.cursorController?.caretFast?.setDisplay("block");

    this.outputScroller.show();

    if (!this.editor.isOnRefresh) {
      this.initLineOutput();

      this.initNumberLines();

      this.editor.highlightController.refresh();
    }
  }
}
