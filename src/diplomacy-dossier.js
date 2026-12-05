"use strict";

// A persistent, read-only account of a faction. Editing happens in the typed editors.
function renderDiplomacyDossier(element, options) {
  const { node, columns = {}, history = [], range, renderPortrait, openNote, openRanks, openThreads,
    openNewTreaty, openMembershipChange, openEditHistory, canEditHistory, inspectCharacter, houseDetails, leadershipHistory, editLeadership, editOrganization, close } = options;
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
  const isHouse = String(node.category || "").toLowerCase() === "house";
  const header = make(element, "header", "azur-dossier-header");
  const heading = make(header, "div", "azur-dossier-heading");
  make(heading, "div", "azur-dossier-kicker", isCharacter ? "Character history" : isHouse ? "House dossier" : "Faction dossier");
  make(heading, "h2", "azur-dossier-title", node.name || (isHouse ? "Untitled house" : "Untitled faction"));
  if (range && !isCharacter) make(heading, "p", "azur-dossier-range", range);
  if (document.documentElement.classList.contains("lorebook-v2") && typeof renderPortrait === "function") {
    // Lorebook v2 puts the faction's seal before its name; hidden until the v2 style sheet shows it
    const seal = make(header, "span", "azur-dossier-seal");
    seal.style.display = "none";
    seal.setAttribute("aria-hidden", "true");
    try { renderPortrait(seal, node); } catch (e) { seal.remove(); }
    header.insertBefore(seal, heading);
  }
  const closeButton = button(header, "×", close, node, "azur-dossier-close");
  if (closeButton) closeButton.setAttribute("aria-label", isCharacter ? "Close character history" : isHouse ? "Close house dossier" : "Close faction dossier");

  const links = make(element, "nav", "azur-dossier-links");
  links.setAttribute("aria-label", isCharacter ? "Character resources" : isHouse ? "House resources" : "Faction resources");
  button(links, isCharacter ? "Open note" : isHouse ? "House note" : "Faction note", openNote, node);
  if (!isCharacter) button(links, isHouse ? "Edit house" : "Edit faction", editOrganization, node);
  if (!isCharacter) button(links, "Rank chart", openRanks, node);
  if (!isCharacter) button(links, "Story Threads", openThreads, node);

  if (isHouse && houseDetails?.length) {
    make(element, "h3", "azur-dossier-section-title azur-house-heading", "Recorded house details");
    const details = make(element, "dl", "azur-house-details");
    for (const detail of houseDetails) {
      make(details, "dt", "", detail.label);
      const value = make(details, "dd");
      if (detail.text) value.textContent = detail.text;
      else detail.links.forEach((entry, index) => {
        if (index) value.appendChild(document.createTextNode(", "));
        if (entry.unresolved) make(value, "span", "", entry.name + " (unresolved)");
        else button(value, entry.name, openNote, entry, "azur-dossier-person-link");
      });
    }
  }

  if (isHouse) {
    const section = make(element, "section", "azur-dossier-history");
    make(section, "h3", "azur-dossier-section-title", "Heads and heirs through history");
    button(section, "Edit leadership history", editLeadership, node);
    if (!leadershipHistory?.length) make(section, "p", "azur-dossier-empty", "No dated leadership recorded in this view.");
    for (const entry of leadershipHistory || []) {
      const row = make(section, "p");
      make(row, "span", "azur-dossier-date", entry.from + " – " + (entry.to || "open"));
      row.appendChild(document.createTextNode(" " + (entry.role === "head" ? "Head: " : "Heir: ")));
      if (entry.person.unresolved) make(row, "span", "", entry.person.name + " (unresolved)");
      else button(row, entry.person.name, openNote, entry.person, "azur-dossier-person-link");
    }
  }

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
