const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const buildInputContextMenu = loadGlobal(
  "src/js/contextMenu/Input.ContextMenu.js",
  "buildInputContextMenu",
  { window: { getSelection: () => ({ toString: () => "selected" }) } },
);

function input(type = "text", overrides = {}) {
  return {
    type,
    value: "hello",
    selectionStart: 1,
    selectionEnd: 3,
    disabled: false,
    readOnly: false,
    matches(selector) {
      return selector.split(",").map((part) => part.trim()).includes("input");
    },
    ...overrides,
  };
}

function textarea(overrides = {}) {
  return {
    value: "hello",
    selectionStart: 1,
    selectionEnd: 3,
    disabled: false,
    readOnly: false,
    matches(selector) {
      return selector.split(",").map((part) => part.trim()).includes("textarea");
    },
    ...overrides,
  };
}

function buildMenu() {
  return buildInputContextMenu({
    keyBindingManager: {
      isNativeTextInput(element) {
        return element.matches("textarea") ||
          (element.matches("input") &&
            ["text", "search", "password", "tel", "url"].includes(element.type));
      },
    },
  });
}

test("native input context menu only offers editing actions for supported text fields", () => {
  const menu = buildMenu();
  const unsupported = [input("email"), input("number"), {
    selectedIndex: 0,
    options: [{ text: "one" }],
    matches: (selector) => selector === "select",
  }];

  for (const element of unsupported) {
    assert.equal(menu.copy.enabled(element), false);
    assert.equal(menu.cut.enabled(element), false);
    assert.equal(menu.paste.enabled(element), false);
    assert.equal(menu.selectAll.enabled(element), false);
  }

  for (const element of [
    input("text"),
    input("search"),
    input("password"),
    input("tel"),
    input("url"),
    textarea(),
  ]) {
    assert.equal(menu.paste.enabled(element), true);
    assert.equal(menu.selectAll.enabled(element), true);
  }
});

test("readonly fields keep copy and select all while disabling cut and paste", () => {
  const menu = buildMenu();
  const element = input("text", { readOnly: true });

  assert.equal(menu.copy.enabled(element), true);
  assert.equal(menu.cut.enabled(element), false);
  assert.equal(menu.paste.enabled(element), false);
  assert.equal(menu.selectAll.enabled(element), true);
});
