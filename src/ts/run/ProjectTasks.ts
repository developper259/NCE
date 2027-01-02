import { promises as fs } from "node:fs";
import path from "node:path";
import { record } from "./RunConfigurations";
import type { TaskIdentity, TaskLifetime, TaskPurpose } from "./TaskExecution";

export interface ProjectTask extends TaskIdentity {
  kind: "run-project" | "build";
  origin: "project";
  provider: string;
  script: string;
  purpose: TaskPurpose;
  lifetime: TaskLifetime;
}

interface TaskProvider {
  id: string;
  manifest: string;
  discover(raw: unknown): ProjectTask[];
}

const npmPurposes: ReadonlyMap<string, TaskPurpose> = new Map([
  ["build", "build"], ["compile", "build"], ["dev", "run"], ["start", "run"],
  ["test", "test"], ["lint", "lint"], ["typecheck", "check"],
]);

function suggestNpmTraits(name: string): Pick<ProjectTask, "purpose" | "lifetime"> {
  const segments = name.toLowerCase().split(":");
  const purpose = npmPurposes.get(segments[0]) ?? "custom";
  return { purpose, lifetime: purpose === "run" || segments.includes("watch") ? "persistent" : "finite" };
}

const npm: TaskProvider = {
  id: "npm",
  manifest: "package.json",
  discover(raw) {
    if (!record(raw) || !record(raw.scripts)) return [];
    return Object.entries(raw.scripts).flatMap(([name, script]) => {
      if (!name || Buffer.byteLength(name) > 160 || /[\x00-\x1f\x7f]/.test(name) ||
          typeof script !== "string" || !script.trim()) return [];
      const command = name === "start" || name === "test" ? name : `run ${name}`;
      const traits = suggestNpmTraits(name);
      return [{
        id: `npm:${Buffer.from(name).toString("base64url")}`,
        name: `npm ${command}`, origin: "project" as const, language: "javascript",
        kind: traits.purpose === "build" ? "build" as const : "run-project" as const,
        provider: "npm", script: name, ...traits,
      }];
    });
  },
};

const MAX_MANIFEST_BYTES = 1024 * 1024;

export class ProjectTaskDiscovery {
  private cache = new Map<string, { fingerprint: string; tasks: ProjectTask[] }>();

  constructor(private readonly providers: readonly TaskProvider[] = [npm]) {}

  invalidate(workspace?: string) {
    if (!workspace) this.cache.clear();
    else for (const provider of this.providers) this.cache.delete(path.join(workspace, provider.manifest));
  }

  async list(workspace: string): Promise<ProjectTask[]> {
    return (await Promise.all(this.providers.map((provider) => this.read(workspace, provider)))).flat();
  }

  private async read(workspace: string, provider: TaskProvider): Promise<ProjectTask[]> {
    const file = path.join(workspace, provider.manifest);
    try {
      const status = await fs.lstat(file);
      if (!status.isFile() || status.size > MAX_MANIFEST_BYTES) return [];
      const fingerprint = [status.dev, status.ino, status.mtimeMs, status.ctimeMs, status.size].join(":");
      const cached = this.cache.get(file);
      if (cached?.fingerprint === fingerprint) return cached.tasks;
      const real = await fs.realpath(file);
      if (path.dirname(real) !== workspace) return [];
      const handle = await fs.open(real, "r");
      let text: string;
      try {
        const buffer = Buffer.alloc(status.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== status.size) return [];
        text = buffer.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
      let tasks: ProjectTask[];
      try { tasks = provider.discover(JSON.parse(text.replace(/^\uFEFF/, ""))); }
      catch { tasks = []; }
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(file, { fingerprint, tasks });
      return tasks;
    } catch {
      this.cache.delete(file);
      return [];
    }
  }
}

export function npmTaskArguments(task: ProjectTask, args: string[]): string[] {
  return task.script === "start" || task.script === "test"
    ? [task.script, "--", ...args]
    : ["run", "--", task.script, ...args];
}
