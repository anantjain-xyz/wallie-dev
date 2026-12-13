"use client";

import { useEffect, type ReactNode } from "react";

/**
 * The Vercel form on the Sandbox step: before a token, with teams loaded, after a 422, after a
 * lookup error, and after a save whose check couldn't reach Vercel.
 */
export type SandboxVercelScenario = "empty" | "error" | "manual" | "teams" | "unreachable";

const lookupPath = "/sandbox-connections/vercel/targets";
const savePath = "/sandbox-connections/vercel";

function lookupResponse(scenario: SandboxVercelScenario, body: unknown): Response {
  if (scenario === "manual") {
    return Response.json({ error: "Restricted token." }, { status: 422 });
  }
  if (scenario === "error") return Response.json({ error: "Unavailable." }, { status: 502 });
  const teamId = body && typeof body === "object" && "teamId" in body ? body.teamId : undefined;
  // A lone project is chosen for you, so the unreachable scenario can save straight away.
  return teamId
    ? Response.json({
        projects:
          scenario === "unreachable"
            ? [{ id: "prj_runner", name: "wallie-runner" }]
            : [
                { id: "prj_runner", name: "wallie-runner" },
                { id: "prj_sandboxes", name: "wallie-sandboxes" },
              ],
      })
    : Response.json({ teams: [{ id: "team_northwind", name: "Northwind", slug: "northwind" }] });
}

/**
 * Drives the real Sandbox step as a person would: picks Vercel Sandbox and pastes a token,
 * with the team and project lookup answered here instead of by Vercel.
 */
export function SandboxVercelFixture({
  children,
  scenario,
}: {
  children: ReactNode;
  scenario: SandboxVercelScenario;
}) {
  useEffect(() => {
    const realFetch = window.fetch;
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(savePath) && init?.method === "PUT") {
        // The save route's code for a check that couldn't finish (Vercel outage).
        return Response.json(
          { error: "Vercel connection check could not finish." },
          { status: 400 },
        );
      }
      if (!url.includes(lookupPath)) return realFetch(input, init);
      const body: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "null");
      return lookupResponse(scenario, body);
    };

    // The step and the Vercel form both load on demand: pick Vercel, then paste the token,
    // as each appears.
    const ready: Record<Exclude<SandboxVercelScenario, "teams">, string> = {
      empty: 'input[name="vercel-token"]',
      error: 'input[name="vercel-token"][aria-invalid="true"]',
      manual: 'input[name="vercel-team-id"]',
      unreachable: 'form [role="alert"]',
    };
    let pasted = false;
    let submitted = false;
    const timer = window.setInterval(() => {
      const vercel = document.querySelector<HTMLInputElement>(
        'input[name="sandbox-provider"][value="vercel"]',
      );
      if (vercel && !vercel.checked) vercel.click();
      const token = document.querySelector<HTMLInputElement>('input[name="vercel-token"]');
      if (token && !pasted && scenario !== "empty") {
        pasted = true;
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setValue?.call(token, "synthetic-vercel-token-0001");
        token.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const pickersShown = document.querySelectorAll('[role="combobox"]').length >= 2;
      const connect = token?.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (
        scenario === "unreachable" &&
        pickersShown &&
        connect &&
        !connect.disabled &&
        !submitted
      ) {
        submitted = true;
        connect.click();
      }
      // Teams are ready once the lone team is chosen and its project picker shows.
      const done =
        scenario === "teams" ? pickersShown : Boolean(document.querySelector(ready[scenario]));
      if (done) {
        window.clearInterval(timer);
        document.body.dataset.fixtureReady = "true";
      }
    }, 50);

    return () => {
      window.clearInterval(timer);
      window.fetch = realFetch;
    };
  }, [scenario]);

  return children;
}
