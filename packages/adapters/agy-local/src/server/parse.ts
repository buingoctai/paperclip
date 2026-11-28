import { asBoolean, asNumber, asString, parseJson, parseObject } from "@paperclipai/adapter-utils/server-utils";

export interface ParsedAgyToolCall {
  id: string | null;
  name: string;
  arguments: unknown;
}

export interface ParsedAgyToolResult {
  toolCallId: string | null;
  name: string;
  content: string;
  isError: boolean;
}

export interface AgyUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  thinkingTokens: number;
}

export interface ParsedAgyStreamJson {
  sessionId: string | null;
  model: string | null;
  summary: string;
  toolCalls: ParsedAgyToolCall[];
  toolResults: ParsedAgyToolResult[];
  usage: AgyUsageTotals;
  hasUsage: boolean;
  errorMessage: string | null;
}

function readUsage(raw: unknown): { totals: AgyUsageTotals; present: boolean } {
  const rec = parseObject(raw);
  const inputTokens = asNumber(rec.input_tokens, -1);
  const outputTokens = asNumber(rec.output_tokens, -1);
  const cachedInputTokens = asNumber(rec.cache_read_tokens, 0);
  const thinkingTokens = asNumber(rec.thinking_tokens, 0);
  if (inputTokens < 0 && outputTokens < 0) {
    return {
      totals: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, thinkingTokens: 0 },
      present: false,
    };
  }
  return {
    totals: {
      inputTokens: Math.max(0, inputTokens),
      outputTokens: Math.max(0, outputTokens),
      cachedInputTokens: Math.max(0, cachedInputTokens),
      thinkingTokens: Math.max(0, thinkingTokens),
    },
    present: true,
  };
}

function stringifyOutput(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Parse `agy -p ... --output-format stream-json` NDJSON stdout.
 *
 * Verified event shapes (agy 1.5.18):
 * - {"event":"init","conversation_id":"...","init":{"model":"...","cwd":"...","tools":[...],"permission_mode":"..."}}
 * - {"event":"step_update","step_update":{"conversation_id":"...","step_index":N,"state":"ACTIVE"|"DONE","step_type":"user_input"|"agent_response"|"tool", ...}}
 * - {"event":"result","result":{"conversation_id":"...","status":"SUCCESS"|"ERROR","response":"...","error":"...","usage":{...}}}
 */
export function parseAgyStreamJson(stdout: string): ParsedAgyStreamJson {
  let sessionId: string | null = null;
  let model: string | null = null;
  let resultResponse = "";
  let errorMessage: string | null = null;
  let usage: AgyUsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    thinkingTokens: 0,
  };
  let hasUsage = false;

  const responseByStep = new Map<number, string>();
  const toolCalls: ParsedAgyToolCall[] = [];
  const toolResults: ParsedAgyToolResult[] = [];
  const seenToolCalls = new Set<number>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("error:")) {
      const msg = line.slice("error:".length).trim();
      if (msg) errorMessage = msg;
      continue;
    }

    const parsed = parseJson(line);
    if (!parsed) continue;

    const eventName = asString(parsed.event, "").trim().toLowerCase();

    if (eventName === "init") {
      const convId = asString(parsed.conversation_id, "").trim();
      if (convId) sessionId = convId;
      const initObj = parseObject(parsed.init);
      const initModel = asString(initObj.model, "").trim();
      if (initModel) model = initModel;
      continue;
    }

    if (eventName === "step_update") {
      const step = parseObject(parsed.step_update);
      const convId = asString(step.conversation_id, "").trim();
      if (convId) sessionId = convId;

      const stepType = asString(step.step_type, "").trim().toLowerCase();
      const stepIndex = asNumber(step.step_index, -1);
      const state = asString(step.state, "").trim().toUpperCase();

      if (stepType === "agent_response") {
        const delta = asString(step.text_delta, "");
        if (delta && stepIndex >= 0) {
          responseByStep.set(stepIndex, `${responseByStep.get(stepIndex) ?? ""}${delta}`);
        }
        continue;
      }

      if (stepType === "tool") {
        const toolInfo = parseObject(step.tool_info);
        const toolName = asString(step.tool_name, asString(toolInfo.name, "tool")).trim() || "tool";
        const callId = stepIndex >= 0 ? `step-${stepIndex}` : null;
        if (stepIndex >= 0 && !seenToolCalls.has(stepIndex)) {
          seenToolCalls.add(stepIndex);
          toolCalls.push({
            id: callId,
            name: toolName,
            arguments: toolInfo.parameters ?? {},
          });
        } else if (stepIndex < 0 && state === "ACTIVE") {
          toolCalls.push({
            id: callId,
            name: toolName,
            arguments: toolInfo.parameters ?? {},
          });
        }
        if (state === "DONE" || state === "ERROR") {
          const toolErr = asString(toolInfo.error, "").trim();
          const outputText = toolErr || stringifyOutput(toolInfo.output);
          toolResults.push({
            toolCallId: callId,
            name: toolName,
            content: outputText,
            isError: state === "ERROR" || Boolean(toolErr) || asBoolean(toolInfo.is_error, false),
          });
        }
      }
      continue;
    }

    if (eventName === "result") {
      const result = parseObject(parsed.result);
      const convId = asString(result.conversation_id, "").trim();
      if (convId) sessionId = convId;
      const status = asString(result.status, "").trim().toUpperCase();
      const response = asString(result.response, "").trim();
      if (response) resultResponse = response;
      const err = asString(result.error, "").trim();
      if (err || status === "ERROR") {
        errorMessage = err || errorMessage || "Agy run failed";
      }
      const parsedUsage = readUsage(result.usage);
      if (parsedUsage.present) {
        usage = parsedUsage.totals;
        hasUsage = true;
      }
    }
  }

  let fallbackSummary = "";
  const sortedSteps = Array.from(responseByStep.entries()).sort((a, b) => a[0] - b[0]);
  for (let i = sortedSteps.length - 1; i >= 0; i -= 1) {
    const text = sortedSteps[i]?.[1]?.trim() ?? "";
    if (text) {
      fallbackSummary = text;
      break;
    }
  }

  return {
    sessionId,
    model,
    summary: resultResponse || fallbackSummary,
    toolCalls,
    toolResults,
    usage,
    hasUsage,
    errorMessage,
  };
}

