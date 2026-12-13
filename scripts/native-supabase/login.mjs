// Local development only. Never use credentials from a hosted project.
import { createClient } from "@supabase/supabase-js";

const url = "http://127.0.0.1:54521";
if (process.env.NEXT_PUBLIC_SUPABASE_URL !== url || !process.env.SUPABASE_SECRET_KEY) {
  throw new Error("Source .wallie/native/app.env first");
}
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY);
const { data, error } = await admin.auth.admin.generateLink({
  type: "magiclink",
  email: "anant@example.com",
});
if (error) throw error;
const link = new URL("/auth/confirm", "http://localhost:3000");
link.searchParams.set("next", "/w/acme-corp");
link.searchParams.set("type", "email");
link.searchParams.set("token_hash", data.properties.hashed_token);
console.log(link.href);
