export const type = "agy_local";
export const label = "Agy CLI (local)";

export const DEFAULT_AGY_LOCAL_MODEL = "gemini-4-neon-medium";

// Mirrors `agy models` for a Google AI Pro account.
export const models = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
  { id: DEFAULT_AGY_LOCAL_MODEL, label: "Gemini 4 Neon (Medium)" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low)" },
  { id: "gemini-4-argon-high", label: "Gemini 4 Argon (High)" },
  { id: "gemini-4-argon-medium", label: "Gemini 4 Argon (Medium)" },
  { id: "gemini-4-argon-low", label: "Gemini 4 Argon (Low)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen (XHigh)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)" },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
  { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
  { id: "gemini-pro-orchestrator-argon", label: "Orchestrator (Argon)" },
  { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
  { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" },
  { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
  { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
  { id: "claude-sonnet-5-5-low", label: "Claude Sonnet 5.5 (Low)" },
  { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)" },
];

export const AGY_SUPPORTED_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AgyEffort = (typeof AGY_SUPPORTED_EFFORTS)[number];

export function resolveAgyEffort(effort: string): AgyEffort | null {
  const normalized = effort.trim().toLowerCase();
  if (!normalized) return null;
  return (AGY_SUPPORTED_EFFORTS as readonly string[]).includes(normalized)
    ? (normalized as AgyEffort)
    : null;
}

export const agentConfigurationDoc = `# agy_local agent configuration

Adapter: agy_local

Use when:
- You want Paperclip to run the Google Antigravity CLI (agy) locally on the host machine
- You want Agy sessions resumed across heartbeats via --conversation
- You want Paperclip skills mounted via --add-dir without modifying the agent workspace

Don't use when:
- You need webhook-style external invocation (use http or openclaw_gateway)
- You only need a one-shot script without an AI coding agent loop (use process)
- The agy CLI is not installed or signed in on the machine that runs Paperclip

Core fields:
- cwd (string, optional): default absolute working directory fallback for the agent process (created if missing when possible)
- instructionsFilePath (string, optional): absolute path to a markdown instructions file prepended to the run prompt. Sibling files in the same directory are made readable via --add-dir for local runs.
- promptTemplate (string, optional): run prompt template
- model (string, optional): Agy model id (e.g. gemini-4-neon-medium, claude-sonnet-5-5-medium). Defaults to ${DEFAULT_AGY_LOCAL_MODEL}.
- effort (string, optional): reasoning effort passed via --effort (low | medium | high | xhigh | max)
- dangerouslySkipPermissions (boolean, optional, default true): pass --dangerously-skip-permissions for unattended headless runs
- mode (string, optional): execution mode passed via --mode (accept-edits | auto | plan) when not using dangerouslySkipPermissions
- command (string, optional): defaults to "agy"
- extraArgs (string[], optional): additional CLI args
- env (object, optional): KEY=VALUE environment variables

Operational fields:
- timeoutSec (number, optional): run timeout in seconds
- graceSec (number, optional): SIGTERM grace period in seconds

Notes:
- Runs use \`agy --output-format stream-json -p <prompt>\` for non-interactive headless execution.
- Sessions resume with \`--conversation <conversation_id>\` when the stored session cwd matches the current cwd.
- Desired Paperclip skills are mounted in a temporary \`.agents/skills\` directory passed via \`--add-dir\`, leaving the agent workspace clean.
- Authentication uses the local \`agy\` CLI sign-in on the host.
`;
