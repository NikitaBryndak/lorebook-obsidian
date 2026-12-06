"use strict";

const { azurLoreDate, LORE_DATE_FORMAT, loreDateValue, loreRangeEnd, validLoreDate } = require("./calendar");

function azurEntryAsOf(fm, year) {
  if (year == null) return true;
  const start = azurLoreDate(fm?.start);
  return !start || start.ordinal <= loreRangeEnd(year);
}

// Empty fields clear a filter. Invalid dates leave it in place.
function azurDateFilterValue(value) {
  if (!String(value ?? "").trim()) return null;
  return validLoreDate(value) ? loreDateValue(value) : undefined;
}

function azurWatchV2(view, refresh) {
  const doc = view.contentEl.ownerDocument;
  const Observer = doc.defaultView?.MutationObserver;
  if (!Observer) return;
  const root = doc.documentElement;
  let enabled = root.classList.contains("lorebook-v2");
  const watcher = new Observer(() => {
    const next = root.classList.contains("lorebook-v2");
    if (next === enabled) return;
    enabled = next;
    refresh();
  });
  watcher.observe(root, { attributeFilter: ["class"] });
  view.register(() => watcher.disconnect());
}

let foldableHeaderCount = 0;

function azurFoldViewHeader(view, plugin, root, header, { key = view.getViewType(), panels = [], onToggle } = {}) {
  const id = header.id || `azur-view-controls-${++foldableHeaderCount}`;
  header.id = id;
  const makeButton = (parent, label, icon, expanded) => parent.createEl("button", {
    cls: "azur-view-header-toggle", text: icon,
    attr: { type: "button", "aria-label": label, title: label, "aria-controls": id, "aria-expanded": String(expanded) },
  });
  const fold = makeButton(header, "Hide controls", "⌃", true);
  const overlay = root.createDiv({ cls: "azur-view-restore" });
  root.prepend(overlay);
  const show = makeButton(overlay, "Show controls", "⌄", false);
  header.addClass("azur-view-foldable-header", "azur-view-control-panel");
  for (const panel of panels) panel.addClass("azur-view-control-panel");

  function display(folded) {
    root.classList.toggle("azur-view-controls-folded", folded);
    overlay.hidden = !folded;
  }
  function toggle(folded) {
    display(folded);
    (folded ? show : fold).focus({ preventScroll: true });
    onToggle?.(folded);
    if (!plugin.settings) return;
    plugin.settings.foldedViewHeaders = { ...plugin.settings.foldedViewHeaders, [key]: folded };
    Promise.resolve(plugin.saveSettings?.()).catch((error) => console.error("Lorebook: could not save folded controls", error));
  }
  fold.addEventListener("click", () => toggle(true));
  show.addEventListener("click", () => toggle(false));
  display(plugin.settings?.foldedViewHeaders?.[key] === true);
}

// ---------- filters stay out of the way ----------
// A "Filters" button that carries a count of what is switched on, and a panel that stays folded until it is
// pressed. Every view keeps its search and its main actions in view; the rest of the controls sit behind this.
function azurFilterToggle(parent, panel, cls) {
  const b = parent.createEl("button", { cls: cls || "", attr: { type: "button", "aria-expanded": "false", "aria-label": "Filters" } });
  b.createSpan({ text: "Filters" });
  const badge = b.createSpan({ cls: "azur-filter-count" });
  panel.classList.add("azur-fold");
  const open = (on) => { panel.classList.toggle("is-open", on); b.classList.toggle("is-on", on); b.setAttribute("aria-expanded", String(on)); };
  b.addEventListener("click", () => open(!panel.classList.contains("is-open")));
  return {
    button: b, open,
    setCount: (n) => { badge.textContent = n ? String(n) : ""; b.setAttribute("aria-label", n ? "Filters, " + n + " on" : "Filters"); },
  };
}

// A date field and a year slider thumb for each end of a window.
function azurYearInputs(parent) {
  const date = (label) => {
    const field = parent.createEl("label", { cls: "azur-wg-yearfield" });
    field.createSpan({ cls: "azur-wg-chiplabel", text: label });
    return field.createEl("input", { cls: "azur-wg-yearnum", type: "text",
      attr: { "aria-label": label + " date", title: LORE_DATE_FORMAT, spellcheck: "false" } });
  };
  const nFrom = date("From");
  const dual = parent.createDiv({ cls: "azur-wg-dual" });
  dual.createDiv({ cls: "azur-wg-dualtrack" });
  const fill = dual.createDiv({ cls: "azur-wg-dualfill" });
  const thumb = (label) => dual.createEl("input", { cls: "azur-wg-range", type: "range", attr: { "aria-label": label + " year slider" } });
  const lo = thumb("From"), hi = thumb("To");
  const nTo = date("To");
  const sync = ({ min, max }, from, to) => {
    const span = Math.max(1, max - min);
    for (const slider of [lo, hi]) {
      slider.min = String(min);
      slider.max = String(max);
    }
    lo.value = String(from);
    hi.value = String(to);
    fill.style.left = ((from - min) / span) * 100 + "%";
    fill.style.width = ((to - from) / span) * 100 + "%";
    // When the thumbs overlap, keep the thumb that can move towards the middle on top.
    hi.style.zIndex = "2";
    lo.style.zIndex = from > min + span / 2 ? "3" : "1";
  };
  return { lo, hi, nFrom, nTo, sync };
}

// ---------- touch helpers ----------
// A phone has no hover and no wheel: pictures and charts are zoomed by pinching.
function azurIsTouch() {
  try { return !!(window.matchMedia && window.matchMedia("(hover: none)").matches); } catch (e) { return false; }
}
// Two-finger pinch on an element. onPinch(factor, centreX, centreY) is called for every small step,
// with the factor relative to the previous step. reg is the view's registerDomEvent.
function azurPinch(el, onPinch, reg) {
  let last = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  reg(el, "touchstart", (e) => { last = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  reg(el, "touchmove", (e) => {
    if (e.touches.length !== 2 || !last) return;
    e.preventDefault();
    const d = dist(e.touches);
    if (d > 0) onPinch(d / last, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
    last = d;
  }, { passive: false });
  reg(el, "touchend", (e) => { last = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  reg(el, "touchcancel", () => { last = 0; }, { passive: true });
}

module.exports = {
  azurEntryAsOf,
  azurWatchV2,
  azurFoldViewHeader,
  azurDateFilterValue,
  azurFilterToggle,
  azurYearInputs,
  azurIsTouch,
  azurPinch,
};
