import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { parseEnv } from "node:util";

const status = JSON.parse(readFileSync(0, "utf8"));
const db = new URL(status.DB_URL);
if (
  status.API_URL !== "http://127.0.0.1:54321" ||
  db.host !== "127.0.0.1:54322" ||
  db.protocol !== "postgresql:"
)
  throw Error("Expected the local Wallie Supabase stack.");
const expected = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY || status.ANON_KEY,
  SUPABASE_SECRET_KEY: status.SECRET_KEY || status.SERVICE_ROLE_KEY,
  WALLIE_DEPLOY_ENV: "development",
  WALLIE_SANDBOX_IMPL: "fake",
};
for (const [name, value] of Object.entries(expected)) {
  if (!value || !/^[\w.:/-]+$/.test(value)) throw Error("Missing or invalid " + name);
  if (process.env[name] !== undefined && process.env[name] !== value)
    throw Error("Unset conflicting " + name);
}
const path = ".env.local";
const info = lstatSync(path, { throwIfNoEntry: false });
if (info && !info.isFile()) throw Error("Refusing a linked or special .env.local");
const previous = info && parseEnv(readFileSync(path, "utf8"));
if (previous) {
  if (
    Object.entries(expected).some(([name, value]) => previous[name] !== value) ||
    !/^[a-f0-9]{64}$/i.test(previous.WALLIE_ENCRYPTION_KEY ?? "")
  )
    throw Error(
      "Existing .env.local differs from the local development configuration. Preserved it unchanged.",
    );
}
if (
  process.env.WALLIE_ENCRYPTION_KEY &&
  process.env.WALLIE_ENCRYPTION_KEY !== previous?.WALLIE_ENCRYPTION_KEY
)
  throw Error("Unset conflicting WALLIE_ENCRYPTION_KEY");
if (!previous) {
  const values = { ...expected, WALLIE_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  writeFileSync(
    path,
    Object.entries(values)
      .map(([name, value]) => name + "=" + value + "\n")
      .join(""),
    { flag: "wx", mode: 0o600 },
  );
}
console.log("Local Supabase configuration verified.");
