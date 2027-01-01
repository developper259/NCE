module.exports = async function runBuildChecks({ native, broken, typed, terminalProgram }) {
  const wait = async (predicate, label, timeout = 20000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const button = editor.executionButton;
  const open = async (file) => {
    await editor.tabManager.openFileWithPath(file);
    await wait(() => editor.tabManager.activeFile?.path === file && editor.tabManager.activeFile.isLoaded,
      `loading ${file}`);
    await wait(() => button.element.dataset.mode === "run",
      `enabling Run for ${file} (${button.mainButton.title})`);
  };
  const menu = async (id) => {
    button.toggleButton.click();
    const item = document.querySelector(`.execution-menu-item[data-action-id="${id}"]`);
    if (!item || item.disabled) throw new Error(`Run menu action unavailable: ${id}`);
    item.click();
  };
  const controller = (file) => editor.runPanel?.controllerForPath(file);
  await open(native);
  await menu("build");
  await wait(() => {
    const run = controller(native);
    if (run?.state === "error") throw new Error(`Build error: ${JSON.stringify(run.error)} ${editor.runPanel.log.textContent}`);
    return run?.state === "success";
  }, "Build success");
  if (editor.runPanel.log.textContent.includes("native program ran") ||
      !editor.runPanel.log.textContent.includes("Artifact:"))
    throw new Error("Build launched the program or did not report its artifact");
  await menu("build-and-run");
  await wait(() => controller(native)?.state === "success" &&
    editor.runPanel.log.textContent.includes("native program ran"), "Build & Run output");
  await open(broken);
  await menu("build-and-run");
  await wait(() => controller(broken)?.state === "error", "compiler failure");
  await editor.bottomPanelManager.openPanel("problems", { focus: false });
  await wait(() => Array.from(document.querySelectorAll(".problem-row"))
    .some((row) => row.dataset.path === broken && /GCC|Clang/.test(row.textContent)), "compiler Problems row");
  const row = Array.from(document.querySelectorAll(".problem-row")).find((item) => item.dataset.path === broken);
  row.click();
  await wait(() => editor.tabManager.activeFile?.path === broken && editor.tabManager.activeFile.row === 2,
    "navigation to compiler error");

  await open(typed);
  button.mainButton.click();
  await wait(() => controller(typed)?.state === "success" &&
    editor.runPanel.log.textContent.includes("compiled TypeScript ran"), "TypeScript output");

  await open(native);
  const launcher = editor.runTerminalLauncher;
  const launch = launcher.launch;
  launcher.launch = ({ file }) => launch.call(launcher, { file, args: ["interactive"] });
  try {
    await menu("run-in-terminal");
    const terminalText = () => {
      const current = editor.terminalPanel?.getActiveSession();
      const buffer = current?.terminal.buffer.active;
      let text = "";
      for (let index = 0; index < (buffer?.length || 0); index++)
        text += buffer.getLine(index)?.translateToString(true) || "";
      return text;
    };
    await wait(() => terminalText().includes("input-ready"), "compiled PTY waiting for input");
    const record = editor.terminalPanel.getActiveSession();
    await editor.api.writeTerminalSession(record.id, record.workspaceKey, "terminal input\r");
    await wait(() => editor.executionManager.records.get(native)?.state === "success", "compiled PTY exit");
    await wait(() => terminalText().includes("received: terminal input"), "compiled PTY input echoed by the program");
    if (!terminalText().includes("native program ran")) throw new Error("Compiled program output was missing from the PTY");
  } finally { launcher.launch = launch; }

  await open(terminalProgram);
  await menu("run-in-terminal");
  await wait(() => editor.executionManager.records.get(terminalProgram)?.state === "running", "JavaScript PTY start");
  const oldSession = editor.executionManager.records.get(terminalProgram).runId;
  await menu("restart-in-terminal");
  await wait(() => {
    const next = editor.executionManager.records.get(terminalProgram);
    return next?.state === "running" && next.runId !== oldSession;
  }, "JavaScript PTY restarted after exit");
  await menu("stop");
  await wait(() => editor.executionManager.records.get(terminalProgram)?.state === "cancelled", "JavaScript PTY stopped");

  await editor.runTasks.refresh();
  await menu("select_configuration");
  await wait(() => editor.quickPanel.isOpen("run-configurations"), "project task picker");
  const search = editor.quickPanel.input;
  search.value = "serve smoke";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => editor.runTasks.selected?.name === "npm run serve smoke", "project configuration selection");
  button.mainButton.click();
  await wait(() => editor.runPanel.log.textContent.includes("project-task-ready"), "npm persistent script");
  const first = editor.executionManager.activeRecord().runId;
  await menu("restart");
  await wait(() => editor.executionManager.activeRecord()?.runId &&
      editor.executionManager.activeRecord().runId !== first &&
      editor.runPanel.log.textContent.includes("project-task-ready"), "Restart launched a new npm task");
  await menu("stop");
  await wait(() => editor.executionManager.activeRecord()?.state === "cancelled", "npm task cancellation");
  return { selected: editor.runTasks.selected.id };
};
