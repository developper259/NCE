const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

function createFakeElement(tagName) {
  const classes = new Set();
  const listeners = new Map();
  let className = "";
  let ownText = "";
  const element = {
    tagName,
    children: [],
    dataset: {},
    attributes: {},
    hidden: false,
    scrollTop: 0,
    get className() { return className; },
    set className(value) {
      className = String(value || "");
      classes.clear();
      for (const token of className.split(/\s+/).filter(Boolean)) classes.add(token);
    },
    classList: {
      add(token) { classes.add(token); },
      toggle(token, force) {
        const enabled = force === undefined ? !classes.has(token) : Boolean(force);
        if (enabled) classes.add(token);
        else classes.delete(token);
        return enabled;
      },
      contains(token) { return classes.has(token); },
    },
    get textContent() { return ownText + this.children.map((child) => child.textContent || "").join(""); },
    set textContent(value) { ownText = String(value ?? ""); this.children = []; },
    get childElementCount() { return this.children.length; },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    append(...children) { for (const child of children) this.appendChild(child); },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    addEventListener(name, callback) { listeners.set(name, callback); },
    querySelector(selector) {
      const classToken = selector.startsWith(".") ? selector.slice(1) : null;
      for (const child of this.children) {
        if (classToken && child.classList?.contains(classToken)) return child;
        const nested = child.querySelector?.(selector);
        if (nested) return nested;
      }
      return null;
    },
    focus() {},
    click() { listeners.get("click")?.({ stopPropagation() {} }); },
  };
  return element;
}

const AgentSessionListView = loadGlobal(
  "src/js/sidebar/AgentSessionListView.js",
  "AgentSessionListView",
  { document: { activeElement: null, createElement: createFakeElement } },
);

test("Agent session list filtering and sorting scale across expected session counts", () => {
  for (const count of [0, 1, 5, 20, 100, 500]) {
    const sessions = Array.from({ length: count }, (_, index) => ({
      id: `session-${String(index).padStart(3, "0")}`,
      title: `Conversation ${index}`,
      createdAt: index,
      lastActivityAt: index,
    }));
    const sorted = AgentSessionListView.filterAndSortSessions(sessions);
    assert.equal(sorted.length, count);
    assert.equal(sorted[0]?.id, count ? `session-${String(count - 1).padStart(3, "0")}` : undefined);
    assert.equal(sorted.at(-1)?.id, count ? "session-000" : undefined);
  }
});

test("Agent session list search is case insensitive, title based, and leaves source order untouched", () => {
  const sessions = [
    { id: "older", title: "Refactor LSP", createdAt: 1, lastActivityAt: 1 },
    { id: "newer", title: "Fix the TERMINAL", createdAt: 2, lastActivityAt: 2 },
    { id: "irrelevant", title: "Git integration", createdAt: 3, lastActivityAt: 3 },
  ];
  const results = AgentSessionListView.filterAndSortSessions(sessions, "tErMiNaL");
  assert.deepEqual(Array.from(results, ({ id }) => id), ["newer"]);
  assert.deepEqual(sessions.map(({ id }) => id), ["older", "newer", "irrelevant"]);
  assert.deepEqual(Array.from(AgentSessionListView.filterAndSortSessions(sessions, "missing")), []);
});

test("Agent session list sorting uses a deterministic tie break", () => {
  const sessions = [
    { id: "z-session", title: "Z", createdAt: 10, lastActivityAt: 10 },
    { id: "a-session", title: "A", createdAt: 10, lastActivityAt: 10 },
  ];
  assert.deepEqual(
    Array.from(AgentSessionListView.filterAndSortSessions(sessions), ({ id }) => id),
    ["a-session", "z-session"],
  );
});

test("Agent session list keeps in-memory sessions visible when secure storage is unavailable", () => {
  let retryCalls = 0;
  const sidebar = {
    activeSessionId: null,
    getSessionListState: () => ({ state: "idle", label: "" }),
    retryConversationLoad: () => { retryCalls++; },
  };
  const view = new AgentSessionListView(sidebar);
  view.create();
  const summaries = [
    { id: "local-a", title: "Local A", createdAt: 1, lastActivityAt: 2, persisted: false },
    { id: "local-b", title: "Local B", createdAt: 1, lastActivityAt: 1, persisted: false },
  ];
  view.render(summaries, { error: { reason: "INSECURE_STORAGE_BACKEND" } });

  assert.equal(view.persistenceWarning.hidden, false);
  assert.match(view.persistenceWarningMessage.textContent, /only in this window/);
  assert.match(view.persistenceWarningMessage.textContent, /won't be saved after NCE closes/);
  const rows = view.listElement.children.filter((child) => child.classList.contains("agent-session-row"));
  assert.deepEqual(rows.map((row) => row.children[0].dataset.sessionId), ["local-a", "local-b"]);
  view.render(summaries, { error: { reason: "INSECURE_STORAGE_BACKEND" }, retrying: true });
  assert.equal(view.persistenceRetryButton.disabled, true);
  view.render(summaries, { error: { reason: "INSECURE_STORAGE_BACKEND" } });
  view.persistenceWarning.querySelector(".agent-session-retry-button").click();
  assert.equal(retryCalls, 1, "Retry remains available beside local sessions");
});

test("Agent session list distinguishes an unavailable empty store from an empty persisted list", () => {
  const view = new AgentSessionListView({ retryConversationLoad() {} });
  view.create();
  view.render([], { error: { reason: "ENCRYPTION_UNAVAILABLE" } });
  assert.equal(view.persistenceWarning.hidden, true);
  assert.match(view.listElement.children[0].textContent, /Conversation storage unavailable/);
  assert.ok(view.listElement.children[0].querySelector(".agent-session-retry-button"));

  view.render([], {});
  assert.match(view.listElement.children[0].textContent, /No sessions yet/);
  assert.equal(view.listElement.children[0].querySelector(".agent-session-retry-button"), null);
});
