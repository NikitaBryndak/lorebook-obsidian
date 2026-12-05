"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

function parseYaml(text) {
  const out = {};
  let key;
  const parse = (value) => {
    try { return JSON.parse(value); }
    catch { return value; }
  };
  for (const line of text.split(/\r?\n/)) {
    const pair = /^(\w+):(?: (.*))?$/.exec(line);
    const item = /^  - (.*)$/.exec(line);
    if (pair) { key = pair[1]; out[key] = pair[2] === undefined ? [] : parse(pair[2]); }
    else if (item && Array.isArray(out[key])) out[key].push(parse(item[1]));
  }
  return out;
}

class Modal {}
const realLoad = Module._load;
Module._load = function (name, ...args) {
  return name === "obsidian" ? { parseYaml, Modal, FuzzySuggestModal: class extends Modal {} } : realLoad.call(this, name, ...args);
};

const { readFrontmatter } = require("../src/frontmatter");
const { AZUR_PRIVACY, azurExportAudience } = require("../src/privacy-model");
const { plotInYears, plotKind, plotLink, plotYears, openPlotPossibilities } = require("../src/plot-model");
const { diplomacyRecordOptions, rebuild } = require("../src/record");
const { buildPlotGraph, layoutPlotGraph, projectPlotScene } = require("../src/plot-graph");
const { edgePath } = require("../src/plot-canvas");
const { chronicleWithPlots } = require("../src/plot-chronicle");
const { graphAdjacency, graphFit, graphZoom, graphDrag } = require("../src/graph-core");
const { makePlotStore, plotNote } = require("../src/plot-store");
const { azurExportSetup } = require("../src/player-export");
const { azurManuscript } = require("../src/manuscript");

