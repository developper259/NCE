import fs from "node:fs/promises";
import path from "node:path";
import type { LspServerConfiguration } from "../lsp/LspTypes";
import { DEFAULT_LSP_SETTINGS, isValidLspServers, sanitizeLspSettings, MAX_HOVER_DELAY, MIN_HOVER_DELAY } from "../lsp/LspSettings";
import { isValidGitBranchName } from "./GitBranchName";

export interface Settings {
  ui: {
    settingsCategory:
      | "Editor" | "Files" | "Shortcuts" | "Agent" | "Terminal" | "Git";
    settingsScrollTop: number;
  };
  editor: { tabWidth: number; indentationGuides: boolean; folding: boolean };
  git: { path: string; mainBranch: string };
  files: {
    autoSave: boolean;
    confirmMoveToTrash: boolean;
    confirmPermanentDelete: boolean;
    openRecentIn: "current-window" | "new-window";
  };
  appearance: { theme: ThemePreference };
  agent: { hiddenModels: string[] };
  terminal: { shell: string; args: string };
  /** Explicit runtime executables; empty means resolve them. */
  run: { node: { path: string }; python: { path: string }; c: { path: string; args: string }; cpp: { path: string; args: string } };
  lsp: {
    enabled: boolean;
    hoverAuto: boolean;
    hoverDelay: number;
    inlayHints: boolean;
    servers: Record<string, LspServerConfiguration>;
  };
  keybindings: Record<string, string | null>;
}

export type ThemePreference = "system" | "dark" | "light";

export const DEFAULT_KEYBINDINGS: Readonly<Record<string, string | null>> =
  Object.freeze({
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

const INTENTIONAL_DEFAULT_SHORTCUT_COLLISIONS = new Set([
  "reload_window:run_file",
  "lsp_code_action:stop_run",
]);

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  ui: Object.freeze({ settingsCategory: "Editor" as const, settingsScrollTop: 0 }),
  editor: Object.freeze({ tabWidth: 2, indentationGuides: true, folding: true }),
  git: Object.freeze({ path: "", mainBranch: "main" }),
  files: Object.freeze({
    autoSave: false,
    confirmMoveToTrash: true,
    confirmPermanentDelete: true,
    openRecentIn: "current-window" as const,
  }),
  appearance: Object.freeze({ theme: "system" as ThemePreference }),
  agent: { hiddenModels: [] as string[] },
  terminal: { shell: "", args: "" },
  /**
   * Explicit runtime executables, by runtime.
   *
   * Empty means "resolve it": NCE's embedded Node, then the Version Manager,
   * then the PATH. A path set here is used as given, because a user who names
   * an interpreter means that interpreter, and silently running a different
   * one would be worse than failing.
   */
  run: { node: { path: "" }, python: { path: "" }, c: { path: "", args: "" }, cpp: { path: "", args: "" } },
  lsp: Object.freeze({
    enabled: DEFAULT_LSP_SETTINGS.enabled,
    hoverAuto: DEFAULT_LSP_SETTINGS.hoverAuto,
    hoverDelay: DEFAULT_LSP_SETTINGS.hoverDelay,
    inlayHints: DEFAULT_LSP_SETTINGS.inlayHints,
    servers: Object.freeze({}) as Record<string, LspServerConfiguration>,
  }),
  keybindings: DEFAULT_KEYBINDINGS,
});

