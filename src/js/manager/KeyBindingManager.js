class KeyBindingManager {
  constructor(e) {
    this.editor = e;
    this.isComposing = false;
    this.nativePasteQueues = new WeakMap();
    this.terminalTabActions = new Set([
      "new_file",
      "new_terminal",
      "close_file",
      "close_all_file",
      "next_tab",
      "previous_tab",
    ]);
    this.terminalEditActions = new Set([
      "copy",
      "cut",
      "paste",
      "select_all",
      "undo",
      "redo",
    ]);
  }

  /**
   * Resolve a configured accelerator against the live command state. Legacy
   * defaults contain two collisions (Run/Reload and Stop/Code Actions); an
   * enabled command wins, with configuration order breaking any remaining tie.
   */
  resolveBinding(shortcut) {
    const normalized = CONFIG_KEYBINDING_NORMALIZE(shortcut);
    const candidates = (USERCONFIG_KEYBINDING || []).filter((item) =>
      typeof item.key === "string" &&
      CONFIG_KEYBINDING_NORMALIZE(item.key) === normalized,
    );
    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0];
    return candidates.find((item) =>
      (this.editor.keyBinding?.isMenuActionEnabled?.(item.action) ??
        this.editor.keyBinding?.isActionEnabled?.(item.action)) === true,
    ) || candidates[0];
  }

  /** The configured shortcut only when this action currently owns its key. */
  getEffectiveShortcut(action) {
    const binding = (USERCONFIG_KEYBINDING || []).find((item) => item.action === action);
    if (!binding || typeof binding.key !== "string") return null;
    return this.resolveBinding(binding.key)?.action === action ? binding.key : null;
  }

  isNativeInputTarget(target) {
    if (!target) return false;

    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return true;
    }

    if (target instanceof HTMLElement && target.isContentEditable) {
      return true;
    }

    if (
      target instanceof Element &&
      target.closest(
        "input, textarea, select, [contenteditable='true'], [contenteditable='']",
      )
    ) {
      return true;
    }

    return false;
  }

  /**
   * The editor's own input surface, as opposed to a real control elsewhere in
   * the UI (search box, dialog field). It stands in for the editor, so editor
   * commands must still reach the editor while it has focus.
   */
  isEditorInputTarget(target) {
    return Boolean(target?.closest?.(".native-text-input"));
  }

  isAgentMessageTarget(target) {
    return (
      target instanceof Element &&
      Boolean(
        target.closest(
          ".agent-sidebar-messages, .agent-sidebar, .sidebar, [data-sidebar]",
        ),
      )
    );
  }

  isTerminalContext(target) {
    return Boolean(
      target?.closest?.(
        ".terminal-panel, .bottom-panel-terminal-actions-slot",
      ),
    );
  }

  async copyNativeSelection() {
    const selection = window.getSelection?.();
    const text = selection?.toString?.() || "";
    if (!text) return false;
    try {
      if (document.execCommand?.("copy")) return true;
    } catch (error) {
      // Fall through to the asynchronous clipboard API.
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      if (typeof window.api?.writeClipboardText === "function") {
        await window.api.writeClipboardText(text);
        return true;
      }
      console.error("Sidebar selection copy error:", error);
      return false;
    }
  }

  bindEditor(key, e) {
    // Special handling for space character - treat as normal character even if it's a keybinding
    if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (this.editor.tabManager.activeFile) {
        const handled = this.editor.smartTypingController?.handleCharacter(
          e.key,
          e,
        );
        if (!handled) {
          this.editor.writerController.write(e.key);
        }
      }
    } else if (CONFIG_KEYBINDING_CONTAINSKEY(key)) {
      this.editor.keyBinding.exec(this.resolveBinding(key), e);
    } else if (
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) &&
      CONFIG_KEYBINDING_CONTAINSKEY(e.key)
    ) {
      this.editor.keyBinding.exec(this.resolveBinding(e.key), e);
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (
        this.editor.tabManager.activeFile &&
        (e.key.length == 1 || e.key === " ")
      ) {
        const handled = this.editor.smartTypingController?.handleCharacter(
          e.key,
          e,
        );
        if (!handled) {
          this.editor.writerController.write(e.key);
        }
      }
    }

    e.preventDefault();
    e.stopPropagation();
  }

  bind(key, e) {
    if (CONFIG_KEYBINDING_CONTAINSKEY(key)) {
      const item = this.resolveBinding(key);

      if (item?.in_editor === false) {
        this.editor.keyBinding.exec(item, e);
      }

      e.preventDefault();
      e.stopPropagation();
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === " ") {
      // Handle space when editor is not selected
      if (this.editor.tabManager.activeFile) {
        this.editor.writerController.write(e.key);
      }
      e.preventDefault();
      e.stopPropagation();
    }
  }

  getShortcutKey(eventKey, e) {
    let key = "";
    if (["Control", "Meta", "Shift", "Alt"].includes(eventKey)) return eventKey;
    if (eventKey === " ") eventKey = "Space";
    if (e.ctrlKey) key += "Ctrl+";
    if (e.metaKey) key += "Meta+";
    if (e.shiftKey) key += "Shift+";
    if (e.altKey) key += "Alt+";
    return key + eventKey;
  }

  isPrintableKey(key) {
    return typeof key === "string" && Array.from(key).length === 1;
  }

  isNativeTextInput(element) {
    if (element instanceof HTMLTextAreaElement) return true;
    if (!(element instanceof HTMLInputElement)) return false;
    return ["text", "search", "password", "tel", "url"].includes(
      String(element.type || "text").toLowerCase(),
    );
  }

  isNativeContentEditable(element) {
    return element instanceof HTMLElement && element.isContentEditable === true;
  }

  isNativeActionTargetFocused(element) {
    if (document.activeElement === element) return true;
    return (
      this.isNativeContentEditable(element) &&
      this.isFocusedWithin(element, document.activeElement)
    );
  }

  canEditNativeInput(element) {
    return (
      (this.isNativeTextInput(element) ||
        this.isNativeContentEditable(element)) &&
      element.disabled !== true &&
      element.readOnly !== true
    );
  }

  isFunctionShortcut(shortcutKey) {
    const key = String(shortcutKey || "").split("+").pop()?.toLowerCase();
    return /^f(?:[1-9]|1\d|2[0-4])$/.test(key || "");
  }

  canDispatchTerminalShortcut(event, shortcutKey) {
    // Alt can produce regular text in terminal input on many keyboard layouts.
    // Function keys are non-textual and remain usable as configured shortcuts.
    return event.ctrlKey || event.metaKey || this.isFunctionShortcut(shortcutKey);
  }

  bindNativeInput(key, e) {
    if (e.getModifierState?.("AltGraph")) return false;

    // Printable keys always belong to the focused control unless the user
    // explicitly presses Control or Command. This keeps configured Space,
    // Shift+Space, Alt+Space, and single-letter shortcuts from eating text.
    if (
      this.isPrintableKey(e.key) &&
      !e.ctrlKey &&
      !e.metaKey
    ) return false;

    if (
      [
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        "Backspace",
        "Delete",
        "Enter",
        "Tab",
      ].includes(e.key) &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      return false;
    }
    if (!CONFIG_KEYBINDING_CONTAINSKEY(key)) return false;
    const item = this.resolveBinding(key);
    if (item?.in_editor !== false) {
      if (!this.executeNativeInputAction(item?.action, e.target)) return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    this.editor.keyBinding.exec(item, e);
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  captureNativeInputContext(element) {
    let selectionStart = null;
    let selectionEnd = null;
    let editableSelection = null;
    if (
      this.isNativeTextInput(element)
    ) {
      try {
        selectionStart = element.selectionStart;
        selectionEnd = element.selectionEnd;
      } catch (error) {
        // Unsupported input types are filtered before paste is scheduled.
      }
    } else {
      editableSelection = this.captureEditableSelection(element);
    }

    return {
      element,
      activeElement: document.activeElement,
      isConnected: element.isConnected !== false,
      value: typeof element.value === "string" ? element.value : null,
      selectionStart,
      selectionEnd,
      editableSelection,
      disabled: element.disabled === true,
      readOnly: element.readOnly === true,
      isContentEditable: element.isContentEditable === true,
    };
  }

  captureEditableSelection(element) {
    const selection = window.getSelection?.();
    if (!selection) return null;

    const contains = (node) =>
      Boolean(node && (node === element || element.contains?.(node)));
    const ranges = [];
    let belongsToElement =
      selection.rangeCount > 0 &&
      contains(selection.anchorNode) &&
      contains(selection.focusNode);

    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      const capturedRange = {
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
      };
      ranges.push(capturedRange);
      if (
        !contains(capturedRange.startContainer) ||
        !contains(capturedRange.endContainer)
      ) {
        belongsToElement = false;
      }
    }

    return {
      anchorNode: selection.anchorNode,
      anchorOffset: selection.anchorOffset,
      focusNode: selection.focusNode,
      focusOffset: selection.focusOffset,
      ranges,
      belongsToElement,
    };
  }

  editableSelectionsEqual(left, right) {
    if (!left || !right) return left === right;
    return (
      left.anchorNode === right.anchorNode &&
      left.anchorOffset === right.anchorOffset &&
      left.focusNode === right.focusNode &&
      left.focusOffset === right.focusOffset &&
      left.belongsToElement === right.belongsToElement &&
      left.ranges.length === right.ranges.length &&
      left.ranges.every((range, index) => {
        const other = right.ranges[index];
        return (
          range.startContainer === other.startContainer &&
          range.startOffset === other.startOffset &&
          range.endContainer === other.endContainer &&
          range.endOffset === other.endOffset
        );
      })
    );
  }

  isFocusedWithin(element, activeElement) {
    return Boolean(
      activeElement &&
        (activeElement === element || element.contains?.(activeElement)),
    );
  }

  nativeInputContextsEqual(left, right) {
    return Boolean(
      left &&
        right &&
        left.element === right.element &&
        left.activeElement === right.activeElement &&
        left.value === right.value &&
        left.selectionStart === right.selectionStart &&
        left.selectionEnd === right.selectionEnd &&
        this.editableSelectionsEqual(
          left.editableSelection,
          right.editableSelection,
        ) &&
        left.disabled === right.disabled &&
        left.readOnly === right.readOnly &&
        left.isContentEditable === right.isContentEditable,
    );
  }

  isNativeInputContextCurrent(context) {
    if (!context?.element || context.element.isConnected === false) return false;
    const element = context.element;
    if (element.disabled === true || element.readOnly === true) return false;
    if (
      context.isContentEditable &&
      (!context.editableSelection?.belongsToElement ||
        !this.isFocusedWithin(element, document.activeElement))
    ) return false;
    return this.nativeInputContextsEqual(
      context,
      this.captureNativeInputContext(element),
    );
  }

  async readNativeClipboardText() {
    let browserError;
    try {
      if (typeof navigator?.clipboard?.readText !== "function") {
        throw new Error("Clipboard text reading is unavailable");
      }
      return await navigator.clipboard.readText();
    } catch (error) {
      browserError = error;
    }

    if (typeof window.api?.readClipboardText === "function") {
      try {
        return await window.api.readClipboardText();
      } catch (ipcError) {
        const error = this.createNativePasteError("clipboard-read", ipcError);
        error.browserError = browserError;
        throw error;
      }
    }

    throw this.createNativePasteError("clipboard-read", browserError);
  }

  createNativePasteError(stage, cause) {
    const error = new Error(
      stage === "clipboard-read"
        ? "Unable to read text from the clipboard"
        : "Unable to insert clipboard text into the focused field",
    );
    error.stage = stage;
    error.cause = cause;
    return error;
  }

  reportNativePasteError(error) {
    const readingClipboard = error?.stage === "clipboard-read";
    const message = readingClipboard
      ? "Impossible de lire le texte du presse-papiers."
      : "Impossible d’insérer le texte dans le champ sélectionné.";
    this.editor.notificationManager?.error?.("Échec du collage", message, {
      source: "native-input-clipboard",
    });
    console.error("Native input paste failed:", error);
  }

  scheduleNativeInputPaste(element) {
    const context = this.captureNativeInputContext(element);
    if (
      context.isContentEditable &&
      (!context.editableSelection?.belongsToElement ||
        !this.isFocusedWithin(element, context.activeElement))
    ) return false;
    let queue = this.nativePasteQueues.get(element);
    if (!queue) {
      queue = { tail: Promise.resolve(), pending: [] };
      this.nativePasteQueues.set(element, queue);
    }

    const job = {
      expectedContext: context,
      clipboardResult: this.readNativeClipboardText().then(
        (text) => ({ ok: true, text }),
        (error) => ({ ok: false, error }),
      ),
    };
    queue.pending.push(job);

    const operation = queue.tail.then(() =>
      this.applyNativeInputPaste(queue, job),
    );
    queue.tail = operation
      .catch((error) => {
        this.reportNativePasteError(error);
      })
      .then(() => {
        const index = queue.pending.indexOf(job);
        if (index !== -1) queue.pending.splice(index, 1);
        if (queue.pending.length === 0) this.nativePasteQueues.delete(element);
      });
    return true;
  }

  async applyNativeInputPaste(queue, job) {
    if (!this.isNativeInputContextCurrent(job.expectedContext)) return;
    const clipboard = await job.clipboardResult;
    if (!this.isNativeInputContextCurrent(job.expectedContext)) return;
    if (!clipboard.ok) throw clipboard.error;
    const { text } = clipboard;

    const { element } = job.expectedContext;
    try {
      if (this.isNativeTextInput(element)) {
        const { selectionStart, selectionEnd } = job.expectedContext;
        const start = selectionStart ?? element.value.length;
        const end = selectionEnd ?? start;
        element.setRangeText(text, start, end, "end");
        element.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        if (document.execCommand("insertText", false, text) !== true) {
          throw new Error("insertText command returned false");
        }
      }
    } catch (error) {
      throw this.createNativePasteError("insert", error);
    }

    const updatedContext = this.captureNativeInputContext(element);
    for (const pendingJob of queue.pending) {
      if (
        pendingJob !== job &&
        this.nativeInputContextsEqual(
          pendingJob.expectedContext,
          job.expectedContext,
        )
      ) {
        pendingJob.expectedContext = updatedContext;
      }
    }
  }

  executeNativeInputAction(action, target) {
    const element =
      target instanceof Element
        ? target.closest(
            "input, textarea, select, [contenteditable='true'], [contenteditable='']",
          )
        : null;
    if (!element) return false;

    const isTextInput = this.isNativeTextInput(element);
    const isContentEditable = this.isNativeContentEditable(element);
    if (["copy", "cut", "undo", "redo"].includes(action)) {
      if ((!isTextInput && !isContentEditable) || element.disabled === true) {
        return false;
      }
      if (action !== "copy" && element.readOnly === true) return false;
      if (!this.isNativeActionTargetFocused(element)) return false;
      if (
        isContentEditable &&
        !this.captureEditableSelection(element)?.belongsToElement
      ) return false;
      return document.execCommand(action) === true;
    }

    if (action === "select_all") {
      if (element.disabled === true) return false;
      if (isTextInput && typeof element.select === "function") {
        element.select();
      } else if (
        isContentEditable &&
        this.isNativeActionTargetFocused(element)
      ) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        return false;
      }
      return true;
    }

    if (action !== "paste") return false;
    if (!this.canEditNativeInput(element)) return false;
    return this.scheduleNativeInputPaste(element);
  }

  executeAction(action, modifiers = {}) {
    const activeElement = document.activeElement;
    const activeTerminal = activeElement?.closest?.(".xterm");
    if (
      activeTerminal?.classList?.contains("xterm") &&
      this.terminalEditActions.has(action)
    ) {
      // Native menu clicks have no keyboard event to route. Keep edit actions
      // scoped to the focused terminal instead of applying them to the file
      // behind it.
      this.editor.terminalPanel?.handleKeybinding?.(action);
      return true;
    }

    if (
      this.terminalTabActions.has(action) &&
      this.isTerminalContext(activeElement)
    ) {
      const handled =
        this.editor.terminalPanel?.handleTabKeybinding?.(action);
      if (handled !== false) return true;
    }

    const item = CONFIG_KEYBINDING_GET_ACTION(action);
    if (!item) return false;

    this.editor.keyBinding.exec(item, {
      shiftKey: modifiers.shiftKey === true,
      ctrlKey: modifiers.ctrlKey === true,
      metaKey: modifiers.metaKey === true,
      altKey: modifiers.altKey === true,
    });
    return true;
  }

  onKey(e) {
    if (this.isComposing || e.isComposing || e.keyCode === 229) return;
    const eventKey = CONFIG_KEYBINDING_EVENT_KEY(e);
    if (!eventKey) return;

    // Skip when a shortcut capture is active in settings
    if (document.querySelector(".setting-shortcut-btn.listening")) return;

    if (!document.hasFocus()) return;

    const shortcutKey = this.getShortcutKey(eventKey, e);
    const binding = CONFIG_KEYBINDING_CONTAINSKEY(shortcutKey)
      ? this.resolveBinding(shortcutKey)
      : null;

    const terminalContext = this.isTerminalContext(e.target);
    if (
      terminalContext &&
      this.canDispatchTerminalShortcut(e, shortcutKey) &&
      binding?.in_editor === false &&
      this.terminalTabActions.has(binding.action)
    ) {
      if (e.repeat && !["next_tab", "previous_tab"].includes(binding.action)) return;
      this.editor.terminalPanel?.handleTabKeybinding?.(binding.action);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const terminalElement = e.target?.closest?.(".xterm");
    if (terminalElement?.classList?.contains("xterm")) {
      if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(eventKey)
      ) {
        if (this.editor.terminalPanel?.handleShiftArrow?.(eventKey)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (!["Shift", "Control", "Meta", "Alt"].includes(eventKey))
        this.editor.terminalPanel?.resetKeyboardSelection?.();

      if (
        this.canDispatchTerminalShortcut(e, shortcutKey) &&
        this.terminalEditActions.has(binding?.action)
      ) {
        const handled = this.editor.terminalPanel?.handleKeybinding?.(
          binding.action,
        );
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (
        this.canDispatchTerminalShortcut(e, shortcutKey) &&
        binding?.in_editor === false
      ) {
        if (e.repeat && !["next_tab", "previous_tab"].includes(binding.action)) return;
        this.editor.keyBinding.exec(binding, e);
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    const isModifier = e.metaKey || e.ctrlKey;
    const key = eventKey.toLowerCase();
    if (isModifier && key === "c") {
      const selectedText = window.getSelection?.()?.toString?.() || "";
      if (selectedText) {
        void this.copyNativeSelection();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }

    // Global UI shortcuts are edge-triggered so holding a key cannot repeatedly
    // toggle them. Tab cycling and editor navigation remain repeatable.
    const isEditorNavigation =
      typeof binding?.action === "string" &&
      binding.action.startsWith("move_");
    const isTabNavigation =
      binding?.action === "next_tab" || binding?.action === "previous_tab";
    if (
      e.repeat &&
      binding?.in_editor === false &&
      !isEditorNavigation &&
      !isTabNavigation
    ) return;

    if (this.isNativeInputTarget(e.target) && eventKey !== "Escape") {
      const isEditorInput = this.isEditorInputTarget(e.target);
      const ownsEditorInputCommand =
        (binding?.in_editor === true || (isEditorInput && isEditorNavigation)) &&
        (e.ctrlKey || e.metaKey || e.altKey || !this.isPrintableKey(e.key));

      // The hidden textarea only receives browser-produced text. Route editor
      // commands through the document model instead of its empty native undo
      // stack or its own caret navigation.
      if (isEditorInput && ownsEditorInputCommand) {
        if (this.editor.selected) this.bindEditor(shortcutKey, e);
        return;
      }

      if (this.bindNativeInput(shortcutKey, e)) return;

      // The editor's own input surface stands in for the editor. A configured
      // editor command that a plain textarea cannot perform (delete_line,
      // multi-cursor, newline, indentation, line navigation) still belongs to
      // the editor. Plain printable keys are excluded here, so text is never
      // inserted twice: the browser keeps owning character production.
      const isEditorCommand =
        binding?.in_editor === true &&
        (e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          !this.isPrintableKey(e.key));
      if (!isEditorCommand || !this.isEditorInputTarget(e.target)) return;

      if (this.editor.selected) this.bindEditor(shortcutKey, e);
      return;
    }

    if (this.editor.selected) {
      this.bindEditor(shortcutKey, e);
    } else {
      this.bind(shortcutKey, e);
    }
  }

  onCompositionStart() {
    this.isComposing = true;
  }

  onCompositionEnd(event) {
    this.isComposing = false;
    if (event?.target?.closest?.(".xterm")) return;
    if (this.isNativeInputTarget(event?.target)) return;

    const text = typeof event?.data === "string" ? event.data : "";
    if (text && this.editor.tabManager.activeFile)
      this.editor.writerController?.write(text);
  }
}
