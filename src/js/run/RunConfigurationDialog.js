class RunConfigurationDialog {
  constructor(task, { projectTasks, configurations, pickExecutable, pickDirectory, update, duplicate, errorMessage }) {
    this.task = task;
    this.dialog = this.element("dialog", "execution-dialog execution-config-dialog");
    this.dialog.setAttribute("aria-labelledby", "run-configuration-title");
    const form = this.element("form", "run-configuration-form");

    const header = this.element("header", "run-configuration-header");
    const title = this.element("h2", "execution-dialog-title", task && !task.draft
      ? "Edit Run Configuration" : "New Run Configuration");
    title.id = "run-configuration-title";
    header.append(this.icon("fi-rr-terminal", "run-configuration-title-icon"), title,
      this.button("Close configuration", () => this.dialog.close(), { icon: "fi-rr-cross-small" }));

    const body = this.element("div", "run-configuration-body");
    const columns = this.element("div", "run-configuration-columns");
    const general = this.section("General", "fi-rr-settings-sliders");
    const side = this.element("div", "run-configuration-side");
    const execution = this.section("Execution", "fi-rr-play");
    const environment = this.section("Environment", "fi-rr-code-simple");
    columns.append(general, side);
    side.append(execution, environment);

    this.name = this.input("name", task?.name ?? "");
    this.name.required = true;
    this.name.autofocus = true;
    this.name.placeholder = "e.g. Run application";
    general.append(this.field("Name", this.name));

    this.source = this.element("fieldset", "run-configuration-field");
    this.source.append(this.element("legend", "run-configuration-label", "Source"));
    const segments = this.element("div", "run-configuration-segments");
    for (const [value, label, icon] of [
      ["executable", "Executable", "fi-rr-terminal"],
      ["project", "Project task", "fi-rr-folder"],
    ]) {
      const radio = this.input("source", value, "radio");
      radio.checked = value === (task?.projectTask ? "project" : "executable");
      const segment = this.element("label");
      const caption = this.element("span");
      caption.append(this.icon(icon), document.createTextNode(label));
      segment.append(radio, caption);
      segments.append(segment);
    }
    this.source.append(segments);
    general.append(this.source);

    this.executable = this.input("executable", task?.executable ?? "");
    this.executable.placeholder = "Path or command name";
    const executableField = this.pathField("Executable", this.executable, "Select executable", pickExecutable);
    this.project = this.select("projectTask", task?.projectTask, projectTasks.map(({ id, name }) => [id, name]), {
      empty: projectTasks.length ? "Select a project task" : "No project tasks found",
      missing: "Unavailable project task",
    });
    const projectField = this.field("Project task", this.project);
    general.append(executableField, projectField, this.argumentEditor(task?.args ?? []));

    this.cwd = this.input("cwd", task?.cwd ?? "${workspaceRoot}");
    this.cwd.required = true;
    const directoryField = this.pathField("Working directory", this.cwd, "Select working directory", pickDirectory);
    this.cwdHint = this.element("p", "run-configuration-note", "Project scripts use the workspace root.");
    this.cwdHint.id = "run-configuration-project-cwd";
    directoryField.append(this.cwdHint);
    this.source.addEventListener("change", () => this.showSource(executableField, projectField));
    this.showSource(executableField, projectField);
    general.append(directoryField);

    this.mode = this.select("mode", task?.mode ?? "panel", [["panel", "Output"], ["terminal", "Terminal"]]);
    this.before = this.select("before", task?.before,
      configurations.filter(({ id }) => id !== task?.id).map(({ id, name }) => [id, name]), { empty: "None" });
    this.build = this.input("build", "", "checkbox");
    this.build.checked = task?.build === true;
    this.build.id = "run-configuration-build";
    this.build.setAttribute("role", "switch");
    const buildRow = this.element("div", "run-configuration-switch-row");
    const buildLabel = this.element("label", "run-configuration-label", "Build task");
    buildLabel.htmlFor = this.build.id;
    const switchControl = this.element("label", "setting-toggle");
    switchControl.append(this.build, this.element("span"));
    buildRow.append(buildLabel, switchControl);
    execution.append(this.field("Output mode", this.mode), this.field("Prerequisite", this.before), buildRow);

    this.createEnvironmentEditor(environment, Object.entries(task?.environment ?? {}));

    const advanced = this.element("details", "run-configuration-advanced");
    const summary = this.element("summary");
    summary.append(this.icon("fi-rr-angle-small-down"), document.createTextNode("Advanced options"));
    const options = this.element("div", "run-configuration-advanced-fields");
    this.artifact = this.input("artifact", task?.artifact ?? "");
    this.artifact.placeholder = "Path to the generated file";
    this.timeout = this.input("timeoutMs", task?.timeoutMs ?? "", "number");
    this.timeout.min = "10";
    this.timeout.max = "1800000";
    this.timeout.placeholder = "Default";
    this.artifactPolicy = this.select("artifactPolicy", task?.artifactPolicy ?? "fresh", [
      ["fresh", "Require newly produced output"], ["build-verified", "Build tool verifies existing output"],
    ]);
    this.artifactPolicy.disabled = !this.artifact.value;
    this.artifact.addEventListener("input", () => { this.artifactPolicy.disabled = !this.artifact.value; });
    this.purpose = this.select("purpose", task?.purpose, [
      ["run", "Run"], ["build", "Build"], ["test", "Test"], ["lint", "Lint"],
      ["check", "Check"], ["custom", "Custom"],
    ], { empty: "Automatic" });
    this.lifetime = this.select("lifetime", task?.lifetime, [
      ["finite", "Finite"], ["persistent", "Persistent"],
    ], { empty: "Automatic" });
    this.purpose.addEventListener("change", () => { this.build.checked = this.purpose.value === "build"; });
    this.build.addEventListener("change", () => {
      if (this.build.checked && this.purpose.value) this.purpose.value = "build";
      else if (!this.build.checked && this.purpose.value === "build") this.purpose.value = "";
    });
    options.append(this.field("Expected artifact", this.artifact), this.field("Artifact validation", this.artifactPolicy),
      this.field("Task purpose", this.purpose), this.field("Task lifetime", this.lifetime),
      this.field("Timeout (ms)", this.timeout));
    advanced.append(summary, options);
    body.append(columns, advanced);

    const footer = this.element("footer", "run-configuration-footer");
    this.error = this.element("p", "execution-dialog-hint", errorMessage);
    this.error.setAttribute("role", "alert");
    const actions = this.element("div", "run-configuration-actions");
    const secondary = this.element("div", "run-configuration-footer-group");
    if (task && !task.draft) {
      secondary.append(
        this.button("Duplicate", () => duplicate(task), { action: "duplicate" }),
        this.button("Delete", () => void this.persist(update, { action: "remove", id: task.id }), { action: "delete" }),
      );
    }
    const primary = this.element("div", "run-configuration-footer-group");
    const save = this.button("Save configuration", null, { type: "submit" });
    save.classList.add("execution-dialog-primary");
    primary.append(this.button("Cancel", () => this.dialog.close(), { action: "cancel" }), save);
    actions.append(secondary, primary);
    footer.append(this.error, actions);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.busy || !this.validateEnvironment()) return;
      void this.persist(update, { action: "save", configuration: this.configuration() });
    });
    form.addEventListener("invalid", (event) => {
      if (advanced.contains(event.target)) advanced.open = true;
    }, true);
    this.dialog.addEventListener("cancel", (event) => {
      if (this.busy) event.preventDefault();
    });
    form.append(header, body, footer);
    this.dialog.append(form);
  }

  element(tag, classes, text) {
    const node = document.createElement(tag);
    if (classes) node.className = classes;
    if (text) node.textContent = text;
    return node;
  }

  icon(name, classes = "") {
    const icon = this.element("i", `fi ${name} ${classes}`);
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }

  button(label, click, { icon, type = "button", action } = {}) {
    const button = this.element("button", "execution-dialog-button", icon ? "" : label);
    button.type = type;
    if (action) button.dataset.action = action;
    if (icon) {
      button.classList.add("run-configuration-icon-button");
      button.title = label;
      button.setAttribute("aria-label", label);
      button.append(this.icon(icon));
    }
    if (click) button.addEventListener("click", click);
    return button;
  }

  section(label, icon) {
    const section = this.element("section", "run-configuration-section");
    const heading = this.element("h3", "run-configuration-section-title");
    heading.append(this.icon(icon), document.createTextNode(label));
    section.append(heading);
    return section;
  }

  input(name, value, type = "text") {
    const input = this.element("input", "execution-dialog-input");
    input.type = type;
    input.name = name;
    input.value = value;
    input.autocomplete = "off";
    input.spellcheck = false;
    return input;
  }

  select(name, value, options, { empty, missing } = {}) {
    const select = this.element("select", "execution-dialog-input");
    select.name = name;
    if (empty) select.add(new Option(empty, ""));
    for (const [id, label] of options) select.add(new Option(label, id));
    if (value && missing && !options.some(([id]) => id === value))
      select.add(new Option(missing, value));
    select.value = value ?? "";
    return select;
  }

  field(label, input) {
    const group = this.element("div", "run-configuration-field");
    const caption = this.element("label", "run-configuration-label", label);
    input.id = `run-configuration-${input.name}`;
    caption.htmlFor = input.id;
    group.append(caption, input);
    return group;
  }

  pathField(label, input, buttonLabel, pick) {
    const field = this.field(label, input);
    const row = this.element("div", "run-configuration-row");
    const button = this.button(buttonLabel, async () => {
      button.disabled = true;
      this.error.textContent = "";
      try {
        const path = await pick();
        if (this.dialog.open && path) input.value = path;
      } catch (error) {
        if (this.dialog.open) this.error.textContent = error.message || "The path could not be selected.";
      } finally {
        button.disabled = false;
        if (this.dialog.open && !field.hidden) input.focus();
      }
    }, { icon: "fi-rr-folder-open" });
    row.append(input, button);
    field.append(row);
    return field;
  }

  showSource(executableField, projectField) {
    this.usesProject = this.source.querySelector("input:checked").value === "project";
    executableField.hidden = this.executable.disabled = this.project.required = this.usesProject;
    projectField.hidden = this.project.disabled = this.executable.required = !this.usesProject;
    this.cwdHint.hidden = !this.usesProject;
    if (this.usesProject) this.cwd.setAttribute("aria-describedby", this.cwdHint.id);
    else this.cwd.removeAttribute("aria-describedby");
  }

  multiline(name, value, label) {
    const input = this.element("textarea", "execution-dialog-input run-configuration-multiline");
    input.name = name;
    input.rows = 1;
    input.wrap = "off";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.value = value;
    const displayedValue = input.value;
    // The browser normalizes line endings in textareas. Preserve the stored
    // value byte for byte when the field has not changed.
    return { input, value: () => input.value === displayedValue ? value : input.value };
  }

  removeButton(row, add, label) {
    return this.button(label, () => {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector("input, textarea") || add).focus();
    }, { icon: "fi-rr-cross-small" });
  }

  argumentEditor(values) {
    const group = this.element("div", "run-configuration-field run-configuration-arguments");
    const title = this.element("div", "run-configuration-label", "Arguments");
    title.id = "run-configuration-arguments";
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", title.id);
    const rows = this.element("div", "run-configuration-argument-rows");
    this.readArguments = () => [...rows.children].map((row) => row.readValue());
    const addRow = (value) => {
      const row = this.element("div", "run-configuration-row");
      const arg = this.multiline("args", value, "Argument");
      row.readValue = arg.value;
      row.append(arg.input, this.removeButton(row, add, "Remove argument"));
      rows.append(row);
      return arg.input;
    };
    const add = this.button("Add argument", () => addRow("").focus(), { action: "add-argument" });
    add.prepend(this.icon("fi-rr-plus"));
    for (const value of values) addRow(value);
    group.append(title, rows, add);
    return group;
  }

  createEnvironmentEditor(section, values) {
    const table = this.element("table", "run-configuration-environment");
    table.setAttribute("aria-label", "Environment variables");
    const labels = table.createTHead().insertRow();
    for (const label of ["Variable", "Value", ""]) {
      const cell = this.element("th", null, label);
      cell.scope = "col";
      labels.append(cell);
    }
    const rows = table.createTBody();
    this.environmentRows = rows;
    const addRow = (name, value) => {
      const row = this.element("tr");
      const key = this.input("environmentKey", name);
      key.setAttribute("aria-label", "Variable name");
      key.placeholder = "VARIABLE_NAME";
      key.required = true;
      const val = this.multiline("environmentValue", value, "Value");
      row.readValue = val.value;
      row.insertCell().append(key);
      row.insertCell().append(val.input);
      row.insertCell().append(this.removeButton(row, add, "Remove variable"));
      rows.append(row);
      return key;
    };
    const add = this.button("Add variable", () => addRow("", "").focus(), { action: "add-variable" });
    add.prepend(this.icon("fi-rr-plus"));
    for (const [name, value] of values) addRow(name, value);
    const hint = this.element("p", "run-configuration-note run-configuration-encryption");
    hint.append(this.icon("fi-rr-lock"), document.createTextNode("Environment variables are encrypted locally."));
    section.append(table, add, hint);
  }

  validateEnvironment() {
    this.error.textContent = "";
    const names = new Set();
    for (const row of this.environmentRows.rows) {
      const key = row.querySelector("input");
      const normalized = key.value.toUpperCase();
      if (names.has(normalized)) {
        this.error.textContent = "Environment variable names must be unique.";
        key.focus();
        return false;
      }
      names.add(normalized);
    }
    return true;
  }

  configuration() {
    return {
      id: this.task?.id ?? crypto.randomUUID(),
      name: this.name.value,
      executable: this.usesProject ? this.task?.executable ?? "" : this.executable.value,
      args: this.readArguments(),
      cwd: this.cwd.value,
      environment: Object.fromEntries([...this.environmentRows.rows].map((row) => [
        row.querySelector("input").value, row.readValue(),
      ])),
      mode: this.mode.value,
      before: this.before.value || null,
      build: this.build.checked,
      ...(this.usesProject ? { projectTask: this.project.value } : {}),
      ...(this.purpose.value ? { purpose: this.purpose.value } : {}),
      ...(this.lifetime.value ? { lifetime: this.lifetime.value } : {}),
      ...(this.artifact.value ? { artifact: this.artifact.value,
        ...(this.artifactPolicy.value === "build-verified" ? { artifactPolicy: this.artifactPolicy.value } : {}) } : {}),
      ...(this.timeout.value ? { timeoutMs: this.timeout.valueAsNumber } : {}),
    };
  }

  async persist(update, change) {
    if (this.busy) return;
    this.busy = true;
    this.error.textContent = "";
    const buttons = [...this.dialog.querySelectorAll("header button, footer button")];
    for (const button of buttons) button.disabled = true;
    try {
      if (await update(change)) this.dialog.close();
    } catch (error) {
      this.error.textContent = error.message || "The configuration could not be saved.";
    } finally {
      this.busy = false;
      for (const button of buttons) button.disabled = false;
      if (this.dialog.open) buttons.at(-1)?.focus();
    }
  }
}
