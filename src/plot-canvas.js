"use strict";

const { setIcon } = require("obsidian");
const { NODE_TYPES } = require("./plot-graph");
const { graphDrag, graphFit, graphZoom } = require("./graph-core");

const NS = "http://www.w3.org/2000/svg";
let canvases = 0;

function svg(parent, tag, attrs = {}) {
  const element = parent.ownerDocument.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  parent.appendChild(element);
  return element;
}

function cardEdge(node, dx, dy) {
  const scale = (node.size / 2 + 2) / (Math.max(Math.abs(dx), Math.abs(dy)) || 1);
  return [node.x + dx * scale, node.y + dy * scale];
}

function edgePath(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const [x1, y1] = cardEdge(a, dx, dy), [x2, y2] = cardEdge(b, -dx, -dy);
  return { d: `M ${x1} ${y1} L ${x2} ${y2}`, x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 6 };
}

class PlotCanvas {
  constructor(stage, handlers) {
    this.stage = stage;
    this.handlers = handlers;
    this.camera = { x: 0, y: 0, k: 1 };
    this.autoFit = true;
    this.pointers = new Map();
    this.layer = stage.createDiv({ cls: "azur-pg-world" });
    this.lines = svg(this.layer, "svg", { class: "azur-pg-lines", "aria-hidden": "true" });
    this.marker = `azur-pg-arrow-${++canvases}`;
    const defs = svg(this.lines, "defs");
    const marker = svg(defs, "marker", { id: this.marker, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
    svg(marker, "path", { d: "M 0 1 L 9 5 L 0 9 L 2.5 5 Z", class: "azur-pg-arrowhead" });
    this.paths = svg(this.lines, "g");
    this.cards = this.layer.createDiv({ cls: "azur-pg-cards" });
    this.installInput();
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => { if (this.autoFit) this.fit(); });
      this.observer.observe(stage);
    }
  }

  destroy() { this.observer?.disconnect(); }

  draw(nodes, edges, fit = true) {
    const focused = this.stage.ownerDocument.activeElement?.dataset?.plotPath;
    this.nodes = nodes;
    this.paths.replaceChildren();
    this.nodeEls ||= new Map();
    for (const [path, element] of this.nodeEls) if (!nodes.has(path)) { element.remove(); this.nodeEls.delete(path); }
    this.hoverEdge = null;
    this.edgeEls = [];
    for (const pair of edges) {
      const relation = pair.primary;
      const group = svg(this.paths, "g", { class: `azur-pg-edge azur-pg-edge-${relation.tone}` });
      const line = svg(group, "path", { class: "azur-pg-line", fill: "none" });
      const hit = svg(group, "path", { class: "azur-pg-edge-hit", fill: "none" });
      const arrows = pair.links.filter((link) => link.tone === relation.tone && link.arrow);
      if (arrows.some((link) => link.from === pair.a)) line.setAttribute("marker-end", `url(#${this.marker})`);
      if (arrows.some((link) => link.from === pair.b)) line.setAttribute("marker-start", `url(#${this.marker})`);
      const label = svg(group, "text", { class: "azur-pg-edge-word", "text-anchor": "middle" });
      label.textContent = relation.label;
      svg(group, "title").textContent = [...new Set(pair.links.map((link) => link.label))].join(" · ");
      hit.addEventListener("pointerenter", () => { this.hoverEdge = pair.id; this.highlight(); });
      hit.addEventListener("pointerleave", () => { this.hoverEdge = null; this.highlight(); });
      this.edgeEls.push({ pair, group, line, hit, label });
    }
    for (const node of nodes.values()) {
      const design = NODE_TYPES[node.kind];
      const image = this.handlers.portrait(node);
      const label = `${node.name} · ${design.label}${node.order ? ` ${node.order} in story order` : ""}`;
      const existing = this.nodeEls.get(node.path);
      if (existing?.title === label && existing.dataset.portrait === image) continue;
      existing?.remove();
      const button = this.cards.createEl("button", { cls: `azur-pg-node azur-pg-${node.kind}`, attr: { type: "button", "aria-pressed": "false", "aria-label": label } });
      button.dataset.plotPath = node.path;
      button.dataset.portrait = image;
      button.style.setProperty("--pg-node-color", design.color);
      button.style.setProperty("--pg-node-size", `${node.size}px`);
      button.style.setProperty("--pg-caption-width", `${node.width}px`);
      button.title = label;
      const sigil = button.createSpan({ cls: "azur-pg-node-icon", attr: { "aria-hidden": "true" } });
      if (image) {
        const imageEl = sigil.createEl("img", { attr: { alt: "", src: image } });
        imageEl.addEventListener("error", () => { imageEl.remove(); setIcon(sigil, design.icon); }, { once: true });
      } else if (node.order) sigil.createSpan({ cls: "azur-pg-node-order", text: String(node.order) });
      else setIcon(sigil, design.icon);
      button.createSpan({ cls: "azur-pg-node-name", text: node.name, attr: { "aria-hidden": "true" } });
      const latest = () => this.nodes.get(node.path) || node;
      button.addEventListener("click", (event) => {
        if (this.dragged) { this.dragged = false; return; }
        if (event.ctrlKey || event.metaKey) this.handlers.open(latest());
        else this.handlers.select(latest());
      });
      button.addEventListener("dblclick", () => { if (!this.linking) this.handlers.open(latest()); });
      button.addEventListener("contextmenu", (event) => { event.preventDefault(); this.handlers.menu(latest(), event); });
      button.addEventListener("pointerenter", () => { this.hover = node.path; this.highlight(); });
      button.addEventListener("pointerleave", () => { this.hover = ""; this.highlight(); });
      button.addEventListener("focus", () => this.revealFocused(latest()));
      this.nodeEls.set(node.path, button);
    }
    this.place();
    this.highlight();
    if (fit && this.autoFit) this.fit();
    if (focused) this.nodeEls.get(focused)?.focus({ preventScroll: true });
  }

