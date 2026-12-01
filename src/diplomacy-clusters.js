"use strict";

const MEMBER_WIDTH = 96;
const MEMBER_HEIGHT = 65;
const GUTTER = 92;
const TERRITORY_COLORS = ["lapis", "verdigris", "ochre", "murex", "madder", "gold"];

function territoryColor(index) {
  return index < TERRITORY_COLORS.length ? "var(--az-" + TERRITORY_COLORS[index] + ")"
    : "oklch(61% 0.15 " + Math.round((index * 137.508) % 360) + ")";
}

function layoutDiplomacyClusters(factions, membersOf) {
  const clusters = new Map();
  const ordered = [...factions].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const columns = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  let top = 0;
  for (let index = 0; index < ordered.length; index += columns) {
    const row = ordered.slice(index, index + columns).sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
    let left = 0, height = 0;
    for (const faction of row) {
      const members = membersOf(faction);
      const perRow = Math.min(6, Math.ceil(Math.sqrt(members.length)));
      const width = Math.max(190, perRow * MEMBER_WIDTH + 48, Math.min(340, faction.name.length * 9 + 36));
      const h = perRow ? 110 + Math.ceil(members.length / perRow) * MEMBER_HEIGHT : 104;
      clusters.set(faction.id, { x: left + width / 2, y: top + h / 2, width, height: h,
        titleWidth: Math.min(34, faction.name.length) * 9,
        inkPhase: [...faction.id].reduce((phase, char) => (phase * 17 + char.codePointAt(0)) % 157, 0) / 25,
        members: members.map((entry, i) => ({
          ...entry, x: (i % perRow - (Math.min(perRow, members.length - Math.floor(i / perRow) * perRow) - 1) / 2) * MEMBER_WIDTH,
          y: 65 + Math.floor(i / perRow) * MEMBER_HEIGHT - h / 2 + (perRow > 1 ? (i % 2 ? 6 : -4) : 0),
        })),
      });
      left += width + GUTTER;
      height = Math.max(height, h);
    }
    top += height + GUTTER;
  }
  return clusters;
}

// A connected territory grows around the title and each occupied position. Empty space between
// distant portraits can form an inlet because the contour follows rounded arms, not a convex hull.
function territoryArms(cluster) {
  const titleX = Math.max(22, cluster.titleWidth / 2);
  const titleY = 28 - cluster.height / 2;
  const titleSegments = Math.ceil(titleX / 22);
  return [
    ...Array.from({ length: titleSegments * 2 + 1 }, (_, i) => ({
      x: (i / titleSegments - 1) * titleX, y: titleY, radius: 25,
    })),
    ...cluster.members.map((entry) => {
      const { x, y } = entry.position || entry;
      return { x, y: y + 23, radius: 63 };
    }),
  ].map((arm) => ({ ...arm, length: Math.hypot(arm.x, arm.y) }));
}

function territoryRim(arms, dx, dy) {
  let rim = 46;
  for (const { x, y, radius, length } of arms) {
    const dot = x * dx + y * dy;
    if (dot <= 0) { rim = Math.max(rim, radius); continue; }
    const cross = Math.abs(x * dy - y * dx);
    const strip = Math.min(length * length / dot, radius * length / cross);
    const cap = cross <= radius ? dot + Math.sqrt(radius * radius - cross * cross) : 0;
    rim = Math.max(rim, strip, cap);
  }
  return rim;
}

function roundedTerritoryRim(arms, dx, dy) {
  const radius = territoryRim(arms, dx, dy);
  // Round tight joins over a fixed distance on the map while keeping every occupied point inside.
  const angle = Math.atan2(30, radius);
  const c = Math.cos(angle), s = Math.sin(angle);
  const left = territoryRim(arms, dx * c - dy * s, dx * s + dy * c);
  const right = territoryRim(arms, dx * c + dy * s, dy * c - dx * s);
  return Math.max(radius, (left + 2 * radius + right) / 4);
}

function inkedTerritoryRim(cluster, arms, dx, dy) {
  const angle = Math.atan2(dy, dx);
  const phase = cluster.inkPhase;
  const edge = 2.2 * Math.sin(9 * angle + phase) + 1.2 * Math.sin(19 * angle - phase);
  return roundedTerritoryRim(arms, dx, dy) + edge;
}

function inkThread(ax, ay, bx, by, seed) {
  const dx = bx - ax, dy = by - ay;
  const length = Math.hypot(dx, dy) || 1;
  const bend = Math.min(9, length * .09) * (seed < .5 ? -1 : 1);
  const point = (t, drift) => (ax + dx * t - dy / length * drift) + " " + (ay + dy * t + dx / length * drift);
  return "M " + point(0, 0) + " C " + point(.16, bend) + " " + point(.35, -bend * .55) + " " + point(.52, bend * .45) +
    " S " + point(.86, bend * .2) + " " + point(1, 0);
}

function clusterRim(cluster, dx, dy) {
  if (!cluster?.members || (!dx && !dy)) return 0;
  return inkedTerritoryRim(cluster, cluster.contour?.arms || territoryArms(cluster), dx, dy);
}

function updateClusterContour(cluster) {
  const arms = territoryArms(cluster);
  const tau = 2 * Math.PI;
  const count = 120;
  const angles = Array.from({ length: count }, (_, i) => i * tau / count);
  // Sample either side of each tip as well, so a long, narrow peninsula retains its rounded end.
  for (const { x, y, radius, length } of arms) {
    const angle = Math.atan2(y, x);
    const halfSpan = Math.atan2(radius, length);
    for (const offset of [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
      angles.push((angle + halfSpan * offset + tau) % tau);
    }
  }
  const points = angles.sort((a, b) => a - b).map((angle) => {
    const dx = Math.cos(angle), dy = Math.sin(angle), rim = inkedTerritoryRim(cluster, arms, dx, dy);
    return [dx * rim, dy * rim];
  });
  const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2].join(" ");
  const path = "M " + midpoint(points.at(-1), points[0]) + points.map((point, i) =>
    " Q " + point.join(" ") + " " + midpoint(point, points[(i + 1) % points.length])).join("") + " Z";
  const bounds = points.reduce((b, [x, y]) => ({
    minX: Math.min(b.minX, x), minY: Math.min(b.minY, y),
    maxX: Math.max(b.maxX, x), maxY: Math.max(b.maxY, y),
  }), { minX: 0, minY: 0, maxX: 0, maxY: 0 });
  cluster.contour = { arms, path, bounds };
  return cluster.contour;
}

module.exports = { layoutDiplomacyClusters, clusterRim, updateClusterContour, territoryColor, inkThread };
