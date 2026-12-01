"use strict";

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
  azurFilterToggle,
  azurIsTouch,
  azurPinch,
};