  place() {
    for (const node of this.nodes.values()) {
      this.nodeEls.get(node.path).style.transform = `translate(${node.x - node.size / 2}px, ${node.y - node.size / 2}px)`;
    }
    for (const { pair, line, hit, label } of this.edgeEls) {
      const { d, x, y } = edgePath(this.nodes.get(pair.a), this.nodes.get(pair.b));
      line.setAttribute("d", d);
      hit.setAttribute("d", d);
      label.setAttribute("x", x);
      label.setAttribute("y", y);
    }
  }

  options({ selected, query, labels, linking }) {
    this.selected = selected;
    this.query = query.trim().toLocaleLowerCase();
    this.labels = labels;
    this.linking = linking;
    this.stage.classList.toggle("is-linking", linking);
    this.highlight();
  }

  highlight() {
    if (!this.nodeEls) return;
    const linked = this.hover || this.selected;
    const matches = new Set(Array.from(this.nodes.values()).filter((node) => !this.query || node.name.toLocaleLowerCase().includes(this.query)).map((node) => node.path));
    for (const [path, el] of this.nodeEls) {
      el.setAttribute("aria-pressed", String(this.selected === path));
      el.classList.toggle("is-dim", !matches.has(path));
      el.classList.toggle("is-match", !!this.query && matches.has(path));
    }
    const local = this.edgeEls.filter(({ pair }) => pair.a === linked || pair.b === linked).length;
    for (const { pair, group } of this.edgeEls) {
      const hovered = this.hoverEdge === pair.id;
      const connected = pair.a === linked || pair.b === linked;
      const active = hovered || connected;
      group.classList.toggle("is-active", active);
      group.classList.toggle("is-dim", !matches.has(pair.a) && !matches.has(pair.b));
      group.classList.toggle("show-word", this.labels && (hovered || !this.hoverEdge && !!this.hover && connected && local <= 3));
    }
  }

  apply() {
    const { x, y, k } = this.camera;
    this.layer.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    this.highlight();
  }

  fit() {
    if (!this.nodes?.size || !this.stage.clientWidth || !this.stage.clientHeight) return;
    let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
    for (const { x, y, width, height, size } of this.nodes.values()) {
      x1 = Math.min(x1, x - width / 2); x2 = Math.max(x2, x + width / 2);
      y1 = Math.min(y1, y - size / 2); y2 = Math.max(y2, y + height - size / 2);
    }
    const width = this.stage.clientWidth, height = this.stage.clientHeight;
    this.autoFit = true;
    this.camera = graphFit({ minX: x1, minY: y1, maxX: x2, maxY: y2 }, { width, height }, { paddingX: 68, paddingY: 86, min: .20, max: 1.15 });
    this.apply();
  }

