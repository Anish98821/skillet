import type { CommonsConfig } from "./types.js";

export const CONFIG_FILE = "commons.json";

export const DEFAULT_CONFIG: CommonsConfig = {
  name: "commons",
  displayName: "Skill Commons",
  description: "Claude skills shared by the team",
  maintainers: [],
  promotion: { minVotes: 5 },
  discussions: { category: "Show and tell" },
  limits: { maxFilesPerSkill: 50, maxBytesPerSkill: 1024 * 1024 },
};

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseConfig(text: string | null): CommonsConfig {
  if (text == null) return structuredClone(DEFAULT_CONFIG);
  let raw: Partial<CommonsConfig>;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`${CONFIG_FILE}: invalid JSON (${(e as Error).message})`);
  }
  const cfg: CommonsConfig = {
    ...DEFAULT_CONFIG,
    ...raw,
    promotion: { ...DEFAULT_CONFIG.promotion, ...raw.promotion },
    discussions: { ...DEFAULT_CONFIG.discussions, ...raw.discussions },
    limits: { ...DEFAULT_CONFIG.limits, ...raw.limits },
    maintainers: (raw.maintainers ?? []).map((m) => String(m).toLowerCase()),
  };
  if (!KEBAB.test(cfg.name)) throw new Error(`${CONFIG_FILE}: "name" must be kebab-case, got "${cfg.name}"`);
  if (!Number.isInteger(cfg.promotion.minVotes) || cfg.promotion.minVotes < 1) {
    throw new Error(`${CONFIG_FILE}: "promotion.minVotes" must be a positive integer`);
  }
  return cfg;
}

export function isMaintainer(cfg: CommonsConfig, login: string): boolean {
  return cfg.maintainers.includes(login.toLowerCase());
}
