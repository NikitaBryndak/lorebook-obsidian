"use strict";

const { azurLoreDate, azurLoreDateText } = require("./calendar");
const { PLOT_STATES, plotList, plotTarget, plotText } = require("./plot-model");
const { azurAudienceList } = require("./privacy-model");

const kinds = { plan: "a Chronicle plan", arc: "an arc in a Chronicle plan", thread: "a thread in a Chronicle plan",
  point: "a point in a Chronicle plan", possibility: "a possible branch in a Chronicle plan" };
const pointStatuses = { idea: "an idea", planned: "planned", realized: "recorded as having happened", dropped: "dropped from the plan" };
const relations = {
  plot_plan: "belongs to the Chronicle plan", plot_arc: "belongs to the arc", plot_threads: "advances the thread",
  plot_characters: "features", plot_lore: "references", plot_event: "is linked to the historical event",
  plot_depends_on: "builds on", plot_leads_to: "is linked as leading to", plot_connections: "is related to",
  plot_anchor: "is a possible branch from", plot_rejoin: "could rejoin the plan at", plot_origin: "was developed from the possibility",
};
const fields = { plot_question: "has this guiding question", plot_stakes: "has these stakes", plot_change: "has this change described in the plan",
  plot_condition: "could happen under this condition", plot_consequence: "has this possible consequence" };
const oneLine = (value) => plotText(value).replace(/\s*\r?\n\s*/g, " ");

function labelLinks(value, { resolveNote, noteFrontmatter }) {
  return value.replace(/!?\[\[([^|\]\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g, (link, destination, alias) => {
    if (alias?.trim()) return `[[${destination}|${alias}]]`;
    const target = plotTarget(link);
    const file = target && resolveNote?.(target);
    const fm = file && noteFrontmatter?.(file);
    const title = fm && azurAudienceList(fm.visible_to) === null ? oneLine(fm.title).replace(/[|\[\]]/g, " ").trim() : "";
    const name = title || file?.basename || target.split(/[\\/]/).pop()?.replace(/\.md$/i, "");
    return name ? `[[${destination}|${name}]]` : link;
  });
}

function plotRecord(fm, kind, basename, options = {}) {
  const title = oneLine(fm.title) || basename;
  const choices = PLOT_STATES[kind];
  const status = choices?.includes(fm.plot_status) ? fm.plot_status : choices?.[0];
  const lines = [`${title} is ${kinds[kind]}.`];
  if (kind === "point") {
    lines.push(`In the Chronicle plan, ${title} is ${pointStatuses[status] || pointStatuses.idea}.`);
    const date = azurLoreDate(fm.plot_date);
    if (date) lines.push(`${title} has the ${status === "realized" ? "recorded" : "proposed"} in-world date ${azurLoreDateText(date)} in the plan.`);
  } else if (kind === "possibility") {
    lines.push(`${title} is ${status === "open" ? "an" : "a"} ${status} possibility. Details of the branch are hypothetical.`);
  } else if (status) lines.push(`The Chronicle plan marks ${title} as ${status}.`);
  for (const [key, phrase] of Object.entries(relations)) {
    for (const link of plotList(fm[key])) lines.push(`${title} ${phrase} ${labelLinks(oneLine(link), options)}.`);
  }
  for (const [key, phrase] of Object.entries(fields)) {
    const value = oneLine(fm[key]);
    if (value) lines.push(`${title} ${phrase} “${labelLinks(value, options)}”.`);
  }
  return lines;
}

module.exports = { plotRecord };
