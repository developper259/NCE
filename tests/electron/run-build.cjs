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
  const command = (action) => editor.keyBindingManager.executeAction(action);
  const controller = (file) => editor.runPanel?.controllerForPath(file);
  await open(native);
  command("build");
  await wait(() => {
    const run = controller(native);
    if (run?.state === "error") throw new Error(`Build error: ${JSON.stringify(run.error)} ${editor.runPanel.log.textContent}`);
    return run?.state === "success";
  }, "Build success");
  if (editor.runPanel.log.textContent.includes("native program ran") ||
      !editor.runPanel.log.textContent.includes("Artifact:"))
    throw new Error("Build launched the program or did not report its artifact");
  command("build_and_run");
  await wait(() => controller(native)?.state === "success" &&
    editor.runPanel.log.textContent.includes("native program ran"), "Build & Run output");
  await open(broken);
  command("build_and_run");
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
  command("restart_in_terminal");
  await wait(() => {
    const next = editor.executionManager.records.get(terminalProgram);
    return next?.state === "running" && next.runId !== oldSession;
  }, "JavaScript PTY restarted after exit");
  await wait(() => button.element.dataset.mode === "stop", "Stop control for the JavaScript PTY");
  button.mainButton.click();
  await wait(() => editor.executionManager.records.get(terminalProgram)?.state === "cancelled" &&
    editor.runPanel.log.textContent.includes("Execution cancelled"), "JavaScript PTY stopped and reported in Output");

  await editor.runTasks.refresh();
  await menu("select_configuration");
  await wait(() => editor.quickPanel.isOpen("run-configurations"), "project task picker");
  const search = editor.quickPanel.input;
  search.value = "serve smoke";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  const projectRow = () => editor.quickPanel.list.querySelector('.quick-panel-item[data-item-id^="npm:"]');
  await wait(() => projectRow()?.textContent.trim() === "npm run serve smoke", "project command without a subtitle");
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => editor.runTasks.selected?.name === "npm run serve smoke", "project configuration selection");
  if (button.mainButton.textContent.trim() || button.mainButton.getAttribute("aria-label") !== "Run npm run serve smoke")
    throw new Error("Selecting a project task should keep the Run control icon-only and accessible");

  await open(typed);
  await wait(() => button.isActionAvailable("run-current-file"), "current file runtime");
  const selected = editor.runTasks.selected.id;
  const lastTypedRun = controller(typed).runId;
  button.toggleButton.click();
  const menuLabels = [...button.menu.element.querySelectorAll(".execution-menu-label, .execution-menu-separator")]
    .map((item) => item.textContent || "separator");
  if (menuLabels.join("|") !== "Run Current File|Run Project|Run in Terminal|separator|Select Configuration…|Manage Configurations…")
    throw new Error(`Unexpected Run menu: ${menuLabels.join(" | ")}`);
  button.closeMenu();
  await menu("run-current-file");
  await wait(() => controller(typed)?.runId !== lastTypedRun && controller(typed)?.state === "success" &&
    editor.runPanel.visiblePath === typed && editor.runPanel.log.textContent.includes("compiled TypeScript ran"),
  "current file output while a project script is selected");

  const projectKey = editor.runTasks.key(editor.runTasks.defaultProjectTask);
  let projectRun = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await menu("run-project");
    await wait(() => controller(projectKey)?.runId && controller(projectKey).runId !== projectRun &&
      button.element.dataset.mode === "stop" && editor.runPanel.log.textContent.includes("project entry point ran"),
    "Stop control and output for Run Project");
    projectRun = controller(projectKey).runId;
    if (editor.runTasks.selected.id !== selected) throw new Error("A fixed run changed the selected configuration");
    button.mainButton.click();
    await wait(() => controller(projectKey).state === "cancelled" && button.element.dataset.mode === "run" &&
      editor.runPanel.log.textContent.includes("Execution cancelled"), "project cancellation to restore Run");
  }
  await menu("run-project");
  await wait(() => controller(projectKey).state === "error" && controller(projectKey).exit?.exitCode === 7 &&
    button.element.dataset.mode === "run" && editor.runPanel.log.textContent.includes("project entry point failed"),
  "project failure to restore Run");

  const taskDefaults = { executable: "node", cwd: "\${workspaceRoot}", before: null, mode: "panel", environment: {} };
  await editor.runTasks.update({ action: "save", configuration: { ...taskDefaults,
    id: "smoke-build", name: "Smoke Build", build: true,
    args: ["-e", 'console.log("build phase active"); setInterval(() => {}, 1000)'],
  } });
  await editor.runTasks.update({ action: "save", configuration: { ...taskDefaults,
    id: "smoke-build-and-run", name: "Smoke Build & Run", before: "smoke-build",
    args: ["-e", 'console.log("unexpected run phase")'],
  } });
  await editor.runTasks.update({ action: "select", id: "smoke-build-and-run" });
  button.mainButton.click();
  await wait(() => editor.runPanel.controller.state === "building" && button.element.dataset.mode === "stop" &&
    editor.runPanel.log.textContent.includes("build phase active"), "Stop during the build phase");
  button.mainButton.click();
  await wait(() => editor.runPanel.controller.state === "cancelled" && button.element.dataset.mode === "run" &&
    editor.runPanel.log.textContent.includes("Execution cancelled"), "build cancellation to restore Run");
  if (editor.runPanel.log.textContent.includes("unexpected run phase"))
    throw new Error("The run phase started after the build was cancelled");

  const entry = editor.runTasks.runnableProjectTasks.find((task) => task.script === "terminal smoke");
  await editor.runTasks.update({ action: "select", id: entry.id });
  await menu("run-in-terminal");
  await wait(() => {
    const buffer = editor.terminalPanel?.getActiveSession()?.terminal.buffer.active;
    return buffer && Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString(true))
      .some((line) => line?.includes("project entry point ran"));
  }, "selected project task output in the integrated terminal");
  await wait(() => editor.executionManager.activeRecord()?.state === "success", "selected terminal task exit");
  await editor.runTasks.update({ action: "select", id: selected });

  button.mainButton.click();
  await wait(() => editor.runPanel.log.textContent.includes("project-task-ready"), "npm persistent script");
  const first = editor.executionManager.activeRecord().runId;
  command("restart");
  await wait(() => editor.executionManager.activeRecord()?.runId &&
      editor.executionManager.activeRecord().runId !== first &&
      editor.runPanel.log.textContent.includes("project-task-ready"), "Restart launched a new npm task");
  command("stop");
  await wait(() => editor.executionManager.activeRecord()?.state === "cancelled", "npm task cancellation");
  return { selected: editor.runTasks.selected.id };
};
