---
name: standup-notes
description: Turn the day's git commits and open PRs into short standup notes. Use when the user asks for standup notes, a daily update, or what they did yesterday.
metadata:
  author: your-github-login
---

# Standup notes

1. Collect the user's commits since the last working day: `git log --author="{{git_author}}" --since="yesterday" --oneline` in each repo under `{{repos_dir}}`.
2. List their open pull requests with `gh pr list --author @me`.
3. Write three short sections: **Done**, **Doing**, **Blocked**. One line per item, plain words, no commit hashes.
4. Save the notes to `{{notes_dir}}/standup-YYYY-MM-DD.md` and show them.
