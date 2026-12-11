# qa/: what the QA Agent's CI pipeline reads

The workflow `.github/workflows/qa-agent.yml` runs the BugSnap AI QA Agent on GitHub Actions. On every
run it reads two files from this folder. Changes to either file go through code review, like any other
change.

| File | What it is | Who changes it |
|---|---|---|
| `quality-gates.json` | The rules that pass, fail or block a pipeline, plus its policies: data-changing tests, defects, and which branches count as develop/main. | A person, in a pull request. Pull requests are judged by the version on their **target** branch. |
| `catalog.json` | The **approved** test cases and their validated step plans, exported from the BugSnap dashboard. | Exported from the dashboard (AI QA Agent → CI/CD Automation → Settings → *Export catalog*), then committed by a person. |

## How it works

- The CI runner starts with an empty database. `catalog.json` is the only source of tests it can run.
- Drafts never leave the dashboard, and CI never approves anything.
- Each step plan is validated again when it is imported and compiled by BugSnap. A plan that fails validation is listed and does not run.
- Test cases that look like they contain a secret are left out of the export.
- If `catalog.json` does not exist yet, pipelines still analyse the change and report it, but they run no tests.

Consider protecting this folder with a CODEOWNERS entry, so that a QA owner reviews changes to the gates and the catalog.
