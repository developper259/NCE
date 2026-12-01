/**
 * Execution menu: the dropdown half of the Run split button.
 *
 * It renders a list of items the caller describes and reports the chosen id.
 * It knows nothing about running files: what an item means is the button's
 * business. That keeps the menu reusable for the running and idle states, which
 * show different actions but the same shape.
 *
 * Accessibility is built in rather than bolted on: the menu is a real menu with
 * roving focus, Escape closes it and returns focus, and the arrow keys move
 * between enabled items only.
 */

class ExecutionMenu {
  /**
   * @param {object} options
   * @param {() => void} options.onClose Called when the menu wants to close.
   */
  constructor({ onClose } = {}) {
    this.onClose = typeof onClose === "function" ? onClose : null;
    this.items = [];
    this.activeIndex = -1;

    this.element = document.createElement("div");
    this.element.className = "execution-menu";
    this.element.setAttribute("role", "menu");
    this.element.setAttribute("aria-label", "Execution actions");
    this.element.hidden = true;

    this.onKeyDown = (event) => this.handleKeyDown(event);
    this.element.addEventListener("keydown", this.onKeyDown);
  }

  get isOpen() {
    return this.element.hidden === false;
  }

  /**
   * Replace the items and render.
   *
   * An item is `{ id, label, icon, disabled, badge, separatorBefore, hint }`.
   * A disabled item is rendered but never focusable and never fires.
   */
  setItems(items) {
    this.items = Array.isArray(items) ? items.filter(Boolean) : [];
    this.render();
  }

  render() {
    this.element.replaceChildren();
    this.itemElements = [];

    for (const item of this.items) {
      if (item.separatorBefore) {
        const separator = document.createElement("div");
        separator.className = "execution-menu-separator";
        separator.setAttribute("role", "separator");
        this.element.appendChild(separator);
      }

      const button = document.createElement("button");
      button.type = "button";
      button.className = "execution-menu-item";
      button.dataset.actionId = item.id;
      button.setAttribute("role", "menuitem");
      button.disabled = item.disabled === true;
      if (item.disabled) button.setAttribute("aria-disabled", "true");
      if (item.hint) button.title = item.hint;

      const icon = document.createElement("i");
      icon.className = `fi ${item.icon || "fi-rr-play"} execution-menu-icon`;
      icon.setAttribute("aria-hidden", "true");

      const label = document.createElement("span");
      label.className = "execution-menu-label";
      label.textContent = item.label;

      button.append(icon, label);

      if (item.badge) {
        const badge = document.createElement("span");
        badge.className = "execution-menu-badge";
        badge.textContent = item.badge;
        button.appendChild(badge);
      }

      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (item.disabled) return;
        this.choose(item.id);
      });

      this.element.appendChild(button);
      this.itemElements.push(button);
    }

    this.activeIndex = -1;
  }

  /** Enabled items only, in visual order. */
  enabledElements() {
    return (this.itemElements || []).filter((element) => element.disabled !== true);
  }

  open(anchor) {
    if (this.isOpen) return true;
    this.element.hidden = false;
    this.element.dataset.open = "true";
    if (anchor?.parentElement && this.element.parentElement !== anchor.parentElement)
      anchor.parentElement.appendChild(this.element);
    this.position(anchor);
    this.focusFirst();
    return true;
  }

  close({ restoreFocus = false, anchor = null } = {}) {
    if (!this.isOpen) return false;
    this.element.hidden = true;
    delete this.element.dataset.open;
    this.activeIndex = -1;
    if (restoreFocus) anchor?.focus?.();
    return true;
  }

  /**
   * Keep the menu inside the window.
   *
   * It is anchored to the button's right edge and opens downward. If there is
   * not enough room below, it opens upward instead, so a short window never
   * clips the last item.
   */
  position(anchor) {
    if (!anchor?.getBoundingClientRect) return;
    const rect = anchor.getBoundingClientRect();
    const viewportHeight = window.innerHeight || 0;
    const viewportWidth = window.innerWidth || 0;
    const menuRect = this.element.getBoundingClientRect?.() || { width: 0, height: 0 };

    const spaceBelow = viewportHeight - rect.bottom;
    const openUpward = menuRect.height > 0 && spaceBelow < menuRect.height + 8;

    this.element.style.position = "fixed";
    this.element.style.right = `${Math.max(8, viewportWidth - rect.right)}px`;
    if (openUpward) {
      this.element.style.top = "auto";
      this.element.style.bottom = `${Math.max(8, viewportHeight - rect.top + 6)}px`;
    } else {
      this.element.style.bottom = "auto";
      this.element.style.top = `${Math.round(rect.bottom + 6)}px`;
    }
  }

  focusFirst() {
    const enabled = this.enabledElements();
    if (!enabled.length) return false;
    this.activeIndex = 0;
    enabled[0].focus();
    return true;
  }

  move(direction) {
    const enabled = this.enabledElements();
    if (!enabled.length) return false;
    const current = enabled.indexOf(document.activeElement);
    const next =
      current < 0
        ? direction > 0
          ? 0
          : enabled.length - 1
        : (current + direction + enabled.length) % enabled.length;
    this.activeIndex = next;
    enabled[next].focus();
    return true;
  }

  handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close({ restoreFocus: true, anchor: this.anchor });
      this.onClose?.();
      return true;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      return this.move(1);
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      return this.move(-1);
    }
    if (event.key === "Home") {
      event.preventDefault();
      return this.focusFirst();
    }
    if (event.key === "End") {
      event.preventDefault();
      const enabled = this.enabledElements();
      if (!enabled.length) return false;
      enabled[enabled.length - 1].focus();
      return true;
    }
    if (event.key === "Tab") {
      // Tabbing out of a menu closes it, rather than trapping focus.
      this.close();
      this.onClose?.();
      return false;
    }
    return false;
  }

  choose(id) {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item || item.disabled) return false;
    this.close();
    this.onClose?.();
    if (typeof this.onChoose === "function") this.onChoose(id, item);
    return true;
  }

  destroy() {
    this.element.removeEventListener?.("keydown", this.onKeyDown);
    this.element.remove?.();
  }
}

if (typeof window !== "undefined") window.ExecutionMenu = ExecutionMenu;
