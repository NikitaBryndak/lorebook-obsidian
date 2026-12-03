"use strict";

const { emptyPeriod, groupRelationships, hasYears } = require("./relationship-editor");
const { OWNERSHIP_KEY, ITEM_LINKS_KEY, RELATIONSHIP_LABELS, relationshipPeriodText } = require("./relationship-history");

function button(parent, text, action, cls) {
  const control = parent.createEl("button", { text, cls, attr: { type: "button" } });
  control.addEventListener("click", action);
  return control;
}

function select(parent, label, choices, value, change, visibleLabel = false) {
  const wrapper = visibleLabel ? parent.createEl("label", { cls: "azur-relationship-control" }) : parent;
  if (visibleLabel) wrapper.createSpan({ text: label });
  const control = wrapper.createEl("select", { attr: { "aria-label": label } });
  for (const [id, text] of choices) control.createEl("option", { value: id, text });
  control.value = value;
  control.addEventListener("change", () => change(control.value));
  return control;
}

function mountRelationships(body, options) {
  const { cards, keys, identify, nameOf, chooseLink, canDate, incomingFor, incoming, sourceName, details, setBadge } = options;
  const { ownerMode, factionKey, itemMode } = options;
  const fixedKey = ownerMode ? OWNERSHIP_KEY : itemMode ? ITEM_LINKS_KEY : factionKey;
  const visibleCards = () => cards.filter((card) => fixedKey ? card.key === fixedKey : !options.excludeKey?.(card.key));
  const types = keys.map((key) => [key, RELATIONSHIP_LABELS[key]]).sort((a, b) => a[1].localeCompare(b[1]));
  const view = { group: fixedKey ? "none" : "type", sort: "name", query: "", identify, nameOf };
  const toolbar = body.createDiv({ cls: "azur-relationship-toolbar" });
  let search;
  if (!fixedKey) {
    search = toolbar.createEl("input", { type: "search", placeholder: "Filter by name or type", attr: { "aria-label": "Filter relationships" } });
    search.addEventListener("input", () => { view.query = search.value; render(); });
    select(toolbar, "Group by", [["type", "Type"], ["character", "Character"], ["none", "None"]], view.group, (value) => { view.group = value; render(); }, true);
    select(toolbar, "Sort by", [["name", "Name A-Z"], ["start", "First year"], ["end", "Latest year"]], view.sort, (value) => { view.sort = value; render(); }, true);
  }
  const add = button(toolbar, options.addLabel || (ownerMode ? "Add owner" : "Add relationship"), () => chooseLink(null, (link, periods) => {
    const card = { key: fixedKey || "", link, periods: periods || [emptyPeriod()] };
    cards.push(card);
    if (search) search.value = view.query = "";
    const controls = render(card);
    (controls?.type || controls?.fields[0] || controls?.target || add).focus();
  }), "mod-cta");
  if (!factionKey && !itemMode) body.createEl("p", { cls: "setting-item-description azur-relationship-help", text: ownerMode ?
    "Years are inclusive. Leave both blank for undated ownership, or leave one blank for an open-ended period." :
    "Years are inclusive. Leave both blank for an undated tie, or one blank for an open end." });
  if (options.unreadable) body.createEl("p", { cls: "setting-item-description", text: "Some saved periods could not be read and are still in the note’s properties." });
  const error = body.createDiv({ cls: "azur-relationship-error", attr: { role: "alert" } });
  const list = body.createDiv({ cls: "azur-relationship-list" });
  const other = body.createDiv({ cls: "azur-relationship-incoming" });
  let datesChanged = false;
  list.addEventListener("focusout", (event) => {
    if (!datesChanged || list.contains(event.relatedTarget)) return;
    datesChanged = false;
    if (view.sort !== "name") queueMicrotask(() => render());
  });

  function iconAction(parent, icon, label, action) {
    const control = button(parent, "", action, "clickable-icon azur-relationship-icon");
    control.setAttribute("aria-label", label);
    control.setAttribute("title", label);
    options.setIcon(control, icon);
    return control;
  }

  function periodRow(parent, card, period, index, label) {
    const line = parent.createDiv({ cls: "azur-relationship-period" });
    let first;
    for (const [key, text] of [["from", "From year"], ["to", "To year"]]) {
      const field = line.createEl("label", { cls: "azur-relationship-control" });
      field.createSpan({ text });
      const control = field.createEl("input", { type: "text", attr: { inputmode: "numeric", placeholder: "—", maxlength: "4", "aria-label": `${text} for ${label}, period ${index + 1}` } });
      const year = period[key];
      control.value = Number.isInteger(year) ? String(year).padStart(4, "0") : year ?? "";
      control.addEventListener("input", () => { period[key] = control.value; error.setText(""); datesChanged = true; });
      first ||= control;
    }
    if (card.periods.length > 1) iconAction(line, "x", `Remove period ${index + 1} for ${label}`, () => {
      card.periods.splice(index, 1);
      render(card)?.fields[Math.max(0, index - 1)]?.focus();
    });
    return first;
  }

  function renderCard(parent, card, remote) {
    const name = nameOf(card.link);
    const label = ownerMode || itemMode ? `ownership for ${name}` : factionKey ? `${RELATIONSHIP_LABELS[card.key]} · ${name}` :
      `${RELATIONSHIP_LABELS[card.key] || "Relationship"} with ${name}`;
    const row = parent.createDiv({ cls: "azur-relationship-card", attr: { role: "group", "aria-label": label } });
    const header = row.createDiv({ cls: "azur-relationship-card-head" });
    const target = button(header, name, () => chooseLink(card, (link, periods) => {
      card.link = link;
      if (periods) card.periods = periods;
      (render(card)?.target || search || add).focus();
    }), "azur-relationship-character");
    target.setAttribute("aria-label", ownerMode ? `Change owner: ${name}` : factionKey ? `Change faction: ${name}` :
      itemMode ? `Change item: ${name}` : `Change target: ${name}`);
    const type = fixedKey ? null : select(header, `Relationship type for ${name}`, [["", "Choose type"], ...types], card.key, (value) => {
      const duplicate = cards.some((other) => other !== card && other.key === value && identify(other.link) === identify(card.link));
      if (duplicate) { type.value = card.key; error.setText(`${name} already has this relationship type. Add periods on the existing relationship.`); return; }
      card.key = value;
      (render(card)?.type || search).focus();
    });
    iconAction(header, "trash-2", `Remove ${label}`, () => {
      const visible = groupRelationships(visibleCards(), view).flatMap((group) => group.cards);
      const index = visible.indexOf(card);
      const next = visible[index + 1] || visible[index - 1];
      cards.splice(cards.indexOf(card), 1);
      (render(next)?.target || add).focus();
    });
    if (options.targetDescription) {
      row.createDiv({ cls: "azur-editor-note-detail azur-relationship-target-detail", text: options.targetDescription(card.link) });
    }
    const fields = [];
    if (remote.length) {
      for (const { file, period } of remote) {
        row.createDiv({ cls: "setting-item-description", text: `${relationshipPeriodText(period)} · Recorded on ${file.basename}` });
      }
    } else if (canDate(card.link, card.key) || card.periods.some(hasYears)) {
      const dates = row.createDiv({ cls: "azur-relationship-dates" });
      card.periods.forEach((period, index) => fields.push(periodRow(dates, card, period, index, label)));
      button(dates, "Add period", () => {
        const blank = card.periods.findIndex((period) => !hasYears(period));
        if (blank >= 0) { error.setText(`Enter a year on the current period for ${name} first.`); fields[blank]?.focus(); return; }
        card.periods.push(emptyPeriod());
        render(card)?.fields.at(-1)?.focus();
      }, "azur-relationship-add-period");
    } else {
      row.createDiv({ cls: "setting-item-description", text: ownerMode ? "Link a Lorebook entry to set ownership years." :
        factionKey ? "Choose a faction to set years." : itemMode ? "Choose an item to set ownership years." : "Years are available for character links" });
    }
    details(row, card);
    return { target, type, fields };
  }

  function render(focusCard) {
    list.empty();
    other.empty();
    error.setText("");
    const visible = visibleCards();
    add.hidden = Boolean(options.singleTarget && visible.length);
    setBadge(visible.length);
    const remoteByCard = new Map(visible.map((card) => [card, incomingFor(card)]));
    const groups = groupRelationships(visible, view);
    let focused;
    if (!groups.length && !factionKey && !itemMode) list.createDiv({ cls: "azur-relationship-empty", text: ownerMode ? "No owners recorded." : visible.length ? "No matching relationships." : "No relationships recorded here." });
    for (const group of groups) {
      const bucket = list.createDiv({ cls: "azur-relationship-group" });
      if (group.name) bucket.createEl("h3", { text: group.name });
      for (const card of group.cards) {
        const controls = renderCard(bucket, card, remoteByCard.get(card));
        if (card === focusCard) focused = controls;
      }
    }
    const shown = new Set([...remoteByCard.values()].flat());
    const remaining = incoming.filter((item) => !shown.has(item));
    if (remaining.length) {
      const disclosure = other.createEl("details");
      disclosure.createEl("summary", { text: `Recorded on other notes (${remaining.length})` });
      const rows = disclosure.createEl("ul");
      for (const { file, period, phrase } of remaining) {
        rows.createEl("li", { text: `${file.basename} ${phrase} ${sourceName} · ${relationshipPeriodText(period)}` });
      }
    }
    return focused;
  }

  render();
  return { add, error, toolbar };
}

module.exports = { mountRelationships };
