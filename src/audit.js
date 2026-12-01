"use strict";

const { azurAuditCalendarDays, azurLoreDate, azurLoreDateText } = require("./calendar");
const { azurPathVisible } = require("./privacy-model");
const { azurContinuityIssues, azurLoreGraphFor } = require("./world-history");
const { azurIsEntryFm } = require("./world-scope");

// ===== module: audit =====
function azurAudit(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice, TFile } = obsidian;

  // Keys where "A lists B" should mean "B lists A back".
  const audit_SYMMETRIC_KEYS = ["allies", "rivals", "family", "counterparts"];
  // Section order in the modal, with the heading text shown.
  const audit_SECTIONS = [
    { kind: "missing", title: "Missing entries" },
    { kind: "ties", title: "One-sided ties" },
    { kind: "dates", title: "Dates" },
    { kind: "continuity", title: "Continuity" },
    { kind: "unfinished", title: "Unfinished entries" },
    { kind: "pieces", title: "Missing pieces" },
  ];

  // Strip the [[ ]] brackets, alias and heading parts, leaving the note name.
  function audit_cleanLink(raw) {
    let s = String(raw == null ? "" : raw).trim();
    const m = s.match(/^!?\[\[([^\]]*)\]\]/);
    if (m) s = m[1];
    return s.split("|")[0].split("#")[0].trim();
  }

  // Collect every wiki-link target inside a frontmatter value (string or array).
  function audit_wikiLinks(value, out) {
    if (value === null || value === undefined) return out;
    if (Array.isArray(value)) {
      for (const v of value) audit_wikiLinks(v, out);
      return out;
    }
    if (typeof value !== "string") return out;
    const re = /\[\[([^\]]+)\]\]/g;
    let m;
    while ((m = re.exec(value)) !== null) {
      const target = audit_cleanLink(m[1]);
      if (target) out.push(target);
    }
    return out;
  }

  // Plain non-empty strings from a frontmatter value.
  function audit_items(value) {
    if (value === null || value === undefined) return [];
    const raw = Array.isArray(value) ? value : [value];
    return raw
      .map((v) => String(v == null ? "" : v).trim())
      .filter((v) => v && v !== "[]");
  }

  // Returns { empty: true }, { bad: raw } or { value: "YYYY-MM-DD" }.
  function audit_date(value) {
    if (value == null || ["", "[]"].includes(String(value).trim())) return { empty: true };
    const date = azurLoreDate(value);
    return date ? { value: azurLoreDateText(date) } : { bad: String(value).trim() };
  }

  function audit_fm(file) {
    const cache = plugin.app.metadataCache.getFileCache(file);
    return (cache && cache.frontmatter) || null;
  }

  function audit_resolve(link, sourcePath) {
    if (!link) return null;
    return plugin.app.metadataCache.getFirstLinkpathDest(link, sourcePath) || null;
  }

  // Walk every entry and collect issues. Read-only: nothing is written.
  async function audit_scan(sourceFile) {
    const app = plugin.app;
    const graph = azurLoreGraphFor(plugin, sourceFile);
    const entries = graph.records.filter(({ fm }) => azurIsEntryFm(fm)).map(({ file }) => file);
    const missing = new Map(); // name -> { name, notes: Map(path -> TFile) }
    const issues = [];

    for (const file of entries) {
      const fm = audit_fm(file) || {};
      const cache = app.metadataCache.getFileCache(file) || {};

      // Relation targets: wiki-links in any frontmatter property, plus body links.
      const refs = new Set();
      for (const key of Object.keys(fm)) {
        for (const r of audit_wikiLinks(fm[key], [])) refs.add(r);
      }
      for (const l of cache.links || []) {
        const t = audit_cleanLink(l.link);
        if (t) refs.add(t);
      }
      for (const ref of refs) {
        if (audit_resolve(ref, file.path)) continue;
        if (!missing.has(ref)) missing.set(ref, { name: ref, notes: new Map() });
        missing.get(ref).notes.set(file.path, file);
      }

      // One-sided ties: A lists B under a symmetric key, but B does not list A back.
      for (const key of audit_SYMMETRIC_KEYS) {
        const targets = new Set(audit_wikiLinks(fm[key], []));
        for (const ref of targets) {
          const other = audit_resolve(ref, file.path);
          if (!other || !(other instanceof TFile) || other.path === file.path || !azurPathVisible(other.path)) continue;
          const otherFm = audit_fm(other) || {};
          const back = audit_wikiLinks(otherFm[key], []).some((r) => {
            const t = audit_resolve(r, other.path);
            return !!t && t.path === file.path;
          });
          if (!back) {
            issues.push({
              kind: "ties",
              severity: "info",
              note: file,
              message: `${key}: lists [[${other.basename}]], which does not list this note back under ${key}.`,
            });
          }
        }
      }

      // Dates: malformed values, and an end that falls before the start.
      const start = audit_date(fm.start);
      const end = audit_date(fm.end);
      if (start.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `start is not a valid date: "${start.bad}". Use YYYY-MM-DD.` });
      }
      if (end.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end is not a valid date: "${end.bad}". Use YYYY-MM-DD.` });
      }
      if (start.value && end.value && end.value < start.value) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end (${end.value}) is earlier than start (${start.value}).` });
      }
      // Days that do not exist in the calendar: checked only when the calendar sets the length of each month.
      for (const message of azurAuditCalendarDays(fm)) issues.push({ kind: "dates", severity: "error", note: file, message });

      // Unfinished entries.
      const complete = fm.complete;
      if (complete === false || (typeof complete === "string" && complete.trim().toLowerCase() === "false")) {
        issues.push({ kind: "unfinished", severity: "info", note: file, message: "Marked complete: false." });
      }

      // Missing pieces: cover image, summary callout, category.
      const cover = audit_items(fm.cover_image)[0];
      if (!cover) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "No cover_image set." });
      } else if (!audit_resolve(audit_cleanLink(cover), file.path)) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: `Cover file "${cover}" was not found.` });
      }
      if (audit_items(fm.category).length === 0) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "Category is empty." });
      }
      try {
        const text = await app.vault.cachedRead(file);
        if (!/^>\s*\[!summary\]/im.test(text)) {
          issues.push({ kind: "pieces", severity: "info", note: file, message: "No > [!summary] callout." });
        }
      } catch (err) {
        console.error("Lorebook audit: could not read " + file.path, err);
      }
    }

    // Missing entries, most wanted first.
    const missingList = [...missing.values()].sort(
      (a, b) => b.notes.size - a.notes.size || a.name.localeCompare(b.name)
    );
    const missingItems = missingList.map((m) => ({
      kind: "missing",
      severity: "warn",
      name: m.name,
      notes: [...m.notes.values()].sort((a, b) => a.path.localeCompare(b.path)),
    }));

    return {
      entryCount: entries.length,
      items: [...missingItems, ...issues, ...azurContinuityIssues(graph)],
    };
  }

  // Open a note by path, then close the report.
  function audit_openNote(modal, path) {
    Promise.resolve(plugin.app.workspace.openLinkText(path, "", false)).catch((err) => {
      console.error("Lorebook audit: could not open " + path, err);
    });
    modal.close();
  }

  // Clickable note name. Clicking opens the note and closes the report.
  function audit_link(modal, parent, file) {
    const a = parent.createEl("a", { cls: "azur-audit-link", text: file.basename, href: "#" });
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      audit_openNote(modal, file.path);
    });
    return a;
  }

  // Create the missing note in the vault root. Runs only on a click.
  async function audit_create(modal, name, btn) {
    const path = name + ".md";
    btn.disabled = true;
    try {
      const file = await plugin.app.vault.create(path, "");
      btn.setText("Created");
      await plugin.app.workspace.openLinkText(file.path, "", false);
      modal.close();
    } catch (err) {
      console.error("Lorebook audit: could not create " + path, err);
      btn.disabled = false;
      new Notice(`Could not create "${path}". The name may already exist or contain characters a file name cannot use.`);
    }
  }

  class AuditModal extends Modal {
    constructor(app, report) {
      super(app);
      this.report = report;
    }

    onOpen() {
      const { contentEl, modalEl } = this;
      const report = this.report;
      this.setTitle("Chronicle audit");
      modalEl.addClass("azur-audit-modal");
      contentEl.addClass("azur-audit");

      const total = report.items.length;
      const summary = contentEl.createDiv({ cls: "azur-audit-summary" });
      summary.createSpan({
        cls: "azur-audit-count",
        text: `${report.entryCount} entries checked, ${total} ${total === 1 ? "issue" : "issues"}`,
      });

      if (total === 0) {
        contentEl.createDiv({ cls: "azur-audit-empty", text: "Nothing to report" });
        return;
      }

      for (const section of audit_SECTIONS) {
        const items = report.items.filter((it) => it.kind === section.kind);
        if (items.length === 0) continue;

        const heading = contentEl.createEl("h3", { cls: "azur-audit-heading" });
        heading.createSpan({ text: section.title });
        heading.createSpan({ cls: "azur-audit-count", text: String(items.length) });

        const list = contentEl.createEl("ul", { cls: "azur-audit-list" });
        for (const item of items) {
          const li = list.createEl("li", { cls: "azur-audit-row" });
          if (item.kind === "missing") {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            head.createSpan({ cls: "azur-audit-name", text: item.name });
            const n = item.notes.length;
            head.createSpan({ cls: "azur-audit-count", text: `${n} ${n === 1 ? "mention" : "mentions"}` });
            const btn = head.createEl("button", { cls: "azur-audit-button", text: "Create" });
            btn.addEventListener("click", () => {
              audit_create(this, item.name, btn);
            });
            const refs = li.createDiv({ cls: "azur-audit-refs" });
            refs.createSpan({ cls: "azur-audit-message", text: "Linked from " });
            item.notes.forEach((file, i) => {
              if (i > 0) refs.appendText(", ");
              audit_link(this, refs, file);
            });
          } else {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            audit_link(this, head, item.note);
            head.createSpan({ cls: "azur-audit-severity", text: item.severity });
            li.createDiv({ cls: "azur-audit-message", text: item.message });
            if (item.related?.length) {
              const refs = li.createDiv({ cls: "azur-audit-refs" });
              refs.createSpan({ cls: "azur-audit-message", text: "Related: " });
              item.related.forEach(({ file }, index) => {
                if (index) refs.appendText(", ");
                audit_link(this, refs, file);
              });
            }
          }
        }
      }
    }

    onClose() {
      this.contentEl.empty();
    }
  }

  plugin.addCommand({
    id: "audit-chronicle",
    name: "Audit the chronicle",
    callback: () => {
      audit_scan(plugin.app.workspace.getActiveFile())
        .then((report) => new AuditModal(plugin.app, report).open())
        .catch((err) => {
          console.error("Lorebook audit failed", err);
          new Notice("Chronicle audit failed. See the console.");
        });
    },
  });
}

module.exports = {
  azurAudit,
};
