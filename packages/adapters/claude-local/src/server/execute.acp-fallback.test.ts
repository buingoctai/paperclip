import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  ensureAdapterExecutionTargetCommandResolvable,
  ensureAdapterExecutionTargetRuntimeCommandInstalled,
  executeClaudeAcp,
  resolveAdapterExecutionTargetCommandForLogs,
  runAdapterExecutionTargetProcess,
} = vi.hoisted(() => ({
  ensureAdapterExecutionTargetCommandResolvable: vi.fn(async () => undefined),
  ensureAdapterExecutionTargetRuntimeCommandInstalled: vi.fn(async () => undefined),
  executeClaudeAcp: vi.fn(async () => {
    throw new Error('Transform failed with 1 error: execute.ts:818:0: ERROR: Unexpected "<<"');
  }),
  resolveAdapterExecutionTargetCommandForLogs: vi.fn(async () => "claude"),
  runAdapterExecutionTargetProcess: vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    timedOut: false,
    stdout: [
      JSON.stringify({ type: "system", subtype: "init", session_id: "claude-session-1", model: "claude-sonnet" }),
      JSON.stringify({
        type: "assistant",
        session_id: "claude-session-1",
        message: { content: [{ type: "text", text: "hello" }] },
      }),
      JSON.stringify({
        type: "result",
        session_id: "claude-session-1",
        result: "hello",
        usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
      }),
    ].join("\n"),
    stderr: "",
    pid: 123,
    startedAt: new Date().toISOString(),
  })),
}));

vi.mock("./acp.js", () => ({
  createClaudeAcpExecutor: () => executeClaudeAcp,
  resolveClaudeExecutionEngineForRun: async (ctx: { config: Record<string, unknown> }) =>
    ctx.config.engine === "cli"
      ? { engine: "cli", explicit: true }
      : ctx.config.engine === "acp"
      ? { engine: "acp", explicit: true }
      : { engine: "acp", explicit: false },
}));

vi.mock("@paperclipai/adapter-utils/execution-target", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/execution-target")>(
    "@paperclipai/adapter-utils/execution-target",
  );
  return {
    ...actual,
    ensureAdapterExecutionTargetCommandResolvable,
    ensureAdapterExecutionTargetRuntimeCommandInstalled,
    resolveAdapterExecutionTargetCommandForLogs,
    runAdapterExecutionTargetProcess,
  };
});

import { execute } from "./execute.js";

function buildContext(config: Record<string, unknown> = {}) {
  return {
    runId: "run-1",
    agent: {
      id: "agent-1",
      companyId: "company-1",
      name: "Claude Coder",
      adapterType: "claude_local",
      adapterConfig: {},
    },
    runtime: {
      sessionId: null,
      sessionParams: null,
      sessionDisplayId: null,
      taskKey: null,
    },
    config: { model: "claude-opus-5", ...config },
    context: {},
    onLog: vi.fn(async () => {}),
  };
}

describe("claude_local ACP startup fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does not start CLI after default ACP fails", async () => {
    const ctx = buildContext();
    await expect(execute(ctx as never)).rejects.toThrow('Unexpected "<<"');
    expect(executeClaudeAcp).toHaveBeenCalledTimes(1);
    expect(runAdapterExecutionTargetProcess).not.toHaveBeenCalled();
  });

  it("trusts the Paperclip API URL when network access is allowlisted", async () => {
    const paperclipApiUrl = "http://127.0.0.1:4310";
    vi.stubEnv("PAPERCLIP_API_URL", paperclipApiUrl);
    const ctx = buildContext({ engine: "cli", networkScope: "allowlist" });

    await execute(ctx as never);

    expect(runAdapterExecutionTargetProcess).toHaveBeenCalledTimes(1);
    expect(runAdapterExecutionTargetProcess).toHaveBeenCalledWith(
      expect.any(String),
      null,
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        localProcessSandbox: expect.objectContaining({
          networkScope: "allowlist",
          networkTrustedUrls: [paperclipApiUrl],
        }),
      }),
    );
  });

  it("keeps explicit ACP strict when startup fails", async () => {
    const ctx = buildContext({ engine: "acp" });

    await expect(execute(ctx as never)).rejects.toThrow('Unexpected "<<"');

    expect(runAdapterExecutionTargetProcess).not.toHaveBeenCalled();
  });

  it("builds valid absolute sandbox paths when managedAiConnection blanks CLAUDE_CONFIG_DIR", async () => {
    const ctx = buildContext({
      engine: "cli",
      filesystemScope: "workspace",
      managedAiConnection: { provider: "anthropic", method: "subscription", identity: "acct-1" },
      env: {
        CLAUDE_CONFIG_DIR: "",
        HOME: "/tmp/managed-home",
        CLAUDE_CODE_OAUTH_TOKEN: "fixture-oauth-token",
      },
    });

    await execute(ctx as never);

    expect(runAdapterExecutionTargetProcess).toHaveBeenCalledTimes(1);
    const callOptions = (runAdapterExecutionTargetProcess.mock.calls[0] as unknown[])[4] as {
      env: Record<string, string>;
      localProcessSandbox: {
        homeDir: string | null;
        managedPaths: Array<{ path: string; access: string }>;
      };
    };
    expect(callOptions.localProcessSandbox.homeDir).toBe("/tmp/managed-home");
    expect(callOptions.localProcessSandbox.managedPaths).toEqual(
      expect.arrayContaining([
        { path: "/tmp/managed-home", access: "rw" },
      ]),
    );
    expect(callOptions.localProcessSandbox.managedPaths.every((entry) => Boolean(entry.path) && path.isAbsolute(entry.path))).toBe(true);
    expect(callOptions.localProcessSandbox.managedPaths.some((entry) => entry.path === ".claude.json" || entry.path === "")).toBe(false);
    expect(callOptions.env.CLAUDE_CONFIG_DIR).toBe("");
  });

  it("sets homeDir to null when managedAiConnection has empty CLAUDE_CONFIG_DIR and no HOME", async () => {
    const ctx = buildContext({
      engine: "cli",
      filesystemScope: "workspace",
      managedAiConnection: { provider: "anthropic", method: "subscription", identity: "acct-1" },
      env: {
        CLAUDE_CONFIG_DIR: "",
        CLAUDE_CODE_OAUTH_TOKEN: "fixture-oauth-token",
      },
    });

    await execute(ctx as never);

    expect(runAdapterExecutionTargetProcess).toHaveBeenCalledTimes(1);
    const callOptions = (runAdapterExecutionTargetProcess.mock.calls[0] as unknown[])[4] as {
      localProcessSandbox: {
        homeDir: string | null;
        managedPaths: Array<{ path: string; access: string }>;
      };
    };
    expect(callOptions.localProcessSandbox.homeDir).toBeNull();
    expect(callOptions.localProcessSandbox.managedPaths.every((entry) => Boolean(entry.path) && path.isAbsolute(entry.path))).toBe(true);
  });
});
