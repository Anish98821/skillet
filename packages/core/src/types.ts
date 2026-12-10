export type Tier = "org" | "community";

/** A skill as found in a commons repo. */
export interface SkillRecord {
  /** `org/<skill>` for org skills, `<author>/<skill>` for community skills. */
  id: string;
  tier: Tier;
  /** GitHub login of the author (community) or "org". */
  author: string;
  /** Skill name, equal to its folder name and the SKILL.md `name`. */
  name: string;
  description: string;
  /** Repo-relative folder, POSIX separators, no trailing slash. */
  path: string;
  /** Repo-relative paths of every file in the skill folder. */
  files: string[];
  frontmatter: Record<string, unknown>;
}

export interface Problem {
  /** Repo-relative path the problem is about. */
  path: string;
  message: string;
}

export interface CommonsConfig {
  /** Marketplace name (kebab-case). Used as `<plugin>@<name>` in Claude Code. */
  name: string;
  displayName: string;
  description: string;
  /** GitHub logins allowed to change org/ and repo files. */
  maintainers: string[];
  promotion: {
    /** Upvotes on a skill's discussion needed to become a promotion candidate. */
    minVotes: number;
  };
  discussions: {
    /** Discussion category holding one thread per skill. */
    category: string;
  };
  limits: {
    maxFilesPerSkill: number;
    maxBytesPerSkill: number;
  };
}

export interface DiscussionRef {
  number: number;
  url: string;
}

export interface CatalogEntry {
  id: string;
  tier: Tier;
  author: string;
  name: string;
  description: string;
  path: string;
  files: string[];
  /** Plugin name in the generated marketplace. */
  plugin: string;
  votes: number;
  discussion: DiscussionRef | null;
  /** Community skill with enough votes to be considered for org. */
  candidate: boolean;
}

export interface Catalog {
  version: 1;
  name: string;
  displayName: string;
  description: string;
  generatedAt: string;
  promotion: { minVotes: number };
  skills: CatalogEntry[];
}

/** Vote state keyed by skill id. */
export type VoteMap = Record<string, { votes: number; discussion: DiscussionRef }>;
