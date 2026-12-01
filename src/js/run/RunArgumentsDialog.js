/**
 * Run with Arguments dialog.
 *
 * A small modal that collects one line of program arguments. It does not parse
 * them: the main process owns parsing and validation, so the rules that decide
 * what an argument is live in exactly one place. This dialog only carries the
 * text across.
 *
 * The last arguments used for a file are offered back, because retyping
 * `--port 3000 --verbose` on every run is the kind of friction that makes a
 * feature go unused.
 */

class RunArgumentsDialog {
  constructor(editor) {
    this.editor = editor;
    this.resolve = null;
    this.open = this.open.bind(this);

    this.overlay = document.createElement("div");
    this.overlay.className = "execution-dialog-overlay";
    this.overlay.hidden = true;

    this.dialog = document.createElement("div");
    this.dialog.className = "execution-dialog";
    this.dialog.setAttribute("role", "dialog");
    this.dialog.setAttribute("aria-modal", "true");
    this.dialog.setAttribute("aria-labelledby", "execution-dialog-title");

    const title = document.createElement("h2");
    title.className = "execution-dialog-title";
    title.id = "execution-dialog-title";
    title.textContent = "Run with Arguments";

    this.description = document.createElement("p");
    this.description.className = "execution-dialog-description";
    this.description.textContent =
      "Arguments are passed to the program as separate values. Quote a value that contains spaces.";

    this.input = document.createElement("input");
    this.input.type = "text";
    this.input.className = "execution-dialog-input";
    this.input.setAttribute("aria-label", "Program arguments");
    this.input.placeholder = "--port 3000 --verbose";
    this.input.spellcheck = false;
    this.input.autocomplete = "off";

    this.hint = document.createElement("p");
    this.hint.className = "execution-dialog-hint";
    this.hint.textContent = "";

    const actions = document.createElement("div");
    actions.className = "execution-dialog-actions";

    this.cancelButton = document.createElement("button");
    this.cancelButton.type = "button";
    this.cancelButton.className = "execution-dialog-button";
    this.cancelButton.textContent = "Cancel";

    this.runButton = document.createElement("button");
    this.runButton.type = "button";
    this.runButton.className = "execution-dialog-button execution-dialog-primary";
    this.runButton.textContent = "Run";

    actions.append(this.cancelButton, this.runButton);
    this.dialog.append(title, this.description, this.input, this.hint, actions);
    this.overlay.appendChild(this.dialog);

    this.cancelButton.addEventListener("click", () => this.close(null));
    this.runButton.addEventListener("click", () => this.submit());
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.submit();
      }
    });
    this.overlay.addEventListener("pointerdown", (event) => {
      if (event.target === this.overlay) this.close(null);
    });
    this.onKeyDown = (event) => {
      if (this.overlay.hidden) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.close(null);
      }
    };
    document.addEventListener?.("keydown", this.onKeyDown, true);
  }

  /**
   * Show the dialog and resolve with the typed text, or null when cancelled.
   *
   * @param {{ file?: object, initial?: string }} options
   */
  open({ file = null, initial = null } = {}) {
    const target = file || this.editor.tabManager?.activeFile || null;
    if (!target?.path) return Promise.resolve(null);

    const remembered = initial ?? this.editor.executionManager?.argumentsFor?.(target.path) ?? [];
    this.input.value = Array.isArray(remembered) ? remembered.join(" ") : String(remembered);
    this.hint.textContent = "";
    this.overlay.hidden = false;

    if (!this.overlay.parentElement) document.body?.appendChild?.(this.overlay);

    this.input.focus?.();
    this.input.select?.();

    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  submit() {
    const value = String(this.input.value || "").trim();
    this.close(value);
  }

  close(value) {
    if (this.overlay.hidden) return false;
    this.overlay.hidden = true;
    const resolve = this.resolve;
    this.resolve = null;
    if (resolve) resolve(value);
    return true;
  }

  destroy() {
    document.removeEventListener?.("keydown", this.onKeyDown, true);
    this.overlay.remove?.();
  }
}

if (typeof window !== "undefined") window.RunArgumentsDialog = RunArgumentsDialog;
