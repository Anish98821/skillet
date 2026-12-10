# Skill Commons

Claude skills shared by the team. Anyone can publish one; the ones people vote for become org skills.

- `org/`: adopted skills, shipped to everyone as the `org` plugin
- `skills/<login>/`: skills people have published to try
- `catalog.json`, `.claude-plugin/marketplace.json`: generated, don't edit

## Use it

```bash
npm i -g @anish98821/skill-commons
skc follow OWNER/REPO
skc list
skc try anish/report-gen
```

Or in Claude Code:

```
/plugin marketplace add OWNER/REPO
/plugin install org@commons
```

## Publish

```bash
skc publish ~/.claude/skills/my-skill
```

This opens a pull request adding `skills/<your-login>/my-skill/`. It merges itself once the check passes. Each skill gets a discussion in **Discussions → Show and tell**; an upvote there is a vote.

## Promote

Skills with enough votes are listed in the **Promotion candidates** issue. A maintainer runs **Actions → commons → Run workflow** with `promote` and the skill id, which opens a pull request moving it to `org/`.
