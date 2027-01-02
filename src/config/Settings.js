const DEFAULT_KEYBINDINGS = Object.freeze({
  save: "Mod+S",
  save_as: "Mod+Shift+S",
  open_file: "Mod+O",
  quick_open: "Mod+P",
  go_to_line: "Mod+G",
  open_folder: "Mod+Shift+O",
  new_file: "Mod+N",
  new_window: "Mod+Shift+N",
  open_folder_in_new_window: null,
  close_window: null,
  new_terminal: "Mod+Shift+J",
  run_file: "Mod+R",
  stop_run: "Mod+.",
  run_in_terminal: "Mod+Shift+R",
  run: null,
  run_current_file: null,
  run_project: null,
  build: null,
  build_and_run: null,
  select_configuration: null,
  manage_configurations: null,
  run_with_arguments: null,
  stop: null,
  restart: null,
  restart_in_terminal: null,
  kill_terminal: null,
  kill_all_terminals: null,
  close_file: "Mod+W",
  close_all_file: "Mod+Shift+W",
  next_tab: "Ctrl+Tab",
  previous_tab: "Ctrl+Shift+Tab",
  copy: "Mod+C",
  paste: "Mod+V",
  cut: "Mod+X",
  undo: "Mod+Z",
  redo: "Mod+Y",
  find: "Mod+F",
  open_command: "Mod+Shift+P",
  delete_line: "Mod+Shift+K",
  fold: "Mod+Shift+F8",
  unfold: "Mod+Shift+F9",
  toggle_fold: "Mod+Alt+Shift+F8",
  fold_all: "Mod+Alt+Shift+F9",
  unfold_all: "Mod+Alt+Shift+F10",
  select_all: "Mod+A",
  add_cursor_above: "Alt+Shift+ArrowUp",
  add_cursor_below: "Alt+Shift+ArrowDown",
  add_cursor_next_occurrence: "Mod+D",
  select_all_occurrences: "Mod+Shift+L",
  remove_secondary_cursors: null,
  toggle_file_explorer: "Mod+B",
  toggle_search: "Mod+Shift+F",
  toggle_agent: "Mod+L",
  toggle_terminal: "Mod+J",
  toggle_output: null,
  git_open_source_control: null,
  git_refresh: null,
  git_switch_branch: null,
  git_create_branch: null,
  git_stage_all: null,
  git_unstage_all: null,
  git_focus_commit_message: null,
  git_open_settings: null,
  open_settings: "Mod+,",
  quit_app: "Mod+Q",
  reload_window: "Mod+R",
  escape: "Escape",
  indent_right: "Tab",
  delete_right: "Delete",
  delete_left: "Backspace",
  newline: "Enter",
  move_up: "ArrowUp",
  move_down: "ArrowDown",
  move_left: "ArrowLeft",
  move_right: "ArrowRight",
  move_to_line_start: "Home",
  move_to_line_end: "End",
  toggle_insert_mode: "Insert",
  lsp_completion: "Ctrl+Space",
  lsp_hover: null,
  lsp_signature_help: null,
  lsp_definition: "F12",
  lsp_declaration: null,
  lsp_implementation: null,
  lsp_type_definition: null,
  lsp_references: "Shift+F12",
  lsp_rename: "F2",
  lsp_code_action: "Mod+.",
  lsp_format_document: "Alt+Shift+F",
  lsp_document_symbols: "Ctrl+Alt+O",
  lsp_workspace_symbols: "Mod+T",
  lsp_show_problems: "Mod+Shift+M",
});

const DEFAULT_RENDERER_SETTINGS = Object.freeze({
  ui: Object.freeze({ settingsCategory: "Editor", settingsScrollTop: 0 }),
  editor: Object.freeze({ tabWidth: 2, indentationGuides: true, folding: true }),
  git: Object.freeze({ path: "", mainBranch: "main" }),
  files: Object.freeze({
    autoSave: false,
    confirmMoveToTrash: true,
    confirmPermanentDelete: true,
    openRecentIn: "current-window",
  }),
  appearance: Object.freeze({ theme: "dark" }),
  agent: Object.freeze({ hiddenModels: [] }),
  terminal: Object.freeze({ shell: "", args: "" }),
  lsp: Object.freeze({ enabled: true, servers: Object.freeze({}) }),
  keybindings: DEFAULT_KEYBINDINGS,
});

