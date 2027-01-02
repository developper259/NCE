import { safeStorage } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { MAX_ARGUMENTS, MAX_ARGUMENT_BYTES } from "./RunArguments";
import { dependencyOrder } from "./BuildPipeline";
import { TaskError, taskLifetimes, taskPurposes, type TaskLifetime, type TaskMode, type TaskPurpose } from "./TaskExecution";

type SecretStorage = Pick<typeof safeStorage, "isEncryptionAvailable" | "encryptString" | "decryptString"> & {
  getSelectedStorageBackend?: () => string;
};

export interface RunConfiguration {
  id: string;
  name: string;
  executable: string;
  projectTask?: string;
  args: string[];
  cwd: string;
  environment: Record<string, string>;
  mode: TaskMode;
  before: string | null;
  build?: boolean;
  purpose?: TaskPurpose;
  lifetime?: TaskLifetime;
  artifact?: string;
  artifactPolicy?: "fresh" | "build-verified";
  timeoutMs?: number;
}

interface ConfigurationSet {
  version: 1;
  selected: string | null;
  configurations: RunConfiguration[];
}

const ID = /^[a-zA-Z0-9._:-]{1,256}$/;
const VARIABLES = new Set(["workspaceRoot", "file", "fileDirname", "fileBasename"]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundedText(value: unknown, length: number): value is string {
  return typeof value === "string" && !value.includes("\0") && Buffer.byteLength(value) <= length;
}

function substitutionVariables(value: string): string[] {
  const variables: string[] = [];
  const clean = value.replace(/\$\{([^{}]*)\}/g, (_match, variable) => {
    if (!VARIABLES.has(variable))
      throw new TaskError("INVALID_VARIABLE", "The configuration uses an unsupported substitution.");
    variables.push(variable);
    return "";
  });
  if (clean.includes("${"))
    throw new TaskError("INVALID_VARIABLE", "The configuration contains an incomplete substitution.");
  return variables;
}

export function readConfiguration(input: unknown): RunConfiguration {
  if (!record(input) || typeof input.id !== "string" || !ID.test(input.id) ||
      !boundedText(input.name, 140) || !input.name.trim() || /[\r\n]/.test(input.name) ||
      !boundedText(input.executable, 4096) ||
      (input.projectTask === undefined ? !input.executable.trim() :
        typeof input.projectTask !== "string" || !/^npm:[a-zA-Z0-9_-]{1,250}$/.test(input.projectTask)) ||
      !boundedText(input.cwd, 4096) || !input.cwd ||
      !Array.isArray(input.args) || input.args.length > MAX_ARGUMENTS ||
      !input.args.every((value) => boundedText(value, MAX_ARGUMENT_BYTES)) ||
      !record(input.environment) || Object.keys(input.environment).length > 32 ||
      (input.mode !== "panel" && input.mode !== "terminal") ||
      (input.build !== undefined && typeof input.build !== "boolean") ||
      (input.purpose !== undefined && !taskPurposes.some((purpose) => purpose === input.purpose)) ||
      (input.lifetime !== undefined && !taskLifetimes.some((lifetime) => lifetime === input.lifetime)) ||
      (input.artifact !== undefined && (!boundedText(input.artifact, 4096) || !input.artifact)) ||
      (input.artifactPolicy !== undefined && (!input.artifact ||
        (input.artifactPolicy !== "fresh" && input.artifactPolicy !== "build-verified"))) ||
      (input.timeoutMs !== undefined && (typeof input.timeoutMs !== "number" ||
        !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 10 || input.timeoutMs > 30 * 60 * 1000)) ||
      !(input.before === null || (typeof input.before === "string" && ID.test(input.before))))
    throw new TaskError("INVALID_CONFIGURATION", "Check the task name, executable, arguments, working directory and output mode.");
  const entries = Object.entries(input.environment);
  const keys = new Set<string>();
  const environment: Record<string, string> = Object.create(null);
  for (const [key, value] of entries) {
    const normalized = key.toUpperCase();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(key) ||
        normalized === "ELECTRON_RUN_AS_NODE" || keys.has(normalized) || !boundedText(value, 4096))
      throw new TaskError("INVALID_ENVIRONMENT", "The configuration contains an invalid environment entry.");
    keys.add(normalized);
    environment[key] = value;
    substitutionVariables(value);
  }
  for (const value of [input.executable, input.cwd, input.artifact || "", ...input.args]) substitutionVariables(value);
  return {
    id: input.id, name: input.name.trim(), executable: input.executable, args: [...input.args],
    ...(typeof input.projectTask === "string" ? { projectTask: input.projectTask } : {}),
    cwd: input.cwd, environment: { ...environment }, mode: input.mode, before: input.before,
    ...(input.purpose === "build" || (input.build === true && input.purpose === undefined) ? { build: true } : {}),
    ...(input.purpose !== undefined ? { purpose: input.purpose as TaskPurpose } : {}),
    ...(input.lifetime !== undefined ? { lifetime: input.lifetime as TaskLifetime } : {}),
    ...(typeof input.artifact === "string" ? { artifact: input.artifact } : {}),
    ...(input.artifactPolicy === "build-verified" ? { artifactPolicy: input.artifactPolicy } : {}),
    ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}),
  };
}

