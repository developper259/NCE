const assert = require("node:assert/strict");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadGlobal } = require("./helpers/runtime");
const { AgentConversationStore } = require("../dist/ts/manager/AgentConversationStore.js");

const AgentSidebar = loadGlobal("src/js/sidebar/Agent.Sidebar.js", "AgentSidebar", {
  Sidebar: class Sidebar {},
});

function fakeSafeStorage({ available = true, backend = "keychain" } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from(`wrapped:${text}`),
    decryptString: (buffer) => {
      const value = buffer.toString();
      if (!value.startsWith("wrapped:")) throw new Error("bad wrapped key");
      return value.slice(8);
    },
  };
}

function snapshot(id, content = "SUPER_PRIVATE_MESSAGE_123", updatedAt = 2) {
  return {
    version: 1,
    id,
    title: "PRIVATE_CONVERSATION_TITLE",
    createdAt: 1,
    updatedAt,
    apiKey: "sk-private-key-123456",
    messages: [
      { role: "user", content, streaming: true, manualContextItems: [
        { type: "file", label: "PERSISTED_CONTEXT_LABEL", title: "src/Agent.js", relativePath: "src/Agent.js", workspaceRoot: "/private/workspace", absolutePath: "/private/workspace/src/Agent.js", content: "PRIVATE_FILE_CONTENT" },
      ] },
      { type: "assistant", role: "agent", content: "Partial private response", streaming: true },
      { type: "activity", role: "activity", status: "running", items: [
        { type: "tool", title: "Running tests", status: "running", args: { code: "PRIVATE_ARGS" } },
        { type: "approval", title: "Allow execution?", status: "pending", approvalId: "approval-secret" },
      ] },
    ],
    usage: { runs: 3, userMessages: 1, modelRequests: 2, requestKeys: ["request-id"] },
    draft: "DO_NOT_PERSIST_DRAFT",
    queue: ["DO_NOT_PERSIST_QUEUE"],
  };
}

async function createStore(options) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "nce-agent-store-"));
  const store = new AgentConversationStore(root, options || fakeSafeStorage());
  await store.initialize();
  return { root, store, restart: async () => {
    const next = new AgentConversationStore(root, options || fakeSafeStorage());
    await next.initialize();
    return next;
  } };
}