export interface AgyRuntimeEvent {
  eventType: string;
  message?: string;
  payload?: Record<string, unknown>;
}

export function extractAgyRuntimeEvents(line: string): AgyRuntimeEvent[] {
  const parsed = parseJson(line);
  if (!parsed) return [];
  const eventName = asString(parsed.event, "").trim().toLowerCase();
  if (eventName !== "step_update") return [];

  const step = parseObject(parsed.step_update);
  const stepType = asString(step.step_type, "").trim().toLowerCase();
  const state = asString(step.state, "").trim().toUpperCase();

  if (stepType === "agent_response") {
    const delta = asString(step.text_delta, "").trim();
    if (delta) {
      return [{ eventType: "assistant", message: delta, payload: { content: delta } }];
    }
    return [];
  }

  if (stepType === "tool" && state === "ACTIVE") {
    const toolInfo = parseObject(step.tool_info);
    const toolName = asString(step.tool_name, asString(toolInfo.name, "")).trim();
    if (toolName) {
      return [{ eventType: "tool_call", payload: { toolName } }];
    }
  }

  return [];
}

function normalizedHaystack(stdout: string, stderr: string): string {
  return `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function isAgySessionUnrecoverableError(stdout: string, stderr: string): boolean {
  return /unknown\s+conversation|conversation(?:\s+.*)?\s+not\s+found|cannot\s+resume|failed\s+to\s+resume|invalid\s+conversation/i.test(
    normalizedHaystack(stdout, stderr),
  );
}

export function isAgyTransientNetworkError(stdout: string, stderr: string): boolean {
  return /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch\s+failed|socket\s+hang\s+up/i.test(
    normalizedHaystack(stdout, stderr),
  );
}

export function isAgyQuotaError(stdout: string, stderr: string): boolean {
  return /rate\s*limit|quota\s*exceeded|resource_exhausted|429|too\s+many\s+requests|usage\s+limit/i.test(
    normalizedHaystack(stdout, stderr),
  );
}

export function describeAgyFailure(input: {
  errorMessage?: string | null;
  stderr?: string;
}): string | null {
  const detail =
    (typeof input.errorMessage === "string" ? input.errorMessage.trim() : "") ||
    (input.stderr ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ||
    "";
  if (!detail) return null;
  const clean = detail.replace(/\s+/g, " ").trim();
  const max = 240;
  return `Agy run failed: ${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean}`;
}

const AGY_AUTH_REQUIRED_RE =
  /(?:\blogin\s+required\b|not\s+(?:logged\s+in|authenticated)|\b401\b|unauthorized|authentication\s+(?:required|failed)|invalid\s+api[_ ]?key|sign\s*in\s+required)/i;

export function detectAgyAuthRequired(input: {
  stdout: string;
  stderr: string;
}): { requiresAuth: boolean } {
  const requiresAuth = normalizedHaystack(input.stdout, input.stderr)
    .split(/\r?\n/)
    .some((line) => AGY_AUTH_REQUIRED_RE.test(line));
  return { requiresAuth };
}