let RENDERER_SETTINGS = {
  ui: { ...DEFAULT_RENDERER_SETTINGS.ui },
  editor: { ...DEFAULT_RENDERER_SETTINGS.editor },
  git: { ...DEFAULT_RENDERER_SETTINGS.git },
  files: { ...DEFAULT_RENDERER_SETTINGS.files },
  appearance: { ...DEFAULT_RENDERER_SETTINGS.appearance },
  agent: { hiddenModels: [] },
  terminal: { ...DEFAULT_RENDERER_SETTINGS.terminal },
  run: SETTINGS_NORMALIZE_RUN(),
  lsp: { enabled: true, servers: {} },
  keybindings: { ...DEFAULT_RENDERER_SETTINGS.keybindings },
};

const RENDERER_KEYBINDING_MODIFIERS = new Set([
  "mod",
  "cmd",
  "command",
  "meta",
  "ctrl",
  "control",
  "shift",
  "alt",
  "option",
]);
const RENDERER_KEYBINDING_NAMED_KEYS = new Set([
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "home",
  "end",
  "tab",
  "delete",
  "backspace",
  "enter",
  "escape",
  "insert",
  "space",
  "pageup",
  "pagedown",
  "capslock",
  "numlock",
  "scrolllock",
  "printscreen",
]);
const RENDERER_KEYBINDING_PUNCTUATION = new Set(")!@#$%^&*(:;=<,_->.?/~`{][|\\}\"".split(""));

function SETTINGS_IS_VALID_KEYBINDING(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    return false;
  }
  const parts = value.split("+").map((part) => part.trim());
  const key = parts.pop()?.toLowerCase() || "";
  if (!key || parts.some((part) => !RENDERER_KEYBINDING_MODIFIERS.has(part.toLowerCase()))) {
    return false;
  }
  return /^[a-z0-9]$/.test(key) ||
    /^f(?:[1-9]|1[0-9]|2[0-4])$/.test(key) ||
    RENDERER_KEYBINDING_NAMED_KEYS.has(key) ||
    (Array.from(key).length === 1 && RENDERER_KEYBINDING_PUNCTUATION.has(key));
}

function SETTINGS_IS_VALID_GIT_BRANCH(value) {
  if (typeof value !== "string") return false;
  const name = value.trim();
  if (!name || name.length > 255 || name === "@" || name === "HEAD") return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) return false;
  if (name.endsWith(".") || name.endsWith(".lock")) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{")) return false;
  if (name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock")))
    return false;
  return !/[\u0000-\u0020\u007f~^:?*[\\]/.test(name);
}

function SETTINGS_SANITIZE_LSP_SERVERS(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const servers = {};
  for (const [id, configuration] of Object.entries(value)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) continue;
    if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) continue;
    const entry = {};
    if (typeof configuration.enabled === "boolean") entry.enabled = configuration.enabled;
    if (typeof configuration.path === "string" &&
        configuration.path.length <= 2048 &&
        !configuration.path.includes("\0"))
      entry.path = configuration.path;
    if (Array.isArray(configuration.args) &&
        configuration.args.length <= 32 &&
        configuration.args.every((argument) =>
          typeof argument === "string" && argument.length <= 1024 && !argument.includes("\0")))
      entry.args = [...configuration.args];
    servers[id] = entry;
  }
  return servers;
}

