module.exports = async function exerciseVersionManagerUI(plantedInstallDir) {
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
  const waitFor = async (predicate, description, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error(`Timed out waiting for ${description}`);
  };
  const rectOf = (element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height };
  };
  const layoutOf = (element) => {
    if (!element) return null;
    const style = getComputedStyle(element);
    return {
      rect: rectOf(element),
      clientWidth: element.clientWidth,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      display: style.display,
      position: style.position,
      flex: style.flex,
      flexDirection: style.flexDirection,
      gap: style.gap,
      minHeight: style.minHeight,
      maxHeight: style.maxHeight,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      boxSizing: style.boxSizing,
      margin: style.margin,
      padding: style.padding,
      font: style.font,
    };
  };
  const main = () => document.querySelector(".nce-vm-main");
  const detailViewport = () => document.querySelector(".nce-vm-page-detail");
  const host = () => document.querySelector(".nce-vm-host");
  const state = () => window.api.versionManager.getState();
  const gitInfo = async () => (await state()).packages.find((entry) => entry.id === "git");
  const gitInventoryMatchesRenderer = async () => {
    const mainProcessGit = await gitInfo();
    const rendererGit = editor.versionManager.packageById("git");
    if (!mainProcessGit || !rendererGit) return false;
    const mainInstallations = [...(mainProcessGit.installations || [])]
      .map(({ id, version, state }) => `${id}:${version}:${state}`).sort();
    const rendererInstallations = [...(rendererGit.installations || [])]
      .map(({ id, version, state }) => `${id}:${version}:${state}`).sort();
    return JSON.stringify(mainInstallations) === JSON.stringify(rendererInstallations) &&
      Boolean(mainProcessGit.external) === Boolean(rendererGit.external) &&
      (mainProcessGit.external?.executable || null) === (rendererGit.external?.executable || null);
  };

  // Geometry assertions must not depend on Chromium's animation scheduler.
  const motionStyle = document.createElement("style");
  motionStyle.textContent = ".nce-vm-host, .nce-vm-dialog { transition: none !important; }";
  document.head.appendChild(motionStyle);

  check(typeof editor.openVersionManager === "function", "Editor exposes openVersionManager");
  check(editor._versionManager == null, "the Version Manager is lazy until first open");
  check(editor.openVersionManager() === true, "the popup opens");
  await waitFor(() => host() && !host().hidden, "the popup host to become visible");
  await waitFor(
    () => document.querySelectorAll(".nce-vm-group-title").length === 1,
    "the single catalog page to load from the real inventory",
  );
  await nextFrame();

  const dialog = document.querySelector(".nce-vm-dialog");
  const hostStyle = getComputedStyle(host());
  const dialogStyle = getComputedStyle(dialog);
  const dialogRect = rectOf(dialog);
  const view = {
    width: innerWidth,
    height: innerHeight,
    outerWidth,
    outerHeight,
  };
  let shortDetailDiagnostic = null;
  let externalDetailDiagnostic = null;
  let externalDetailOverflows = false;
  let externalDetailAccessible = true;
  check(dialog.getAttribute("role") === "dialog", "the popup is a dialog");
  check(dialog.getAttribute("aria-modal") === "true", "the dialog is modal");
  check(hostStyle.position === "fixed", "the backdrop covers the viewport");
  check(Number(hostStyle.zIndex) === 55, "the popup stacks above editor panels");
  // The scrim token differs per theme (--overlay-scrim in src/css/var.css), and
  // the default preference is "system", so the host runner decides which theme
  // is active. Assert the token that belongs to the theme actually applied
  // instead of assuming Midnight: a hard-coded dark value failed on light
  // runners for a backdrop that was correct.
  const SCRIM_TOKENS = {
    dark: "rgba(0, 0, 0, 0.56)",
    light: "rgba(20, 30, 44, 0.36)",
  };
  const activeTheme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  check(
    hostStyle.backgroundColor === SCRIM_TOKENS[activeTheme],
    `the backdrop uses the ${activeTheme} scrim token (got ${hostStyle.backgroundColor})`,
  );
  // A custom property is returned as authored (minified CSS may write
  // `rgba(20,30,44,.36)`), so normalise it through a probe element before
  // comparing it with the computed background-color.
  const normaliseColor = (value) => {
    const probe = document.createElement("span");
    probe.style.color = value;
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  };
  const scrimToken = getComputedStyle(document.documentElement)
    .getPropertyValue("--overlay-scrim")
    .trim();
  check(scrimToken.length > 0, "--overlay-scrim is defined");
  check(
    normaliseColor(scrimToken) === hostStyle.backgroundColor,
    `--overlay-scrim (${scrimToken}) is the colour the backdrop paints (${hostStyle.backgroundColor})`,
  );
  // The scrim must be a real translucent layer over the editor, not an opaque
  // fill that would hide it.
  const scrimAlpha = Number(hostStyle.backgroundColor.match(/rgba?\([^)]*,\s*([\d.]+)\)$/)?.[1]);
  check(scrimAlpha > 0 && scrimAlpha < 1, `the scrim is translucent (alpha ${scrimAlpha})`);
  check(hostStyle.backdropFilter === "none", "the backdrop keeps the editor crisp");
  check(dialogStyle.backdropFilter === "none", "the popup itself is never blurred");
  // The dialog is sized by CSS to min(900px, 100vw - 88px) by
  // min(600px, 100vh - 88px). Compare against that real target instead of a
  // viewport ratio: macOS runners expose a shorter viewport than the 600px
  // cap, so a fixed ratio bound rejects a correctly sized dialog.
  const expectedWidth = Math.min(900, view.width - 88);
  const expectedHeight = Math.min(600, view.height - 88);
  const compactSize = Math.abs(dialogRect.width - expectedWidth) <= 1
    && Math.abs(dialogRect.height - expectedHeight) <= 1;
  check(compactSize, `dialog matches its compact size (${dialogRect.width}x${dialogRect.height} vs ${expectedWidth}x${expectedHeight})`);
  check(dialogRect.left >= 32 && dialogRect.top >= 32, "the dialog keeps visible margins");

  const sectionTitles = [...document.querySelectorAll(".nce-vm-group-title")].map((node) => node.textContent);
  check(sectionTitles.join("|") === "Installed", `only the non-empty section is rendered (got ${sectionTitles.join("|")})`);
  check(!main().textContent.includes("No packages available."), "the empty Available section is hidden");
  check(document.querySelectorAll('[data-focus-key^="vm-nav-"]').length === 0, "there is no section navigation");
  check(document.querySelectorAll(".nce-vm-stat").length === 0, "there is no dashboard statistics block");
  check(document.querySelector(".nce-vm-footer-status").textContent.includes("1 installed"), "the footer reports real ownership");

  // The planted directory is named 9.9.9 but its binary reports 2.56.1:
  // reconcile must trust the binary, not the folder name.
  await waitFor(
    () => document.querySelectorAll('[data-focus-key="vm-details-git"]').length === 1,
    "the imported installation to be listed",
  );
  const card = document.querySelector('[data-focus-key="vm-details-git"]');
  check(card.textContent.includes("2.56.1"), "the version comes from the binary");
  check(card.textContent.includes("Installed"), "the card marks the package as installed");
  check(!card.textContent.includes("9.9.9"), "the folder name is not used as the version");

  const search = document.querySelector('[data-focus-key="vm-search"]');
  search.focus();
  search.value = "zzz-no-match";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(
    () => main().textContent.includes("No packages match"),
    "the no-match empty state",
  );
  check(document.activeElement.dataset.focusKey === "vm-search", "search keeps focus across re-render");
  search.value = "";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(
    () => document.querySelectorAll('[data-focus-key="vm-details-git"]').length === 1,
    "the installation to return after clearing the search",
  );

  document.querySelector('[data-focus-key="vm-details-git"]').click();
  await waitFor(
    () => document.querySelector(".nce-vm-detail-name")?.textContent === "Git",
    "the Git detail view",
  );
  const headerControls = document.querySelector(".nce-vm-header-controls");
  check(headerControls.hidden === true, "the detail page hides the catalog search and filters");
  check(getComputedStyle(headerControls).display === "none",
    "the hidden catalog controls take no space");
  const detailSections = () => [...document.querySelectorAll(".nce-vm-detail-section")];
  const sectionTitled = (title) => detailSections().find((node) =>
    [...node.querySelectorAll(".nce-vm-section-title")].some((child) => child.textContent === title));
  const installationSection = () => sectionTitled("Installation");
  const informationSection = () => sectionTitled("Package Information");
  check(detailSections().length === 2,
    `the detail page is one column with Installation and Package Information (got ${detailSections().length} sections)`);
  check(Boolean(installationSection()), "the Installation section is present");
  check(Boolean(informationSection()), "the Package Information section is present");
  check(document.querySelectorAll(".nce-vm-detail-col").length === 0,
    "there are no independent two-column panels");
  check(document.querySelectorAll(".nce-vm-detail-columns").length === 0,
    "the two-column grid is gone");
  const detailText = main().textContent;
  check(detailText.includes("Managed by NCE"), "provenance is shown");
  check(detailText.includes(`${plantedInstallDir}/bin/git`), "the detail shows the executable");
  const fieldLabels = [...installationSection().querySelectorAll(".nce-vm-info-label")].map((node) => node.textContent);
  check(!fieldLabels.includes("Location"), "the detail hides the install location");
  check(!fieldLabels.includes("Source"), "the detail hides the download source");
  check(!fieldLabels.some((label) => label.startsWith("Checksum")), "the detail hides the checksum");
  const info = await gitInfo();
  check(document.querySelector(".nce-vm-detail-header").textContent.includes(info.description),
    "the header shows the full description");
  const homepage = informationSection().querySelector("a.nce-vm-link");
  check(
    Boolean(homepage) &&
    new URL(homepage.href).href === new URL(info.homepage).href &&
    homepage.target === "_blank",
    "the homepage is a real external link",
  );
  check(document.querySelectorAll(".nce-vm-category-tag").length === 1,
    "the category appears once, in the header");
  check(Boolean(document.querySelector(".nce-vm-detail-header .nce-vm-category-tag")),
    "the category lives in the detail header");
  const externalZone = document.querySelector(".nce-vm-install-zone-external");
  if (externalZone) {
    check(info.external, "the external zone reflects a real detection");
    check(!externalZone.querySelector("button"), "the external installation offers no actions");
    check(externalZone.textContent.includes("never modifies or uninstalls external tools"), "the external guarantee is stated");
  }
  const uninstallButtons = [...main().querySelectorAll("button")]
    .filter((button) => button.textContent.includes("Uninstall"));
  check(uninstallButtons.length === 1, "the header offers the only uninstall action");
  check(uninstallButtons.every((button) => !externalZone?.contains(button)),
    "no uninstall action targets the external installation");
  const headerActions = document.querySelector(".nce-vm-detail-actions");
  const verifyButton = headerActions.querySelector('[data-focus-key^="vm-verify-"]');
  const headerUninstall = headerActions.querySelector('[data-focus-key^="vm-header-uninstall-"]');
  check(Boolean(verifyButton) && Boolean(headerUninstall), "the header offers Verify and Uninstall");
  const verifyRect = rectOf(verifyButton);
  const headerUninstallRect = rectOf(headerUninstall);
  check(verifyRect.left < headerUninstallRect.left, "Verify sits to the left of Uninstall");
  check(Math.abs(verifyRect.top - headerUninstallRect.top) <= 1,
    "Verify and Uninstall share the header row");
  check(installationSection().querySelectorAll(".nce-vm-install-actions button").length === 0,
    "installation blocks no longer repeat the actions");

  // One column: the sections stack below the header, in order, inside the page.
  const headerRect = rectOf(document.querySelector(".nce-vm-detail-header"));
  const pageElement = document.querySelector(".nce-vm-detail-page");
  const pageStyle = getComputedStyle(pageElement);
  check(pageStyle.display === "flex" && pageStyle.flexDirection === "column",
    `the detail page is a single vertical column (got ${pageStyle.display}/${pageStyle.flexDirection})`);
  const installationRect = rectOf(installationSection());
  const informationRect = rectOf(informationSection());
  check(installationRect.top >= headerRect.bottom,
    `the sections sit below the header (${installationRect.top - headerRect.bottom}px)`);
  check(informationRect.top >= installationRect.bottom,
    "Package Information follows Installation in the same column");
  check(Math.abs(installationRect.left - informationRect.left) <= 1,
    "both sections share the same left edge");

  const backButton = document.querySelector('[data-focus-key="vm-back"]');
  check(Boolean(backButton), "the detail page offers a Back action");
  const pageRect = rectOf(document.querySelector(".nce-vm-detail-page"));
  const backRect = rectOf(backButton);
  check(backRect.width < pageRect.width / 3,
    `the Back pill keeps its content width (got ${backRect.width}px)`);
  backButton.click();
  await waitFor(
    () => document.querySelectorAll('[data-focus-key="vm-details-git"]').length === 1,
    "the catalog to return after Back",
  );
  await nextFrame();
  check(headerControls.hidden === false, "Back restores the catalog search and filters");
  check(getComputedStyle(headerControls).display !== "none",
    "the restored catalog controls take space again");
  check(document.activeElement?.dataset?.focusKey === "vm-details-git",
    "Back returns focus to the package card");
  document.querySelector('[data-focus-key="vm-details-git"]').click();
  await waitFor(
    () => document.querySelector(".nce-vm-detail-name")?.textContent === "Git",
    "the Git detail view to reopen",
  );
  await nextFrame();

  // Window adaptation: stack below the breakpoint, keep paths readable, scroll.
  const pathValue = [...installationSection().querySelectorAll(".nce-vm-info-value")]
    .find((node) => node.textContent.includes(plantedInstallDir));
  check(pathValue.scrollWidth <= pathValue.clientWidth, "the executable path wraps instead of clipping");
  check(main().scrollWidth <= main().clientWidth, "no horizontal overflow at full size");
  window.resizeTo(800, 700);
  await waitFor(() => innerWidth === 800, "the window to reach its minimum width");
  await nextFrame();
  check(detailSections().length === 2, "the single column keeps both sections on a small window");
  check(main().scrollWidth <= main().clientWidth, "no horizontal overflow on a small window");
  check(pathValue.scrollWidth <= pathValue.clientWidth, "paths stay readable on a small window");
  check(detailViewport().scrollHeight > detailViewport().clientHeight, "the detail scrolls vertically when it is taller than the window");
  detailViewport().scrollTop = 120;
  check(detailViewport().scrollTop > 0, "the detail scroll container responds");
  detailViewport().scrollTop = 0;
  window.resizeTo(1100, 760);
  // macOS clamps windows to the display work area. Restore the actual initial
  // viewport, including its height, before checking that the short detail fits.
  await waitFor(
    () => innerWidth >= 900 && innerHeight >= view.height,
    "the window to return to its initial wide viewport",
  );
  await nextFrame();
  check(main().scrollWidth <= main().clientWidth, "no horizontal overflow on a large window");

  document.querySelector('[data-focus-key^="vm-header-uninstall-"]').click();
  await waitFor(() => document.querySelector(".nce-vm-confirm"), "the uninstall confirmation");
  const confirmText = document.querySelector(".nce-vm-confirm").textContent;
  check(confirmText.includes("Uninstall Git 2.56.1?"), "the confirmation names the package and version");
  check(confirmText.includes(plantedInstallDir), "the confirmation names the exact location");
  check(
    info.external
      ? confirmText.includes("fall back to the external installation")
      : confirmText.includes("Settings pointing at this installation will be cleared"),
    "the confirmation states the real consequences",
  );
  document.querySelector('[data-focus-key^="vm-cancel-uninstall-"]').click();
  await waitFor(() => !document.querySelector(".nce-vm-confirm"), "the confirmation to dismiss");
  check((await gitInfo()).installations.length === 1, "cancelling keeps the installation");

  document.querySelector('[data-focus-key^="vm-header-uninstall-"]').click();
  await waitFor(() => document.querySelector(".nce-vm-confirm"), "the confirmation to reopen");
  document.querySelector('[data-focus-key^="vm-confirm-uninstall-"]').click();
  await waitFor(
    async () => (await gitInfo()).installations.length === 0,
    "the real uninstall to remove the installation",
  );
  await waitFor(
    () => main().textContent.includes("Not installed"),
    "the detail to reflect the removal",
  );
  check(Boolean(document.querySelector('[data-focus-key="vm-install-git"]')),
    "the header offers the install action again after removal");
  const headerInstall = document.querySelector('[data-focus-key="vm-install-git"]');
  const detailNameRect = rectOf(document.querySelector(".nce-vm-detail-name"));
  const headerInstallRect = rectOf(headerInstall);
  check(headerInstall.closest(".nce-vm-detail-header") !== null,
    "the install action belongs to the detail header");
  check(headerInstallRect.left > detailNameRect.right,
    "the install action sits to the right of the package name");
  check(headerInstallRect.top < detailNameRect.bottom,
    "the install action does not sit below the package name");
  // Escape refuses to close while an operation is running; let the uninstall
  // settle in the manager's own state, not only in the main-process store.
  await waitFor(() => !editor.versionManager.activeOperation(), "the uninstall operation to settle");
  await waitFor(
    gitInventoryMatchesRenderer,
    "the renderer inventory to match the completed Git uninstall",
  );

  host().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await waitFor(() => host().hidden, "Escape to close the popup");
  const sidebarButton = document.querySelector(".sidebar-version-manager-icon");
  check(Boolean(sidebarButton), "the sidebar exposes a Version Manager button");
  sidebarButton.click();
  await waitFor(() => !host().hidden, "the sidebar button to reopen the popup");
  await waitFor(
    () => document.querySelectorAll(".nce-vm-group-title").length === 1,
    "the single page to reload after reopening",
  );
  await waitFor(
    gitInventoryMatchesRenderer,
    "the reopened Version Manager inventory to match IPC",
  );
  check(document.querySelector(".nce-vm-group-title").textContent === "Available",
    "only the non-empty Available section renders after the uninstall");

  // A short detail page keeps the single column anchored under the header
  // instead of stretching to fill the popup.
  document.querySelector('[data-focus-key="vm-details-git"]').click();
  await waitFor(
    () => document.querySelector(".nce-vm-detail-name")?.textContent === "Git",
    "the short Git detail view",
  );
  await waitFor(
    gitInventoryMatchesRenderer,
    "the reopened Git detail to use the current inventory",
  );
  await document.fonts?.ready;
  const reopenedGit = await gitInfo();
  const detectedExternal = reopenedGit?.external || null;
  const detailLayout = () => ({
    window: { innerWidth, innerHeight, outerWidth, outerHeight, initial: view },
    popup: {
      host: layoutOf(host()),
      dialog: layoutOf(document.querySelector(".nce-vm-dialog")),
      header: layoutOf(document.querySelector(".nce-vm-header")),
      footer: layoutOf(document.querySelector(".nce-vm-footer")),
      body: layoutOf(document.querySelector(".nce-vm-body")),
      main: layoutOf(main()),
      viewport: layoutOf(detailViewport()),
      page: layoutOf(document.querySelector(".nce-vm-detail-page")),
    },
    sections: detailSections().map(layoutOf),
    fonts: {
      status: document.fonts?.status || "unknown",
      interReady: document.fonts?.check?.("12px Inter") ?? false,
      monoReady: document.fonts?.check?.("12px monospace") ?? false,
    },
    loading: {
      inventory: editor.versionManager.loading === true,
      operation: Boolean(editor.versionManager.activeOperation()),
    },
    externalInstallationDetected: Boolean(detectedExternal),
    externalExecutable: detectedExternal?.executable ? "present" : null,
    rendererExternalInstallation: Boolean(editor.versionManager.packageById("git")?.external),
    externalFixture: editor.versionManager.packageById("git")?.external?.fixture === true,
    renderedExternalSection: Boolean(detailViewport()?.querySelector(".nce-vm-install-zone-external")),
    activePackageId: editor.versionManager.selectedPackageId,
  });
  const externalNode = detailViewport().querySelector(".nce-vm-install-zone-external");
  check(Boolean(detectedExternal) === Boolean(externalNode),
    `the detail reflects the external Git installation state (${JSON.stringify(detailLayout())})`);

  // The smoke fixture's short case excludes the host machine's external Git
  // entry. That environment-dependent entry has real explanatory content and
  // can legitimately make the page taller than a runner's available viewport.
  // This checks the same production renderer with the short, uninstalled state.
  const gitPackage = editor.versionManager.packageById("git");
  const originalExternal = gitPackage?.external;
  if (gitPackage) gitPackage.external = undefined;
  editor.versionManager.renderMain();
  await document.fonts?.ready;
  await waitFor(
    () => detailViewport().scrollHeight <= detailViewport().clientHeight + 1,
    "the short uninstalled Git detail to fit its viewport",
  );
  const shortFits = detailViewport().scrollHeight <= detailViewport().clientHeight + 1;
  shortDetailDiagnostic = detailLayout();
  check(shortFits,
    `short detail fits without artificial overflow when the external entry is absent (${JSON.stringify(detailLayout())})`);

  // Use a controlled long external entry so every runner exercises the
  // overflow and scroll path, regardless of which Git installations it has.
  const longExternalFixture = {
    fixture: true,
    version: "smoke fixture",
    executable: `/test-fixture/${"nested-directory-name/".repeat(60)}git`,
  };
  if (gitPackage) gitPackage.external = longExternalFixture;
  editor.versionManager.renderMain();
  await waitFor(
    () => Boolean(detailViewport().querySelector(".nce-vm-install-zone-external")),
    "the controlled long external detail to render",
  );
  await document.fonts?.ready;
  externalDetailDiagnostic = detailLayout();
  externalDetailOverflows = detailViewport().scrollHeight > detailViewport().clientHeight + 1;
  check(externalDetailOverflows,
    `the controlled long external detail uses vertical scrolling (${JSON.stringify(detailLayout())})`);
  const lastSection = detailSections().at(-1);
  const viewportRect = detailViewport().getBoundingClientRect();
  detailViewport().scrollTop = detailViewport().scrollHeight;
  await waitFor(
    () => detailViewport().scrollTop > 0 &&
      lastSection.getBoundingClientRect().bottom <= viewportRect.bottom + 1,
    "the final long-detail section to be reachable by scrolling",
  );
  externalDetailAccessible = true;
  check(externalDetailAccessible,
    `the external detail remains fully accessible by vertical scrolling (${JSON.stringify(detailLayout())})`);
  check(detailViewport().scrollWidth <= detailViewport().clientWidth,
    `the detail has no horizontal overflow (${JSON.stringify(detailLayout())})`);
  detailViewport().scrollTop = 0;
  if (gitPackage) gitPackage.external = originalExternal;
  editor.versionManager.renderMain();
  await waitFor(
    () => Boolean(detailViewport().querySelector(".nce-vm-detail-name")),
    "the real Git detail to render again after the layout fixture",
  );
  await document.fonts?.ready;
  const shortHeaderRect = rectOf(document.querySelector(".nce-vm-detail-header"));
  const shortInstallationRect = rectOf(installationSection());
  check(shortInstallationRect.top >= shortHeaderRect.bottom,
    `the detail keeps its sections under the header (${JSON.stringify(detailLayout())})`);
  const installActionRect = rectOf(document.querySelector('[data-focus-key="vm-install-git"]'));
  const visibleViewportRect = rectOf(detailViewport());
  check(installActionRect.top >= visibleViewportRect.top - 1 &&
    installActionRect.bottom <= visibleViewportRect.bottom + 1,
  `the detail action remains visible and accessible (${JSON.stringify(detailLayout())})`);
  document.querySelector('[data-focus-key="vm-back"]').click();
  await waitFor(
    () => document.querySelectorAll('[data-focus-key="vm-details-git"]').length === 1,
    "the catalog to return after the short detail",
  );
  await nextFrame();

  const gearMenu = editor.contextMenuManager.registeredMenus.get("sidebar-settings");
  check(typeof gearMenu?.openVersionManager?.callback === "function", "the gear menu offers the Version Manager");
  check(document.querySelectorAll('[data-focus-key^="vm-nav-"]').length === 0, "reopening has no section navigation");
  check(Boolean(document.querySelector('[data-focus-key="vm-install-git"]')), "Available offers a real Git install action");
  check(!main().textContent.includes("Update"), "no fake update actions are offered");

  check(!document.querySelector('[data-focus-key="vm-sort"]'), "there is no sort control");
  const filterButtons = [...document.querySelectorAll('[data-focus-key^="vm-filter-"]')];
  check(filterButtons.length === 4, "the header keeps four category filters");
  check(!document.querySelector('[data-focus-key="vm-filter-runtimes"]'), "removed filters are gone");

  document.querySelector('[data-focus-key="vm-filter-languages"]').click();
  await nextFrame();
  check(main().textContent.includes("No language packages yet"), "empty categories stay honest");
  document.querySelector('[data-focus-key="vm-filter-tools"]').click();
  await nextFrame();
  check(Boolean(document.querySelector('[data-focus-key="vm-install-git"]')), "the Tools filter exposes Git");
  check(document.querySelector('[data-focus-key="vm-filter-all"]').getAttribute("aria-pressed") === "false", "the active filter is exposed");

  const availableToggle = document.querySelector('[data-focus-key="vm-collapse-available"]');
  const installedToggle = document.querySelector('[data-focus-key="vm-collapse-installed"]');
  check(Boolean(availableToggle), "the Available section exposes a collapse button");
  check(installedToggle === null, "the empty Installed section is not rendered at all");
  check(availableToggle.getAttribute("aria-expanded") === "true", "the Available section starts expanded");
  availableToggle.click();
  await nextFrame();
  check(document.querySelector('[data-focus-key="vm-collapse-available"]').getAttribute("aria-expanded") === "false", "the Available section collapses");
  check(document.getElementById("nce-vm-section-available").hidden === true, "the Available body is hidden");
  document.querySelector('[data-focus-key="vm-collapse-available"]').click();
  await nextFrame();
  check(document.getElementById("nce-vm-section-available").hidden === false, "the Available section expands again");

  // Every work surface that opens must dismiss the modal: quick panel modes,
  // sidebars and tabs all route through the same dismissal hooks.
  const reopen = async () => {
    editor.openVersionManager();
    await waitFor(() => !host().hidden, "the popup to reopen");
  };
  const expectClosed = (label) => waitFor(() => host().hidden, `${label} to close the popup`);
  const closePanel = () => editor.quickPanel.close({ notifyCancel: false, restoreFocus: false });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 240));
  const expectPanelFocus = (label) =>
    check(
      document.activeElement === editor.quickPanel.input,
      `${label} keeps focus after the popup finishes closing (active ${document.activeElement?.tagName}.${document.activeElement?.className}; panel open ${editor.quickPanel.isOpen()})`,
    );

  await reopen();
  editor.keyBinding.control_open_command();
  await expectClosed("the command palette");
  await settle();
  expectPanelFocus("the command palette");
  closePanel();

  await reopen();
  editor.goToLine.open();
  await expectClosed("Go to Line");
  await settle();
  expectPanelFocus("Go to Line");
  closePanel();

  await reopen();
  editor.sidebarManager.openMenu(editor.fileExplorer.id);
  await expectClosed("the explorer sidebar");

  await reopen();
  await editor.openSettings();
  await expectClosed("the settings tab");

  await reopen();
  await waitFor(
    () => document.querySelectorAll(".nce-vm-group-title").length === 1,
    "the catalog to survive the dismissal round-trip",
  );

  // Both themes must paint the backdrop from their own scrim token. The popup
  // is open here, so switching the theme exercises the live re-render too.
  const originalPreference = editor.themeManager.getPreference();
  const scrimPerTheme = {};
  for (const theme of ["light", "dark"]) {
    await editor.themeManager.setTheme(theme);
    await nextFrame();
    const themed = getComputedStyle(host());
    scrimPerTheme[theme] = themed.backgroundColor;
    check(
      document.documentElement.dataset.theme === theme,
      `the ${theme} theme is applied`,
    );
    check(
      themed.backgroundColor === SCRIM_TOKENS[theme],
      `the backdrop follows the ${theme} scrim token (got ${themed.backgroundColor})`,
    );
    check(
      themed.position === "fixed" && Number(themed.zIndex) === 55,
      `the ${theme} backdrop still covers and stacks above the editor`,
    );
    check(
      themed.backdropFilter === "none",
      `the ${theme} backdrop keeps the editor crisp`,
    );
  }
  check(
    scrimPerTheme.light !== scrimPerTheme.dark,
    "the two themes do not share one scrim value",
  );
  // Leave the runner on its original preference so later phases are unaffected.
  await editor.themeManager.setTheme(originalPreference);
  await nextFrame();

  return {
    opened: true,
    compactSize,
    dialogWidth: dialogRect.width,
    dialogHeight: dialogRect.height,
    blur: hostStyle.backdropFilter,
    dialogBlur: dialogStyle.backdropFilter,
    scrimTheme: activeTheme,
    scrimPerTheme,
    sectionsOrdered: true,
    noNavigation: true,
    versionFromBinary: true,
    searchWorks: true,
    externalZone: Boolean(externalZone),
    singleColumn: true,
    sectionsStacked: true,
    homepageLink: true,
    confirmationSpecific: true,
    uninstalled: true,
    escapeClosed: true,
    sidebarReopened: true,
    filtersWork: true,
    collapseWorks: true,
    paletteClosed: true,
    goToLineClosed: true,
    sidebarClosed: true,
    settingsTabClosed: true,
    shortDetailDiagnostic,
    externalDetailDiagnostic,
    externalDetailOverflows,
    externalDetailAccessible,
  };
};