test("AgentConversationStore keeps epoch timestamps and accepts repeated saves", async () => {
  const { root, store } = await createStore();
  try {
    const now = Date.now();
    const first = snapshot("session-epoch", "first version", now);
    first.createdAt = now;
    assert.equal(await store.save(first), true);
    const second = snapshot("session-epoch", "second version", now + 5);
    second.createdAt = now;
    assert.equal(await store.save(second), true, "a newer epoch timestamp must be accepted");
    const loaded = await store.load();
    const session = loaded.sessions.find((entry) => entry.id === "session-epoch");
    assert.equal(session.messages[0].content, "second version");
    assert.ok(session.updatedAt >= now, "stored timestamps must keep epoch precision");
    const stale = snapshot("session-epoch", "stale version", now + 1);
    stale.createdAt = now;
    assert.equal(await store.save(stale), false, "older timestamps must still be rejected");
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore encrypts global conversation snapshots and restores runtime-safe data", async () => {
  const { root, store, restart } = await createStore();
  try {
    assert.equal(store.getStatus().available, true);
    await store.save(snapshot("session-a"));
    await store.setActive("session-a");
    const files = [];
    async function scan(dir) {
      for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await scan(file);
        else files.push(await fsp.readFile(file));
      }
    }
    await scan(store.root);
    const disk = Buffer.concat(files).toString();
    for (const secret of ["SUPER_PRIVATE_MESSAGE_123", "PRIVATE_CONVERSATION_TITLE", "sk-private-key-123456", "PRIVATE_ARGS", "DO_NOT_PERSIST_DRAFT", "PERSISTED_CONTEXT_LABEL", "PRIVATE_FILE_CONTENT", "/private/workspace"]) {
      assert.equal(disk.includes(secret), false, `plaintext leaked: ${secret}`);
    }
    const keyEnvelope = await fsp.readFile(path.join(store.root, "master-key.json"), "utf8");
    assert.equal(keyEnvelope.includes("wrapped:"), false);
    const encryptedKey = JSON.parse(keyEnvelope).encryptedKey;
    const rawKeyBase64 = Buffer.from(fakeSafeStorage().decryptString(Buffer.from(encryptedKey, "base64")), "base64").toString("base64");
    assert.equal(disk.includes(rawKeyBase64), false, "raw AES key leaked");
    assert.equal(store.root, path.join(root, "agent-conversations"));
    assert.equal(await fsp.stat(path.join(root, ".nce")).catch(() => null), null);
    const restored = await restart();
    const loaded = await restored.load();
    assert.deepEqual(loaded.sessionIds, ["session-a"]);
    assert.equal(loaded.activeSessionId, "session-a");
    assert.equal(loaded.sessions[0].messages[0].content, "SUPER_PRIVATE_MESSAGE_123");
    assert.deepEqual(JSON.parse(JSON.stringify(loaded.sessions[0].messages[0].manualContextItems)), [
      { type: "file", label: "PERSISTED_CONTEXT_LABEL", title: "src/Agent.js", relativePath: "src/Agent.js", workspaceRoot: "/private/workspace" },
    ]);
    assert.equal(loaded.sessions[0].messages[1].streaming, false);
    assert.equal(loaded.sessions[0].messages[2].status, "cancelled");
    assert.equal(loaded.sessions[0].messages[2].items.some((item) => item.type === "approval"), false);
    assert.equal(loaded.sessions[0].usage.runs, 3);
    assert.equal("requestKeys" in loaded.sessions[0].usage, false);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore rejects tampered ciphertext and keeps other sessions loadable", async () => {
  const { root, store, restart } = await createStore();
  try {
    await store.save(snapshot("good-a", "good content"));
    await store.save(snapshot("bad-b", "bad content"));
    const file = path.join(store.sessionsRoot, "bad-b.enc");
    const envelope = JSON.parse(await fsp.readFile(file, "utf8"));
    envelope.tag = Buffer.alloc(16, 0).toString("base64");
    await fsp.writeFile(file, JSON.stringify(envelope));
    const loaded = await (await restart()).load();
    assert.deepEqual(loaded.sessionIds, ["good-a"]);
    assert.equal(loaded.sessions[0].messages[0].content, "good content");
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore refuses plaintext backends without creating conversation files", async () => {
  for (const storage of [fakeSafeStorage({ available: false }), fakeSafeStorage({ backend: "basic_text" })]) {
    const { root, store } = await createStore(storage);
    try {
      assert.equal(store.getStatus().available, false);
      assert.equal(store.getStatus().storageBackend, storage.getSelectedStorageBackend());
      assert.equal(await store.save(snapshot("session-a")), false);
      assert.equal(await fsp.stat(store.root).catch(() => null), null);
    } finally { await fsp.rm(root, { recursive: true, force: true }); }
  }
});

test("AgentConversationStore fails closed when the safeStorage backend cannot be verified", async () => {
  const storage = fakeSafeStorage();
  storage.getSelectedStorageBackend = () => { throw new Error("backend query failed"); };
  const { root, store } = await createStore(storage);
  try {
    assert.equal(store.getStatus().available, false);
    assert.equal(store.getStatus().reason, "STORE_ERROR");
    assert.equal(await store.save(snapshot("session-a")), false);
    assert.equal(await fsp.stat(store.root).catch(() => null), null);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore serializes concurrent saves, rejects traversal IDs, and deletes sessions", async () => {
  const { root, store, restart } = await createStore();
  try {
    assert.equal(await store.save(snapshot("../../agent-secrets.json")), false);
    await Promise.all([
      store.save(snapshot("session-a", "version A", 2)),
      store.save(snapshot("session-a", "version B", 3)),
      store.save(snapshot("session-a", "version C", 4)),
    ]);
    assert.equal((await (await restart()).load()).sessions[0].messages[0].content, "version C");
    assert.equal(await store.delete("session-a"), true);
    assert.equal((await (await restart()).load()).sessions.length, 0);
    assert.equal(await fsp.stat(path.join(store.sessionsRoot, "session-a.enc")).catch(() => null), null);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore rejects stale and same-revision conflicting window snapshots", async () => {
  const { root, store, restart } = await createStore();
  try {
    assert.equal(await store.save(snapshot("shared-session", "latest", 20)), true);
    assert.equal(await store.save(snapshot("shared-session", "stale", 19)), false);
    assert.equal(await store.save(snapshot("shared-session", "same-revision-conflict", 20)), false);
    assert.equal((await (await restart()).load()).sessions[0].messages[0].content, "latest");
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore preserves the prior encrypted session after an atomic write failure", async () => {
  const { root, store, restart } = await createStore();
  try {
    await store.save(snapshot("atomic-session", "durable version"));
    const file = path.join(store.sessionsRoot, "atomic-session.enc");
    const previous = await fsp.readFile(file, "utf8");
    const base = fsp;
    store.filesystem = new Proxy(base, {
      get(target, property) {
        if (property === "open") return async (filePath, ...args) => {
          const handle = await base.open(filePath, ...args);
          if (String(filePath).endsWith(".tmp")) {
            return {
              writeFile: async () => { throw new Error("simulated disk error"); },
              sync: handle.sync.bind(handle),
              close: handle.close.bind(handle),
            };
          }
          return handle;
        };
        const value = target[property];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await assert.rejects(store.save(snapshot("atomic-session", "must not replace", 3)));
    assert.equal(await fsp.readFile(file, "utf8"), previous);
    assert.equal((await (await restart()).load()).sessions[0].messages[0].content, "durable version");
    assert.equal((await fsp.readdir(store.sessionsRoot)).some((name) => name.endsWith(".tmp")), false);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore does not replace the master key when encrypted data already exists", async () => {
  const { root, store, restart } = await createStore();
  try {
    await store.save(snapshot("keep-session", "must remain encrypted"));
    const sessionFile = path.join(store.sessionsRoot, "keep-session.enc");
    const before = await fsp.readFile(sessionFile, "utf8");
    await fsp.rm(path.join(store.root, "master-key.json"));
    const unavailable = await restart();
    assert.equal(unavailable.getStatus().available, false);
    assert.equal(await fsp.readFile(sessionFile, "utf8"), before);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore does not rewrite the index for each conversation checkpoint", async () => {
  const { root, store } = await createStore();
  try {
    let indexWrites = 0;
    const base = fsp;
    store.filesystem = new Proxy(base, {
      get(target, property) {
        if (property === "rename") return async (from, to) => {
          if (String(to).endsWith("index.enc")) indexWrites++;
          return base.rename(from, to);
        };
        const value = target[property];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const checkpoint = (response, updatedAt) => {
      const value = snapshot("checkpoint-session", "stable user prompt", updatedAt);
      value.messages[1].content = response;
      return value;
    };
    await store.save(checkpoint("first streamed response", 2));
    await store.save(checkpoint("longer streamed response", 3));
    await store.save(checkpoint("final streamed response", 4));
    assert.equal(indexWrites, 1);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore lists encrypted lightweight summaries and loads one selected history", async () => {
  const { root, store } = await createStore();
  try {
    const conversation = snapshot("summary-session", "Find this private prompt", 10);
    conversation.lastActivityAt = 1234;
    await store.save(conversation);
    let historyReads = 0;
    const base = fsp;
    store.filesystem = new Proxy(base, {
      get(target, property) {
        if (property === "readFile") return async (file, ...args) => {
          if (String(file).endsWith("summary-session.enc")) historyReads++;
          return base.readFile(file, ...args);
        };
        const value = target[property];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const listed = await store.listSummaries();
    assert.deepEqual(listed.sessionIds, ["summary-session"]);
    assert.equal(listed.summaries[0].title, "PRIVATE_CONVERSATION_TITLE");
    assert.equal(listed.summaries[0].lastActivityAt, 1234);
    assert.equal(listed.summaries[0].preview, "Find this private prompt");
    assert.equal(historyReads, 0, "the list must not hydrate conversation histories");

    const loaded = await store.loadSession("summary-session");
    assert.equal(loaded.messages[0].content, "Find this private prompt");
    assert.equal(historyReads, 1, "opening a session reads only that history");
    assert.equal(await store.rename("summary-session", "Renamed conversation"), true);
    assert.equal((await store.listSummaries()).summaries[0].title, "Renamed conversation");
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore migrates a version one index to summaries without changing histories", async () => {
  const { root, store } = await createStore();
  try {
    await store.save(snapshot("migration-session", "preserved history", 10));
    const historyPath = path.join(store.sessionsRoot, "migration-session.enc");
    const historyBefore = await fsp.readFile(historyPath, "utf8");
    const legacyIndex = store.encrypt(JSON.stringify({
      version: 1,
      activeSessionId: "migration-session",
      sessionIds: ["migration-session"],
    }), store.aad("index"));
    await fsp.writeFile(path.join(store.root, "index.enc"), legacyIndex);

    const restored = new AgentConversationStore(root, fakeSafeStorage());
    await restored.initialize();
    const listed = await restored.listSummaries();
    assert.deepEqual(listed.sessionIds, ["migration-session"]);
    assert.equal(listed.summaries[0].preview, "preserved history");
    assert.equal((await restored.loadSession("migration-session")).messages[0].content, "preserved history");
    assert.equal(await fsp.readFile(historyPath, "utf8"), historyBefore);
    const indexText = restored.decrypt(
      await fsp.readFile(path.join(restored.root, "index.enc"), "utf8"),
      restored.aad("index"),
    );
    assert.equal(JSON.parse(indexText).version, 2);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentConversationStore keeps global session order and active selection across workspace changes", async () => {
  const { root, store, restart } = await createStore();
  try {
    for (const id of ["conversation-a", "conversation-b", "conversation-c"]) {
      await store.save(snapshot(id, id));
    }
    await store.setActive("conversation-b");
    const workspaceA = path.join(root, "project-a");
    const workspaceB = path.join(root, "project-b");
    await fsp.mkdir(workspaceA);
    await fsp.mkdir(workspaceB);
    const afterSwitch = await (await restart()).load();
    assert.deepEqual(afterSwitch.sessionIds, ["conversation-a", "conversation-b", "conversation-c"]);
    assert.equal(afterSwitch.activeSessionId, "conversation-b");
    assert.equal(await fsp.stat(path.join(workspaceA, ".nce")).catch(() => null), null);
    assert.equal(await fsp.stat(path.join(workspaceB, ".nce")).catch(() => null), null);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("AgentSidebar rehydrates persisted messages without restoring runtime or action state", () => {
  const sidebar = Object.create(AgentSidebar.prototype);
  const restored = sidebar.rehydratePersistedSession({
    version: 1,
    id: "session-restart",
    title: "Restarted chat",
    createdAt: 10,
    updatedAt: 20,
    messages: [
      { role: "user", content: "hello", manualContextItems: [
        { type: "file", label: "Agent.js", title: "src/Agent.js", relativePath: "src/Agent.js", absolutePath: "/private/workspace/src/Agent.js" },
      ] },
      { role: "agent", type: "assistant", content: "partial", streaming: true },
      { role: "activity", type: "activity", status: "cancelled", items: [] },
    ],
    usage: { runs: 1 },
  });
  assert.equal(restored.isGenerating, false);
  assert.equal(restored.runId, null);
  assert.equal(restored.abortController, null);
  assert.equal(restored.pendingTimeout, null);
  assert.equal(restored.queue.length, 0);
  assert.equal(restored.draft, "");
  assert.equal(restored.streamingMessage, null);
  assert.equal(restored.changes.length, 0);
  assert.equal(restored.currentSegment, null);
  assert.equal(restored.messages[1].streaming, false);
  assert.equal(JSON.stringify(restored.messages[0].manualContextItems), JSON.stringify([
    { type: "file", label: "Agent.js", title: "src/Agent.js", relativePath: "src/Agent.js" },
  ]));
  assert.equal(restored.manualContext.length, 0);
  assert.equal(restored.manualContextSnapshot, null);
  assert.equal(restored.segments[0], restored.messages[1]);
  assert.equal(restored.segments[1], restored.messages[2]);
  assert.equal(restored.usage.requestKeys instanceof Set, true);
});

test("AgentSidebar persists safe sent context labels but not context contents or absolute paths", () => {
  const sidebar = Object.create(AgentSidebar.prototype);
  const session = {
    id: "manual-context-session", title: "Private context", createdAt: 1,
    messages: [{ role: "user", content: "hello", manualContextItems: [{
      type: "file", label: "DISPLAY_ONLY_FILE", title: "src/DISPLAY_ONLY_FILE", relativePath: "src/DISPLAY_ONLY_FILE", workspaceRoot: "/private/workspace",
      absolutePath: "/private/file.js", content: "SECRET_CONTEXT_CONTENT",
    }] }],
    manualContext: [{ type: "selection", content: "SECRET_CONTEXT_CONTENT", absolutePath: "/private/file.js" }],
    manualContextSnapshot: { items: [{ content: "SECRET_CONTEXT_CONTENT" }] },
    agentStatus: { kind: "editing", runId: 12, activeOperations: new Map([["write", "editing"]]) },
    activeAgentOperations: new Map([["write", "editing"]]),
    usage: {},
  };
  const persisted = sidebar.serializeSessionForPersistence(session);
  const text = JSON.stringify(persisted);
  assert.equal(text.includes('"manualContext":'), false);
  assert.equal(text.includes("agentStatus"), false);
  assert.equal(text.includes("activeAgentOperations"), false);
  assert.equal(text.includes("DISPLAY_ONLY_FILE"), true);
  assert.equal(text.includes("SECRET_CONTEXT_CONTENT"), false);
  assert.equal(text.includes("/private/file.js"), false);
});

test("AgentSidebar navigation returns to the list without stopping a running session", () => {
  const session = {
    id: "running-session",
    persisted: true,
    messages: [{ role: "user", content: "keep working" }],
    draft: "unfinished text",
    isGenerating: true,
    runId: 7,
    manualContext: [],
    queue: [],
  };
  let stopCalls = 0;
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    navigationView: "conversation",
    navigationRequestId: 0,
    activeSessionId: session.id,
    sessions: [session],
    sessionSummaries: [{ id: session.id, persisted: true }],
    stopAgentWorkTicker() {},
    stopGeneration() { stopCalls++; },
    refresh() {},
    scheduleSidebarAnimationFrame(callback) { callback(); },
    sessionListView: {
      setOpeningSession() {},
      focusSession() {},
      focusSearch() {},
    },
  });

  assert.equal(sidebar.backToSessions(), true);
  assert.equal(sidebar.navigationView, "list");
  assert.equal(sidebar.activeSessionId, session.id);
  assert.equal(session.isGenerating, true);
  assert.equal(session.draft, "unfinished text");
  assert.equal(stopCalls, 0);
});

test("AgentSidebar reuses an empty draft session when New session is clicked repeatedly", () => {
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [],
    sessionSummaries: [],
    navigationRequestId: 0,
    navigationView: "list",
    activeSessionId: null,
    refresh() {},
    updateSessionInfoPopover() {},
    focusInput() {},
    generateSessionId: (() => {
      let next = 0;
      return () => `new-session-${++next}`;
    })(),
  });

  const first = sidebar.createSession();
  const second = sidebar.createSession();
  assert.equal(sidebar.sessions.length, 1);
  assert.equal(sidebar.sessions[0], second);
  assert.notEqual(first.id, second.id);

  second.draft = "keep this draft";
  const third = sidebar.createSession();
  assert.equal(sidebar.sessions.length, 2);
  assert.equal(sidebar.getSession(second.id).draft, "keep this draft");
  assert.equal(sidebar.getActiveSession(), third);
});

test("AgentSidebar leaves another session draft intact when the single Agent runner is busy", async () => {
  const session = { id: "waiting-session", messages: [], draft: "pending prompt" };
  const notifications = [];
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    activeSessionId: session.id,
    agent: { isRunning: true, currentSessionId: "running-session" },
    ensureInitialized() { throw new Error("must reject before initialization"); },
    getSession: () => session,
    notifyUser: (notice) => notifications.push(notice),
  });

  await sidebar.sendMessage("pending prompt", session.id);
  assert.deepEqual(session.messages, []);
  assert.equal(session.draft, "pending prompt");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "Agent is busy");
});

test("AgentSidebar confirms and stops a running session before deleting its persisted history", async () => {
  const session = {
    id: "delete-running-session",
    title: "Delete me",
    persisted: true,
    messages: [],
    changes: [],
    runId: 4,
    isGenerating: true,
    queue: [],
  };
  const agent = { isRunning: true, currentSessionId: session.id, runId: 4 };
  let stoppedBeforeStorageDelete = false;
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [session],
    sessionSummaries: [{ id: session.id, title: session.title, persisted: true }],
    activeSessionId: session.id,
    navigationView: "conversation",
    conversationSaveTimers: new Map(),
    conversationSaveQueues: new Map(),
    messageWindowStates: new Map(),
    activityItems: new Map(),
    activityItemElements: new Map(),
    pendingActivityItems: new Map(),
    agent,
    editor: { api: {
      confirmDeleteAgentConversation: async (_id, _title, running) => running === true,
      deleteAgentConversation: async () => {
        stoppedBeforeStorageDelete = !agent.isRunning;
        return true;
      },
    } },
    stopGeneration(id) {
      assert.equal(id, session.id);
      assert.equal(session.deleting, true);
      agent.isRunning = false;
      session.isGenerating = false;
    },
    refresh() {},
    getSession: AgentSidebar.prototype.getSession,
    scheduleSidebarAnimationFrame() {},
  });

  assert.equal(await sidebar.deleteSession(session.id), true);
  assert.equal(stoppedBeforeStorageDelete, true);
  assert.deepEqual(sidebar.sessions, []);
  assert.deepEqual(sidebar.sessionSummaries, []);
  assert.equal(sidebar.navigationView, "list");
});

test("AgentSidebar reloads only the opened compacted history and retains per-session drafts", async () => {
  const shell = {
    id: "compacted-session",
    title: "A conversation",
    createdAt: 1,
    updatedAt: 2,
    lastActivityAt: 2,
    messages: [],
    segments: [],
    draft: "unfinished draft",
    manualContext: [{ id: "context-a", label: "src/app.js" }],
    manualContextSnapshot: null,
    usage: { runs: 1, requestKeys: new Set() },
    persisted: true,
    historyLoaded: false,
    isGenerating: false,
    changes: [],
    queue: [],
  };
  const loadCalls = [];
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [shell],
    sessionSummaries: [{ id: shell.id, title: shell.title, persisted: true }],
    activeSessionId: null,
    navigationView: "list",
    navigationRequestId: 0,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
    maxCachedConversationHistories: 8,
    editor: { api: {
      async loadAgentConversation(id) {
        loadCalls.push(id);
        return {
          version: 1,
          id,
          title: "A conversation",
          createdAt: 1,
          updatedAt: 2,
          lastActivityAt: 2,
          messages: [{ role: "user", content: "previous message" }],
          usage: { runs: 1 },
        };
      },
      async setActiveAgentConversation() {},
    } },
    sessionListView: { setOpeningSession() {} },
    refresh() {},
    updateSessionInfoPopover() {},
    focusInput() {},
  });

  assert.equal(await sidebar.openSession(shell.id), true);
  assert.deepEqual(loadCalls, [shell.id]);
  assert.equal(shell.historyLoaded, true);
  assert.equal(shell.messages[0].content, "previous message");
  assert.equal(shell.draft, "unfinished draft");
  assert.equal(shell.manualContext[0].label, "src/app.js");
  assert.equal(sidebar.navigationView, "conversation");
});

test("AgentSidebar bounds inactive persisted conversation histories in memory", async () => {
  const makeSession = (id, lastViewedAt) => ({
    id,
    messages: [{ role: "user", content: `history for ${id}` }],
    segments: [],
    lastViewedAt,
    persisted: true,
    historyLoaded: true,
    isGenerating: false,
    changes: [],
    deleting: false,
    deleted: false,
  });
  const oldest = makeSession("oldest", 1);
  const recent = makeSession("recent", 2);
  const active = makeSession("active", 3);
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [oldest, recent, active],
    activeSessionId: "active",
    maxCachedConversationHistories: 1,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
  });

  await sidebar.compactInactiveSessions(active.id);
  assert.equal(oldest.historyLoaded, false);
  assert.equal(oldest.messages.length, 0);
  assert.equal(recent.historyLoaded, true);
  assert.equal(active.historyLoaded, true);
});

/**
 * The store load is asynchronous, so a session can be created between the
 * request and its answer. Replacing `sessionSummaries` with the stored list
 * dropped that session from the list while keeping it in `this.sessions`;
 * `openSession()` looks the summary up first, so reopening it returned false
 * and the caller waited for an open that never happened. These tests pin the
 * merge that keeps local work and the reopen that no longer depends on it.
 */
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function persistenceSidebar({ storedSessions = [], storedSummaries = [] } = {}) {
  const gate = deferred();
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [],
    sessionSummaries: [],
    activeSessionId: null,
    navigationView: "list",
    navigationRequestId: 0,
    sessionListLoading: false,
    sessionListError: null,
    conversationPersistenceAvailable: true,
    conversationLoadError: null,
    conversationLoadRetrying: false,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
    maxCachedConversationHistories: 8,
    editor: {
      api: {
        async listAgentConversations() {
          await gate.promise;
          return {
            status: { available: true },
            summaries: storedSummaries,
            sessions: storedSessions,
            sessionIds: storedSummaries.map((entry) => entry.id),
            activeSessionId: null,
          };
        },
        async loadAgentConversation(id) {
          return storedSessions.find((entry) => entry.id === id) || null;
        },
        async setActiveAgentConversation() {},
        async saveAgentConversation() { return true; },
      },
    },
    sessionListView: {
      setOpeningSession() {},
      focusSession() {},
      focusSearch() {},
      render() {},
    },
    refresh() {},
    renderSessionList() {},
    updateSessionInfoPopover() {},
    focusInput() {},
    stopAgentWorkTicker() {},
    scheduleSidebarAnimationFrame(callback) { callback(); },
    generateSessionId: (() => {
      let next = 0;
      return () => `local-session-${++next}`;
    })(),
  });
  return { sidebar, release: () => gate.resolve() };
}

function localSessionSidebar(listAgentConversations) {
  let nextId = 0;
  const sessionListView = {
    setOpeningSession() {},
    focusSession() {},
    focusSearch() {},
    render(summaries, options) {
      this.renderedIds = summaries.map((summary) => summary.id);
      this.options = options;
    },
  };
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [],
    sessionSummaries: [],
    activeSessionId: null,
    navigationView: "list",
    navigationRequestId: 0,
    sessionListLoading: false,
    sessionListError: null,
    conversationPersistenceReady: true,
    conversationPersistenceAvailable: false,
    conversationLoadError: null,
    conversationLoadRetrying: false,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
    maxCachedConversationHistories: 8,
    editor: { api: {
      listAgentConversations,
      async saveAgentConversation() { return false; },
      async setActiveAgentConversation() {},
      async loadAgentConversation() { return null; },
    } },
    sessionListView,
    refresh() { this.renderSessionList(); },
    updateSessionInfoPopover() {},
    updateNavigationView() {},
    focusInput() {},
    stopAgentWorkTicker() {},
    scheduleSidebarAnimationFrame(callback) { callback(); },
    generateSessionId() { return `local-session-${++nextId}`; },
  });
  return sidebar;
}

test("a session created while the conversation store loads stays in the list", async () => {
  const { sidebar, release } = persistenceSidebar({
    storedSummaries: [
      { id: "stored-a", title: "Stored A", createdAt: 1, lastActivityAt: 1, messageCount: 2 },
    ],
    storedSessions: [
      { version: 1, id: "stored-a", title: "Stored A", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "hi" }] },
    ],
  });

  const loading = sidebar.loadConversationStore();
  // The user creates a session and types a draft before the store answers.
  const created = sidebar.createSession();
  created.draft = "draft typed while loading";
  release();
  assert.equal(await loading, true);

  const ids = sidebar.sessionSummaries.map((entry) => entry.id);
  assert.ok(ids.includes("stored-a"), "the stored session is listed");
  assert.ok(ids.includes(created.id), "the session created during the load is still listed");
  assert.equal(
    sidebar.sessionSummaries.find((entry) => entry.id === created.id).title,
    "New session",
    "the local summary is kept, not replaced by the stored list",
  );
  assert.equal(sidebar.getSession(created.id).draft, "draft typed while loading");
  assert.equal(new Set(ids).size, ids.length, "no duplicate summaries");
});

test("reopening a session created during the load restores its draft", async () => {
  const { sidebar, release } = persistenceSidebar({
    storedSummaries: [
      { id: "stored-a", title: "Stored A", createdAt: 1, lastActivityAt: 1, messageCount: 2 },
    ],
    storedSessions: [
      { version: 1, id: "stored-a", title: "Stored A", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "hi" }] },
    ],
  });

  const loading = sidebar.loadConversationStore();
  const first = sidebar.createSession();
  first.draft = "Draft from the first session";
  sidebar.backToSessions();
  const second = sidebar.createSession();
  second.draft = "Draft from the second session";
  sidebar.backToSessions();
  release();
  assert.equal(await loading, true);

  assert.equal(await sidebar.openSession(first.id), true, "the first session reopens");
  assert.equal(sidebar.activeSessionId, first.id);
  assert.equal(sidebar.navigationView, "conversation");
  assert.equal(sidebar.getSession(first.id).draft, "Draft from the first session");
  assert.equal(sidebar.getSession(second.id).draft, "Draft from the second session");
});

test("Agent navigates between two draft sessions while secure conversation storage is unavailable", async () => {
  const sidebar = localSessionSidebar(async () => ({
    status: { available: false, reason: "INSECURE_STORAGE_BACKEND" },
    activeSessionId: null,
    sessionIds: [],
    summaries: [],
  }));

  assert.equal(await sidebar.loadConversationStore(), false);
  assert.equal(sidebar.conversationPersistenceAvailable, false);
  assert.equal(sidebar.sessionListError.reason, "INSECURE_STORAGE_BACKEND");

  const first = sidebar.createSession();
  first.draft = "Draft from the first session";
  sidebar.backToSessions();
  const second = sidebar.createSession();
  second.draft = "Draft from the second session";
  sidebar.backToSessions();

  assert.deepEqual(sidebar.sessionListView.renderedIds, [first.id, second.id]);
  assert.equal(sidebar.sessionListView.options.error.reason, "INSECURE_STORAGE_BACKEND");
  assert.equal(new Set(sidebar.sessionSummaries.map((summary) => summary.id)).size, 2);
  assert.equal(await sidebar.openSession(first.id), true);
  assert.equal(sidebar.getActiveSession().draft, "Draft from the first session");
  assert.equal(sidebar.getSession(second.id).draft, "Draft from the second session");
  assert.equal(await sidebar.renameSession(first.id, "Renamed locally"), true);
  assert.equal(sidebar.getSession(first.id).title, "Renamed locally");
  assert.equal(sidebar.conversationPersistenceAvailable, false, "local navigation does not report unsafe storage as available");
});

test("an unsaved local conversation keeps the normal empty Agent view when persistence is unavailable", () => {
  const session = { id: "local-empty", messages: [], draft: "", isGenerating: false, persisted: false };
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [session],
    activeSessionId: session.id,
    conversationLoadError: { reason: "INSECURE_STORAGE_BACKEND" },
    stopAgentWorkTicker() {},
    releaseConversationMessageRow() {},
    createEmptyState() { return { kind: "empty" }; },
    createAgentStateRow() { return { kind: "persistence-error" }; },
    updateReasoningControl() {},
  });
  const container = {
    children: [],
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); },
  };

  sidebar.renderMessages(container);
  assert.deepEqual(container.children, [{ kind: "empty" }]);
});

