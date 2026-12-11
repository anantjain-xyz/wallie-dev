/**
 * Repository discipline rules that need no type information.
 */

function staticMemberName(node) {
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "Literal") return String(node.property.value);
  return undefined;
}

function isProcessEnv(node) {
  return (
    node?.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    node.object.name === "process" &&
    staticMemberName(node) === "env"
  );
}

/** `process.env.NODE_ENV` is a build-time constant that bundlers inline. */
const BUILD_CONSTANT_ENV_KEYS = new Set(["NODE_ENV"]);

function createNoDirectEnvAccess(context) {
  return {
    MemberExpression(node) {
      if (!isProcessEnv(node)) return;
      const parent = node.parent;

      if (parent?.type === "MemberExpression" && parent.object === node) {
        const key = staticMemberName(parent);
        if (key !== undefined && BUILD_CONSTANT_ENV_KEYS.has(key)) return;
        context.report({ data: { key: key ?? "[dynamic]" }, messageId: "read", node: parent });
        return;
      }

      // Handing the whole environment to a validating parser or a child
      // process (`parseServerEnv(process.env)`, `spawn(cmd, { env: process.env })`)
      // does not read any key here.
      if (parent?.type === "CallExpression" && parent.arguments.includes(node)) return;
      if (parent?.type === "Property" && parent.value === node) return;
      if (parent?.type === "SpreadElement") return;
      if (parent?.type === "AssignmentPattern" && parent.right === node) return;
      // `input === process.env` checks identity without reading a key.
      if (
        parent?.type === "BinaryExpression" &&
        (parent.operator === "===" || parent.operator === "!==")
      ) {
        return;
      }

      context.report({ data: { key: "*" }, messageId: "read", node });
    },
  };
}

const INTENTIONAL_COMMENT_PATTERN = /^\s*intentional:\s*\S/;

function createIntentionalBareCatch(context) {
  const sourceCode = context.sourceCode;
  return {
    CatchClause(node) {
      if (node.param) return;
      const comments = [
        ...sourceCode.getCommentsInside(node.body),
        ...sourceCode.getCommentsBefore(node.body),
      ];
      if (comments.some((comment) => INTENTIONAL_COMMENT_PATTERN.test(comment.value))) return;
      context.report({ messageId: "unexplained", node });
    },
  };
}

const wallieDisciplinePlugin = {
  rules: {
    "intentional-bare-catch": {
      create: createIntentionalBareCatch,
      meta: {
        docs: {
          description:
            "Require a `// intentional: <reason>` comment on catch clauses that drop the error.",
        },
        messages: {
          unexplained:
            "This `catch {` discards the error. Bind it and handle or log it, or explain why dropping it is safe with an `// intentional: <reason>` comment in the block.",
        },
        schema: [],
        type: "suggestion",
      },
    },
    "no-direct-env-access": {
      create: createNoDirectEnvAccess,
      meta: {
        docs: {
          description: "Read environment variables only through the Zod schemas in src/env/.",
        },
        messages: {
          read: "Read `process.env.{{key}}` through a Zod-validated schema in `src/env/` (and list it in `.env.example`) instead of reading the raw environment here.",
        },
        schema: [],
        type: "problem",
      },
    },
  },
};

export default wallieDisciplinePlugin;
