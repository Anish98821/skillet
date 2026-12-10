---
name: skilet
description: Find, try, publish and vote on the team's shared Claude skills with the skilet CLI. Use when the user asks for a skill that does something, wants to share one of their own skills, wants to try or remove a teammate's skill, or asks which skills the team uses.
---

# Skilet

The team shares skills through a commons repo. Skills in `org/` are adopted by everyone. Skills in `skills/<login>/` are personal ones people have published to try.

Use the `skilet` CLI (`npm i -g skilet`). It reads the user's GitHub token from `gh auth token` or `GITHUB_TOKEN`.

| Want | Run |
| --- | --- |
| See what exists | `skilet list` or `skilet search <words>` |
| Read one | `skilet show <id>` |
| Try one | `skilet try <id>` (add `--project` for this project only) |
| Stop using it | `skilet remove <name>` |
| Share a skill | `skilet publish <path-to-skill-folder>` |
| Vote for one | `skilet vote <id>` |
| What's installed | `skilet installed` |

Ids look like `anish/report-gen` (community) or `org/report-gen` (org). A bare name works when it is unique.

When the user asks for something a skill might cover, run `skilet search` first and suggest trying a match before writing a new skill. After they have used a tried skill for a while, ask whether to vote for it. Never vote or publish without the user saying so.
