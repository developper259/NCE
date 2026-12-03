class ProblemsPanel {
  /**
   * How many diagnostic rows are drawn at once.
   *
   * A project can report thousands of diagnostics and the panel sits in a
   * resizable bottom bar, so drawing all of them would cost more than it shows.
   * The remainder is reported in a single line rather than silently dropped.
   */
  static MAX_ROWS = 500;

  /**
   * Count diagnostics per LSP severity.
   *
   * The protocol defines four severities: 1 Error, 2 Warning, 3 Information,
   * 4 Hint. Hints used to fall into the `else` branch and were reported as
   * information, so the panel claimed more information than the server had
   * sent and the hint count could never be shown. Anything outside 1-4 is not
   * a severity the protocol defines, so it is counted as a hint rather than
   * silently inflating the information count.
   */
  static countDiagnostics(documents = []) {
    const counts = { errors: 0, warnings: 0, infos: 0, hints: 0 };
    for (const document of documents) {
      for (const diagnostic of document?.diagnostics || []) {
        if (diagnostic?.severity === 1) counts.errors += 1;
        else if (diagnostic?.severity === 2) counts.warnings += 1;
        else if (diagnostic?.severity === 3) counts.infos += 1;
        else counts.hints += 1;
      }
    }
    return counts;
  }

  constructor(editor, controller) {
    this.editor = editor;
    this.controller = controller;
    // Severities the user has chosen to hide. A Set keeps the filter cheap to
    // test per diagnostic and easy to toggle from the header segments.
    this.hiddenSeverities = new Set();
    // Files whose group is collapsed. Collapsed by default would hide the
    // problems the panel exists to show, so a group starts open.
    this.collapsedPaths = new Set();
    this.lastEntries = [];
    this.element = document.createElement("div");
    this.element.className = "problems-panel";
    this.header = document.createElement("div");
    this.header.className = "problems-panel-header";
    this.summary = document.createElement("span");
    this.summary.className = "problems-panel-summary";
    this.serverStatus = document.createElement("span");
    this.serverStatus.className = "problems-panel-servers";
    this.header.append(this.summary, this.serverStatus);
    this.list = document.createElement("div");
    this.list.className = "problems-panel-list";
    this.list.setAttribute("role", "list");
    this.empty = document.createElement("div");
    this.empty.className = "problems-panel-empty";
    this.empty.textContent = "No problems have been reported.";
    this.element.append(this.header, this.list, this.empty);
    this.onClick = (event) => {
      const group = event.target.closest?.(".problem-group");
      if (group) {
        this.toggleGroup(group.dataset.path);
        return;
      }
      const row = event.target.closest?.(".problem-row");
      if (!row) return;
      this.controller.navigateTo({
        path: row.dataset.path,
        uri: row.dataset.uri,
        range: {
          start: { line: Number(row.dataset.line), character: Number(row.dataset.character) },
          end: { line: Number(row.dataset.endLine), character: Number(row.dataset.endCharacter) },
        },
        authorized: true,
      });
    };
    this.list.addEventListener("click", this.onClick);
  }

  render(documents = [], counts = ProblemsPanel.countDiagnostics(documents)) {
    const entries = [];
    for (const document of documents) {
      for (const diagnostic of document.diagnostics || []) {
        entries.push({
          path: document.path || "",
          uri: document.uri,
          diagnostic,
        });
      }
    }
    entries.sort((left, right) =>
      (left.diagnostic.severity || 9) - (right.diagnostic.severity || 9) ||
      left.path.localeCompare(right.path) ||
      left.diagnostic.range.start.line - right.diagnostic.range.start.line);
    this.lastEntries = entries;
    this.summary.textContent = `${counts.errors} error${counts.errors === 1 ? "" : "s"}, `
      + `${counts.warnings} warning${counts.warnings === 1 ? "" : "s"}, `
      + `${counts.infos} info`;
    this.renderSummary(counts);
    this.renderEntries(entries);
  }

  /** The severity name a diagnostic belongs to, matching the CSS classes. */
  static severityName(severity) {
    if (severity === 1) return "error";
    if (severity === 2) return "warning";
    if (severity === 3) return "info";
    return "hint";
  }

  /**
   * Draw the entries that pass the severity filter, grouped by file.
   *
   * The panel used to be one flat list sorted by severity, so a project with
   * problems in six files read as one long column and the file a problem
   * belonged to was only visible in the trailing meta text. Grouping by file
   * makes the shape of the problem visible at a glance, and the group header
   * carries the per-file counts so a collapsed group still says what it holds.
   *
   * The filter is applied here and not in render(), so toggling a severity
   * redraws from the entries already collected instead of asking the
   * controller for the documents again.
   */
  renderEntries(entries = this.lastEntries) {
    const visible = entries.filter((entry) =>
      !this.hiddenSeverities.has(ProblemsPanel.severityName(entry.diagnostic?.severity)));
    this.list.replaceChildren();
    if (!visible.length) {
      // Distinguish "the server reported nothing" from "the filter hides it".
      this.empty.textContent = entries.length
        ? "No problems match the current filter."
        : "No problems have been reported.";
      this.empty.hidden = false;
      return;
    }
    this.empty.hidden = true;
    const root = this.editor.fileExplorer?.rootPath || "";
    const groups = new Map();
    for (const entry of visible) {
      if (!groups.has(entry.path)) groups.set(entry.path, []);
      groups.get(entry.path).push(entry);
    }
    const paths = [...groups.keys()].sort((left, right) => left.localeCompare(right));
    let shown = 0;
    for (const path of paths) {
      const groupEntries = groups.get(path);
      const collapsed = this.collapsedPaths.has(path);
      this.list.appendChild(this.createGroupHeader(path, groupEntries, collapsed, root));
      if (collapsed) continue;
      for (const entry of groupEntries) {
        if (shown >= ProblemsPanel.MAX_ROWS) break;
        this.list.appendChild(this.createRow(entry, root));
        shown += 1;
      }
      if (shown >= ProblemsPanel.MAX_ROWS) break;
    }
    const remaining = visible.length - shown;
    if (remaining > 0) {
      const more = document.createElement("div");
      more.className = "problems-panel-more";
      more.textContent = `${remaining} more problems not shown.`;
      this.list.appendChild(more);
    }
  }

  /** A file group header: name, per-file counts, and the collapse control. */
  createGroupHeader(path, entries, collapsed, root) {
    const relative = root && path.startsWith(root)
      ? path.slice(root.length).replace(/^[\\/]/, "")
      : path;
    const header = document.createElement("button");
    header.type = "button";
    header.className = "problem-group";
    header.dataset.path = path;
    header.setAttribute("aria-expanded", collapsed ? "false" : "true");
    const twisty = document.createElement("span");
    twisty.className = "problem-group-twisty";
    twisty.setAttribute("aria-hidden", "true");
    twisty.textContent = collapsed ? "\u25B8" : "\u25BE";
    const name = document.createElement("span");
    name.className = "problem-group-name";
    name.textContent = relative;
    header.append(twisty, name);
    // One badge per severity present in the group, so a collapsed group still
    // shows what kind of problems it holds without listing them.
    const groupCounts = ProblemsPanel.countDiagnostics([
      { diagnostics: entries.map((entry) => entry.diagnostic) },
    ]);
    for (const [severity, count] of [
      ["error", groupCounts.errors],
      ["warning", groupCounts.warnings],
      ["info", groupCounts.infos],
      ["hint", groupCounts.hints],
    ]) {
      if (!count) continue;
      const badge = document.createElement("span");
      badge.className = `problem-group-count problem-group-count-${severity}`;
      badge.textContent = String(count);
      header.appendChild(badge);
    }
    return header;
  }

  /** One diagnostic row, carrying the range its click navigates to. */
  createRow(entry, root) {
    const { diagnostic } = entry;
    const severity = ProblemsPanel.severityName(diagnostic.severity);
    const row = document.createElement("button");
    row.type = "button";
    row.className = `problem-row problem-${severity}`;
    row.setAttribute("role", "listitem");
    row.dataset.path = entry.path;
    row.dataset.uri = entry.uri;
    const start = diagnostic.range?.start || { line: 0, character: 0 };
    const end = diagnostic.range?.end || start;
    row.dataset.line = String(start.line);
    row.dataset.character = String(start.character);
    row.dataset.endLine = String(end.line);
    row.dataset.endCharacter = String(end.character);

    const icon = document.createElement("span");
    icon.className = `problem-icon problem-icon-${severity}`;
    icon.setAttribute("aria-hidden", "true");
    const message = document.createElement("span");
    message.className = "problem-message";
    message.textContent = diagnostic.message;
    // A long message stays readable: the row wraps rather than truncating, and
    // the full text is also in the title for a hover.
    message.title = diagnostic.message;
    const meta = document.createElement("span");
    meta.className = "problem-meta";
    const relative = root && entry.path.startsWith(root)
      ? entry.path.slice(root.length).replace(/^[\\/]/, "")
      : entry.path;
    // The group already names the file, so the row only needs the position,
    // plus the source and code when the server sent them.
    const parts = [`${start.line + 1}:${start.character + 1}`];
    if (diagnostic.source) parts.push(diagnostic.source);
    if (diagnostic.code !== undefined && diagnostic.code !== null) parts.push(String(diagnostic.code));
    meta.textContent = parts.join(" \u00B7 ");
    meta.title = `${relative}:${start.line + 1}:${start.character + 1}`;
    row.append(icon, message, meta);
    return row;
  }

  /** Toggle a severity in the filter and redraw from the collected entries. */
  toggleSeverity(severity) {
    if (this.hiddenSeverities.has(severity)) this.hiddenSeverities.delete(severity);
    else this.hiddenSeverities.add(severity);
    this.renderEntries();
    return !this.hiddenSeverities.has(severity);
  }

  /** Collapse or expand one file group. */
  toggleGroup(path) {
    if (this.collapsedPaths.has(path)) this.collapsedPaths.delete(path);
    else this.collapsedPaths.add(path);
    this.renderEntries();
    return !this.collapsedPaths.has(path);
  }

  /**
   * Write the counts as three severity segments.
   *
   * The bottom bar already reports these same numbers, one coloured pair per
   * severity. The panel header used to flatten them into one bold grey string,
   * which read as a different kind of text from everything else in the panel
   * and hid which count belonged to which severity. Same words, same colours,
   * same weight as the rest of the header.
   */
  renderSummary(counts) {
    const segments = [
      { severity: "error", count: counts.errors, noun: "error" },
      { severity: "warning", count: counts.warnings, noun: "warning" },
      { severity: "info", count: counts.infos, noun: "info" },
      { severity: "hint", count: counts.hints || 0, noun: "hint" },
    ];
    this.summary.replaceChildren();
    segments.forEach(({ severity, count, noun }, index) => {
      if (index > 0) {
        const separator = document.createElement("span");
        separator.className = "problems-panel-summary-separator";
        separator.textContent = ", ";
        this.summary.appendChild(separator);
      }
      const item = document.createElement("span");
      item.className = "problems-panel-summary-item";
      item.dataset.severity = severity;
      // Only a non-zero count is coloured, exactly like the bottom bar: a zero
      // is not a state worth drawing attention to.
      if (count > 0) item.dataset.count = String(count);
      item.textContent = `${count} ${noun}${count === 1 ? "" : "s"}`;
      // The segment is the filter control: clicking it hides or shows that
      // severity, which is the shortest path from "too many warnings" to a
      // list of the errors.
      item.setAttribute("role", "button");
      item.tabIndex = 0;
      item.dataset.filtered = this.hiddenSeverities.has(severity) ? "true" : "false";
      item.addEventListener("click", () => this.toggleSeverity(severity));
      item.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        this.toggleSeverity(severity);
      });
      this.summary.appendChild(item);
    });
  }

  setServerStatus(text) {
    this.serverStatus.textContent = text || "";
  }

  focus() {
    const first = this.list.querySelector(".problem-row");
    (first || this.element).focus?.();
  }

  onOpen() {
    this.controller.refreshProblems();
  }

  onActivate() {}
  onDeactivate() {}
  onClose() {}

  destroy() {
    this.list.removeEventListener("click", this.onClick);
    this.element.remove();
  }
}
