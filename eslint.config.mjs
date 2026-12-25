import { readFileSync } from "node:fs";

import { defineConfig, globalIgnores } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { frozenLintViolations } from "./eslint-rules/frozen-violations.mjs";
import wallieDisciplinePlugin from "./eslint-rules/wallie-discipline.mjs";
import wallieSupabasePlugin from "./eslint-rules/wallie-supabase.mjs";

const testFileIgnores = ["**/*.{test,spec}.{ts,tsx}", "**/*.test-d.ts"];

/**
 * Production code linted with type information: the orchestration core listed
 * in tsconfig.typed-lint.json. A type-aware pass over all of `src/lib` and
 * `src/app/api` roughly doubles lint time, so widen this list deliberately.
 */
const typedLintProject = JSON.parse(
  readFileSync(new URL("./tsconfig.typed-lint.json", import.meta.url), "utf8"),
);
const typedLintFiles = typedLintProject.include.map((pattern) =>
  pattern.replace(/\*$/, "*.{ts,tsx}"),
);

/** Directories where a dropped error must be explained (`catch {`). */
const bareCatchFiles = ["src/worker/**/*.ts", "src/lib/pipeline/**/*.ts", "cloudflare/**/*.ts"];

const arbitrarySmallTextPattern = /text-\[(?:9|10|11|12)(?:\.\d+)?px\]/;

const wallieTypographyPlugin = {
  rules: {
    "no-small-arbitrary-text": {
      create(context) {
        function checkText(node, value) {
          if (arbitrarySmallTextPattern.test(value)) {
            context.report({
              message:
                "Use a semantic typography role, text-xs, or type-annotation instead of an arbitrary 9–12px text size.",
              node,
            });
          }
        }

        return {
          Literal(node) {
            if (typeof node.value === "string") checkText(node, node.value);
          },
          TemplateElement(node) {
            checkText(node, node.value.raw);
          },
        };
      },
      meta: {
        docs: {
          description: "Discourage arbitrary text sizes below the essential-copy floor.",
        },
        schema: [],
        type: "suggestion",
      },
    },
  },
};

const JSX_FILE_PATTERN = /\.[cm]?[jt]sx$/;
const REACT_OR_HOOK_REFERENCE_PATTERN =
  /(?:["']react(?:-dom)?(?:\/[^"']*)?["']|(?<![.\w])use[A-Z]|createElement\b)/;

const reactCompilerHookRules = [
  "react-hooks/static-components",
  "react-hooks/use-memo",
  "react-hooks/component-hook-factories",
  "react-hooks/preserve-manual-memoization",
  "react-hooks/incompatible-library",
  "react-hooks/immutability",
  "react-hooks/globals",
  "react-hooks/refs",
  "react-hooks/set-state-in-effect",
  "react-hooks/error-boundaries",
  "react-hooks/purity",
  "react-hooks/set-state-in-render",
  "react-hooks/unsupported-syntax",
  "react-hooks/config",
  "react-hooks/gating",
];

/**
 * Non-JSX files (.ts/.js/.mjs/.cjs) cannot contain JSX. Skip React, jsx-a11y,
 * and React Compiler Babel passes when a non-JSX file has no React import,
 * `createElement`, or hook identifier (`useXxx`). All `.tsx`/`.jsx` files and
 * every `.ts` file that references React or hooks run every rule unchanged.
 */
function guardNonJsxPluginRules(plugin) {
  if (!plugin?.rules) return plugin;
  const wrappedRules = {};
  for (const [name, rule] of Object.entries(plugin.rules)) {
    wrappedRules[name] = {
      ...rule,
      create(context) {
        if (
          !JSX_FILE_PATTERN.test(context.filename) &&
          !REACT_OR_HOOK_REFERENCE_PATTERN.test(context.sourceCode.text)
        ) {
          return {};
        }
        return rule.create(context);
      },
    };
  }
  return { ...plugin, rules: wrappedRules };
}

const nextVitalsWithFastNonJsx = nextVitals.map((config) => {
  if (!config.plugins) return config;
  const nextPlugins = { ...config.plugins };
  let changed = false;
  for (const pluginName of ["react", "react-hooks", "jsx-a11y"]) {
    if (nextPlugins[pluginName]) {
      nextPlugins[pluginName] = guardNonJsxPluginRules(nextPlugins[pluginName]);
      changed = true;
    }
  }
  return changed ? { ...config, plugins: nextPlugins } : config;
});

