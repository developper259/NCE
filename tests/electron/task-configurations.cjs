module.exports = async function taskConfigurationChecks(argvFile) {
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
  button.toggleButton.click();
  document.querySelector('[data-action-id="manage_configurations"]').click();
  await wait(() => editor.quickPanel.isOpen("manage-run-configurations"), "configuration manager");
  editor.quickPanel.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => document.querySelector(".execution-config-dialog[open]"), "configuration form");
  const dialog = document.querySelector(".execution-config-dialog");
  dialog.querySelector('[name="name"]').value = "Show arguments";
  dialog.querySelector('[name="executable"]').value = "node";
  dialog.querySelector('[name="args"]').value = JSON.stringify([argvFile, "argument with spaces"]);
  dialog.querySelector('[type="submit"]').click();
  await wait(() => editor.runTasks.data?.configurations.some((item) => item.name === "Show arguments"), "saved configuration");
  button.toggleButton.click();
  document.querySelector('[data-action-id="select_configuration"]').click();
  await wait(() => editor.quickPanel.isOpen("run-configurations"), "configuration picker");
  const input = editor.quickPanel.input;
  input.value = "Show arguments";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => editor.runTasks.selected?.name === "Show arguments", "selected configuration");
  if (button.configurationLabel.textContent !== "Show arguments")
    throw new Error("The current configuration is not displayed on the Run control");
  button.mainButton.click();
  await wait(() => editor.runPanel?.log.textContent.includes('NCE_ARGV_BEGIN["argument with spaces"]NCE_ARGV_END'), "configured process output");
  await wait(() => editor.executionManager.activeRecord()?.state === "success", "configured process exit");
  editor.runTasks.activateWorkspace(null);
  editor.runTasks.activateWorkspace(root);
  await wait(() => editor.runTasks.selected?.name === "Show arguments", "restored workspace selection");
  await editor.runTasks.update({ action: "select", id: null });
  if (editor.runTasks.selected) throw new Error("Current File did not clear the selected configuration");
};
