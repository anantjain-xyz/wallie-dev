import { readFileSync, readdirSync } from "node:fs";
import { Client } from "pg";

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("begin");
    if (process.argv[2] === "init") {
      await db.query(`
 CREATE ROLE anon;
 CREATE ROLE authenticated;
 CREATE ROLE service_role BYPASSRLS;
 CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '${process.env.REST_PASSWORD}';
 GRANT anon,authenticated,service_role TO authenticator;
 CREATE ROLE dashboard_user;
 CREATE ROLE supabase_admin;
 CREATE ROLE supabase_storage_admin LOGIN;
 CREATE SCHEMA storage AUTHORIZATION supabase_storage_admin;
 CREATE SCHEMA auth;
 CREATE SCHEMA extensions;
 CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
 CREATE SCHEMA realtime;
 CREATE SCHEMA _realtime;
 CREATE PUBLICATION supabase_realtime;
 GRANT USAGE ON SCHEMA public,auth,extensions,storage,realtime TO anon,authenticated,service_role;
 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
 ALTER DATABASE postgres SET search_path TO public,extensions;
 CREATE SCHEMA wallie_native;
 CREATE TABLE wallie_native.applied (file text primary key);
 `);
    } else {
      await db.query(`
 GRANT ALL ON ALL TABLES IN SCHEMA storage TO service_role;
 GRANT ALL ON ALL SEQUENCES IN SCHEMA storage TO service_role;
 GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects,storage.buckets TO anon,authenticated;
 `);
      const applied = new Set(
        (await db.query("select file from wallie_native.applied")).rows.map((r) => r.file),
      );
      const files = readdirSync("supabase/migrations")
        .filter((f) => f.endsWith(".sql"))
        .sort()
        .map((f) => "supabase/migrations/" + f);
      const missing = [...applied].find(
        (file) => file !== "supabase/seed.sql" && !files.includes(file),
      );
      if (missing) {
        throw Error(
          `Native database includes ${missing}, which is absent from this checkout. Use the matching branch or move .wallie/native aside and rerun setup for a fresh database.`,
        );
      }
      for (const file of [...files, "supabase/seed.sql"]) {
        if (applied.has(file)) continue;
        console.log("Applying", file);
        await db.query(readFileSync(file, "utf8"));
        await db.query("insert into wallie_native.applied values ($1)", [file]);
      }
    }
    await db.query("commit");
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
