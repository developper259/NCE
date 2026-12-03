const serverId = process.argv[2] || "fake-server";
const mode = process.argv[3] || "normal";
const documents = new Map();
let lastDocumentUri = null;
let clientResponses = {};
let workspaceUri = null;
let watchedEvents = [];
let input = Buffer.alloc(0);

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

// A range on one line, from column 0 to column 5. The end line defaults to the
// start line: a range whose end precedes its start is not a range, and the
// helper used to produce exactly that for every non-zero line.
function range(line = 0, endLine = line) {
  return {
    start: { line, character: 0 },
    end: { line: endLine, character: 5 },
  };
}

function capabilities() {
  if (mode === "dynamic") {
    return {
      textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
    };
  }
  return {
    textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
    completionProvider: { triggerCharacters: ["."], resolveProvider: true },
    hoverProvider: true,
    definitionProvider: true,
    declarationProvider: true,
    implementationProvider: true,
    typeDefinitionProvider: true,
    referencesProvider: true,
    renameProvider: { prepareProvider: true },
    codeActionProvider: true,
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    signatureHelpProvider: { triggerCharacters: ["("] },
    documentHighlightProvider: true,
    inlayHintProvider: true,
  };
}

function applyChange(text, change) {
  if (!change.range) return change.text;
  const lines = text.split("\n");
  const offsetAt = (position) => {
    let offset = 0;
    for (let index = 0; index < position.line && index < lines.length; index += 1)
      offset += lines[index].length + 1;
    return offset + Math.min(position.character, lines[position.line]?.length || 0);
  };
  const start = offsetAt(change.range.start);
  const end = offsetAt(change.range.end);
  return text.slice(0, start) + change.text + text.slice(end);
}

function documentParams(uri) {
  return documents.get(uri) || { uri, text: "", version: 1 };
}

function publishDiagnostics(uri, version, empty = false) {
  const document = documentParams(uri);
  send({
    jsonrpc: "2.0",
    method: "textDocument/publishDiagnostics",
    params: {
      uri,
      version,
      diagnostics: empty ? [] : [{
        range: range(0),
        severity: serverId.includes("second") ? 2 : 1,
        source: serverId,
        message: `${serverId} diagnostic for version ${version}`,
        code: `${serverId}-code`,
      }],
    },
  });
  return document;
}

function workspaceEdit(uri, newName) {
  const document = documentParams(uri);
  const changes = {};
  changes[uri] = [{
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    newText: `${newName}-${serverId}\n`,
  }];
  if (mode === "outside") {
    changes["file:///etc/passwd"] = [{
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      newText: "outside\n",
    }];
  }
  return changes;
}

