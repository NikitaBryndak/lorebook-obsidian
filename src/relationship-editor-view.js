"use strict";

const { emptyPeriod, groupRelationships, hasYears } = require("./relationship-editor");
const { LORE_DATE_FORMAT, loreDateValue } = require("./calendar");
const { OWNERSHIP_KEY, ITEM_LINKS_KEY, RELATIONSHIP_LABELS, compareFactionRoleStarts, factionMembershipSpan, factionRoleTitle, relationshipPeriodText } = require("./relationship-history");

let relationshipOptionsSequence = 0;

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
  const membershipRoles = factionKey === "members";
  const visibleCards = () => cards.filter((card) => fixedKey ? card.key === fixedKey : !options.excludeKey?.(card.key));
  const types = keys.map((key) => [key, RELATIONSHIP_LABELS[key]]).sort((a, b) => a[1].localeCompare(b[1]));
  const view = { group: "none", sort: "name", query: "", identify, nameOf };
  const toolbar = body.createDiv({ cls: "azur-relationship-toolbar" });
  let search, openCard;
  if (!fixedKey) {
    search = toolbar.createEl("input", { type: "search", placeholder: "Search names and relationship types", attr: { "aria-label": "Filter relationships" } });
    search.addEventListener("input", () => { view.query = search.value; render(); });
    const id = `azur-relationship-options-${++relationshipOptionsSequence}`;
    const settings = body.createDiv({ cls: "azur-relationship-options-body", attr: { id, hidden: "" } });
    const optionsButton = button(toolbar, "View options", () => {
      settings.hidden = !settings.hidden;
      optionsButton.setAttribute("aria-expanded", String(!settings.hidden));
    });
    optionsButton.setAttribute("aria-expanded", "false");
    optionsButton.setAttribute("aria-controls", id);
    select(settings, "Group by", [["type", "Type"], ["character", "Character"], ["none", "None"]], view.group, (value) => { view.group = value; render(); }, true);
    select(settings, "Sort by", [["name", "Name A-Z"], ["start", "Earliest start"], ["end", "Latest end"]], view.sort, (value) => { view.sort = value; render(); }, true);
  }
  const add = button(toolbar, options.addLabel || (ownerMode ? "Add owner" : "Add relationship"), () => chooseLink(null, (link, periods) => {
    const card = { key: fixedKey || "", link, periods: periods || [emptyPeriod()] };
    if (membershipRoles) card.roles = [{ ...emptyPeriod(), title: "" }];
    cards.push(card);
    openCard = card;
    if (search) search.value = view.query = "";
    const controls = render(card);
    (controls?.type || controls?.fields?.[0] || controls?.target || add).focus();
  }), "mod-cta");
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

  function periodRow(parent, card, periods, index, label, updateSpan = () => {}) {
    const period = periods[index];
    const rowType = membershipRoles ? "role" : "period";
    const line = parent.createDiv({ cls: "azur-relationship-period" + (membershipRoles ? " azur-faction-role" : "") });
    const dateFields = [];
    let first;
    if (membershipRoles) {
      const field = line.createEl("label", { cls: "azur-relationship-control azur-faction-role-title" });
      field.createSpan({ text: "Role" });
      first = field.createEl("input", { type: "text", attr: { placeholder: "Member", "aria-label": `Role ${index + 1} for ${label}` } });
      first.value = period.title || "";
      first.addEventListener("input", () => { period.title = first.value; error.setText(""); });
    }
    for (const [key, text] of [["from", "From"], ["to", "To"]]) {
      const field = line.createEl("label", { cls: "azur-relationship-control" });
      field.createSpan({ text });
      const control = field.createEl("input", { type: "text", attr: { placeholder: LORE_DATE_FORMAT, "aria-label": `${text} for ${label}, ${rowType} ${index + 1}` } });
      dateFields.push({ control, text });
      const year = period[key];
      control.value = Number.isInteger(year) ? String(year).padStart(4, "0") : year ?? "";
      control.addEventListener("input", () => {
        period[key] = control.value;
        error.setText("");
        datesChanged = true;
        updateSpan();
      });
      first ||= control;
    }
    const remove = periods.length > 1 ? iconAction(line, "x", `Remove ${rowType} ${index + 1} for ${label}`, () => {
      const currentIndex = periods.indexOf(period);
      periods.splice(currentIndex, 1);
      render(card)?.fields[Math.max(0, currentIndex - 1)]?.focus();
    }) : null;
    const setPosition = (position) => {
      first.setAttribute("aria-label", `Role ${position} for ${label}`);
      for (const { control, text } of dateFields) control.setAttribute("aria-label", `${text} for ${label}, role ${position}`);
      if (remove) {
        const description = `Remove role ${position} for ${label}`;
        remove.setAttribute("aria-label", description);
        remove.setAttribute("title", description);
      }
    };
    return { first, line, setPosition };
  }

  function dateSummary(card, remote) {
    if (membershipRoles) {
      const span = factionMembershipSpan(card.roles || card.periods);
      return span ? relationshipPeriodText(span) : "Undated";
    }
    const local = card.periods.filter(hasYears).map(({ from, to }) => ({ from: loreDateValue(from), to: loreDateValue(to) }))
      .filter(({ from, to }) => from !== null || to !== null);
    if (local.length) return local.length > 1 ? local.length + " periods" : relationshipPeriodText(local[0]);
    if (remote.length === 1) return `${relationshipPeriodText(remote[0].period)} · Other note`;
    return remote.length > 1 ? `${remote.length} periods · Other notes` : "Undated";
  }

  function renderCard(parent, card, remote) {
    const name = nameOf(card.link);
    const label = ownerMode || itemMode ? `ownership for ${name}` : factionKey ? `${RELATIONSHIP_LABELS[card.key]} · ${name}` :
      `${RELATIONSHIP_LABELS[card.key] || "Relationship"} with ${name}`;
    const expanded = openCard === card;
    const container = parent.createDiv({ cls: "azur-relationship-card" + (expanded ? " is-open" : "") });
    const toggle = button(container, "", () => {
      openCard = expanded ? null : card;
      render(card)?.toggle.focus({ preventScroll: true });
    }, "azur-relationship-row");
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.createSpan({ cls: "azur-relationship-name", text: name });
    const roles = card.roles || [];
    const typeText = membershipRoles ? (roles.length > 1 ? roles.length + " roles" : factionRoleTitle(roles[0]?.title)) :
      fixedKey ? "" : RELATIONSHIP_LABELS[card.key] || "Choose type";
    const summaryType = toggle.createSpan({ cls: "azur-relationship-kind", text: typeText });
    summaryType.hidden = !typeText;
    const summaryDate = toggle.createSpan({ cls: "azur-relationship-span", text: dateSummary(card, remote) });
    options.setIcon(toggle.createSpan({ cls: "azur-relationship-disclosure", attr: { "aria-hidden": "true" } }), "chevron-down");
    if (!expanded) return { toggle };

    const row = container.createDiv({ cls: "azur-relationship-editor", attr: { role: "group", "aria-label": label } });
    const header = row.createDiv({ cls: "azur-relationship-card-head" });
    const target = button(header, factionKey ? "Change faction" : itemMode ? "Change item" : ownerMode ? "Change owner" : "Change target", () => chooseLink(card, (link, periods) => {
      card.link = link;
      if (periods) card.periods = periods;
      (render(card)?.target || search || add).focus();
    }));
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
      openCard = null;
      (render(next)?.toggle || add).focus();
    });
    const description = options.targetDescription?.(card.link);
    if (description === "Unresolved") row.createDiv({ cls: "setting-item-description", text: "Faction note is unresolved." });
    else if (description) target.title = description;
    const fields = [];
    if (remote.length) {
      for (const { file, period } of remote) {
        row.createDiv({ cls: "setting-item-description", text: `${relationshipPeriodText(period)} · Recorded on ${file.basename}` });
      }
      row.createDiv({ cls: "setting-item-description", text: "Dates for this note" });
    }
    if (membershipRoles) {
      const roles = card.roles ||= card.periods.map((period) => ({ ...period, title: "" }));
      const summary = row.createDiv({ cls: "setting-item-description", attr: { "aria-live": "polite" } });
      const updateSpan = () => {
        const span = factionMembershipSpan(roles);
        summary.setText(span ? `Membership ${relationshipPeriodText(span)}${span.to === null ? " (ongoing)" : ""}` : "Membership years unspecified");
        summaryDate.setText(dateSummary(card, remote));
      };
      updateSpan();
      const roleList = row.createDiv({ cls: "azur-faction-role-list" });
      roles.sort(compareFactionRoleStarts);
      const controls = new Map(roles.map((role, index) => [role, periodRow(roleList, card, roles, index, name, updateSpan)]));
      fields.push(...roles.map((role) => controls.get(role).first));
      const addRole = button(roleList, "Add role", () => {
        roles.push({ ...emptyPeriod(), title: "" });
        render(card)?.fields.at(-1)?.focus();
      });
      roleList.addEventListener("focusout", () => queueMicrotask(() => {
        if (!roleList.isConnected) return;
        const previous = [...roles];
        roles.sort(compareFactionRoleStarts);
        if (roles.every((role, index) => role === previous[index])) return;
        const focused = roleList.ownerDocument.activeElement;
        const lines = roles.map((role) => controls.get(role));
        const activeRow = lines.findIndex(({ line }) => line.contains(focused));
        lines.forEach(({ line, setPosition }, index) => {
          setPosition(index + 1);
          if (index !== activeRow) roleList.insertBefore(line, index < activeRow ? lines[activeRow].line : addRole);
        });
      }));
    } else if (canDate(card.link, card.key) || card.periods.some(hasYears)) {
      const dates = row.createDiv({ cls: "azur-relationship-dates" });
      card.periods.forEach((period, index) => fields.push(periodRow(dates, card, card.periods, index, label,
        () => summaryDate.setText(dateSummary(card, remote))).first));
      button(dates, "Add period", () => {
        const blank = card.periods.findIndex((period) => !hasYears(period));
        if (blank >= 0) { error.setText(`Enter a year on the current period for ${name} first.`); fields[blank]?.focus(); return; }
        card.periods.push(emptyPeriod());
        render(card)?.fields.at(-1)?.focus();
      }, "azur-relationship-add-period");
    } else {
      row.createDiv({ cls: "setting-item-description", text: ownerMode ? "Link a Lorebook entry to set ownership dates." :
        factionKey ? "Choose a faction to set dates." : itemMode ? "Choose an item to set ownership dates." : "Dates are available for character links." });
    }
    details(row, card);
    return { toggle, target, type, fields };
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
