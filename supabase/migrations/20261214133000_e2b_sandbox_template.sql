-- Optional E2B sandbox template per workspace connection. E2B fixes CPU and
-- memory when a template is built, so a workspace whose repository outgrows
-- the base template names one it built in its own E2B account.

alter table public.workspace_e2b_sandbox_connections
  add column template text,
  add constraint workspace_e2b_sandbox_connections_template_check
    check (template is null or length(template) between 1 and 128);

grant select (template)
  on public.workspace_e2b_sandbox_connections to authenticated;
