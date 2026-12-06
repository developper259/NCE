function buildInputContextMenu(editor) {
  const supportsTextSelection = (element) =>
    editor.keyBindingManager?.isNativeTextInput?.(element) === true;

  const getSelection = (element) => {
    if (!element) return { hasSelection: false, hasContent: false };
    if (element.matches("input, textarea")) {
      if (!supportsTextSelection(element)) {
        return { hasSelection: false, hasContent: false };
      }
      const value = element.value || "";
      const start = element.selectionStart;
      const end = element.selectionEnd;
      return {
        hasSelection: Number.isInteger(start) && Number.isInteger(end) && end > start,
        hasContent: value.length > 0,
      };
    }
    if (element.matches("select")) {
      return { hasSelection: false, hasContent: false };
    }
    const selection = window.getSelection?.();
    return {
      hasSelection: Boolean(selection?.toString()),
      hasContent: Boolean(element.textContent),
    };
  };
  const isEditable = (element) =>
    Boolean(
      !element.disabled &&
        !element.readOnly &&
        (supportsTextSelection(element) || element.isContentEditable),
    );
  const run = (action, element) =>
    editor.keyBindingManager?.executeNativeInputAction(action, element);

  return {
    cut: {
      name: "Cut",
      keys: "CommandOrControl+X",
      enabled: (element) => isEditable(element) &&
        element.type !== "password" && getSelection(element).hasSelection,
      callback: (element) => run("cut", element),
    },
    copy: {
      name: "Copy",
      keys: "CommandOrControl+C",
      enabled: (element) => element.type !== "password" &&
        getSelection(element).hasSelection,
      callback: (element) => run("copy", element),
    },
    paste: {
      name: "Paste",
      keys: "CommandOrControl+V",
      enabled: (element) => isEditable(element),
      callback: (element) => run("paste", element),
    },
    separator: { type: "separator" },
    selectAll: {
      name: "Select All",
      keys: "CommandOrControl+A",
      enabled: (element) => getSelection(element).hasContent,
      callback: (element) => run("select_all", element),
    },
  };
}
