/**
 * Version Manager scroller: the custom scrollbar for one of its two pages.
 *
 * The manager used to scroll with the browser's own bar on `.nce-vm-main`,
 * which drew a native bar that ignores the app's scroller styling and could
 * not be driven by the shared scroller manager. This replaces it.
 *
 * There are two instances, one per page, because the two pages are different
 * surfaces with their own scroll position and their own content:
 *
 * - the catalog, the grid of every environment card;
 * - the detail page, the "more details" view of the selected environment.
 *
 * Both live in the same slot (`.nce-vm-main`), so only one is ever on screen.
 * The inactive one is suspended: it keeps its scroll position and stops
 * listening, so switching pages costs nothing and the hidden page never draws
 * a bar over the visible one.
 *
 * It is a view over a viewport. It does not own the content, it does not
 * decide when a page is rendered, and it never touches the DOM inside: it
 * reads the viewport's scroll metrics and writes `scrollTop` back.
 */

class VersionManagerScroller {
  constructor(editor, viewport, host, content) {
    this.editor = editor;
    this.viewport = viewport;
    this.host = host;
    this.content = content;
    this.vScroller = null;
    this.mutationObserver = null;
    this.resizeObserver = null;
    this.observerMetricsInvalid = false;
    this.suspended = false;
    this.viewportListenerAttached = false;
    /**
     * Where this page was left, kept across a hide.
     *
     * A `display: none` element loses its scroll position in the browser, and
     * the two pages take turns being hidden. Reading `scrollTop` back after the
     * page returns would therefore land somewhere else (the ratio gets
     * recomputed against a zero-height viewport in between). The position is
     * captured on the way out and written back on the way in, so returning to a
     * page puts the user exactly where they left it.
     */
    this.savedScrollTop = 0;
    /** True while a restored position is being re-applied after a layout. */
    this.restoring = false;
    this.onViewportScroll = () => this.syncFromViewport();
    /**
     * The user taking over ends a restore.
     *
     * A restore writes `scrollTop` itself, so the scroll events it causes look
     * exactly like a user scroll. A wheel, a pointer press or a key press is
     * the honest signal that the reader has moved on and the saved position
     * should stop being forced.
     */
    this.onUserIntent = () => { this.restoring = false; };

    const manager = editor?.scrollerManager;
    if (!manager || !viewport || !host) return;

    this.vScroller = manager.createScroller(
      host,
      manager.VERTICAL_TYPE,
      false,
    );
    this.vScroller.wheelTarget = viewport;
    this.vScroller.onRefresh = () => {};
    this.vScroller.calcIsActive = () =>
      viewport.scrollHeight > viewport.clientHeight + 1;
    this.vScroller.calculProp = () => viewport.scrollHeight > 0
      ? Math.min(100, (viewport.clientHeight / viewport.scrollHeight) * 100)
      : 100;
    this.vScroller.onScroll = (ratio) => {
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollTop = Math.round(Math.max(0, Math.min(1, ratio)) * maxScroll);
    };
    this.vScroller.onScrollEnd = () => this.syncFromViewport();
    manager.addScroller(this.vScroller);

    this.attachViewportListener();
    if (typeof MutationObserver === "function" && content) {
      this.mutationObserver = new MutationObserver(() =>
        this.scheduleObserverRefresh(),
      );
      this.mutationObserver.observe(content, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver((entries) => {
        this.scheduleObserverRefresh({
          invalidateMetrics: entries?.some((entry) => entry.target === viewport),
        });
      });
      this.resizeObserver.observe(viewport);
      if (content) this.resizeObserver.observe(content);
    }
  }

  /** True when this scroller has a bar to drive. */
  get ready() {
    return Boolean(this.vScroller);
  }

  attachViewportListener() {
    if (!this.viewport || this.viewportListenerAttached) return;
    this.viewport.addEventListener("scroll", this.onViewportScroll, { passive: true });
    this.viewport.addEventListener("wheel", this.onUserIntent, { passive: true });
    this.viewport.addEventListener("pointerdown", this.onUserIntent, { passive: true });
    this.viewport.addEventListener("keydown", this.onUserIntent, { passive: true });
    this.viewportListenerAttached = true;
  }

  detachViewportListener() {
    if (!this.viewport || !this.viewportListenerAttached) return;
    this.viewport.removeEventListener("scroll", this.onViewportScroll);
    this.viewport.removeEventListener("wheel", this.onUserIntent);
    this.viewport.removeEventListener("pointerdown", this.onUserIntent);
    this.viewport.removeEventListener("keydown", this.onUserIntent);
    this.viewportListenerAttached = false;
  }

  scheduleObserverRefresh({ invalidateMetrics = false } = {}) {
    if (!this.vScroller || this.suspended) return false;
    this.observerMetricsInvalid ||= invalidateMetrics;
    const manager = this.editor.scrollerManager;
    if (!manager?.scheduleObserverRefresh) {
      const shouldInvalidate = this.observerMetricsInvalid;
      this.observerMetricsInvalid = false;
      this.refresh({ invalidateMetrics: shouldInvalidate });
      return true;
    }
    return manager.scheduleObserverRefresh(this, () => {
      const shouldInvalidate = this.observerMetricsInvalid;
      this.observerMetricsInvalid = false;
      this.refresh({ invalidateMetrics: shouldInvalidate });
    });
  }

  /**
   * Describe the page as items so the wheel moves by pixels.
   *
   * `Scroller.handleWheel` converts a wheel delta into a ratio through
   * `nbItem * heightByItem`, the content span. Left at zero it falls back to a
   * heuristic strength and the wheel moves by feel rather than by pixels.
   */
  syncMetrics() {
    if (!this.vScroller || !this.viewport) return false;
    const rows = this.content?.childElementCount || 0;
    this.vScroller.nbItem = rows;
    this.vScroller.heightByItem = rows > 0
      ? this.viewport.scrollHeight / rows
      : 0;
    return true;
  }

  syncFromViewport({ invalidateMetrics = false } = {}) {
    if (!this.vScroller || this.suspended) return;
    // A scroll event fired by the restore itself must not be read as the user
    // moving away from the saved position.
    if (this.restoring && this.viewport) {
      this.viewport.scrollTop = this.savedScrollTop;
    }
    // Only a page that is really on screen may update the saved position. A
    // hidden element reports `scrollTop` 0, so a stray scroll event while the
    // page is cached would otherwise overwrite where the user left it. During a
    // restore the value read back is the clamped one, because the page has not
    // been laid out yet, so it must not replace the position being restored.
    if (!this.restoring && this.isVisible()) {
      this.savedScrollTop = this.viewport.scrollTop;
    }
    const maxScroll = Math.max(
      0,
      this.viewport.scrollHeight - this.viewport.clientHeight,
    );
    this.vScroller.setScrollRatio(
      maxScroll > 0 ? this.viewport.scrollTop / maxScroll : 0,
    );
    const manager = this.editor.scrollerManager;
    if (invalidateMetrics && manager?.invalidateScroller) {
      manager.invalidateScroller(this.vScroller);
    } else if (manager?.refreshScroller) {
      manager.refreshScroller(this.vScroller);
    } else this.vScroller.refresh();
  }

  refresh({ invalidateMetrics = false } = {}) {
    if (this.suspended) return;
    invalidateMetrics ||= this.observerMetricsInvalid;
    this.editor.scrollerManager?.cancelObserverRefresh?.(this);
    this.observerMetricsInvalid = false;
    this.syncMetrics();
    this.syncFromViewport({ invalidateMetrics });
    // The page may have grown since the last attempt: try again while the
    // restore is still running.
    if (this.restoring && this.viewport) {
      this.viewport.scrollTop = this.savedScrollTop;
    }
  }

  /** True when this page is the one on screen. */
  isVisible() {
    if (!this.viewport) return false;
    if (this.viewport.hidden) return false;
    return this.viewport.clientHeight > 0;
  }

  /**
   * Put the page back where it was left.
   *
   * Writing `scrollTop` in the same frame the content was replaced is too
   * early: the browser has not laid the page out yet, so the value is clamped
   * to the current scroll range and the page lands part-way. The page then
   * keeps growing for a while (the grid measures itself, icons arrive), so the
   * range widens after the first attempt.
   *
   * The position is therefore re-applied every frame until it sticks. Giving up
   * is decided on progress, not on a frame count: as long as the page is still
   * growing the restore keeps trying, and it only stops once the range has
   * stopped changing and the target still does not fit. A wheel, a click or a
   * key press ends the restore at once: that is the reader taking over.
   */
  restoreSavedScroll() {
    if (!this.viewport || this.savedScrollTop <= 0) {
      this.restoring = false;
      return false;
    }
    this.restoring = true;
    // The target is captured once. Reading it back from `savedScrollTop` would
    // pick up a clamped value written by a scroll event mid-restore.
    const target = this.savedScrollTop;
    const schedule = this.editor?.domManager?.requestFrame ||
      (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
    const maxScroll = () => Math.max(
      0,
      this.viewport.scrollHeight - this.viewport.clientHeight,
    );
    const apply = () => {
      if (!this.restoring || !this.viewport) return false;
      this.viewport.scrollTop = target;
      // The value stuck only if the page is tall enough to hold it.
      return Math.abs(this.viewport.scrollTop - target) <= 1;
    };
    const finish = () => {
      this.restoring = false;
      this.syncFromViewport({ invalidateMetrics: true });
    };
    if (apply()) {
      finish();
      return true;
    }
    if (!schedule) {
      finish();
      return true;
    }
    let lastRange = maxScroll();
    let stalledFrames = 0;
    let frames = 0;
    const step = () => {
      if (!this.restoring || !this.viewport) return;
      frames += 1;
      if (apply()) {
        finish();
        return;
      }
      const range = maxScroll();
      stalledFrames = range > lastRange ? 0 : stalledFrames + 1;
      lastRange = range;
      // Stop once the page has stopped growing and still cannot hold the
      // position, or after a hard deadline so the loop can never run forever.
      if (stalledFrames >= 30 || frames >= 120) {
        finish();
        return;
      }
      schedule(step);
    };
    schedule(step);
    return true;
  }

  /** Put this page back at the top, discarding where it was left. */
  resetScroll() {
    this.savedScrollTop = 0;
    if (this.viewport) this.viewport.scrollTop = 0;
    if (this.vScroller && !this.suspended) this.syncFromViewport({ invalidateMetrics: true });
    return true;
  }

  suspend() {
    if (!this.vScroller || this.suspended) return;
    // Capture before the element is hidden: this is the last honest reading.
    if (this.isVisible()) this.savedScrollTop = this.viewport.scrollTop;
    this.suspended = true;
    this.editor.scrollerManager?.cancelObserverRefresh?.(this);
    this.observerMetricsInvalid = false;
    this.detachViewportListener();
    this.mutationObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.editor.scrollerManager?.deactivateScroller?.(this.vScroller);
  }

  resume() {
    if (!this.vScroller || !this.suspended) return;
    this.suspended = false;
    // Restore mode starts before anything reads the page back: the content was
    // just re-inserted, so `scrollTop` is clamped and must not be mistaken for
    // where the user left the page.
    this.restoring = this.savedScrollTop > 0;
    this.editor.scrollerManager?.activateScroller?.(this.vScroller, {
      deferRefresh: true,
    });
    this.attachViewportListener();
    if (this.content) {
      this.mutationObserver?.observe(this.content, { childList: true, subtree: true });
    }
    this.resizeObserver?.observe(this.viewport);
    if (this.content) this.resizeObserver?.observe(this.content);
    // The element lost its position while hidden, so put it back before the
    // bar reads the metrics.
    if (this.viewport) this.viewport.scrollTop = this.savedScrollTop;
    this.refresh({ invalidateMetrics: true });
    this.restoreSavedScroll();
  }

  destroy() {
    this.editor.scrollerManager?.cancelObserverRefresh?.(this);
    this.observerMetricsInvalid = false;
    this.suspend();
    this.detachViewportListener();
    this.mutationObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.mutationObserver = null;
    this.resizeObserver = null;
    const manager = this.editor.scrollerManager;
    if (manager?.destroyScroller) manager.destroyScroller(this.vScroller);
    else this.vScroller?.destroy?.();
    this.vScroller = null;
    this.viewport = null;
    this.content = null;
  }
}
