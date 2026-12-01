"use strict";

// A persistent, read-only account of a faction. Editing happens in the typed editors.
function renderDiplomacyDossier(element, options) {
  const { node, columns = {}, history = [], range, renderPortrait, openNote, openRanks, openThreads,
    openNewTreaty, openMembershipChange, openEditHistory, canEditHistory, inspectCharacter, close } = options;
  element.replaceChildren();
  if (!node) return;
  const make = (parent, tag, cls, text) => {
    const child = document.createElement(tag);
    if (cls) child.className = cls;
    if (text !== undefined && text !== null) child.textContent = String(text);
    parent.appendChild(child);
    return child;
  };
  const button = (parent, label, callback, value, cls = "azur-dossier-button") => {
    if (typeof callback !== "function") return null;
    const el = make(parent, "button", cls, label);
    el.type = "button";
    el.addEventListener("click", () => callback(value));
    return el;
  };
  const isCharacter = node.actor === "character";
  const header = make(element, "header", "azur-dossier-header");
  const heading = make(header, "div", "azur-dossier-heading");
  make(heading, "div", "azur-dossier-kicker", isCharacter ? "Character history" : "Faction dossier");
  make(heading, "h2", "azur-dossier-title", node.name || "Untitled faction");
  if (range && !isCharacter) make(heading, "p", "azur-dossier-range", range);
  const closeButton = button(header, "×", close, node, "azur-dossier-close");
  if (closeButton) closeButton.setAttribute("aria-label", isCharacter ? "Close character history" : "Close faction dossier");

  const links = make(element, "nav", "azur-dossier-links");
  links.setAttribute("aria-label", isCharacter ? "Character resources" : "Faction resources");
  button(links, isCharacter ? "Open note" : "Faction note", openNote, node);
  if (!isCharacter) button(links, "Rank chart", openRanks, node);
  if (!isCharacter) button(links, "Story Threads", openThreads, node);

  const roster = !isCharacter && make(element, "div", "azur-dossier-roster");
  const groups = Array.isArray(columns) ? columns : [
    { label: "Members", entries: columns.members || [] },
    { label: "Allies", entries: columns.allies || [] },
  ];
  for (const group of isCharacter ? [] : groups) {
    const section = make(roster, "section", "azur-dossier-column");
    const title = make(section, "h3", "azur-dossier-section-title");
    make(title, "span", "", group.label);
    make(title, "span", "azur-dossier-count", (group.entries || []).length);
    if (!(group.entries || []).length) {
      make(section, "p", "azur-dossier-empty", `No ${String(group.label).toLowerCase()} in this view.`);
      continue;
    }
    const list = make(section, "ul", "azur-dossier-list");
    for (const entry of group.entries) {
      const item = make(list, "li", "azur-dossier-person");
      renderPortrait(make(item, "span", "azur-dossier-portrait"), entry.node);
      const info = make(item, "div", "azur-dossier-person-info");
      if (!button(info, entry.node.name || "Untitled", openNote, entry.node, "azur-dossier-person-link")) {
        make(info, "span", "", entry.node.name || "Untitled");
      }
      if (entry.node.actor === "character") button(info, "History", inspectCharacter, entry.node, "azur-dossier-inspect");
      if (entry.node.unresolved) make(info, "div", "azur-dossier-via", "Unresolved");
      if (entry.via && entry.via.length) {
        const via = make(info, "div", "azur-dossier-via");
        via.appendChild(document.createTextNode("Via "));
        entry.via.forEach((affiliation, index) => {
          if (index) via.appendChild(document.createTextNode(", "));
          if (!button(via, affiliation.name, openNote, affiliation, "azur-dossier-via-link")) {
            via.appendChild(document.createTextNode(affiliation.name));
          }
        });
      }
    }
  }

  const actions = make(element, "div", "azur-dossier-actions");
  if (openMembershipChange) {
    button(actions, "Joined", openMembershipChange, "joined");
    button(actions, "Left", openMembershipChange, "left");
  }
  if (!isCharacter) button(actions, "New treaty", openNewTreaty, node);

  const timeline = make(element, "section", "azur-dossier-history");
  make(timeline, "h3", "azur-dossier-section-title", "History across all years");
  if (!history.length) make(timeline, "p", "azur-dossier-empty", "No history records in this view.");
  const list = make(timeline, "ul", "azur-dossier-history-list");
  for (const record of history) {
    const item = make(list, "li", "azur-dossier-history-item");
    const dates = [record.start, record.end].filter((value) => value !== undefined && value !== null && value !== "");
    if (dates.length) make(item, "span", "azur-dossier-date", dates.join(" – "));
    if (record.kind === "joined" || record.kind === "left") {
      const [person, faction] = record.parties;
      make(item, "span", "", isCharacter ? (record.kind === "joined" ? "Joined " : "Left ") + faction.name
        : person.name + " " + record.kind);
      continue;
    }
    if (!button(item, record.name || record.kind || "History record", openNote, record, "azur-dossier-person-link")) {
      make(item, "span", "", record.name || record.kind || "History record");
    }
    if (record.kind) make(item, "span", "azur-dossier-kind", record.kind);
    if (record.parties && record.parties.length) {
      make(item, "div", "azur-dossier-parties", record.parties.map((party) => typeof party === "string" ? party : party.name || party.path || "").filter(Boolean).join(record.kind === "transfer" ? " → " : ", "));
    }
    if (!canEditHistory || canEditHistory(record)) button(item, "Edit", openEditHistory, record, "azur-dossier-edit");
  }
}

module.exports = { renderDiplomacyDossier };