  revealFocused(node) {
    const { x, y, k } = this.camera;
    if (node.x * k + x < 25 || node.x * k + x > this.stage.clientWidth - 25 || node.y * k + y < 30 || node.y * k + y > this.stage.clientHeight - 30) {
      this.centre(node, k);
    }
  }

  centre(node, k = Math.max(.88, this.camera.k)) {
    if (!node) return;
    this.autoFit = false;
    this.camera = { x: this.stage.clientWidth / 2 - node.x * k, y: this.stage.clientHeight / 2 - node.y * k, k };
    this.apply();
  }

  zoom(factor, x = this.stage.clientWidth / 2, y = this.stage.clientHeight / 2) {
    this.autoFit = false;
    this.camera = graphZoom(this.camera, factor, x, y, .18, 2.8);
    this.apply();
  }

  installInput() {
    const { stage } = this;
    stage.addEventListener("wheel", (event) => {
      if (event.target.closest(".azur-pg-overlay")) return;
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      this.zoom(Math.exp(-event.deltaY * (event.ctrlKey ? .008 : .0019)), event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });
    stage.addEventListener("keydown", (event) => {
      if (event.target !== stage) return;
      if (event.key === "+" || event.key === "=") this.zoom(1.22);
      else if (event.key === "-") this.zoom(1 / 1.22);
      else if (event.key === "0") this.fit();
      else if (event.key.startsWith("Arrow")) {
        this.autoFit = false;
        this.camera.x += ({ ArrowLeft: 48, ArrowRight: -48 })[event.key] || 0;
        this.camera.y += ({ ArrowUp: 48, ArrowDown: -48 })[event.key] || 0;
        this.apply();
      } else return;
      event.preventDefault();
    });
    const coordinates = (event) => ({ x: event.clientX, y: event.clientY });
    const pinch = () => {
      const [a, b] = this.pointers.values();
      const rect = stage.getBoundingClientRect();
      return [Math.hypot(a.x - b.x, a.y - b.y), (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top];
    };
    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest(".azur-pg-overlay")) return;
      this.dragged = false;
      this.pointers.set(event.pointerId, coordinates(event));
      if (this.pointers.size === 2) {
        this.gesture = null;
        this.pinch = pinch();
        for (const id of this.pointers.keys()) stage.setPointerCapture(id);
        return;
      }
      if (this.pointers.size > 1) return;
      const id = event.target.closest(".azur-pg-node")?.dataset.plotPath;
      if (this.linking && id) return;
      const node = this.nodes?.get(id);
      const { x, y } = node || this.camera;
      this.gesture = { id: event.pointerId, node, x: event.clientX, y: event.clientY, start: { x, y } };
    });
    stage.addEventListener("pointermove", (event) => {
      if (!this.pointers.has(event.pointerId)) return;
      this.pointers.set(event.pointerId, coordinates(event));
      if (this.pointers.size === 2 && this.pinch) {
        const next = pinch();
        if (this.pinch[0] > 0) this.zoom(next[0] / this.pinch[0], next[1], next[2]);
        this.pinch = next;
        return;
      }
      const g = this.gesture;
      if (!g || g.id !== event.pointerId) return;
      const x = event.clientX - g.x, y = event.clientY - g.y;
      if (!this.dragged && Math.hypot(x, y) < 5) return;
      if (!this.dragged) stage.setPointerCapture(event.pointerId);
      this.dragged = true;
      this.autoFit = false;
      if (g.node) { Object.assign(g.node, graphDrag(g.start, x, y, this.camera.k)); this.place(); }
      else { Object.assign(this.camera, graphDrag(g.start, x, y)); this.apply(); }
    });
    const finish = (event) => {
      this.pointers.delete(event.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      const g = this.gesture;
      if (g?.id !== event.pointerId) return;
      if (g.node && this.dragged) this.handlers.pin(g.node);
      this.gesture = null;
    };
    stage.addEventListener("pointerup", finish);
    stage.addEventListener("pointercancel", finish);
    stage.addEventListener("pointerleave", (event) => { if (!stage.hasPointerCapture(event.pointerId)) finish(event); });
  }
}

module.exports = { PlotCanvas, edgePath };
