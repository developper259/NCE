/**
 * Native text input for the editor.
 *
 * NCE renders its document into plain, non-editable <div> nodes. A browser can
 * only run its own text composition (dead keys, IMEs, AltGr, international
 * layouts) when a real editable element has focus. This class owns one hidden
 * <textarea> that acts as that element: the browser does all character
 * production and composition, and the finished text is applied to the editor
 * model through the existing WriterController / SmartTypingController APIs.
 *
 * No character is reconstructed from a physical key here. No mapping table
 * says that ^ + e is ê: the operating system produces ê and the textarea
 * delivers it. Keydown events are only used to decide whether a key is a
 * command (handled by KeyBindingManager) or text (left to the browser).
 */
class NativeTextInput {
  constructor(editor) {
    this.editor = editor;
    this.element = null;
    this.composing = false;
    this.lastCompositionText = null;
    this.boundKeyDown = this.onKeyDown.bind(this);
    this.boundBeforeInput = this.onBeforeInput.bind(this);
    this.boundInput = this.onInput.bind(this);
    this.boundCompositionStart = this.onCompositionStart.bind(this);
    this.boundCompositionUpdate = this.onCompositionUpdate.bind(this);
    this.boundCompositionEnd = this.onCompositionEnd.bind(this);
    this.boundCopy = this.onCopy.bind(this);
    this.boundCut = this.onCut.bind(this);
    this.boundPaste = this.onPaste.bind(this);
  }

  /**
   * Create the textarea inside the editor container. It is visually hidden but
   * focusable and editable, so Chromium treats it as the text input target.
   */
  mount() {
    if (this.element) return;
    const host = this.editor.editorOBJ || document.querySelector(".editor");
    if (!host) return;

    const element = document.createElement("textarea");
    element.className = "native-text-input";
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("autocapitalize", "off");
    element.setAttribute("autocomplete", "off");
    element.setAttribute("autocorrect", "off");
    element.setAttribute("spellcheck", "false");
    element.setAttribute("wrap", "off");
    element.setAttribute("tabindex", "-1");
    element.style.position = "absolute";
    element.style.left = "0";
    element.style.top = "0";
    element.style.width = "1px";
    element.style.height = "1px";
    element.style.padding = "0";
    element.style.border = "none";
    element.style.outline = "none";
    element.style.resize = "none";
    element.style.overflow = "hidden";
    element.style.opacity = "0";
    element.style.zIndex = "-1";
    element.style.pointerEvents = "none";
    host.appendChild(element);

    element.addEventListener("keydown", this.boundKeyDown);
    element.addEventListener("beforeinput", this.boundBeforeInput);
    element.addEventListener("input", this.boundInput);
    element.addEventListener("compositionstart", this.boundCompositionStart);
    element.addEventListener("compositionupdate", this.boundCompositionUpdate);
    element.addEventListener("compositionend", this.boundCompositionEnd);
    element.addEventListener("copy", this.boundCopy);
    element.addEventListener("cut", this.boundCut);
    element.addEventListener("paste", this.boundPaste);

    this.element = element;
  }

  destroy() {
    if (!this.element) return;
    const element = this.element;
    element.removeEventListener("keydown", this.boundKeyDown);
    element.removeEventListener("beforeinput", this.boundBeforeInput);
    element.removeEventListener("input", this.boundInput);
    element.removeEventListener("compositionstart", this.boundCompositionStart);
    element.removeEventListener("compositionupdate", this.boundCompositionUpdate);
    element.removeEventListener("compositionend", this.boundCompositionEnd);
    element.removeEventListener("copy", this.boundCopy);
    element.removeEventListener("cut", this.boundCut);
    element.removeEventListener("paste", this.boundPaste);
    element.remove();
    this.element = null;
  }

  /** Focus the input surface when the editor becomes active. */
  focus() {
    if (!this.element || !this.editor.selected) return;
    if (document.activeElement === this.element) return;
    this.element.focus({ preventScroll: true });
    this.element.setSelectionRange(0, 0);
  }

  /** Blur the input surface when the editor loses focus. */
  blur() {
    if (this.element && document.activeElement === this.element)
      this.element.blur();
  }

