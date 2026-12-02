"use strict";

const { azurLoreDateText } = require("./calendar");
const { buildPlotIndex, plotTarget } = require("./plot-model");

const PLOT_DATE_STATUS = { idea: "Plot idea", planned: "Planned plot point", realized: "Plot point happened" };

function chronicleWithPlots(entries, records, resolve) {
  const output = entries.map((entry) => ({ ...entry }));
  const events = new Map(output.filter((entry) => /^(?:event|historical event)$/i.test(entry.category)).map((entry) => [entry.path, entry]));
  const index = buildPlotIndex(records, resolve);
  for (const project of index.plans.values()) for (const point of project.points) {
    if (point.status === "dropped" || !point.date) continue;
    const linked = point.fm.plot_event && resolve(plotTarget(point.fm.plot_event), point.path);
    const event = linked && !linked.hidden && events.get(linked.file.path);
    if (event) {
      event.plotNotes ||= [];
      event.plotNotes.push({ path: point.path, name: point.title, plan: project.plan.title });
    } else output.push({ path: point.path, name: point.title, category: "Plot point", type: "plot point", plotOnly: true,
      fm: { ...point.fm, start: azurLoreDateText(point.date), status: PLOT_DATE_STATUS[point.status] } });
  }
  return output;
}

module.exports = { chronicleWithPlots };
