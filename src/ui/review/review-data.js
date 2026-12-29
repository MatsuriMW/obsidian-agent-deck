import { legacyDataPaths, resolveDataPaths } from "../../data-paths.js";
import { isDelegatedSession, journalPath } from "../../constants.js";
import { journalSources, resolveProjects, isoDay, dayFromNotePath } from "../../tracking/analytics.js";
import { compactStringDigest } from "../../infra/platform.js";
import { parseAuditSummary } from "../../plugin/security-audit.js";
import { resolveSessionDisplayTitle } from "../../core/session-title-core.js";

export class DashboardData {
  constructor(plugin) { this.plugin = plugin; this.cache = new Map(); this._trackedPaths = new Set([resolveDataPaths(plugin.settings).audit]); }

  isTrackedPath(p) { return Boolean(p && this._trackedPaths.has(p)); }

  async load() {
    const p = this.plugin, vault = p.app.vault, metadata = p.app.metadataCache;
    await Promise.resolve(p.store?.refreshPeerShards?.()).catch(() => {});
    const data = resolveDataPaths(p.settings);
    const paths = new Set(), pathDay = new Map();
    for (const day of Object.keys(p.store.days)) {
      const jp = journalPath(p.app, p.settings, day);
      paths.add(jp);
      pathDay.set(jp, isoDay(day));
    }
    for (const binding of Object.values(p.settings.taskBindings || {})) if (binding.path) paths.add(binding.path);
    for (const job of Object.values(p.jobs || {})) if (job.path) paths.add(job.path);
    if (p.settings.doneArchivePath) paths.add(data.doneArchive);
    const sources = new Map();
    let unreadable = 0;
    // Yield between small batches: opening the dashboard must not freeze editors.
    const files = [...paths].map(path => vault.getAbstractFileByPath(path)).filter(f => f?.extension === "md");
    for (let i = 0; i < files.length; i += 6) {
      await Promise.all(files.slice(i, i + 6).map(async file => {
        try {
          const editor = p.autoLog?.viewFor(file)?.editor;
          const signature = `${file.stat.mtime}:${file.stat.size}`;
          const text = editor?.getValue();
          const day = pathDay.get(file.path) || dayFromNotePath(file.path);
          const autoState = day ? (p.settings.autoLogState?.[day] || null) : null;
          const autoSig = autoState ? JSON.stringify(Object.entries(autoState).map(([sid, r]) => [sid, r?.blockId || "", r?.key || ""]).sort()) : "";
          let cached = this.cache.get(file.path);
          if (!cached || cached.signature !== signature || cached.editorText !== text || cached.autoSig !== autoSig) {
            const entries = journalSources(text ?? await vault.cachedRead(file), file.path, { autoState });
            cached = { signature, editorText: text, autoSig, entries };
            this.cache.set(file.path, cached);
          }
          for (const entry of cached.entries) {
            const links = [...entry.text.matchAll(/\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)].map(m => metadata.getFirstLinkpathDest(m[1], file.path)?.path).filter(Boolean);
            if (!sources.has(entry.sid)) sources.set(entry.sid, []);
            sources.get(entry.sid).push({ ...entry, links });
          }
        } catch { unreadable++; }
      }));
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const path of this.cache.keys()) if (!paths.has(path)) this.cache.delete(path);
    const legacy = legacyDataPaths(data.root);
    const pages = vault.getMarkdownFiles().filter(f => !paths.has(f.path)
      && !f.path.startsWith(data.conversationsDir + "/")
      && !f.path.startsWith(legacy.conversationsDir + "/")
      && !f.path.startsWith(legacy.answersDir + "/")
      && !/^\d{4}[-_/]\d{2}[-_/]\d{2}$/.test(f.basename)).map(file => {
      const aliases = metadata.getFileCache(file)?.frontmatter?.aliases;
      return { path: file.path, name: file.basename, aliases: typeof aliases === "string" ? [aliases] : Array.isArray(aliases) ? aliases.filter(a => typeof a === "string") : [] };
    });
    const rows = [];
    for (const [day, data] of Object.entries(p.store.days)) {
      const list = data.list?.length ? data.list : [{ sid: `legacy:${day}`, out: data.out, fresh: data.fresh, cached: data.cached, segs: data.segs, legacy: true }];
      for (const session of list) {
        if (isDelegatedSession(p.usage, session.sid, session.agent)) continue;
        const meta = p.usage.meta.get(session.sid);
        const byModels = Object.keys(data.by?.[session.agent]?.models || {}).filter(Boolean);
        const singleDayModel = byModels.length === 1 ? byModels[0] : "";
        rows.push({
          ...session,
          day: isoDay(day),
          remoteHost: session.remoteHost || meta?.remoteHost || "",
          title: resolveSessionDisplayTitle(session, { usage: p.usage, meta, autoTitles: p.settings?.menuBarAutoTitles, fallback: "", max: 120, preferUsage: true }),
          model: session.model || meta?.model || singleDayModel,
          sources: sources.get(session.sid) || [],
        });
      }
      if (data.list?.length) {
        // Older summaries can retain message usage without a corresponding
        // session row. Keep that known usage visible without inventing a session.
        const remainder = Object.fromEntries(["out", "fresh", "cached"].map(key => [key, Math.max(0, (data[key] || 0) - list.reduce((n, row) => n + (row[key] || 0), 0))]));
        if (Object.values(remainder).some(Boolean)) rows.push({ ...remainder, sid: `legacy:${day}`, day: isoDay(day), legacy: true, residual: true, sources: [] });
      }
    }
    let securityAudit = null;
    const auditFile = vault.getAbstractFileByPath?.(data.audit);
    if (auditFile) {
      try { securityAudit = parseAuditSummary(await vault.cachedRead(auditFile)); } catch { /* unreadable */ }
    }
    this._trackedPaths = new Set([...paths, data.audit]);
    const signature = compactStringDigest(JSON.stringify([rows, pages, p.settings.dashboardProjects]));
    if (this.signature !== signature) {
      this.resolved = resolveProjects(rows, pages, p.settings.dashboardProjects || {});
      this.signature = signature;
    }
    return { rows: this.resolved, pages, unreadable, securityAudit };
  }
}
