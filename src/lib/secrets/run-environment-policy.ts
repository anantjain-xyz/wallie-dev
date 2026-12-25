/**
 * Which workspace secrets Wallie passes to runs as environment variables.
 *
 * Workspace secrets are shared dev-environment variables: every run in the
 * workspace receives them, whoever started the session. A name on this list is
 * never passed, so a secret cannot replace or supply the variables that Wallie,
 * the sandbox, git, the shell, the network proxy or an agent CLI depend on.
 * The worker applies this policy again before it stages any value.
 */

/** Exact names Wallie never passes to runs. */
const RESERVED_NAMES = new Set([
  // Wallie's own integration key; the worker uses it, runs never do.
  "LINEAR_API_KEY",
  // Process, shell and loader behavior.
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PWD",
  "OLDPWD",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TERM",
  "HOSTNAME",
  "IFS",
  "PS1",
  "PS2",
  "PS4",
  "ENV",
  "BASH_ENV",
  "SHELLOPTS",
  "BASHOPTS",
  "CDPATH",
  "GLOBIGNORE",
  "PROMPT_COMMAND",
  "HISTFILE",
  "MAIL",
  "CI",
  // Names bash sets itself in every shell, so a saved value could never reach a command.
  "_",
  "BASH",
  "BASHPID",
  "BASH_ALIASES",
  "BASH_ARGC",
  "BASH_ARGV",
  "BASH_ARGV0",
  "BASH_CMDS",
  "BASH_COMMAND",
  "BASH_EXECUTION_STRING",
  "BASH_LINENO",
  "BASH_LOADABLES_PATH",
  "BASH_MONOSECONDS",
  "BASH_SOURCE",
  "BASH_SUBSHELL",
  "BASH_TRAPSIG",
  "BASH_VERSINFO",
  "BASH_VERSION",
  "COMP_WORDBREAKS",
  "DIRSTACK",
  "EPOCHREALTIME",
  "EPOCHSECONDS",
  "EUID",
  "FUNCNAME",
  "GROUPS",
  "HISTCMD",
  "HOSTTYPE",
  "LINENO",
  "MACHTYPE",
  "OPTERR",
  "OPTIND",
  "OSTYPE",
  "PIPESTATUS",
  "PPID",
  "RANDOM",
  "SECONDS",
  "SHLVL",
  "SRANDOM",
  "UID",
  // Runtime injection points that could rewrite Wallie's own helper processes.
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "PERL5OPT",
  "PERL5LIB",
  "RUBYOPT",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  // TLS trust and network proxy.
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "FTP_PROXY",
]);

/** Name prefixes Wallie never passes to runs. */
const RESERVED_PREFIXES = [
  "WALLIE_",
  // Dynamic loader.
  "LD_",
  "DYLD_",
  "BASH_FUNC_",
  // Git, GitHub and SSH: the checkout token and commit identity belong to Wallie.
  "GIT_",
  "GH_",
  "GITHUB_",
  "SSH_",
  // Agent CLI homes, configuration and credentials.
  "XDG_",
  "CODEX_",
  "CLAUDE_",
  "OPENCODE_",
  "CURSOR_",
  "PI_",
  // Model-provider credentials an agent CLI may read from its environment.
  "ANTHROPIC_",
  "OPENAI_",
  "AZURE_OPENAI_",
  "OPENROUTER_",
  "GEMINI_",
  "GOOGLE_GENERATIVE_AI_",
  "GROQ_",
  "MISTRAL_",
  "DEEPSEEK_",
  "XAI_",
  "TOGETHER_",
  "FIREWORKS_",
  "CEREBRAS_",
  "PERPLEXITY_",
  "COHERE_",
  // Package manager configuration that could redirect Wallie's CLI installs.
  "NPM_CONFIG_",
  "COREPACK_",
];

const RUN_ENVIRONMENT_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** True when a workspace secret with this name is passed to runs. */
export function isRunEnvironmentName(name: string): boolean {
  if (!RUN_ENVIRONMENT_NAME.test(name) || RESERVED_NAMES.has(name)) return false;
  return !RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix));
}
