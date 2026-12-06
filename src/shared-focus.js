"use strict";

// ---------- Shared focus: one entry in focus, followed by every open view ----------
// A tiny bus with no DOM. The Local graph, World graph, Family tree and Timeline each subscribe while they are open and
// call set() when the user chooses a character inside them. `source` names the view the choice came from, so that view
// does not animate itself again. While the views are unlinked, set() only remembers the choice: nobody is told, and
// linking again brings every view to the last choice.

function createSharedFocus({ linked = true, onLinkedChange } = {}) {
  let current = { path: "", source: "" };
  let on = linked !== false;
  let notifying = false;
  const watchers = new Set(), linkWatchers = new Set();
  const tell = (set, payload) => {
    for (const fn of Array.from(set)) {
      try { fn(payload); } catch (error) { if (typeof console !== "undefined") console.error("Lorebook: shared focus listener failed", error); }
    }
  };
  const bus = {
    get linked() { return on; },
    get() { return { path: current.path, source: current.source }; },
    set(path, source) {
      const next = typeof path === "string" ? path : "";
      if (!next || notifying) return false;
      current = { path: next, source: typeof source === "string" ? source : "" };
      if (!on) return false;
      notifying = true;
      try { tell(watchers, bus.get()); } finally { notifying = false; }
      return true;
    },
    subscribe(fn) {
      if (typeof fn !== "function") return () => {};
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
    setLinked(value) {
      const next = !!value;
      if (next === on) return on;
      on = next;
      if (typeof onLinkedChange === "function") { try { onLinkedChange(on); } catch (error) { if (typeof console !== "undefined") console.error("Lorebook: could not keep the link setting", error); } }
      tell(linkWatchers, on);
      // linking again: every view comes to the last choice
      if (on && current.path) bus.set(current.path, "link");
      return on;
    },
    subscribeLinked(fn) {
      if (typeof fn !== "function") return () => {};
      linkWatchers.add(fn);
      return () => { linkWatchers.delete(fn); };
    },
  };
  return bus;
}

// The views follow characters only: a faction or a place in focus is left alone by them.
function isCharacterCategory(category) {
  const first = Array.isArray(category) ? category.flat(Infinity)[0] : category;
  return String(first ?? "").trim().toLowerCase() === "character";
}

// A view's pan to a point that is off screen. `view` is { x, y, k } (the screen position of the origin and the zoom),
// `point` a place in the picture, `stage` { w, h }. Returns the view to move to, or null when the point is already
// comfortably in sight. The zoom only rises, and only to a gentle minimum, so a far-away picture can be read.
function panToPoint(view, point, stage, { margin = 80, minZoom = 0.6, maxZoom = 1.2 } = {}) {
  if (!view || !point || !stage || !(stage.w > 0) || !(stage.h > 0)) return null;
  const sx = view.x + point.x * view.k, sy = view.y + point.y * view.k;
  const inside = sx >= margin && sx <= stage.w - margin && sy >= margin && sy <= stage.h - margin;
  if (inside) return null;
  const k = view.k < minZoom ? Math.min(minZoom, maxZoom) : view.k;
  return { x: stage.w / 2 - point.x * k, y: stage.h / 2 - point.y * k, k };
}

module.exports = { createSharedFocus, isCharacterCategory, panToPoint };
