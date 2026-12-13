import { createHmac, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const secret = (bytes = 32) => randomBytes(bytes).toString("hex");
const jwt = secret();
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function key(role) {
  const data =
    encode({ alg: "HS256", typ: "JWT" }) +
    "." +
    encode({ role, iss: "supabase", exp: Math.floor(Date.now() / 1000) + 315360000 });
  return data + "." + createHmac("sha256", jwt).update(data).digest("base64url");
}
const state = ".wallie/native";
const app = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54521",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key("anon"),
  SUPABASE_SECRET_KEY: key("service_role"),
  WALLIE_ENCRYPTION_KEY: secret(),
  WALLIE_SANDBOX_IMPL: "fake",
};
const env = (values) =>
  Object.entries(values)
    .map(([k, v]) => "export " + k + "=" + v + "\n")
    .join("");
writeFileSync(state + "/app.env", env(app), { flag: "wx", mode: 0o600 });
writeFileSync(
  state + "/private.env",
  env({
    GOTRUE_JWT_SECRET: jwt,
    DB_PASSWORD: secret(),
    REST_PASSWORD: secret(),
    SECRET_KEY_BASE: secret(48),
    DB_ENC_KEY: secret(8),
    RELEASE_COOKIE: secret(24),
  }),
  { flag: "wx", mode: 0o600 },
);
