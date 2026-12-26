import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import * as authCaptchaEnv from "@/env/auth-captcha";
import * as buildEnv from "@/env/build";
import * as clientEnv from "@/env/client";
import * as cloudflareEnv from "@/env/cloudflare";
import * as deployEnv from "@/env/deploy";
import * as serverEnv from "@/env/server";
import * as workerEnv from "@/env/worker";

const envModules = {
  authCaptchaEnv,
  buildEnv,
  clientEnv,
  cloudflareEnv,
  deployEnv,
  serverEnv,
  workerEnv,
};
const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]+$/;

function objectShape(value: unknown): z.ZodRawShape | undefined {
  let current = value;
  while (current instanceof z.ZodEffects) current = current.innerType();
  return current instanceof z.ZodObject ? (current.shape as z.ZodRawShape) : undefined;
}

function schemaEnvKeys(): string[] {
  const keys = new Set<string>();
  for (const exports of Object.values(envModules)) {
    for (const value of Object.values(exports)) {
      for (const key of Object.keys(objectShape(value) ?? {})) {
        if (ENV_KEY_PATTERN.test(key)) keys.add(key);
      }
    }
  }
  return [...keys].sort();
}

function envExampleKeys(): Set<string> {
  const text = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  // Commented assignments document optional variables.
  return new Set(
    [...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1] as string),
  );
}

describe(".env.example", () => {
  it("documents every variable that a src/env schema validates", () => {
    const keys = schemaEnvKeys();
    expect(keys.length).toBeGreaterThan(20);
    const documented = envExampleKeys();
    expect(keys.filter((key) => !documented.has(key))).toEqual([]);
  });
});