test("Retry recovery merges persisted and local sessions without duplication or draft loss", async () => {
  let attempt = 0;
  const sidebar = localSessionSidebar(async () => {
    attempt++;
    if (attempt === 1) {
      return {
        status: { available: false, reason: "ENCRYPTION_UNAVAILABLE" },
        activeSessionId: null,
        sessionIds: [],
        summaries: [],
      };
    }
    return {
      status: { available: true },
      activeSessionId: null,
      sessionIds: ["persisted-session"],
      summaries: [
        { id: localId, title: "Older store title", createdAt: 1, lastActivityAt: 1 },
        { id: "persisted-session", title: "Persisted", createdAt: 2, lastActivityAt: 2 },
      ],
      sessions: [],
    };
  });
  assert.equal(await sidebar.loadConversationStore(), false);
  const local = sidebar.createSession();
  local.messages.push({ role: "user", content: "sent while storage was unavailable" });
  const localId = local.id;
  local.draft = "Draft retained through retry";
  const savedIds = [];
  sidebar.editor.api.saveAgentConversation = async (snapshot) => {
    savedIds.push(snapshot.id);
    return true;
  };
  sidebar.backToSessions();
  assert.equal(await sidebar.retryConversationLoad(), true);
  await sidebar.conversationSaveQueues.get(localId);

  const ids = sidebar.sessionSummaries.map((summary) => summary.id);
  assert.equal(ids.filter((id) => id === localId).length, 1);
  assert.equal(ids.filter((id) => id === "persisted-session").length, 1);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(sidebar.sessionSummaries.find((summary) => summary.id === localId).title, "New session");
  assert.equal(sidebar.getSession(localId).draft, "Draft retained through retry");
  assert.deepEqual(savedIds, [localId], "the recovered store receives the local conversation once");
  assert.equal(sidebar.getSession(localId).persisted, true);
  assert.equal(sidebar.conversationPersistenceAvailable, true);
  assert.equal(sidebar.sessionListError, null);
});

