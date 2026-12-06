const LSP_MEMBER_COMPLETION_KIND_ORDER = new Map([
  [2, 0], [5, 1], [10, 2], [20, 3], [21, 4], [6, 5],
]);
const LSP_COMPLETION_NAVIGATION_KEYS = new Set([
  "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageDown", "PageUp", "Enter", "Tab",
]);

function copyCompletionAnchor(rect) {
  if (!rect) return null;
  const { left, right, top, bottom } = rect;
  if (![left, right, top, bottom].every(Number.isFinite)) return null;
  return { left, right, top, bottom };
}

class LspCompletionWidget {
  constructor(editor) {
    this.editor = editor;
    this.element = document.createElement("div");
    this.element.className = "lsp-completion";
    this.element.hidden = true;
    this.element.setAttribute("role", "listbox");
    this.element.setAttribute("aria-label", "Suggestions");
    this.viewport = document.createElement("div");
    this.viewport.className = "lsp-completion-view";
    this.viewport.setAttribute("role", "presentation");
    this.element.appendChild(this.viewport);
    editor.mainSection?.appendChild(this.element);
    this.vScroller = null;
    this.items = [];
    this.filtered = [];
    this.visibleItems = [];
    this.selectedIndex = 0;
    this.selectionWasExplicit = false;
    this.rowByIdentity = new Map();
    this.emptyItem = null;
    this.prefix = "";
    this.session = null;
    this.onAccept = null;
    this.onChange = null;
    this.onDismiss = null;
    this.anchorRect = null;
  }

  get isVisible() {
    return this.element.hidden === false;
  }

  show({
    items,
    prefix,
    session,
    onAccept,
    onChange,
    onDismiss,
    anchorRect,
    preserveSelection = false,
  }) {
    const previousIdentity = preserveSelection && this.selectionWasExplicit
      ? this.getSelectionIdentity(this.visibleItems[this.selectedIndex])
      : null;
    this.items = Array.isArray(items) ? items : [];
    this.prefix = prefix || "";
    this.session = session || null;
    this.onAccept = onAccept || null;
    this.onChange = onChange || null;
    this.onDismiss = onDismiss || null;
    this.anchorRect = copyCompletionAnchor(anchorRect);
    this.selectedIndex = 0;
    this.selectionWasExplicit = Boolean(previousIdentity);
    this.element.hidden = false;
    this.viewport.scrollTop = 0;
    this.filter({ preferredIdentity: previousIdentity });
    this.position();
    this.ensureScroller();
    this.refreshScroller();
  }

  setPrefix(prefix) {
    const preferredIdentity = this.selectionWasExplicit
      ? this.getSelectionIdentity(this.visibleItems[this.selectedIndex])
      : null;
    this.prefix = prefix || "";
    this.filter({ preferredIdentity });
    if (!this.visibleItems.length && !this.prefix) this.hide();
  }

  position(anchorRect) {
    if (anchorRect) this.anchorRect = copyCompletionAnchor(anchorRect);
    if (!this.anchorRect) return;
    LspPopover.positionElement(this.element, this.editor, this.anchorRect, {
      minWidth: 220,
      maxWidth: 360,
      maxHeight: 280,
      gap: 4,
    });
  }

  filter({ preferredIdentity = null } = {}) {
    this.filtered = this.rankItems(this.items, this.prefix, this.session)
      .slice(0, 100)
      .map((entry) => entry.item);
    this.visibleItems = this.filtered;
    const preferredIndex = this.findPreferredIndex(preferredIdentity);
    if (preferredIndex >= 0) {
      this.selectedIndex = preferredIndex;
    } else {
      this.selectedIndex = 0;
      this.selectionWasExplicit = false;
    }
    this.render();
    this.onChange?.(this.visibleItems, this.prefix);
  }

  getItemText(item) {
    return String(typeof item?.filterText === "string" ? item.filterText : item?.label || "");
  }

  getMatchingPrefix(item, fallbackPrefix, session) {
    const start = item?.textEdit?.range?.start;
    const end = item?.textEdit?.range?.end;
    const file = session?.file;
    if (!file || !Number.isSafeInteger(start?.line) || !Number.isSafeInteger(start?.character) ||
        !Number.isSafeInteger(end?.line) || !Number.isSafeInteger(end?.character) ||
        start.line !== file.row - 1 || end.line !== file.row - 1 || start.character < 0 ||
        end.character < file.column || start.character > file.column) {
      return fallbackPrefix;
    }
    const line = file.lines?.[file.row - 1]?.getText?.() || "";
    return line.slice(start.character, file.column);
  }

