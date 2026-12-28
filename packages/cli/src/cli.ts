import { parseArgs } from "node:util";
import { agentFolders, chosenAgents, DEFAULT_AGENTS, ensureSelfSkill, GitHubError, otherFolders, removeSelfSkill } from "@skillet/core";
import skillMd from "../skill/SKILL.md";
import * as cmd from "./commands.js";
import { CliError, describeQuestions, EXIT, makeIo, usage } from "./io.js";
import { banner, err as e2, M, out } from "./ui.js";

declare const VERSION: string;

const HELP = `skillet: the team's Claude skills, from one GitHub repo

Set up
  skillet setup                                sign in and pick (or make) the team's skills repo
  skillet init [project]                       use a project's skills in this repo; writes .skillet
  skillet sync                                 pull updates, ask any new questions
  skillet agents [id ...] [--all]              which agents get the skills: claude-code, codex, cursor…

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

For admins
  skillet setup --new <owner/repo> [--public]  make the team's skills repo
  skillet setup --repo <owner/repo>            check a skills repo and fix its settings
  skillet promote <skill> <stage>              proposal, recommended, mandated

Options
  --json          one JSON object on stdout; never prompts
  --yes           allow PRs and votes without asking
  --defaults      take the default for any unanswered question
  --answers <f>   answers as JSON: {"<skill>": {"<key>": "<value>"}}
  --set k=v       an answer for the skill named (repeatable)
  --no-input      never prompt, even in a terminal
  --agents a,b    setup, init, sync: install for these agents from now on
  --repo, --ref, --project, --org, --all, --remove, --force, --new, --public

Exit codes: 0 ok, 1 error, 2 usage, 3 needs answers, 4 needs --yes.
Agents: read the installed skillet skill (~/.claude/skills/skillet/SKILL.md by default), and always pass --json.
Auth: GITHUB_TOKEN, GH_TOKEN or \`gh auth token\`.`;

/** HELP with the banner and colour, for a terminal. */
function prettyHelp(): string {
  const body = HELP.split("\n").slice(2).map((l) => {
    if (/^[A-Z][a-z]+( [a-z]+)*$/.test(l)) return M + out.bold(l);
    const m = /^(\s+)(skillet \S+(?: [^\s].*?)?|--[\w-]+(?: <\w+>| k=v)?|--repo, .*)(\s{2,})(.*)$/.exec(l);
    if (m) return M + m[1] + out.brand(m[2]) + m[3] + out.dim(m[4]);
    if (/^\s+skillet /.test(l)) return M + out.brand(l);
    return M + out.dim(l);
  });
  return [banner(), ...body, ""].join("\n");
}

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
        new: { type: "string" },
        public: { type: "boolean" },
        agents: { type: "string" },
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
    case "setup":
      return cmd.setup(ctx);
    case "init":
      return cmd.init(ctx, args[0]);
    case "sync":
    case "update":
      return cmd.sync(ctx);
    case "agents":
      return cmd.agents(ctx, args);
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

/** Keep skillet's own skill in the global folder of every chosen agent, and out of the others. */
async function placeSelfSkill(): Promise<string | null> {
  const agents = await chosenAgents().catch(() => DEFAULT_AGENTS);
  let wrote: string | null = null;
  for (const f of agentFolders(agents, null)) wrote = (await ensureSelfSkill(skillMd, VERSION, f.dir).catch(() => null)) ?? wrote;
  for (const f of otherFolders(agents, null)) await removeSelfSkill(f.dir).catch(() => false);
  return wrote;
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
  if (!process.env.SKILLET_NO_SELF_SKILL) selfSkill = await placeSelfSkill();

  if (v.version) {
    if (json) emit({ status: "ok", version: VERSION });
    else console.log(VERSION);
    return EXIT.ok;
  }
  if (!name || v.help || name === "help") {
    if (json) emit({ status: "ok", help: HELP });
    else console.log(process.stdout.isTTY ? prettyHelp() : HELP);
    return EXIT.ok;
  }

  const io = makeIo({ json: !!v.json, noInput: !!v["no-input"] });
  if (selfSkill) io.say(`${M}${out.ok("✓")} ${out.dim(`Installed the skillet skill at ${selfSkill}`)}\n`);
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
    newRepo: v.new,
    public: !!v.public,
    agents: v.agents,
  });
  try {
    const result = await run(ctx, name, args);
    // The agents may have just changed.
    if (!process.env.SKILLET_NO_SELF_SKILL) selfSkill = (await placeSelfSkill()) ?? selfSkill;
    const failed = Array.isArray(result.failed) && result.failed.length > 0;
    const waiting = Array.isArray(result.questions) && result.questions.length > 0;
    const status = failed ? "error" : waiting ? "needs_input" : "ok";
    if (json) {
      emit({ status, ...(failed ? { code: "install_failed", message: "some skills couldn't be installed" } : {}), ...result, ...(selfSkill ? { selfSkill } : {}) });
    } else if (waiting) {
      console.log("");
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
      if (err.code === "confirm_required") {
        const [what, ...rest] = err.message.split("\n");
        console.error(`${M}${e2.warn("→")} ${what}`);
        for (const r of rest) console.error(`${M}  ${e2.dim(r.replace("--yes", e2.warn("--yes")))}`);
      } else {
        console.error(`${M}${e2.bad("✗")} ${err.message}${err.code === "error" || err.code === "usage" ? "" : `  ${e2.dim(err.code)}`}`);
      }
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
