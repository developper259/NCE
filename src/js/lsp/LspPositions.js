const LspPositions = {
  documentText(file) {
    if (!file || !Array.isArray(file.lines)) return "";
    const text = file.lines.map((line) => line.getText()).join("\n");
    return file.hasFinalNewline ? `${text}\n` : text;
  },

  position(row, column) {
    return {
      line: Math.max(0, row - 1),
      character: Math.max(0, column),
    };
  },

  range(start, end) {
    return { start: LspPositions.position(start.row, start.column), end: LspPositions.position(end.row, end.column) };
  },

  isValidRange(range) {
    if (!(
      range &&
      Number.isSafeInteger(range.start?.line) &&
      range.start.line >= 0 &&
      Number.isSafeInteger(range.start?.character) &&
      range.start.character >= 0 &&
      Number.isSafeInteger(range.end?.line) &&
      range.end.line >= 0 &&
      Number.isSafeInteger(range.end?.character) &&
      range.end.character >= 0
    )) return false;
    // An inverted range is not a range. A server that sends one has a bug, and
    // applying it would replace the wrong span.
    return range.end.line > range.start.line ||
      (range.end.line === range.start.line && range.end.character >= range.start.character);
  },

  editorRange(range, lineCount) {
    if (!LspPositions.isValidRange(range)) return null;
    const startRow = Math.min(Math.max(range.start.line + 1, 1), lineCount);
    const endRow = Math.min(Math.max(range.end.line + 1, startRow), lineCount);
    return {
      start: { row: startRow, column: range.start.character },
      end: { row: endRow, column: range.end.character },
    };
  },

  isWordCharacter(character) {
    if (!character) return false;
    try {
      return /[\p{L}\p{N}_$]/u.test(character);
    } catch {
      return /[A-Za-z0-9_$]/.test(character);
    }
  },

  wordRangeAt(text, column) {
    const value = String(text || "");
    const target = Math.min(Math.max(column, 0), value.length);
    let start = target;
    let end = target;
    while (start > 0 && LspPositions.isWordCharacter(value[start - 1])) start -= 1;
    while (end < value.length && LspPositions.isWordCharacter(value[end])) end += 1;
    if (start === end) {
      if (end < value.length) end += 1;
      else if (start > 0) start -= 1;
    }
    return { start, end, text: value.slice(start, end) };
  },

  changeForEdit(file, payload) {
    if (
      !payload ||
      payload.batch === true ||
      !Number.isSafeInteger(payload.beforeRow) ||
      !Number.isSafeInteger(payload.beforeColumn) ||
      typeof payload.beforeText !== "string" ||
      typeof payload.afterText !== "string"
    ) {
      return [{ text: LspPositions.documentText(file) }];
    }
    const beforeLines = payload.beforeText.split("\n");
    const start = { line: payload.beforeRow - 1, character: payload.beforeColumn };
    const end = beforeLines.length === 1
      ? { line: start.line, character: start.character + beforeLines[0].length }
      : { line: start.line + beforeLines.length - 1, character: beforeLines[beforeLines.length - 1].length };
    return [{ range: { start, end }, text: payload.afterText }];
  },

  /**
   * Expand a completion snippet into plain text and where the caret goes.
   *
   * A server sends insertTextFormat 2 when the text is a snippet: ${1:name} is a
   * tab stop with a default, $0 is the final caret, and $TM_FILENAME and friends
   * are variables. The editor has no tab-stop engine and does not need one to be
   * useful here: the defaults are what the user would have typed, so expanding
   * them and placing the caret at the first stop gives the same text with the
   * caret where the next decision is.
   *
   * A malformed snippet is returned as written rather than swallowed: showing
   * the raw text is a visible bug, dropping the completion is a silent one.
   */
  expandSnippet(text, options = {}) {
    const source = String(text ?? "");
    if (!source.includes("$")) return { text: source, caretOffset: source.length };
    const variables = {
      TM_FILENAME: options.fileName || "",
      TM_FILENAME_BASE: String(options.fileName || "").replace(/\.[^.]+$/, ""),
      TM_DIRECTORY: options.directory || "",
      TM_LINE_NUMBER: String((options.line ?? 0) + 1),
      TM_SELECTED_TEXT: options.selectedText || "",
      CLIPBOARD: "",
    };
    let result = "";
    let firstStop = -1;
    let finalStop = -1;
    let index = 0;
    while (index < source.length) {
      const character = source[index];
      if (character === "\\" && index + 1 < source.length) {
        // A backslash escapes the next character, including $ and }.
        result += source[index + 1];
        index += 2;
        continue;
      }
      if (character !== "$") {
        result += character;
        index += 1;
        continue;
      }
      const rest = source.slice(index);
      const simple = /^\$(\d+)/.exec(rest);
      if (simple) {
        const stop = Number(simple[1]);
        if (stop === 0) finalStop = result.length;
        else if (firstStop < 0) firstStop = result.length;
        index += simple[0].length;
        continue;
      }
      const braced = /^\$\{(\d+)(?::([^}]*))?\}/.exec(rest);
      if (braced) {
        const stop = Number(braced[1]);
        const value = braced[2] ?? "";
        if (stop === 0) finalStop = result.length + value.length;
        else if (firstStop < 0) firstStop = result.length;
        result += value;
        index += braced[0].length;
        continue;
      }
      const variable = /^\$\{([A-Z_]+)(?::([^}]*))?\}/.exec(rest) || /^\$([A-Z_]+)/.exec(rest);
      if (variable) {
        const name = variable[1];
        result += Object.prototype.hasOwnProperty.call(variables, name)
          ? variables[name]
          : (variable[2] ?? "");
        index += variable[0].length;
        continue;
      }
      // A lone $ is just a dollar sign.
      result += character;
      index += 1;
    }
    const caretOffset = firstStop >= 0 ? firstStop : (finalStop >= 0 ? finalStop : result.length);
    return { text: result, caretOffset };
  },

  severityClass(severity) {
    if (severity === 1) return "error";
    if (severity === 2) return "warning";
    if (severity === 3) return "info";
    return "hint";
  },

  severityLabel(severity) {
    if (severity === 1) return "Error";
    if (severity === 2) return "Warning";
    if (severity === 3) return "Information";
    return "Hint";
  },

  uriToPath(uri) {
    if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
    try {
      const parsed = new URL(uri);
      let pathname = decodeURIComponent(parsed.pathname);
      if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
      return pathname;
    } catch {
      return null;
    }
  },
};
