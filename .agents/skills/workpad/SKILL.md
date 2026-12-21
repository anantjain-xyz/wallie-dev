---
name: workpad
description: Manage the single Wallie Workpad comment on a Linear issue.
---

# Workpad

Use the Wallie Workpad as the issue's durable plan, acceptance, validation, and notes record.

Rules:
- Keep one workpad comment per Linear issue. Find the existing `## Wallie Workpad` comment before creating a new one.
- Update the workpad in place. If the Linear tool cannot edit in place, use the Linear GraphQL `commentUpdate` mutation.
- Do not put the PR URL in the workpad; attach it to the Linear issue.
- For rework, reset the existing workpad body in place rather than deleting it.

Minimum sections:
- `### Plan`
- `### Acceptance Criteria`
- `### Validation`
- `### Notes`
