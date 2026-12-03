const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * One way to find a language runtime on the machine running the tests.
 *
 * The availability probe and the runtime the supervisor is told to use must be
 * the same executable, or a test can decide Python is installed and then fail
 * with RUNTIME_UNAVAILABLE because resolution looked somewhere else. Both go
 * through here.
 *
 * Nothing assumes a name: Windows ships `python.exe` and the `py` launcher,
 * POSIX usually ships `python3` and sometimes only `python`, and a runner can
 * have either. Every candidate is probed with `--version`, and the first one
 * that answers is the one returned, as an absolute path.
 */

/** The names a Python interpreter goes by, in the order worth trying. */
function pythonCandidates() {
  if (process.platform === "win32") return ["python", "python3", "py"];
  return ["python3", "python"];
}

/** Resolve a bare command name against PATH, honouring PATHEXT on Windows. */
function findOnPath(name) {
  const directories = (process.env.PATH || process.env.Path || "")
    .split(path.delimiter)
    .filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
  const suffixes = process.platform === "win32" && path.extname(name) ? [""] : extensions;

  for (const directory of directories) {
    for (const extension of suffixes) {
      const candidate = path.join(directory, `${name}${extension}`);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Not in this directory; keep looking.
      }
    }
  }
  return null;
}

/** True when this executable really is a working interpreter. */
function isWorkingInterpreter(executable, args = ["--version"]) {
  try {
    const probe = spawnSync(executable, args, { timeout: 10000, stdio: "ignore" });
    return probe.status === 0;
  } catch {
    return false;
  }
}

/**
 * The absolute path of a working Python, or null when there is none.
 *
 * Cached: the probe spawns a process, and every test that needs Python would
 * otherwise pay for it again.
 */
let cachedPython;

function findPython() {
  if (cachedPython !== undefined) return cachedPython;
  cachedPython = null;
  for (const name of pythonCandidates()) {
    const executable = findOnPath(name);
    if (!executable) continue;
    // `py` is a launcher, not an interpreter: it needs `-3` to pick one.
    const args = ["--version"];
    if (isWorkingInterpreter(executable, args)) {
      cachedPython = executable;
      break;
    }
  }
  return cachedPython;
}

/** The absolute path of the Node running the tests. */
function findNode() {
  return process.execPath;
}

/**
 * A `findOnPath` for RuntimeResolver that answers with the same absolute paths
 * the availability probes used.
 *
 * Only the name that actually resolved is answered, so the resolver cannot pick
 * a different interpreter than the probe did. When that name is `py`, the
 * resolver adds its own `-3` prefix, which is what the launcher needs.
 */
function resolverPathLookup() {
  const python = findPython();
  const resolvedName = python ? path.basename(python, path.extname(python)) : null;
  return async (name) => {
    if (name === "node") return findNode();
    if (python && name === resolvedName) return python;
    return null;
  };
}

module.exports = {
  findNode,
  findOnPath,
  findPython,
  isWorkingInterpreter,
  pythonCandidates,
  resolverPathLookup,
};
