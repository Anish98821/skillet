import type { Catalog, CatalogEntry, CommonsConfig, SkillRecord, VoteMap } from "./types.js";

export const CATALOG_FILE = "catalog.json";
export const MARKETPLACE_FILE = ".claude-plugin/marketplace.json";
/** Plugin that bundles every org skill. Enable `org@<marketplace>` to give everyone the org set. */
export const ORG_PLUGIN = "org";

export function pluginName(skill: Pick<SkillRecord, "tier" | "author" | "name">): string {
  return skill.tier === "org" ? ORG_PLUGIN : `${skill.author}--${skill.name}`;
}

export function buildCatalog(skills: SkillRecord[], votes: VoteMap, cfg: CommonsConfig, now = new Date()): Catalog {
  const entries: CatalogEntry[] = skills.map((s) => {
    const v = votes[s.id];
    const count = v?.votes ?? 0;
    return {
      id: s.id,
      tier: s.tier,
      author: s.author,
      name: s.name,
      description: s.description,
      path: s.path,
      files: s.files,
      plugin: pluginName(s),
      votes: count,
      discussion: v?.discussion ?? null,
      candidate: s.tier === "community" && count >= cfg.promotion.minVotes,
    };
  });
  entries.sort((a, b) => (a.tier === b.tier ? b.votes - a.votes || a.id.localeCompare(b.id) : a.tier === "org" ? -1 : 1));
  return {
    version: 1,
    name: cfg.name,
    displayName: cfg.displayName,
    description: cfg.description,
    generatedAt: now.toISOString(),
    promotion: { minVotes: cfg.promotion.minVotes },
    skills: entries,
  };
}

/** A Claude Code plugin marketplace: one plugin per community skill, one `org` plugin for the org set. */
export function buildMarketplace(skills: SkillRecord[], cfg: CommonsConfig) {
  const org = skills.filter((s) => s.tier === "org").sort((a, b) => a.name.localeCompare(b.name));
  const community = skills.filter((s) => s.tier === "community").sort((a, b) => a.id.localeCompare(b.id));
  const plugins: Record<string, unknown>[] = [];
  if (org.length) {
    plugins.push({
      name: ORG_PLUGIN,
      description: `Skills adopted by ${cfg.displayName}: ${org.map((s) => s.name).join(", ")}`,
      source: "./org",
      strict: false,
      skills: org.map((s) => `./${s.name}`),
      category: "org",
    });
  }
  for (const s of community) {
    const authorDir = s.path.split("/")[1];
    plugins.push({
      name: pluginName(s),
      description: s.description,
      author: { name: s.author },
      source: `./skills/${authorDir}`,
      strict: false,
      skills: [`./${s.name}`],
      category: "community",
    });
  }
  return {
    name: cfg.name,
    owner: { name: cfg.displayName },
    metadata: { description: cfg.description },
    plugins,
  };
}

export function promotionCandidates(catalog: Catalog): CatalogEntry[] {
  return catalog.skills.filter((s) => s.candidate);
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
