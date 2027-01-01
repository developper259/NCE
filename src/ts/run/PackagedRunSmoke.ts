import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Window } from "../Window";

/** Use the actual packaged preload and supervisor under the opt-in launch probe. */
export async function verifyPackagedRun(owner: Window): Promise<void> {
  const view = owner.window?.webContents;
  if (!view || !owner.watcher) throw new Error("The packaged Run bridge is unavailable.");
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce packaged run ")));
  try {
    const target = path.join(workspace, "probe with spaces.js");
    await fs.writeFile(target, "console.log(JSON.stringify({ executable: process.execPath, args: process.argv.slice(2) }));\n");
    if (!await owner.pathAccess.authorizeRoot(workspace))
      throw new Error("Could not authorize the packaged Run fixture.");
    await owner.watcher.startWatching(workspace);
    const runtime = await owner.resolveInternalRuntime?.("node");
    if (!runtime) throw new Error("The packaged Node runtime is missing.");
    const args = ["with spaces", '& | ; "literal"'];
    const request = { workspaceRoot: workspace, projectRoot: workspace, target,
      strategy: "node-script", language: "javascript", args };
    const result = await view.executeJavaScript(`(async () => {
      const events = [];
      let finish;
      const done = new Promise((resolve) => { finish = resolve; });
      const dispose = window.api.onRunEvent((event) => {
        events.push(event);
        if (event.type === "exit") finish();
      });
      const timer = setTimeout(finish, 10000);
      try {
        const started = await window.api.startRun(${JSON.stringify(request)});
        if (!started.ok) return { error: started.error };
        await done;
        const matching = events.filter((event) => event.runId === started.runId);
        return {
          source: matching.find((event) => event.type === "runtime")?.source,
          code: matching.find((event) => event.type === "exit")?.exitCode,
          output: matching.filter((event) => event.type === "output").map((event) => event.text).join(""),
        };
      } finally {
        clearTimeout(timer);
        dispose();
      }
    })()`);
    if (result?.code !== 0 || result.source !== "internal")
      throw new Error("Run did not succeed with the packaged Node runtime.");
    const output = JSON.parse(result.output);
    if (await fs.realpath(output.executable) !== await fs.realpath(runtime.executable) ||
        JSON.stringify(output.args) !== JSON.stringify(args))
      throw new Error("The embedded runtime or its program arguments did not match.");
    console.log("[NCE packaged smoke] Run verified with embedded Node");
  } finally {
    await owner.watcher.stopWatching().catch(() => {});
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 5 });
  }
}