const eslintConfig = defineConfig([
  ...nextVitalsWithFastNonJsx,
  ...nextTs,
  {
    // Test suites are never compiled by React Compiler; skip its Babel pass on
    // test/spec files while keeping rules-of-hooks and exhaustive-deps enabled.
    files: ["**/*.{test,spec}.{ts,tsx}"],
    rules: Object.fromEntries(reactCompilerHookRules.map((rule) => [rule, "off"])),
  },
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "wallie-supabase": wallieSupabasePlugin,
    },
    rules: {
      "wallie-supabase/no-unbound-client-methods": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "cloudflare/**/*.ts"],
    ignores: testFileIgnores,
    plugins: {
      "wallie-discipline": wallieDisciplinePlugin,
    },
    rules: {
      "preserve-caught-error": "error",
      "wallie-supabase/no-ignored-query-error": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "cloudflare/**/*.ts"],
    ignores: [...testFileIgnores, "src/env/**"],
    rules: {
      "wallie-discipline/no-direct-env-access": "error",
    },
  },
  {
    files: bareCatchFiles,
    ignores: testFileIgnores,
    rules: {
      "wallie-discipline/intentional-bare-catch": "error",
    },
  },
  {
    files: typedLintFiles,
    ignores: testFileIgnores,
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.typed-lint.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-deprecated": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/only-throw-error": "error",
      // Matches only-throw-error's defaults so `reject(signal.reason)` stays valid.
      "@typescript-eslint/prefer-promise-reject-errors": [
        "error",
        { allowThrowingAny: true, allowThrowingUnknown: true },
      ],
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  ...Object.entries(frozenLintViolations)
    .filter(([, files]) => files.length > 0)
    .map(([rule, files]) => ({ files, rules: { [rule]: "off" } })),
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: {
      "wallie-typography": wallieTypographyPlugin,
    },
    rules: {
      "wallie-typography/no-small-arbitrary-text": "error",
    },
  },
  {
    // Browser dialogs bypass the design system and block the page; use AlertDialog
    // (useDiscardChangesDialog for unsaved-changes guards).
    files: ["src/**/*.{ts,tsx}"],
    ignores: testFileIgnores,
    rules: {
      "no-restricted-globals": [
        "error",
        ...["alert", "confirm", "prompt"].map((name) => ({
          name,
          message: "Use AlertDialog or useDiscardChangesDialog instead of a browser dialog.",
        })),
      ],
      "no-restricted-properties": [
        "error",
        ...["alert", "confirm", "prompt"].map((property) => ({
          object: "window",
          property,
          message: "Use AlertDialog or useDiscardChangesDialog instead of a browser dialog.",
        })),
      ],
    },
  },
  {
    // A native title tooltip is mouse-only and unstyled (docs/design/accessibility-primitives.md).
    // Inputs keep it as the browser's pattern-mismatch hint; iframes need it as their name.
    files: ["src/**/*.tsx"],
    ignores: testFileIgnores,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "JSXOpeningElement[name.name=/^(?!input$|iframe$)[a-z]/] > JSXAttribute[name.name='title']",
          message:
            "Use Tooltip, ControlTooltip or CopyableValue instead of a native title attribute.",
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@radix-ui/*"],
              message: "Import Wallie wrappers from @/components/ui instead of Radix directly.",
            },
            {
              regex: "(^|/)components/shared/icons(?:/index)?$",
              message: "Import each icon from its direct module; do not use an all-icons barrel.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "(^|/)components/shared/icons(?:/index)?$",
              message: "Import each icon from its direct module; do not use an all-icons barrel.",
            },
          ],
        },
      ],
    },
  },
  eslintConfigPrettier,
  globalIgnores([
    ".next/**",
    ".wallie/**",
    ".wrangler/**",
    "out/**",
    "build/**",
    "packages/factory-client/dist/**",
    // The iOS shell: a generated Xcode project and files `cap sync` copies in.
    "mobile/ios/**",
    "coverage/**",
    // Gitignored output of the Vercel CLI, Playwright, its MCP server and pnpm.
    ".vercel/**",
    "test-results/**",
    ".playwright-mcp/**",
    ".pnpm-store/**",
    ".codex/**",
    // Claude Code agent worktrees (gitignored) hold other branches' checkouts.
    ".claude/worktrees/**",
    "test/eslint-fixtures/**",
    // Third-party source kept byte-identical to upstream; see its README.
    "src/components/liquid-glass/**",
    // Auto-generated pure TypeScript types verified by `pnpm db:types:check`.
    "src/lib/supabase/database.types.ts",
  ]),
]);

export default eslintConfig;
