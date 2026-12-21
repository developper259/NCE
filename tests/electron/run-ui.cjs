/**
 * Run UI, driven inside a real Electron window.
 *
 * This function is stringified and evaluated in the renderer, so it must not
 * close over anything from the driver. It exercises the real Run control and
 * the real Output panel against a real process, and reports what it saw.
 *
 * It deliberately clicks the button rather than calling the panel directly:
 * the point is to prove the button, the panel and the main process agree.
 */
module.exports = async function runUiChecks({ workspace, pythonFile, jsFile, failingFile, argvFile, argvInjection }) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const waitFor = async (predicate, description, timeout = 25000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await predicate()) return true;
      await sleep(50);
    }
    // A description may be a function so a failure can report the state it saw
    // at the end, not the state it was written against.
    const detail = typeof description === "function" ? description() : description;
    throw new Error(`Timed out waiting for ${detail}`);
  };

  // The Output view is created the first time the panel opens, so everything
  // that reads it goes through these and never assumes it already exists.
  const panel = () => editor.runPanel;
  const needPanel = () => {
    const value = panel();
    if (!value) throw new Error("the Output panel was never created");
    return value;
  };
  const openFile = async (filePath) => {
    await editor.tabManager.openFileWithPath(filePath);
    await waitFor(
      () => editor.tabManager.activeFile?.path === filePath,
      `${filePath} to become active`,
    );
    await waitFor(() => editor.tabManager.activeFile?.isLoaded === true, "the file to load");
    await sleep(150);
  };

  // ---- the control exists and is wired --------------------------------
  // The control is now a minimal icon trigger in the tab strip's action zone:
  // a main button (Play/Stop) and a chevron for the menu. It carries no text,
  // so its state is read from dataset.mode, its icon class and its title.
  const actionElement = document.querySelector(".execution-button");
  if (!actionElement) throw new Error("the Run control is not in the tab strip");
  const actionButton = actionElement.querySelector(".execution-button-main");
  if (!actionButton) throw new Error("the Run control has no button");
  if (!actionElement.querySelector(".execution-button-toggle"))
    throw new Error("the Run control has no options chevron");

  // ---- open a Python file and check the control is ready --------------
  // Geometry is measured after a runnable file is open: with nothing to run
  // the trigger hides itself, and a hidden element has no box to measure.
  await openFile(pythonFile);

  await waitFor(
    () => actionElement.dataset.mode !== "checking",
    () => `the Python runtime check to finish (mode=${actionElement.dataset.mode})`,
  );

  if (actionElement.dataset.mode !== "run")
    throw new Error(`Run should be enabled for a .py file, mode=${actionElement.dataset.mode}`);
  if (actionButton.title !== "Run") throw new Error(`Run title was "${actionButton.title}"`);
  if (!/fi-rr-play/.test(actionButton.querySelector("i").className))
    throw new Error("the idle control does not show the Play icon");

  // It must sit in the tab strip band, at its right edge, in its own zone
  // beside the scrollable tab list rather than on top of it.
  const strip = document.querySelector(".file-manager");
  const actionZone = document.querySelector(".file-manager .tab-strip-actions");
  if (!actionZone) throw new Error("the tab strip has no action zone");
  const tabList = document.querySelector(".file-manager .files-ul");
  if (!tabList) throw new Error("the tab strip has no tab list");
  const actionRect = actionElement.getBoundingClientRect();
  const stripRect = strip.getBoundingClientRect();
  if (actionRect.width < 20 || actionRect.height < 10)
    throw new Error(`the Run control has no size (${actionRect.width}x${actionRect.height})`);
  if (actionRect.top < stripRect.top - 2 || actionRect.bottom > stripRect.bottom + 2)
    throw new Error(
      `the Run control is outside the tab strip (action ${actionRect.top}-${actionRect.bottom}, strip ${stripRect.top}-${stripRect.bottom})`,
    );
  // The zone is a sibling of the list: no tab may render underneath the control.
  if (tabList.contains(actionElement))
    throw new Error("the Run control is inside the scrollable tab list");
  if (actionZone.contains(tabList))
    throw new Error("the tab list is inside the action zone");
  const listRect = tabList.getBoundingClientRect();
  if (actionRect.left < listRect.right - 1)
    throw new Error(
      `the Run control overlaps the tab list (action starts at ${actionRect.left}, list ends at ${listRect.right})`,
    );

  // ---- click Run and watch the real lifecycle -------------------------
  const states = [];
  actionButton.click();

  await waitFor(() => panel(), "the Output panel to be created");
  // Record every state from here on; the first ones may already have landed.
  const controller = needPanel().controller;
  const originalApply = controller.apply.bind(controller);
  controller.apply = (event) => {
    if (event?.type === "state") states.push(event.state);
    return originalApply(event);
  };

  await waitFor(
    () => controller.state === "success",
    `the run to succeed (state=${controller.state})`,
  );

  // The panel opened by itself, and it is the Output panel.
  if (editor.bottomPanelManager.activePanelId !== "run")
    throw new Error(`the wrong panel opened: ${editor.bottomPanelManager.activePanelId}`);

  // Output is on screen, in the right kind of line.
  const view = needPanel();
  const text = view.log.textContent;
  if (!/bonjour/.test(text)) throw new Error(`stdout missing from the log: ${text}`);
  if (view.log.querySelectorAll(".run-panel-line-stdout").length === 0)
    throw new Error("no stdout line was rendered");

  // The facts row names the file, the runtime version and the exit code.
  if (view.info.hidden) throw new Error("the run facts are hidden after a run");
  if (!/main\.py/.test(view.infoFile.textContent))
    throw new Error(`the file name is not shown: ${view.infoFile.textContent}`);
  // The header states the version alone; the runtime's name lives in the
  // tooltip, so the check is on a version number, not on the word "python".
  if (!/\d+\.\d+/.test(view.infoRuntime.textContent))
    throw new Error(`the runtime version is not shown: ${view.infoRuntime.textContent}`);
  if (!/python/i.test(view.infoRuntime.title))
    throw new Error(`the runtime name is missing from the tooltip: ${view.infoRuntime.title}`);
  const pythonRuntime = view.infoRuntime.textContent;
  if (!/exit 0/.test(view.infoResult.textContent))
    throw new Error(`the exit code is not shown: ${view.infoResult.textContent}`);

  // The panel header owns Stop and Clear, so the run's own state is read from
  // the controller and from the control, not from a status label the panel
  // no longer draws.
  if (controller.state !== "success")
    throw new Error(`a finished run read "${controller.state}"`);
  const header = editor.bottomPanelManager;
  const headerPrimary = header.newButton;
  if (!headerPrimary) throw new Error("the panel header has no primary button");
  if (headerPrimary.title !== "Run")
    throw new Error(
      `the panel header did not return to Run after finishing (title=${headerPrimary.title}, ` +
        `managerState=${editor.executionManager?.activeRecord?.()?.state})`,
    );
  if (header.killButton && header.killButton.hidden !== true)
    throw new Error("a second Stop button is offered beside the toggled one");
  if (actionElement.dataset.mode !== "run")
    throw new Error(
      `the control did not return to Run after finishing (mode=${actionElement.dataset.mode}, ` +
        `managerState=${editor.executionManager?.activeRecord?.()?.state}, ` +
        `isLive=${editor.executionManager?.isActiveLive?.()}, ` +
        `title=${actionButton.title})`,
    );

  // ---- a failing program ----------------------------------------------
  await openFile(failingFile);
  const failingController = needPanel().controllerForPath(failingFile);
  actionButton.click();
  await waitFor(
    () => failingController.state === "error",
    `the failing run to end in error (state=${failingController.state})`,
  );

  if (!/exit 1/.test(failingController.info?.textContent ?? view.infoResult.textContent))
    throw new Error(
      `the non-zero exit code is not shown: ${view.infoResult.textContent}`,
    );
  if (view.log.querySelectorAll(".run-panel-line-stderr").length === 0)
    throw new Error("no stderr line was rendered");
  if (!/ValueError/.test(view.log.textContent)) throw new Error("the traceback was swallowed");
  // A program that failed on its own gets no remedy button.
  if (!view.errorBlock.hidden)
    throw new Error("an error block with no remedy was shown for a plain non-zero exit");

  // ---- a long-running program: Stop -----------------------------------
  await openFile(jsFile);
  const liveController = needPanel().controllerForPath(jsFile);
  // A refused launch used to surface only as "Timed out waiting for the long
  // run to start (state=idle)", which says nothing about why. Capture the
  // panel's own result and the control's readiness so a refusal names its
  // cause: a missing runtime, a missing workspace, an unsupported file, or the
  // main process saying no.
  const panelInstance = needPanel();
  const originalRunMethod = panelInstance.run;
  const originalRun = originalRunMethod.bind(panelInstance);
  let launchResult = null;
  panelInstance.run = async (options) => {
    launchResult = await originalRun(options);
    return launchResult;
  };
  const describeLaunchFailure = () => {
    const active = editor.tabManager?.activeFile;
    const target = panelInstance.constructor.describeRunTarget(active, { ignoreUnsaved: true });
    return [
      `state=${liveController.state}`,
      `launchResult=${JSON.stringify(launchResult)}`,
      `mode=${actionElement.dataset.mode}`,
      `controlTitle=${actionButton.title}`,
      `file=${active?.path}`,
      `language=${active?.language}`,
      `saved=${active?.isSaved}`,
      `loaded=${active?.isLoaded}`,
      `root=${editor.fileExplorer?.rootPath}`,
      `runnable=${JSON.stringify(target)}`,
      `manager=${JSON.stringify(editor.executionManager?.activeRecord?.() ?? null)}`,
      `panelError=${JSON.stringify(liveController.error ?? null)}`,
    ].join(", ");
  };
  actionButton.click();
  await waitFor(
    () => liveController.state === "running",
    () => `the long run to start (${describeLaunchFailure()})`,
  );
  // The launch succeeded, so the wrapper has served its purpose: put the
  // panel's own run() back before the rest of the checks use it.
  panelInstance.run = originalRunMethod;

  // The controller learns its run id when startRun() resolves, which can land
  // a moment after the first state event. The control reads the manager, so
  // wait for that handoff rather than for the controller alone.
  await waitFor(
    () => actionElement.dataset.mode === "stop",
    `the control to read Stop while running (mode=${actionElement.dataset.mode}, ` +
      `managerState=${editor.executionManager?.activeRecord?.()?.state}, ` +
      `runId=${editor.executionManager?.activeRecord?.()?.runId})`,
  );
  // The Output panel declares primaryToggle, so the header's one button becomes
  // Stop in place while a process is live. A second kill button beside it would
  // be the same action offered twice, so it must stay hidden.
  if (headerPrimary.hidden !== false)
    throw new Error("the panel header hides Run while a run is live");
  if (headerPrimary.title !== "Stop")
    throw new Error(`the panel header does not offer Stop (title=${headerPrimary.title})`);
  if (headerPrimary.disabled !== false) throw new Error("the panel header's Stop is disabled");
  if (!/fi-rr-stop/.test(headerPrimary.querySelector("i").className))
    throw new Error("the panel header's Stop does not show the stop icon");
  if (header.killButton && header.killButton.hidden !== true)
    throw new Error("a second Stop button is offered beside the toggled one");
  // Running is reported on spawn, which is before the first byte of stdout.
  // Waiting here is the point: the output must arrive while the program is
  // still alive, not only once it has exited.
  await waitFor(
    () => /started/.test(view.log.textContent),
    `output to arrive while the program is still running (state=${liveController.state}, ` +
      `log=${JSON.stringify(view.log.textContent.slice(0, 200))})`,
    10000,
  );
  if (liveController.state !== "running")
    throw new Error(`the program ended before its output was read (state=${liveController.state})`);

  // Closing the panel must not kill the program: the run belongs to the file,
  // not to the view.
  editor.bottomPanelManager.closePanel({ restoreFocus: false });
  await sleep(300);
  if (liveController.state !== "running")
    throw new Error(`closing the panel ended the run (state=${liveController.state})`);
  if (actionElement.dataset.mode !== "stop")
    throw new Error("the control lost its Stop state when the panel closed");

  // Reopening shows the same run, log intact.
  await editor.bottomPanelManager.openPanel("run", { focus: false });
  await sleep(200);
  if (!/started/.test(view.log.textContent))
    throw new Error("the log was lost when the panel was closed and reopened");

  actionButton.click();
  await waitFor(
    () => liveController.state === "cancelled",
    `the run to be cancelled (state=${liveController.state})`,
  );
  if (!view.errorBlock.hidden) throw new Error("a cancelled run was presented as an error");

  // ---- Clear does not stop anything -----------------------------------
  actionButton.click();
  await waitFor(() => liveController.state === "running", "the run to start again");
  await waitFor(() => /started/.test(view.log.textContent), "output to arrive");

  // Clear is the panel header's action, which is where it lives now.
  await view.onClear();
  await sleep(100);
  if (view.log.textContent.includes("started")) throw new Error("Clear did not empty the log");
  if (liveController.state !== "running") throw new Error("Clear stopped the process");

  await view.stop();
  await waitFor(() => liveController.state === "cancelled", "the run to stop");

  // ---- an unsupported file hides the control --------------------------
  // The minimal trigger has no room for a label, so an unrunnable file hides
  // it and explains why in the tooltip rather than showing a dead button.
  const tsFile = jsFile.replace(/\.js$/, ".ts");
  await openFile(tsFile);
  if (actionElement.dataset.mode !== "hidden")
    throw new Error(`Run should be hidden for a .ts file, mode=${actionElement.dataset.mode}`);
  if (actionElement.hidden !== true) throw new Error("the hidden control is still visible");
  if (!/build step/.test(actionButton.title))
    throw new Error(`the disabled reason does not explain TypeScript: ${actionButton.title}`);

  // Leave the panel in a state worth photographing: a successful run.
  await openFile(pythonFile);
  actionButton.click();
  await waitFor(() => controller.state === "success", "the final run to succeed");
  await sleep(200);

  // Use the real Run menu and main-process IPC, then read the arguments back
  // from a real Node child attached directly to a dedicated PTY session.
  await openFile(argvFile);
  const terminalArgs = [
    "",
    "two words",
    "it's",
    'say "hello"',
    '"quoted phrase"',
    "\\",
    "many\\\\slashes",
    `C:\\work with spaces\\`,
    "雪🙂",
    argvInjection,
    "&|<>^()%PATH%!HOME!$HOME",
    "line one\nline two\tend\u0001",
  ];
  const launcher = editor.runTerminalLauncher;
  const originalLaunch = launcher.launch.bind(launcher);
  let terminalLaunch = null;
  launcher.launch = ({ file }) => originalLaunch({ file, args: terminalArgs });
  const toggleButton = actionElement.querySelector(".execution-button-toggle");
  toggleButton.click();
  const terminalItem = document.querySelector(
    '.execution-menu-item[data-action-id="run-in-terminal"]',
  );
  if (!terminalItem || terminalItem.disabled)
    throw new Error("Run in Terminal is not available in the Run menu");
  terminalItem.click();
  try {
    await waitFor(() => {
      const state = editor.executionManager.records.get(argvFile);
      terminalLaunch = state;
      return state?.state === "success";
    }, () => `Run in Terminal to finish (record=${JSON.stringify(terminalLaunch)})`);
  } finally {
    launcher.launch = originalLaunch;
  }
  const terminalRun = editor.terminalPanel.getSession(terminalLaunch.runId);
  if (!terminalRun?.exited)
    throw new Error("the dedicated Run PTY session did not report its exit");
  const terminalText = Array.from(
    { length: terminalRun.terminal.buffer.active.length },
    (_, index) => terminalRun.terminal.buffer.active.getLine(index)?.translateToString(true) || "",
  ).join("");
  const jsonStart = terminalText.indexOf("[");
  const jsonEnd = terminalText.indexOf("]", jsonStart) + 1;
  if (jsonStart < 0 || jsonEnd <= jsonStart)
    throw new Error(`the terminal did not return JSON arguments: ${terminalText}`);
  const terminalArgv = JSON.parse(terminalText.slice(jsonStart, jsonEnd));

  return {
    actionPresent: true,
    actionAligned: true,
    lifecycle: states,
    stdoutRendered: true,
    runtimeShown: pythonRuntime,
    successState: "success",
    errorState: "error",
    cancelledState: "cancelled",
    stopWorked: true,
    closeKeptRunning: true,
    clearKeptRunning: true,
    typescriptHidden: true,
    terminalArgv,
  };
};
