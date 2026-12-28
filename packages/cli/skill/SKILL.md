---
name: skillet
description: Set up, find, try, vote on, propose and update the team's shared agent skills with the skillet CLI. Use when a repo has a .skillet file, when the user asks for a skill that does something, wants to share or improve a skill, try or drop a teammate's skill, vote, promote one, or change their answers for a skill.
---

# Skillet

The team keeps its agent skills in one GitHub repo. Each skill sits in a stage:

- `mandated`: installed for everyone in the project
- `recommended`: installed by default; a person can opt out
- `proposal`: a teammate's skill, installed only by `skillet try`

Skills live under `org/` (every project) or `projects/<id>/` (one project). `skillet setup` points skillet at the team's skills repo and installs the org skills for the user everywhere, in `~/.claude/skills/`. A product repo names its project in a `.skillet` file at its root; skillet installs that project's skills into the repo's `.claude/skills/` and keeps them out of git. (A project whose `.skillet` names a different repo from setup's also gets that repo's org skills locally.)

Those are the folders for Claude Code. For other agents (Codex, Cursor and so on) the same skills go in `.agents/skills/` or the agent's own folder. Which agents is the user's own setting: `skillet agents --json` shows it.

Many skills are templates. Their `{{placeholders}}` get filled from each person's own answers (a save folder, say), stored per person and per project outside the repo.

## Run it

Install with `npm i -g @anish98821/skillet`. The command is `skillet`. It needs a GitHub token from `gh auth login` or `GITHUB_TOKEN`.

**Always pass `--json`.** You get one JSON object on stdout, and skillet never waits for typed input. Exit codes:

| Exit | `status` | Meaning |
| --- | --- | --- |
| 0 | `ok` | Done |
| 1 | `error` | Failed; `code` and `message` say why |
| 2 | `error` | Wrong arguments (`code: "usage"`) |
| 3 | `needs_input` | Questions for the user; everything else was done |
| 4 | `confirm_required` | Would open a PR or vote; `plan` says what. Rerun with `--yes` once the user agrees |

## Questions: always ask the user

On exit 3 the result has `questions`, each with `skill`, `key`, `question`, `type` (`string`, `path`, `choice`, `boolean`), `required`, and maybe `default`, `options`, `help`, `previous`.

1. **Ask the user every question.** Use its exact wording. Show the `default`, the `options` (suggestions: any other answer is fine too), and `previous` (what they answered in another project). Group the questions by skill.
2. **Never make up an answer, and never take a default on your own.** Use a default only when the user says to ("use the defaults" means pass `--defaults`).
3. Pass the answers back, then rerun what you were doing:
   - one skill: `skillet config <skill> --set key=value --set key2=value2 --json`
   - several: write `{"<skill id>": {"key": "value"}}` to a temp file and run `skillet sync --answers <file> --json`
4. If an answer is rejected, the error says why. Tell the user and ask again.

Paths must be absolute or start with `~`. Booleans take yes or no.

## Commands

| Want | Run |
| --- | --- |
| First time on this machine | `skillet setup --repo <owner/repo> --json` (ask the user which repo; plain `skillet setup` in a terminal lets them pick) |
| Make the team's skills repo (admins) | `skillet setup --new <owner/repo> --json`; private unless the user asks for `--public` |
| Check or fix a skills repo's settings | `skillet setup --repo <owner/repo> --json` |
| Set up a repo that has `.skillet` | `skillet init --json` |
| Set up a new product repo | `skillet init <project> --json`, then suggest committing `.skillet` |
| Pull updates | `skillet sync --json` |
| Install for other agents too | `skillet agents <id> <id> --json`: the full list, since agents left out are removed. `skillet agents --json` shows the current ones (`agents`) and every id (`available`) |
| See what's offered | `skillet list --json` (`--all` for every project) |
| Read one skill | `skillet show <skill> --json` |
| Try a proposal | `skillet try <skill> --json` |
| Stop trying it | `skillet try <skill> --remove --json` |
| Skip a recommended skill here | `skillet opt-out <skill> --json` (`opt-in` undoes it) |
| Change answers | `skillet config <skill> --set key=value --json` |
| Vote for a skill | `skillet vote <skill> --json` (`--remove` takes it back) |
| Share a new skill | `skillet propose <folder> --json` (`--org` for every project) |
| Edit an existing skill | `skillet source <skill> [folder] --json`, edit, then `skillet contribute <skill> [folder] --json` |
| Move a skill between stages (admins) | `skillet promote <skill> <proposal\|recommended\|mandated> --json` |

`<skill>` is an id such as `org/demo-video` or `payments-api/release-notes`, or just the name when that's unique.

## How to behave

- If a command fails with `not_initialized` outside any project, offer `skillet setup`.
- In a repo with a `.skillet` file but no `.skillet-lock.json` in its skills folder (`.claude/skills/`, `.agents/skills/`), offer to run `skillet init`.
- When the user wants something a skill might do, run `skillet list --json` first. Suggest trying a match before you write a new skill.
- `vote`, `propose`, `contribute`, `promote`, and `setup` when it makes or fixes a repo, act for the user on GitHub. Without `--yes` they stop with exit 4 and a `plan`. Show the user the plan, and pass `--yes` only after they agree.
- `setup` failing with `needs_login` means there's no GitHub token: ask the user to run `gh auth login` themselves (it's interactive), then retry.
- `setup`'s result has `setup.role` (`admin`, `member` or `read only`) and `setup.findings`: tell the user about findings they can't fix, so they can pass them to an admin.
- Never contribute from an installed folder like `.claude/skills/<name>`: that copy has the user's answers filled in. Use `skillet source` to get the template.
- After the user has used a skill they tried for a while, ask whether they'd like to vote for it.
- Template answers are personal. Don't copy one person's answers into a repo, a PR or a skill.
