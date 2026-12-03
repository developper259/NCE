class LspPopover {
  constructor(editor, className = "lsp-popover") {
    this.editor = editor;
    this.element = document.createElement("div");
    this.element.className = className;
    this.element.hidden = true;
    this.element.setAttribute("role", "dialog");
    editor.mainSection?.appendChild(this.element);
    this.anchor = null;
  }

  get isVisible() {
    return this.element.hidden === false;
  }

  setContent(content) {
    this.element.replaceChildren();
    if (content instanceof Node) this.element.appendChild(content);
    else if (typeof content === "string") this.element.textContent = content;
  }

  showAt(clientX, clientY, options = {}) {
    this.anchor = {
      left: clientX,
      right: clientX,
      top: clientY,
      bottom: clientY,
    };
    this.positionOptions = { ...options };
    this.element.hidden = false;
    this.reposition();
  }

  reposition(anchor = null) {
    if (anchor) this.anchor = anchor;
    if (this.element.hidden || !this.anchor) return false;
    LspPopover.positionElement(
      this.element,
      this.editor,
      this.anchor,
      this.positionOptions,
    );
    return true;
  }

  hide() {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.element.replaceChildren();
    this.anchor = null;
    this.positionOptions = null;
  }

  destroy() {
    this.element.remove();
  }

  static getViewportBounds(editor, margin = 8) {
    const root = editor?.mainSection?.getBoundingClientRect?.();
    if (!root) return null;
    const editorRect = editor.editorOBJ?.getBoundingClientRect?.() || root;
    const viewportWidth = typeof window !== "undefined" && Number.isFinite(window.innerWidth)
      ? window.innerWidth
      : root.right;
    const viewportHeight = typeof window !== "undefined" && Number.isFinite(window.innerHeight)
      ? window.innerHeight
      : root.bottom;
    const left = Math.max(root.left, editorRect.left, 0) + margin;
    const top = Math.max(root.top, editorRect.top, 0) + margin;
    const right = Math.min(root.right, editorRect.right, viewportWidth) - margin;
    const bottom = Math.min(root.bottom, editorRect.bottom, viewportHeight) - margin;
    if (right <= left || bottom <= top) return null;
    return { root, left, top, right, bottom, width: right - left, height: bottom - top };
  }

  static calculatePosition({
    root,
    viewport,
    anchor,
    width,
    height,
    maxWidth = 560,
    maxHeight = 480,
    placement = "below",
    align = "left",
    gap = 6,
    margin = 8,
  }) {
    if (!root || !viewport || !anchor) return null;
    const leftBound = Math.max(root.left, viewport.left) + margin;
    const topBound = Math.max(root.top, viewport.top) + margin;
    const rightBound = Math.min(root.right, viewport.right) - margin;
    const bottomBound = Math.min(root.bottom, viewport.bottom) - margin;
    const availableWidth = Math.max(0, rightBound - leftBound);
    const availableHeight = Math.max(0, bottomBound - topBound);
    if (!availableWidth || !availableHeight) return null;

    const constrainedWidth = Math.min(Math.max(0, maxWidth), availableWidth);
    const belowTop = anchor.bottom + gap;
    const aboveBottom = anchor.top - gap;
    const belowSpace = Math.max(0, bottomBound - belowTop);
    const aboveSpace = Math.max(0, aboveBottom - topBound);
    const heightLimit = Math.min(Math.max(0, maxHeight), availableHeight);
    const fitsBelow = height <= Math.min(heightLimit, belowSpace);
    const fitsAbove = height <= Math.min(heightLimit, aboveSpace);
    let side = placement === "above" ? "above" : "below";

    if (side === "below" && !fitsBelow && fitsAbove) side = "above";
    else if (side === "above" && !fitsAbove && fitsBelow) side = "below";
    else if (!fitsAbove && !fitsBelow && aboveSpace > belowSpace) side = "above";

    const sideSpace = side === "above" ? aboveSpace : belowSpace;
    const effectiveMaxHeight = Math.min(heightLimit, sideSpace);
    const popupHeight = Math.min(height, effectiveMaxHeight);
    let left = align === "right" ? anchor.right - width : anchor.left;
    left = Math.max(leftBound, Math.min(left, rightBound - Math.min(width, constrainedWidth)));
    const top = side === "above"
      ? Math.max(topBound, aboveBottom - popupHeight)
      : Math.min(belowTop, bottomBound - popupHeight);

    return {
      left: left - root.left,
      top: top - root.top,
      maxWidth: constrainedWidth,
      maxHeight: effectiveMaxHeight,
      placement: side,
    };
  }

  static positionElement(element, editor, anchor, {
    width = null,
    minWidth = 0,
    maxWidth = 560,
    maxHeight = 480,
    placement = "below",
    align = "left",
    gap = 6,
    margin = 8,
    avoid = [],
  } = {}) {
    const bounds = LspPopover.getViewportBounds(editor, 0);
    if (!bounds) return false;

    const widthLimit = Math.min(maxWidth, Math.max(0, bounds.width - margin * 2));
    const heightLimit = Math.min(maxHeight, Math.max(0, bounds.height - margin * 2));
    const minWidthLimit = Math.min(minWidth, widthLimit);
    element.style.boxSizing = "border-box";
    element.style.maxWidth = `${Math.round(widthLimit)}px`;
    element.style.maxHeight = `${Math.round(heightLimit)}px`;
    element.style.minWidth = minWidthLimit > 0 ? `${Math.round(minWidthLimit)}px` : "0px";
    element.style.width = width === null
      ? "max-content"
      : `${Math.round(Math.min(width, widthLimit))}px`;

    const avoidRects = (Array.isArray(avoid) ? avoid : [avoid])
      .filter((target) => target && target.hidden !== true)
      .map((target) => target.getBoundingClientRect?.() || target)
      .filter((rect) => rect && rect.width > 0 && rect.height > 0);
    const oppositeSide = placement === "above" ? "below" : "above";
    const oppositeAlign = align === "right" ? "left" : "right";
    const candidates = avoidRects.length
      ? [
        [placement, align],
        [oppositeSide, align],
        [placement, oppositeAlign],
        [oppositeSide, oppositeAlign],
      ]
      : [[placement, align]];
    const choosePosition = (popup) => {
      let best = null;
      let bestScore = Number.POSITIVE_INFINITY;
      for (const [candidateSide, candidateAlign] of candidates) {
        const candidate = LspPopover.calculatePosition({
          root: bounds.root,
          viewport: bounds,
          anchor,
          width: popup.width,
          height: popup.height,
          maxWidth: widthLimit,
          maxHeight,
          placement: candidateSide,
          align: candidateAlign,
          gap,
          margin,
        });
        if (!candidate) continue;
        const left = bounds.root.left + candidate.left;
        const top = bounds.root.top + candidate.top;
        const right = left + popup.width;
        const bottom = top + Math.min(popup.height, candidate.maxHeight);
        const overlap = avoidRects.reduce((area, rect) => {
          const widthOverlap = Math.max(0, Math.min(right, rect.right) - Math.max(left, rect.left));
          const heightOverlap = Math.max(0, Math.min(bottom, rect.bottom) - Math.max(top, rect.top));
          return area + widthOverlap * heightOverlap;
        }, 0);
        const area = Math.max(1, popup.width * Math.min(popup.height, candidate.maxHeight));
        const deviation = (candidate.placement === placement ? 0 : 0.02) +
          (candidateAlign === align ? 0 : 0.02);
        const score = overlap / area + deviation;
        if (score < bestScore) {
          best = { position: candidate, placement: candidate.placement, align: candidateAlign };
          bestScore = score;
        }
      }
      return best;
    };

    let popup = element.getBoundingClientRect();
    let selected = choosePosition(popup);
    if (!selected) return false;
    element.style.maxHeight = `${Math.max(1, Math.floor(selected.position.maxHeight))}px`;
    popup = element.getBoundingClientRect();
    const position = LspPopover.calculatePosition({
      root: bounds.root,
      viewport: bounds,
      anchor,
      width: popup.width,
      height: popup.height,
      maxWidth: widthLimit,
      maxHeight: selected.position.maxHeight,
      placement: selected.placement,
      align: selected.align,
      gap,
      margin,
    });
    if (!position) return false;
    element.style.left = `${Math.round(position.left)}px`;
    element.style.top = `${Math.round(position.top)}px`;
    return true;
  }
}
