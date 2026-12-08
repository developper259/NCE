module.exports = async function exerciseSourceControlUI(workspace, stage = "repository") {
  const check = (condition, message) => {
    if (!condition) throw Error(message);
  };
  const nextFrame = () => new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => requestAnimationFrame(finish));
    setTimeout(finish, 250);
  });
  const rectOf = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  };
  // The hidden property alone is not enough: an author display rule (e.g.
  // display:block) overrides the UA [hidden] style, so assert real rendering.
  const isVisible = (element) => {
    if (!element || element.hidden) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const computedDisplay = (element) => getComputedStyle(element).display;
  const waitFor = async (predicate, description, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error(`Timed out waiting for ${description}`);
  };
  let observedEntranceKeyframes = null;
  // The virtual list renders on its own animation frame, which loaded CI
  // runners can delay past a fixed frame wait. Wait for the exact element
  // before clicking so an interaction cannot race a pending render (or a
  // captured node that a later re-render detached) and hit a null target.
  const clickRendered = async (find, description, timeout = 10000) => {
    await waitFor(() => Boolean(find()), description, timeout);
    const element = find();
    element.click();
    return element;
  };
  // Entrance animations here are 120-160ms with fill:"backwards", so once one
  // finishes getAnimations() drops it. Polling for playState === "running"
  // therefore assumes the renderer never stalls longer than the animation,
  // which a loaded Windows runner does: the poll then waits out its whole
  // timeout for a state that can no longer occur. Accept a finished animation
  // too, and read its keyframes either way, so the assertion is about what
  // was animated rather than about catching it mid-flight.
  const entranceKeyframes = (element) => {
    if (!element) return null;
    const observed = observedEntranceKeyframes?.get(element);
    if (observed) return observed;
    const animations = element.getAnimations();
    if (!animations.length) return null;
    const running = animations.find((animation) => animation.playState === "running");
    const chosen = running || animations[0];
    return chosen.effect?.getKeyframes?.() || null;
  };
  const waitForEntranceKeyframes = async (find, description, timeout = 2000) => {
    let keyframes = null;
    await waitFor(() => {
      keyframes = entranceKeyframes(find());
      return Boolean(keyframes);
    }, description, timeout);
    return keyframes;
  };

  const git = editor.gitSidebar;
  check(Boolean(git), "Source Control sidebar exists");
  editor.sidebarManager.openMenu("git");
  await waitFor(() => git.isOpen && Boolean(git.container), "Source Control sidebar to open");
  const getSectionAction = (section) => git.listLayer.querySelector(
    `.git-section-header[data-section="${section}"] .git-section-action:not(.git-section-discard)`,
  );
  const sectionTitles = (root) => [...root.querySelectorAll(".git-section-title")]
    .map((element) => element.textContent);
  const waitForIdle = () => waitFor(
    () => !git.loading && !git.switchingBranch &&
      !git.stagingAll && !git.unstagingAll && !git.committing &&
      !git.discarding && !git.aborting,
    "Source Control idle",
  );
  const triggerSectionAction = async (section, description, predicate) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await waitForIdle();
      const button = getSectionAction(section);
      if (!button || button.disabled) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        continue;
      }
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw Error(description);
  };
  const branchFailure = () => editor.notificationManager.getNotifications()
    .find((notification) =>
      notification.title === "Could not switch branch" ||
      notification.title === "Could not create branch");
  const waitForBranch = async (name, description) => {
    await waitFor(
      () => git.getBranchLabel() === name || Boolean(branchFailure()),
      description,
    );
    const failure = branchFailure();
    if (failure) throw Error(`${description}: ${failure.message}`);
    await waitForIdle();
  };
  // getStatus dedupes concurrent requests, so a manual refresh issued right
  // after a checkout can join a watcher request that started before the switch
  // and resolve with the previous branch. Re-refresh until the snapshot
  // converges instead of polling a label that a single stale refresh left wrong.
  const refreshUntil = async (predicate, description, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      await git.refresh({ reason: "manual" });
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw Error(description);
  };
  const openBranchPicker = async () => {
    await waitForIdle();
    await waitFor(() => !git.branchButton.disabled, "branch selector to be ready");
    git.branchButton.click();
    await waitFor(
      () => editor.quickPanel.isOpen("git-branch-picker"),
      "branch picker to open",
    );
    await waitFor(
      () => document.querySelectorAll(".quick-panel-item").length >= 4,
      "branch picker rows",
    );
  };

  if (stage === "no-workspace") {
    await editor.fileExplorer.closeProject();
    await waitFor(
      () => git.getViewState().mode === "no-workspace",
      "no-workspace state",
    );
    editor.sidebarManager.openMenu("git");
    await waitFor(() => git.isOpen && Boolean(git.container), "Source Control sidebar to open");
    await nextFrame();
    check(git.stateElement.hidden === false, "no-workspace state is visible");
    check(
      git.stateElement.querySelector('[data-action="open-folder"]') === null,
      "Open Folder lives in the explorer, not the Git sidebar",
    );
    check(
      git.stateElement.querySelector('[data-action="clone"]') === null,
      "Clone Repository lives in the explorer, not the Git sidebar",
    );
    const explorer = editor.fileExplorer;
    // Mount the explorer shell: getComputedStyle ignores author stylesheets on
    // a disconnected node, so the button must be in the active sidebar to
    // reflect the real [hidden] rendering the user sees.
    editor.sidebarManager.openMenu("file-explorer");
    await waitFor(
      () => explorer.shell && explorer.shell.isConnected,
      "Explorer sidebar to mount",
    );
    explorer.render();
    await nextFrame();
    check(
      explorer.openFolderButton.hidden === false,
      "explorer offers Open Folder without a workspace",
    );
    check(
      computedDisplay(explorer.openFolderButton) !== "none",
      "explorer Open Folder is not display:none without a workspace",
    );
    check(
      isVisible(explorer.openFolderButton),
      "explorer Open Folder actually renders without a workspace",
    );
    check(
      explorer.cloneButton.hidden === false,
      "explorer offers Clone Repository without a workspace",
    );
    check(
      computedDisplay(explorer.cloneButton) !== "none",
      "explorer Clone Repository is not display:none without a workspace",
    );
    check(
      isVisible(explorer.cloneButton),
      "explorer Clone Repository actually renders without a workspace",
    );
    explorer.cloneButton.click();
    await waitFor(
      () => Boolean(git.cloneDialog) && git.cloneDialog.open,
      "clone dialog to open from the explorer",
    );
    git.cloneCancelButton.click();
    await waitFor(() => !git.cloneDialog.open, "clone dialog to close");
    // Leave Source Control mounted so the no-workspace screenshot shows Git.
    editor.sidebarManager.openMenu("git");
    await waitFor(() => git.isOpen && Boolean(git.container), "Source Control sidebar to reopen");
    await waitFor(
      () => git.getViewState().mode === "no-workspace",
      "no-workspace state after reopen",
    );
    await nextFrame();
    return { mode: git.getViewState().mode };
  }

  if (stage === "no-repository") {
    await waitFor(
      () => git.getViewState().mode === "no-repository",
      "no-repository state",
    );
    await nextFrame();
    check(git.stateElement.hidden === false, "empty repository state is visible");
    check(
      git.stateElement.querySelector('[data-action="clone"]') === null,
      "no Clone Repository button without a repository",
    );
    check(
      git.stateElement.querySelector('[data-action="open-folder"]') === null,
      "no Open Folder button once a folder is open",
    );
    check(git.stateInit.hidden === false, "Initialize Repository stays available");
    check(git.stateRefresh.hidden === false, "Refresh stays available");
    const explorer = editor.fileExplorer;
    // Mount the explorer shell so author CSS applies (getComputedStyle returns
    // UA defaults on a disconnected node). This mirrors the user's view: the
    // Explorer sidebar open on an empty workspace must not show Open Folder.
    editor.sidebarManager.openMenu("file-explorer");
    await waitFor(
      () => explorer.shell && explorer.shell.isConnected,
      "Explorer sidebar to mount",
    );
    explorer.render();
    await nextFrame();
    check(
      explorer.openFolderButton.hidden === true,
      "explorer hides Open Folder on an empty workspace",
    );
    check(
      computedDisplay(explorer.openFolderButton) === "none",
      "explorer Open Folder is display:none on an empty workspace",
    );
    check(
      explorer.cloneButton.hidden === true,
      "explorer hides Clone Repository on an empty workspace",
    );
    check(
      computedDisplay(explorer.cloneButton) === "none",
      "explorer Clone Repository is display:none on an empty workspace",
    );
    check(
      explorer.treeEmptyMessage.textContent === "Folder empty",
      "explorer reports the empty folder",
    );
    // Leave Source Control mounted so the no-repository screenshot shows Git.
    editor.sidebarManager.openMenu("git");
    await waitFor(() => git.isOpen && Boolean(git.container), "Source Control sidebar to reopen");
    // Remounting kicks off a refresh; wait for it to settle back to no-repository.
    await waitFor(
      () => git.getViewState().mode === "no-repository",
      "no-repository state after reopen",
    );
    await nextFrame();
    return { mode: git.getViewState().mode };
  }

  if (stage === "initialize") {
    // State A: no repository.
    await waitFor(
      () => git.getViewState().mode === "no-repository",
      "no-repository state",
    );
    await nextFrame();
    check(git.commitBoxElement.hidden === true, "commit form is hidden without a repository");
    check(git.listElement.hidden === true, "change list is hidden without a repository");
    check(git.stateElement.hidden === false, "empty repository state is visible");
    check(git.stateTitleElement.textContent === "No Git repository", "no-repository title");
    check(
      git.stateText.textContent === "This workspace is not tracked by Git.",
      "no-repository description",
    );
    check(
      git.stateInit.hidden === false &&
        git.stateInit.textContent === "Initialize Repository",
      "primary initialization action",
    );
    check(git.stateRefresh.hidden === false, "secondary refresh action");
    check(
      git.stateElement.querySelector('[data-action="clone"]') === null,
      "no Clone Repository button without a repository",
    );
    check(
      git.stateElement.querySelector('[data-action="open-folder"]') === null,
      "no Open Folder button once a folder is open",
    );
    check(
      getComputedStyle(git.stateInit).cursor === "pointer",
      "initialization action shows a pointer cursor",
    );
    const branchIndicator = document.querySelector(".bottomBar-git-branch");
    check(Boolean(branchIndicator), "bottom-bar branch control exists");
    await nextFrame();
    check(
      branchIndicator.hidden === true,
      "bottom bar hides the branch without a repository",
    );

    // State B: initialize then clean repository.
    git.stateInit.click();
    await waitFor(() => git.getViewState().mode === "clean", "clean state after initialization");
    await nextFrame();
    check(git.commitBoxElement.hidden === true, "commit form is hidden on a clean repository");
    check(
      git.listElement.hidden === false,
      "the list stays visible on a clean repository so history is reachable",
    );
    check(git.stateElement.hidden === false, "clean state is visible");
    check(git.stateTitleElement.textContent === "Working tree clean", "clean state title");
    check(git.stateText.textContent === "No changes to commit.", "clean state description");

    // A repository without an upstream offers a far-right "Add remote" action
    // in the sync strip that reuses the existing remotes dialog.
    await waitFor(() => git.syncStrip.hidden === false, "the sync strip on a clean repository");
    await nextFrame();
    check(git.syncStripLabel.textContent === "No upstream", "the strip reports no upstream");
    const addRemoteButton = git.syncAddRemoteButton;
    check(
      Boolean(addRemoteButton) && addRemoteButton.hidden === false &&
        getComputedStyle(addRemoteButton).display !== "none",
      "the Add remote action is offered when there is no upstream",
    );
    check(addRemoteButton.textContent === "Add remote", "the Add remote action label");
    check(addRemoteButton.disabled === false, "the Add remote action is enabled when idle");
    const addRemoteStripRect = rectOf(git.syncStrip);
    const addRemoteRect = rectOf(addRemoteButton);
    const noUpstreamLabelRect = rectOf(git.syncStripLabel);
    check(
      addRemoteStripRect.right - addRemoteRect.right <= 8 &&
        addRemoteRect.left >= noUpstreamLabelRect.right - 1,
      "the Add remote action sits flush at the far right, past the No upstream label",
    );
    const addRemoteTopElement = document.elementFromPoint(
      addRemoteRect.left + addRemoteRect.width / 2,
      addRemoteRect.top + addRemoteRect.height / 2,
    );
    check(
      addRemoteButton.contains(addRemoteTopElement),
      "the Add remote action is clickable, not obscured",
    );
    addRemoteButton.click();
    await waitFor(
      () => Boolean(git.remotesDialog) && git.remotesDialog.open === true,
      "the Add remote action to open the remotes dialog",
    );
    git.remotesCloseButton.click();
    await waitFor(
      () => git.remotesDialog.open === false,
      "the remotes dialog to close",
    );
    await nextFrame();

    const emptyHistoryHeader = git.container.querySelector(
      '.git-section-header[data-section="history"]',
    );
    check(Boolean(emptyHistoryHeader), "a clean repository offers the History section");
    const emptyHistoryBadge = emptyHistoryHeader.querySelector(".git-section-count");
    check(
      Boolean(emptyHistoryBadge) && emptyHistoryBadge.hidden === true &&
        getComputedStyle(emptyHistoryBadge).display === "none",
      "the pre-load History header hides its count badge instead of showing 0",
    );
    check(
      git.collapsedBar.contains(emptyHistoryHeader) &&
        git.listLayer.querySelector('.git-section-header[data-section="history"]') === null,
      "the collapsed History header lives in the pinned bar, not the virtual list",
    );
    const cleanContainerRect = git.container.getBoundingClientRect();
    const cleanPaddingBottom = parseFloat(getComputedStyle(git.container).paddingBottom);
    check(
      Math.abs(
        emptyHistoryHeader.getBoundingClientRect().bottom -
          (cleanContainerRect.bottom - cleanPaddingBottom),
      ) <= 2,
      "the collapsed History header is pinned to the bottom of the sidebar",
    );
    check(
      git.listLayer.querySelectorAll(".git-commit-row").length === 0,
      "history starts collapsed",
    );
    emptyHistoryHeader.click();
    await waitFor(
      () => git.history.loaded && !git.history.loading,
      "the empty history to load",
    );
    // The virtual list renders on its own animation frame, which loaded CI
    // runners can delay past nextFrame's fallback timer; poll the DOM instead.
    await waitFor(
      () => {
        const badge = git.container.querySelector(
          '.git-section-header[data-section="history"] .git-section-count',
        );
        return Boolean(badge) && badge.hidden === false &&
          getComputedStyle(badge).display !== "none";
      },
      "the loaded History header shows its count badge",
    );
    await waitFor(
      () => [...git.listLayer.querySelectorAll(".git-sidebar-empty")].some(
        (element) => element.textContent === "No commits yet.",
      ),
      "an unborn repository explains that it has no commits",
    );
    git.container.querySelector('.git-section-header[data-section="history"]').click();
    await waitFor(
      () => git.listLayer.querySelectorAll(".git-commit-row").length === 0 &&
        git.listLayer.querySelectorAll(".git-sidebar-empty").length === 0,
      "collapsing History hides its rows",
    );
    await waitFor(
      () => branchIndicator.hidden === false,
      "bottom-bar branch indicator",
    );
    check(
      branchIndicator.textContent.includes(git.getBranchLabel()),
      "bottom bar shows the current branch",
    );
    check(
      branchIndicator.getAttribute("aria-label").includes("Switch branch"),
      "bottom-bar branch opens the branch switcher",
    );
    const branchDirty = branchIndicator.querySelector(
      ".bottomBar-git-branch-dirty",
    );
    check(Boolean(branchDirty), "bottom-bar dirty marker exists");
    check(
      branchDirty.hidden === true,
      "clean branch shows no dirty marker",
    );
    const bottomBarRect = branchIndicator.getBoundingClientRect();
    const bottomBarTopElement = document.elementFromPoint(
      bottomBarRect.left + bottomBarRect.width / 2,
      bottomBarRect.top + bottomBarRect.height / 2,
    );
    check(
      branchIndicator.contains(bottomBarTopElement),
      "bottom-bar Git stays clickable above the sidebar",
    );
    editor.sidebarManager.closeMenu("git");
    branchIndicator.click();
    await waitFor(
      () => editor.quickPanel.isOpen("git-branch-picker"),
      "bottom-bar Git to open the branch picker",
    );
    check(!git.isOpen, "bottom-bar Git does not open Source Control");
    await waitFor(
      () => editor.quickPanel.session?.items
        .some((item) => item.label === git.getBranchLabel()),
      "bottom-bar branch picker items",
    );
    check(
      editor.quickPanel.session.items[0]?.label === "Create new branch",
      "bottom-bar branch picker starts with Create new branch",
    );
    editor.quickPanel.close();
    editor.sidebarManager.openMenu("git");
    await waitFor(() => git.isOpen, "Source Control to reopen for the fixture");
    check(git.stateRefresh.hidden === false, "clean state offers refresh");
    return { mode: "clean", branch: git.getBranchLabel() };
  }

  await waitFor(
    () => git.getViewState().mode === "clean",
    "clean state before repository fixture",
  );

  // The sync strip stays pinned directly under the header in the clean state,
  // above the centered clean-state panel — it must not float down mid-panel.
  await waitFor(() => git.syncStrip.hidden === false, "sync strip visible in the clean state");
  await nextFrame();
  const cleanHeaderRect = rectOf(git.container.querySelector(".git-sidebar-header"));
  const cleanStripRect = rectOf(git.syncStrip);
  const cleanStateRect = rectOf(git.stateElement);
  check(
    Math.abs(cleanStripRect.top - cleanHeaderRect.bottom) <= 2,
    `the sync strip is pinned under the header: strip.top=${cleanStripRect.top} header.bottom=${cleanHeaderRect.bottom}`,
  );
  check(
    cleanStripRect.bottom <= cleanStateRect.top + 1,
    "the sync strip stays above the clean-state panel",
  );

  // State C: changes.
  const fileName = "source-control-long-file-name-for-sidebar-layout-verification.js";
  const fileLines = Array.from({ length: 120 }, (_, index) =>
    `const line${index} = ${index};`);
  const created = await editor.fileExplorer.fileOperations.createFile(
    workspace,
    fileName,
    `${fileLines.join("\n")}\n`,
    true,
  );
  check(created?.success === true, "fixture file is created");
  const secondFileName = "source-control-stage-all-second-file.txt";
  const createdSecond = await editor.fileExplorer.fileOperations.createFile(
    workspace,
    secondFileName,
    "second staged change\n",
    true,
  );
  check(createdSecond?.success === true, "second fixture file is created");
  await git.refresh({ reason: "manual" });
  await waitFor(
    () => git.getViewState().mode === "changes" &&
      git.getViewState().changes.length === 2,
    "both fixture changes to be listed",
  );
  await nextFrame();
  check(
    git.getViewState().changes.length === 2,
    `both fixture changes are listed: ${JSON.stringify(git.getViewState().changes.map((entry) => entry.path))}`,
  );
  check(git.commitBoxElement.hidden === false, "commit form is visible with changes");
  check(git.listElement.hidden === false, "change list is visible with changes");
  check(git.stateElement.hidden === true, "empty state is hidden with changes");
  const changesTopHeaderRect = rectOf(git.container.querySelector(".git-sidebar-header"));
  const changesTopStripRect = rectOf(git.syncStrip);
  check(
    Math.abs(changesTopStripRect.top - changesTopHeaderRect.bottom) <= 2,
    "the sync strip stays pinned under the header with changes too",
  );

  // Discard: cancel path, single untracked file, then a mixed multi-selection.
  const scratchName = "source-control-discard-scratch.txt";
  const baseName = "source-control-base.txt";
  const createdScratch = await editor.fileExplorer.fileOperations.createFile(
    workspace,
    scratchName,
    "scratch\n",
    true,
  );
  check(createdScratch?.success === true, "discard scratch file is created");
  const modifiedBase = await editor.fileExplorer.fileOperations.createFile(
    workspace,
    baseName,
    "locally modified\n",
    true,
  );
  check(modifiedBase?.success === true, "base file is modified locally");
  await git.refresh({ reason: "manual" });
  await waitFor(
    () => git.getViewState().changes.length === 4,
    "four changes before discard",
  );
  const changeRow = (path) => [...git.listLayer.querySelectorAll(".git-file-row")]
    .find((row) => row.dataset.path === path);
  const scratchEntry = () => git.getSections().changes
    .find((entry) => entry.path === scratchName);

  const cancelledDiscard = git.requestDiscard([{ entry: scratchEntry(), staged: false }]);
  await waitFor(() => git.operationDialog?.open === true, "discard confirmation to open");
  check(
    git.operationDialogMessage.textContent ===
      "This untracked file will be permanently deleted.",
    "untracked discard warns about permanent deletion",
  );
  const discardDialogRect = git.operationDialog.getBoundingClientRect();
  check(
    discardDialogRect.width >= 300 && discardDialogRect.height >= 120 &&
      discardDialogRect.top >= 0 && discardDialogRect.left >= 0,
    `discard dialog is visible: ${JSON.stringify(discardDialogRect)}`,
  );
  git.operationDialogCancelButton.click();
  check(await cancelledDiscard === false, "cancelling discards nothing");
  await waitFor(
    () => git.getViewState().changes.length === 4,
    "cancel keeps all changes",
  );

  const singleDiscard = git.requestDiscard([{ entry: scratchEntry(), staged: false }]);
  await waitFor(() => git.operationDialog?.open === true, "discard confirmation to reopen");
  git.operationDialogConfirmButton.click();
  check(await singleDiscard === true, "single untracked discard succeeds");
  await waitFor(
    () => git.getViewState().changes.length === 3,
    "the discarded scratch file disappears",
  );
  check(
    (await editor.fileExplorer.fileOperations.pathExists(
      `${workspace}/${scratchName}`,
    )) === false,
    "the untracked file is deleted from disk",
  );

  const recreatedScratch = await editor.fileExplorer.fileOperations.createFile(
    workspace,
    scratchName,
    "scratch again\n",
    true,
  );
  check(recreatedScratch?.success === true, "scratch file is recreated");
  await git.refresh({ reason: "manual" });
  await waitFor(
    () => git.getViewState().changes.length === 4,
    "four changes again",
  );
  await waitFor(() => Boolean(changeRow(scratchName)), "scratch row to render");
  changeRow(scratchName).dispatchEvent(
    new MouseEvent("click", { bubbles: true, ctrlKey: true }),
  );
  await nextFrame();
  await waitFor(() => Boolean(changeRow(baseName)), "base row to render");
  changeRow(baseName).dispatchEvent(
    new MouseEvent("click", { bubbles: true, ctrlKey: true }),
  );
  await nextFrame();
  check(git.selectedEntries.size === 2, "modifier clicks select two rows");
  await waitFor(
    () => changeRow(scratchName)?.classList.contains("is-selected") &&
      changeRow(baseName)?.classList.contains("is-selected"),
    "selected rows are highlighted",
  );
  // requestDiscard bails out while a refresh or mutation is in flight, so settle
  // to idle first; otherwise the confirmation dialog never opens.
  await waitForIdle();
  const multiDiscard = git.requestDiscard(git.getSelectedTargets());
  await waitFor(() => git.operationDialog?.open === true, "multi discard confirmation");
  check(
    git.operationDialogTitle.textContent === "Discard 2 Changes",
    "multi discard names the count",
  );
  check(
    git.operationDialogMessage.textContent ===
      "Tracked changes will be reverted and untracked files will be permanently deleted.",
    "mixed discard explains both effects",
  );
  check(
    git.operationDialogFiles.children.length === 2,
    "both affected files are listed",
  );
  git.operationDialogConfirmButton.click();
  check(await multiDiscard === true, "multi-selection discard succeeds");
  await waitFor(
    () => git.getViewState().changes.length === 2,
    "only the two fixture files remain",
  );
  check(git.selectedEntries.size === 0, "the selection clears after discard");
  check(
    (await editor.fileExplorer.fileOperations.pathExists(
      `${workspace}/${scratchName}`,
    )) === false,
    "the recreated scratch file is deleted from disk",
  );
  const restoredBase = await editor.api.git.getFileVersions(
    `${workspace}/${baseName}`,
    {},
  );
  check(
    restoredBase?.success === true &&
      restoredBase.oldContent === restoredBase.newContent,
    "the tracked file is restored to its committed content",
  );
  await nextFrame();
  check(
    !document.querySelector(".git-sidebar-summary") &&
      !document.querySelector(".git-sidebar-repo-name"),
    "top branch and repository summary are removed",
  );
  check(git.commitInput.placeholder === "Commit message...", "commit placeholder");
  check(
    git.commitInput.tagName === "TEXTAREA" && git.commitInput.rows === 1,
    "commit message uses a compact multiline field",
  );
  check(
    git.commitInput.parentElement === git.commitBoxElement &&
      git.commitBoxElement.children[1]?.className.includes("git-composer-footer"),
    "the message input sits alone above the footer",
  );
  const singleLineHeight = git.commitInput.getBoundingClientRect().height;
  check(
    singleLineHeight > 0 &&
      singleLineHeight <= 34 &&
      getComputedStyle(git.commitInput).borderTopWidth === "1px" &&
      getComputedStyle(git.commitInput).resize === "none",
    "the commit message starts at one line",
  );
  git.commitInput.value = "line one\nline two\nline three";
  git.commitInput.dispatchEvent(new Event("input", { bubbles: true }));
  await nextFrame();
  const multiLineHeight = git.commitInput.getBoundingClientRect().height;
  check(
    multiLineHeight >= singleLineHeight + 20,
    "the commit message grows with its lines",
  );
  git.commitInput.value = Array.from(
    { length: 20 },
    (_, index) => `line ${index + 1}`,
  ).join("\n");
  git.commitInput.dispatchEvent(new Event("input", { bubbles: true }));
  await nextFrame();
  const cappedHeight = git.commitInput.getBoundingClientRect().height;
  check(
    cappedHeight > multiLineHeight &&
      cappedHeight <= 161 &&
      getComputedStyle(git.commitInput).overflowY === "auto",
    "the commit message caps its growth and scrolls",
  );
  git.commitInput.value = "";
  git.commitInput.dispatchEvent(new Event("input", { bubbles: true }));
  await nextFrame();
  check(
    Math.abs(git.commitInput.getBoundingClientRect().height - singleLineHeight) <= 1,
    "the commit message shrinks when cleared",
  );
  check(git.commitButton.disabled === true, "commit is disabled before staging");
  check(
    git.commitStatus.getBoundingClientRect().width <= 1,
    "commit status text takes no visible space",
  );
  const composerFooter = git.commitBoxElement.children[1];
  check(
    composerFooter.firstElementChild === git.branchButton &&
      composerFooter.lastElementChild === git.commitButton,
    "branch selector sits left and Commit sits right below the input",
  );
  const composerRight = git.commitBoxElement.getBoundingClientRect().right;
  check(
    Math.abs(
      composerRight - git.commitInput.getBoundingClientRect().right - 8,
    ) <= 1 &&
      Math.abs(
        composerRight - git.commitButton.getBoundingClientRect().right - 8,
      ) <= 1,
    "input and Commit keep a right inset",
  );
  check(
    !git.commitBoxElement.querySelector(".fi-rr-settings-sliders") &&
      !document.querySelector(".git-branch-menu"),
    "the settings button and custom branch menu are removed",
  );
  check(
    !git.commitBoxElement.querySelector(".fi-rr-pencil"),
    "composer has no pencil icon",
  );
  check(
    git.branchButton.textContent.includes("main") &&
      Boolean(git.branchButton.querySelector(".git-branch-button-arrow")),
    "branch selector shows the current branch and a dropdown arrow",
  );
  const commitLabel = git.commitButton.querySelector(
    ".git-composer-commit-label",
  );
  check(
    git.commitButton.title === "Commit changes" &&
      git.commitButton.getAttribute("aria-label") === "Commit changes" &&
      commitLabel?.textContent === "Commit" &&
      git.commitButton.lastElementChild === commitLabel &&
      git.commitButton.firstElementChild?.className.includes("fi-rr-check"),
    "Commit shows its label right of the check icon",
  );
  check(
    !document.querySelector(".git-composer-hint"),
    "the commit hint is removed",
  );
  const themeBeforeComposer = editor.themeManager.getResolvedTheme();
  editor.themeManager.applyTheme("light");
  await nextFrame();
  const composerThemeProbe = document.createElement("span");
  composerThemeProbe.style.position = "absolute";
  composerThemeProbe.style.visibility = "hidden";
  document.body.appendChild(composerThemeProbe);
  try {
    composerThemeProbe.style.color = getComputedStyle(document.documentElement)
      .getPropertyValue("--bg-secondary")
      .trim();
    check(
      getComputedStyle(git.commitInput).backgroundColor ===
        getComputedStyle(composerThemeProbe).color,
      "commit composer follows the active theme",
    );
  } finally {
    composerThemeProbe.remove();
    editor.themeManager.applyTheme(themeBeforeComposer);
    await nextFrame();
  }
  const branchIndicatorWithChanges = document.querySelector(".bottomBar-git-branch");
  const branchDirtyWithChanges = branchIndicatorWithChanges.querySelector(
    ".bottomBar-git-branch-dirty",
  );
  await waitFor(
    () => branchDirtyWithChanges.hidden === false,
    "dirty branch marker with changes",
  );
  check(
    branchIndicatorWithChanges.dataset.dirty === "true",
    "changed repository marks the branch as dirty",
  );
  check(
    branchIndicatorWithChanges.title.includes("Uncommitted changes"),
    "dirty branch tooltip explains the changes",
  );
  const findChangeRow = () => git.listLayer.querySelector(
    `.git-file-row[data-path="${fileName}"]`,
  );
  await waitFor(() => Boolean(findChangeRow()), "the untracked file row to render");
  let row = findChangeRow();
  check(Boolean(row), "untracked file row is visible");
  check(
    row.querySelector(".git-status-badge").textContent === "U",
    "untracked status letter is displayed",
  );
  check(
    getComputedStyle(row.querySelector(".git-file-actions")).marginRight === "2px",
    "stage action keeps a small inset from the row edge",
  );
  check(
    [...git.listLayer.querySelectorAll(".git-section-title")]
      .some((element) => element.textContent === "Changes"),
    "Changes section is visible",
  );
  git.listLayer.querySelector('.git-section-header[data-section="changes"]').click();
  await waitFor(
    () => sectionTitles(git.listLayer).length === 0,
    "collapsing Changes removes it from the expanded list",
  );
  check(
    sectionTitles(git.collapsedBar).join(",") === "Changes,History",
    "collapsed Changes pins above the collapsed History header",
  );
  const collapsedChanges = git.collapsedBar.querySelector(
    '.git-section-header[data-section="changes"]',
  );
  check(
    collapsedChanges.getAttribute("aria-expanded") === "false",
    "the pinned Changes header announces its collapsed state",
  );
  const changesBarRect = git.collapsedBar.getBoundingClientRect();
  const changesComposerRect = git.commitBoxElement.getBoundingClientRect();
  check(
    changesBarRect.bottom <= changesComposerRect.top + 1 &&
      changesComposerRect.top - changesBarRect.bottom <= 8,
    "the collapsed Changes and History headers sit just above the commit input",
  );
  git.collapsedBar.querySelector('.git-section-header[data-section="history"]').click();
  await waitFor(() => !git.history.loading, "History to expand while Changes stays collapsed");
  await waitFor(
    () => sectionTitles(git.listLayer).join(",") === "Changes,History" &&
      sectionTitles(git.collapsedBar).length === 0,
    "opening History lifts the collapsed Changes header above it, still collapsed, and empties the pinned bar",
  );
  const risenChanges = git.listLayer.querySelector(
    '.git-section-header[data-section="changes"]',
  );
  const openedHistory = git.listLayer.querySelector(
    '.git-section-header[data-section="history"]',
  );
  check(
    risenChanges.getAttribute("aria-expanded") === "false" &&
      openedHistory.getAttribute("aria-expanded") === "true",
    "the risen Changes header stays collapsed while History is expanded",
  );
  check(
    risenChanges.getBoundingClientRect().bottom <=
      openedHistory.getBoundingClientRect().top + 1,
    "the collapsed Changes header sits above the expanded History section",
  );
  openedHistory.click();
  await waitFor(
    () => sectionTitles(git.listLayer).length === 0 &&
      sectionTitles(git.collapsedBar).join(",") === "Changes,History",
    "collapsing History returns it to the pinned bar below Changes",
  );
  git.collapsedBar.querySelector('.git-section-header[data-section="changes"]').click();
  await waitFor(
    () => sectionTitles(git.listLayer).join(",") === "Changes" &&
      sectionTitles(git.collapsedBar).join(",") === "History",
    "expanding Changes lifts it back to the top of the list",
  );

  // Keyboard activation: Enter on a pinned header must expand it even when the
  // editor is selected (the global keybinding router used to swallow it).
  editor.setSelected(true);
  const keyboardHistoryHeader = git.collapsedBar.querySelector(
    '.git-section-header[data-section="history"]',
  );
  keyboardHistoryHeader.focus();
  keyboardHistoryHeader.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true,
  }));
  await waitFor(
    () => git.collapsed.history === false && !git.history.loading,
    "Enter to expand the pinned History header while the editor is selected",
  );
  await waitFor(
    () => sectionTitles(git.listLayer).join(",") === "Changes,History" &&
      sectionTitles(git.collapsedBar).length === 0,
    "Enter expands History and lifts the collapsed Changes header above it",
  );
  git.listLayer.querySelector('.git-section-header[data-section="history"]').click();
  await nextFrame();
  editor.setSelected(false);

  // Rise animation: opening a section fades and slides the risen headers into
  // the top list. Collapse Changes first so opening History lifts BOTH Changes
  // and History out of the pinned bar. Force motion on so the check is
  // deterministic regardless of the host OS "reduce motion" setting.
  git.listLayer.querySelector('.git-section-header[data-section="changes"]').click();
  await nextFrame();
  check(
    sectionTitles(git.collapsedBar).join(",") === "Changes,History",
    "both headers start pinned before the rise animation check",
  );
  const originalMatchMedia = window.matchMedia;
  const originalAnimate = Element.prototype.animate;
  observedEntranceKeyframes = new WeakMap();
  Element.prototype.animate = function observeEntranceAnimation(keyframes, options) {
    observedEntranceKeyframes.set(this, keyframes);
    return originalAnimate.call(this, keyframes, options);
  };
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() { return false; },
  });
  try {
    git.collapsedBar.querySelector('.git-section-header[data-section="history"]').click();
    await waitFor(
      () => Boolean(git.listLayer.querySelector('.git-section-header[data-section="changes"]')),
      "the risen Changes header is rendered after opening History",
    );
    const animatedChanges = git.listLayer.querySelector(
      '.git-section-header[data-section="changes"]',
    );
    const riseKeyframes = await waitForEntranceKeyframes(
      () => animatedChanges,
      "the risen Changes header to play its entrance animation",
    );
    check(
      Array.isArray(riseKeyframes) && riseKeyframes.length >= 2 &&
        riseKeyframes.some((frame) => Number(frame.opacity) === 0),
      "the risen header entrance animates opacity from transparent",
    );

    // History commit items animate in once the async load renders them.
    await waitFor(() => !git.history.loading, "History commits to load");
    let commitKeyframes;
    try {
      commitKeyframes = await waitForEntranceKeyframes(
        () => git.listLayer.querySelector(".git-commit-row"),
        "a History commit item to play its entrance animation",
      );
    } catch (error) {
      throw Error(`${error.message} (loaded=${git.history.loaded}, loading=${git.history.loading}, commits=${git.history.commits.length}, rows=${git.listLayer.querySelectorAll(".git-commit-row").length}, pending=${git.pendingItemSection})`);
    }
    check(
      Array.isArray(commitKeyframes) && commitKeyframes.length >= 2 &&
        commitKeyframes.some((frame) => Number(frame.opacity) === 0),
      "the commit item entrance animates opacity from transparent",
    );
    await waitFor(
      () => animatedChanges.getAnimations().length === 0 &&
        ![...git.listLayer.querySelectorAll(".git-commit-row")]
          .some((row) => row.getAnimations().length > 0),
      "the header and commit item animations to finish",
      1500,
    );
    // Collapse History: both Changes and History descend from the top list
    // into the pinned bar, sliding down from above as they fade in. The bar
    // renders synchronously, so the slide-down is already running at click
    // time; poll for it directly rather than waiting a frame.
    git.listLayer.querySelector('.git-section-header[data-section="history"]').click();
    const descendedHistory = git.collapsedBar.querySelector(
      '.git-section-header[data-section="history"]',
    );
    check(Boolean(descendedHistory), "the descended History header is pinned after collapsing History");
    const descentKeyframes = await waitForEntranceKeyframes(
      () => descendedHistory,
      "the descended History header to play its slide-down animation",
    );
    check(
      Array.isArray(descentKeyframes) && descentKeyframes.length >= 2 &&
        descentKeyframes.some((frame) => Number(frame.opacity) === 0),
      "the descended header entrance animates opacity from transparent",
    );
    await waitFor(
      () => descendedHistory.getAnimations().length === 0,
      "the descent animation to finish",
      1000,
    );
    check(
      sectionTitles(git.collapsedBar).join(",") === "Changes,History",
      "collapsing History after the animation returns both headers to the pinned bar",
    );

    // Expanding Changes animates its file rows in.
    git.collapsedBar.querySelector('.git-section-header[data-section="changes"]').click();
    await nextFrame();
    const fileKeyframes = await waitForEntranceKeyframes(
      () => git.listLayer.querySelector('.git-file-row[data-section="changes"]'),
      "a Changes file item to play its entrance animation",
    );
    check(
      Array.isArray(fileKeyframes) && fileKeyframes.length >= 2 &&
        fileKeyframes.some((frame) => Number(frame.opacity) === 0),
      "the file item entrance animates opacity from transparent",
    );
    await waitFor(
      () => ![...git.listLayer.querySelectorAll('.git-file-row[data-section="changes"]')]
        .some((row) => row.getAnimations().length > 0),
      "the file item animations to finish",
      1000,
    );
    check(
      sectionTitles(git.listLayer).join(",") === "Changes" &&
        sectionTitles(git.collapsedBar).join(",") === "History",
      "the accordion returns to Changes expanded with History pinned",
    );
  } finally {
    Element.prototype.animate = originalAnimate;
    observedEntranceKeyframes = null;
    window.matchMedia = originalMatchMedia;
  }

  // Branch selector: QuickPanel picker with create first and sorted branches.
  check(
    (await editor.api.git.createBranch("zeta"))?.success === true,
    "fixture branch zeta is created",
  );
  check(
    (await editor.api.git.createBranch("alpha"))?.success === true,
    "fixture branch alpha is created",
  );
  const backToMain = await editor.api.git.switchBranch("main");
  check(
    backToMain?.success === true,
    `fixture returns to main: ${JSON.stringify(backToMain)}`,
  );
  await refreshUntil(() => git.getBranchLabel() === "main", "main branch fixture");
  await openBranchPicker();
  const pickerItems = editor.quickPanel.session.items;
  check(
    pickerItems[0]?.label === "Create new branch",
    "Create new branch is the first picker item",
  );
  check(
    pickerItems.slice(1).map((item) => item.label).join(",") ===
      "alpha,main,zeta",
    "branches are listed alphabetically after the create item",
  );
  check(
    pickerItems[1]?.separatorBefore === true,
    "a separator follows the create item",
  );
  check(
    pickerItems.find((item) => item.label === "main")?.checked === true &&
      editor.quickPanel.session.options.selectedId === "branch:main",
    "current branch is selected in the picker",
  );
  check(
    Boolean(document.querySelector(".quick-panel-separator")),
    "the create item is separated from the branches",
  );
  const pickerRows = [...document.querySelectorAll(".quick-panel-item")];
  check(
    [...document.querySelectorAll(".quick-panel-item-label")]
      .map((element) => element.textContent)
      .join(",") === "Create new branch,alpha,main,zeta",
    "every branch row is rendered",
  );
  check(
    document.querySelector(".quick-panel-list").style.height === "150px",
    "the branch picker sizes its list to all entries",
  );
  const alphaRow = pickerRows.find((row) =>
    row.querySelector(".quick-panel-item-label")?.textContent === "alpha");
  check(
    getComputedStyle(alphaRow.querySelector("i")).color ===
      getComputedStyle(alphaRow.querySelector(".quick-panel-item-label")).color,
    "branch picker icons match their text color",
  );
  const createRow = pickerRows.find((row) =>
    row.querySelector(".quick-panel-item-label")?.textContent === "Create new branch");
  const pickerInputRect = document.querySelector(".quick-panel-input")
    .getBoundingClientRect();
  const separatorRect = document.querySelector(".quick-panel-separator")
    .getBoundingClientRect();
  const createRect = createRow.getBoundingClientRect();
  check(
    Math.abs(
      (createRect.top + createRect.bottom) / 2 -
        (pickerInputRect.bottom + (separatorRect.top + separatorRect.bottom) / 2) / 2,
    ) <= 1.5,
    "Create new branch is centered between the input and the separator",
  );
  const mainRow = pickerRows.find((row) =>
    row.querySelector(".quick-panel-item-label")?.textContent === "main");
  const branchCheck = mainRow?.querySelector(".quick-panel-item-checkmark");
  check(Boolean(branchCheck), "current branch shows a checkmark");
  check(
    branchCheck.getBoundingClientRect().right >=
      mainRow.getBoundingClientRect().right - 9,
    "branch checkmark sits at the far right of its row",
  );
  const alphaItem = pickerItems.find((item) => item.label === "alpha");
  editor.quickPanel.accept(alphaItem);
  await waitForBranch("alpha", "branch switch from picker");
  await nextFrame();
  check(
    !editor.quickPanel.isOpen("git-branch-picker"),
    "branch picker closes after switching",
  );
  await openBranchPicker();
  const createItem = editor.quickPanel.session.items.find(
    (item) => item.id === "create",
  );
  const pickerPanelHeight = document.querySelector(".quick-panel")
    .getBoundingClientRect().height;
  editor.quickPanel.accept(createItem);
  await waitFor(
    () => editor.quickPanel.isOpen("git-new-branch"),
    "new branch prompt",
  );
  await nextFrame();
  check(
    editor.quickPanel.title.textContent === "New Branch",
    "new branch prompt is titled",
  );
  check(
    getComputedStyle(document.querySelector(".quick-panel-list")).display === "none",
    "the new branch prompt hides the result list",
  );
  check(
    document.querySelector(".quick-panel").getBoundingClientRect().height <
      pickerPanelHeight,
    "the new branch prompt shrinks to its input",
  );
  editor.quickPanel.input.value = "feature/test";
  editor.quickPanel.accept("feature/test");
  await waitForBranch(
    "feature/test",
    "new branch to be created and checked out",
  );
  await nextFrame();
  check(
    git.branchButton.textContent.includes("feature/test"),
    "branch selector follows the created branch",
  );
  check(
    !editor.quickPanel.isOpen("git-new-branch"),
    "new branch prompt closes after creation",
  );
  await openBranchPicker();
  const mainItem = editor.quickPanel.session.items.find(
    (item) => item.label === "main",
  );
  editor.quickPanel.accept(mainItem);
  await waitForBranch("main", "switch back to main");
  await nextFrame();
  check(
    !editor.quickPanel.isOpen("git-branch-picker"),
    "branch picker closes after switching back",
  );
  check(
    git.getViewState().changes.length === 2,
    "branch switches preserve the working changes",
  );
  await waitFor(
    () => Boolean(findChangeRow()),
    "the change row to render after branch switching",
  );
  row = findChangeRow();
  check(Boolean(row), "change row is visible after branch switching");

  // Long branch lists remain fully scrollable inside the panel.
  const extraBranches = Array.from(
    { length: 14 },
    (_, index) => `scroll-${String(index + 1).padStart(2, "0")}`,
  );
  for (const name of extraBranches) {
    check(
      (await editor.api.git.createBranch(name))?.success === true,
      `scroll fixture branch ${name} is created`,
    );
  }
  check(
    (await editor.api.git.switchBranch("main"))?.success === true,
    "scroll fixture returns to main",
  );
  await git.refresh({ reason: "manual" });
  await waitForIdle();
  await waitFor(
    () => !git.branchButton.disabled,
    "branch selector ready for the long list",
  );
  git.branchButton.click();
  await waitFor(
    () => editor.quickPanel.isOpen("git-branch-picker"),
    "long branch picker to open",
  );
  await nextFrame();
  const longList = document.querySelector(".quick-panel-list");
  const longPanel = document.querySelector(".quick-panel");
  const longScroller = editor.quickPanel.resultsScroller;
  check(
    longScroller.totalVirtualHeight > longList.clientHeight,
    "long branch picker is scrollable",
  );
  check(
    longList.getBoundingClientRect().bottom <=
      longPanel.getBoundingClientRect().bottom + 1,
    "long branch list is not clipped by the panel",
  );
  longScroller.setScrollY(longScroller.getMaxScrollY());
  await waitFor(
    () => [...document.querySelectorAll(".quick-panel-item-label")]
      .some((element) => element.textContent === "zeta"),
    "the last branch is reachable by scrolling",
  );
  const zetaRow = [...document.querySelectorAll(".quick-panel-item")]
    .find((element) =>
      element.querySelector(".quick-panel-item-label")?.textContent === "zeta");
  const zetaRect = zetaRow?.getBoundingClientRect();
  const longListRect = longList.getBoundingClientRect();
  check(
    Boolean(zetaRect) &&
      zetaRect.top >= longListRect.top - 1 &&
      zetaRect.bottom <= longListRect.bottom + 1,
    "the last branch row is fully visible after scrolling",
  );
  editor.quickPanel.close();
  await nextFrame();
  await waitFor(
    () => Boolean(findChangeRow()),
    "the change row to render after the long branch list",
  );
  row = findChangeRow();
  check(Boolean(row), "change row is visible after the long branch list");

  // Responsive widths.
  const sidebar = document.querySelector(".sidebar-left");
  const sidebarRect = sidebar.getBoundingClientRect();
  const changesSection = git.listLayer.querySelector(
    '.git-section-header[data-section="changes"]',
  );
  check(
    Math.abs(changesSection.getBoundingClientRect().right - sidebarRect.right) <= 1,
    "Changes header reaches the sidebar's right edge",
  );
  check(
    Math.abs(row.getBoundingClientRect().right - sidebarRect.right) <= 1,
    "change rows reach the sidebar's right edge",
  );
  const originalWidth = sidebar.style.width;
  sidebar.style.width = "190px";
  await nextFrame();
  check(
    git.container.scrollWidth <= git.container.clientWidth + 1,
    "narrow sidebar has no horizontal overflow",
  );
  row = findChangeRow();
  check(
    Boolean(row) &&
      getComputedStyle(row.querySelector(".git-file-name")).textOverflow === "ellipsis",
    "long file names use ellipsis",
  );
  sidebar.style.width = "320px";
  await nextFrame();
  check(
    git.container.scrollWidth <= git.container.clientWidth + 1,
    "wide sidebar has no horizontal overflow",
  );
  sidebar.style.width = originalWidth;
  await nextFrame();

  // Stage every change with the Changes header action, then commit through real Git operations.
  const stageAllButton = git.listLayer.querySelector(
    '.git-section-header[data-section="changes"] .git-section-action:not(.git-section-discard)',
  );
  check(Boolean(stageAllButton), "Changes header offers Stage All");
  check(
    stageAllButton.getAttribute("aria-label") === "Stage all changes",
    "Stage All is announced to assistive technology",
  );
  check(
    getComputedStyle(stageAllButton).cursor === "pointer",
    "Stage All shows a pointer cursor",
  );
  const stageAllRect = stageAllButton.getBoundingClientRect();
  const changesHeaderRect = changesSection.getBoundingClientRect();
  check(
    stageAllRect.width >= 16 &&
      stageAllRect.height >= 16 &&
      stageAllRect.right <= changesHeaderRect.right,
    "Stage All stays inside the Changes header",
  );
  const listRect = git.listViewport.getBoundingClientRect();
  const stageInset = listRect.right - stageAllRect.right;
  const rowInset = listRect.right -
    row.querySelector(".git-file-action").getBoundingClientRect().right;
  check(
    stageInset >= 4 && stageInset <= 12,
    "Stage All keeps a small inset from the list edge",
  );
  check(
    Math.abs(stageInset - rowInset) <= 1,
    "Stage All and row stage actions align at the right edge",
  );
  const stageIconRect = stageAllButton.querySelector("i").getBoundingClientRect();
  const rowIconRect = row.querySelector(".git-file-action i").getBoundingClientRect();
  check(
    Math.abs(
      (stageIconRect.left + stageIconRect.right) / 2 -
        (rowIconRect.left + rowIconRect.right) / 2,
    ) <= 0.5,
    "Stage All and row stage icons share a vertical axis",
  );
  await triggerSectionAction("changes", "Stage All to stage every change", () => {
    const state = git.getViewState();
    return state.mode === "changes" &&
      state.staged.length === 2 &&
      state.changes.length === 0;
  });
  await nextFrame();
  check(
    git.commitStatus.textContent === "Staged 2 changes",
    "Stage All reports how many changes were staged",
  );
  await waitFor(
    () => [...git.container.querySelectorAll(".git-section-title")]
      .map((element) => element.textContent)
      .join(",") === "Staged Changes,History",
    "empty change sections are not rendered, expanded Staged stacks above the pinned History",
  );
  const pinnedHistory = git.collapsedBar.querySelector(
    '.git-section-header[data-section="history"]',
  );
  const commitBoxRect = git.commitBoxElement.getBoundingClientRect();
  check(
    Boolean(pinnedHistory) &&
      pinnedHistory.getBoundingClientRect().bottom <= commitBoxRect.top + 1 &&
      commitBoxRect.top - pinnedHistory.getBoundingClientRect().bottom <= 8,
    "the collapsed History header is pinned just above the commit input",
  );
  git.listLayer.querySelector('.git-section-header[data-section="staged"]').click();
  await waitFor(
    () => sectionTitles(git.listLayer).length === 0 &&
      sectionTitles(git.collapsedBar).join(",") === "Staged Changes,History",
    "collapsing Staged pins its header above History and empties the expanded list",
  );
  const collapsedStaged = git.collapsedBar.querySelector(
    '.git-section-header[data-section="staged"]',
  );
  collapsedStaged.click();
  await waitFor(
    () => sectionTitles(git.listLayer).join(",") === "Staged Changes" &&
      sectionTitles(git.collapsedBar).join(",") === "History",
    "clicking a pinned Staged header expands it back to the top",
  );
  const unstageAllButton = git.listLayer.querySelector(
    '.git-section-header[data-section="staged"] .git-section-action:not(.git-section-discard)',
  );
  check(Boolean(unstageAllButton), "Staged header offers Unstage All");
  check(
    unstageAllButton.getAttribute("aria-label") === "Unstage all changes" &&
      unstageAllButton.querySelector("i")?.className.includes("fi-rr-minus"),
    "Unstage All is announced with a minus icon",
  );
  await triggerSectionAction("staged", "Unstage All to unstage every change", () => {
    const state = git.getViewState();
    return state.mode === "changes" &&
      state.staged.length === 0 &&
      state.changes.length === 2;
  });
  await nextFrame();
  check(
    git.commitStatus.textContent === "Unstaged 2 changes",
    "Unstage All reports how many changes were unstaged",
  );
  check(git.commitButton.disabled === true, "commit disables after unstaging everything");
  const restageAllButton = git.listLayer.querySelector(
    '.git-section-header[data-section="changes"] .git-section-action:not(.git-section-discard)',
  );
  check(Boolean(restageAllButton), "Changes header offers Stage All again");
  await triggerSectionAction("changes", "Stage All to restage every change", () => {
    const state = git.getViewState();
    return state.mode === "changes" &&
      state.staged.length === 2 &&
      state.changes.length === 0;
  });
  await nextFrame();
  check(
    git.commitStatus.textContent === "Staged 2 changes",
    "Stage All restores the staged changes",
  );
  check(git.commitButton.disabled === true, "commit stays disabled with an empty message");
  git.commitInput.value = "feat: source control redesign";
  git.commitInput.dispatchEvent(new Event("input", { bubbles: true }));
  check(git.commitButton.disabled === false, "commit enables with a staged change and message");
  git.commitButton.click();
  await waitFor(() => git.getViewState().mode === "clean", "clean state after commit");
  await nextFrame();
  check(git.commitBoxElement.hidden === true, "commit form hides after commit");
  check(
    git.listElement.hidden === false,
    "the list stays visible after commit so history is reachable",
  );
  check(git.stateTitleElement.textContent === "Working tree clean", "clean state after commit");
  await waitFor(
    () => branchDirtyWithChanges.hidden === true,
    "dirty branch marker to clear after commit",
  );
  check(
    branchIndicatorWithChanges.dataset.dirty === "false",
    "committed repository clears the dirty branch marker",
  );
  await waitFor(
    () => editor.notificationManager.getNotifications()
      .some((notification) => notification.title === "Commit created"),
    "commit result notification",
    3000,
  );

  // Commit history: real Git log, progressive pages, selection and details.
  const historyHeader = () => git.container.querySelector(
    '.git-section-header[data-section="history"]',
  );
  check(Boolean(historyHeader()), "History is offered after a commit");
  if (git.collapsed.history) historyHeader().click();
  await waitFor(
    () => git.history.loaded && !git.history.loading &&
      git.history.commits[0]?.subject === "feat: source control redesign",
    "the commit history to include the commit just created",
  );
  await waitFor(
    () => !git.history.loading && git.history.hasMore === false,
    "the scroller to reach the end of the history",
    20000,
  );
  await nextFrame();
  check(
    git.history.commits.length > 50,
    `history pages beyond the first batch: ${git.history.commits.length}`,
  );
  check(
    git.history.commits[git.history.commits.length - 1].subject ===
      "Seed Source Control fixture",
    "progressive loading reaches the oldest commit",
  );
  check(
    git.history.commits[0].subject === "feat: source control redesign",
    `the newest commit is the one just created: ${git.history.commits[0].subject}`,
  );
  check(
    /^[0-9a-f]{40}$/.test(git.history.commits[0].hash) &&
      git.history.commits[0].author === "NCE Test",
    "history rows carry real commit metadata",
  );
  const historyRows = () => [...git.listLayer.querySelectorAll(".git-commit-row")];
  await waitFor(() => historyRows().length > 0, "history rows are rendered");
  const firstRow = historyRows()[0];
  const sidebarRight = document.querySelector(".sidebar-left").getBoundingClientRect().right;
  const firstRowRect = firstRow.getBoundingClientRect();
  check(
    Math.abs(firstRowRect.height - 40) <= 1,
    `a commit row keeps its declared height: ${firstRowRect.height}`,
  );
  check(
    Math.abs(firstRowRect.right - sidebarRight) <= 1,
    "commit rows reach the sidebar's right edge",
  );
  check(
    firstRow.querySelector(".git-commit-subject").textContent ===
      "feat: source control redesign",
    "the commit subject is displayed",
  );
  check(
    firstRow.querySelector(".git-commit-meta").textContent.includes(
      git.history.commits[0].hash.slice(0, 7),
    ),
    "the commit meta line shows the short hash",
  );
  check(
    getComputedStyle(firstRow.querySelector(".git-commit-subject")).textOverflow ===
      "ellipsis",
    "long commit subjects use ellipsis",
  );
  check(
    firstRow.querySelector(".git-commit-ref")?.textContent === git.getBranchLabel(),
    "the current branch is badged on the newest commit",
  );
  firstRow.click();
  await waitFor(
    () => Boolean(git.listLayer.querySelector(".git-commit-detail")),
    "selecting a commit opens its details",
  );
  const detail = git.listLayer.querySelector(".git-commit-detail");
  check(
    [...detail.querySelectorAll(".git-commit-detail-label")]
      .map((element) => element.textContent)
      .join(",") === "Commit,Author,Date,Refs,Files",
    "commit details expose hash, author, date, refs and files",
  );
  check(
    detail.querySelector("code.git-commit-detail-value").textContent ===
      git.history.commits[0].hash,
    "the full commit hash is displayed",
  );
  const detailRect = detail.getBoundingClientRect();
  const historyViewport = git.listViewport.getBoundingClientRect();
  check(
    detailRect.left >= historyViewport.left - 1 &&
      detailRect.right <= historyViewport.right + 1 &&
      detailRect.height > 40,
    `commit details stay inside the list viewport: ${JSON.stringify({ detailRect, historyViewport })}`,
  );
  check(
    detail.querySelector(".git-commit-copy") !== null,
    "the commit hash offers a copy action",
  );

  // Commit detail: real changed files, per-file diff, navigation, comparison.
  const newestHash = git.history.commits[0].hash;
  await waitFor(
    () => git.commitDetail && !git.commitDetail.loading &&
      git.commitDetail.hash === newestHash,
    "the commit file list to load",
  );
  check(
    git.commitDetail.files.length > 0,
    `the newest commit lists its changed files: ${git.commitDetail.files.length}`,
  );
  await waitFor(
    () => {
      const detailElement = git.listLayer.querySelector(".git-commit-detail");
      return Boolean(detailElement) &&
        detailElement.querySelectorAll(".git-commit-file").length ===
          git.commitDetail.files.length;
    },
    "every changed file gets a row in the commit detail",
  );
  const detailNow = git.listLayer.querySelector(".git-commit-detail");
  const commitFileRows = [...detailNow.querySelectorAll(".git-commit-file")];
  check(
    commitFileRows.every((row) =>
      ["A", "M", "D", "R", "C"].includes(row.querySelector(".git-status-badge").textContent)),
    "commit file rows carry a change-type badge",
  );
  check(
    detailNow.scrollHeight <= detailNow.getBoundingClientRect().height + 1,
    `the commit detail content fits its declared height: ${detailNow.scrollHeight} vs ${detailNow.getBoundingClientRect().height}`,
  );
  commitFileRows[0].click();
  await waitFor(
    () => editor.tabManager.tabs.some((tab) =>
      tab.type === "git-diff" && tab.commitHash === newestHash),
    "a per-file commit diff tab to open",
  );
  const commitDiffTab = editor.tabManager.tabs.find((tab) =>
    tab.type === "git-diff" && tab.commitHash === newestHash);
  check(
    commitDiffTab.name.includes(newestHash.slice(0, 7)),
    `the commit diff tab is named after the commit: ${commitDiffTab.name}`,
  );
  check(
    commitDiffTab.textTab?.diffRows?.some((row) => row.type !== "unchanged") === true,
    "the commit diff tab shows real changed lines",
  );

  const navButton = (action) => git.listLayer.querySelector(
    `.git-commit-detail [data-action="${action}"]`,
  );
  await clickRendered(() => navButton("commit-older"), "the Older commit navigation to render");
  await waitFor(
    () => git.selectedCommit === git.history.commits[1].hash &&
      git.commitDetail && !git.commitDetail.loading,
    "Older navigation to select the previous commit",
  );
  await waitFor(
    () => git.listLayer.querySelector(".git-commit-detail") !== null,
    "navigating to another commit opens its detail",
  );
  await clickRendered(() => navButton("commit-newer"), "the Newer commit navigation to render");
  await waitFor(
    () => git.selectedCommit === newestHash &&
      git.commitDetail && !git.commitDetail.loading,
    "Newer navigation to return to the newest commit",
  );

  await clickRendered(() => navButton("commit-compare"), "the Compare commit navigation to render");
  check(
    git.compareBase === newestHash,
    "Compare arms a base commit for the comparison",
  );
  await clickRendered(() => historyRows()[1], "the second history row to render for comparison");
  await waitFor(
    () => git.compare && !git.compare.loading &&
      git.compare.target === git.history.commits[1].hash,
    "the two-commit comparison to load",
  );
  await waitFor(
    () => Boolean(git.listLayer.querySelector(".git-compare-detail")),
    "the comparison renders its own detail panel",
  );
  check(
    git.compare.files.length > 0,
    `the comparison lists changed files: ${git.compare.files.length}`,
  );
  await clickRendered(
    () => git.listLayer.querySelector(".git-compare-detail .git-commit-file"),
    "a comparison file row to render",
  );
  await waitFor(
    () => editor.tabManager.tabs.some((tab) =>
      tab.type === "git-diff" && tab.commitHash === git.history.commits[1].hash &&
      tab.baseHash === newestHash),
    "a comparison diff tab to open",
  );
  const compareDiffTab = editor.tabManager.tabs.find((tab) =>
    tab.type === "git-diff" && tab.commitHash === git.history.commits[1].hash &&
    tab.baseHash === newestHash);
  check(
    compareDiffTab.textTab?.diffRows?.some((row) => row.type === "removed") === true,
    "the comparison diff shows the lines removed since the base commit",
  );
  await clickRendered(
    () => git.listLayer.querySelector('.git-compare-detail [data-action="cancel-compare"]'),
    "the cancel-compare action to render",
  );
  await waitFor(
    () => git.compare === null && git.commitDetail && !git.commitDetail.loading,
    "cancelling the comparison to restore the commit detail",
  );
  await waitFor(
    () => git.listLayer.querySelector(".git-compare-detail") === null,
    "the comparison panel is removed after cancelling",
  );

  await clickRendered(
    () => git.listLayer.querySelector(".git-commit-row.is-selected"),
    "the selected commit row to render after cancelling comparison",
  );
  await waitFor(
    () => git.listLayer.querySelector(".git-commit-detail") === null,
    "clicking the selected commit closes its details",
  );
  for (const tab of [...editor.tabManager.tabs]) {
    if (tab.type === "git-diff" && tab.commitHash)
      await editor.tabManager.closeTab(tab);
  }
  await waitFor(
    () => !editor.tabManager.tabs.some((tab) => tab.type === "git-diff"),
    "commit diff tabs to close after the detail checks",
  );
  const historySidebar = document.querySelector(".sidebar-left");
  const historyOriginalWidth = historySidebar.style.width;
  historySidebar.style.width = "190px";
  await nextFrame();
  check(
    git.container.scrollWidth <= git.container.clientWidth + 1,
    "a narrow sidebar keeps history rows without horizontal overflow",
  );
  check(
    git.listLayer.querySelector(".git-commit-refs") === null ||
      getComputedStyle(git.listLayer.querySelector(".git-commit-refs")).display === "none",
    "ref badges are dropped on a narrow sidebar",
  );
  historySidebar.style.width = historyOriginalWidth;
  await nextFrame();
  historyHeader().click();
  await waitFor(() => historyRows().length === 0, "collapsing History removes its rows");
  historyHeader().click();
  await waitFor(() => !git.history.loading, "History to reopen");
  await waitFor(
    () => historyRows().length > 0 && git.history.commits.length > 50,
    "reopening History keeps the loaded pages",
  );

  // Bottom bar ordering: bell first, then the status items, all right aligned.
  const filePath = `${workspace}${workspace.includes("\\") ? "\\" : "/"}${fileName}`;
  await editor.tabManager.openFileWithPath(filePath);
  await waitFor(
    () => editor.tabManager.activeFile?.path === filePath &&
      editor.tabManager.activeFile?.isLoaded === true,
    "fixture file to open for bottom bar layout",
  );
  await nextFrame();
  const rightGroup = document.querySelector(".bottomBar .right");
  const bellGroup = rightGroup?.querySelector(".nce-bottom-bar-actions");
  check(Boolean(rightGroup && bellGroup), "notification bell is in the right status group");
  check(
    rightGroup.lastElementChild === bellGroup,
    "notification bell sits at the far right of the status group",
  );
  const languageItem = rightGroup.querySelector("#language");
  check(
    getComputedStyle(languageItem).display !== "none" &&
      languageItem.getBoundingClientRect().right <=
        bellGroup.getBoundingClientRect().left + 1,
    "right status items precede the notification bell",
  );
  check(
    rightGroup.getBoundingClientRect().right <= innerWidth - 1,
    "right status group stays aligned to the window edge",
  );
  editor.bottomBar.hide();
  await nextFrame();
  check(
    getComputedStyle(bellGroup).display !== "none" &&
      bellGroup.getBoundingClientRect().width > 0,
    "notification bell remains visible in a collapsed bottom bar",
  );
  editor.bottomBar.show();
  await nextFrame();
  const terminalToggle = document.querySelector(".bottomBar-terminal-toggle");
  terminalToggle.setAttribute("aria-expanded", "true");
  await nextFrame();
  check(
    getComputedStyle(terminalToggle).backgroundColor === "rgba(0, 0, 0, 0)",
    "expanded Terminal does not paint a bottom-bar highlight",
  );
  terminalToggle.setAttribute("aria-expanded", "false");

  // Problems and warnings indicators open the Problems panel.
  const diagnostics = [
    { severity: 1, message: "Error one", range: { start: { line: 80, character: 0 }, end: { line: 80, character: 1 } } },
    { severity: 1, message: "Error two", range: { start: { line: 90, character: 2 }, end: { line: 90, character: 3 } } },
    { severity: 2, message: "Warning one", range: { start: { line: 4, character: 4 }, end: { line: 4, character: 5 } } },
    { severity: 3, message: "Info one", range: { start: { line: 6, character: 6 }, end: { line: 6, character: 7 } } },
  ];
  editor.lspController.handleDiagnostics({
    documents: [{
      path: filePath,
      uri: `file://${filePath.replace(/\\/g, "/")}`,
      diagnostics,
    }],
  });
  await nextFrame();
  const problemsControl = document.querySelector(".bottomBar-problems");
  const errorIndicator = problemsControl?.querySelector(
    '.bottomBar-problem[data-severity="error"]',
  );
  const warningIndicator = problemsControl?.querySelector(
    '.bottomBar-problem[data-severity="warning"]',
  );
  check(Boolean(problemsControl && errorIndicator && warningIndicator),
    "single Problems control exists");
  check(
    problemsControl.tagName === "DIV" &&
      problemsControl.getAttribute("role") === "button" &&
      problemsControl.tabIndex === 0 &&
      problemsControl.querySelectorAll("button").length === 0,
    "Problems and warnings share one div control",
  );
  check(
    document.querySelector(".bottomBar .left")?.lastElementChild === problemsControl,
    "Problems control follows Terminal",
  );
  check(problemsControl.dataset.errors === "2", "error count reflects diagnostics");
  check(problemsControl.dataset.warnings === "1", "warning count reflects diagnostics");
  check(
    problemsControl.getAttribute("aria-label") ===
      "2 errors, 1 warning. Open Problems panel.",
    "Problems control exposes both counts",
  );
  check(
    getComputedStyle(problemsControl).cursor === "pointer",
    "Problems control shows a pointer cursor",
  );
  const errorCount = errorIndicator.querySelector(".bottomBar-problem-count");
  const errorIcon = errorIndicator.querySelector("i");
  const errorCountRect = rectOf(errorCount);
  const errorIconRect = rectOf(errorIcon);
  const problemsControlRect = rectOf(problemsControl);
  check(
    errorIndicator.firstElementChild === errorCount &&
      errorCountRect.right <= errorIconRect.left + 1,
    "problem count sits to the left of its icon",
  );
  check(
    getComputedStyle(problemsControl).alignItems === "center" &&
      getComputedStyle(errorIndicator).alignItems === "center",
    "problem count and icon are centered in the single control",
  );
  check(
    Math.abs(
      (errorCountRect.top + errorCountRect.bottom) / 2 -
        (problemsControlRect.top + problemsControlRect.bottom) / 2,
    ) <= 1.5 &&
      Math.abs(
        (errorIconRect.top + errorIconRect.bottom) / 2 -
          (problemsControlRect.top + problemsControlRect.bottom) / 2,
      ) <= 1.5,
    "problem count and icon are vertically centered",
  );
  problemsControl.click();
  await waitFor(
    () => editor.bottomPanelManager.activePanelId === "problems" &&
      Boolean(document.querySelector(".problems-panel")),
    "Problems panel to open from the bottom bar",
  );
  await nextFrame();
  check(
    document.querySelector(".problems-panel-summary").textContent ===
      "2 errors, 1 warning, 1 info, 0 hints",
    "Problems panel reflects all counts with spaces between them",
  );
  // The counts are header text, not a heading: same size and weight as the
  // server status beside them, and severity carried per segment in the same
  // colours the bottom bar uses. They used to be one bold grey run.
  const summary = document.querySelector(".problems-panel-summary");
  const summaryStyle = getComputedStyle(summary);
  const serversStyle = getComputedStyle(
    document.querySelector(".problems-panel-servers"),
  );
  check(
    summaryStyle.fontWeight === serversStyle.fontWeight &&
      summaryStyle.fontSize === serversStyle.fontSize,
    `Problems counts match the header text (weight ${summaryStyle.fontWeight} ` +
      `vs ${serversStyle.fontWeight}, size ${summaryStyle.fontSize} ` +
      `vs ${serversStyle.fontSize})`,
  );
  const summaryItems = [...summary.querySelectorAll(".problems-panel-summary-item")];
  check(summaryItems.length === 4, "Problems counts are four severity segments");
  const separators = [...summary.querySelectorAll(".problems-panel-summary-separator")];
  check(
    separators.length === 3 && separators.every((separator) =>
      getComputedStyle(separator).whiteSpace === "pre"),
    "literal separator spaces remain visible between flex items",
  );
  const errorItem = summaryItems.find((item) => item.dataset.severity === "error");
  const warningItem = summaryItems.find((item) => item.dataset.severity === "warning");
  const infoItem = summaryItems.find((item) => item.dataset.severity === "info");
  check(
    getComputedStyle(errorItem).color === getComputedStyle(
      document.querySelector('.bottomBar-problem[data-severity="error"]'),
    ).color,
    "Problems error count uses the bottom bar's error colour",
  );
  check(
    getComputedStyle(warningItem).color === getComputedStyle(
      document.querySelector('.bottomBar-problem[data-severity="warning"]'),
    ).color,
    "Problems warning count uses the bottom bar's warning colour",
  );
  check(
    getComputedStyle(infoItem).color === summaryStyle.color,
    `Problems info count stays plain header text (${getComputedStyle(infoItem).color} ` +
      `vs ${summaryStyle.color})`,
  );
  check(
    document.querySelector(".bottomBar-terminal-toggle")
      .getAttribute("aria-expanded") === "false",
    "Terminal is not highlighted while Problems is active",
  );
  const deepProblem = document.querySelector('.problem-row[data-line="80"]');
  check(Boolean(deepProblem), "deep problem row exists");
  deepProblem.click();
  await waitFor(
    () => editor.tabManager.activeFile?.row === 81 &&
      editor.tabManager.activeFile?.column === 0,
    "problem row to place the cursor",
  );
  await nextFrame();
  const checkCaretVisible = (label) => {
    const caret = document.querySelector(".editor-caret");
    const caretRect = caret.getBoundingClientRect();
    const editorRect = editor.editorOBJ.getBoundingClientRect();
    const caretState = {
      display: getComputedStyle(caret).display,
      top: caretRect.top,
      left: caretRect.left,
      height: caretRect.height,
      editorTop: editorRect.top,
      editorBottom: editorRect.bottom,
      row: editor.tabManager.activeFile?.row,
      startIndex: editor.lineController.startIndex,
      activeTag: document.activeElement?.tagName,
      activeClass: document.activeElement?.className,
    };
    check(
      caretState.display !== "none" &&
        caretState.height > 0 &&
        caretState.top >= editorRect.top &&
        caretState.top < editorRect.bottom,
      `${label}: ${JSON.stringify(caretState)}`,
    );
  };
  checkCaretVisible("caret is visible after problem navigation");

  await editor.tabManager.closeTab(editor.tabManager.activeFile);
  await waitFor(
    () => !editor.tabManager.activeFile,
    "fixture file to close before reopening from Problems",
  );
  deepProblem.click();
  await waitFor(
    () => editor.tabManager.activeFile?.row === 81 &&
      editor.tabManager.activeFile?.column === 0,
    "problem row to reopen the closed file at its diagnostic",
  );
  await nextFrame();
  checkCaretVisible("caret is visible after reopening a closed file from Problems");
  editor.lspController.handleDiagnostics({ documents: [] });
  editor.bottomPanelManager.closePanel({ restoreFocus: false });
  await nextFrame();
  check(
    problemsControl.dataset.errors === "0" &&
      problemsControl.dataset.warnings === "0",
    "problem indicators reset with the diagnostics",
  );

  // State D: contextual error.
  git.status = null;
  git.applyStatusError({ code: "GIT_TIMEOUT", error: "Git did not respond in time." });
  git.updateView();
  await nextFrame();
  check(git.getViewState().mode === "error", "error state");
  check(git.stateTitleElement.textContent === "Git did not respond", "error state title");
  check(
    git.stateDetailsElement.hidden === false &&
      git.stateCodeElement.textContent === "GIT_TIMEOUT",
    "technical error code is available",
  );
  check(
    git.stateRetry.hidden === false && git.stateRetry.textContent === "Retry",
    "error state offers retry",
  );
  check(git.commitBoxElement.hidden === true, "commit form is hidden on error");
  check(git.listElement.hidden === true, "change list is hidden on error");
  await git.refresh({ reason: "manual" });
  await waitFor(() => git.getViewState().mode === "clean", "clean state after retry");

  // State E: missing Git offers a one-click installation.
  const realApi = git.editor.api;
  let installProgressListener = null;
  let stubInstalls = 0;
  const installerStub = {
    install: async (packageId) => {
      stubInstalls += 1;
      check(packageId === "git", "Source Control installs the git package");
      installProgressListener?.({
        packageId: "git",
        version: "2.56.1",
        step: "download",
        stepIndex: 0,
        stepCount: 2,
        message: "Downloading Git 2.56.1…",
        percent: 42,
        receivedBytes: 42,
        totalBytes: 100,
      });
      await new Promise((resolve) => setTimeout(resolve, 800));
      return {
        success: false,
        packageId: "git",
        code: "CANCELLED",
        error: "Installation cancelled.",
      };
    },
    cancel: async () => true,
    onProgress: (listener) => {
      installProgressListener = listener;
      return () => { installProgressListener = null; };
    },
  };
  // The preload API is a frozen contextBridge proxy, so it is copied, not wrapped.
  const apiStub = { ...realApi, installer: installerStub };
  git.editor.api = apiStub;
  try {
    git.status = null;
    git.applyStatusError({
      code: "GIT_NOT_FOUND",
      error: "Git is not installed or is not accessible from NCE.",
    });
    git.updateView();
    await nextFrame();
    check(git.getViewState().mode === "error", "missing Git is an error state");
    check(
      git.stateTitleElement.textContent === "Git is not installed",
      "missing Git state title",
    );
    check(git.stateInstall.hidden === false, "missing Git offers Install Git");
    check(git.stateInstall.textContent === "Install Git", "Install Git label");
    check(
      git.stateInstall.classList.contains("git-sidebar-primary"),
      "Install Git is the primary action when Git is missing",
    );
    check(git.stateSettings.hidden === false, "the manual Git path stays available");
    check(git.stateRetry.hidden === true, "retrying cannot fix a missing Git");
    const installRect = git.stateInstall.getBoundingClientRect();
    const stateActionsRect = git.stateInstall.parentElement.getBoundingClientRect();
    check(
      installRect.width >= 60 && installRect.height >= 24,
      `Install Git is large enough to click: ${JSON.stringify(installRect)}`,
    );
    check(
      installRect.left >= stateActionsRect.left &&
        installRect.right <= stateActionsRect.right + 1 &&
        installRect.bottom <= stateActionsRect.bottom + 1,
      "Install Git stays inside the state action row",
    );
    check(
      getComputedStyle(git.stateInstall).cursor === "pointer",
      "Install Git looks clickable",
    );

    const installRun = git.installGit();
    check(stubInstalls === 1, "the Install Git click reaches the installer");
    await waitFor(
      () => git.installingGit && Boolean(git.installProgress),
      "the first install progress event",
    );
    await nextFrame();
    check(git.installingGit === true, "the installation is running");
    check(
      git.stateTitleElement.textContent === "Installing Git…",
      "installing state title",
    );
    check(
      git.stateText.textContent.includes("42%"),
      `installing state reports progress: ${git.stateText.textContent}`,
    );
    check(
      git.stateIconElement.className.includes("is-spinning"),
      "installing state spins its icon",
    );
    check(
      git.stateElement.getAttribute("aria-busy") === "true",
      "installing state is announced as busy",
    );
    check(
      git.stateInstall.hidden === true && git.stateSettings.hidden === true,
      "installing hides the state actions",
    );
    await installRun;
    await nextFrame();
    check(git.installingGit === false, "the installation settled");
    check(
      git.stateInstall.hidden === false,
      "Install Git is offered again after a cancelled installation",
    );
    check(
      editor.notificationManager.getNotifications().some(
        (notification) => notification.title === "Git installation cancelled",
      ),
      "a cancelled installation is reported",
    );
  } finally {
    git.editor.api = realApi;
  }
  await git.refresh({ reason: "manual" });
  await waitFor(
    () => git.getViewState().mode === "clean",
    "clean state after the install check",
  );

  // Clean + expanded History with many commits must not squeeze the clean
  // banner or draw commits over it: the list starts below the banner.
  if (git.collapsed.history === true) git.toggleSection("history");
  await waitFor(
    () => git.history.loaded && !git.history.loading,
    "history to load for the clean-banner overlap check",
  );
  await waitFor(
    () => Boolean(git.listLayer.querySelector(".git-commit-row")),
    "history commits to render for the clean-banner overlap check",
  );
  const overlapState = git.stateElement;
  const overlapStateRect = rectOf(overlapState);
  const overlapListRect = rectOf(git.listElement);
  check(
    overlapState.scrollHeight <= overlapState.clientHeight + 1,
    "the clean banner keeps its full height beside an expanded history",
  );
  check(
    overlapListRect.top >= overlapStateRect.bottom - 1,
    "the history list starts below the clean banner, not over it",
  );
  const overlapRow = git.listLayer.querySelector(".git-commit-row");
  if (overlapRow) {
    check(
      rectOf(overlapRow).top >= overlapStateRect.bottom - 1,
      "history commits render below the clean banner",
    );
  }
  git.toggleSection("history");
  await nextFrame();

  // Theme compatibility.
  const previousTheme = editor.themeManager.getResolvedTheme();
  editor.themeManager.applyTheme("light");
  await nextFrame();
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.appendChild(probe);
  try {
    probe.style.color = getComputedStyle(document.documentElement)
      .getPropertyValue("--text-primary")
      .trim();
    check(
      getComputedStyle(git.stateTitleElement).color === getComputedStyle(probe).color,
      "state title follows the active theme",
    );
  } finally {
    probe.remove();
  }
  editor.themeManager.applyTheme(previousTheme);
  await nextFrame();

  // The command palette exposes the Git sync/history/remotes actions and
  // dispatches them to Source Control through the real keybinding pipeline.
  editor.keyBinding.control_open_command();
  await waitFor(
    () => editor.quickPanel.isOpen("command-palette") &&
      editor.quickPanel.session.items.some((entry) => entry.id === "git_fetch"),
    "the command palette to list the Git actions",
  );
  const gitPaletteCommands = [
    ["git_fetch", "Git: Fetch"],
    ["git_pull", "Git: Pull"],
    ["git_push", "Git: Push"],
    ["git_show_history", "Git: Show History"],
    ["git_manage_remotes", "Git: Manage Remotes"],
  ];
  for (const [action, label] of gitPaletteCommands) {
    const item = editor.quickPanel.session.items.find((entry) => entry.id === action);
    check(Boolean(item), `${action} is listed in the command palette`);
    check(item.label === label, `${action} has the "${label}" palette label`);
    check(
      Array.isArray(item.keywords) && item.keywords.includes("git"),
      `${action} palette keywords include git`,
    );
  }
  const historyCommand = editor.quickPanel.session.items
    .find((entry) => entry.id === "git_show_history");
  editor.quickPanel.accept(historyCommand);
  await waitFor(
    () => git.collapsed.history === false && git.history.loaded && !git.history.loading,
    "Git: Show History to expand and load history from the palette",
  );
  await waitFor(
    () => Boolean(git.container.querySelector('.git-section-header[data-section="history"]')),
    "the history section is present after the palette command",
  );
  git.toggleSection("history");
  await nextFrame();

  return {
    mode: git.getViewState().mode,
    branch: git.getBranchLabel(),
    file: fileName,
  };
};