const KNOWN_KEYS = new Set([
  "ui.settingsCategory",
  "ui.settingsScrollTop",
  "editor.tabWidth",
  "editor.indentationGuides",
  "editor.folding",
  "git.path",
  "git.mainBranch",
  "files.autoSave",
  "files.confirmMoveToTrash",
  "files.confirmPermanentDelete",
  "files.openRecentIn",
  "appearance.theme",
  "agent.hiddenModels",
  "terminal.shell",
  "terminal.args",
  "run.node.path",
  "run.python.path",
  "run.c.path", "run.cpp.path", "run.c.args", "run.cpp.args",
  "lsp.enabled",
  "lsp.hoverAuto",
  "lsp.hoverDelay",
  "lsp.inlayHints",
  "lsp.servers",
  ...Object.keys(DEFAULT_KEYBINDINGS).map((action) => `keybindings.${action}`),
]);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const KEYBINDING_NAMED_KEYS = new Set([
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
const KEYBINDING_PUNCTUATION = new Set(")!@#$%^&*(:;=<,_->.?/~`{][|\\}\"".split(""));
const KEYBINDING_MODIFIERS = new Set([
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

export function isValidKeybinding(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    return false;
  }

  const parts = value.split("+").map((part) => part.trim());
  const key = parts.pop()?.toLowerCase() || "";
  if (!key || parts.some((part) => !KEYBINDING_MODIFIERS.has(part.toLowerCase()))) {
    return false;
  }

  return (
    /^[a-z0-9]$/.test(key) ||
    /^f(?:[1-9]|1[0-9]|2[0-4])$/.test(key) ||
    KEYBINDING_NAMED_KEYS.has(key) ||
    (Array.from(key).length === 1 && KEYBINDING_PUNCTUATION.has(key))
  );
}

export function normalizeKeybinding(
  key: string | null | undefined,
  platform: string = process.platform,
): string {
  if (!key || !String(key).trim()) return "";
  const primaryModifier = platform === "darwin" ? "meta" : "ctrl";
  const parts = String(key)
    .split("+")
    .map((part) => {
      const value = part.trim().toLowerCase();
      if (value === "mod") return primaryModifier;
      if (value === "cmd" || value === "command") return "meta";
      if (value === "control") return "ctrl";
      if (value === "option") return "alt";
      return value;
    });

  if (parts.length > 1) {
    const lastKey = parts.pop()!;
    parts.sort();
    parts.push(lastKey);
  }

  return parts.join("+");
}

export class SettingsManager {
  readonly settingsPath: string;
  private settings: any = clone(DEFAULT_SETTINGS);
  private writeQueue: Promise<boolean> = Promise.resolve(true);

  constructor(userDataPath: string) {
    this.settingsPath = path.join(userDataPath, "settings.json");
  }

  async initialize(): Promise<Settings> {
    let source: Record<string, unknown> = {};
    let missing = false;
    try {
      const content = await fs.readFile(this.settingsPath, "utf8");
      const parsed: unknown = JSON.parse(content);
      if (!isObject(parsed))
        throw new Error("settings.json must contain an object");
      source = parsed;
    } catch (error: any) {
      missing = error?.code === "ENOENT";
      if (!missing)
        console.warn(
          "[Settings] Invalid settings.json; restoring defaults",
          error,
        );
    }

    if (missing) {
      const legacyAutoSave = await this.readLegacyAutoSave();
      if (legacyAutoSave !== undefined) {
        source = { files: { autoSave: legacyAutoSave } };
      }
    }

    this.settings = this.validateAndMerge(source);
    await this.save();
    return this.getAll();
  }

  async reload(): Promise<Settings | null> {
    try {
      const content = await fs.readFile(this.settingsPath, "utf8");
      const parsed: unknown = JSON.parse(content);
      if (!isObject(parsed)) {
        throw new Error("settings.json must contain an object");
      }
      this.settings = this.validateAndMerge(parsed, this.settings);
      return this.getAll();
    } catch (error) {
      console.error("[Settings] Failed to reload settings.json", error);
      return null;
    }
  }

  get(key: string): unknown {
    if (!KNOWN_KEYS.has(key)) return undefined;
    const [section, property, field] = key.split(".");
    const value = (this.settings as any)[section][property];
    return field ? value?.[field] : value;
  }

  getAll(): Settings {
    return {
      ui: {
        settingsCategory: this.settings.ui.settingsCategory,
        settingsScrollTop: this.settings.ui.settingsScrollTop,
      },
      editor: {
        tabWidth: this.settings.editor.tabWidth,
        indentationGuides: this.settings.editor.indentationGuides,
        folding: this.settings.editor.folding,
      },
      git: {
        path: this.settings.git.path,
        mainBranch: this.settings.git.mainBranch,
      },
      files: {
        autoSave: this.settings.files.autoSave,
        confirmMoveToTrash: this.settings.files.confirmMoveToTrash,
        confirmPermanentDelete: this.settings.files.confirmPermanentDelete,
        openRecentIn: this.settings.files.openRecentIn,
      },
      appearance: { theme: this.settings.appearance.theme },
      agent: {
        hiddenModels: [...this.settings.agent.hiddenModels],
      },
      terminal: {
        shell: this.settings.terminal.shell,
        args: this.settings.terminal.args,
      },
      run: {
        node: { path: this.settings.run?.node?.path ?? "" },
        python: { path: this.settings.run?.python?.path ?? "" },
        c: { ...this.settings.run.c },
        cpp: { ...this.settings.run.cpp },
      },
      lsp: {
        enabled: this.settings.lsp.enabled,
        hoverAuto: this.settings.lsp.hoverAuto,
        hoverDelay: this.settings.lsp.hoverDelay,
        inlayHints: this.settings.lsp.inlayHints,
        servers: JSON.parse(JSON.stringify(this.settings.lsp.servers)),
      },
      keybindings: Object.fromEntries(
        Object.keys(DEFAULT_KEYBINDINGS).map((action) => [
          action,
          this.settings.keybindings[action],
        ]),
      ),
    };
  }

  validateKeybindingAssignment(
    action: string,
    shortcut: string | null | undefined,
  ): {
    valid: boolean;
    conflictAction?: string;
    conflictShortcut?: string;
  } {
    if (
      shortcut === null ||
      shortcut === undefined ||
      String(shortcut).trim() === ""
    ) {
      return { valid: true };
    }

    const normalized = normalizeKeybinding(shortcut);
    if (!normalized) return { valid: true };

    for (const [otherAction, otherShortcut] of Object.entries(
      this.settings.keybindings || {},
    )) {
      if (otherAction === action) continue;
      if (!otherShortcut || !String(otherShortcut).trim()) continue;

      const otherNormalized = normalizeKeybinding(otherShortcut as string);
      if (normalized === otherNormalized) {
        return {
          valid: false,
          conflictAction: otherAction,
          conflictShortcut: otherShortcut as string,
        };
      }
    }

    return { valid: true };
  }

  set(key: string, value: unknown): Promise<boolean> {
    if (!this.isValid(key, value)) return Promise.resolve(false);
    this.writeQueue = this.writeQueue
      .catch(() => false)
      .then(async () => {
        const [section, property, field] = key.split(".");
        if (section === "keybindings") {
          const validation = this.validateKeybindingAssignment(
            property,
            value as string | null,
          );
          if (!validation.valid) return false;
        }

        const nextSettings = clone(this.settings);
        const settingsSection = (nextSettings as any)[section];
        const container = field ? settingsSection[property] : settingsSection;
        container[field || property] =
          key === "agent.hiddenModels"
            ? [...new Set(value as string[])]
            : key === "git.mainBranch" || (section === "run" && field === "path")
              ? (value as string).trim()
              : value;
        const saved = await this.writeSnapshot(nextSettings);
        if (saved) this.settings = nextSettings;
        return saved;
      });
    return this.writeQueue;
  }

  save(): Promise<boolean> {
    this.writeQueue = this.writeQueue
      .catch(() => false)
      .then(() => this.writeSnapshot(clone(this.settings)));
    return this.writeQueue;
  }

  private validateAndMerge(
    source: Record<string, unknown>,
    fallback: Settings = DEFAULT_SETTINGS,
  ): Settings & Record<string, unknown> {
    const hasExplicitSaveAs =
      isObject(source.keybindings) &&
      Object.hasOwn(source.keybindings, "save_as");
    const merged: any = clone(source);
    if (!isObject(merged.ui)) merged.ui = {};
    if (!isObject(merged.editor)) merged.editor = {};
    if (!isObject(merged.git)) merged.git = {};
    if (!isObject(merged.files)) merged.files = {};
    if (!isObject(merged.appearance)) merged.appearance = {};
    if (!isObject(merged.agent)) merged.agent = {};
    if (!isObject(merged.terminal)) merged.terminal = {};
    if (!isObject(merged.lsp)) merged.lsp = {};
    if (!isObject(merged.keybindings)) merged.keybindings = {};
    merged.ui.settingsCategory = this.isValid(
      "ui.settingsCategory",
      merged.ui.settingsCategory,
    )
      ? merged.ui.settingsCategory
      : fallback.ui.settingsCategory;
    merged.ui.settingsScrollTop = this.isValid(
      "ui.settingsScrollTop",
      merged.ui.settingsScrollTop,
    )
      ? merged.ui.settingsScrollTop
      : fallback.ui.settingsScrollTop;
    merged.editor.tabWidth = this.isValid(
      "editor.tabWidth",
      merged.editor.tabWidth,
    )
      ? merged.editor.tabWidth
      : fallback.editor.tabWidth;
    merged.editor.indentationGuides = this.isValid(
      "editor.indentationGuides",
      merged.editor.indentationGuides,
    )
      ? merged.editor.indentationGuides
      : fallback.editor.indentationGuides;
    merged.editor.folding = this.isValid("editor.folding", merged.editor.folding)
      ? merged.editor.folding
      : fallback.editor.folding;
    merged.git.path = this.isValid("git.path", merged.git.path)
      ? merged.git.path.trim()
      : fallback.git.path;
    merged.git.mainBranch = this.isValid(
      "git.mainBranch",
      merged.git.mainBranch,
    )
      ? merged.git.mainBranch.trim()
      : fallback.git.mainBranch;
    merged.files.autoSave = this.isValid(
      "files.autoSave",
      merged.files.autoSave,
    )
      ? merged.files.autoSave
      : fallback.files.autoSave;
    merged.files.confirmMoveToTrash = this.isValid(
      "files.confirmMoveToTrash",
      merged.files.confirmMoveToTrash,
    )
      ? merged.files.confirmMoveToTrash
      : typeof merged.files.confirmDelete === "boolean"
        ? merged.files.confirmDelete
        : fallback.files.confirmMoveToTrash;
    // The legacy non-empty-folder preference governed permanent deletion.
    // It is intentionally not migrated to the new preference: opting out of
    // that warning never opts a user into fewer permanent-delete safeguards.
    merged.files.confirmPermanentDelete = this.isValid(
      "files.confirmPermanentDelete",
      merged.files.confirmPermanentDelete,
    )
      ? merged.files.confirmPermanentDelete
      : fallback.files.confirmPermanentDelete;
    merged.files.openRecentIn = this.isValid(
      "files.openRecentIn",
      merged.files.openRecentIn,
    )
      ? merged.files.openRecentIn
      : fallback.files.openRecentIn;
    merged.appearance.theme = this.isValid(
      "appearance.theme",
      merged.appearance.theme,
    )
      ? merged.appearance.theme
      : fallback.appearance.theme;
    merged.agent.hiddenModels = this.isValid(
      "agent.hiddenModels",
      merged.agent.hiddenModels,
    )
      ? [...new Set(merged.agent.hiddenModels.filter((value: unknown) =>
          typeof value === "string" && value.trim().length > 0 && value.length <= 512,
        ))]
      : [...fallback.agent.hiddenModels];
    delete merged.agent.hiddenProviders;
    merged.terminal.shell = this.isValid("terminal.shell", merged.terminal.shell)
      ? merged.terminal.shell.trim()
      : fallback.terminal.shell;
    merged.terminal.args = this.isValid("terminal.args", merged.terminal.args)
      ? merged.terminal.args.trim()
      : fallback.terminal.args;
    // Runtime paths are validated like any other path setting: a string, no
    // NUL, bounded length. An invalid value falls back to "resolve it", which
    // is the safe state, rather than to a path that cannot exist.
    merged.run = isObject(merged.run) ? merged.run : {};
    for (const runtime of ["node", "python", "c", "cpp"] as const) {
      const section = isObject(merged.run[runtime]) ? merged.run[runtime] : {};
      const key = `run.${runtime}.path`;
      section.path = this.isValid(key, section.path)
        ? String(section.path).trim()
        : fallback.run[runtime].path;
      if (runtime === "c" || runtime === "cpp") {
        const argsKey = `run.${runtime}.args`;
        section.args = this.isValid(argsKey, section.args) ? String(section.args) : fallback.run[runtime].args;
      }
      merged.run[runtime] = section;
    }
    const normalizedLsp = sanitizeLspSettings(merged.lsp);
    merged.lsp = this.isValid("lsp.enabled", normalizedLsp.enabled)
      ? normalizedLsp
      : {
          enabled: fallback.lsp.enabled,
          hoverAuto: fallback.lsp.hoverAuto,
          hoverDelay: fallback.lsp.hoverDelay,
          inlayHints: fallback.lsp.inlayHints,
          servers: sanitizeLspSettings(fallback.lsp).servers,
        };

    const legacySaveShortcut = merged.keybindings.save;
    const legacySaveAsShortcuts = [
      "Mod+Shift+S",
      "Ctrl+Shift+S",
      "Meta+Shift+S",
    ];
    if (
      !hasExplicitSaveAs &&
      typeof legacySaveShortcut === "string" &&
      legacySaveAsShortcuts.some(
        (shortcut) =>
          normalizeKeybinding(shortcut) ===
          normalizeKeybinding(legacySaveShortcut),
      )
    ) {
      merged.keybindings.save_as = legacySaveShortcut;
      merged.keybindings.save = fallback.keybindings.save;
    }

    const seenShortcuts = new Map<string, string>();
    for (const action of Object.keys(DEFAULT_KEYBINDINGS)) {
      const key = `keybindings.${action}`;
      const candidate = merged.keybindings[action];
      const normalizedCandidate = typeof candidate === "string"
        ? normalizeKeybinding(candidate)
        : "";
      const conflictingAction = seenShortcuts.get(normalizedCandidate);
      if (
        conflictingAction &&
        this.isIntentionalDefaultShortcutCollision(
          action,
          conflictingAction,
          candidate,
          merged.keybindings[conflictingAction],
          fallback,
        )
      ) {
        merged.keybindings[action] = candidate;
        continue;
      }
      if (candidate === null) {
        merged.keybindings[action] = null;
      } else if (this.isValid(key, candidate)) {
        const normalized = normalizeKeybinding(candidate);
        if (seenShortcuts.has(normalized)) {
          const fallbackShortcut = fallback.keybindings[action];
          const fallbackNorm = fallbackShortcut
            ? normalizeKeybinding(fallbackShortcut)
            : "";
          if (fallbackShortcut && !seenShortcuts.has(fallbackNorm)) {
            merged.keybindings[action] = fallbackShortcut;
            seenShortcuts.set(fallbackNorm, action);
          } else {
            merged.keybindings[action] = null;
          }
        } else {
          merged.keybindings[action] = candidate;
          if (normalized) seenShortcuts.set(normalized, action);
        }
      } else {
        const fallbackShortcut = fallback.keybindings[action];
        const fallbackNorm = fallbackShortcut
          ? normalizeKeybinding(fallbackShortcut)
          : "";
        const fallbackConflict = seenShortcuts.get(fallbackNorm);
        if (
          fallbackConflict &&
          this.isIntentionalDefaultShortcutCollision(
            action,
            fallbackConflict,
            fallbackShortcut,
            merged.keybindings[fallbackConflict],
            fallback,
          )
        ) {
          merged.keybindings[action] = fallbackShortcut;
          continue;
        }
        if (fallbackShortcut && !seenShortcuts.has(fallbackNorm)) {
          merged.keybindings[action] = fallbackShortcut;
          if (fallbackNorm) seenShortcuts.set(fallbackNorm, action);
        } else {
          merged.keybindings[action] = null;
        }
      }
    }
    return merged;
  }

  private isIntentionalDefaultShortcutCollision(
    action: string,
    conflictingAction: string,
    candidate: unknown,
    conflictingShortcut: unknown,
    fallback: Settings,
  ): boolean {
    const pair = [action, conflictingAction].sort().join(":");
    if (!INTENTIONAL_DEFAULT_SHORTCUT_COLLISIONS.has(pair)) return false;
    const shortcut = DEFAULT_KEYBINDINGS[action];
    return Boolean(
      shortcut &&
      candidate === shortcut &&
      conflictingShortcut === shortcut &&
      fallback.keybindings[action] === shortcut &&
      fallback.keybindings[conflictingAction] === shortcut,
    );
  }

  private isValid(key: string, value: unknown): boolean {
    if (key === "ui.settingsCategory") {
      return ["Editor", "Files", "Shortcuts", "Agent", "Terminal", "Git"]
        .includes(String(value));
    }
    if (key === "ui.settingsScrollTop") {
      return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000;
    }
    if (key === "editor.tabWidth") {
      return (
        Number.isInteger(value) &&
        (value as number) >= 1 &&
        (value as number) <= 16
      );
    }
    if (key === "editor.indentationGuides") {
      return typeof value === "boolean";
    }
    if (key === "editor.folding") return typeof value === "boolean";
    if (key === "git.path") {
      return typeof value === "string" && value.length <= 2048 && !value.includes("\0");
    }
    if (key === "git.mainBranch") {
      return isValidGitBranchName(value);
    }
    if (
      key === "files.autoSave" ||
      key === "files.confirmMoveToTrash" ||
      key === "files.confirmPermanentDelete"
    ) {
      return typeof value === "boolean";
    }
    if (key === "files.openRecentIn") {
      return value === "current-window" || value === "new-window";
    }
    if (key === "appearance.theme") {
      return value === "system" || value === "dark" || value === "light";
    }
    if (key === "agent.hiddenModels") {
      return (
        Array.isArray(value) &&
        value.every(
          (entry) =>
            typeof entry === "string" &&
            entry.trim().length > 0 &&
            entry.length <= 512,
        )
      );
    }
    if (key === "terminal.shell") {
      return typeof value === "string" && value.length <= 512 && !value.includes("\0");
    }
    if (key === "terminal.args" || key === "run.c.args" || key === "run.cpp.args") {
      return typeof value === "string" && value.length <= 4096 && !value.includes("\0");
    }
    if (/^run\.(?:node|python|c|cpp)\.path$/.test(key)) {
      // A path, not a command line: bounded like git.path, and NUL-free.
      return typeof value === "string" && value.length <= 2048 && !value.includes("\0");
    }
    if (key === "lsp.enabled") {
      return typeof value === "boolean";
    }
    if (key === "lsp.hoverAuto") {
      return typeof value === "boolean";
    }
    if (key === "lsp.inlayHints") {
      return typeof value === "boolean";
    }
    if (key === "lsp.hoverDelay") {
      return typeof value === "number" && Number.isFinite(value) &&
        value >= MIN_HOVER_DELAY && value <= MAX_HOVER_DELAY;
    }
    if (key === "lsp.servers") {
      return isValidLspServers(value);
    }
    if (key.startsWith("keybindings.") && KNOWN_KEYS.has(key)) {
      if (value === null) return true;
      return isValidKeybinding(value);
    }
    return false;
  }

  private async readLegacyAutoSave(): Promise<boolean | undefined> {
    try {
      const legacy = JSON.parse(
        await fs.readFile(
          path.join(path.dirname(this.settingsPath), "state.json"),
          "utf8",
        ),
      );
      return typeof legacy?.preferences?.autoSave === "boolean"
        ? legacy.preferences.autoSave
        : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeSnapshot(
    snapshot: Record<string, unknown>,
  ): Promise<boolean> {
    const temporaryPath = `${this.settingsPath}.tmp`;
    try {
      await fs.mkdir(path.dirname(this.settingsPath), { recursive: true });
      const handle = await fs.open(temporaryPath, "w");
      try {
        await handle.writeFile(
          `${JSON.stringify(snapshot, null, 2)}\n`,
          "utf8",
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporaryPath, this.settingsPath);
      try {
        const directory = await fs.open(path.dirname(this.settingsPath), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      } catch {}
      return true;
    } catch (error) {
      console.error("[Settings] Failed to save settings.json", error);
      try {
        await fs.unlink(temporaryPath);
      } catch {}
      return false;
    }
  }
}
