-- Read-only catalog snapshot of a Wallie database, one row per object:
-- (kind, identity, definition). Run by scripts/db-schema-snapshot.ts.
--
-- Two databases with the same snapshot have the same Wallie schema, grants,
-- policies, triggers, publication members and reference data. It proved the
-- 2026-12 migration squash: the squashed init and the migration chain it
-- replaced produce identical snapshots.
--
-- Scope: everything in user schemas (public, internal, and any other schema
-- that is not a Postgres or Supabase-managed one); in Supabase-managed schemas
-- (auth, storage, realtime, ...) only what Wallie adds there: policies (all
-- of them, so Supabase's own count too), triggers calling Wallie functions,
-- and the rows of storage.buckets. Table rows are
-- compared by count and md5, not by value, leaving out columns whose default
-- is random bytes (per-database secrets). A missing ACL is compared as the
-- default it stands for (acldefault), so "no grants recorded" and an explicit
-- owner-only grant list compare equal, and grant entries are sorted, since
-- their stored order depends on the order the grants were made.
--
-- It is a single SELECT with no DO blocks or temp objects, so it can run in a
-- read-only transaction against production.
with
  managed(nspname) as (
    values
      ('auth'), ('storage'), ('realtime'), ('_realtime'), ('extensions'), ('graphql'),
      ('graphql_public'), ('vault'), ('pgsodium'), ('pgsodium_masks'), ('net'),
      ('supabase_functions'), ('pgbouncer'), ('cron'), ('_analytics'), ('pgmq'),
      ('supabase_migrations'), ('_supavisor')
  ),
  user_ns as (
    select n.oid, n.nspname
    from pg_namespace n
    where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
      and n.nspname not like 'pg\_temp\_%'
      and n.nspname not like 'pg\_toast\_temp\_%'
      and n.nspname not in (select nspname from managed)
  ),
  -- Objects that belong to an extension are the extension's, not ours.
  ext_member as (
    select d.classid, d.objid
    from pg_depend d
    where d.deptype = 'e'
  ),
  rels as (
    select c.oid, n.nspname, c.relname, c.relkind,
      format('%I.%I', n.nspname, c.relname) as ident
    from pg_class c
    join user_ns n on n.oid = c.relnamespace
    where not exists (
      select 1 from ext_member e where e.classid = 'pg_class'::regclass and e.objid = c.oid
    )
  ),
  any_tables as (
    select c.oid, n.nspname, c.relname, format('%I.%I', n.nspname, c.relname) as ident
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm', 'f')
      and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
  ),
  funcs as (
    select p.oid, p.prokind, n.nspname,
      format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as ident
    from pg_proc p
    join user_ns n on n.oid = p.pronamespace
    where not exists (
      select 1 from ext_member e where e.classid = 'pg_proc'::regclass and e.objid = p.oid
    )
  ),
  snapshot(kind, identity, definition) as (
    -- Schemas
    select 'schema', n.nspname::text,
      concat_ws(' | ', 'owner=' || pg_get_userbyid(s.nspowner),
        'acl=' || (select string_agg(x::text, ',' order by x::text)
          from unnest(coalesce(s.nspacl, acldefault('n', s.nspowner))) x),
        'comment=' || obj_description(s.oid, 'pg_namespace'))
    from user_ns n join pg_namespace s on s.oid = n.oid

    -- Extensions (by name, schema and version)
    union all
    select 'extension', x.extname, x.extnamespace::regnamespace::text || ' ' || x.extversion
    from pg_extension x

    -- Relations
    union all
    select 'relation', r.ident,
      concat_ws(' | ', 'kind=' || c.relkind::text, 'owner=' || pg_get_userbyid(c.relowner),
        'acl=' || (select string_agg(x::text, ',' order by x::text) from unnest(coalesce(c.relacl,
          acldefault(case when c.relkind = 'S' then 's' else 'r' end::"char", c.relowner))) x),
        'rls=' || c.relrowsecurity, 'force_rls=' || c.relforcerowsecurity,
        'persistence=' || c.relpersistence::text, 'replident=' || c.relreplident::text,
        'options=' || c.reloptions::text, 'comment=' || obj_description(c.oid, 'pg_class'),
        'partition=' || pg_get_expr(c.relpartbound, c.oid),
        'partkey=' || case when c.relkind = 'p' then pg_get_partkeydef(c.oid) end,
        'view=' || case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid) end)
    from rels r join pg_class c on c.oid = r.oid
    where r.relkind in ('r', 'p', 'v', 'm', 'f', 'S', 'c')

    -- Sequence parameters
    union all
    select 'sequence', r.ident,
      concat_ws(' ', format_type(s.seqtypid, null), s.seqstart, s.seqincrement, s.seqmax,
        s.seqmin, s.seqcache, s.seqcycle)
    from rels r join pg_sequence s on s.seqrelid = r.oid

    -- Columns, numbered among live columns so column order is compared
    union all
    select 'column', r.ident || '.' || quote_ident(a.attname),
      concat_ws(' | ',
        'pos=' || row_number() over (partition by a.attrelid order by a.attnum),
        'type=' || format_type(a.atttypid, a.atttypmod), 'notnull=' || a.attnotnull,
        'default=' || pg_get_expr(ad.adbin, ad.adrelid), 'generated=' || nullif(a.attgenerated::text, ''),
        'identity=' || nullif(a.attidentity::text, ''),
        'collation=' || case when a.attcollation <> t.typcollation then a.attcollation::regcollation::text end,
        'acl=' || (select string_agg(x::text, ',' order by x::text) from unnest(a.attacl) x), 'comment=' || col_description(a.attrelid, a.attnum))
    from rels r
    join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
    join pg_type t on t.oid = a.atttypid
    left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
    where r.relkind in ('r', 'p', 'v', 'm', 'f', 'c')

    -- Constraints on relations and domains
    union all
    select 'constraint',
      coalesce(r.ident, format_type(co.contypid, null)) || ' ' || quote_ident(co.conname),
      concat_ws(' | ', pg_get_constraintdef(co.oid), 'validated=' || co.convalidated,
        'deferrable=' || co.condeferrable, 'deferred=' || co.condeferred,
        'comment=' || obj_description(co.oid, 'pg_constraint'))
    from pg_constraint co
    left join rels r on r.oid = co.conrelid
    left join pg_type dt on dt.oid = co.contypid
    where r.oid is not null or dt.typnamespace in (select oid from user_ns)

    -- Indexes
    union all
    select 'index', r.ident,
      concat_ws(' | ', pg_get_indexdef(r.oid), 'comment=' || obj_description(r.oid, 'pg_class'),
        'clustered=' || i.indisclustered, 'replident=' || i.indisreplident)
    from rels r join pg_index i on i.indexrelid = r.oid

    -- Functions and procedures (definition includes body, config and SECURITY)
    union all
    select 'function', f.ident,
      concat_ws(' | ',
        case when f.prokind = 'a' then 'aggregate' else pg_get_functiondef(f.oid) end,
        'owner=' || pg_get_userbyid(p.proowner),
        'acl=' || (select string_agg(x::text, ',' order by x::text)
          from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) x),
        'comment=' || obj_description(p.oid, 'pg_proc'))
    from funcs f join pg_proc p on p.oid = f.oid

    -- Types: enums (labels in order), domains, ranges, base/composite ownership and grants
    union all
    select 'type', format('%I.%I', n.nspname, t.typname),
      concat_ws(' | ', 'kind=' || t.typtype::text, 'owner=' || pg_get_userbyid(t.typowner),
        'acl=' || (select string_agg(x::text, ',' order by x::text)
          from unnest(coalesce(t.typacl, acldefault('T', t.typowner))) x),
        'comment=' || obj_description(t.oid, 'pg_type'),
        'base=' || case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end,
        'notnull=' || case when t.typtype = 'd' then t.typnotnull::text end,
        'default=' || t.typdefault,
        'labels=' || (select string_agg(e.enumlabel, ',' order by e.enumsortorder)
                       from pg_enum e where e.enumtypid = t.oid),
        'range=' || (select format_type(rg.rngsubtype, null) from pg_range rg where rg.rngtypid = t.oid))
    from pg_type t
    join user_ns n on n.oid = t.typnamespace
    where t.typtype in ('e', 'd', 'r', 'm', 'b')
       or (t.typtype = 'c' and exists (select 1 from pg_class c where c.oid = t.typrelid and c.relkind = 'c'))

    -- Triggers on any table (Wallie adds some to managed schemas' tables)
    union all
    select 'trigger', a.ident || ' ' || quote_ident(tg.tgname),
      pg_get_triggerdef(tg.oid) || ' | enabled=' || tg.tgenabled::text
    from pg_trigger tg
    join any_tables a on a.oid = tg.tgrelid
    where not tg.tgisinternal
      and (a.nspname in (select nspname from user_ns)
           or tg.tgfoid in (select oid from funcs))

    -- Policies on any table (Wallie adds some to storage.objects)
    union all
    select 'policy', format('%I.%I %I', p.schemaname, p.tablename, p.policyname),
      concat_ws(' | ', p.permissive, p.roles::text, p.cmd, 'using=' || p.qual,
        'check=' || p.with_check)
    from pg_policies p

    -- RLS state of managed-schema tables Wallie writes policies for
    union all
    select 'managed_rls', a.ident,
      'rls=' || c.relrowsecurity || ' force_rls=' || c.relforcerowsecurity
    from any_tables a join pg_class c on c.oid = a.oid
    where a.nspname in ('storage', 'realtime', 'auth')
      and exists (select 1 from pg_policy pol where pol.polrelid = a.oid)

    -- Rules that are not view definitions
    union all
    select 'rule', format('%I.%I %I', ru.schemaname, ru.tablename, ru.rulename), ru.definition
    from pg_rules ru
    where ru.schemaname in (select nspname from user_ns)

    -- Publications and their members
    union all
    select 'publication', p.pubname,
      concat_ws(' ', 'all=' || p.puballtables, 'insert=' || p.pubinsert, 'update=' || p.pubupdate,
        'delete=' || p.pubdelete, 'truncate=' || p.pubtruncate, 'viaroot=' || p.pubviaroot)
    from pg_publication p
    union all
    select 'publication_table', pt.pubname || ' ' || format('%I.%I', pt.schemaname, pt.tablename),
      concat_ws(' | ', 'columns=' || pt.attnames::text, 'filter=' || pt.rowfilter)
    from pg_publication_tables pt

    -- Default privileges, role/database settings, role memberships
    union all
    select 'default_acl',
      concat_ws(' ', pg_get_userbyid(d.defaclrole), d.defaclnamespace::regnamespace::text,
        d.defaclobjtype::text),
      (select string_agg(x::text, ',' order by x::text) from unnest(d.defaclacl) x)
    from pg_default_acl d
    union all
    select 'role_setting',
      coalesce(pg_get_userbyid(s.setrole), '*') || ' ' || coalesce(db.datname, '*'),
      s.setconfig::text
    from pg_db_role_setting s
    left join pg_database db on db.oid = s.setdatabase
    union all
    select 'role', r.rolname,
      concat_ws(' ', 'login=' || r.rolcanlogin, 'bypassrls=' || r.rolbypassrls,
        'inherit=' || r.rolinherit, 'createrole=' || r.rolcreaterole)
    from pg_roles r
    where r.rolname not like 'pg\_%'
    union all
    select 'role_member', pg_get_userbyid(m.member) || ' in ' || pg_get_userbyid(m.roleid),
      'admin=' || m.admin_option
    from pg_auth_members m

    -- Event triggers and extended statistics
    union all
    select 'event_trigger', e.evtname,
      concat_ws(' ', e.evtevent, e.evtfoid::regproc::text, e.evtenabled::text, e.evttags::text)
    from pg_event_trigger e
    union all
    select 'statistics', format('%I.%I', n.nspname, s.stxname), pg_get_statisticsobjdef(s.oid)
    from pg_statistic_ext s join user_ns n on n.oid = s.stxnamespace

    -- Other object kinds in user schemas, by name
    union all
    select 'operator', format('%I.%s', n.nspname, o.oprname),
      format_type(o.oprleft, null) || ',' || format_type(o.oprright, null)
    from pg_operator o join user_ns n on n.oid = o.oprnamespace
    union all
    select 'collation', format('%I.%I', n.nspname, c.collname), c.collprovider::text
    from pg_collation c join user_ns n on n.oid = c.collnamespace
    union all
    select 'text_search', format('%I.%I', n.nspname, c.cfgname), ''
    from pg_ts_config c join user_ns n on n.oid = c.cfgnamespace

    -- Table rows: every user-schema table plus storage.buckets, by count and hash
    union all
    -- Columns whose default draws random bytes (per-database secrets such as
    -- signing keys) differ between any two databases, so they are left out.
    select 'rows', a.ident,
      (xpath('/row/h/text()', query_to_xml(format(
        'select count(*) || '' '' || md5(coalesce(string_agg(%1$s, chr(10) order by %1$s), '''')) as h from %2$s t',
        case when r.cols is null then 't::text'
          else format('(to_jsonb(t) - %L::text[])::text', r.cols) end,
        a.ident), false, true, '')))[1]::text
    from any_tables a
    join pg_class c on c.oid = a.oid
    left join lateral (
      select array_agg(att.attname::text order by att.attnum) as cols
      from pg_attribute att
      join pg_attrdef d on d.adrelid = att.attrelid and d.adnum = att.attnum
      where att.attrelid = a.oid and not att.attisdropped
        and pg_get_expr(d.adbin, d.adrelid) ~ 'gen_random_bytes\('
    ) r on true
    where c.relkind in ('r', 'p')
      and (a.nspname in (select nspname from user_ns) or a.ident = 'storage.buckets')
      and not exists (
        select 1 from ext_member e where e.classid = 'pg_class'::regclass and e.objid = a.oid
      )

    -- Sequence positions
    union all
    select 'sequence_value', r.ident,
      (xpath('/row/v/text()', query_to_xml(format(
        'select last_value || '' '' || is_called as v from %s', r.ident), false, true, '')))[1]::text
    from rels r
    where r.relkind = 'S'
  )
select kind, identity, coalesce(definition, '') as definition
from snapshot
order by kind, identity, definition;
