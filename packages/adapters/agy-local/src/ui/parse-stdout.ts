import type { TranscriptEntry } from "@paperclipai/adapter-utils";

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringifyUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Map one `agy -p ... --output-format stream-json` stdout line to UI transcript entries.
 */
export function parseAgyStdoutLine(line: string, ts: string): TranscriptEntry[] {
  const parsed = asRecord(safeJsonParse(line));
  if (!parsed) {
    return [{ kind: "stdout", ts, text: line }];
  }

  const eventName = asString(parsed.event).trim().toLowerCase();

  if (eventName === "init") {
    const initObj = asRecord(parsed.init);
    return [{
      kind: "init",
      ts,
      model: asString(initObj?.model, "agy"),
      sessionId: asString(parsed.conversation_id),
    }];
  }

  if (eventName === "step_update") {
    const step = asRecord(parsed.step_update);
    if (!step) return [];

    const stepType = asString(step.step_type).trim().toLowerCase();
    const state = asString(step.state).trim().toUpperCase();
    const stepIndex = asNumber(step.step_index, -1);

    if (stepType === "user_input") return [];

    if (stepType === "agent_response") {
      const entries: TranscriptEntry[] = [];
      const thinking = asString(step.thinking_delta) || asString(step.thinking);
      if (thinking) {
        entries.push({
          kind: "thinking",
          ts,
          text: thinking,
          delta: true,
          ...(stepIndex >= 0 ? { itemId: `step-${stepIndex}` } : {}),
        });
      }
      const delta = asString(step.text_delta);
      if (delta) {
        entries.push({
          kind: "assistant",
          ts,
          text: delta,
          delta: true,
          ...(stepIndex >= 0 ? { itemId: `step-${stepIndex}` } : {}),
        });
      }
      return entries;
    }

    if (stepType === "tool") {
      const toolInfo = asRecord(step.tool_info);
      const toolName = asString(step.tool_name, asString(toolInfo?.name, "tool")).trim() || "tool";
      const toolUseId = stepIndex >= 0 ? `step-${stepIndex}` : undefined;

      if (state === "ACTIVE") {
        return [{
          kind: "tool_call",
          ts,
          name: toolName,
          input: toolInfo?.parameters ?? {},
          ...(toolUseId ? { toolUseId } : {}),
        }];
      }

      if (state === "DONE" || state === "ERROR") {
        const err = asString(toolInfo?.error).trim();
        const content = err || stringifyUnknown(toolInfo?.output);
        return [{
          kind: "tool_result",
          ts,
          toolUseId: toolUseId ?? "tool_result",
          toolName,
          content,
          isError: state === "ERROR" || Boolean(err) || toolInfo?.is_error === true,
        }];
      }
    }

    return [];
  }

  if (eventName === "result") {
    const result = asRecord(parsed.result);
    if (!result) return [];
    const usage = asRecord(result.usage);
    const status = asString(result.status).trim().toUpperCase();
    const err = asString(result.error).trim();
    const isError = status === "ERROR" || Boolean(err);
    return [{
      kind: "result",
      ts,
      text: asString(result.response).trim(),
      inputTokens: asNumber(usage?.input_tokens, 0),
      outputTokens: asNumber(usage?.output_tokens, 0),
      cachedTokens: asNumber(usage?.cache_read_tokens, 0),
      costUsd: 0,
      subtype: status.toLowerCase() || "result",
      isError,
      errors: err ? [err] : [],
    }];
  }

  return [{ kind: "stdout", ts, text: line }];
}
