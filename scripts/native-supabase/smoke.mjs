import { createClient } from "@supabase/supabase-js";
import { Client } from "../../.wallie/native/runtime/node_modules/pg/esm/index.mjs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const url = "http://127.0.0.1:54521";
const client = (key) =>
  createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = client(process.env.SUPABASE_SECRET_KEY);
const user = client(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

async function ok(request) {
  const { data, error } = await request;
  if (error) throw error;
  return data;
}

async function storage() {
  const id = "native-" + crypto.randomUUID();
  const bucket = admin.storage.from(id);
  await ok(admin.storage.createBucket(id, { public: false }));
  try {
    await ok(bucket.upload("probe.txt", Buffer.from(id), { contentType: "text/plain" }));
    assert.equal(await (await ok(bucket.download("probe.txt"))).text(), id);
    assert.ok(
      (await user.storage.from(id).download("probe.txt")).error,
      "Anonymous download succeeded",
    );
  } finally {
    await ok(bucket.remove(["probe.txt"]));
    await ok(admin.storage.deleteBucket(id));
  }
}

async function realtime() {
  // An isolated probe keeps repeated checks from changing Wallie sessions.
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  const table = "probe_" + crypto.randomUUID().replaceAll("-", "");
  const channel = user.channel(table);
  await db.connect();
  try {
    await db.query(`create table public.${table} (id integer primary key);
    grant select on public.${table} to authenticated;
    alter publication supabase_realtime add table public.${table}`);
    let joined = false,
      received = false;
    channel
      .on("postgres_changes", { schema: "public", event: "INSERT", table }, (event) => {
        if (event.new.id > 0) received = true;
      })
      .subscribe((status) => {
        joined = status === "SUBSCRIBED";
      });
    // The replication slot can take a few seconds to start on a new cluster.
    for (let i = 1; i <= 40 && !received; i++) {
      if (joined) await db.query(`insert into public.${table} values ($1)`, [i]);
      await delay(500);
    }
    assert.ok(received, "Realtime did not deliver the Postgres insert");
  } finally {
    await user.removeChannel(channel);
    await db.query(`drop table if exists public.${table}`);
    await db.end();
  }
}

async function smoke() {
  await storage();
  const link = await ok(
    admin.auth.admin.generateLink({ type: "magiclink", email: "anant@example.com" }),
  );
  await ok(user.auth.verifyOtp({ type: "email", token_hash: link.properties.hashed_token }));
  await ok(user.from("sessions").select("id").limit(1));
  await realtime();
  await user.auth.signOut({ scope: "local" });
}
smoke()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