function SETTINGS_INITIALIZE(settings) {
  RENDERER_SETTINGS = {
    ui: {
      settingsCategory:
        ["Editor", "Files", "Shortcuts", "Agent", "Terminal", "Git"]
          .includes(settings?.ui?.settingsCategory)
          ? settings.ui.settingsCategory
          : DEFAULT_RENDERER_SETTINGS.ui.settingsCategory,
      settingsScrollTop:
        Number.isSafeInteger(settings?.ui?.settingsScrollTop) &&
        settings.ui.settingsScrollTop >= 0 &&
        settings.ui.settingsScrollTop <= 1_000_000
          ? settings.ui.settingsScrollTop
          : DEFAULT_RENDERER_SETTINGS.ui.settingsScrollTop,
    },
    editor: {
      tabWidth:
        Number.isInteger(settings?.editor?.tabWidth) &&
        settings.editor.tabWidth >= 1 &&
        settings.editor.tabWidth <= 16
          ? settings.editor.tabWidth
          : DEFAULT_RENDERER_SETTINGS.editor.tabWidth,
      indentationGuides:
        typeof settings?.editor?.indentationGuides === "boolean"
          ? settings.editor.indentationGuides
          : DEFAULT_RENDERER_SETTINGS.editor.indentationGuides,
      folding:
        typeof settings?.editor?.folding === "boolean"
          ? settings.editor.folding
          : DEFAULT_RENDERER_SETTINGS.editor.folding,
    },
    git: {
      path:
        typeof settings?.git?.path === "string" &&
        settings.git.path.length <= 2048 &&
        !settings.git.path.includes("\0")
          ? settings.git.path.trim()
          : DEFAULT_RENDERER_SETTINGS.git.path,
      mainBranch:
        typeof settings?.git?.mainBranch === "string" &&
        SETTINGS_IS_VALID_GIT_BRANCH(settings.git.mainBranch)
          ? settings.git.mainBranch.trim()
          : DEFAULT_RENDERER_SETTINGS.git.mainBranch,
    },
    files: {
      autoSave:
        typeof settings?.files?.autoSave === "boolean"
          ? settings.files.autoSave
          : DEFAULT_RENDERER_SETTINGS.files.autoSave,
      confirmMoveToTrash:
        typeof settings?.files?.confirmMoveToTrash === "boolean"
          ? settings.files.confirmMoveToTrash
          : typeof settings?.files?.confirmDelete === "boolean"
            ? settings.files.confirmDelete
            : DEFAULT_RENDERER_SETTINGS.files.confirmMoveToTrash,
      confirmPermanentDelete:
        typeof settings?.files?.confirmPermanentDelete === "boolean"
          ? settings.files.confirmPermanentDelete
          : DEFAULT_RENDERER_SETTINGS.files.confirmPermanentDelete,
      openRecentIn:
        settings?.files?.openRecentIn === "current-window" ||
        settings?.files?.openRecentIn === "new-window"
          ? settings.files.openRecentIn
          : DEFAULT_RENDERER_SETTINGS.files.openRecentIn,
    },
    appearance: {
      theme:
        settings?.appearance?.theme === "system" ||
        settings?.appearance?.theme === "dark" ||
        settings?.appearance?.theme === "light"
          ? settings.appearance.theme
          : DEFAULT_RENDERER_SETTINGS.appearance.theme,
    },
    agent: {
      hiddenModels: Array.isArray(settings?.agent?.hiddenModels)
        ? [...new Set(settings.agent.hiddenModels.filter(
            (value) => typeof value === "string" && value.trim() && value.length <= 512,
        ))]
        : [],
    },
    run: SETTINGS_NORMALIZE_RUN(settings?.run),
    terminal: {
      shell: typeof settings?.terminal?.shell === "string" &&
        settings.terminal.shell.length <= 512 &&
        !settings.terminal.shell.includes("\0")
        ? settings.terminal.shell
        : DEFAULT_RENDERER_SETTINGS.terminal.shell,
      args: typeof settings?.terminal?.args === "string" &&
        settings.terminal.args.length <= 4096 &&
        !settings.terminal.args.includes("\0")
        ? settings.terminal.args
        : DEFAULT_RENDERER_SETTINGS.terminal.args,
    },
    lsp: {
      enabled: typeof settings?.lsp?.enabled === "boolean"
        ? settings.lsp.enabled
        : DEFAULT_RENDERER_SETTINGS.lsp.enabled,
      servers: SETTINGS_SANITIZE_LSP_SERVERS(settings?.lsp?.servers),
    },
    keybindings: Object.fromEntries(
      Object.entries(DEFAULT_KEYBINDINGS).map(([action, shortcut]) => [
        action,
        settings?.keybindings?.[action] === null
          ? null
          : SETTINGS_IS_VALID_KEYBINDING(settings?.keybindings?.[action])
            ? settings.keybindings[action]
            : shortcut,
      ]),
    ),
  };

  if (typeof USERCONFIG_KEYBINDING !== "undefined") {
    for (const binding of USERCONFIG_KEYBINDING) {
      binding.key = RENDERER_SETTINGS.keybindings[binding.action];
    }
  }
}

function SETTINGS_NORMALIZE_RUN(run) {
  const clean = (value, limit) => typeof value === "string" && value.length <= limit && !value.includes("\0") ? value : "";
  return Object.fromEntries(["node", "python", "c", "cpp"].map((runtime) => [
    runtime, {
      path: clean(run?.[runtime]?.path, 2048).trim(),
      ...(runtime === "c" || runtime === "cpp" ? { args: clean(run?.[runtime]?.args, 4096) } : {}),
    },
  ]));
}

