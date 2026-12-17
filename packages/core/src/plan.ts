import { skillsForProject } from "./catalog.js";
import { missingFields } from "./form.js";
import type { Lock } from "./project.js";
import type { CatalogEntry, FormField } from "./types.js";
import { valuesHash, type ProjectValues } from "./values.js";

export type InstallReason = "new" | "update" | "answers";

export interface PlannedInstall {
  entry: CatalogEntry;
  reason: InstallReason;
  answers: Record<string, string>;
  valuesHash: string;
}

export interface Waiting {
  entry: CatalogEntry;
  /** Questions with no answer yet. */
  fields: FormField[];
  /** An older version is installed and stays until the questions are answered. */
  installed: boolean;
}

export interface SyncPlan {
  install: PlannedInstall[];
  /** gone: deleted from the repo. not-offered: dropped, opted out or no longer tried. elsewhere: now installed in another place (the user's global skills). */
  remove: { name: string; id: string; reason: "gone" | "not-offered" | "elsewhere" }[];
  unchanged: CatalogEntry[];
  waiting: Waiting[];
  /** The lock's tried list without skills that no longer exist. */
  tried: string[];
  optOut: string[];
}

/** Why a skill is (or isn't) installed for this project. */
export function wanted(entry: CatalogEntry, lock: Pick<Lock, "tried" | "optOut">): boolean {
  if (entry.stage === "mandated") return true;
  if (entry.stage === "recommended") return !lock.optOut.includes(entry.id);
  return lock.tried.includes(entry.id);
}

/**
 * Work out what `sync` should do: install mandated and recommended skills (minus opt-outs) and tried
 * proposals, update ones whose folder or answers changed, and remove ones the repo no longer offers.
 */
export function planSync(
  skills: CatalogEntry[],
  project: string,
  lock: Lock,
  values: ProjectValues,
  /** Which skills belong in this install. A project whose org skills live in the user's global install leaves them out. */
  include: (e: CatalogEntry) => boolean = () => true,
): SyncPlan {
  const offered = skillsForProject(skills, project);
  const byId = new Map(skills.map((s) => [s.id, s]));
  const desired = new Map<string, CatalogEntry>();
  for (const e of offered) if (include(e) && wanted(e, lock)) desired.set(e.name, e);
  // A tried proposal can come from another project; it never displaces one offered here.
  for (const id of lock.tried) {
    const e = byId.get(id);
    if (e?.stage !== "proposal" || desired.has(e.name) || !include(e)) continue;
    if (!offered.some((o) => o.name === e.name && o.id !== e.id)) desired.set(e.name, e);
  }

  const plan: SyncPlan = {
    install: [],
    remove: [],
    unchanged: [],
    waiting: [],
    // Once a tried skill is promoted it's installed (or opted out) like any other.
    tried: lock.tried.filter((id) => byId.get(id)?.stage === "proposal"),
    optOut: lock.optOut.filter((id) => byId.has(id)),
  };

  for (const [name, entry] of [...desired].sort(([a], [b]) => a.localeCompare(b))) {
    const answers = values[entry.id] ?? {};
    const missing = missingFields(entry.form, answers);
    const have = lock.skills[name];
    const sameSkill = have?.id === entry.id;
    if (missing.length) {
      plan.waiting.push({ entry, fields: missing, installed: sameSkill });
      continue;
    }
    const filled = Object.fromEntries(entry.form.map((f) => [f.key, answers[f.key]]));
    const hash = valuesHash(entry.form, answers);
    if (!have || !sameSkill) plan.install.push({ entry, reason: have ? "update" : "new", answers: filled, valuesHash: hash });
    else if (!entry.sha || have.sha !== entry.sha) plan.install.push({ entry, reason: "update", answers: filled, valuesHash: hash });
    else if (have.valuesHash !== hash) plan.install.push({ entry, reason: "answers", answers: filled, valuesHash: hash });
    else plan.unchanged.push(entry);
  }

  for (const [name, have] of Object.entries(lock.skills).sort(([a], [b]) => a.localeCompare(b))) {
    if (desired.has(name)) continue;
    const e = byId.get(have.id);
    plan.remove.push({ name, id: have.id, reason: !e ? "gone" : include(e) ? "not-offered" : "elsewhere" });
  }
  return plan;
}

/** A question as shown to people and agents. */
export interface Question {
  skill: string;
  key: string;
  question: string;
  type: FormField["type"];
  required: boolean;
  default?: string;
  options?: string[];
  help?: string;
  /** What this person answered for the same skill in another project. */
  previous?: string;
}

export function toQuestions(entry: Pick<CatalogEntry, "id">, fields: FormField[], elsewhere: Record<string, string> = {}): Question[] {
  return fields.map((f) => {
    const q: Question = { skill: entry.id, key: f.key, question: f.question, type: f.type, required: f.required };
    if (f.default !== undefined) q.default = f.default;
    if (f.options) q.options = f.options;
    if (f.help) q.help = f.help;
    if (elsewhere[f.key] !== undefined) q.previous = elsewhere[f.key];
    return q;
  });
}
