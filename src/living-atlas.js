"use strict";

const { LOREBOOK_ATLAS_FOLDER, LOREBOOK_DEMO_FOLDER } = require("./config");
const { Notice, TFile } = require("obsidian");
const { azurEnsureFolder } = require("./vault-setup");
const { azurFoldViewHeader } = require("./view-controls");
const { azurLoreGraphFor, azurLoreLinkTarget } = require("./world-history");
const { azurIsHistoricalEvent, azurIsLoreLocation, azurLorePathInScope, azurOutputFolder } = require("./world-scope");

// ---------- Living Atlas: offline maps and scoped location pins ----------

function azurAtlasCoordinate(value) {
  if (typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function azurAtlasCompare(a, b) {
  return a.name.localeCompare(b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function azurAtlasPins(graph, mapPath) {
  const pins = [];
  const seen = new Set();
  for (const record of graph.incoming(mapPath, "atlas_map")) {
    if (!azurIsLoreLocation(record) || seen.has(record.path)) continue;
    const x = azurAtlasCoordinate(record.fm.atlas_x);
    const y = azurAtlasCoordinate(record.fm.atlas_y);
    if (x === null || y === null) continue;
    pins.push({ path: record.path, name: record.name, x, y });
    seen.add(record.path);
  }
  return pins.sort(azurAtlasCompare);
}

function azurLivingAtlas(plugin) {
  const { ItemView, MarkdownView, Keymap, Modal, FuzzySuggestModal, normalizePath, TFolder } = require("obsidian");
  const { workspace, metadataCache, vault, fileManager } = plugin.app;
  const VIEW_TYPE = "azur-living-atlas";
  const isMap = (record) => !!record?.fm && Object.prototype.hasOwnProperty.call(record.fm, "atlas_image");
  const imageExtensions = new Set(["apng", "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"]);
  const zoomLevels = [1, 1.5, 2, 3, 4];
  const validName = (name) => !!name && !/[\\/:*?"<>|#^[\]\x00-\x1f]/.test(name) && !/[. ]$/.test(name);
  const isImage = (file) => file instanceof TFile && imageExtensions.has(file.extension.toLowerCase());

  function mapAsset(map) {
    const raw = map.fm.atlas_image;
    const match = typeof raw === "string" && /^!?\[\[([^\r\n]+)\]\]$/.exec(raw.trim());
    const target = match ? match[1].split("|", 1)[0].trim() : "";
    if (!target || /^[a-z][a-z0-9+.-]*:|^[/\\]|[\[\]]/i.test(target)) {
      return { problem: "This map has no usable image. Open its map note and link a vault image, or create a new map." };
    }
    const file = metadataCache.getFirstLinkpathDest(target, map.path);
    if (!(file instanceof TFile)) {
      return { problem: "The linked image is missing. Open the map note and link to an available vault image." };
    }
    if (!isImage(file)) {
      return { problem: "The linked file is not a supported map image. Link to an SVG, PNG, or other browser image." };
    }
    return { url: vault.getResourcePath(file), path: file.path };
  }

  function labelControl(parent, text, tag, attr) {
    const label = parent.createEl("label", { cls: "azur-atlas-field" });
    label.createSpan({ text, cls: "azur-atlas-label" });
    return label.createEl(tag, { attr });
  }

  function action(parent, text, key, callback, cls = "") {
    const el = parent.createEl("button", { text, cls, attr: { type: "button", "data-atlas-focus": key } });
    el.addEventListener("click", callback);
    return el;
  }

  const setPosition = (element, x, y) => {
    element.style.left = `${x}%`;
    element.style.top = `${y}%`;
  };

  class MapImagePicker extends FuzzySuggestModal {
    constructor(select) {
      super(plugin.app);
      this.select = select;
      // Demo scope isolates map and location notes, not their image attachments.
      this.images = vault.getFiles().filter((file) => isImage(file) && validName(file.name));
      this.setPlaceholder("Search images by name or folder");
    }
    getItems() { return this.images; }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.select(file); }
  }

  class NewMapModal extends Modal {
    constructor(atlas) {
      super(plugin.app);
      this.atlas = atlas;
      const imageFolder = normalizePath(azurOutputFolder(plugin.settings, "picturesFolder", "Images"));
      this.imageFolder = imageFolder === "/" ? "" : imageFolder;
      this.image = null;
      this.upload = null;
      this.saving = false;
    }

    onOpen() {
      this.setTitle("New map");
      const root = this.contentEl;
      root.addClass("azur-atlas-create", "azur-dialog");
      root.createEl("p", { text: `Choose a map image. Your new map will be saved in ${LOREBOOK_ATLAS_FOLDER} and open in the Atlas.` });
      this.name = labelControl(root, "Map name", "input", { type: "text", placeholder: "e.g. Northern Coast" });
      this.name.addEventListener("input", () => this.updateForm());
      const image = root.createDiv({ cls: "azur-atlas-create-image" });
      image.createEl("h3", { text: "Map image" });
      this.chosen = image.createEl("p", { attr: { role: "status" } });
      const fileInput = image.createEl("input", { attr: { type: "file", accept: [...imageExtensions].map((ext) => "." + ext).join(","), hidden: "" } });
      fileInput.addEventListener("change", () => {
        const upload = fileInput.files?.[0];
        fileInput.value = "";
        if (!upload) return;
        const ext = upload.name.split(".").pop().toLowerCase();
        if (!imageExtensions.has(ext)) {
          this.error.textContent = "Choose an image such as a JPEG, PNG, WebP or SVG.";
          return;
        }
        this.selectImage(null, upload);
      });
      const choices = image.createDiv({ cls: "azur-atlas-create-actions" });
      this.pick = action(choices, "Choose vault image", "choose-map-image",
        () => new MapImagePicker((file) => this.selectImage(file, null)).open());
      this.import = action(choices, "Import image", "import-map-image", () => fileInput.click());
      this.error = root.createEl("p", { cls: "azur-atlas-editor-error", attr: { role: "alert" } });
      const actions = root.createDiv({ cls: "azur-atlas-create-actions" });
      this.cancel = action(actions, "Cancel", "cancel-map", () => this.close());
      this.create = action(actions, "Create map", "create-map", () => this.save(), "mod-cta");
      this.name.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing && !this.create.disabled) {
          event.preventDefault();
          void this.save();
        }
      });
      this.updateForm();
      this.name.focus();
    }

    selectImage(file, upload) {
      this.image = file;
      this.upload = upload;
      const suggestion = file?.basename || upload.name.replace(/\.[^.]+$/, "");
      if (!this.name.value.trim() && validName(suggestion)) this.name.value = suggestion;
      this.updateForm();
    }

    updateForm() {
      this.error.textContent = "";
      this.chosen.textContent = this.image?.path
        || (this.upload ? `${this.upload.name} · copied to ${this.imageFolder || "the vault root"} on create` : "No image selected");
      this.create.disabled = this.saving || !(this.image || this.upload) || !this.name.value.trim();
      this.name.disabled = this.cancel.disabled = this.pick.disabled = this.import.disabled = this.saving;
      this.create.textContent = this.saving ? "Creating map…" : "Create map";
    }

    async save() {
      if (this.create.disabled) return;
      const name = this.name.value.trim();
      if (!validName(name)) {
        this.error.textContent = "Use a map name without slashes, brackets or other filename punctuation.";
        this.name.focus();
        return;
      }
      const path = `${LOREBOOK_ATLAS_FOLDER}/${name}.md`;
      if (!azurLorePathInScope(plugin, null, path)) {
        this.error.textContent = `${LOREBOOK_ATLAS_FOLDER} is excluded. Remove it from Excluded folders in Lorebook settings to create maps.`;
        return;
      }
      if (vault.getAbstractFileByPath(path)) {
        this.error.textContent = "A note already has this name in the destination folder. Choose another name.";
        this.name.focus();
        return;
      }
      this.saving = true;
      this.updateForm();
      let imported, map;
      const ensureFolder = async (folder, label) => {
        if (!folder || vault.getAbstractFileByPath(folder) instanceof TFolder) return;
        const failures = [];
        await azurEnsureFolder(vault, folder, { foldersCreated: [] }, failures);
        if (failures.length || !(vault.getAbstractFileByPath(folder) instanceof TFolder)) {
          throw new Error(`The ${label} folder “${folder}” is not available.`);
        }
      };
      try {
        await ensureFolder(LOREBOOK_ATLAS_FOLDER, "map");
        if (this.upload) {
          await ensureFolder(this.imageFolder, "image");
          const imagePrefix = this.imageFolder ? this.imageFolder + "/" : "";
          const ext = this.upload.name.split(".").pop().toLowerCase();
          let imagePath = `${imagePrefix}${name} - map.${ext}`;
          for (let n = 2; vault.getAbstractFileByPath(imagePath); n++) {
            imagePath = `${imagePrefix}${name} - map ${n}.${ext}`;
          }
          imported = await vault.createBinary(imagePath, await this.upload.arrayBuffer());
        }
        const image = imported || this.image;
        if (!isImage(image) || vault.getAbstractFileByPath(image.path) !== image) {
          throw new Error("Choose an image that is still in the vault.");
        }
        const target = metadataCache.fileToLinktext(image, path, false);
        const asset = JSON.stringify(`[[${target}]]`);
        map = await vault.create(path, `---\natlas_image: ${asset}\n---\n\n# ${name}\n\n\`\`\`lorebook-atlas\n\`\`\`\n\n![[${target}]]\n`);
      } catch (error) {
        this.saving = false;
        if (imported && !map) {
          try { await vault.delete(imported); }
          catch (cleanup) { console.error("Lorebook Atlas: could not remove unused imported image", cleanup); }
        }
        this.updateForm();
        this.error.textContent = error.message || "Could not create the map.";
        return;
      }
      this.close();
      this.atlas.showFrom(null, false, map.path);
    }
  }

  class LivingAtlasView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.sourceFile = null;
      this.mapPath = "";
      this.selectedPath = "";
      this.draft = null;
      this.saving = false;
      this.opened = false;
      this.refreshTimer = null;
      this.pendingMap = "";
      this.camera = { step: 0, left: 0, top: 0 };
      this.placeQuery = "";
    }

    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Living Atlas"; }
    getIcon() { return "map"; }

    getState() {
      return { sourcePath: this.sourceFile?.path, mapPath: this.mapPath, selectedPath: this.selectedPath };
    }

    async setState(state, result) {
      await super.setState(state, result);
      this.sourceFile = state?.sourcePath ? vault.getAbstractFileByPath(state.sourcePath) : null;
      this.mapPath = state?.mapPath || "";
      this.selectedPath = state?.selectedPath || "";
      this.refresh();
    }

    async onOpen() {
      this.opened = true;
      this.contentEl.addClass("azur-atlas");
      const refreshSoon = () => {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => this.refresh(), 150);
      };
      this.registerEvent(metadataCache.on("changed", refreshSoon));
      this.registerEvent(metadataCache.on("resolved", refreshSoon));
      this.registerEvent(vault.on("create", refreshSoon));
      this.registerEvent(vault.on("modify", (file) => {
        if (file.path === this.asset?.path) refreshSoon();
      }));
      this.registerEvent(vault.on("delete", refreshSoon));
      this.registerEvent(vault.on("rename", (file, oldPath) => {
        if (this.mapPath === oldPath) this.mapPath = file.path;
        if (this.selectedPath === oldPath) this.selectedPath = file.path;
        if (this.draft?.path === oldPath) this.draft.path = file.path;
        refreshSoon();
      }));
      this.refresh();
    }

    async onClose() {
      this.opened = false;
      clearTimeout(this.refreshTimer);
      this.image = null;
      this.contentEl.empty();
    }

    showFrom(sourceFile, edit, pendingMap = "") {
      if (this.saving) {
        new Notice("Wait for the current atlas pin to finish saving.");
        return;
      }
      this.sourceFile = sourceFile;
      this.pendingMap = pendingMap;
      this.draft = null;
      this.refresh(sourceFile?.path, edit);
    }

    refresh(sourcePath, edit) {
      if (!this.opened) return;
      this.graph = azurLoreGraphFor(plugin, this.sourceFile, this.draft ? null : plugin.worldYear);
      this.maps = this.graph.records.filter(isMap).sort(azurAtlasCompare);
      this.locations = this.graph.records.filter(azurIsLoreLocation).sort(azurAtlasCompare);
      const previousMap = this.mapPath;
      const source = this.graph.byPath.get(this.pendingMap || sourcePath);
      if (isMap(source)) {
        this.mapPath = source.path;
        if (this.pendingMap) this.selectedPath = "";
        this.pendingMap = "";
      }
      if (source && azurIsLoreLocation(source)) {
        this.selectedPath = source.path;
        this.mapPath = this.graph.outgoing(source.path, "atlas_map").find(isMap)?.path || this.mapPath;
      }
      if (!isMap(this.graph.byPath.get(this.mapPath))) this.mapPath = this.maps[0]?.path || "";
      if (previousMap !== this.mapPath) this.resetMapNavigation();
      this.pins = this.mapPath ? azurAtlasPins(this.graph, this.mapPath) : [];
      const selected = this.graph.byPath.get(this.selectedPath);
      if (!azurIsLoreLocation(selected) || (previousMap !== this.mapPath && !azurIsLoreLocation(source))) {
        this.selectedPath = this.pins[0]?.path || "";
      }
      if (edit && this.mapPath && this.locations.length) this.draft = this.draftFor(this.selectedPath);
      this.paint(edit && this.draft ? "edit-location" : undefined);
    }

    onLorebookYearChange() { if (!this.draft && !this.saving) this.refresh(); }

    resetMapNavigation() {
      this.camera.step = this.camera.left = this.camera.top = 0;
      this.placeQuery = "";
    }

    switchMap(path, place = "", focus = "map") {
      this.mapPath = path;
      this.resetMapNavigation();
      this.pins = azurAtlasPins(this.graph, path);
      this.selectedPath = place || this.pins[0]?.path || "";
      this.paint(focus);
    }

    draftFor(path) {
      const pin = this.pins.find((pin) => pin.path === path);
      return { path, x: pin ? String(pin.x) : "", y: pin ? String(pin.y) : "" };
    }

    paint(nextFocus) {
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      const focus = nextFocus || (root.contains(active) ? active.dataset.atlasFocus : "");
      const scroll = root.scrollTop;
      if (this.mapReady && this.viewport?.dataset.atlasMap === this.mapPath) {
        this.camera.left = this.viewport.scrollLeft;
        this.camera.top = this.viewport.scrollTop;
      }
      root.empty();
      this.image = null;
      this.mapReady = false;
      this.viewport = null;
      this.asset = null;
      this.editor = null;
      this.preview = null;
      this.markers = new Map();
      this.rows = new Map();

      const shell = root.createDiv({ cls: "azur-atlas-shell" });
      const header = shell.createEl("header", { cls: "azur-atlas-header azur-view-bar azur-view-bar-stacked" });
      header.createEl("h2", { cls: "azur-view-title", text: "Living Atlas" });
      if (this.sourceFile?.path.startsWith(LOREBOOK_DEMO_FOLDER + "/")) {
        const scope = header.createDiv({ cls: "azur-atlas-scope" });
        scope.createSpan({ text: "Demo atlas · separate from your vault maps" });
        const leave = action(scope, "View vault maps", "vault-maps", () => this.showFrom(null, false));
        leave.disabled = !!this.draft;
      }
      const map = this.graph.byPath.get(this.mapPath);
      if (!map) {
        const blank = shell.createDiv({ cls: "azur-atlas-empty azur-ui-empty" });
        blank.createEl("h2", { text: this.pendingMap ? "Opening your map…" : "Create your first map" });
        if (!this.pendingMap) {
          blank.createEl("p", { text: "Start with an image from your vault or your device. Then add pins that link to your Location notes." });
          action(blank, "New map", "new-map", () => new NewMapModal(this).open(), "mod-cta");
        }
        return;
      }

      const toolbar = header.createDiv({ cls: "azur-atlas-toolbar" });
      const select = this.mapSelect = labelControl(toolbar, "Map", "select", { "data-atlas-focus": "map", class: "dropdown" });
      this.addOptions(select, this.maps);
      select.value = this.mapPath;
      select.disabled = !!this.draft || this.saving;
      select.addEventListener("change", () => this.switchMap(select.value));
      this.noteLink(toolbar, map, "Open map note");
      const newMap = action(toolbar, this.pendingMap ? "Opening map…" : "New map", "new-map", () => new NewMapModal(this).open());
      newMap.disabled = !!this.pendingMap || !!this.draft;
      const addPin = action(toolbar, this.pins.length ? "Add pin" : "Add first pin", "edit", () => this.beginPin(""), "mod-cta");
      addPin.disabled = !this.locations.length || !!this.draft;
      if (!this.locations.length) addPin.title = "Create a Location note first";
      if (this.draft) this.paintEditor(shell, map);

      const body = shell.createDiv({ cls: "azur-atlas-body" });
      this.paintMap(body, map);
      const rail = body.createEl("aside", { cls: "azur-atlas-rail" });
      azurFoldViewHeader(this, plugin, shell, header, { panels: [rail] });
      this.paintLocations(rail);
      this.details = rail.createEl("section", { cls: "azur-atlas-details", attr: { "aria-label": "Location details" } });
      this.updateSelection();
      this.syncDraft();
      root.scrollTop = scroll;
      if (focus) {
        for (const el of root.querySelectorAll("[data-atlas-focus]")) {
          if (el.dataset.atlasFocus !== focus) continue;
          if (focus.startsWith("marker:") && !this.mapReady) this.rows.get(focus.slice(7))?.focus({ preventScroll: true });
          else el.focus({ preventScroll: true });
          break;
        }
      }
    }

    beginPin(path) {
      this.draft = this.draftFor(path);
      this.paint(path ? "map-viewport" : "edit-location");
    }

    addOptions(select, records) {
      const counts = new Map();
      for (const { name } of records) counts.set(name, (counts.get(name) || 0) + 1);
      for (const { name, path } of records) {
        select.createEl("option", { text: counts.get(name) > 1 ? path : name, attr: { value: path, title: path } });
      }
    }

    paintMap(parent, map) {
      const surface = parent.createDiv({ cls: "azur-atlas-surface" });
      const status = surface.createEl("p", { cls: "azur-atlas-map-status", attr: { role: "status" } });
      this.asset = mapAsset(map);
      if (this.asset.problem) {
        status.textContent = this.asset.problem;
        return;
      }
      status.textContent = "Loading map image…";
      const tools = surface.createDiv({ cls: "azur-atlas-map-tools azur-view-control-panel", attr: { hidden: "" } });
      const hint = tools.createEl("p", { cls: "azur-atlas-map-hint" });
      const zoom = tools.createDiv({ cls: "azur-atlas-zoom", attr: { role: "group", "aria-label": "Map zoom" } });
      const less = action(zoom, "−", "zoom-out", () => moveZoom(this.camera.step - 1));
      less.setAttribute("aria-label", "Zoom out");
      const fit = action(zoom, "Fit map", "zoom-fit", () => moveZoom(0));
      const more = action(zoom, "+", "zoom-in", () => moveZoom(this.camera.step + 1));
      more.setAttribute("aria-label", "Zoom in");
      const viewport = this.viewport = surface.createDiv({ cls: "azur-atlas-viewport", attr: {
        tabindex: "0", role: "region", "aria-label": "Map image", hidden: "", "data-atlas-map": map.path, "data-atlas-focus": "map-viewport",
      } });
      const board = viewport.createDiv({ cls: "azur-atlas-board" });
      board.toggleClass("is-editing", !!this.draft);
      const img = this.image = board.createEl("img", { cls: "azur-atlas-image", attr: { alt: `${map.name} map`, draggable: "false" } });
      const applyZoom = () => {
        const step = this.camera.step;
        const level = zoomLevels[step];
        board.style.setProperty("--az-atlas-zoom", level);
        less.disabled = fit.disabled = step === 0;
        more.disabled = step === zoomLevels.length - 1;
        viewport.classList.toggle("is-pan-ready", !!step && !this.draft);
        hint.textContent = this.draft ? "Click the map to place the pin."
          : step ? "Drag to pan. Select a pin or find a place in the list."
          : "Select a pin to explore a place. Zoom in for a closer look.";
      };
      const moveZoom = (step) => {
        if (step < 0 || step >= zoomLevels.length || step === this.camera.step) return;
        const x = (viewport.scrollLeft + viewport.clientWidth / 2 - board.offsetLeft) / board.offsetWidth;
        const y = (viewport.scrollTop + viewport.clientHeight / 2) / board.offsetHeight;
        this.camera.step = step;
        applyZoom();
        if (!step) viewport.scrollTo(0, 0);
        else viewport.scrollTo(board.offsetLeft + x * board.offsetWidth - viewport.clientWidth / 2,
          y * board.offsetHeight - viewport.clientHeight / 2);
      };
      let drag;
      img.addEventListener("pointerdown", (event) => {
        if (this.draft || !this.camera.step || event.pointerType !== "mouse" || event.button !== 0) return;
        event.preventDefault();
        viewport.setPointerCapture(event.pointerId);
        drag = { x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop };
        viewport.classList.add("is-panning");
      });
      viewport.addEventListener("pointermove", (event) => {
        if (drag) viewport.scrollTo(drag.x - event.clientX, drag.y - event.clientY);
      });
      viewport.addEventListener("lostpointercapture", () => {
        drag = null;
        viewport.classList.remove("is-panning");
      });
      for (const [index, pin] of this.pins.entries()) {
        const marker = action(board, String(index + 1), `marker:${pin.path}`, () => this.selectLocation(pin.path), "azur-atlas-marker");
        marker.title = pin.name;
        marker.setAttribute("aria-label", pin.name);
        marker.disabled = !!this.draft;
        setPosition(marker, pin.x, pin.y);
        this.markers.set(pin.path, marker);
      }
      this.preview = board.createSpan({ cls: "azur-atlas-preview", text: "+", attr: { "aria-hidden": "true" } });
      this.preview.hidden = true;
      img.addEventListener("load", () => {
        if (this.image !== img) return;
        this.mapReady = true;
        board.style.setProperty("--az-atlas-ratio", img.naturalWidth / img.naturalHeight);
        applyZoom();
        viewport.hidden = tools.hidden = false;
        viewport.scrollTo(this.camera.left, this.camera.top);
        if (this.draft?.path) this.centerMapOn(this.draft.path);
        status.hidden = true;
        this.syncDraft();
      });
      img.addEventListener("error", () => {
        if (this.image !== img) return;
        this.mapReady = false;
        viewport.hidden = tools.hidden = true;
        status.hidden = false;
        status.textContent = "The linked image could not be displayed. Check that the attachment opens in Obsidian.";
        this.syncDraft();
      });
      img.addEventListener("click", (event) => {
        if (!this.mapReady || !this.draft?.path || this.saving) return;
        const rect = img.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const percent = (point, origin, size) => String(Math.round(Math.max(0, Math.min(100, (point - origin) * 100 / size)) * 100) / 100);
        this.editor.x.value = this.draft.x = percent(event.clientX, rect.left, rect.width);
        this.editor.y.value = this.draft.y = percent(event.clientY, rect.top, rect.height);
        this.editor.error.textContent = "";
        this.syncDraft();
      });
      img.src = this.asset.url;
    }

    paintLocations(rail) {
      const section = rail.createEl("section", { cls: "azur-atlas-locations", attr: { "aria-label": "Locations on this map" } });
      section.createEl("h2", { text: "Locations" });
      if (!this.pins.length) {
        section.createEl("p", { text: this.locations.length
          ? "No pins yet. Choose Add first pin to put a location on the map."
          : "Create a Location note with New entry, then return here to pin it." });
        return;
      }
      const search = labelControl(section, "Find a place", "input", {
        type: "search", placeholder: "Search this map", "data-atlas-focus": "place-search",
      });
      search.value = this.placeQuery;
      const list = section.createEl("ul", { cls: "azur-atlas-pin-list" });
      for (const [index, pin] of this.pins.entries()) {
        const row = action(list.createEl("li"), "", `row:${pin.path}`, () => this.selectLocation(pin.path, true), "azur-atlas-row");
        row.title = pin.path;
        row.createSpan({ cls: "azur-atlas-index", text: String(index + 1), attr: { "aria-hidden": "true" } });
        row.createSpan({ text: pin.name });
        this.rows.set(pin.path, row);
      }
      const empty = section.createEl("p", { text: "No places match your search.", attr: { hidden: "", role: "status" } });
      const filter = () => {
        this.placeQuery = search.value;
        const query = search.value.trim().toLowerCase();
        let count = 0;
        for (const [i, pin] of this.pins.entries()) {
          const hit = pin.name.toLowerCase().includes(query);
          list.children[i].hidden = !hit;
          if (hit) count++;
        }
        empty.hidden = count !== 0;
      };
      search.addEventListener("input", filter);
      filter();
    }

    centerMapOn(path) {
      if (!this.mapReady || !this.viewport) return;
      const pin = this.markers.get(path);
      if (!pin) return;
      const view = this.viewport.getBoundingClientRect(), rect = pin.getBoundingClientRect();
      this.viewport.scrollBy(rect.left + rect.width / 2 - view.left - this.viewport.clientWidth / 2,
        rect.top + rect.height / 2 - view.top - this.viewport.clientHeight / 2);
    }

    selectLocation(path, center = false) {
      this.selectedPath = path;
      this.updateSelection();
      if (center) this.centerMapOn(path);
      if (this.details.getBoundingClientRect().top >= this.contentEl.getBoundingClientRect().bottom) {
        this.details.scrollIntoView({ block: "nearest" });
      }
    }

    browseLocation(path) {
      const map = this.graph.outgoing(path, "atlas_map").find(isMap);
      if (map && map.path !== this.mapPath) this.switchMap(map.path, path, "location-detail");
      else {
        this.selectLocation(path, true);
        this.details.querySelector("h2")?.focus();
      }
    }

    updateSelection() {
      for (const buttons of [this.markers, this.rows]) {
        for (const [path, button] of buttons) button.setAttribute("aria-pressed", String(path === this.selectedPath));
      }
      const panel = this.details;
      panel.empty();
      const record = this.graph.byPath.get(this.selectedPath);
      if (!record) return;
      const pinned = this.markers.has(record.path);
      panel.createEl("h2", { text: record.name, attr: { tabindex: "-1", "data-atlas-focus": "location-detail" } });
      if (!pinned) panel.createEl("p", { cls: "azur-atlas-location-meta", text: "Not pinned on this map." });
      const tools = panel.createDiv({ cls: "azur-atlas-place-tools" });
      this.noteLink(tools, record, "Open location note");
      const edit = action(tools, pinned ? "Move pin" : "Pin this place", "edit-place", () => this.beginPin(record.path));
      edit.disabled = !!this.draft;
      const groups = [
        ["Part of", this.graph.outgoing(record.path, "part_of").filter(azurIsLoreLocation), true],
        ["Sublocations", this.graph.incoming(record.path, "part_of").filter(azurIsLoreLocation), true],
        ["Ruling factions", this.graph.outgoing(record.path, "governing_faction"), false],
        ["Historical events", this.graph.incoming(record.path, "associated_locations").filter(azurIsHistoricalEvent), false],
      ];
      for (const [label, links, browse] of groups) {
        const items = links.filter((item) => item.path !== record.path).sort(azurAtlasCompare);
        if (!items.length) continue;
        panel.createEl("h3", { text: label });
        const list = panel.createEl("ul", { cls: "azur-atlas-links" });
        for (const item of items) {
          const li = list.createEl("li");
          if (browse) {
            const place = action(li, `${item.name} →`, `place:${item.path}`, () => this.browseLocation(item.path), "azur-atlas-browse");
            place.setAttribute("aria-label", `Show ${item.name} in the Atlas`);
            place.disabled = !!this.draft;
          } else this.noteLink(li, item, item.name);
        }
      }
    }

    noteLink(parent, record, text) {
      const path = record.path;
      const link = parent.createEl("a", { cls: "azur-atlas-link", text, attr: {
        href: `#${encodeURIComponent(path)}`, title: path, "data-atlas-focus": `note:${path}`,
      } });
      const open = async (event) => {
        event.preventDefault();
        const file = vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return;
        try {
          const leaf = workspace.getLeaf(event.button === 1 || Keymap.isModEvent(event));
          await (leaf === this.leaf ? workspace.getLeaf("tab") : leaf).openFile(file);
        } catch (error) {
          console.error("Lorebook Living Atlas: open note failed", error);
          new Notice("Could not open the linked note.");
        }
      };
      link.addEventListener("click", open);
      link.addEventListener("auxclick", (event) => { if (event.button === 1) void open(event); });
    }

    paintEditor(parent, map) {
      const panel = parent.createEl("section", { cls: "azur-atlas-editor", attr: { "aria-label": "Edit location pin" } });
      panel.createEl("h2", { text: `Place a pin on ${map.name}` });
      panel.createEl("p", { text: "Choose a location, then click the map to place its pin. Saving replaces any previous pin for that location." });
      const fields = panel.createDiv({ cls: "azur-atlas-editor-fields" });
      const location = labelControl(fields, "Location", "select", { "data-atlas-focus": "edit-location", class: "dropdown" });
      location.createEl("option", { text: "Choose a location", attr: { value: "" } });
      this.addOptions(location, this.locations);
      location.value = this.draft.path;
      location.addEventListener("change", () => {
        this.draft = this.draftFor(location.value);
        this.editor.x.value = this.draft.x;
        this.editor.y.value = this.draft.y;
        this.editor.error.textContent = "";
        this.syncDraft();
      });
      const coordinate = (key, label) => {
        const input = labelControl(fields, label, "input", {
          type: "number", min: "0", max: "100", step: "any", inputmode: "decimal", "data-atlas-focus": key,
        });
        input.value = this.draft[key];
        input.addEventListener("input", () => {
          this.draft[key] = input.value;
          this.editor.error.textContent = "";
          this.syncDraft();
        });
        return input;
      };
      const x = coordinate("x", "Horizontal (%)");
      const y = coordinate("y", "Vertical (%)");
      const buttons = panel.createDiv({ cls: "azur-atlas-editor-actions" });
      const save = action(buttons, "Save Pin", "save", () => this.savePin(), "mod-cta");
      const cancel = action(buttons, "Cancel", "cancel", () => { this.draft = null; this.refresh(); });
      const status = panel.createEl("p", { cls: "azur-atlas-editor-status", attr: { role: "status" } });
      const error = panel.createEl("p", { cls: "azur-atlas-editor-error", attr: { role: "alert" } });
      this.editor = { location, x, y, save, cancel, status, error };
    }

    syncDraft() {
      if (!this.editor || !this.draft) return;
      const { location, x, y, save, cancel, status } = this.editor;
      const px = azurAtlasCoordinate(this.draft.x), py = azurAtlasCoordinate(this.draft.y);
      const invalidX = x.validity.badInput || (x.value !== "" && px === null);
      const invalidY = y.validity.badInput || (y.value !== "" && py === null);
      x.setAttribute("aria-invalid", String(invalidX));
      y.setAttribute("aria-invalid", String(invalidY));
      const placed = !!location.value && px !== null && py !== null;
      const ready = this.mapReady && placed && !invalidX && !invalidY;
      if (this.preview) {
        this.preview.hidden = !ready;
        if (ready) setPosition(this.preview, px, py);
      }
      this.mapSelect.disabled = !!this.draft || this.saving;
      location.disabled = cancel.disabled = this.saving;
      x.disabled = y.disabled = this.saving || !location.value;
      save.disabled = this.saving || !ready;
      const message = this.saving ? "Saving pin…"
        : !location.value ? "Choose a location to place its pin."
        : invalidX || invalidY ? "Enter percentages between 0 and 100."
        : !this.mapReady ? "A displayable map image is required to preview and save a pin."
        : !placed ? "Select the position on the map or fill in both percentages."
        : "Preview shown on the map. Changes are not written until you save.";
      if (status.textContent !== message) status.textContent = message;
    }

    async savePin() {
      if (this.saving || !this.mapReady || !this.draft) return;
      const { path, x: rawX, y: rawY } = this.draft;
      const x = azurAtlasCoordinate(rawX), y = azurAtlasCoordinate(rawY);
      if (x === null || y === null) return;
      const graph = azurLoreGraphFor(plugin, this.sourceFile);
      const record = graph.byPath.get(path);
      const map = graph.byPath.get(this.mapPath);
      if (!record || !azurIsLoreLocation(record) || !isMap(map) || mapAsset(map).url !== this.asset?.url) {
        this.refresh();
        new Notice("This map or location has changed. Review the atlas before saving.");
        return;
      }
      const mapPath = map.path;
      this.saving = true;
      this.syncDraft();
      try {
        const link = `[[${metadataCache.fileToLinktext(map.file, record.path, true)}]]`;
        await fileManager.processFrontMatter(record.file, (fm) => {
          fm.atlas_map = link;
          fm.atlas_x = x;
          fm.atlas_y = y;
        });
      } catch (error) {
        console.error("Lorebook Living Atlas: pin save failed", error);
        this.saving = false;
        if (this.opened && this.editor) {
          this.syncDraft();
          this.editor.error.textContent = "Could not save the pin. Check that you can edit the location note, then try again.";
          this.editor.save.focus();
        }
        return;
      }
      this.saving = false;
      if (!this.opened) return;
      this.draft = null;
      this.selectedPath = record.file.path;
      if (this.mapPath === mapPath && record.file.path === path) {
        // Reflect the successful write now; the metadata cache may update a moment later.
        this.pins = [...this.pins.filter((pin) => pin.path !== path), { path, name: record.name, x, y }].sort(azurAtlasCompare);
        this.paint(`row:${path}`);
      } else this.refresh();
      new Notice(`Saved pin for ${record.name}.`);
    }
  }

  plugin.registerView(VIEW_TYPE, (leaf) => new LivingAtlasView(leaf));
  const open = async (file, edit = false) => {
    try {
      let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true });
      }
      await workspace.revealLeaf(leaf);
      leaf.view.showFrom(file, edit);
    } catch (error) {
      console.error("Lorebook Living Atlas: open failed", error);
      new Notice("Could not open the Living Atlas.");
    }
  };
  plugin.addCommand({
    id: "open-living-atlas", name: "Open Living Atlas",
    callback: () => {
      const current = workspace.getActiveViewOfType(MarkdownView)?.file;
      const atlas = workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
      return open(current || atlas?.sourceFile || null);
    },
  });
  plugin.registerMarkdownCodeBlockProcessor("lorebook-atlas", (source, el, ctx) => {
    const here = vault.getAbstractFileByPath(ctx.sourcePath);
    const name = source.trim();
    const file = name ? metadataCache.getFirstLinkpathDest(azurLoreLinkTarget(name), ctx.sourcePath) : here;
    if (!(file instanceof TFile) || !azurLorePathInScope(plugin, here, file.path) ||
        !isMap({ fm: metadataCache.getFileCache(file)?.frontmatter })) {
      el.createEl("p", { text: "Link this block to a map note in the Atlas." });
      return;
    }
    const block = el.createDiv({ cls: "azur-atlas-launch" });
    block.createDiv({ text: "Living Atlas", cls: "azur-atlas-launch-title" });
    block.createEl("p", { text: "Select a place on the map to see its notes and history." });
    action(block, "Explore the map", "atlas-launch", () => open(file), "mod-cta");
  });
  plugin.registerEvent(workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof TFile) || file.extension !== "md" || !azurLorePathInScope(plugin, file, file.path)) return;
    const fm = metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) return;
    const location = azurIsLoreLocation({ type: Array.isArray(fm.type) ? fm.type[0] : fm.type, fm });
    if (!location && !isMap({ fm })) return;
    menu.addItem((item) => item.setTitle("Open Living Atlas").setIcon("map").onClick(() => open(file)));
    if (location) menu.addItem((item) => item.setTitle("Assign or move atlas pin").setIcon("map-pin").onClick(() => open(file, true)));
  }));
}

azurLivingAtlas.helpers = { azurAtlasPins, azurAtlasCoordinate };

module.exports = {
  azurAtlasPins,
  azurLivingAtlas,
};
