/** Compact package card used by the Installed and Available sections. */
class VersionManagerPackageCard {
  static render(packageInfo, manager) {
    const installed = VersionManagerModel.isInstalled(packageInfo);
    const state = VersionManagerModel.installationState(packageInfo, manager.operations);
    const version = VersionManagerModel.packageVersion(packageInfo);
    let badge = state;
    if (!installed && state === "not-installed") badge = packageInfo.supported ? "available" : "unavailable";

    const card = VersionManagerUI.element("article", "nce-vm-card");
    if (installed) card.classList.add("nce-vm-card-installed");

    const open = document.createElement("button");
    open.type = "button";
    open.className = "nce-vm-card-main";
    open.dataset.focusKey = `vm-details-${packageInfo.id}`;
    open.setAttribute("aria-label", `Open ${packageInfo.name} details`);

    const top = VersionManagerUI.element("span", "nce-vm-card-top");
    const icon = VersionManagerUI.element("span", "nce-vm-card-icon");
    icon.appendChild(VersionManagerUI.icon(packageInfo.icon));
    top.append(icon, VersionManagerUI.badge(badge));

    const name = VersionManagerUI.element("span", "nce-vm-card-name", packageInfo.name);
    const description = VersionManagerUI.element("span", "nce-vm-card-description", packageInfo.description);
    const meta = VersionManagerUI.element("span", "nce-vm-card-meta");
    // A language bundles several components at different versions, so it has no
    // single version to show. It used to print an em dash there, which reads as
    // missing data; the count says what the entry actually is.
    const versionLabel = version
      || (packageInfo.componentCount
        ? `${packageInfo.componentCount} components`
        : "—");
    meta.append(
      VersionManagerUI.element("span", "nce-vm-card-category", VersionManagerModel.categorySummary(packageInfo)),
      VersionManagerUI.element("span", "nce-vm-card-version", versionLabel),
    );
    open.append(top, name, description, meta);
    open.addEventListener("click", () => manager.openDetail(packageInfo.id));

    const foot = VersionManagerUI.element("div", "nce-vm-card-foot");
    if (state === "installing") {
      foot.appendChild(VersionManagerUI.button("Cancel install", () => manager.cancelOperation(packageInfo.id), {
        className: "nce-vm-button nce-vm-card-action",
        focusKey: `vm-row-cancel-${packageInfo.id}`,
        icon: "fi-rr-cross-small",
      }));
    } else if (state === "uninstalling") {
      foot.appendChild(VersionManagerUI.element("span", "nce-vm-card-hint", "Uninstalling…"));
    } else if (packageInfo.kind === "language") {
      // A language entry installs its whole environment in one grouped apply.
      // The card must never offer the per-package install path: that path takes
      // a package id, and the language has no package of its own.
      if (installed) {
        foot.append(
          VersionManagerUI.element("span", "nce-vm-card-hint", "Managed by NCE"),
          VersionManagerUI.button("Manage", () => manager.openDetail(packageInfo.id), {
            className: "nce-vm-button nce-vm-card-action",
            focusKey: `vm-manage-${packageInfo.id}`,
          }),
        );
      } else if (!packageInfo.supported) {
        foot.appendChild(VersionManagerUI.element("span", "nce-vm-card-hint", "Not available on this platform"));
      } else {
        // Same label as every package card. The environment's name is already
        // the card title, and repeating it here made this button 243px wide in
        // a 248px foot, against 84px for "Install" on a package card.
        foot.appendChild(VersionManagerUI.button("Install", () => manager.installFullLanguage(packageInfo.id), {
          className: "nce-vm-button nce-vm-button-primary nce-vm-card-action",
          focusKey: `vm-install-${packageInfo.id}`,
          icon: "fi-rr-download",
        }));
      }
    } else if (!installed && packageInfo.supported && packageInfo.capabilities.includes("install")) {
      foot.appendChild(VersionManagerUI.button("Install", () => manager.install(packageInfo.id), {
        className: "nce-vm-button nce-vm-button-primary nce-vm-card-action",
        focusKey: `vm-install-${packageInfo.id}`,
        icon: "fi-rr-download",
      }));
    } else if (!installed && !packageInfo.supported) {
      foot.appendChild(VersionManagerUI.element("span", "nce-vm-card-hint", "Not available on this platform"));
    } else if (installed) {
      foot.append(
        VersionManagerUI.element("span", "nce-vm-card-hint", "Managed by NCE"),
        VersionManagerUI.button("Manage", () => manager.openDetail(packageInfo.id), {
          className: "nce-vm-button nce-vm-card-action",
          focusKey: `vm-manage-${packageInfo.id}`,
        }),
      );
    } else {
      foot.appendChild(VersionManagerUI.element("span", "nce-vm-card-hint", "Managed by NCE"));
    }

    card.append(open, foot);
    return card;
  }
}