function handleRequest(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    if (mode === "init-failure") {
      send({ jsonrpc: "2.0", id, error: { code: -32000, message: "initialize refused" } });
      return;
    }
    workspaceUri = params.rootUri || null;
    const respond = () => send({
      jsonrpc: "2.0",
      id,
      result: {
        serverInfo: { name: serverId, version: "1.0.0" },
        capabilities: capabilities(),
      },
    });
    if (mode === "slow-init") setTimeout(respond, 150);
    else respond();
    if (mode === "server-request") {
      send({
        jsonrpc: "2.0",
        id: "server-question",
        method: "workspace/configuration",
        params: { items: [{ section: serverId }] },
      });
      send({
        jsonrpc: "2.0",
        id: "server-unknown",
        method: "fake/unsupported",
        params: {},
      });
    }
    return;
  }
  if (method === "shutdown") {
    send({ jsonrpc: "2.0", id, result: null });
    return;
  }
  if (method === "textDocument/completion") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        isIncomplete: false,
        items: [
          { label: `${serverId}-item`, kind: 3, detail: serverId },
          { label: "shared-item", kind: 3, detail: "shared" },
        ],
      },
    });
    return;
  }
  if (method === "completionItem/resolve") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        ...params,
        detail: `${serverId}-resolved`,
        documentation: { kind: "markdown", value: `${serverId} resolved documentation` },
      },
    });
    return;
  }
  if (method === "textDocument/hover") {
    // A server that ran and refused this one request, which is not the same
    // thing as a server that is gone.
    if (mode === "refuse-hover") {
      send({ jsonrpc: "2.0", id, error: { code: -32602, message: "hover refused" } });
      return;
    }
    const document = documentParams(params.textDocument.uri);
    send({
      jsonrpc: "2.0",
      id,
      result: {
        contents: {
          kind: "markdown",
          value: `**${serverId}** hover v${document.version} len${document.text.length} watched:${watchedEvents.length} cfg=${JSON.stringify(clientResponses)}`,
        },
      },
    });
    return;
  }
  if (method === "textDocument/definition") {
    if (mode === "definition-error") {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: "definition request failed" } });
      return;
    }
    if (mode === "definition-empty") {
      send({ jsonrpc: "2.0", id, result: null });
      return;
    }
    if (mode === "definition-link") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          targetUri: params.textDocument.uri,
          targetRange: range(2),
          targetSelectionRange: range(1),
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: mode === "definition-many"
        ? [
          { uri: params.textDocument.uri, range: range(1) },
          { uri: params.textDocument.uri, range: range(2) },
        ]
        : [{ uri: params.textDocument.uri, range: range(1) }],
    });
    return;
  }
  if (method === "textDocument/declaration" || method === "textDocument/implementation" ||
      method === "textDocument/typeDefinition") {
    send({
      jsonrpc: "2.0",
      id,
      result: [{ uri: params.textDocument.uri, range: range(2) }],
    });
    return;
  }
  if (method === "textDocument/references") {
    send({
      jsonrpc: "2.0",
      id,
      result: [
        { uri: params.textDocument.uri, range: range(1) },
        { uri: params.textDocument.uri, range: range(2) },
      ],
    });
    return;
  }
  if (method === "textDocument/prepareRename") {
    send({ jsonrpc: "2.0", id, result: { range: range(0), placeholder: "symbol" } });
    return;
  }
  if (method === "textDocument/rename") {
    if (mode === "resource-edit" && workspaceUri) {
      const created = `${workspaceUri}/created.ts`;
      const renamed = `${workspaceUri}/renamed.ts`;
      const removed = `${workspaceUri}/old.ts`;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          documentChanges: [
            { kind: "create", uri: created, options: { overwrite: false } },
            { kind: "rename", oldUri: params.textDocument.uri, uri: renamed },
            { kind: "delete", uri: removed },
            {
              textDocument: { uri: created, version: null },
              edits: [{
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                newText: "created by server\n",
              }],
            },
          ],
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: { changes: workspaceEdit(params.textDocument.uri, params.newName) },
    });
    return;
  }
  if (method === "textDocument/codeAction") {
    send({
      jsonrpc: "2.0",
      id,
      result: [
        {
          title: `${serverId} quick fix`,
          kind: "quickfix",
          isPreferred: true,
          edit: {
            changes: {
              [params.textDocument.uri]: [{
                range: range(0),
                newText: "",
              }],
            },
          },
        },
        {
          title: `${serverId} command action`,
          kind: "quickfix",
          command: { title: "Run", command: `${serverId}.command`, arguments: [] },
        },
        // An action that both edits and asks the server to finish the job. The
        // protocol applies the edit, then runs the command; returning after the
        // edit used to drop the command and leave the action half done.
        {
          title: `${serverId} edit and command action`,
          kind: "source.organizeImports",
          edit: {
            changes: {
              [params.textDocument.uri]: [{
                range: range(0),
                newText: "edited\n",
              }],
            },
          },
          command: { title: "Finish", command: `${serverId}.command`, arguments: [] },
        },
      ],
    });
    return;
  }
  if (method === "workspace/executeCommand") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        changes: {
          [lastDocumentUri]: [{
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: `command-${serverId}\n`,
          }],
        },
      },
    });
    return;
  }
  if (method === "textDocument/formatting") {
    send({
      jsonrpc: "2.0",
      id,
      result: [{
        range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
        newText: `formatted-${serverId}\n`,
      }],
    });
    return;
  }
  if (method === "textDocument/rangeFormatting") {
    send({
      jsonrpc: "2.0",
      id,
      result: [{
        range: params.range,
        newText: `range-${serverId}\n`,
      }],
    });
    return;
  }
  if (method === "textDocument/documentSymbol") {
    send({
      jsonrpc: "2.0",
      id,
      result: [{
        name: `${serverId}-symbol`,
        kind: 12,
        range: range(0, 2),
        selectionRange: range(0),
      }],
    });
    return;
  }
  if (method === "workspace/symbol") {
    send({
      jsonrpc: "2.0",
      id,
      result: [{
        name: `${serverId}-workspace-symbol`,
        kind: 12,
        location: { uri: lastDocumentUri, range: range(1) },
      }],
    });
    return;
  }
  if (method === "textDocument/inlayHint") {
    // One plain string label and one array of parts, which are the two forms a
    // server may send.
    send({
      jsonrpc: "2.0",
      id,
      result: [
        { position: { line: 0, character: 3 }, label: ": string", kind: 1, paddingLeft: true },
        {
          position: { line: 1, character: 0 },
          label: [{ value: "count" }, ": ", { value: "number" }],
          kind: 2,
          tooltip: "the number of items",
        },
        // A label that yields no text is dropped by the router.
        { position: { line: 2, character: 0 }, label: [] },
        // A position that does not validate is dropped too.
        { position: { line: -1, character: 0 }, label: ": broken" },
      ],
    });
    return;
  }
  if (method === "textDocument/documentHighlight") {
    // A read of the symbol on the requested line, plus a write on the next one,
    // so a caller can tell the two kinds apart.
    const line = Number(params?.position?.line) || 0;
    send({
      jsonrpc: "2.0",
      id,
      result: [
        { range: range(line), kind: 2 },
        { range: range(line + 1), kind: 3 },
      ],
    });
    return;
  }
  if (method === "textDocument/signatureHelp") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        activeSignature: 0,
        activeParameter: 0,
        signatures: [{
          label: `${serverId}(value)`,
          parameters: [{ label: "value" }],
        }],
      },
    });
    return;
  }
  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unsupported method ${method}` },
  });
}

function handleNotification(message) {
  const { method, params } = message;
  if (method === "exit") {
    process.exit(0);
    return;
  }
  if (method === "textDocument/didOpen") {
    const { uri, text, version } = params.textDocument;
    documents.set(uri, { uri, text, version });
    lastDocumentUri = uri;
    publishDiagnostics(uri, version);
    if (mode === "server-request") {
      // These need a document, so they are sent once one is open.
      send({
        jsonrpc: "2.0",
        id: "server-prompt",
        method: "window/showMessageRequest",
        params: {
          type: 2,
          message: "A dependency is missing.",
          actions: [{ title: "Install" }, { title: "Ignore" }],
        },
      });
      send({
        jsonrpc: "2.0",
        id: "server-reveal",
        method: "window/showDocument",
        params: {
          uri,
          external: false,
          takeFocus: true,
          selection: range(0),
        },
      });
    }
    if (mode === "apply-edit") {
      send({
        jsonrpc: "2.0",
        id: "apply-server-edit",
        method: "workspace/applyEdit",
        params: {
          label: `${serverId} edit`,
          edit: {
            changes: {
              [uri]: [{
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                newText: `server-${serverId}\n`,
              }],
            },
          },
        },
      });
    }
    if (mode === "progress") {
      send({ jsonrpc: "2.0", method: "window/showMessage", params: { type: 2, message: `${serverId} message` } });
      send({ jsonrpc: "2.0", method: "$/progress", params: { token: "token-1", value: { kind: "begin", title: `${serverId} analysis` } } });
      send({ jsonrpc: "2.0", method: "$/progress", params: { token: "token-1", value: { kind: "report", message: "half", percentage: 50 } } });
      send({ jsonrpc: "2.0", method: "$/progress", params: { token: "token-1", value: { kind: "end" } } });
    }
    return;
  }
  if (method === "textDocument/didChange") {
    const document = documents.get(params.textDocument.uri);
    if (!document) return;
    for (const change of params.contentChanges) document.text = applyChange(document.text, change);
    document.version = params.textDocument.version;
    publishDiagnostics(document.uri, document.version);
    if (mode === "crash-on-change") process.exit(3);
    return;
  }
  if (method === "textDocument/didSave") {
    const document = documents.get(params.textDocument.uri);
    if (document && typeof params.text === "string") document.text = params.text;
    return;
  }
  if (method === "initialized" && mode === "dynamic") {
    send({
      jsonrpc: "2.0",
      id: "register-1",
      method: "client/registerCapability",
      params: {
        registrations: [
          { id: "completion", method: "textDocument/completion", registerOptions: { resolveProvider: true, triggerCharacters: ["."] } },
          { id: "hover", method: "textDocument/hover" },
          { id: "definition", method: "textDocument/definition" },
          { id: "signature", method: "textDocument/signatureHelp", registerOptions: { triggerCharacters: ["("] } },
          { id: "watched", method: "workspace/didChangeWatchedFiles", registerOptions: { watchers: [{ glob: "**/*.ts" }] } },
        ],
      },
    });
    return;
  }
  if (method === "workspace/didChangeWatchedFiles") {
    watchedEvents.push(...(Array.isArray(params?.changes) ? params.changes : []));
    return;
  }
  if (method === "textDocument/didClose") {
    const uri = params.textDocument.uri;
    documents.delete(uri);
    publishDiagnostics(uri, null, true);
  }
}

function handleMessage(message) {
  if (message.method) {
    if (message.id !== undefined && message.id !== null) handleRequest(message);
    else handleNotification(message);
    return;
  }
  if (message.id === "server-question") {
    clientResponses.configuration = message.result;
    return;
  }
  if (message.id === "server-unknown") {
    clientResponses.unknown = message.error?.code;
    return;
  }
  if (message.id === "apply-server-edit") {
    clientResponses.applyEdit = message.result || message.error;
    return;
  }
  if (message.id === "register-1") {
    clientResponses.registration = message.result || message.error;
  }
}

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (true) {
    const separator = input.indexOf("\r\n\r\n");
    if (separator < 0) return;
    let length = null;
    for (const line of input.subarray(0, separator).toString("ascii").split("\r\n")) {
      const match = /^content-length:\s*(\d+)$/i.exec(line);
      if (match) length = Number(match[1]);
    }
    if (length === null) process.exit(2);
    const start = separator + 4;
    if (input.length < start + length) return;
    const body = input.subarray(start, start + length).toString("utf8");
    input = input.subarray(start + length);
    try {
      handleMessage(JSON.parse(body));
    } catch (error) {
      process.stderr.write(`fake-lsp parse error: ${String(error)}\n`);
    }
  }
});

if (mode === "exit-after-init") {
  setTimeout(() => process.exit(4), 300);
}

process.on("SIGTERM", () => process.exit(0));
