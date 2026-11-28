import pc from "picocolors";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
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

export function printAgyStreamEvent(raw: string, debug: boolean): void {
  const line = raw.trim();
  if (!line) return;

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    console.log(line);
    return;
  }

  const eventName = asString(parsed.event).trim().toLowerCase();

  if (eventName === "init") {
    const initObj = asRecord(parsed.init);
    const model = asString(initObj?.model, "agy");
    const convId = asString(parsed.conversation_id);
    console.log(pc.blue(`Agy session: ${convId || "new"} (model: ${model})`));
    return;
  }

  if (eventName === "step_update") {
    const step = asRecord(parsed.step_update);
    if (!step) return;
    const stepType = asString(step.step_type).trim().toLowerCase();
    const state = asString(step.state).trim().toUpperCase();

    if (stepType === "agent_response") {
      const delta = asString(step.text_delta);
      if (delta) process.stdout.write(pc.green(delta));
      if (state === "DONE") process.stdout.write("\n");
      return;
    }

    if (stepType === "tool") {
      const toolInfo = asRecord(step.tool_info);
      const toolName = asString(step.tool_name, asString(toolInfo?.name, "tool"));
      if (state === "ACTIVE") {
        console.log(pc.yellow(`tool_call: ${toolName}`));
        if (debug && toolInfo?.parameters) {
          console.log(pc.gray(stringifyUnknown(toolInfo.parameters)));
        }
      } else if (state === "DONE" || state === "ERROR") {
        const err = asString(toolInfo?.error).trim();
        console.log(err ? pc.red(`tool_error (${toolName}): ${err}`) : pc.cyan(`tool_result: ${toolName}`));
        if (debug && !err && toolInfo?.output) {
          console.log(pc.gray(stringifyUnknown(toolInfo.output)));
        }
      }
      return;
    }
    return;
  }

  if (eventName === "result") {
    const result = asRecord(parsed.result);
    if (!result) return;
    const status = asString(result.status).trim().toUpperCase();
    const err = asString(result.error).trim();
    if (status === "ERROR" || err) {
      console.log(pc.red(`error: ${err || "Agy run failed"}`));
    } else {
      const usage = asRecord(result.usage);
      const total = typeof usage?.total_tokens === "number" ? usage.total_tokens : 0;
      console.log(pc.blue(`Agy done (tokens: ${total})`));
    }
    return;
  }

  if (debug) console.log(pc.gray(line));
}
