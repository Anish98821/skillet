---
name: skill-commons
description: Find, try, publish and vote on the team's shared Claude skills with the skc CLI. Use when the user asks for a skill that does something, wants to share one of their own skills, wants to try or remove a teammate's skill, or asks which skills the team uses.
---

# Skill commons

The team shares skills through a commons repo. Skills in `org/` are adopted by everyone. Skills in `skills/<login>/` are personal ones people have published to try.

Use the `skc` CLI (`npm i -g @anish98821/skill-commons`). It reads the user's GitHub token from `gh auth token` or `GITHUB_TOKEN`.

| Want | Run |
| --- | --- |
| See what exists | `skc list` or `skc search <words>` |
| Read one | `skc show <id>` |
| Try one | `skc try <id>` (add `--project` for this project only) |
| Stop using it | `skc remove <name>` |
| Share a skill | `skc publish <path-to-skill-folder>` |
| Vote for one | `skc vote <id>` |
| What's installed | `skc installed` |

Ids look like `anish/report-gen` (community) or `org/report-gen` (org). A bare name works when it is unique.

When the user asks for something a skill might cover, run `skc search` first and suggest trying a match before writing a new skill. After they have used a tried skill for a while, ask whether to vote for it. Never vote or publish without the user saying so.
