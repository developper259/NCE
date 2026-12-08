const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const AgentSessionListView = loadGlobal(
  "src/js/sidebar/AgentSessionListView.js",
  "AgentSessionListView",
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