export function substitute(value: string, context: { workspaceRoot: string; file?: string }): string {
  substitutionVariables(value);
  return value.replace(/\$\{([^{}]*)\}/g, (_match, variable) => {
    if (variable === "workspaceRoot") return context.workspaceRoot;
    if (!context.file) throw new TaskError("FILE_REQUIRED", "Open a file in this workspace to use file substitutions.");
    if (variable === "file") return context.file;
    if (variable === "fileDirname") return path.dirname(context.file);
    return path.basename(context.file);
  });
}

export function requiresWorkspaceFile(config: RunConfiguration): boolean {
  return [config.projectTask ? "" : config.executable, config.cwd, config.artifact || "",
    ...config.args, ...Object.values(config.environment)]
    .some((value) => substitutionVariables(value).some((variable) => variable !== "workspaceRoot"));
}

function validateDependencies(configurations: RunConfiguration[]) {
  const byId = new Map(configurations.map((item) => [item.id, item]));
  if (byId.size !== configurations.length) throw new TaskError("INVALID_CONFIGURATION", "Configuration identifiers must be unique.");
  for (const item of configurations) dependencyOrder(item, configurations);
}

/** App-local workspace configurations, shared by every window of this instance. */
export class RunConfigurationStore {
  private queue = Promise.resolve();
  private readonly directory: string;

  constructor(userData: string, private readonly secrets: SecretStorage = safeStorage) {
    this.directory = path.join(userData, "run-configurations");
  }

  private pathFor(workspace: string): string {
    const key = process.platform === "win32" ? workspace.toLowerCase() : workspace;
    return path.join(this.directory, createHash("sha256").update(key).digest("hex") + ".json");
  }

  async load(workspace: string): Promise<ConfigurationSet> {
    try {
      const file = await fs.open(this.pathFor(workspace), "r");
      let raw: string;
      try {
        const { size } = await file.stat();
        if (size > MAX_FILE_BYTES) throw new Error("Configuration file too large");
        const buffer = Buffer.alloc(size);
        await file.read(buffer, 0, size, 0);
        raw = buffer.toString("utf8");
      } finally {
        await file.close();
      }
      const value: unknown = JSON.parse(raw);
      if (!record(value) || value.version !== 1 || !Array.isArray(value.configurations) ||
          value.configurations.length > 100 ||
          !(value.selected === null || (typeof value.selected === "string" && ID.test(value.selected))))
        throw new Error("Unsupported configuration format");
      const configurations = value.configurations.map((item: unknown) => {
        if (!record(item)) throw new Error("Invalid configuration");
        const encrypted = item.environment;
        const environment: unknown = encrypted === null ? {} :
          JSON.parse(this.secrets.decryptString(Buffer.from(String(encrypted), "base64")));
        return readConfiguration({ ...item, environment });
      });
      validateDependencies(configurations);
      return { version: 1, selected: value.selected, configurations };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
        return { version: 1, selected: null, configurations: [] };
      throw new TaskError("CONFIGURATIONS_UNREADABLE", "The stored workspace configurations cannot be read. The original file was preserved.");
    }
  }

  update(workspace: string, input: unknown): Promise<ConfigurationSet> {
    const operation = this.queue.then(async () => {
      if (!record(input)) throw new TaskError("INVALID_REQUEST", "Invalid configuration update.");
      const data = await this.load(workspace);
      if (input.action === "save") {
        const configuration = readConfiguration(input.configuration);
        data.configurations = data.configurations.filter((item) => item.id !== configuration.id);
        data.configurations.push(configuration);
      } else if (input.action === "remove" && typeof input.id === "string" && ID.test(input.id)) {
        data.configurations = data.configurations.filter((item) => item.id !== input.id);
        if (data.selected === input.id) data.selected = null;
      } else if (input.action === "select" &&
          (input.id === null || (typeof input.id === "string" && ID.test(input.id)))) {
        data.selected = input.id;
      } else throw new TaskError("INVALID_REQUEST", "Invalid configuration update.");
      validateDependencies(data.configurations);
      await this.write(workspace, data);
      return data;
    });
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async write(workspace: string, data: ConfigurationSet): Promise<void> {
    const configurations = data.configurations.map(({ environment, ...item }) => {
      if (!Object.keys(environment).length) return { ...item, environment: null };
      if (!this.secrets.isEncryptionAvailable() || this.secrets.getSelectedStorageBackend?.() === "basic_text")
        throw new TaskError("ENCRYPTION_UNAVAILABLE", "Unlock secure storage before saving environment values.");
      return { ...item, environment: this.secrets.encryptString(JSON.stringify(environment)).toString("base64") };
    });
    const text = JSON.stringify({ ...data, configurations });
    if (configurations.length > 100 || Buffer.byteLength(text) > MAX_FILE_BYTES)
      throw new TaskError("CONFIGURATION_LIMIT", "Too many configurations or configuration data.");
    const destination = this.pathFor(workspace);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      await fs.writeFile(temporary, text, { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, destination);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
}