test("leaving a truly empty non-persisted session removes it but keeps drafts", () => {
  const sidebar = localSessionSidebar(async () => ({
    status: { available: false, reason: "ENCRYPTION_UNAVAILABLE" },
    activeSessionId: null,
    sessionIds: [],
    summaries: [],
  }));
  const empty = sidebar.createSession();
  sidebar.backToSessions();
  assert.equal(sidebar.getSession(empty.id), null);
  assert.deepEqual(sidebar.sessionSummaries, []);

  const draft = sidebar.createSession();
  draft.draft = "Keep this local session";
  sidebar.backToSessions();
  assert.equal(sidebar.getSession(draft.id).draft, "Keep this local session");
  assert.ok(sidebar.sessionSummaries.some((summary) => summary.id === draft.id));
});

test("openSession rebuilds a missing summary instead of refusing to open", async () => {
  const session = {
    id: "in-memory-only",
    title: "Local session",
    createdAt: 1,
    updatedAt: 1,
    lastActivityAt: 1,
    messages: [{ role: "user", content: "kept" }],
    segments: [],
    draft: "unsent text",
    manualContext: [],
    queue: [],
    changes: [],
    usage: { runs: 1, requestKeys: new Set() },
    persisted: false,
    historyLoaded: true,
    isGenerating: false,
  };
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [session],
    // The summary is missing, which used to make openSession return false.
    sessionSummaries: [],
    activeSessionId: null,
    navigationView: "list",
    navigationRequestId: 0,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
    editor: { api: { async setActiveAgentConversation() {} } },
    sessionListView: { setOpeningSession() {} },
    refresh() {},
    updateSessionInfoPopover() {},
    focusInput() {},
  });

  assert.equal(await sidebar.openSession("in-memory-only"), true);
  assert.equal(sidebar.activeSessionId, "in-memory-only");
  assert.equal(sidebar.getSession("in-memory-only").draft, "unsent text");
  assert.equal(sidebar.sessionSummaries.length, 1, "the summary is rebuilt from the session");
});

