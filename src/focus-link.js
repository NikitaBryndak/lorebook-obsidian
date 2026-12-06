"use strict";

const { createSharedFocus, isCharacterCategory } = require("./shared-focus");
const { azurPathVisible } = require("./privacy-model");
const { azurIsEntryFm } = require("./world-scope");

// ---------- Shared focus, the Obsidian side ----------
// The plugin owns one bus (plugin.sharedFocus, see shared-focus.js). This file starts it, turns the note you open into
// a focus, and gives each view its "Linked" toggle and its subscription.

function azurSharedFocus(plugin) {
  const bus = createSharedFocus({
    linked: !plugin.settings || plugin.settings.linkViews !== false,
    onLinkedChange: (on) => {
      if (!plugin.settings) return;
      plugin.settings.linkViews = on;
      Promise.resolve(plugin.saveSettings && plugin.saveSettings()).catch((error) => console.error("Lorebook: could not save the link setting", error));
    },
  });
  plugin.sharedFocus = bus;
  const app = plugin.app;
  if (app && app.workspace && typeof app.workspace.on === "function") {
    // Opening a note (or moving to its tab) puts that entry in focus; each view decides whether it follows it.
    plugin.registerEvent(app.workspace.on("file-open", (file) => {
      try {
        if (!file || file.extension !== "md" || !azurPathVisible(file.path)) return;
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        if (azurIsEntryFm(fm) && isCharacterCategory(fm.category) && file.path !== bus.get().path) bus.set(file.path, "note");
      } catch (error) { console.error("Lorebook: shared focus could not follow the open note", error); }
    }));
  }
  return bus;
}

// Tell the other views that the user chose this entry. Never throws.
function azurBroadcastFocus(plugin, path, source) {
  try { return !!(plugin && plugin.sharedFocus && path && plugin.sharedFocus.set(path, source)); }
  catch (error) { console.error("Lorebook: shared focus failed", error); return false; }
}

// The entry the other views are focused on, or "" while the views are not linked.
function azurLinkedFocus(plugin) {
  const bus = plugin && plugin.sharedFocus;
  return bus && bus.linked ? bus.get().path : "";
}

// Motion is off when the look says so (`lb2-still`) or the system asks for reduced motion: views then jump, not glide.
function azurMotionOn(element) {
  try {
    const doc = element?.ownerDocument || document;
    if (doc.body.classList.contains("lb2-still")) return false;
    return !doc.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (error) { return true; }
}

// Puts the "Linked" toggle in a toolbar and starts listening. `id` names the view, so its own choices are not answered
// with a second animation. Returns a function that stops both; call it when the view closes.
function azurFocusLink(view, plugin, { id, onFocus, onUnlink, toolbar, cls }) {
  const bus = plugin && plugin.sharedFocus;
  if (!bus) return () => {};
  const stops = [];
  if (toolbar) {
    const button = toolbar.createEl("button", {
      cls: (cls ? cls + " " : "") + "azur-linkbtn",
      attr: { type: "button", "aria-label": "Link selection across views", title: "When linked, choosing a character in one view brings the other open views to them." },
    });
    button.createSpan({ cls: "azur-linkbtn-mark", attr: { "aria-hidden": "true" } });
    button.createSpan({ cls: "azur-linkbtn-text", text: "Linked" });
    const sync = (on) => { button.setAttribute("aria-pressed", String(!!on)); button.classList.toggle("is-on", !!on); };
    sync(bus.linked);
    button.addEventListener("click", () => bus.setLinked(!bus.linked));
    stops.push(bus.subscribeLinked(sync));
  }
  stops.push(bus.subscribe((focus) => { if (focus.source !== id) onFocus(focus); }));
  if (onUnlink) stops.push(bus.subscribeLinked((linked) => { if (!linked) onUnlink(); }));
  let done = false;
  const stop = () => { if (done) return; done = true; while (stops.length) stops.pop()(); };
  if (view && typeof view.register === "function") view.register(stop);
  return stop;
}

module.exports = { azurSharedFocus, azurBroadcastFocus, azurLinkedFocus, azurFocusLink, azurMotionOn };
