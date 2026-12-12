const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadGlobal } = require("./helpers/runtime");

const root = path.resolve(__dirname, "..");

function configuredBindings() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    `${fs.readFileSync(path.join(root, "src/config/Application.js"), "utf8")}
     this.bindings = USERCONFIG_KEYBINDING;`,
    context,
  );
  const bindings = Array.from(context.bindings);
  const defaults = {
    run_file: "Mod+R",
    reload_window: "Mod+R",
    stop_run: "Mod+.",
    lsp_code_action: "Mod+.",
  };
  for (const binding of bindings) binding.key = defaults[binding.action] || null;
  return bindings;
}

function harness(enabled) {
  const bindings = configuredBindings();
  const KeyBindingManager = loadGlobal(
    "src/js/manager/KeyBindingManager.js",
    "KeyBindingManager",
    {
      USERCONFIG_KEYBINDING: bindings,
      CONFIG_KEYBINDING_NORMALIZE: (value) => String(value || "")
        .toLowerCase().replace(/\s+/g, ""),
    },
  );
  const manager = Object.assign(Object.create(KeyBindingManager.prototype), {
    editor: {
      keyBinding: {
        isActionEnabled: (action) => enabled[action] === true,
      },
    },
  });
  return { manager, bindings };
}

test("Run/Reload and Stop/Code Actions collisions follow live action availability", () => {
  const { manager } = harness({
    run_file: true,
    reload_window: true,
    stop_run: true,
    lsp_code_action: true,
  });

  assert.equal(manager.resolveBinding("Mod+R").action, "run_file");
  assert.equal(manager.resolveBinding("Mod+.").action, "stop_run");
});

test("conflicting shortcut falls through only when the preferred action is unavailable", () => {
  const { manager } = harness({
    run_file: false,
    reload_window: true,
    stop_run: false,
    lsp_code_action: true,
  });

  assert.equal(manager.resolveBinding("Mod+R").action, "reload_window");
  assert.equal(manager.resolveBinding("Mod+.").action, "lsp_code_action");
  assert.equal(manager.getEffectiveShortcut("run_file"), null);
  assert.equal(manager.getEffectiveShortcut("lsp_code_action"), "Mod+.");
});

test("customized accelerators retain their configured owner", () => {
  const { manager, bindings } = harness({
    run_file: false,
    reload_window: true,
    stop_run: false,
    lsp_code_action: true,
  });
  bindings.find((binding) => binding.action === "run_file").key = "Alt+R";
  bindings.find((binding) => binding.action === "reload_window").key = "Mod+R";

  assert.equal(manager.resolveBinding("Mod+R").action, "reload_window");
  assert.equal(manager.getEffectiveShortcut("run_file"), "Alt+R");
});

test("declared default collision order gives Run and Stop priority when available", () => {
  const actions = configuredBindings();
  const index = (action) => actions.findIndex((binding) => binding.action === action);
  assert.ok(index("run_file") < index("reload_window"));
  assert.ok(index("stop_run") < index("lsp_code_action"));
});
