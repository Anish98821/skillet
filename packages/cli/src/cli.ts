import { parseArgs } from "node:util";
import { ensureSelfSkill, GitHubError } from "@skillet/core";
import skillMd from "../skill/SKILL.md";
import * as cmd from "./commands.js";
import { CliError, describeQuestions, EXIT, makeIo, usage } from "./io.js";

declare const VERSION: string;

const HELP = `skillet: the team's Claude skills, from one GitHub repo

Set up
  skillet init [project] [--repo owner/repo]   write .skillet and install this project's skills
  skillet sync                                 pull updates, ask any new questions

Find and try
  skillet list [--all]                         skills for this project (--all: every project)
  skillet show <skill>
  skillet try <skill> [--remove]               install a proposal for yourself
  skillet opt-out <skill> | opt-in <skill>     skip a recommended skill here
  skillet config <skill> [--set key=value]     change your answers for a skill

Share
  skillet vote <skill> [--remove]
  skillet propose <folder> [--org | --project <id>]
  skillet source <skill> [folder]              download a skill's template to edit
  skillet contribute <skill> [folder]          open a PR with your edits
  skillet promote <skill> <stage>              admins: proposal, recommended, mandated

Options
  --json          one JSON object on stdout; never prompts
  --yes           allow PRs and votes without asking
  --defaults      take the default for any unanswered question
  --answers <f>   answers as JSON: {"<skill>": {"<key>": "<value>"}}
  --set k=v       an answer for the skill named (repeatable)
  --no-input      never prompt, even in a terminal
  --repo, --ref, --project, --org, --all, --remove, --force

Exit codes: 0 ok, 1 error, 2 usage, 3 needs answers, 4 needs --yes.
Agents: read ~/.claude/skills/skillet/SKILL.md, and always pass --json.
Auth: GITHUB_TOKEN, GH_TOKEN or \`gh auth token\`.`;

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        yes: { type: "boolean", short: "y" },
        "no-input": { type: "boolean" },
        repo: { type: "string" },
        ref: { type: "string" },
        project: { type: "string" },
        org: { type: "boolean" },
        all: { type: "boolean" },
        remove: { type: "boolean" },
        force: { type: "boolean" },
        defaults: { type: "boolean" },
        answers: { type: "string" },
        set: { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
}

async function run(ctx: cmd.Ctx, name: string, args: string[]): Promise<cmd.Result> {
  switch (name) {
    case "init":
      return cmd.init(ctx, args[0]);
    case "sync":
    case "update":
      return cmd.sync(ctx);
    case "list":
    case "ls":
      return cmd.list(ctx);
    case "show":
      return cmd.show(ctx, args[0]);
    case "try":
      return cmd.tryCmd(ctx, args[0]);
    case "opt-out":
      return cmd.optOut(ctx, args[0], true);
    case "opt-in":
      return cmd.optOut(ctx, args[0], false);
    case "config":
      return cmd.config(ctx, args[0]);
    case "vote":
      return cmd.vote(ctx, args[0]);
    case "propose":
      return cmd.propose(ctx, args[0]);
    case "source":
      return cmd.source(ctx, args[0], args[1]);
    case "contribute":
      return cmd.contribute(ctx, args[0], args[1]);
    case "promote":
      return cmd.promote(ctx, args[0], args[1]);
    default:
      throw usage(`unknown command "${name}"; see skillet --help`);
  }
}

async function main(): Promise<number> {
  const parsed = parse();
  const json = process.argv.includes("--json");
  const emit = (obj: unknown) => console.log(JSON.stringify(obj, null, 2));
  if ("error" in parsed) {
    if (json) emit({ status: "error", code: "usage", message: parsed.error });
    else console.error(parsed.error);
    return EXIT.usage;
  }
  const { values: v, positionals } = parsed;
  const [name, ...args] = positionals;

  // Keep skillet's own skill current so agents know how to drive it. Never fatal.
  let selfSkill: string | null = null;
  if (!process.env.SKILLET_NO_SELF_SKILL) selfSkill = await ensureSelfSkill(skillMd, VERSION).catch(() => null);

  if (v.version) {
    if (json) emit({ status: "ok", version: VERSION });
    else console.log(VERSION);
    return EXIT.ok;
  }
  if (!name || v.help || name === "help") {
    if (json) emit({ status: "ok", help: HELP });
    else console.log(HELP);
    return EXIT.ok;
  }

  const io = makeIo({ json: !!v.json, noInput: !!v["no-input"] });
  if (selfSkill) io.say(`(installed the skillet skill for Claude at ${selfSkill})\n`);
  const ctx = new cmd.Ctx(io, {
    json: !!v.json,
    yes: !!v.yes,
    noInput: !!v["no-input"],
    repo: v.repo,
    ref: v.ref,
    project: v.project,
    org: !!v.org,
    all: !!v.all,
    remove: !!v.remove,
    force: !!v.force,
    defaults: !!v.defaults,
    answers: v.answers,
    set: v.set ?? [],
  });
  try {
    const result = await run(ctx, name, args);
    const failed = Array.isArray(result.failed) && result.failed.length > 0;
    const waiting = Array.isArray(result.questions) && result.questions.length > 0;
    const status = failed ? "error" : waiting ? "needs_input" : "ok";
    if (json) {
      emit({ status, ...(failed ? { code: "install_failed", message: "some skills couldn't be installed" } : {}), ...result, ...(selfSkill ? { selfSkill } : {}) });
    } else if (waiting) {
      console.log("\nSome skills need your answers before they install:");
      for (const l of describeQuestions(result.questions!)) console.log(l);
    }
    return failed ? EXIT.error : waiting ? EXIT.needsInput : EXIT.ok;
  } catch (e) {
    let err: CliError;
    if (e instanceof CliError) err = e;
    else if (e instanceof GitHubError) err = new CliError(e.status === 401 ? "bad_token" : "github", e.message);
    else err = new CliError("error", (e as Error).message ?? String(e));
    if (json) {
      const status = err.exit === EXIT.confirm ? "confirm_required" : err.exit === EXIT.needsInput ? "needs_input" : "error";
      emit({ status, code: err.code, message: err.message, ...err.extra });
    } else {
      console.error(err.code === "error" || err.code === "usage" || err.code === "confirm_required" ? err.message : `${err.message} (${err.code})`);
      if (process.env.SKILLET_DEBUG && !(e instanceof CliError)) console.error((e as Error).stack);
    }
    return err.exit;
  } finally {
    io.close();
  }
}

main().then((code) => {
  process.exitCode = code;
});
