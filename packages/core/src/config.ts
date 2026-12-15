import type { SkilletConfig } from "./types.js";

export const CONFIG_FILE = "skillet.json";

export const DEFAULT_CONFIG: SkilletConfig = {
  name: "Skillet",
  admins: [],
  votes: { ready: 5, category: "Show and tell" },
  guard: true,
  limits: { maxFilesPerSkill: 50, maxBytesPerSkill: 1024 * 1024 },
};

export function parseConfig(text: string | null): SkilletConfig {
  if (text == null) return structuredClone(DEFAULT_CONFIG);
  let raw: Partial<SkilletConfig>;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`${CONFIG_FILE}: invalid JSON (${(e as Error).message})`);
  }
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${CONFIG_FILE}: expected an object`);
  const cfg: SkilletConfig = {
    ...DEFAULT_CONFIG,
    ...raw,
    votes: { ...DEFAULT_CONFIG.votes, ...raw.votes },
    limits: { ...DEFAULT_CONFIG.limits, ...raw.limits },
    admins: (raw.admins ?? []).map((m) => String(m).toLowerCase()),
    guard: raw.guard ?? DEFAULT_CONFIG.guard,
  };
  if (typeof cfg.name !== "string" || !cfg.name.trim()) throw new Error(`${CONFIG_FILE}: "name" must be a non-empty string`);
  if (!Number.isInteger(cfg.votes.ready) || cfg.votes.ready < 1) {
    throw new Error(`${CONFIG_FILE}: "votes.ready" must be a positive integer`);
  }
  return cfg;
}

export function isAdmin(cfg: SkilletConfig, login: string | null | undefined): boolean {
  return !!login && cfg.admins.includes(login.toLowerCase());
}
