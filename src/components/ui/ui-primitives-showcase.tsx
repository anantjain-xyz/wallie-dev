"use client";

import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Disclosure } from "@/components/ui/disclosure";
import { GlassFill } from "@/components/ui/glass";
import { useLiveRegion } from "@/components/ui/live-region";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import {
  Select,
  SelectContent,
  SelectField,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { ViewTab, ViewTabs } from "@/components/ui/view-tabs";

const themes = ["light", "dark"] as const;
const sheetStatuses = [
  "Queued",
  "In progress",
  "Awaiting review",
  "Changes requested",
  "Approved",
  "Failed",
  "Cancelled",
  "Archived",
] as const;
const repositoryOptions = [
  "acme-corp/api-service",
  "acme-corp/webapp",
  "acme-corp/mobile",
  "acme-corp/infrastructure",
  "acme-corp/docs",
].map((value) => ({ label: value, value }));
const stageOptions = [
  { description: "Write the plan", label: "Plan", value: "plan" },
  { description: "Implement it", label: "Build", value: "build" },
  { description: "Check the change", label: "Review", value: "review" },
  { description: "Merge and deploy", label: "Land", value: "land" },
];
const moveTargets = ["Plan", "Build", "Review", "Land", "Backlog", "Done"] as const;
const viewTabs = [
  { count: 3, label: "Reviews", value: "review" },
  { count: 1, label: "Clarifications", value: "clarification" },
] as const;

export function UiPrimitivesShowcase() {
  const { announce } = useLiveRegion();
  const { pushToast } = useToast();
  const { stopNavigation } = useOptionalRouteProgress();
  const [theme, setTheme] = useState<(typeof themes)[number]>("light");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [selection, setSelection] = useState("build");
  const [repository, setRepository] = useState("acme-corp/webapp");
  const [stages, setStages] = useState<string[]>(stageOptions.map((stage) => stage.value));
  const [view, setView] = useState("all");
  const [switchOn, setSwitchOn] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (reducedMotion) {
      document.documentElement.dataset.reducedMotion = "reduce";
    } else {
      delete document.documentElement.dataset.reducedMotion;
    }

    return () => {
      delete document.documentElement.dataset.reducedMotion;
    };
  }, [reducedMotion]);

  function chooseTheme(nextTheme: (typeof themes)[number]) {
    setTheme(nextTheme);
  }

  function toggleReducedMotion() {
    setReducedMotion((current) => !current);
  }

  function showSuccess() {
    pushToast({
      description: "The shared notification viewport announced this update politely.",
      priority: "polite",
      title: "Pipeline saved",
      tone: "success",
    });
  }

  function showFailure() {
    pushToast({
      description: "The failure needs immediate attention and uses assertive priority.",
      priority: "assertive",
      title: "Connection failed",
      tone: "danger",
    });
  }

  return (
    <main id="main-content" className="min-h-screen bg-page px-5 py-10 text-foreground sm:px-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="space-y-3">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-accent">
            Design system lab
          </p>
          <h1 className="text-balance text-3xl font-semibold tracking-tight">
            Accessible overlay primitives
          </h1>
          <p className="max-w-2xl text-sm leading-6 text-muted">
            Development-only coverage for focus, keyboard navigation, collision handling, live
            announcements, themes, and reduced motion.
          </p>
        </header>

        <section aria-labelledby="display-heading" className="ui-sheet p-5">
          <h2 className="text-base font-semibold" id="display-heading">
            Display conditions
          </h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {themes.map((value) => (
              <Button
                aria-pressed={theme === value}
                className={theme === value ? "ui-button-primary" : "ui-button"}
                key={value}
                onClick={() => chooseTheme(value)}
                type="button"
              >
                {value === "light" ? "Light" : "Dark"}
              </Button>
            ))}
            <Button
              aria-pressed={reducedMotion}
              className={reducedMotion ? "ui-button-primary" : "ui-button"}
              onClick={toggleReducedMotion}
              type="button"
            >
              Reduced motion
            </Button>
          </div>
        </section>

        <section aria-labelledby="metadata-heading" className="ui-sheet space-y-4 p-5">
          <h2 className="text-base font-semibold" id="metadata-heading">
            Metadata and copyable values
          </h2>
          <div>
            <h3 className="type-label mb-1 text-muted">Table · structured records</h3>
            <MetadataList>
              <MetadataItem label="Credential owner" value="Build service" />
              <MetadataItem label="Principal ID" copyValue="aabc2336-e8ee-47d9-a502-579ce2a7b529" />
              <MetadataItem
                label="Recorded command scopes"
                value="Read repository contents and check statuses"
              />
              <MetadataItem
                label="Content SHA-256"
                copyValue="b8080abe9a484937ef51f62aa5a4c22a33523c885ca447cedb7dc3cf21d7da1e"
                truncate="middle"
              />
            </MetadataList>
          </div>
          <div>
            <h3 className="type-label mb-1 text-muted">Compact · supporting details</h3>
            <MetadataList variant="compact">
              <MetadataItem label="Agent" value="opencode/openrouter/~openai/gpt-sol-latest" />
              <MetadataItem label="Connection" value="Live" />
              <MetadataItem
                label="Branch"
                copyValue="wallie/build-ef32c4b9-637c-4c51-b194-479e95c01091-attempt-1"
                truncate="middle"
              />
            </MetadataList>
          </div>
        </section>

        <section aria-labelledby="view-tabs-heading" className="ui-sheet" data-showcase="view-tabs">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border py-0.5 sm:px-5 sm:py-3.5">
            <h2 className="text-base font-semibold max-sm:sr-only" id="view-tabs-heading">
              View tabs
            </h2>
            <ViewTabs aria-label="Item type" className="max-sm:flex-1 max-sm:px-3.5" value={view}>
              <ViewTab
                count={viewTabs.reduce((total, tab) => total + tab.count, 0)}
                current={view === "all"}
                href="?tab=all"
                onClick={(event) => {
                  event.preventDefault();
                  stopNavigation();
                  setView("all");
                }}
                scroll={false}
              >
                <span>
                  All <span className="max-sm:sr-only max-sm:text-[0px]">items</span>
                </span>
              </ViewTab>
              {viewTabs.map((tab) => (
                <ViewTab
                  count={tab.count}
                  current={view === tab.value}
                  href={`?tab=${tab.value}`}
                  key={tab.value}
                  onClick={(event) => {
                    event.preventDefault();
                    stopNavigation();
                    setView(tab.value);
                  }}
                  scroll={false}
                >
                  {tab.label}
                </ViewTab>
              ))}
            </ViewTabs>
          </div>
          <p className="px-3 py-4 text-sm leading-6 text-muted sm:px-5">
            Phones draw the selected view as a 32px pill inside a 44px tap target.
          </p>
        </section>

        <section
          aria-labelledby="switch-heading"
          className="ui-sheet space-y-4 p-5"
          data-showcase="switch"
        >
          <h2 className="text-base font-semibold" id="switch-heading">
            Switch
          </h2>
          <div className="flex flex-wrap gap-6 text-sm font-medium">
            <label className="flex min-h-9 items-center gap-3" htmlFor="showcase-switch">
              <Switch
                checked={switchOn}
                id="showcase-switch"
                onChange={(event) => setSwitchOn(event.currentTarget.checked)}
              />
              Live
            </label>
            <label className="flex min-h-9 items-center gap-3" htmlFor="showcase-switch-on">
              <Switch checked disabled id="showcase-switch-on" readOnly />
              Disabled, on
            </label>
            <label className="flex min-h-9 items-center gap-3" htmlFor="showcase-switch-off">
              <Switch checked={false} disabled id="showcase-switch-off" readOnly />
              Disabled, off
            </label>
          </div>
        </section>

        <section
          aria-labelledby="disclosure-heading"
          className="ui-sheet space-y-4 p-5"
          data-showcase="disclosure"
        >
          <h2 className="text-base font-semibold" id="disclosure-heading">
            Disclosure
          </h2>
          <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <div className="space-y-1">
              <h3 className="type-label text-muted">Closed</h3>
              <Disclosure meta="3" summary="Archived stages">
                <p className="text-[13px] text-muted">Review, Land, Deploy</p>
              </Disclosure>
            </div>
            <div className="space-y-1">
              <h3 className="type-label text-muted">Open, with a closed nested disclosure</h3>
              <Disclosure bodyClassName="space-y-1 pl-5" defaultOpen summary="All checks">
                <p className="text-[13px] text-muted">GitHub, repository and sandbox are ready.</p>
                <Disclosure summary="Last check details" summaryClassName="text-xs">
                  <p className="text-xs text-muted">Checked 5 minutes ago.</p>
                </Disclosure>
              </Disclosure>
            </div>
          </div>
        </section>

        <div className="grid gap-5 md:grid-cols-2">
          <ShowcaseCard
            description="Non-destructive tasks with trapped, restored focus."
            title="Dialog"
          >
            <Dialog>
              <DialogTrigger asChild>
                <Button className="ui-button-primary" type="button">
                  Edit workspace
                </Button>
              </DialogTrigger>
              <DialogContent
                description="Changes are local to this accessibility lab."
                title="Edit workspace"
              >
                <label className="block space-y-1.5 text-sm font-medium">
                  Workspace name
                  <input
                    autoComplete="off"
                    className="ui-input"
                    defaultValue="Wallie"
                    name="workspace-name"
                  />
                </label>
                <div className="mt-4 space-y-4">
                  <SelectField
                    label="Default repository"
                    onValueChange={setRepository}
                    options={repositoryOptions}
                    value={repository}
                  />
                  <fieldset className="space-y-2 text-sm">
                    <legend className="type-label">Visibility</legend>
                    {["Everyone", "Members", "Owners"].map((audience) => (
                      <label className="flex items-center gap-2" key={audience}>
                        <input
                          defaultChecked={audience === "Members"}
                          disabled={audience === "Owners"}
                          name="workspace-visibility"
                          type="radio"
                        />
                        {audience}
                      </label>
                    ))}
                  </fieldset>
                </div>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button className="ui-button" type="button">
                      Cancel
                    </Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button className="ui-button-primary" type="button">
                      Save
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ShowcaseCard>

          <ShowcaseCard
            description="Destructive decisions cannot dismiss on outside press."
            title="Alert dialog"
          >
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button className="ui-button-danger" type="button">
                  Delete sandbox
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent
                description="This permanently removes the sandbox and its uncommitted files."
                title="Delete sandbox?"
              >
                <AlertDialogFooter>
                  <AlertDialogCancel className="ui-button">
                    <GlassFill />
                    Keep sandbox
                  </AlertDialogCancel>
                  <AlertDialogAction className="ui-button-danger">
                    <GlassFill />
                    Delete sandbox
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </ShowcaseCard>

          <ShowcaseCard
            description="Below 640px a dialog docks to the bottom with a sticky footer."
            title="Bottom sheet"
          >
            <Dialog>
              <DialogTrigger asChild>
                <Button className="ui-button" type="button">
                  Filter sessions
                </Button>
              </DialogTrigger>
              <DialogContent
                description="Show sessions that match every selected filter."
                title="Filter sessions"
                variant="sheet"
              >
                <fieldset className="space-y-1">
                  <legend className="type-label">Status</legend>
                  {sheetStatuses.map((status) => (
                    <label
                      className="flex min-h-11 items-center gap-3 text-sm text-foreground"
                      key={status}
                    >
                      <input defaultChecked={status === "Awaiting review"} type="checkbox" />
                      {status}
                    </label>
                  ))}
                </fieldset>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button className="ui-button" type="button">
                      Clear filters
                    </Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button className="ui-button-primary" type="button">
                      Show sessions
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ShowcaseCard>

          <ShowcaseCard
            description="From 768px a drawer docks beside the page, which stays in use."
            title="Docked drawer"
          >
            <Dialog>
              <DialogTrigger asChild>
                <Button className="ui-button" type="button">
                  Take notes
                </Button>
              </DialogTrigger>
              <DialogContent
                description="Keep reading and scrolling the page while you write."
                title="Review notes"
                variant="drawer"
              >
                <label className="block space-y-1.5 text-sm font-medium">
                  Notes
                  <textarea className="ui-textarea min-h-32" name="review-notes" />
                </label>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button className="ui-button" type="button">
                      Close
                    </Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button className="ui-button-primary" type="button">
                      Save notes
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ShowcaseCard>

          <ShowcaseCard
            description="Actions support arrows, Home/End, typeahead, and Escape."
            title="Menu"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="ui-button" type="button">
                  Session actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" label="Session actions">
                <DropdownMenuLabel>Session</DropdownMenuLabel>
                <DropdownMenuItem>Open details</DropdownMenuItem>
                <DropdownMenuItem>Duplicate session</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-danger">Archive session</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ShowcaseCard>

          <ShowcaseCard
            description="Selection includes typeahead and collision-aware placement."
            title="Select"
          >
            <Select onValueChange={setSelection} value={selection}>
              <SelectTrigger accessibleLabel="Pipeline stage" className="w-full" />
              <SelectContent>
                <SelectItem value="plan">Plan</SelectItem>
                <SelectItem value="build">Build</SelectItem>
                <SelectItem value="land">Land</SelectItem>
              </SelectContent>
            </Select>
          </ShowcaseCard>

          <ShowcaseCard
            description="Below 640px fields pick from a bottom sheet titled with their label."
            title="Select field"
          >
            <div className="space-y-4">
              <SelectField
                label="Repository"
                onValueChange={setRepository}
                options={repositoryOptions}
                value={repository}
              />
              <MultiSelectField
                description="Uncheck stages to skip them."
                emptyMessage="This pipeline has no stages."
                error={stages.length === 0 ? "Select at least one stage." : undefined}
                id="showcase-stages"
                label="Stages"
                onValuesChange={setStages}
                options={stageOptions}
                summary={
                  stages.length === stageOptions.length
                    ? `All ${stageOptions.length} stages`
                    : `${stages.length} of ${stageOptions.length} stages`
                }
                values={stages}
              />
            </div>
          </ShowcaseCard>

          <ShowcaseCard
            description="Longer menus opt into the bottom sheet below 640px."
            title="Menu sheet"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="ui-button" type="button">
                  Move session
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent label="Move session to" presentation="sheet">
                {moveTargets.map((target) => (
                  <DropdownMenuItem key={target}>{target}</DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </ShowcaseCard>

          <ShowcaseCard
            description="Supplementary help appears on hover and keyboard focus."
            title="Tooltip"
          >
            <Tooltip
              content="Artifacts preserve the reviewed output from each stage."
              delayDuration={0}
            >
              <button aria-label="What is an artifact?" className="ui-icon-button" type="button">
                ?
              </button>
            </Tooltip>
          </ShowcaseCard>

          <ShowcaseCard
            description="Polite progress and assertive failures share one viewport."
            title="Async status"
          >
            <div className="flex flex-wrap gap-2">
              <Button className="ui-button" onClick={showSuccess} type="button">
                Show success
              </Button>
              <Button className="ui-button-danger" onClick={showFailure} type="button">
                Show failure
              </Button>
              <Button
                className="ui-button"
                onClick={() => announce("Background sync completed.", "polite")}
                type="button"
              >
                Announce only
              </Button>
            </div>
          </ShowcaseCard>
        </div>
      </div>
    </main>
  );
}

function ShowcaseCard({
  children,
  description,
  title,
}: {
  children: React.ReactNode;
  description: string;
  title: string;
}) {
  return (
    <section className="ui-sheet min-h-48 p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-1 min-h-10 text-sm leading-5 text-muted">{description}</p>
      <div className="mt-5">{children}</div>
    </section>
  );
}
