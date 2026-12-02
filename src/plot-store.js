"use strict";

const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { BLOCK_RE, LOREBOOK_HISTORY_FOLDER } = require("./config");
const { AZUR_PRIVACY, azurFmVisible, azurMayChange, azurPathVisible, azurSplitMd } = require("./privacy-model");
const { rebuildRecord } = require("./record");
const { azurScope } = require("./world-scope");
const { PLOT_TYPES, PLOT_FOLDER, plotKind, plotLink, plotList, plotName, plotTarget, plotOrderChange, buildPlotIndex } = require("./plot-model");
const { PLOT_CONNECTIONS, plotConnectionOptions, plotNodeKind } = require("./plot-graph");

const PLOT_SUBFOLDERS = { arc: "Arcs", thread: "Threads", point: "Points", possibility: "Possibilities" };

function plotField(key, value) {
  if (Array.isArray(value)) return value.length ? [`${key}:`, ...value.map((v) => `  - ${JSON.stringify(v)}`)] : [`${key}: []`];
  return value === "" || value == null ? null : [`${key}: ${JSON.stringify(value)}`];
}

function plotNote(kind, fields, body, viewer) {
  const meta = { type: PLOT_TYPES[kind], ...fields };
  if (viewer) Object.assign(meta, { author: viewer, visible_to: Object.hasOwn(fields, "visible_to") ? fields.visible_to : [] });
  return ["---", ...Object.entries(meta).flatMap(([key, value]) => plotField(key, value) || []), "---", "", body.trim(), ""].join("\n");
}

