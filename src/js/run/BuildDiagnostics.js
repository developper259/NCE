class BuildDiagnostics {
  constructor(editor) {
    this.editor = editor;
    this.tasks = new Map();
    this.disposeListener = editor.api.onRunEvent?.((event) => this.update(event));
  }

  update(event) {
    if (event?.type !== "diagnostics" || !Array.isArray(event.documents) ||
        !this.editor.fileExplorer?.rootPath ||
        !NCEPath.equals(event.workspace, this.editor.fileExplorer.rootPath)) return false;
    const previous = this.tasks.get(event.targetPath);
    if (!event.begin && previous?.runId !== event.runId) return false;
    this.tasks.delete(event.targetPath);
    this.tasks.set(event.targetPath, { runId: event.runId, documents: event.documents });
    if (this.tasks.size > 64) this.tasks.delete(this.tasks.keys().next().value);
    this.editor.lspController?.refreshProblems();
    return true;
  }

  documents() {
    return [...this.tasks.values()].flatMap((run) => run.documents);
  }

  clear() {
    this.tasks.clear();
    this.editor.lspController?.refreshProblems();
  }

  destroy() {
    this.disposeListener?.();
    this.tasks.clear();
  }
}
