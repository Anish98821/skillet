/** Stages a skill moves through, lowest first. */
export const STAGES = ["proposal", "recommended", "mandated"] as const;
export type Stage = (typeof STAGES)[number];

export const isStage = (s: string): s is Stage => (STAGES as readonly string[]).includes(s);

/** `org`, or a project id. */
export type Scope = string;
export const ORG_SCOPE = "org";

export type FieldType = "string" | "path" | "choice" | "boolean";

/** One question in a skill's form.json. */
export interface FormField {
  /** Placeholder name: `{{key}}` in the skill's files. */
  key: string;
  question: string;
  type: FieldType;
  default?: string;
  options?: string[];
  /** Defaults to true. An optional field can be answered with an empty value. */
  required: boolean;
  help?: string;
}

export interface Problem {
  /** Repo-relative path the problem is about. */
  path: string;
  message: string;
  /** Warnings are reported but don't block anything. */
  warning?: boolean;
}

/** A skill as found in the org repo. */
export interface SkillRecord {
  /** `<scope>/<name>`, like `org/demo-video` or `payments-api/release-notes`. Stays the same across stages. */
  id: string;
  scope: Scope;
  name: string;
  stage: Stage;
  description: string;
  /** GitHub login from `metadata.author` in SKILL.md, lowercased, or null. */
  author: string | null;
  /** Repo-relative folder, POSIX separators. */
  path: string;
  /** Git tree sha of the folder, when known. Changes only when the folder's files do. */
  sha: string | null;
  /** Repo-relative paths of every file in the folder. */
  files: string[];
  form: FormField[];
}

export interface SkilletConfig {
  name: string;
  /** GitHub logins that can promote, demote, and change repo files. Lowercased. */
  admins: string[];
  votes: {
    /** Votes at which a proposal is listed as ready to promote. */
    ready: number;
    /** Discussion category holding one thread per skill. */
    category: string;
  };
  /** Revert changes to recommended/, mandated/ and repo files that no admin merged or approved. */
  guard: boolean;
  limits: {
    maxFilesPerSkill: number;
    maxBytesPerSkill: number;
  };
}

export interface DiscussionRef {
  number: number;
  url: string;
}

export interface CatalogEntry extends SkillRecord {
  votes: number;
  discussion: DiscussionRef | null;
  /** A proposal with at least `votes.ready` votes. */
  ready: boolean;
}

export interface Catalog {
  version: 2;
  name: string;
  generatedAt: string;
  votes: { ready: number };
  /** Project ids that have a folder under projects/. */
  projects: string[];
  skills: CatalogEntry[];
}

/** Vote state keyed by skill id. */
export type VoteMap = Record<string, { votes: number; discussion: DiscussionRef }>;