function plotFileName(title) {
  const name = title.normalize("NFC").replace(/[<>:"/\\|?*#^\[\]\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 96).replace(/[. ]+$/, "");
  return name && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name) ? name : `Plot ${name || "note"}`;
}

function makePlotStore(plugin) {
  const { vault, metadataCache } = plugin.app;
  const written = new Map();
  const adopting = new Map();
  let trashing = false;
  const resolveFile = (target, source) => target ? metadataCache.getFirstLinkpathDest(target, source) || vault.getAbstractFileByPath(`${target.replace(/\.md$/i, "")}.md`) : null;
  const fmOf = (file) => written.get(file.path)?.fm || metadataCache.getFileCache(file)?.frontmatter;
  const recordFor = (text, path, basename) => rebuildRecord(text, basename, { resolveNote: (target) => resolveFile(target, path), noteFrontmatter: fmOf });
  const resolve = (target, source, inScope = azurPathVisible) => {
    const file = resolveFile(target, source);
    return file?.extension === "md" ? { file, hidden: !inScope(file.path), fm: fmOf(file) } : null;
  };

  function referenceScope(focus) {
    const inScope = azurScope(plugin.settings, focus);
    const inWorld = azurScope(plugin.settings, "");
    const isolated = focus && inScope(focus) && !inWorld(focus);
    return (path) => {
      if (inScope(path)) return true;
      if (!isolated || !inWorld(path)) return false;
      const file = vault.getAbstractFileByPath(path);
      return file?.extension === "md" && /^(Encyclopedia|Location)$/.test(fmOf(file)?.type || "");
    };
  }

  function snapshot(focus) {
    const inScope = azurScope(plugin.settings, focus);
    const records = vault.getMarkdownFiles().filter((file) => inScope(file.path)).map((file) => ({ file, fm: fmOf(file) }));
    const index = buildPlotIndex(records, (target, source) => resolve(target, source, inScope));
    for (const [path, item] of index.byPath) if (!index.plans.has(item.planPath)) index.byPath.delete(path);
    return index;
  }

  function planFolder(focus) {
    const scope = azurScope(plugin.settings, focus);
    const normalize = (path) => String(path || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const folders = (plugin.settings.excludedFolders || []).map(normalize);
    const root = folders.find((f) => f && focus?.startsWith(`${f}/`));
    const history = normalize(plugin.settings.entryFolders?.History) || LOREBOOK_HISTORY_FOLDER;
    const normal = `${history}/${PLOT_FOLDER}`;
    if (scope(`${normal}/Plan.md`)) return normal;
    const fallback = [root, LOREBOOK_HISTORY_FOLDER, PLOT_FOLDER].filter(Boolean).join("/");
    if (scope(`${fallback}/Plan.md`)) return fallback;
    throw new Error("The Chronicle folder is outside this story’s scope. Check the History folder in Lorebook settings.");
  }

  async function ensureFolder(path) {
    let current = "";
    for (const segment of path.split("/").filter(Boolean)) {
      current = current ? `${current}/${segment}` : segment;
      if (vault.getAbstractFileByPath(current)) continue;
      try { await vault.createFolder(current); }
      catch (error) { if (!vault.getAbstractFileByPath(current)) throw error; }
    }
  }

  async function create(kind, fields, body, folder) {
    await ensureFolder(folder);
    const base = plotFileName(fields.title);
    const id = globalThis.crypto.randomUUID();
    const contents = plotNote(kind, { plot_id: id, ...fields }, body, AZUR_PRIVACY.viewer);
    for (let n = 1; n < 1000; n++) {
      const path = `${folder ? `${folder}/` : ""}${base}${n > 1 ? ` ${n}` : ""}.md`;
      if (vault.getAbstractFileByPath(path)) continue;
      const text = recordFor(contents, path, base);
      try {
        const file = await vault.create(path, text);
        if (!metadataCache.getFileCache(file)?.frontmatter) written.set(path, { fm: readFrontmatter(text), text });
        return file;
      } catch (error) { if (!vault.getAbstractFileByPath(path)) throw error; }
    }
    throw new Error("Too many notes have this name.");
  }

  async function createInPlan(kind, fields, body, plan, focus) {
    if (!plan) {
      const root = planFolder(focus);
      await ensureFolder(root);
      const base = plotFileName(fields.title);
      for (let n = 1; n < 1000; n++) {
        const folder = `${root}/${base}${n > 1 ? ` ${n}` : ""}`;
        if (vault.getAbstractFileByPath(folder)) continue;
        try { await vault.createFolder(folder); }
        catch (error) { if (vault.getAbstractFileByPath(folder)) continue; throw error; }
        return create(kind, { ...fields, plot_order: [] }, body, folder);
      }
      throw new Error("Too many plot plans have this name.");
    }
    if (!vault.getAbstractFileByPath(plan.path) || !azurPathVisible(plan.path)) throw new Error("This plot plan is no longer available.");
    const parent = plan.path.includes("/") ? plan.path.slice(0, plan.path.lastIndexOf("/")) : planFolder(focus);
    const folder = `${parent}/${PLOT_SUBFOLDERS[kind]}`;
    return create(kind, kind === "possibility" ? fields : { ...fields, plot_plan: plotLink(plan.path) }, body, folder);
  }

  async function process(file, update) {
    await vault.process(file, (text) => {
      const fm = readFrontmatter(text);
      if (!plotKind(fm)) throw new Error("This plot note is no longer available.");
      if (!azurMayChange(fm)) throw new Error("Only the author can edit this plot note.");
      const updated = update(text, fm);
      const next = updated === text ? text : recordFor(updated, file.path, file.basename);
      if (next !== text) written.set(file.path, { fm: readFrontmatter(next), previous: text });
      return next;
    }).catch((error) => { written.delete(file.path); throw error; });
  }

  async function edit(item, fields, body, original) {
    await process(item.file, (text, fm) => {
      if (original !== undefined && text.replace(BLOCK_RE, "").trimEnd() !== original.replace(BLOCK_RE, "").trimEnd()) {
        throw new Error("This note changed while you were editing. Open it again to see the latest version.");
      }
      const edits = {};
      for (const [key, value] of Object.entries(fields)) {
        if (JSON.stringify(fm[key] ?? "") !== JSON.stringify(value ?? "")) edits[key] = plotField(key, value);
      }
      const next = Object.keys(edits).length ? applyFrontmatter(text, edits) : text;
      if (body === undefined) return next;
      const parts = azurSplitMd(next);
      if (parts.body.replace(BLOCK_RE, "").trim() === body.trim()) return next;
      const newline = /\r\n/.test(parts.head) ? "\r\n" : "\n";
      return parts.head.trimEnd() + newline + newline + body.trim().replace(/\r?\n/g, newline) + newline;
    });
  }

  async function move(project, point, action, neighbor) {
    await process(project.plan.file, (text, fm) => {
      if (JSON.stringify(fm.plot_order ?? []) !== JSON.stringify(project.plan.fm.plot_order ?? [])) {
        throw new Error("Story order changed. The latest order has been loaded.");
      }
      const next = plotOrderChange(fm.plot_order, point.path, action, (link) => resolveFile(plotTarget(link), project.plan.path)?.path, neighbor?.path);
      if (JSON.stringify(next) === JSON.stringify(fm.plot_order ?? [])) return text;
      return applyFrontmatter(text, { plot_order: plotField("plot_order", next) });
    });
  }

  async function connection(item, key, file, scope, remove = false) {
    const index = snapshot(scope);
    const source = index.byPath.get(item.path);
    if (!source || vault.getAbstractFileByPath(file.path) !== file || !referenceScope(scope)(file.path)) throw new Error("This note is no longer available.");
    const fm = fmOf(file);
    const target = { path: file.path, kind: plotNodeKind(fm), fm, planPath: index.byPath.get(file.path)?.planPath };
    if (plotKind(fm) && !target.planPath) throw new Error("Choose a plot note from an available plan.");
    const spec = remove && Object.hasOwn(PLOT_CONNECTIONS, key) ? PLOT_CONNECTIONS[key] : plotConnectionOptions(source, target).find(([field]) => field === key)?.[1];
    if (!spec || remove && spec.required) throw new Error("This kind of connection can’t be changed here.");
    await process(source.file, (text, current) => {
      const list = plotList(current[key]);
      const matches = (value) => resolveFile(plotTarget(value), source.path)?.path === file.path;
      const exists = list.some(matches);
      if (remove ? !exists : exists) return text;
      if (spec.single && JSON.stringify(current[key]) !== JSON.stringify(item.fm[key])) throw new Error("This connection changed. Review the link and try again.");
      const next = remove ? list.filter((value) => !matches(value)) : [...list, plotLink(file.path)];
      return applyFrontmatter(text, { [key]: plotField(key, spec.single ? next.at(-1) : next.length ? next : null) });
    });
  }

  function adopt(option, scope, fields, body) {
    if (adopting.has(option.path)) return adopting.get(option.path);
    const operation = (async () => {
      const index = snapshot(scope);
      const fresh = index.byPath.get(option.path);
      const project = fresh && index.plans.get(fresh.planPath);
      if (!project) throw new Error("This possibility is no longer available.");
      if (!azurMayChange(fresh.fm)) throw new Error("Only the author can adopt this possibility.");
      const adopted = project.adopted.get(fresh);
      if (adopted) return adopted.file;
      return createInPlan("point", { ...fields, plot_origin: plotLink(fresh.path), plot_status: "planned" }, body, project.plan, scope);
    })().finally(() => adopting.delete(option.path));
    adopting.set(option.path, operation);
    return operation;
  }

  function changed(file, data) {
    const local = written.get(file.path);
    if (local && (!data || local.previous !== data)) written.delete(file.path);
  }

  function previewTrash(item) {
    const records = vault.getMarkdownFiles().map((file) => ({ file, fm: fmOf(file) })).filter(({ fm }) => plotKind(fm));
    const index = buildPlotIndex(records, (target, source) => resolve(target, source, () => true));
    const current = index.byPath.get(item.path);
    if (!current || current.file !== item.file || current.kind !== item.kind || current.id !== item.id) {
      throw new Error("This plot note has changed. Select it again to delete it.");
    }
    const project = index.plans.get(current.planPath);
    const related = current.kind === "plan" ? [...project.possibilities, ...project.points, ...project.threads, ...project.arcs]
      : project?.byAnchor.get(current) || [];
    const targets = [...related, current];
    if (targets.some(({ fm }) => !azurFmVisible(fm) || !azurMayChange(fm))) {
      throw new Error("Deletion includes plot notes you don’t have permission to delete.");
    }
    return { item: current, targets };
  }

  async function trash(preview) {
    if (trashing) throw new Error("Another deletion is already in progress.");
    trashing = true;
    let moved = 0;
    try {
      const current = previewTrash(preview.item);
      const reviewed = new Map(preview.targets.map((target) => [target.path, target]));
      const changed = "The plot notes changed while you were confirming. Open Delete again to review them.";
      if (current.targets.length !== reviewed.size) throw new Error(changed);
      for (const target of current.targets) {
        const previous = reviewed.get(target.path);
        const fm = readFrontmatter(await vault.read(target.file));
        if (previous?.file !== target.file || !azurFmVisible(fm) || !azurMayChange(fm) || plotKind(fm) !== previous.kind ||
          plotName(target.file, fm) !== previous.title || ["plot_id", "plot_plan", "plot_anchor"].some((key) => JSON.stringify(fm[key]) !== JSON.stringify(previous.fm[key]))) {
          throw new Error(changed);
        }
      }
      for (const { path, file } of current.targets) {
        if (vault.getAbstractFileByPath(path) !== file) throw new Error(changed);
        await vault.trash(file, false);
        written.delete(path);
        moved++;
      }
      return moved;
    } catch (error) {
      if (moved) throw new Error(`Moved ${moved} ${moved === 1 ? "note" : "notes"} to trash before stopping. ${error.message}`);
      throw error;
    } finally {
      trashing = false;
    }
  }

  return { snapshot, resolve, referenceScope, fmOf, createInPlan, edit, move, connection, adopt, previewTrash, trash, changed, forget: (path) => written.delete(path) };
}

module.exports = { makePlotStore, plotField, plotNote, plotFileName };