function fakeVault(root) {
  const contents = new Map();
  const files = new Map();
  const folders = new Map();
  const trashed = [];
  const resolve = (name, from) => {
    const target = name.replace(/\.md$/i, "");
    return files.get(name) || files.get(`${target}.md`) || files.get(path.posix.join(path.posix.dirname(from), `${target}.md`)) ||
      [...files.values()].find((file) => file.basename === target);
  };
  function put(relative, text) {
    if (!files.has(relative)) files.set(relative, { path: relative, basename: path.posix.parse(relative).name, extension: path.posix.extname(relative).slice(1) });
    contents.set(relative, text);
    return files.get(relative);
  }
  const vault = {
    getMarkdownFiles: () => [...files.values()].filter((file) => file.extension === "md"),
    getFiles: () => [...files.values()],
    getAbstractFileByPath: (key) => files.get(key) || folders.get(key),
    read: async (file) => contents.get(file.path),
    cachedRead: async (file) => contents.get(file.path),
    create: async (relative, text) => put(relative, text),
    createFolder: async (relative) => folders.set(relative, { path: relative }),
    process: async (file, update) => { put(file.path, update(contents.get(file.path))); },
    trash: async (file, system) => {
      assert.equal(system, false);
      trashed.push(file.path);
      files.delete(file.path);
      contents.delete(file.path);
    },
    adapter: { getBasePath: () => root, read: async () => "{}" },
  };
  const metadataCache = { getFirstLinkpathDest: resolve, getFileCache: (file) => ({ frontmatter: readFrontmatter(contents.get(file.path) || "") }) };
  const plugin = { app: { metadataCache, vault }, settings: { excludedFolders: ["Demo"] }, manifest: { id: "lorebook" }, addCommand() {}, register() {} };
  return { plugin, vault, put, contents, metadataCache, trashed };
}

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lorebook-plot-test-"));
  try {
    const { plugin, vault, put, contents, metadataCache, trashed } = fakeVault(path.join(temp, "vault"));
    const demo = path.join(__dirname, "../examples/Lorebook showcase");
    for (const file of fs.readdirSync(demo).filter((name) => name.endsWith(".md"))) put(`Demo/${file}`, fs.readFileSync(path.join(demo, file), "utf8"));
    const store = makePlotStore(plugin);
    const planPath = "Demo/Brinescript - Plot Plan.md";
    const getDemo = () => store.snapshot(planPath).plans.get(planPath);
    let project = getDemo();
    assert.equal(store.snapshot("").plans.size, 0);
    assert.deepEqual(project.order.map((point) => point.title), ["Ione inspects the gate", "Reveal the breach", "Sign the Accord"]);
    const reveal = project.order[1], options = openPlotPossibilities(project, reveal);
    assert.equal(reveal.threads.length, 2);
    assert.notEqual(reveal.threads[0].arc, reveal.threads[1].arc);
    assert.equal(project.byThread.get(reveal.threads[0]).find((point) => point === reveal), reveal);
    assert.equal(reveal.date.ordinal < project.order[0].date.ordinal, true);
    assert.equal(options.length, 2);
    assert.equal(options[0].rejoin, project.order[2]);
    assert.deepEqual(store.snapshot(planPath).issues, []);

    const graphFor = (current, canSee = () => true) => buildPlotGraph(current, (target, source) => store.resolve(target, source, canSee));
    const between = (graph, a, b) => graph.edges.find((edge) => [edge.a, edge.b].includes(a) && [edge.a, edge.b].includes(b));
    const graph = graphFor(project);
    assert.equal(graph.nodes.get(reveal.path).item, reveal);
    assert.equal(graph.nodes.get(reveal.path).order, 2);
    assert.equal([...graph.nodes.values()].filter((node) => node.title === reveal.title).length, 1);
    assert.ok(between(graph, reveal.path, reveal.threads[0].path).links.some((link) => link.key === "plot_threads"));
    assert.ok(between(graph, reveal.path, reveal.threads[1].path).links.some((link) => link.key === "plot_threads"));
    assert.ok(between(graph, options[0].path, options[0].rejoin.path).links.some((link) => link.key === "plot_rejoin" && link.from === options[0].path));
    const cast = [...graph.nodes.values()].find((node) => node.kind === "character");
    assert.ok(cast && graph.adj.has(cast.path));
    assert.ok(!graphFor(project, (file) => file !== cast.path).nodes.has(cast.path));

    const worldCharacter = put("World/Archivist.md", "---\ntype: Encyclopedia\ncategory: Character\n---\n");
    const privateCharacter = put("World/Private Archivist.md", "---\ntype: Encyclopedia\ncategory: Character\ntitle: Sealed name\nauthor: Another author\nvisible_to: []\n---\n");
    const worldEvent = put("World/Treaty Day.md", "---\ntype: History\ncategory: Historical Event\n---\n");
    const worldPlan = put("World/Another Plan.md", plotNote("plan", { title: "Another Plan" }, ""));
    const referenceScope = store.referenceScope(planPath);
    assert.equal(referenceScope(worldCharacter.path), true);
    assert.equal(referenceScope(worldEvent.path), false);
    assert.equal(referenceScope(worldPlan.path), false);
    assert.equal(store.referenceScope(worldPlan.path)(cast.path), false);
    const previousApp = AZUR_PRIVACY.app;
    const previousViewer = AZUR_PRIVACY.viewer;
    try {
      AZUR_PRIVACY.app = plugin.app;
      AZUR_PRIVACY.viewer = "Planner author";
      assert.equal(referenceScope(privateCharacter.path), false);
      assert.equal(referenceScope(worldCharacter.path), true);
    } finally {
      AZUR_PRIVACY.app = previousApp;
      AZUR_PRIVACY.viewer = previousViewer;
    }
    await store.connection(reveal, "plot_characters", worldCharacter, planPath);
    assert.ok(graphFor(getDemo(), referenceScope).nodes.has(worldCharacter.path));
    assert.equal(store.snapshot(planPath).plans.has(worldPlan.path), false);
    await store.connection(getDemo().order[1], "plot_characters", worldCharacter, planPath, true);
    assert.equal(graphFor(getDemo(), referenceScope).nodes.has(worldCharacter.path), false);

    const pinned = new Map([[reveal.path, { x: 210, y: -110 }]]);
    const layout = layoutPlotGraph(graph, pinned);
    assert.equal(layout.get(reveal.path).x, 210);
    assert.equal(layout.get(reveal.path).y, -110);
    assert.ok([...layout.values()].every((node) => Number.isFinite(node.x) && Number.isFinite(node.y)));
    assert.deepEqual([...layoutPlotGraph(graph, pinned).values()].map((node) => [node.x, node.y]), [...layout.values()].map((node) => [node.x, node.y]));
    assert.match(edgePath(layout.get(reveal.path), layout.get(cast.path)).d, /^M .* L /);
    const overview = projectPlotScene(graph, { selected: planPath });
    assert.ok(overview.edges.length < graph.edges.length);
    assert.ok(!overview.nodes.has(cast.path));
    const revealScene = projectPlotScene(graph, { selected: reveal.path });
    assert.ok(revealScene.nodes.has(cast.path));
    assert.ok(between(revealScene, reveal.path, cast.path).links.some((link) => link.tone === "reference"));
    assert.ok(projectPlotScene(graph, { references: true }).nodes.has(cast.path));
    assert.ok(!projectPlotScene(graph, { references: true, hidden: new Set(["character"]) }).nodes.has(cast.path));
    assert.ok(projectPlotScene(graph, { selected: reveal.path, focused: true }).nodes.size < revealScene.nodes.size);
    assert.equal(graphAdjacency(graph.nodes, graph.edges).get(reveal.path).length, graph.adj.get(reveal.path).length);
    assert.deepEqual(graphFit({ minX: -100, maxX: 100, minY: -100, maxY: 100 }, { width: 300, height: 200 }, { paddingX: 40, min: .1, max: 2 }), { x: 150, y: 100, k: .8 });
    assert.deepEqual(graphZoom({ x: 3, y: 4, k: 1 }, 2, 10, 20, .2, 2), { x: -4, y: -12, k: 2 });
    assert.deepEqual(graphDrag({ x: 12, y: 14 }, 8, -4, 2), { x: 16, y: 12 });

    const nextPoint = project.order[2];
    await store.connection(reveal, "plot_leads_to", nextPoint.file, planPath);
    await store.connection(reveal, "plot_leads_to", nextPoint.file, planPath);
    assert.deepEqual(readFrontmatter(contents.get(reveal.path)).plot_leads_to, [plotLink(nextPoint.path)]);
    await store.connection(reveal, "plot_characters", cast.file, planPath);
    await store.edit(reveal, { witness: `[Witness](${encodeURI(cast.path)})` });
    let changedGraph = graphFor(getDemo());
    assert.ok(between(changedGraph, reveal.path, nextPoint.path).links.some((link) => link.key === "plot_leads_to" && link.from === reveal.path));
    const direct = between(projectPlotScene(changedGraph), reveal.path, nextPoint.path);
    assert.equal(direct.primary.key, "plot_leads_to");
    assert.ok(!direct.links.some((link) => link.key === "plot_order"));
    assert.ok(between(changedGraph, reveal.path, cast.path).links.some((link) => link.key === "witness"));
    assert.ok(between(changedGraph, reveal.path, cast.path).links.some((link) => link.key === "plot_characters"));
    await store.connection(reveal, "plot_characters", cast.file, planPath, true);
    assert.equal(readFrontmatter(contents.get(reveal.path)).plot_characters, undefined);
    await assert.rejects(store.connection(options[0], "plot_anchor", reveal.file, planPath, true), /can’t be changed/);
    changedGraph = graphFor(getDemo());
    assert.equal(between(changedGraph, reveal.path, cast.path).links.some((link) => link.key === "plot_characters"), false);

    await store.move(project, reveal, "earlier", project.order[0]);
    await assert.rejects(store.move(project, reveal, "later", project.order[2]), /Story order changed/);
    project = getDemo();
    assert.equal(project.order[0].title, reveal.title);
    assert.ok(store.snapshot(planPath).issues.some(({ reason }) => reason.includes("setup comes after")));
    await store.move(project, project.order[0], "later", project.order[1]);
    project = getDemo();

    const option = project.possibilities[0];
    const tasks = [store.adopt(option, planPath, { title: option.title, plot_threads: reveal.threads.map((thread) => plotLink(thread.path)) }, "The evidence comes out."),
      store.adopt(option, planPath, { title: option.title }, "Another attempt")];
    const [created, same] = await Promise.all(tasks);
    assert.equal(created, same);
    assert.equal(await store.adopt(option, planPath, { title: option.title }, "Third attempt"), created);
    assert.match(created.path, /^Demo\/Points\//);
    project = getDemo();
    assert.equal(project.unplaced.length, 1);
    assert.equal(project.adopted.get(project.possibilities[0]), project.unplaced[0]);
    assert.equal(openPlotPossibilities(project, project.order[1]).length, 1);
    await store.move(project, project.unplaced[0], "earlier", project.order[2]);
    assert.equal(getDemo().order[2].path, created.path);
    project = getDemo();
    await store.move(project, project.order[2], "unplace");
    project = getDemo();

    const before = contents.get(created.path);
    await store.edit(project.unplaced[0], { plot_status: "realized" });
    assert.equal(contents.get(created.path).includes("The evidence comes out."), true);
    await assert.rejects(store.edit(project.unplaced[0], { title: "Stale title" }, "Stale prose", before), /changed while you were editing/);
    const plainPlan = await store.createInPlan("plan", { title: "Tide / Turns" }, "A new campaign.", null, "");
    assert.equal(plotKind(readFrontmatter(contents.get(plainPlan.path))), "plan");
    assert.match(plainPlan.path, /^05 - Chronicle\/Lorebook Plots\/Tide Turns\//);
    const namedTwice = await store.createInPlan("plan", { title: "Tide / Turns" }, "Another campaign.", null, "");
    assert.match(namedTwice.path, /^05 - Chronicle\/Lorebook Plots\/Tide Turns 2\//);
    const mainPlan = store.snapshot("").byPath.get(plainPlan.path);
    const dated = await store.createInPlan("point", { title: "Reach the harbour", plot_status: "planned", plot_date: "1201-04-06" }, "", mainPlan, "");
    assert.match(dated.path, /Tide Turns\/Points\/Reach the harbour\.md$/);
    const early = contents.get(dated.path);
    assert.match(early, /> \[!azur-auto\]/);
    assert.match(early, /Reach the harbour has the proposed in-world date 1201-04-06/);
    const recordOptions = diplomacyRecordOptions(plugin.app, dated.path);
    assert.ok(early.includes(`[[${plainPlan.path.replace(/\.md$/, "")}|Tide / Turns]]`));
    assert.equal(readFrontmatter(early).plot_plan, plotLink(plainPlan.path));
    assert.equal(rebuild(early, dated.basename, recordOptions), early);
    const aliasedPoint = rebuild(early.replace("title: ", 'aliases: ["Landfall", "Reach the harbour"]\ntitle: '), "Point filename", recordOptions);
    assert.match(aliasedPoint, /> - Reach the harbour is also known as “Landfall”\./);
    const sample = plotNote("point", { title: "Test names", plot_lore: ["[[Lost notes/A different era#Origins]]", "[[World/Archivist|The witness]]", plotLink(privateCharacter.path)] }, "");
    const sampleRecord = rebuild(sample, "Test names", recordOptions);
    assert.match(sampleRecord, /> - Test names references \[\[Lost notes\/A different era#Origins\|A different era\]\]/);
    assert.match(sampleRecord, /> - Test names references \[\[World\/Archivist\|The witness\]\]/);
    assert.match(sampleRecord, /> - Test names references \[\[World\/Private Archivist\|Private Archivist\]\]/);
    assert.doesNotMatch(sampleRecord, /Sealed name/);
    assert.match(rebuild(contents.get(options[0].path), options[0].title), /Details of the branch are hypothetical/);
    const laterPlan = store.snapshot("").byPath.get(namedTwice.path);
    const later = await store.createInPlan("point", { title: "The harbour becomes a capital", plot_status: "realized", plot_date: "1352-09-11" }, "The harbour grows.", laterPlan, "");
    const source = store.snapshot("").byPath.get(dated.path);
    await assert.rejects(store.connection(source, "plot_depends_on", later, ""), /can’t be changed/);
    await store.connection(source, "plot_leads_to", later, "");
    assert.match(contents.get(dated.path), /Reach the harbour is linked as leading to /);
    const worldIndex = store.snapshot("");
    const earlyProject = worldIndex.plans.get(plainPlan.path);
    const earlyGraph = buildPlotGraph(earlyProject, store.resolve, worldIndex);
    const lateGraph = buildPlotGraph(worldIndex.plans.get(namedTwice.path), store.resolve, worldIndex);
    assert.equal(earlyGraph.nodes.get(later.path).planPath, namedTwice.path);
    assert.equal(lateGraph.nodes.get(dated.path).planPath, plainPlan.path);
    assert.ok(between(lateGraph, dated.path, later.path).links.some(link => link.key === "plot_leads_to" && link.from === dated.path));
    assert.equal(projectPlotScene(earlyGraph).nodes.has(later.path), false);
    assert.equal(projectPlotScene(earlyGraph, { selected: dated.path }).nodes.has(later.path), true);
    const years = { from: 1201, to: 1201, undated: false };
    assert.deepEqual(plotYears(earlyProject), { first: 1201, last: 1201 });
    assert.equal(plotInYears(null, years), false);
    const filtered = projectPlotScene(earlyGraph, { references: true, include: node => node.kind !== "point" || plotInYears(node.date, years) });
    assert.ok(filtered.nodes.has(dated.path));
    assert.ok(!filtered.nodes.has(later.path));
    const demoRecords = vault.getMarkdownFiles().filter((file) => file.path.startsWith("Demo/")).map((file) => ({ file, fm: store.fmOf(file) }));
    const demoHistory = demoRecords.filter(({ fm }) => fm?.category === "Historical Event").map(({ file, fm }) => ({ path: file.path, name: file.basename, category: fm.category, fm }));
    const demoTimeline = chronicleWithPlots(demoHistory, demoRecords, store.resolve);
    assert.equal(demoTimeline.length, demoHistory.length);
    assert.ok(demoTimeline.find(({ path }) => path.endsWith("Breach at Ternlock.md")).plotNotes.some(({ path }) => path === reveal.path));
    const worldRecords = [plainPlan, dated].map((file) => ({ file, fm: store.fmOf(file) }));
    assert.deepEqual(chronicleWithPlots([], worldRecords, store.resolve).map(({ path, plotOnly, fm }) => [path, plotOnly, fm.start, fm.status]),
      [[dated.path, true, "1201-04-06", "Planned plot point"]]);
    await store.edit(store.snapshot("").byPath.get(dated.path), { plot_date: "1201" });
    assert.equal(readFrontmatter(contents.get(dated.path)).plot_date, "1201");
    assert.match(contents.get(dated.path), /proposed in-world date 1201 in the plan/);
    worldRecords[1].fm = store.fmOf(dated);
    assert.equal(chronicleWithPlots([], worldRecords, store.resolve)[0].fm.start, "1201");
    const linked = getDemo().points.find(({ path }) => path === reveal.path);
    const linkedYear = String(linked.date.year).padStart(4, "0");
    await store.edit(linked, { plot_date: linkedYear });
    const updatedDemo = store.snapshot(planPath);
    assert.equal(updatedDemo.byPath.get(linked.path).date.ordinal, linked.date.ordinal);
    assert.ok(!updatedDemo.issues.some(({ item, key }) => item.path === linked.path && key === "plot_date"));

    const plotTitle = "Sealed Ending";
    const secret = put(`${plotTitle}.md`, plotNote("arc", { title: plotTitle }, "SPOILER PROSE", ""));
    const book = put("Book.md", '---\ntype: Manuscript\nchapters:\n  - "[[Chapter]]"\n  - "[[Sealed Ending|Leaking chapter label]]"\n---\n');
    const chapter = put("Chapter.md", '---\nplot_draft: "[[Sealed Ending]]"\nrelated:\n  - "[[Sealed Ending|Leaking property alias]]"\n  - "[[Book]]"\nsingle: "[[Sealed Ending|Leaking scalar alias]]"\n---\n\nChapter prose [[Sealed Ending|Leaking wiki alias]] and [Leaking Markdown alias](Sealed%20Ending.md).\n');
    put("Board.canvas", JSON.stringify({ nodes: [{ id: "p", type: "file", file: secret.path }, { id: "t", type: "text", text: "[[Sealed Ending|Leaking Canvas alias]]" }], edges: [{ fromNode: "p", toNode: "t", label: "Leaking edge" }] }));
    put("01 - Campaigns/Lorebook Plots/Leaking snapshot.canvas", '{"nodes":[],"edges":[]}');
    const normalCache = metadataCache.getFileCache;
    metadataCache.getFileCache = (file) => file === secret ? null : normalCache(file);

    azurManuscript(plugin);
    const loaded = await plugin.azurManuscript.gather(book);
    assert.equal(loaded.links.length, 1);
    assert.ok(loaded.links[0].ref.text.includes("Chapter prose"));
    assert.doesNotMatch(loaded.links[0].ref.text.split("---").at(-1), /Leaking|Sealed Ending|SPOILER/);

    azurExportSetup(plugin);
    const exported = path.join(temp, "export");
    await plugin.azurExport.run(azurExportAudience({ type: "person", name: "A reader" }, {}), exported);
    const exportedChapter = fs.readFileSync(path.join(exported, chapter.path), "utf8");
    assert.match(exportedChapter, /\[\[Book\]\]/);
    assert.doesNotMatch(exportedChapter, /Leaking|Sealed Ending|plot_draft|SPOILER/);
    assert.equal(fs.existsSync(path.join(exported, secret.path)), false);
    assert.equal(fs.existsSync(path.join(exported, "01 - Campaigns/Lorebook Plots")), false);
    assert.doesNotMatch(fs.readFileSync(path.join(exported, "Board.canvas"), "utf8"), /Sealed Ending|Leaking/);
    assert.equal(vault.getAbstractFileByPath(secret.path), secret);
    assert.equal(AZUR_PRIVACY.viewer, "");

    const pointToTrash = getDemo().order[1];
    const pointPreview = store.previewTrash(pointToTrash);
    assert.deepEqual(pointPreview.targets.map((item) => item.kind), ["possibility", "possibility", "point"]);
    const oneOption = pointPreview.targets[0];
    const originalOption = contents.get(oneOption.path);
    put(oneOption.path, originalOption.replace("plot_status: open", "plot_status: open\nauthor: Another author"));
    AZUR_PRIVACY.viewer = "Planner author";
    await assert.rejects(store.trash(pointPreview), /permission/);
    assert.equal(trashed.length, 0);
    AZUR_PRIVACY.viewer = "";
    put(oneOption.path, originalOption.replace(/^title: .*$/m, "title: Changed title"));
    await assert.rejects(store.trash(pointPreview), /changed while you were confirming/);
    assert.equal(trashed.length, 0);
    put(oneOption.path, originalOption);
    assert.equal(await store.trash(pointPreview), 3);
    assert.equal(getDemo().order.length, 2);
    assert.ok(vault.getAbstractFileByPath("Demo/Brinescript - Breach at Ternlock.md"));
    assert.ok(vault.getAbstractFileByPath(created.path));
    const demoPreview = store.previewTrash(getDemo().plan);
    assert.equal(await store.trash(demoPreview), 8);
    assert.equal(trashed.at(-1), planPath);
    assert.ok(vault.getAbstractFileByPath("Demo/Brinescript - The Two-Key Accord.md"));
    assert.ok(vault.getAbstractFileByPath(plainPlan.path));
    console.log("Plot graph, metadata links, layout, adoption, edit conflict, trash, chronology, manuscript, and player export checks passed");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
