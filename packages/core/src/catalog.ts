import { STAGES, type Catalog, type CatalogEntry, type SkillRecord, type SkilletConfig, type VoteMap } from "./types.js";

export const CATALOG_FILE = "catalog.json";

export function toEntry(s: SkillRecord, votes: VoteMap, ready: number): CatalogEntry {
  const v = votes[s.id];
  const count = v?.votes ?? 0;
  return { ...s, votes: count, discussion: v?.discussion ?? null, ready: s.stage === "proposal" && count >= ready };
}

/** Org skills first, then projects; inside each, mandated → proposal, then votes, then name. */
export function sortEntries(entries: CatalogEntry[]): CatalogEntry[] {
  return entries.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "org" ? -1 : b.scope === "org" ? 1 : a.scope.localeCompare(b.scope);
    return STAGES.indexOf(b.stage) - STAGES.indexOf(a.stage) || b.votes - a.votes || a.name.localeCompare(b.name);
  });
}

export function buildCatalog(skills: SkillRecord[], votes: VoteMap, cfg: SkilletConfig, projects: string[], now = new Date()): Catalog {
  return {
    version: 2,
    name: cfg.name,
    generatedAt: now.toISOString(),
    votes: { ready: cfg.votes.ready },
    projects: [...projects].sort(),
    skills: sortEntries(skills.map((s) => toEntry(s, votes, cfg.votes.ready))),
  };
}

export function readyToPromote(catalog: Catalog): CatalogEntry[] {
  return catalog.skills.filter((s) => s.ready);
}

/** Stable JSON for files written to the repo, so unchanged content gives no diff. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** Catalog JSON without the timestamp, for change detection. */
export function catalogFingerprint(catalog: Catalog): string {
  const { generatedAt: _ignored, ...rest } = catalog;
  return JSON.stringify(rest);
}

export function parseCatalog(text: string): Catalog | null {
  try {
    const c = JSON.parse(text) as Catalog;
    return c && c.version === 2 && Array.isArray(c.skills) ? c : null;
  } catch {
    return null;
  }
}

/** Skills the commons offers to one project: the org's plus the project's own. A project skill wins over an org skill with the same name. */
export function skillsForProject<T extends Pick<CatalogEntry, "scope" | "name">>(entries: T[], project: string): T[] {
  // "org" stands for a person's global install: the org skills alone.
  if (project === "org") return entries.filter((e) => e.scope === "org");
  const own = entries.filter((e) => e.scope === project);
  const names = new Set(own.map((e) => e.name));
  return [...entries.filter((e) => e.scope === "org" && !names.has(e.name)), ...own];
}

/** Find a skill by id (`org/x`, `project/x`) or bare name among the given entries. */
export function findSkill<T extends Pick<CatalogEntry, "id" | "name">>(entries: T[], query: string): T {
  const q = query.trim().toLowerCase();
  const exact = entries.find((s) => s.id === q);
  if (exact) return exact;
  const byName = entries.filter((s) => s.name === q);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new SkillNotFound(`"${query}" is ambiguous: ${byName.map((s) => s.id).join(", ")}`);
  throw new SkillNotFound(`no skill "${query}"`);
}

export class SkillNotFound extends Error {}
