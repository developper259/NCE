module.exports = async function taskConfigurationChecks({ argvFile, encryptionAvailable }) {
  const wait = async (predicate, label) => {
    const until = Date.now() + 15000;
    while (Date.now() < until) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const button = editor.executionButton;
  const root = editor.fileExplorer.rootPath;
  await editor.runTasks.refresh();
  const project = editor.runTasks.runnableProjectTasks.find((item) => item.script === "inspect config");
  button.toggleButton.click();
  document.querySelector('[data-action-id="run-project"]').click();
  await wait(() => editor.quickPanel.isOpen("run-project"), "project script picker without a default script");
  editor.quickPanel.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => editor.runPanel?.visiblePath === editor.runTasks.key(project) &&
    editor.runPanel.controller.state === "success", "project script started without selecting a configuration");
  if (editor.runTasks.selected) throw new Error("The project script picker changed the active configuration");
  const manage = async (name = "") => {
    button.toggleButton.click();
    document.querySelector('[data-action-id="manage_configurations"]').click();
    await wait(() => editor.quickPanel.isOpen("manage-run-configurations"), "configuration manager");
    const search = editor.quickPanel.input;
    search.value = name;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(() => document.querySelector(".execution-config-dialog[open]"), "configuration form");
    return document.querySelector(".execution-config-dialog[open]");
  };
  const dialog = await manage();
  const field = (name) => dialog.querySelector(`[name="${name}"]`);
  const action = (name) => dialog.querySelector(`[data-action="${name}"]`);
  const name = field("name");
  if (name !== document.activeElement) throw new Error("The new dialog should focus the configuration name");
  name.value = "Show arguments";

  const projectSource = dialog.querySelector('[name="source"][value="project"]');
  projectSource.click();
  const script = field("projectTask");
  if (!field("executable").disabled || script.disabled ||
      ![...script.options].some((option) => option.textContent === "npm run inspect config"))
    throw new Error("Project mode should show discovered tasks in place of the executable");
  script.value = [...script.options].find((option) => option.textContent === "npm run inspect config").value;
  dialog.querySelector('[name="source"][value="executable"]').click();
  if (field("executable").disabled || !script.disabled) throw new Error("Executable mode did not restore its inputs");

  dialog.querySelector('[aria-label="Select executable"]').click();
  await wait(() => field("executable").value === argvFile, "native executable picker result");
  field("executable").value = "node";

  const args = ["argument with spaces", "", "line one\nline two"];
  for (const value of [argvFile, ...args, "remove me"]) {
    action("add-argument").click();
    if (document.activeElement?.name !== "args") throw new Error("Adding an argument should focus the new field");
    document.activeElement.value = value;
  }
  [...dialog.querySelectorAll('[aria-label="Remove argument"]')].at(-1).click();

  const browse = dialog.querySelector('[aria-label="Select working directory"]');
  browse.click();
  await wait(() => dialog.querySelector('[role="alert"]').textContent.includes("active workspace"),
    "outside working directory to be rejected");
  if (field("cwd").value !== "${workspaceRoot}") throw new Error("An outside directory changed the working directory");
  browse.click();
  await wait(() => field("cwd").value === "config work", "native working directory picker result");

  for (const envName of ["NCE_TEST_VALUE", "nce_test_value"]) {
    action("add-variable").click();
    if (document.activeElement?.name !== "environmentKey") throw new Error("Adding a variable should focus its name");
    document.activeElement.value = envName;
    [...dialog.querySelectorAll('[name="environmentValue"]')].at(-1).value = "configured value";
  }
  dialog.querySelector('[type="submit"]').click();
  await wait(() => dialog.querySelector('[role="alert"]').textContent.includes("unique"), "duplicate environment names");
  let variables = [...dialog.querySelectorAll('[aria-label="Remove variable"]')];
  variables.at(-1).click();

  const advanced = dialog.querySelector("details");
  if (advanced.open) throw new Error("Advanced options should start collapsed");
  advanced.querySelector("summary").click();
  field("artifact").value = "build/program";
  field("timeoutMs").value = "10000";
  field("build").click();
  if (!field("build").checked) throw new Error("Build switch did not change");
  field("build").click();

  const save = dialog.querySelector('[type="submit"]');
  save.click();
  if (!encryptionAvailable) {
    await wait(() => dialog.querySelector('[role="alert"]').textContent.includes("secure storage"),
      "encryption unavailable validation");
    variables = [...dialog.querySelectorAll('[aria-label="Remove variable"]')];
    variables[0].click();
    save.click();
  }
  await wait(() => editor.runTasks.data?.configurations.some((item) => item.name === "Show arguments") && !dialog.open,
    "saved configuration");
  const saved = editor.runTasks.data.configurations.find((item) => item.name === "Show arguments");
  if (JSON.stringify(saved.args) !== JSON.stringify([argvFile, ...args]) ||
      saved.artifact !== "build/program" || saved.timeoutMs !== 10000 || saved.cwd !== "config work" ||
      (encryptionAvailable && saved.environment.NCE_TEST_VALUE !== "configured value"))
    throw new Error("The form did not preserve the structured configuration");

  button.toggleButton.click();
  document.querySelector('[data-action-id="select_configuration"]').click();
  await wait(() => editor.quickPanel.isOpen("run-configurations"), "configuration picker");
  const input = editor.quickPanel.input;
  input.value = "Show arguments";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => editor.runTasks.selected?.name === "Show arguments", "selected configuration");
  if (button.mainButton.textContent.trim() || button.mainButton.title !== "Run Show arguments")
    throw new Error(`The Run control should identify the configuration in its tooltip only: ${JSON.stringify({
      label: button.mainButton.textContent, tooltip: button.mainButton.title,
    })}`);
  button.mainButton.click();
  await wait(() => editor.runPanel?.log.textContent.includes(`NCE_ARGV_BEGIN${JSON.stringify(args)}NCE_ARGV_END`),
    "configured process output");
  await wait(() => editor.executionManager.activeRecord()?.state === "success", "configured process exit");
  editor.runTasks.activateWorkspace(null);
  editor.runTasks.activateWorkspace(root);
  await wait(() => editor.runTasks.selected?.name === "Show arguments", "restored workspace selection");
  await editor.runTasks.update({ action: "select", id: null });
  if (editor.runTasks.selected) throw new Error("Current File did not clear the selected configuration");

  const edit = await manage(saved.name);
  if (edit.querySelector('[name="artifact"]').value !== saved.artifact ||
      edit.querySelectorAll('[name="args"]').length !== saved.args.length)
    throw new Error("The edit dialog did not reload the saved values");
  edit.querySelector('[data-action="duplicate"]').click();
  const duplicate = document.querySelector(".execution-config-dialog[open]");
  if (duplicate.querySelector('[name="name"]').value !== "Show arguments copy")
    throw new Error("Duplicate did not seed a new configuration");
  duplicate.querySelector('[type="submit"]').click();
  await wait(() => editor.runTasks.data?.configurations.some((item) => item.name === "Show arguments copy") &&
    !duplicate.open, "saved duplicate");
  const copy = await manage("Show arguments copy");
  copy.querySelector('[data-action="delete"]').click();
  await wait(() => !editor.runTasks.data?.configurations.some((item) => item.name === "Show arguments copy") &&
    !copy.open, "deleted duplicate");

  const projectDialog = await manage();
  projectDialog.querySelector('[name="name"]').value = "Project configuration";
  projectDialog.querySelector('[name="source"][value="project"]').click();
  const scriptField = projectDialog.querySelector('[name="projectTask"]');
  scriptField.value = script.value;
  projectDialog.querySelector('[name="mode"]').value = "terminal";
  projectDialog.querySelector('[name="before"]').value = saved.id;
  projectDialog.querySelector('[name="build"]').click();
  projectDialog.querySelector('[type="submit"]').click();
  await wait(() => !projectDialog.open, "saved project configuration");
  const configuredProject = editor.runTasks.data.configurations.find((item) => item.name === "Project configuration");
  if (configuredProject?.projectTask !== script.value || configuredProject?.mode !== "terminal" ||
      configuredProject?.before !== saved.id || !configuredProject?.build)
    throw new Error("Project configuration did not retain its task, output mode, prerequisite and build setting");
};
