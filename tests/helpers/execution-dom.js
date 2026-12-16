/**
 * A small DOM stand-in for the execution UI tests.
 *
 * The real components build elements, set attributes, listen for clicks and
 * read bounding boxes. This fake supports exactly those operations, so the
 * tests exercise the components' own logic without a browser.
 */

class FakeClassList {
  constructor(element) {
    this.element = element;
  }

  get values() {
    return String(this.element.className || "").split(/\s+/).filter(Boolean);
  }

  contains(name) {
    return this.values.includes(name);
  }

  // Real classList.toggle(name, force): add when force is truthy, remove
  // otherwise. Used by code that switches classes from state.
  toggle(name, force) {
    const has = this.contains(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next === has) return has;
    const values = this.values;
    if (next) values.push(name);
    else values.splice(values.indexOf(name), 1);
    this.element.className = values.join(" ");
    return next;
  }
}

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.parentElement = null;
    this.value = "";
    this.title = "";
    this.type = "";
    this.placeholder = "";
    this.spellcheck = true;
    this.autocomplete = "";
    this.classList = new FakeClassList(this);
    this.focused = false;
  }

  get id() {
    return this.attributes.get("id") || "";
  }

  set id(value) {
    this.setAttribute("id", value);
  }

  addEventListener(type, callback) {
    const set = this.listeners.get(type) || new Set();
    set.add(callback);
    this.listeners.set(type, set);
  }

  removeEventListener(type, callback) {
    this.listeners.get(type)?.delete(callback);
  }

  /** Fire a listener the way a browser would, returning whether it ran. */
  dispatch(type, event = {}) {
    const set = this.listeners.get(type);
    if (!set || !set.size) return false;
    const payload = {
      type,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...event,
    };
    for (const callback of [...set]) callback(payload);
    return true;
  }

  click() {
    if (this.disabled) return false;
    return this.dispatch("click");
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  append(...children) {
    for (const child of children) this.appendChild(child);
  }

  appendChild(child) {
    if (!child) return child;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  remove() {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }

  contains(candidate) {
    if (candidate === this) return true;
    return this.children.some((child) => child.contains?.(candidate));
  }

  focus() {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  select() {
    this.selected = true;
  }

  getBoundingClientRect() {
    return this.rect || { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  }

  /** Every descendant matching a predicate, in document order. */
  findAll(predicate) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (predicate(child)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  /** The first descendant with the given class. */
  byClass(name) {
    return this.findAll((node) => node.classList.contains(name))[0] || null;
  }

  /** Every descendant with the given class. */
  allByClass(name) {
    return this.findAll((node) => node.classList.contains(name));
  }

  /** The first descendant with the given data-action-id. */
  byAction(id) {
    return this.findAll((node) => node.dataset?.actionId === id)[0] || null;
  }
}

/** A document whose body and querySelector behave like the real ones. */
function createDocument() {
  const document = {
    body: new FakeElement("body"),
    activeElement: null,
    listeners: new Map(),
    createElement(tagName) {
      const element = new FakeElement(tagName);
      element.ownerDocument = document;
      return element;
    },
    addEventListener(type, callback) {
      const set = document.listeners.get(type) || new Set();
      set.add(callback);
      document.listeners.set(type, set);
    },
    removeEventListener(type, callback) {
      document.listeners.get(type)?.delete(callback);
    },
    dispatch(type, event = {}) {
      const set = document.listeners.get(type);
      if (!set) return false;
      const payload = { type, target: null, preventDefault() {}, stopPropagation() {}, ...event };
      for (const callback of [...set]) callback(payload);
      return true;
    },
    querySelector(selector) {
      if (selector === ".editor-actions") return document.body.byClass("editor-actions");
      if (selector === ".file-manager .tab-strip-actions")
        return document.body.byClass("tab-strip-actions");
      return null;
    },
  };
  document.body.ownerDocument = document;
  return document;
}

/** A window with a viewport big enough for the menu-positioning tests. */
function createWindow({ innerWidth = 1280, innerHeight = 800 } = {}) {
  return { innerWidth, innerHeight };
}

/** A file node shaped like the editor's active file. */
function fileNode(overrides = {}) {
  return {
    id: 1,
    name: "main.py",
    path: "/project/main.py",
    language: "python",
    isSaved: true,
    isPicture: false,
    type: "file",
    ...overrides,
  };
}

module.exports = {
  FakeElement,
  createDocument,
  createWindow,
  fileNode,
};
