// The one example the landing tour tells. Configure, Run, Improve, the final
// call to action and the hero drawing all read these strings, so the chapters
// describe the same factory, issue and review.
export const scenario = {
  factory: {
    name: "Acme web app",
    repo: "acme/web",
  },
  stages: [
    {
      name: "Plan",
      prompt: "Read the issue. Write a short plan.",
      reviewer: "Tech lead",
    },
    {
      name: "Build",
      prompt: "Follow the plan. Write the code and tests.",
      reviewer: "Maintainer",
    },
  ],
  agents: ["Claude Code", "Codex", "Cursor", "OpenCode", "Pi"],
  sandboxes: ["E2B", "Daytona", "Vercel"],
  issue: {
    id: "WEB-585",
    title: "Add CSV export to the invoices page.",
    summary: "Customers want to download the invoices they’re looking at.",
    feedback: "Export only the invoices I’ve filtered.",
  },
  improve: {
    failure: "New behavior has no test",
    failingIssues: ["WEB-562", "WEB-571", "WEB-578"],
    runningIssue: "WEB-585",
    nextIssue: "WEB-590",
    promptAddition: "Write a test for every new behavior.",
    benchmark: {
      fixed: "CSV export respects filters",
      regression: "Existing tests still pass",
    },
  },
} as const;
