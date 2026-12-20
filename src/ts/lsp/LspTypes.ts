export type LspErrorCode =
  | "LSP_DISABLED"
  | "LSP_UNSUPPORTED_LANGUAGE"
  | "LSP_SERVER_NOT_FOUND"
  | "LSP_SERVER_START_FAILED"
  | "LSP_INITIALIZE_FAILED"
  | "LSP_SERVER_UNAVAILABLE"
  | "LSP_TIMEOUT"
  | "LSP_REQUEST_FAILED"
  | "LSP_INVALID_ARGUMENT"
  | "LSP_INVALID_PATH"
  | "LSP_DOCUMENT_NOT_OPEN"
  | "LSP_OPEN_SUPERSEDED"
  | "LSP_NO_PROVIDER"
  /** The request was abandoned on purpose: the user moved on. Not a failure. */
  | "LSP_CANCELLED"
  /** The server answered with a JSON-RPC error, so it ran and refused. */
  | "LSP_SERVER_ERROR"
  /** The pipe to the server is gone; the session is no longer usable. */
  | "LSP_COMMUNICATION_ERROR"
  /** The document changed after the request was sent. */
  | "LSP_STALE_DOCUMENT"
  /** A code action resolved to an edit that could not be applied. */
  | "LSP_EDIT_APPLY_FAILED";

export interface LspFailure {
  success: false;
  code: LspErrorCode;
  error: string;
}

export type LspResult<T> = ({ success: true } & T) | LspFailure;

export type LspEmptyResult = { success: true } | LspFailure;

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
  path?: string | null;
  authorized?: boolean;
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: 1 | 2 | 3 | 4;
  code?: string | number;
  source?: string;
  message: string;
  tags?: number[];
  data?: unknown;
}

export interface LspDiagnosticWithSource extends LspDiagnostic {
  serverId: string;
  serverName: string;
}

export interface LspServerDefinitionView {
  id: string;
  name: string;
  languages: string[];
  extensions: string[];
  defaultEnabled: boolean;
  priority: number;
  enabled: boolean;
  executable: string | null;
  args: string[];
  source: "configured" | "managed" | "path" | null;
  available: boolean;
  /** True when a user path is configured, even if it no longer resolves. */
  configured: boolean;
  /** True when NCE's Version Manager can install this registered server. */
  installable: boolean;
  /** Why executable resolution failed, when the server is unavailable. */
  unavailableReason:
    | "not-installed"
    | "configuration-required"
    | "configuration-invalid"
    | "installation-corrupt"
    | "dependency-missing"
    | "executable-not-found"
    | null;
  /** Existing Version Manager package backing this server, when installable. */
  packageId: string | null;
  error: string | null;
  description: string;
  requiresConfiguration: boolean;
}

export interface LspServerSessionView {
  serverId: string;
  serverName: string;
  root: string;
  state:
    | "starting"
    | "initializing"
    | "ready"
    | "stopping"
    | "stopped"
    | "failed"
    | "unavailable";
  error: string | null;
  documents: number;
  capabilities: {
    completion: boolean;
    completionResolve: boolean;
    hover: boolean;
    definition: boolean;
    declaration: boolean;
    implementation: boolean;
    typeDefinition: boolean;
    references: boolean;
    rename: boolean;
    codeAction: boolean;
    formatting: boolean;
    rangeFormatting: boolean;
    documentSymbols: boolean;
    foldingRange: boolean;
    workspaceSymbols: boolean;
    signatureHelp: boolean;
    documentHighlight: boolean;
    inlayHints: boolean;
    completionTriggerCharacters: string[];
    signatureHelpTriggerCharacters: string[];
  };
}

export interface LspStatusSnapshot {
  enabled: boolean;
  workspace: string | null;
  servers: LspServerDefinitionView[];
  sessions: LspServerSessionView[];
}

export interface LspDocumentChange {
  range?: LspRange;
  text: string;
  rangeLength?: number;
}

export interface LspCompletionItem {
  id?: string;
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  filterText?: string;
  sortText?: string;
  preselect?: boolean;
  /** Optional server-specific relevance score, when one is provided. */
  relevance?: number;
  textEdit?: LspTextEdit;
  additionalTextEdits?: LspTextEdit[];
  insertTextFormat?: number;
  data?: unknown;
  source: string;
}

export interface LspHoverResult {
  contents: string;
  range?: LspRange;
  source: string;
}

export interface LspReferenceGroup {
  uri: string;
  source: string;
  locations: LspLocation[];
}

export interface LspRenamePreparation {
  range: LspRange;
  placeholder: string;
  source: string;
}

export interface LspWorkspaceFileEdit {
  path: string;
  uri: string;
  version: number | null;
  edits: LspTextEdit[];
}

export interface LspWorkspaceResourceOperation {
  kind: "create" | "rename" | "delete";
  path: string;
  uri: string;
  oldPath?: string;
  oldUri?: string;
  options?: {
    overwrite?: boolean;
    ignoreIfExists?: boolean;
    recursive?: boolean;
  };
}

export interface LspWorkspaceEdit {
  files: LspWorkspaceFileEdit[];
  resources?: LspWorkspaceResourceOperation[];
  source: string;
}

export interface LspCodeAction {
  id?: string;
  title: string;
  kind?: string;
  source: string;
  isPreferred: boolean;
  data?: unknown;
  edit?: LspWorkspaceEdit;
  command?: { title: string; command: string; arguments?: unknown[] };
}

export interface LspDocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: LspRange;
  selectionRange: LspRange;
  source: string;
  children: LspDocumentSymbol[];
}

export interface LspWorkspaceSymbol {
  name: string;
  kind: number;
  location: LspLocation;
  containerName?: string;
  source: string;
}

export interface LspDocumentHighlight {
  range: LspRange;
  /** 1 Text, 2 Read, 3 Write; absent means the server did not say. */
  kind?: number;
}

export interface LspInlayHint {
  position: { line: number; character: number };
  label: string;
  /** 1 Type, 2 Parameter; absent means the server did not say. */
  kind?: number;
  /** Whether the hint sits after the position rather than before it. */
  paddingRight?: boolean;
  paddingLeft?: boolean;
  tooltip?: string;
}

export interface LspSignatureHelp {
  signatures: Array<{
    label: string;
    documentation?: string;
    parameters: Array<{ label: string | [number, number]; documentation?: string }>;
  }>;
  activeSignature: number;
  activeParameter: number;
  source: string;
}

export interface LspServerRoute {
  serverId: string;
  serverName: string;
  priority: number;
  root?: string;
}

export interface LspDocumentInfo {
  success: true;
  supported: boolean;
  languageId: string | null;
  path?: string;
  servers: LspServerRoute[];
}

export interface LspApplyConfiguration {
  serverId: string;
  enabled?: boolean;
  path?: string;
  args?: string[];
}

export interface LspServerConfiguration {
  enabled?: boolean;
  path?: string;
  args?: string[];
}

export interface LspSettingsValue {
  enabled: boolean;
  /** Show a hover automatically when the pointer rests on a symbol. */
  hoverAuto: boolean;
  /** How long the pointer must rest before the automatic hover, in ms. */
  hoverDelay: number;
  /** Draw type and parameter hints inline. */
  inlayHints: boolean;
  servers: Record<string, LspServerConfiguration>;
}

export interface LspRawPosition {
  line: unknown;
  character: unknown;
}

export interface LspRawRange {
  start: LspRawPosition;
  end: LspRawPosition;
}