  splitSegments(value) {
    const segments = [];
    let start = -1;
    let index = 0;
    let previous = "";
    for (const character of value) {
      const wordCharacter = /[\p{L}\p{N}$]/u.test(character);
      const camelBoundary = index > 0 && /[\p{Ll}\p{N}]/u.test(previous) &&
        /\p{Lu}/u.test(character);
      if (!wordCharacter) {
        if (start >= 0) segments.push(value.slice(start, index));
        start = -1;
      } else {
        if (start < 0) start = index;
        else if (camelBoundary) {
          segments.push(value.slice(start, index));
          start = index;
        }
      }
      index += character.length;
      previous = character;
    }
    if (start >= 0) segments.push(value.slice(start));
    return segments;
  }

  segmentMatch(candidate, prefix) {
    const query = this.splitSegments(prefix);
    const segments = this.splitSegments(candidate);
    if (!query.length || query.length > segments.length) return null;
    let segmentIndex = 0;
    let firstMatch = -1;
    let caseSensitive = true;
    for (const part of query) {
      let found = false;
      while (segmentIndex < segments.length) {
        const segment = segments[segmentIndex++];
        if (segment.startsWith(part)) {
          if (firstMatch < 0) firstMatch = segmentIndex - 1;
          found = true;
          break;
        }
        if (segment.toLowerCase().startsWith(part.toLowerCase())) {
          caseSensitive = false;
          if (firstMatch < 0) firstMatch = segmentIndex - 1;
          found = true;
          break;
        }
      }
      if (!found) return null;
    }
    return { rank: 3, distance: firstMatch * 2 + (caseSensitive ? 0 : 1) };
  }

  fuzzyDistance(candidate, prefix) {
    if (prefix.length < 2) return null;
    const haystack = candidate.toLowerCase();
    const needle = prefix.toLowerCase();
    let cursor = 0;
    let first = -1;
    let previous = -1;
    let gaps = 0;
    for (const character of needle) {
      const found = haystack.indexOf(character, cursor);
      if (found < 0) return null;
      if (first < 0) first = found;
      if (previous >= 0) gaps += found - previous - 1;
      previous = found;
      cursor = found + 1;
    }
    if (gaps > Math.max(2, prefix.length)) return null;
    return first + gaps;
  }

  matchRank(candidate, prefix) {
    if (!prefix) return { rank: 0, distance: 0 };
    if (candidate === prefix) return { rank: 0, distance: 0 };
    if (candidate.startsWith(prefix)) return { rank: 1, distance: 0 };
    if (candidate.toLowerCase().startsWith(prefix.toLowerCase())) return { rank: 2, distance: 0 };
    const segmentMatch = this.segmentMatch(candidate, prefix);
    if (segmentMatch !== null) return segmentMatch;
    const partialIndex = candidate.toLowerCase().indexOf(prefix.toLowerCase());
    if (partialIndex >= 0) return { rank: 5, distance: partialIndex };
    const distance = this.fuzzyDistance(candidate, prefix);
    return distance === null ? null : { rank: 6, distance };
  }

  getItemIdentity(item) {
    if (!item) return "";
    return JSON.stringify([this.getStableItemIdentity(item), item.detail || ""]);
  }

  getStableItemIdentity(item) {
    if (!item) return "";
    return JSON.stringify([
      item.source || "",
      item.label || "",
      item.kind ?? null,
      typeof item.filterText === "string" ? item.filterText : "",
      typeof item.insertText === "string" ? item.insertText : "",
      item.insertTextFormat ?? 1,
      item.textEdit || null,
      item.additionalTextEdits || [],
    ]);
  }

  getSelectionIdentity(item) {
    return { full: this.getItemIdentity(item), stable: this.getStableItemIdentity(item) };
  }

  findPreferredIndex(identity) {
    if (!identity) return -1;
    if (typeof identity === "string")
      return this.visibleItems.findIndex((item) => this.getItemIdentity(item) === identity);
    const exactIndex = this.visibleItems.findIndex((item) =>
      this.getItemIdentity(item) === identity.full);
    if (exactIndex >= 0) return exactIndex;
    const matching = [];
    this.visibleItems.forEach((item, index) => {
      if (this.getStableItemIdentity(item) === identity.stable) matching.push(index);
    });
    return matching.length === 1 ? matching[0] : -1;
  }

