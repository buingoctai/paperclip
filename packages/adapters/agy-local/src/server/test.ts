import path from "node:path";
import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import {
  asString,
  ensurePathInEnv,
  parseObject,
} from "@paperclipai/adapter-utils/server-utils";
import {
  describeAdapterExecutionTarget,
  ensureAdapterExecutionTargetCommandResolvable,
  ensureAdapterExecutionTargetDirectory,
  isAdapterExecutionTargetUnavailableError,
  resolveAdapterExecutionTargetCwd,
  runAdapterExecutionTargetProcess,
} from "@paperclipai/adapter-utils/execution-target";
import { detectAgyAuthRequired } from "./parse.js";

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((check) => check.level === "error")) return "fail";
  if (checks.some((check) => check.level === "warn")) return "warn";
  return "pass";
}

function firstNonEmptyLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = parseObject(ctx.config);
  const command = asString(config.command, "agy");
  const target = ctx.executionTarget ?? null;
  const targetIsRemote = target?.kind === "remote";
  const cwd = resolveAdapterExecutionTargetCwd(target, asString(config.cwd, ""), process.cwd());
  const targetLabel = targetIsRemote
    ? ctx.environmentName ?? describeAdapterExecutionTarget(target)
    : null;
  const runId = `agy-envtest-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  if (targetLabel) {
    checks.push({
      code: "agy_environment_target",
      level: "info",
      message: `Probing inside environment: ${targetLabel}`,
    });
  }

  try {
    await ensureAdapterExecutionTargetDirectory(runId, target, cwd, {
      cwd,
      env: {},
      createIfMissing: true,
    });
    checks.push({
      code: "agy_cwd_valid",
      level: "info",
      message: `Working directory is valid: ${cwd}`,
    });
  } catch (err) {
    checks.push({
      code: "agy_cwd_invalid",
      ...(isAdapterExecutionTargetUnavailableError(err) ? { retryable: true } : {}),
      level: "error",
      message: err instanceof Error ? err.message : "Invalid working directory",
      detail: cwd,
    });
  }

  const rawEnv = parseObject(config.env);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawEnv)) {
    if (typeof value === "string") env[key] = value;
  }
  const runtimeEnv = Object.fromEntries(
    Object.entries(ensurePathInEnv({ ...process.env, ...env })).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

  let commandOk = false;
  try {
    await ensureAdapterExecutionTargetCommandResolvable(command, target, cwd, runtimeEnv);
    checks.push({
      code: "agy_command_resolvable",
      level: "info",
      message: `Command is executable: ${command}`,
    });
    commandOk = true;
  } catch (err) {
    checks.push({
      code: "agy_command_unresolvable",
      ...(isAdapterExecutionTargetUnavailableError(err) ? { retryable: true } : {}),
      level: "error",
      message: err instanceof Error ? err.message : `Command is not executable: ${command}`,
      hint: `Ensure the "agy" CLI is installed and on PATH (or configure command to its absolute path, e.g. ${path.join(process.env.HOME ?? "~", ".local", "bin", "agy")}).`,
    });
  }

  if (commandOk && !checks.some((c) => c.level === "error")) {
    try {
      const versionProc = await runAdapterExecutionTargetProcess(runId, target, command, ["--version"], {
        cwd,
        env,
        timeoutSec: 15,
        graceSec: 3,
        onLog: async () => {},
      });
      if (versionProc.timedOut || (versionProc.exitCode ?? 0) !== 0) {
        const auth = detectAgyAuthRequired({ stdout: versionProc.stdout, stderr: versionProc.stderr });
        const detail = firstNonEmptyLine(versionProc.stderr) || firstNonEmptyLine(versionProc.stdout);
        checks.push({
          code: auth.requiresAuth ? "agy_auth_required" : "agy_version_probe_failed",
          level: "error",
          message: auth.requiresAuth
            ? "Agy CLI requires sign-in on this host."
            : "Agy CLI version check failed.",
          ...(detail ? { detail } : {}),
          hint: auth.requiresAuth ? "Sign in to Agy CLI on the execution host before running agents." : undefined,
        });
      } else {
        const versionText = firstNonEmptyLine(versionProc.stdout);
        checks.push({
          code: "agy_cli_ready",
          level: "info",
          message: versionText ? `Agy CLI ready (v${versionText}).` : "Agy CLI is ready.",
        });
      }
    } catch (err) {
      checks.push({
        code: "agy_version_probe_failed",
        ...(isAdapterExecutionTargetUnavailableError(err) ? { retryable: true } : {}),
        level: "warn",
        message: err instanceof Error ? err.message : "Could not run agy --version probe.",
      });
    }
  }

  return {
    adapterType: "agy_local",
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}
