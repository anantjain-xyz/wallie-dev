// Regenerates supabase/migrations/20260422000000_init.sql from the local
// database (`pnpm db:squash`). Run it against a stack whose migrations were
// just applied with no seed, so every row it finds is reference data:
//
//   supabase db reset --no-seed
//   pnpm db:snapshot --out before.txt
//   pnpm db:squash "$(git rev-parse HEAD)"
//   (delete the squashed migrations)
//   supabase db reset --no-seed
//   pnpm db:snapshot --out after.txt
//   diff before.txt after.txt
//
// The diff should show only expressions Postgres re-prints after a restore
// (flattened AND/OR nesting); see docs/architecture/database-and-rls.md.
//
// The init is pg_dump of the public and internal schemas, plus what pg_dump
// leaves out because it lives elsewhere: Wallie's policies and triggers on
// Supabase-managed tables (storage.objects), realtime publication members, and
// reference rows (including storage.buckets).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const initPath = resolve(root, "supabase/migrations/20260422000000_init.sql");
const managedSchemas = ["auth", "storage", "realtime"];

function projectId() {
  const config = readFileSync(resolve(root, "supabase/config.toml"), "utf8");
  const id = config.match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
  if (!id) throw new Error("supabase/config.toml has no project_id.");
  return id;
}

const container = `supabase_db_${projectId()}`;

