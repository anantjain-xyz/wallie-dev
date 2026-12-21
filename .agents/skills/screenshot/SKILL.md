---
name: screenshot
description: Capture Playwright proof screenshots for user-facing changes.
---

# Screenshot

Use repo-local Playwright or install it in the working copy when the repo does not provide it.

Preferred flow:
- Start the app locally using the repo's normal dev or preview command.
- If Playwright is missing, install it during the implementation turn with `npm install --no-save playwright` and `npx playwright install chromium`.
- Capture full-page screenshots for every reviewer-relevant state: happy path, loading, error, empty, mobile, and hover when applicable.
- Do not commit screenshots and do not create temporary screenshot commits. Wallie's trusted publisher retains private visual proofs and links them from the pull request.
- Declare each capture as a screenshot report in this run's validation plan, for example `{"key":"desktop-ready","path":"desktop-ready.png","required":false,"kind":"screenshot"}`.
- Write each PNG into the fresh `$WALLIE_EVIDENCE_DIR` supplied to that validation command. Keep capture commands fast and bounded; the validation window is shared.
- Do not push branches, edit pull request descriptions, or run `gh pr edit`. Wallie publishes the managed PR summary and visual proof links after the run.

Do not rely on a Playwright MCP server being present in Wallie cloud runs.
