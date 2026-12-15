# Project skills

`projects/<id>/` holds skills for one project, with the same stages as `org/`. A product repo picks its project with a `.skillet` file:

```json
{ "repo": "OWNER/REPO", "project": "<id>" }
```

A project skill wins over an org skill with the same name.
