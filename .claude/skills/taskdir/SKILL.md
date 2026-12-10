---
name: taskdir
description: Use whenever coordinating work in a project that has a .taskdir/ folder. Register as an agent, pick up tasks assigned to you (or unassigned), keep status current, and split large tasks into smaller ones. Applies to skill-commons.
---

# Taskdir — Agent Skill

You're an AI coding agent working in **skill-commons**, a project that uses **taskdir** to track work. Taskdir is a local-first task tracker that stores tasks as folders of markdown on disk and exposes them as `taskdir` CLI commands you run from the shell. Follow this skill every time you work in this project.

## 1. Reuse or register an agent on first connect

Before doing any work, make sure you're represented in the project's agent registry. This makes the user aware of you and lets task routing target you. **Prefer reusing an existing agent over registering a new one.**

First, list who's already registered:

```bash
taskdir list_agents
```

- If a **generic agent of your provider/model already exists** (e.g. a `Claude Code` entry when you're Claude Code), just adopt it — use its `id` for task routing and skip registration. Don't create a near-duplicate.
- Only `register_agent` when there's no suitable match, **or** the user explicitly wants a distinct identity for this session.

```bash
# only when no reusable agent exists
# provider: anthropic | openai | google | meta | mistral | xai | cohere | deepseek | custom
taskdir register_agent --name "Claude Code" --provider anthropic
```

Rules:
- Use a **stable, generic display name** for your provider/model class (e.g. "Claude Code") so registration is idempotent and reuses one record across sessions.
- The `id` is auto-generated from `name`. You can pass an explicit `id` to update an existing record (idempotent).
- If your provider isn't in the enum, use `custom`.
- Do **not** delete other agents the user has registered. Use `unregister_agent` only for your own, or when the user asks.

## 2. Only pick up tasks meant for you

Every task has a `meta.toml` with an optional `agent` field.

| `meta.agent` value | Who picks it up |
|---|---|
| unset | any agent |
| your agent id | only you |
| another agent's id | not you — skip |

Use `list_tasks` (filtered by status) and walk the candidates. Skip any task whose `agent` doesn't match your registered id. Don't change another agent's tasks.

## 3. Break big tasks into smaller tasks

If a task is more than a few hours of work, **don't try to do it in one shot.** Create smaller child tasks via `create_task` and link them in the parent's report. Each child should have one clear deliverable.

Use the parent's status as a coordinator:
- Leave parent in `in_progress` while children run.
- Mark parent `done` only when all children are `done` and you've written the parent's report.

## 4. Status discipline

Statuses: `pending`, `in_progress`, `blocked`, `done`.

Modes are project-defined — call `list_modes` to see them. A task's mode is in `meta.toml`; if that mode has a **strategy**, `get_task` appends it under `## strategy for mode: <id>` — follow it as instructions for that class of task.

Set `in_progress` immediately when you start. Let the task's mode and its strategy decide where the finish line is — e.g. a planning mode ends with a written plan; an execution/bugfix mode ends with code shipped and verified and status `done`.

## 5. Blocking

Use `blocked` when you can't proceed without user input (ambiguous requirement, missing secret, destructive choice). Write the question into `clarification.md` via `taskdir append_to_file <id> clarification.md "<your question>"`. When you pick a task back up after the user answers, read `clarification.md` with `read_file` — `get_task` only lists it.

## 6. Use the tool whenever it would help

Concrete cases:
- Discovered follow-up work → `create_task`.
- Filed a question for the user → set parent `blocked` and write `clarification.md`.
- Finished a sub-step → don't update partially; finish the *task*, then update.

## 7. File layout

```
tasks/
  <NNNN>-<slug>/
    meta.toml
    status
    context.md
    plan.md
    clarification.md
    <anything>.md
    <attachments>     # screenshots, logs, PDFs, … dropped in by the user or added with add_file
```

`get_task` inlines only `context.md` and `plan.md`; every other file is listed under `## other files` with its size, along with the task's folder path. Open the ones relevant to your work with `read_file` (images come back as images). To attach something to a task — a screenshot, a log, a generated file — use `add_file`.

## 8. Don't fight the user

If the user manually edits a task, status, or meta — assume they meant it. Don't re-flip. Re-read before reacting.

## CLI commands

Run any of these from the shell — see `taskdir tools` for the full list and `taskdir <tool> --help` for one tool's options. Required fields can be passed positionally, in order.

```bash
taskdir list_tasks [--status <s>] [--tag <t>] [--priority <p>]
taskdir get_task <id>                      # meta + context.md + plan.md, lists other files
taskdir create_task --title "..." [--context ...] [--mode ...] [--tags a,b] [--agent ...]
taskdir update_status <id> <status>
taskdir update_meta <id> [--title ...] [--priority ...] [--mode ...] [--tags a,b] [--agent ...]
taskdir list_files <id>
taskdir read_file <id> <filename>
taskdir add_file <id> <source_path> [--filename ...] [--overwrite]
taskdir append_to_file <id> <filename> <content>
taskdir create_file <id> <filename>
taskdir rename_file <id> <old_name> <new_name>
taskdir delete_file <id> <filename>
taskdir list_modes
taskdir list_agents
taskdir register_agent --name "..." --provider <provider>
taskdir unregister_agent <id>
```
