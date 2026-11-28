import { describe, expect, it } from "vitest";
import { parseAgyStreamJson, isAgySessionUnrecoverableError, isAgyQuotaError } from "./parse.js";
import { parseAgyStdoutLine } from "../ui/parse-stdout.js";
import { buildAgyLocalConfig } from "../ui/build-config.js";
import { sessionCodec } from "./index.js";

const SAMPLE_STDOUT = [
  JSON.stringify({
    event: "init",
    conversation_id: "eb633d9a-72cc-4706-a296-ff1c25c6e362",
    init: { model: "gemini-3.8-flash-low", cwd: "/tmp/work", permission_mode: "always-proceed" },
  }),
  JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: "eb633d9a-72cc-4706-a296-ff1c25c6e362",
      step_index: 2,
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { name: "run_command", parameters: { CommandLine: "echo hello" } },
    },
  }),
  JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: "eb633d9a-72cc-4706-a296-ff1c25c6e362",
      step_index: 2,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: { name: "run_command", parameters: { CommandLine: "echo hello" }, output: "hello\n" },
    },
  }),
  JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: "eb633d9a-72cc-4706-a296-ff1c25c6e362",
      step_index: 3,
      state: "DONE",
      step_type: "agent_response",
      text_delta: "DONE\n",
    },
  }),
  JSON.stringify({
    event: "result",
    result: {
      conversation_id: "eb633d9a-72cc-4706-a296-ff1c25c6e362",
      status: "SUCCESS",
      response: "DONE\n",
      usage: { input_tokens: 17268, output_tokens: 37, thinking_tokens: 0, cache_read_tokens: 13045, total_tokens: 17305 },
    },
  }),
].join("\n");

describe("agy_local parseAgyStreamJson", () => {
  it("extracts sessionId, model, tool calls/results, usage, and summary", () => {
    const parsed = parseAgyStreamJson(SAMPLE_STDOUT);
    expect(parsed.sessionId).toBe("eb633d9a-72cc-4706-a296-ff1c25c6e362");
    expect(parsed.model).toBe("gemini-3.8-flash-low");
    expect(parsed.summary).toBe("DONE");
    expect(parsed.toolCalls).toEqual([
      { id: "step-2", name: "run_command", arguments: { CommandLine: "echo hello" } },
    ]);
    expect(parsed.toolResults).toEqual([
      { toolCallId: "step-2", name: "run_command", content: "hello\n", isError: false },
    ]);
    expect(parsed.hasUsage).toBe(true);
    expect(parsed.usage).toEqual({
      inputTokens: 17268,
      outputTokens: 37,
      cachedInputTokens: 13045,
      thinkingTokens: 0,
    });
    expect(parsed.errorMessage).toBeNull();
  });

  it("extracts error status from result event", () => {
    const stdout = JSON.stringify({
      event: "result",
      result: { conversation_id: "", status: "ERROR", response: "", error: "invalid model selection" },
    });
    const parsed = parseAgyStreamJson(stdout);
    expect(parsed.errorMessage).toBe("invalid model selection");
  });

  it("detects unrecoverable conversation and quota errors", () => {
    expect(isAgySessionUnrecoverableError("", 'warning: conversation "abc" not found')).toBe(true);
    expect(isAgyQuotaError("", "429 Too Many Requests: quota exceeded")).toBe(true);
  });
});

describe("agy_local UI transcript and config builder", () => {
  it("parses stream-json lines into TranscriptEntry items", () => {
    const lines = SAMPLE_STDOUT.split("\n");
    const ts = "2026-11-28T00:00:00Z";
    expect(parseAgyStdoutLine(lines[0]!, ts)).toEqual([
      { kind: "init", ts, model: "gemini-3.8-flash-low", sessionId: "eb633d9a-72cc-4706-a296-ff1c25c6e362" },
    ]);
    expect(parseAgyStdoutLine(lines[1]!, ts)).toEqual([
      { kind: "tool_call", ts, name: "run_command", input: { CommandLine: "echo hello" }, toolUseId: "step-2" },
    ]);
    expect(parseAgyStdoutLine(lines[2]!, ts)).toEqual([
      { kind: "tool_result", ts, toolUseId: "step-2", toolName: "run_command", content: "hello\n", isError: false },
    ]);
    expect(parseAgyStdoutLine(lines[4]!, ts)).toEqual([
      {
        kind: "result",
        ts,
        text: "DONE",
        inputTokens: 17268,
        outputTokens: 37,
        cachedTokens: 13045,
        costUsd: 0,
        subtype: "success",
        isError: false,
        errors: [],
      },
    ]);
  });

  it("builds adapterConfig and round-trips sessionCodec", () => {
    const config = buildAgyLocalConfig({
      adapterType: "agy_local",
      cwd: "/tmp/repo",
      instructionsFilePath: "/tmp/AGENTS.md",
      promptTemplate: "",
      model: "gemini-4-hydrogen-high",
      thinkingEffort: "high",
      chrome: false,
      dangerouslySkipPermissions: true,
      search: false,
      fastMode: false,
      dangerouslyBypassSandbox: false,
      command: "",
      args: "",
      extraArgs: "--sandbox",
      envVars: "",
      envBindings: {},
      url: "",
      bootstrapPrompt: "",
      maxTurnsPerRun: 1000,
      heartbeatEnabled: false,
      intervalSec: 300,
    });
    expect(config).toMatchObject({
      cwd: "/tmp/repo",
      instructionsFilePath: "/tmp/AGENTS.md",
      model: "gemini-4-hydrogen-high",
      effort: "high",
      dangerouslySkipPermissions: true,
      extraArgs: ["--sandbox"],
    });

    const serialized = sessionCodec.serialize({ sessionId: "conv-1", cwd: "/tmp/repo" });
    expect(serialized).toEqual({ sessionId: "conv-1", cwd: "/tmp/repo" });
    expect(sessionCodec.deserialize(serialized)).toEqual({ sessionId: "conv-1", cwd: "/tmp/repo" });
    expect(sessionCodec.getDisplayId?.(serialized ?? null)).toBe("conv-1");
  });
});
