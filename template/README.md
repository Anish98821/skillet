# Skills

The team's agent skills. They're installed with [skillet](https://github.com/Anish98821/skillet).

```
org/<stage>/<skill>/                 skills for every project
projects/<project>/<stage>/<skill>/  skills for one project
skillet.json                         admins, vote threshold, discussion category
catalog.json                         generated, don't edit
```

The stages are `proposal`, `recommended` and `mandated`.

## Use it

In a product repo:

```bash
npm i -g @anish98821/skillet
skillet setup --repo OWNER/REPO   # once per machine: org skills for you, everywhere
skillet init <project>            # in a product repo: writes .skillet, commit it
skillet sync                      # later, for updates
```

Org skills install into `~/.claude/skills/`; a project's own skills install into its `.claude/skills/` and stay out of git. For Codex, Cursor and other agents, run `skillet agents claude-code codex` with the ones you use. If a skill asks questions (where to save files, say), you answer once per project. Your answers stay on your machine.

## Share

```bash
skillet propose ./my-skill                # a PR into proposal/; it merges itself once the check passes
skillet try org/standup-notes             # try a teammate's proposal
skillet vote org/standup-notes            # 👍 on its discussion
skillet source org/standup-notes          # get the template, edit it…
skillet contribute org/standup-notes      # …and open a PR
```

To template a skill, put `{{key}}` placeholders in its files and list the questions in `form.json`:

```json
{ "fields": [ { "key": "notes_dir", "question": "Where should notes be saved?", "type": "path", "default": "~/notes" } ] }
```

The types are `string`, `path`, `choice` (with `options`, which are suggestions: people can still type their own) and `boolean`. Add `"required": false` to make a question optional.

## Admin

Proposals with enough votes are listed in the **Ready to promote** issue. Promote one with `skillet promote <skill> recommended` (or `mandated`), or from **Actions → skillet → Run workflow**.