  compareText(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  contextKindRank(item, session) {
    const file = session?.file;
    const line = file?.lines?.[file.row - 1]?.getText?.() || "";
    const memberAccess = session?.triggerCharacter === "." ||
      (Number.isSafeInteger(session?.triggerColumn) && line[session.triggerColumn - 1] === ".");
    if (!memberAccess) return 0;
    return LSP_MEMBER_COMPLETION_KIND_ORDER.get(item?.kind) ?? 10;
  }

  rankItems(items, prefix = "", session = null) {
    return (Array.isArray(items) ? items : [])
      .map((item, index) => {
        if (!item || typeof item !== "object") return null;
        const candidate = this.getItemText(item);
        const itemPrefix = this.getMatchingPrefix(item, prefix, session);
        const match = this.matchRank(candidate, itemPrefix);
        return match ? { item, index, match, itemPrefix } : null;
      })
      .filter(Boolean)
      .sort((left, right) => {
        if (left.match.rank !== right.match.rank) return left.match.rank - right.match.rank;
        if (left.match.distance !== right.match.distance) return left.match.distance - right.match.distance;
        if (left.item.preselect !== right.item.preselect)
          return left.item.preselect === true ? -1 : 1;
        if (left.item.source === right.item.source && left.item.sortText && right.item.sortText &&
            left.item.sortText !== right.item.sortText) {
          return this.compareText(left.item.sortText, right.item.sortText);
        }
        const leftRelevance = Number.isFinite(left.item.relevance) ? left.item.relevance : 0;
        const rightRelevance = Number.isFinite(right.item.relevance) ? right.item.relevance : 0;
        if (leftRelevance !== rightRelevance) return rightRelevance - leftRelevance;
        const kindDifference = this.contextKindRank(left.item, session) -
          this.contextKindRank(right.item, session);
        if (kindDifference) return kindDifference;
        const leftText = this.getItemText(left.item).toLowerCase();
        const rightText = this.getItemText(right.item).toLowerCase();
        return this.compareText(leftText, rightText) || left.index - right.index;
      });
  }

  ensureScroller() {
    if (this.vScroller) return this.vScroller;
    const manager = this.editor.scrollerManager;
    if (!manager?.createScroller) return null;
    const scroller = manager.createScroller(
      this.element,
      manager.VERTICAL_TYPE,
      false,
      { compact: true },
    );
    scroller.wheelTarget = this.viewport;
    scroller.calculProp = () => {
      const scrollHeight = this.viewport.scrollHeight;
      const clientHeight = this.viewport.clientHeight;
      if (scrollHeight <= 0 || scrollHeight <= clientHeight) return 100;
      return (clientHeight / scrollHeight) * 100;
    };
    scroller.calcIsActive = () =>
      this.viewport.scrollHeight > this.viewport.clientHeight + 1;
    scroller.onScroll = (ratio) => {
      const maxScroll = Math.max(
        0,
        this.viewport.scrollHeight - this.viewport.clientHeight,
      );
      this.viewport.scrollTop = ratio * maxScroll;
    };
    this.vScroller = scroller;
    manager.addScroller(scroller);
    return scroller;
  }

  refreshScroller() {
    const scroller = this.vScroller;
    if (!scroller || this.element.hidden) return;
    const maxScroll = Math.max(
      0,
      this.viewport.scrollHeight - this.viewport.clientHeight,
    );
    scroller.setScrollRatio(maxScroll > 0 ? this.viewport.scrollTop / maxScroll : 0);
    const manager = this.editor.scrollerManager;
    if (manager?.refreshScroller) {
      manager.refreshScroller(scroller, {
        forceMetrics: true,
        measureInactive: true,
      });
    } else {
      scroller.refreshMetrics();
      scroller.refresh();
    }
  }

  render() {
    const retained = new Set(this.items.map((item) => this.getItemIdentity(item)));
    for (const [identity, row] of this.rowByIdentity) {
      if (retained.has(identity)) continue;
      row.remove();
      this.rowByIdentity.delete(identity);
    }
    if (!this.visibleItems.length) {
      if (!this.emptyItem) {
        this.emptyItem = document.createElement("div");
        this.emptyItem.className = "lsp-completion-empty";
        this.emptyItem.textContent = "No suggestions";
      }
      this.reconcileRows([this.emptyItem]);
      this.refreshScroller();
      return;
    }
    const rows = [];
    this.visibleItems.forEach((item, index) => {
      const identity = this.getItemIdentity(item);
      let row = this.rowByIdentity.get(identity);
      if (!row) {
        row = document.createElement("div");
        row.className = "lsp-completion-item";
        const label = document.createElement("span");
        label.className = "lsp-completion-label";
        row.appendChild(label);
        row.addEventListener("mousedown", (event) => {
          event.preventDefault();
          const itemIndex = Number(row.dataset.index);
          if (!Number.isSafeInteger(itemIndex)) return;
          this.selectedIndex = itemIndex;
          this.selectionWasExplicit = true;
          this.acceptSelected();
        });
        this.rowByIdentity.set(identity, row);
      }
      row.classList.toggle("is-selected", index === this.selectedIndex);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", index === this.selectedIndex ? "true" : "false");
      row.dataset.index = String(index);
      const label = row.querySelector(".lsp-completion-label");
      label.textContent = item.label;
      const annotation = this.completionDescription(item);
      let description = row.querySelector(".lsp-completion-annotation");
      if (annotation) {
        if (!description) {
          description = document.createElement("span");
          description.className = "lsp-completion-annotation";
          row.appendChild(description);
        }
        description.textContent = annotation;
      } else {
        description?.remove();
      }
      rows.push(row);
    });
    this.reconcileRows(rows);
    this.scrollSelectedIntoView();
    this.refreshScroller();
  }

  reconcileRows(rows) {
    let current = this.viewport.firstChild;
    for (const row of rows) {
      if (row === current) {
        current = current.nextSibling;
      } else {
        this.viewport.insertBefore(row, current);
      }
    }
    while (current) {
      const next = current.nextSibling;
      current.remove();
      current = next;
    }
  }

  completionDescription(item) {
    const detail = typeof item?.detail === "string" ? item.detail : "";
    if (!detail) return "";
    const method = /^\((?:method|function|constructor)\)\s+(.+)$/.exec(detail);
    if (method || [2, 3, 4].includes(item?.kind)) {
      const signature = method ? method[1] : detail;
      const open = signature.indexOf("(");
      const owner = (open >= 0 ? signature.slice(0, open) : signature).trim();
      const parts = owner.split(".").filter(Boolean);
      return parts.length > 1 ? parts[parts.length - 2] : "";
    }
    const colon = detail.indexOf(": ");
    if (colon < 0) return "";
    return this.summarizeType(detail.slice(colon + 2));
  }

  summarizeType(type) {
    const compact = String(type || "").replace(/\s+/g, " ").trim();
    if (!compact) return "";
    const constructed = /\bnew\s*\([^)]*\)\s*(?::|=>)\s*([^;]+)/.exec(compact);
    if (constructed) return constructed[1].trim();
    if (compact.startsWith("{")) return "object";
    return compact.slice(0, 60);
  }

