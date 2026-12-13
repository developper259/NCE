const assert = require("node:assert/strict");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");

const Editor = loadGlobal("src/js/main/Editor.js", "Editor", {
  document: { addEventListener() {} },
  window: {},
});

function makeEditor() {
  const context = { hasActiveFile: false, canCycleTabs: false, actions: {} };
  const requests = [];
  const editor = Object.create(Editor.prototype);
  editor.keyBinding = { getMenuContext: () => context };
  editor.titleBar = { refreshDisabledItems() {} };
  editor.api = {
    setMenuContext(value) {
      let resolve;
      let reject;
      const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      requests.push({ context: value, resolve, reject, promise });
      return promise;
    },
  };
  editor.lastMenuContextSignature = null;
  editor.pendingMenuContextSignature = null;
  editor.menuContextSyncVersion = 0;
  return { editor, context, requests };
}

test("menu context deduplication retries after IPC rejection and caches only acknowledged state", async () => {
  const { editor, context, requests } = makeEditor();
  const warnings = [];
  const previousWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    assert.equal(editor.refreshMenuContext(), true);
    assert.equal(editor.refreshMenuContext(), false, "identical in-flight contexts are deduplicated");
    assert.equal(requests.length, 1);

    requests[0].reject(new Error("IPC unavailable"));
    await requests[0].promise.catch(() => {});
    await Promise.resolve();
    assert.equal(editor.lastMenuContextSignature, null,
      "a rejected request is not recorded as synchronized");
    assert.equal(editor.pendingMenuContextSignature, null);
    assert.equal(warnings.length, 1);

    assert.equal(editor.refreshMenuContext(), true,
      "the same context can be retried after a failed IPC request");
    assert.equal(requests.length, 2);
    requests[1].resolve(true);
    await requests[1].promise;
    await Promise.resolve();
    assert.equal(editor.lastMenuContextSignature, JSON.stringify(context));
    assert.equal(editor.refreshMenuContext(), false,
      "an acknowledged context is deduplicated");
  } finally {
    console.warn = previousWarn;
  }
});

test("stale menu context acknowledgements cannot replace the latest context", async () => {
  const { editor, context, requests } = makeEditor();
  assert.equal(editor.refreshMenuContext(), true);

  context.canCycleTabs = true;
  assert.equal(editor.refreshMenuContext(), true);
  requests[0].resolve(true);
  await requests[0].promise;
  await Promise.resolve();
  assert.equal(editor.lastMenuContextSignature, null,
    "an older response cannot mark a newer renderer state as synchronized");

  requests[1].resolve(true);
  await requests[1].promise;
  await Promise.resolve();
  assert.equal(editor.lastMenuContextSignature, JSON.stringify(context));
  assert.equal(editor.pendingMenuContextSignature, null);
});
