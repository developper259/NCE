class KeyBindingManager {
  constructor(e) {
    this.editor = e;
    this.isComposing = false;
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
      this.editor.keyBinding.exec(CONFIG_KEYBINDING_GET_KEY(key), e);
    } else if (
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) &&
      CONFIG_KEYBINDING_CONTAINSKEY(e.key)
    ) {
      this.editor.keyBinding.exec(CONFIG_KEYBINDING_GET_KEY(e.key), e);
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
      const item = CONFIG_KEYBINDING_GET_KEY(key);

      if (item.in_editor == false) {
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
    const item = CONFIG_KEYBINDING_GET_KEY(key);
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

  executeNativeInputAction(action, target) {
    const element =
      target instanceof Element
        ? target.closest(
            "input, textarea, select, [contenteditable='true'], [contenteditable='']",
          )
        : null;
    if (!element) return false;

    if (["copy", "cut", "undo", "redo"].includes(action)) {
      return document.execCommand(action) === true;
    }

    if (action === "select_all") {
      if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
      ) {
        element.select();
      } else {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return true;
    }

    if (action !== "paste") return false;
    const activeElement = document.activeElement;
    const inputSelection =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
        ? {
            start: element.selectionStart,
            end: element.selectionEnd,
          }
        : null;
    const selection = inputSelection ? null : window.getSelection?.();
    const editableSelection = selection
      ? {
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
        }
      : null;
    const readClipboard = async () => {
      try {
        return await navigator.clipboard.readText();
      } catch (browserError) {
        if (typeof window.api?.readClipboardText === "function") {
          return window.api.readClipboardText();
        }
        throw browserError;
      }
    };
    void readClipboard()
      .then((text) => {
        // Clipboard reads are asynchronous. Do not paste into a field after
        // focus or its selection has moved somewhere else in the meantime.
        if (
          document.activeElement !== activeElement ||
          element.isConnected === false
        ) return;

        if (
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement
        ) {
          if (
            element.selectionStart !== inputSelection.start ||
            element.selectionEnd !== inputSelection.end
          ) return;
          const start = inputSelection.start ?? element.value.length;
          const end = inputSelection.end ?? start;
          element.setRangeText(text, start, end, "end");
          element.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          if (editableSelection) {
            const currentSelection = window.getSelection?.();
            if (
              currentSelection?.anchorNode !== editableSelection.anchorNode ||
              currentSelection?.anchorOffset !== editableSelection.anchorOffset ||
              currentSelection?.focusNode !== editableSelection.focusNode ||
              currentSelection?.focusOffset !== editableSelection.focusOffset
            ) return;
          }
          if (document.execCommand("insertText", false, text) !== true) {
            throw new Error("Unable to paste into the focused contenteditable");
          }
        }
      })
      .catch((error) => console.error("Native input paste error:", error));
    return true;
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
      ? CONFIG_KEYBINDING_GET_KEY(shortcutKey)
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