  scrollSelectedIntoView() {
    const row = this.element.querySelector(`[data-index="${this.selectedIndex}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }

  move(delta) {
    if (!this.visibleItems.length) return;
    this.selectedIndex = (this.selectedIndex + delta + this.visibleItems.length) % this.visibleItems.length;
    this.selectionWasExplicit = true;
    this.render();
  }

  handleKeyDown(event) {
    if (!this.isVisible) return false;
    if (event.isComposing || event.keyCode === 229) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.hide();
      return true;
    }
    // Enter commits the current suggestion, including in passive mode. If it
    // falls through, the editor inserts a newline and dismisses the list.
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey &&
        !event.metaKey && !event.altKey && this.visibleItems.length) {
      event.preventDefault();
      event.stopPropagation();
      this.acceptSelected();
      return true;
    }
    if (this.session?.interactionMode !== "explicit") {
      // Automatic suggestions are passive. Let the editor keep its normal
      // keyboard behavior, and dismiss the list before navigation can move the
      // caret into a context the list no longer describes.
      if (LSP_COMPLETION_NAVIGATION_KEYS.has(event.key)) this.hide();
      return false;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      if (LSP_COMPLETION_NAVIGATION_KEYS.has(event.key)) this.hide();
      return false;
    }
    if (!this.visibleItems.length) {
      if (LSP_COMPLETION_NAVIGATION_KEYS.has(event.key)) this.hide();
      return false;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      this.move(1);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      this.move(-1);
      return true;
    }
    if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      event.stopPropagation();
      this.move(event.key === "PageDown" ? 10 : -10);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      this.acceptSelected();
      return true;
    }
    return false;
  }

  acceptSelected() {
    const item = this.visibleItems[this.selectedIndex];
    if (!item) return;
    const session = this.session;
    const accept = this.onAccept;
    this.hide("accept");
    accept?.(item, session);
  }

  hide(reason = "dismiss") {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.viewport.replaceChildren();
    this.viewport.scrollTop = 0;
    this.vScroller?.setScrollRatio(0);
    this.visibleItems = [];
    this.items = [];
    this.rowByIdentity.clear();
    this.selectionWasExplicit = false;
    this.session = null;
    this.anchorRect = null;
    this.onAccept = null;
    this.onChange = null;
    this.onDismiss?.(reason);
  }

  destroy() {
    const manager = this.editor.scrollerManager;
    if (manager?.destroyScroller) manager.destroyScroller(this.vScroller);
    else this.vScroller?.destroy?.();
    this.vScroller = null;
    this.element.remove();
  }
}