  /**
   * Keydown on the textarea. Commands are handled by the existing global
   * KeyBindingManager through the normal document capture listener. Text keys
   * are left entirely to the browser: no preventDefault, no manual insertion.
   */
  onKeyDown(event) {
    if (this.composing || event.isComposing || event.keyCode === 229) return;
    // The document capture listener in Event.js already routes every keydown
    // through KeyBindingManager.onKey. Do not duplicate that work here.
  }

  /**
   * Command keys are handled by KeyBindingManager on keydown. If a command
   * wins, it calls preventDefault() and no beforeinput is produced. Anything
   * that reaches here with a command inputType is an editor command that the
   * browser tried to perform on the hidden textarea: cancel it and let the
   * keydown handler own the result. Text insertions are never prevented.
   */
  onBeforeInput(event) {
    const type = event?.inputType || "";
    if (
      type.startsWith("delete") ||
      type === "insertParagraph" ||
      type === "insertLineBreak" ||
      type === "insertTab" ||
      type === "historyUndo" ||
      type === "historyRedo"
    ) {
      event.preventDefault?.();
    }
  }

  onCompositionStart() {
    this.composing = true;
  }

  onCompositionUpdate() {
    // The browser owns the intermediate text; nothing to apply yet.
  }

  onCompositionEnd(event) {
    this.composing = false;
    const text = typeof event?.data === "string" ? event.data : "";
    if (!text) return;
    // Some platforms emit a trailing input event with the same final text.
    // Remember it so the duplicate is ignored without swallowing the next
    // character on platforms that emit no trailing input at all.
    this.lastCompositionText = text;
    this.apply(text, { composed: true });
  }

  onInput(event) {
    // With an active composition, input carries intermediate text. The final
    // text arrives on compositionend, so do not apply it here.
    if (this.composing || event?.isComposing) return;

    // inputType tells us what the browser did. Delete and command-like inputs
    // are handled by the editor's keybindings, not here.
    const type = event?.inputType || "";
    if (
      type.startsWith("delete") ||
      type === "insertParagraph" ||
      type === "insertLineBreak" ||
      type === "insertTab" ||
      type === "historyUndo" ||
      type === "historyRedo"
    ) return;

    const text = typeof event?.data === "string" ? event.data : "";
    if (!text) return;

    if (
      this.lastCompositionText === text &&
      (type === "insertCompositionText" || type === "insertText")
    ) {
      this.lastCompositionText = null;
      return;
    }
    this.lastCompositionText = null;

    this.apply(text);
  }

  /**
   * Apply text produced by the browser to the editor model. Uses the same
   * smart-typing and writer APIs that manual insertion used before, so cursor,
   * selection, undo, multi-cursor and auto-pairing keep working.
   */
  apply(text, { composed = false } = {}) {
    if (!text) return;
    if (this.element) this.element.value = "";

    // Composed text is final text, not a keystroke: never auto-pair or apply
    // smart-typing rules to it. Ordinary single characters keep the existing
    // smart-typing behaviour (brackets, quotes, indentation on Enter).
    if (!composed && Array.from(text).length === 1) {
      const handled = this.editor.smartTypingController?.handleCharacter?.(text);
      if (handled) return;
    }
    this.editor.writerController?.write(text);
  }

  /**
   * Keep native copy/cut working on the textarea by routing them to the
   * editor's existing selection commands. The document keydown handler already
   * handles Ctrl/Cmd+C/X; these listeners cover native menus and context menus.
   */
  onCopy(event) {
    if (!this.editor.selected) return;
    event.preventDefault();
    this.editor.keyBinding?.exec?.({ action: "copy" }, event);
  }

  onCut(event) {
    if (!this.editor.selected) return;
    event.preventDefault();
    this.editor.keyBinding?.exec?.({ action: "cut" }, event);
  }

  /**
   * Paste is a command: apply it through the editor's paste path so multiline
   * reindentation and multi-cursor paste keep working. The keydown handler
   * already covers Ctrl/Cmd+V; this covers native menus and context menus.
   */
  onPaste(event) {
    if (!this.editor.selected) return;
    event.preventDefault();
    this.editor.keyBinding?.exec?.({ action: "paste" }, event);
  }
}

if (typeof window !== "undefined") window.NativeTextInput = NativeTextInput;
if (typeof module !== "undefined" && module.exports)
  module.exports = { NativeTextInput };
