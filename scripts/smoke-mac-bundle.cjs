const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { VERSION, RESOURCE_DIR } = require("./internal-node-config.cjs");
const { macExecutable, macTool } = require("./mac-bundle.cjs");

const startupFailure = /\[Renderer\] (?:did-fail-load|preload-error|render-process-gone|Uncaught)|\[NSH\] Failed to (?:start|stop) syntax server|A JavaScript error occurred in the main process|UnhandledPromiseRejection/;

function assertNativeArm64() {
  assert.equal(process.platform, "darwin", "Native ARM64 smoke requires macOS");
  assert.equal(process.arch, "arm64", "Native ARM64 smoke requires an ARM64 Node.js process");
  assert.equal(macTool("uname", ["-m"]).stdout.trim(), "arm64", "Native ARM64 smoke requires Apple Silicon");
}

async function smokeMacBundle(bundle) {
  assertNativeArm64();
  const runtime = path.join(bundle, "Contents", "Resources", RESOURCE_DIR, VERSION, "node");
  assert.equal(macTool(runtime, ["--version"]).stdout.trim(), `v${VERSION}`, `${bundle}: embedded Node.js version`);

  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "nce-packaged-profile-"));
  try {
    const env = { ...process.env, NCE_PACKAGED_SMOKE: "1" };
    for (const key of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NCE_RENDERER_DEV_URL"]) delete env[key];
    const child = spawn(macExecutable(bundle), [`--user-data-dir=${profile}`], {
      cwd: profile,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const killGroup = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    };
    let output = "";
    let ready = false;
    let runVerified = false;
    let startupError = false;
    let timedOut = false;
    const capture = (stream, target, isStdout) => {
      stream.setEncoding("utf8");
      let endOfPreviousChunk = "";
      stream.on("data", (chunk) => {
        target.write(chunk);
        const text = endOfPreviousChunk + chunk;
        ready ||= isStdout && text.includes("[NCE packaged smoke] renderer ready and window visible");
        runVerified ||= isStdout && text.includes("[NCE packaged smoke] Run verified with embedded Node");
        startupError ||= startupFailure.test(text);
        endOfPreviousChunk = text.slice(-256);
        output = (output + chunk).slice(-16_384);
      });
    };
    capture(child.stdout, process.stdout, true);
    capture(child.stderr, process.stderr, false);

    const timeout = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, 60_000);
    try {
      const { code, signal } = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", () => killGroup());
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      assert.ok(!timedOut && code === 0 && !signal && ready && runVerified && !startupError,
        `${bundle}: packaged smoke failed (timeout=${timedOut}, exit=${code}, signal=${signal}, ready=${ready}, runVerified=${runVerified}, startupError=${startupError})\n${output}`);
      console.log(`Packaged NCE launch and clean exit verified: ${bundle}`);
    } finally {
      clearTimeout(timeout);
      killGroup();
    }
  } finally {
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { assertNativeArm64, smokeMacBundle };