function SETTINGS_GET(key) {
  let value = RENDERER_SETTINGS;
  for (const segment of String(key).split(".")) {
    if (!value || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function SETTINGS_VALIDATE_KEYBINDING(action, shortcut) {
  if (shortcut === null || shortcut === undefined) {
    return { valid: true };
  }

  if (!SETTINGS_IS_VALID_KEYBINDING(shortcut)) {
    return { valid: false, invalid: true };
  }

  const normalized = CONFIG_KEYBINDING_NORMALIZE(shortcut);
  for (const [otherAction, otherShortcut] of Object.entries(
    RENDERER_SETTINGS.keybindings || {},
  )) {
    if (otherAction === action) continue;
    if (
      otherShortcut === null ||
      otherShortcut === undefined ||
      String(otherShortcut).trim() === ""
    )
      continue;

    const otherNormalized = CONFIG_KEYBINDING_NORMALIZE(otherShortcut);
    if (normalized === otherNormalized) {
      const binding =
        typeof USERCONFIG_KEYBINDING !== "undefined"
          ? USERCONFIG_KEYBINDING.find((b) => b.action === otherAction)
          : null;
      const actionLabel =
        binding?.description || otherAction.replace(/_/g, " ");
      return {
        valid: false,
        conflictAction: otherAction,
        conflictLabel: actionLabel,
        conflictShortcut: CONFIG_KEYBINDING_DISPLAY(otherShortcut),
        conflictRawShortcut: otherShortcut,
      };
    }
  }

  return { valid: true };
}

const validateKeybindingAssignment = SETTINGS_VALIDATE_KEYBINDING;

async function SETTINGS_SET(key, value) {
  const parts = String(key).split(".");
  const [section, property, field] = parts;
  const container = field ? SETTINGS_GET(`${section}.${property}`) : SETTINGS_GET(section);
  const target = field || property;
  if (parts.length > 3 || (field && section !== "run") || !container || !Object.hasOwn(container, target)) {
    return section === "keybindings" ? { success: false } : false;
  }

  const previous = container[target];
  if (section === "run") {
    const limit = field === "path" ? 2048 : 4096;
    if (typeof value !== "string" || value.length > limit || value.includes("\0")) return false;
    if (field === "path") value = value.trim();
  }

  if (section === "keybindings") {
    const validation = SETTINGS_VALIDATE_KEYBINDING(property, value);
    if (!validation.valid) {
      return { success: false, error: validation };
    }
  }

  if (section === "lsp") {
    if (property === "enabled" && typeof value !== "boolean") return false;
    if (property === "servers") {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      if (Object.keys(value).length > 64) return false;
      for (const id of Object.keys(value)) {
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return false;
      }
    }
  }

  if (
    section === "editor" &&
    (property === "indentationGuides" || property === "folding") &&
    typeof value !== "boolean"
  ) {
    return false;
  }

  if (section === "appearance" && property === "theme") {
    if (value !== "system" && value !== "dark" && value !== "light") {
      return false;
    }
  }

  if (section === "git" && property === "path") {
    if (
      typeof value !== "string" ||
      value.length > 2048 ||
      value.includes("\0")
    ) {
      return false;
    }
    value = value.trim();
  }

  if (section === "git" && property === "mainBranch") {
    if (
      typeof value !== "string" ||
      !SETTINGS_IS_VALID_GIT_BRANCH(value)
    ) {
      return false;
    }
    value = value.trim();
  }

  if (section === "terminal") {
    if (property === "shell" &&
        (typeof value !== "string" || value.length > 512 || value.includes("\0"))) {
      return false;
    }
    if (property === "args" &&
        (typeof value !== "string" || value.length > 4096 || value.includes("\0"))) {
      return false;
    }
  }

  if (
    section === "files" &&
    (property === "autoSave" ||
      property === "confirmMoveToTrash" ||
      property === "confirmPermanentDelete") &&
    typeof value !== "boolean"
  ) {
    return false;
  }

  if (
    section === "files" &&
    property === "openRecentIn" &&
    value !== "current-window" &&
    value !== "new-window"
  ) {
    return false;
  }

  if (section === "agent" && property === "hiddenModels") {
    if (
      !Array.isArray(value) ||
      value.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 512)
    ) return false;
    value = [...new Set(value)];
  }
  container[target] = value;
  let saved = false;
  try {
    saved = await window.api.setSetting(key, value);
  } catch (error) {
    container[target] = previous;
    console.error(`[Settings] Failed to save ${key}`, error);
    return false;
  }
  if (!saved) container[target] = previous;
  if (
    saved &&
    section === "keybindings" &&
    typeof USERCONFIG_KEYBINDING !== "undefined"
  ) {
    const binding = USERCONFIG_KEYBINDING.find(
      (item) => item.action === property,
    );
    if (binding) binding.key = value;
  }
  if (section === "keybindings") {
    return saved ? { success: true } : { success: false };
  }
  return saved;
}