test("openSession still refuses a session that does not exist anywhere", async () => {
  const sidebar = Object.assign(Object.create(AgentSidebar.prototype), {
    sessions: [],
    sessionSummaries: [],
    activeSessionId: null,
    navigationView: "list",
    navigationRequestId: 0,
    conversationSaveQueues: new Map(),
    conversationSaveTimers: new Map(),
    editor: { api: {} },
    sessionListView: { setOpeningSession() {} },
    refresh() {},
    updateSessionInfoPopover() {},
    focusInput() {},
  });

  assert.equal(await sidebar.openSession("never-existed"), false);
  assert.equal(sidebar.activeSessionId, null);
  assert.equal(sidebar.sessionSummaries.length, 0);
});

test("a session deleted while the store loads is not resurrected by the merge", async () => {
  const { sidebar, release } = persistenceSidebar({
    storedSummaries: [
      { id: "stored-a", title: "Stored A", createdAt: 1, lastActivityAt: 1, messageCount: 2 },
    ],
    storedSessions: [
      { version: 1, id: "stored-a", title: "Stored A", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "hi" }] },
    ],
  });

  const loading = sidebar.loadConversationStore();
  const doomed = sidebar.createSession();
  sidebar.sessions = sidebar.sessions.filter((entry) => entry.id !== doomed.id);
  sidebar.sessionSummaries = sidebar.sessionSummaries.filter((entry) => entry.id !== doomed.id);
  release();
  assert.equal(await loading, true);

  const ids = sidebar.sessionSummaries.map((entry) => entry.id);
  assert.ok(!ids.includes(doomed.id), "a deleted local session stays deleted");
  assert.ok(ids.includes("stored-a"), "the stored session is still listed");
});