function inDatabase(command: string, args: readonly string[]) {
  return execFileSync(
    "docker",
    ["exec", container, command, "-U", "postgres", "-d", "postgres", ...args],
    {
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

// An empty search_path makes pg_get_expr() and pg_get_triggerdef()
// schema-qualify every name, so the output does not depend on search_path.
function query(sql: string) {
  return inDatabase("psql", [
    "--no-psqlrc",
    "--quiet",
    "--tuples-only",
    "--no-align",
    "--set=ON_ERROR_STOP=1",
    "--command",
    `set search_path to ''; ${sql}`,
  ])
    .split("\n")
    .filter((line) => line.length > 0);
}

// pg_dump's session preamble, \restrict guards, header comments and the schema
// statements the preamble below owns. The \restrict lines are psql
// meta-commands, which the migration runner would send to Postgres as SQL.
function cleanDump(dump: string) {
  return dump
    .split("\n")
    .filter((line) => !/^\\(un)?restrict /.test(line))
    .join("\n")
    .replace(/^--\n-- PostgreSQL database dump\n--\n\n/, "")
    .replace(/^-- Dumped (from database|by pg_dump) version .*\n/gm, "")
    .replace(/^--\n-- PostgreSQL database dump complete\n--\n/m, "")
    .replace(
      /^--\n-- Name: public; Type: SCHEMA;[^\n]*\n--\n\n(CREATE SCHEMA public;|COMMENT ON SCHEMA public IS [^\n]*;)\n\n\n/gm,
      "",
    )
    .trim();
}

// Supabase's own default privileges for the postgres and supabase_admin roles
// come from the platform image, not from Wallie, and postgres may not alter
// supabase_admin's.
function dropDefaultPrivileges(dump: string) {
  return dump.replace(
    /--\n-- Name: DEFAULT PRIVILEGES FOR [^\n]*\n--\n\n(ALTER DEFAULT PRIVILEGES [^\n]*(?:\n|$))+\n*/g,
    "",
  );
}

// pg_dump writes every GRANT and REVOKE after all objects, relative to
// Postgres's built-in defaults (owner-only; EXECUTE to PUBLIC on routines).
// Supabase's default privileges also grant anon, authenticated and
// service_role access to each new object in public, which the dump does not
// undo. Clear those grants before the ACL block so it leaves exactly the
// privileges the dumped database had.
const clearPlatformGrants = `-- Supabase's default privileges grant anon, authenticated and service_role
-- access to every object created above. Clear them; the GRANT and REVOKE
-- statements below then leave exactly the intended privileges.
do $clear_platform_grants$
declare
  object record;
begin
  for object in
    select format('%s %s', case when c.relkind = 'S' then 'sequence' else 'table' end, c.oid::regclass) as target
    from pg_catalog.pg_class c
    where c.relnamespace in ('public'::regnamespace, 'internal'::regnamespace)
      and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    union all
    select format('routine %s', p.oid::regprocedure)
    from pg_catalog.pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'internal'::regnamespace)
  loop
    execute format('revoke all on %s from anon, authenticated, service_role', object.target);
  end loop;
end
$clear_platform_grants$;`;

function insertBeforeAcls(dump: string, statement: string) {
  const acl = dump.match(/^--\n-- Name: [^\n]*; Type: ACL;/m);
  if (acl?.index === undefined) return `${dump}\n\n${statement}`;
  return `${dump.slice(0, acl.index)}${statement}\n\n${dump.slice(acl.index)}`;
}

function schemaSection() {
  const dump = inDatabase("pg_dump", [
    "--schema-only",
    "--no-owner",
    "--schema=public",
    "--schema=internal",
  ]);
  return insertBeforeAcls(dropDefaultPrivileges(cleanDump(dump)).trim(), clearPlatformGrants);
}

// Supabase owns these tables and already enables row-level security on them;
// the snapshot's managed_rls rows check that state.
function managedSection() {
  const schemas = managedSchemas.map((name) => `'${name}'`).join(", ");
  const statements = [
    ...query(`
      select format('create policy %I on %s as %s for %s to %s%s%s;',
        p.polname, p.polrelid::regclass,
        case when p.polpermissive then 'permissive' else 'restrictive' end,
        case p.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update'
          when 'd' then 'delete' else 'all' end,
        (select string_agg(case when r = 0 then 'public' else quote_ident(pg_get_userbyid(r)) end, ', ' order by 1)
           from unnest(p.polroles) r),
        ' using (' || pg_get_expr(p.polqual, p.polrelid) || ')',
        ' with check (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')')
      from pg_policy p
      join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in (${schemas})
      order by c.oid::regclass::text, p.polname`),
    ...query(`
      select pg_get_triggerdef(t.oid) || ';' ||
        case t.tgenabled when 'O' then ''
          else format(E'\\nalter table %s %s trigger %I;', t.tgrelid::regclass,
            case t.tgenabled when 'D' then 'disable' when 'A' then 'enable always'
              else 'enable replica' end, t.tgname) end
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      join pg_proc f on f.oid = t.tgfoid
      where n.nspname in (${schemas}) and not t.tgisinternal
        and f.pronamespace in ('public'::regnamespace, 'internal'::regnamespace)
      order by c.oid::regclass::text, t.tgname`),
  ];
  return statements.join("\n\n");
}

function publicationSection() {
  return query(`
    select format('alter publication %I add table only %I.%I%s%s;', pubname, schemaname, tablename,
      case when attnames is not null and array_length(attnames, 1) <> (
        select count(*) from pg_attribute a
        where a.attrelid = format('%I.%I', schemaname, tablename)::regclass
          and a.attnum > 0 and not a.attisdropped and a.attgenerated = '')
      then ' (' || array_to_string(attnames, ', ') || ')' else '' end,
      ' where (' || rowfilter || ')')
    from pg_publication_tables
    where schemaname in ('public', 'internal')
    order by 1`).join("\n");
}

// Columns whose default draws random bytes hold per-database secrets (the
// factory scorer's backfill signing key). Copying the value from the local
// database would give every new database the same, published key, so rows of
// these tables are written without those columns and their defaults run.
const randomDefault = `pg_get_expr(d.adbin, d.adrelid) ~ 'gen_random_bytes\\('`;

function dataSection() {
  const tables = query(`
    select format('%I.%I', n.nspname, c.relname) || chr(9) || coalesce((
        select string_agg(quote_ident(a.attname), ',' order by a.attnum)
        from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = c.oid and not a.attisdropped and ${randomDefault}
      ), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p')
      and (n.nspname in ('public', 'internal') or (n.nspname = 'storage' and c.relname = 'buckets'))
      and (xpath('/row/n/text()', query_to_xml(format('select exists (select from %I.%I) as n',
        n.nspname, c.relname), false, true, '')))[1]::text = 'true'
    order by 1`).map((line) => {
    const [table = "", secret = ""] = line.split("\t");
    return { table, secret };
  });
  if (tables.length === 0) return "";
  const plain = tables.filter(({ secret }) => !secret).map(({ table }) => table);
  const dump =
    plain.length === 0
      ? ""
      : cleanDump(
          inDatabase("pg_dump", [
            "--data-only",
            "--column-inserts",
            "--no-owner",
            ...plain.map((table) => `--table=${table}`),
          ]),
        )
          .split("\n")
          .filter((line) => !/^(SET |SELECT pg_catalog\.set_config\('search_path')/.test(line))
          .join("\n")
          .trim();
  const withoutSecrets = tables
    .filter(({ secret }) => secret)
    .flatMap(({ table }) => {
      const columns = query(`
        select quote_ident(a.attname)
        from pg_attribute a
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = '${table}'::regclass and a.attnum > 0 and not a.attisdropped
          and a.attgenerated = '' and not coalesce(${randomDefault}, false)
        order by a.attnum`);
      const values = columns.map((column) => `quote_nullable(t.${column})`).join(", ");
      return query(`
        select format('INSERT INTO %s (%s) VALUES (%s);', '${table}', '${columns.join(", ")}',
          concat_ws(', ', ${values}))
        from ${table} t
        order by 1`);
    });
  return [dump, ...withoutSecrets].filter(Boolean).join("\n\n");
}

// pg_dump sets these for the whole session. Restore them so the seed and any
// later migration run with the defaults they would otherwise see.
const resetSettings = [
  "statement_timeout",
  "lock_timeout",
  "idle_in_transaction_session_timeout",
  "transaction_timeout",
  "client_encoding",
  "standard_conforming_strings",
  "search_path",
  "check_function_bodies",
  "xmloption",
  "client_min_messages",
  "row_security",
  "default_tablespace",
  "default_table_access_method",
];

function header(sourceCommit: string) {
  return `-- Wallie schema baseline.
--
-- Generated by \`pnpm db:squash\` (scripts/squash-migrations.ts) from the
-- migration chain at ${sourceCommit}, which it replaces; that chain's history
-- is in git. \`pnpm db:snapshot\` showed the two produce the same catalog,
-- apart from expressions Postgres re-prints after a restore.
-- Do not edit this file: add a new migration with \`pnpm db:migration:new\`.
--
-- Sections: platform preamble; pg_dump of the public and internal schemas;
-- Wallie's policies and triggers on Supabase-managed tables; realtime
-- publication members; reference rows; session settings reset.

-- ---------------------------------------------------------------------------
-- Platform preamble
-- ---------------------------------------------------------------------------

create schema if not exists extensions;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;

drop extension if exists pg_graphql cascade;`;
}

function section(title: string, body: string) {
  if (!body) return "";
  return `-- ---------------------------------------------------------------------------
-- ${title}
-- ---------------------------------------------------------------------------

${body}`;
}

const sourceCommit = process.argv[2];
if (!sourceCommit) throw new Error("Usage: pnpm db:squash <source commit>");

const parts = [
  header(sourceCommit),
  section("public and internal schemas (pg_dump --schema-only)", schemaSection()),
  section("Policies and triggers on Supabase-managed tables", managedSection()),
  section("Realtime publication members", publicationSection()),
  section("Reference rows (pg_dump --data-only)", dataSection()),
  section("Session settings", resetSettings.map((name) => `reset ${name};`).join("\n")),
].filter(Boolean);

writeFileSync(initPath, `${parts.join("\n\n")}\n`);
console.log(`Wrote ${initPath}.`);
