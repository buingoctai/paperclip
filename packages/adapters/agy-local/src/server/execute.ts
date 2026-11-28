import { createProviderStoppedBoundary } from "@paperclipai/adapter-utils/provider-stopped-boundary";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import {
  adapterExecutionTargetIsRemote,
  adapterExecutionTargetRemoteCwd,
  adapterExecutionTargetSessionIdentity,
  adapterExecutionTargetSessionMatches,
  adapterExecutionTargetUsesManagedHome,
  adapterExecutionTargetUsesPaperclipBridge,
  describeAdapterExecutionTarget,
  ensureAdapterExecutionTargetCommandResolvable,
  ensureAdapterExecutionTargetRuntimeCommandInstalled,
  managedRemoteHomeEnvironment,
  overrideAdapterExecutionTargetRemoteCwd,
  prepareAdapterExecutionTargetRuntime,
  readAdapterExecutionTarget,
  resolveAdapterExecutionTargetCommandForLogs,
  resolveAdapterExecutionTargetTimeoutSec,
  runAdapterExecutionTargetProcess,
  startAdapterExecutionTargetPaperclipBridge,
} from "@paperclipai/adapter-utils/execution-target";
import {
  asBoolean,
  asNumber,
  asString,
  asStringArray,
  buildInvocationEnvForLogs,
  buildPaperclipEnv,
  buildRuntimeToolsEnv,
  DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE,
  DEFAULT_PAPERCLIP_CONVERSATION_PROMPT_TEMPLATE,
  ensureAbsoluteDirectory,
  ensurePathInEnv,
  hydrateFreshSessionHandoff,
  isPaperclipRecoveryWakePayload,
  isPaperclipSkillSourceMissing,
  joinPromptSections,
  parseObject,
  readPaperclipIssueWorkModeFromContext,
  readPaperclipRuntimeSkillEntries,
  refreshPaperclipWorkspaceEnvForExecution,
  renderTemplate,
  resolveLegacyPaperclipDesiredSkillNames,
  selectInitialCommunicationGuidance,
  selectPaperclipPromptSections,
} from "@paperclipai/adapter-utils/server-utils";
import { resolveAgyEffort } from "../index.js";
import {
  describeAgyFailure,
  detectAgyAuthRequired,
  extractAgyRuntimeEvents,
  isAgyQuotaError,
  isAgySessionUnrecoverableError,
  isAgyTransientNetworkError,
  parseAgyStreamJson,
} from "./parse.js";

const __moduleDir = path.dirname(fileURLToPath(import.meta.url));

function firstNonEmptyLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function hasNonEmptyEnvValue(env: Record<string, string>, key: string): boolean {
  const raw = env[key];
  return typeof raw === "string" && raw.trim().length > 0;
}

function buildAgyHeadlessEnv(env: Record<string, string>): Record<string, string> {
  const next = { ...env };
  if (!next.CI?.trim()) next.CI = "1";
  if (!next.NO_COLOR?.trim()) next.NO_COLOR = "1";
  return next;
}

function buildAgyRuntimeEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ensurePathInEnv({ ...process.env, ...buildAgyHeadlessEnv(env) })).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function createAgyEventForwardingLog(
  onLog: AdapterExecutionContext["onLog"],
  onEvent: AdapterExecutionContext["onEvent"],
): { log: AdapterExecutionContext["onLog"]; flush: () => Promise<void> } {
  if (!onEvent) return { log: onLog, flush: async () => {} };
  let buffer = "";
  const emitLine = async (raw: string): Promise<void> => {
    const line = raw.trim();
    if (!line) return;
    for (const event of extractAgyRuntimeEvents(line)) {
      await onEvent({
        eventType: event.eventType,
        stream: "stdout",
        message: event.message,
        payload: event.payload,
      });
    }
  };
  return {
    log: async (stream, chunk) => {
      await onLog(stream, chunk);
      if (stream !== "stdout") return;
      buffer += chunk;
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        await emitLine(line);
      }
    },
    flush: async () => {
      const remaining = buffer;
      buffer = "";
      await emitLine(remaining);
    },
  };
}

function renderPaperclipEnvNote(env: Record<string, string>): string {
  const paperclipKeys = Object.keys(env)
    .filter((key) => key.startsWith("PAPERCLIP_"))
    .sort();
  if (paperclipKeys.length === 0) return "";
  return [
    "Paperclip runtime note:",
    `The following PAPERCLIP_* environment variables are available in this run: ${paperclipKeys.join(", ")}`,
    "Do not assume these variables are missing without checking your shell environment.",
    "",
    "",
  ].join("\n");
}

function renderApiAccessNote(env: Record<string, string>): string {
  if (!hasNonEmptyEnvValue(env, "PAPERCLIP_API_URL") || !hasNonEmptyEnvValue(env, "PAPERCLIP_API_KEY")) return "";
  return [
    "Paperclip API access note:",
    "Use shell commands with curl to make Paperclip API requests when needed.",
    "Include X-Paperclip-Run-Id on mutating requests.",
    "",
    "",
  ].join("\n");
}

async function buildAgySkillsDir(config: Record<string, unknown>): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-agy-skills-"));
  const target = path.join(tmp, ".agents", "skills");
  await fs.mkdir(target, { recursive: true });
  const availableEntries = await readPaperclipRuntimeSkillEntries(config, __moduleDir);
  const desiredNames = new Set(resolveLegacyPaperclipDesiredSkillNames(config, availableEntries));
  for (const entry of availableEntries) {
    if (!desiredNames.has(entry.key)) continue;
    if (isPaperclipSkillSourceMissing(entry)) continue;
    await fs.symlink(entry.source, path.join(target, entry.runtimeName));
  }
  return tmp;
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const providerStop = createProviderStoppedBoundary(ctx.onProviderStopped);
  const { runId, agent, runtime, config, context, onLog, onMeta, onEvent, onSpawn, authToken } = ctx;
  const executionTarget = readAdapterExecutionTarget({
    executionTarget: ctx.executionTarget,
    legacyRemoteExecution: ctx.executionTransport?.remoteExecution,
  });
  const executionTargetIsRemote = adapterExecutionTargetIsRemote(executionTarget);

  const promptTemplate = asString(
    config.promptTemplate,
    context.conversationMode === true
      ? DEFAULT_PAPERCLIP_CONVERSATION_PROMPT_TEMPLATE
      : DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE,
  );
  const command = asString(config.command, "agy");
  const model = asString(config.model, "").trim();
  const effort = resolveAgyEffort(asString(config.effort, ""));
  const dangerouslySkipPermissions = asBoolean(config.dangerouslySkipPermissions, true);
  const mode = asString(config.mode, "").trim();

  const workspaceContext = parseObject(context.paperclipWorkspace);
  const workspaceCwd = asString(workspaceContext.cwd, "");
  const workspaceSource = asString(workspaceContext.source, "");
  const workspaceId = asString(workspaceContext.workspaceId, "");
  const workspaceRepoUrl = asString(workspaceContext.repoUrl, "");
  const workspaceRepoRef = asString(workspaceContext.repoRef, "");
  const agentHome = asString(workspaceContext.agentHome, "");
  const workspaceHints = Array.isArray(context.paperclipWorkspaces)
    ? context.paperclipWorkspaces.filter(
        (value): value is Record<string, unknown> => typeof value === "object" && value !== null,
      )
    : [];
  const configuredCwd = asString(config.cwd, "");
  const useConfiguredInsteadOfAgentHome = workspaceSource === "agent_home" && configuredCwd.length > 0;
  const effectiveWorkspaceCwd = useConfiguredInsteadOfAgentHome ? "" : workspaceCwd;
  const cwd = effectiveWorkspaceCwd || configuredCwd || process.cwd();
  let effectiveExecutionCwd = adapterExecutionTargetRemoteCwd(executionTarget, cwd);
  await ensureAbsoluteDirectory(cwd, { createIfMissing: true });

  const skillEntries = await readPaperclipRuntimeSkillEntries(config, __moduleDir);
  const desiredSkillNames = resolveLegacyPaperclipDesiredSkillNames(config, skillEntries);
  const envConfig = parseObject(config.env);

  const hasExplicitApiKey =
    typeof envConfig.PAPERCLIP_API_KEY === "string" && envConfig.PAPERCLIP_API_KEY.trim().length > 0;
  const env: Record<string, string> = {
    ...buildPaperclipEnv(agent, ctx.agentIdentity),
    ...buildRuntimeToolsEnv(ctx.runtimeTools),
  };
  env.PAPERCLIP_RUN_ID = runId;

  const wakeTaskId =
    (typeof context.taskId === "string" && context.taskId.trim().length > 0 && context.taskId.trim()) ||
    (typeof context.issueId === "string" && context.issueId.trim().length > 0 && context.issueId.trim()) ||
    null;
  const wakeReason =
    typeof context.wakeReason === "string" && context.wakeReason.trim().length > 0
      ? context.wakeReason.trim()
      : null;
  const wakeCommentId =
    (typeof context.wakeCommentId === "string" && context.wakeCommentId.trim().length > 0 && context.wakeCommentId.trim()) ||
    (typeof context.commentId === "string" && context.commentId.trim().length > 0 && context.commentId.trim()) ||
    null;
  const approvalId =
    typeof context.approvalId === "string" && context.approvalId.trim().length > 0
      ? context.approvalId.trim()
      : null;
  const approvalStatus =
    typeof context.approvalStatus === "string" && context.approvalStatus.trim().length > 0
      ? context.approvalStatus.trim()
      : null;
  const linkedIssueIds = Array.isArray(context.issueIds)
    ? context.issueIds.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  const issueWorkMode = readPaperclipIssueWorkModeFromContext(context);

  if (wakeTaskId) env.PAPERCLIP_TASK_ID = wakeTaskId;
  if (issueWorkMode) env.PAPERCLIP_ISSUE_WORK_MODE = issueWorkMode;
  if (wakeReason) env.PAPERCLIP_WAKE_REASON = wakeReason;
  if (wakeCommentId) env.PAPERCLIP_WAKE_COMMENT_ID = wakeCommentId;
  if (approvalId) env.PAPERCLIP_APPROVAL_ID = approvalId;
  if (approvalStatus) env.PAPERCLIP_APPROVAL_STATUS = approvalStatus;
  if (linkedIssueIds.length > 0) env.PAPERCLIP_LINKED_ISSUE_IDS = linkedIssueIds.join(",");

  refreshPaperclipWorkspaceEnvForExecution({
    env,
    envConfig,
    workspaceCwd: effectiveWorkspaceCwd,
    workspaceSource,
    workspaceId,
    workspaceRepoUrl,
    workspaceRepoRef,
    workspaceHints,
    agentHome,
    executionTargetIsRemote,
    executionCwd: effectiveExecutionCwd,
  });
  if (!hasExplicitApiKey && authToken) {
    env.PAPERCLIP_API_KEY = authToken;
  }

  const runtimeEnv = buildAgyRuntimeEnv(env);
  const timeoutSec = resolveAdapterExecutionTargetTimeoutSec(
    executionTarget,
    asNumber(config.timeoutSec, 0),
  );
  const graceSec = asNumber(config.graceSec, 20);

  await ensureAdapterExecutionTargetRuntimeCommandInstalled({
    runId,
    target: executionTarget,
    installCommand: ctx.runtimeCommandSpec?.installCommand,
    detectCommand: ctx.runtimeCommandSpec?.detectCommand,
    cwd,
    env: runtimeEnv,
    timeoutSec,
    graceSec,
    onLog,
  });
  await ensureAdapterExecutionTargetCommandResolvable(command, executionTarget, cwd, runtimeEnv, {
    timeoutSec,
  });
  const resolvedCommand = await resolveAdapterExecutionTargetCommandForLogs(command, executionTarget, cwd, runtimeEnv);

  const extraArgs = (() => {
    const fromExtraArgs = asStringArray(config.extraArgs);
    if (fromExtraArgs.length > 0) return fromExtraArgs;
    return asStringArray(config.args);
  })();

  let restoreRemoteWorkspace: (() => Promise<void>) | null = null;
  let localSkillsDir: string | null = null;
  let remoteSkillsDir: string | null = null;
  let remoteRuntimeRootDir: string | null = null;
  let paperclipBridge: Awaited<ReturnType<typeof startAdapterExecutionTargetPaperclipBridge>> = null;

  try {
    if (executionTargetIsRemote) {
      try {
        if (desiredSkillNames.length > 0) {
          localSkillsDir = await buildAgySkillsDir(config);
        }
        await onLog(
          "stdout",
          `[paperclip] Syncing workspace and Agy runtime assets to ${describeAdapterExecutionTarget(executionTarget)}.\n`,
        );
        const prepared = await prepareAdapterExecutionTargetRuntime({
          privateRuntime: Boolean(config.managedAiConnection),
          runId,
          target: executionTarget,
          adapterKey: "agy",
          timeoutSec,
          workspaceLocalDir: cwd,
          detectCommand: command,
          onProgress: (line) => onLog("stdout", line),
          onRuntimeProgress: ctx.onRuntimeProgress,
          ...(localSkillsDir
            ? {
                assets: [{
                  key: "skills",
                  localDir: localSkillsDir,
                  followSymlinks: true,
                }],
              }
            : {}),
        });
        restoreRemoteWorkspace = () => prepared.restoreWorkspace((line) => onLog("stdout", line));
        effectiveExecutionCwd = prepared.workspaceRemoteDir ?? effectiveExecutionCwd;
        refreshPaperclipWorkspaceEnvForExecution({
          env,
          envConfig,
          workspaceCwd: effectiveWorkspaceCwd,
          workspaceSource,
          workspaceId,
          workspaceRepoUrl,
          workspaceRepoRef,
          workspaceHints,
          agentHome,
          executionTargetIsRemote,
          executionCwd: effectiveExecutionCwd,
        });
        remoteRuntimeRootDir = prepared.runtimeRootDir;
        if (
          executionTarget?.kind === "remote" &&
          executionTarget.transport === "ssh" &&
          executionTarget.spec.useHostAuth === false &&
          config.managedAiConnection &&
          remoteRuntimeRootDir
        ) {
          Object.assign(env, managedRemoteHomeEnvironment(remoteRuntimeRootDir));
        }
        const managedHome = adapterExecutionTargetUsesManagedHome(executionTarget, Boolean(config.managedAiConnection));
        if (managedHome && prepared.runtimeRootDir) {
          env.HOME = prepared.runtimeRootDir;
        }
        if (desiredSkillNames.length > 0 && prepared.assetDirs.skills) {
          remoteSkillsDir = prepared.assetDirs.skills;
        }
      } catch (error) {
        await Promise.allSettled([
          restoreRemoteWorkspace?.(),
          localSkillsDir ? fs.rm(localSkillsDir, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve(),
        ]);
        restoreRemoteWorkspace = null;
        throw error;
      }
    }

    const runtimeExecutionTarget = overrideAdapterExecutionTargetRemoteCwd(executionTarget, effectiveExecutionCwd);
    if (executionTargetIsRemote && adapterExecutionTargetUsesPaperclipBridge(executionTarget)) {
      paperclipBridge = await startAdapterExecutionTargetPaperclipBridge({
        runId,
        target: runtimeExecutionTarget,
        runtimeRootDir: remoteRuntimeRootDir,
        adapterKey: "agy",
        timeoutSec,
        hostApiToken: env.PAPERCLIP_API_KEY,
        onLog,
      });
      if (paperclipBridge) {
        Object.assign(env, paperclipBridge.env);
      }
    }

    if (!executionTargetIsRemote && desiredSkillNames.length > 0) {
      localSkillsDir = await buildAgySkillsDir(config);
      await onLog(
        "stderr",
        `[paperclip] Prepared ${desiredSkillNames.length} Agy skill(s) for --add-dir delivery.\n`,
      );
    }

    const runtimeSessionParams = parseObject(runtime.sessionParams);
    const runtimeSessionId = asString(runtimeSessionParams.sessionId, runtime.sessionId ?? "");
    const runtimeSessionCwd = asString(runtimeSessionParams.cwd, "");
    const runtimeRemoteExecution = parseObject(runtimeSessionParams.remoteExecution);
    const canResumeSession =
      runtimeSessionId.length > 0 &&
      (runtimeSessionCwd.length === 0 || path.resolve(runtimeSessionCwd) === path.resolve(effectiveExecutionCwd)) &&
      adapterExecutionTargetSessionMatches(runtimeRemoteExecution, runtimeExecutionTarget);
    const sessionId = canResumeSession ? runtimeSessionId : null;

    if (executionTargetIsRemote && runtimeSessionId && !canResumeSession) {
      await onLog(
        "stdout",
        `[paperclip] Agy conversation "${runtimeSessionId}" does not match the current remote execution identity and will not be resumed in "${effectiveExecutionCwd}". Starting a fresh remote conversation.\n`,
      );
    } else if (runtimeSessionId && !canResumeSession) {
      await onLog(
        "stdout",
        `[paperclip] Agy conversation "${runtimeSessionId}" was saved for cwd "${runtimeSessionCwd}" and will not be resumed in "${effectiveExecutionCwd}".\n`,
      );
    }

    const instructionsFilePath = asString(config.instructionsFilePath, "").trim();
    const instructionsDir = instructionsFilePath ? `${path.dirname(instructionsFilePath)}/` : "";
    let instructionsPrefix = "";
    if (instructionsFilePath) {
      try {
        const instructionsContents = await fs.readFile(instructionsFilePath, "utf8");
        instructionsPrefix =
          `${instructionsContents}\n\n` +
          `The above agent instructions were loaded from ${instructionsFilePath}. ` +
          `Resolve any relative file references from ${instructionsDir}. ` +
          `This base directory is authoritative for sibling instruction files such as ` +
          `./HEARTBEAT.md, ./SOUL.md, and ./TOOLS.md; do not resolve those from the parent agent directory.\n\n`;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        await onLog(
          "stdout",
          `[paperclip] Warning: could not read agent instructions file "${instructionsFilePath}": ${reason}\n`,
        );
      }
    }

    const commandNotes = (() => {
      const notes: string[] = [
        "Prompt is passed to Agy CLI via -p with --output-format stream-json for non-interactive headless execution.",
      ];
      if (dangerouslySkipPermissions) {
        notes.push("Added --dangerously-skip-permissions for unattended execution.");
      } else if (mode) {
        notes.push(`Added --mode ${mode}.`);
      }
      if (effort) notes.push(`Added --effort ${effort}.`);
      const effectiveSkillsDir = executionTargetIsRemote ? remoteSkillsDir : localSkillsDir;
      if (effectiveSkillsDir) {
        notes.push(`Mounted ${desiredSkillNames.length} Paperclip skill(s) via --add-dir ${effectiveSkillsDir}.`);
      }
      if (!executionTargetIsRemote && instructionsFilePath) {
        notes.push(`Added --add-dir ${path.dirname(instructionsFilePath)} so sibling instruction files are readable.`);
      }
      if (instructionsFilePath && instructionsPrefix.length > 0) {
        notes.push(`Loaded agent instructions from ${instructionsFilePath}`);
      }
      return notes;
    })();

    const bootstrapPromptTemplate = asString(config.bootstrapPromptTemplate, "");
    const templateData = {
      agentId: agent.id,
      companyId: agent.companyId,
      runId,
      company: { id: agent.companyId },
      agent,
      run: { id: runId, source: "on_demand" },
      context,
    };
    const sessionHandoffNote = asString(context.paperclipSessionHandoffMarkdown, "").trim();
    const paperclipEnvNote = renderPaperclipEnvNote(env);
    const apiAccessNote = renderApiAccessNote(env);

    const buildArgs = (resumeSessionId: string | null, prompt: string) => {
      const args = ["--output-format", "stream-json"];
      if (resumeSessionId) args.push("--conversation", resumeSessionId);
      if (model) args.push("--model", model);
      if (effort) args.push("--effort", effort);
      if (dangerouslySkipPermissions) {
        args.push("--dangerously-skip-permissions");
      } else if (mode) {
        args.push("--mode", mode);
      }
      if (!executionTargetIsRemote && instructionsFilePath) {
        args.push("--add-dir", path.dirname(instructionsFilePath));
      }
      const effectiveSkillsDir = executionTargetIsRemote ? remoteSkillsDir : localSkillsDir;
      if (effectiveSkillsDir) {
        args.push("--add-dir", effectiveSkillsDir);
      }
      if (extraArgs.length > 0) args.push(...extraArgs);
      args.push("-p", prompt);
      return args;
    };

    const runAttempt = async (resumeSessionId: string | null) => {
      await hydrateFreshSessionHandoff(ctx, { resumedSession: Boolean(resumeSessionId) });
      const attemptSections = selectPaperclipPromptSections(context, {
        resumedSession: Boolean(resumeSessionId),
        includeCommunicationGuidance: false,
      });
      const attemptBootstrapPrompt =
        !resumeSessionId && bootstrapPromptTemplate.trim().length > 0
          ? renderTemplate(bootstrapPromptTemplate, templateData).trim()
          : "";
      const attemptWakePrompt = attemptSections.wakePrompt;
      const attemptRenderedPrompt =
        (Boolean(resumeSessionId) && attemptWakePrompt.length > 0) ||
        isPaperclipRecoveryWakePayload(context.paperclipWake)
          ? ""
          : renderTemplate(promptTemplate, templateData);
      const attemptBasePrompt = joinPromptSections([
        instructionsPrefix,
        attemptBootstrapPrompt,
        attemptWakePrompt,
        attemptSections.taskContextNote,
        sessionHandoffNote,
        paperclipEnvNote,
        apiAccessNote,
        attemptRenderedPrompt,
      ]);
      const prompt = joinPromptSections([
        selectInitialCommunicationGuidance(context, { resumedSession: Boolean(resumeSessionId) }),
        attemptBasePrompt,
      ]);

      const args = buildArgs(resumeSessionId, prompt);
      const invocationEnv = buildAgyHeadlessEnv(env);
      const invocationRuntimeEnv = buildAgyRuntimeEnv(env);
      const loggedEnv = buildInvocationEnvForLogs(invocationEnv, {
        runtimeEnv: invocationRuntimeEnv,
        includeRuntimeKeys: ["HOME"],
        resolvedCommand,
      });

      if (onMeta) {
        await onMeta({
          adapterType: "agy_local",
          command: resolvedCommand,
          cwd: effectiveExecutionCwd,
          commandNotes,
          commandArgs: args.map((value, index) => (index === args.length - 1 ? `<prompt ${prompt.length} chars>` : value)),
          env: loggedEnv,
          prompt,
          promptMetrics: {
            promptChars: prompt.length,
            instructionsChars: instructionsPrefix.length,
            bootstrapPromptChars: attemptBootstrapPrompt.length,
            wakePromptChars: attemptWakePrompt.length,
            taskContextChars: attemptSections.taskContextNote.length,
            sessionHandoffChars: sessionHandoffNote.length,
            runtimeNoteChars: paperclipEnvNote.length + apiAccessNote.length,
            heartbeatPromptChars: attemptRenderedPrompt.length,
          },
          context,
        });
      }

      const eventForwarder = createAgyEventForwardingLog(onLog, onEvent);
      const proc = await runAdapterExecutionTargetProcess(runId, runtimeExecutionTarget, command, args, {
        onProcessStopped: providerStop.beginInvocation(),
        cwd,
        env: invocationEnv,
        timeoutSec,
        graceSec,
        onSpawn,
        onRuntimeProgress: ctx.onRuntimeProgress,
        onLog: eventForwarder.log,
        runLogTail: paperclipBridge?.runLogTail,
        settleRunDisposition: paperclipBridge?.settleRunDisposition,
      });
      await eventForwarder.flush();

      return {
        proc,
        parsed: parseAgyStreamJson(proc.stdout),
      };
    };

    const toResult = (
      attempt: {
        proc: {
          exitCode: number | null;
          signal: string | null;
          timedOut: boolean;
          stdout: string;
          stderr: string;
          errorCode?: string | null;
        };
        parsed: ReturnType<typeof parseAgyStreamJson>;
      },
      clearSessionOnMissingSession = false,
      isRetry = false,
    ): AdapterExecutionResult => {
      const authMeta = detectAgyAuthRequired({
        stdout: attempt.proc.stdout,
        stderr: attempt.proc.stderr,
      });
      const quotaExceeded = isAgyQuotaError(attempt.proc.stdout, attempt.proc.stderr);
      const networkUnavailable = isAgyTransientNetworkError(attempt.proc.stdout, attempt.proc.stderr);
      const effectiveModel = attempt.parsed.model || model || null;

      if (attempt.proc.timedOut) {
        return {
          exitCode: attempt.proc.exitCode,
          signal: attempt.proc.signal,
          timedOut: true,
          usageComplete: true,
          costStatus: "unpriced",
          usageBasis: "per_run",
          provider: "google",
          biller: "google",
          model: effectiveModel,
          billingType: "subscription",
          costUsd: null,
          errorMessage: `Timed out after ${timeoutSec}s`,
          errorCode: authMeta.requiresAuth
            ? "agy_auth_required"
            : quotaExceeded
              ? "agy_quota_exceeded"
              : networkUnavailable
                ? "agy_network_unavailable"
                : null,
          clearSession: clearSessionOnMissingSession,
        };
      }

      const parsedError = typeof attempt.parsed.errorMessage === "string" ? attempt.parsed.errorMessage.trim() : "";
      const stderrLine = firstNonEmptyLine(attempt.proc.stderr);
      const structuredFailure = describeAgyFailure({
        errorMessage: attempt.parsed.errorMessage,
        stderr: attempt.proc.stderr,
      });
      const fallbackErrorMessage =
        parsedError ||
        structuredFailure ||
        stderrLine ||
        (attempt.proc.signal
          ? `Agy was terminated by signal ${attempt.proc.signal}`
          : `Agy exited with code ${attempt.proc.exitCode ?? -1}`);
      const failed = attempt.proc.exitCode === null || attempt.proc.exitCode !== 0 || Boolean(parsedError);

      const canFallbackToRuntimeSession = !isRetry;
      const resolvedSessionId =
        attempt.parsed.sessionId ??
        (canFallbackToRuntimeSession ? (runtimeSessionId || runtime.sessionId || null) : null);
      const resolvedSessionParams = resolvedSessionId
        ? ({
            sessionId: resolvedSessionId,
            cwd: effectiveExecutionCwd,
            ...(workspaceId ? { workspaceId } : {}),
            ...(workspaceRepoUrl ? { repoUrl: workspaceRepoUrl } : {}),
            ...(workspaceRepoRef ? { repoRef: workspaceRepoRef } : {}),
            ...(executionTargetIsRemote
              ? { remoteExecution: adapterExecutionTargetSessionIdentity(runtimeExecutionTarget) }
              : {}),
          } as Record<string, unknown>)
        : null;

      const resultJson: Record<string, unknown> = {
        toolCalls: attempt.parsed.toolCalls,
        toolResults: attempt.parsed.toolResults,
        ...(failed ? { stderr: attempt.proc.stderr } : {}),
      };

      return {
        exitCode: attempt.proc.exitCode,
        signal: attempt.proc.signal,
        timedOut: false,
        usageComplete: true,
        costStatus: "unpriced",
        usageBasis: "per_run",
        ...(attempt.parsed.hasUsage
          ? {
              usage: {
                inputTokens: attempt.parsed.usage.inputTokens,
                outputTokens: attempt.parsed.usage.outputTokens,
                ...(attempt.parsed.usage.cachedInputTokens > 0
                  ? { cachedInputTokens: attempt.parsed.usage.cachedInputTokens }
                  : {}),
              },
            }
          : {}),
        errorMessage: failed ? fallbackErrorMessage : null,
        errorCode: attempt.proc.errorCode
          ? attempt.proc.errorCode
          : failed && authMeta.requiresAuth
            ? "agy_auth_required"
            : failed && quotaExceeded
              ? "agy_quota_exceeded"
              : failed && networkUnavailable
                ? "agy_network_unavailable"
                : null,
        errorFamily:
          failed && quotaExceeded
            ? "provider_quota"
            : failed && networkUnavailable
              ? "transient_upstream"
              : null,
        sessionId: resolvedSessionId,
        sessionParams: resolvedSessionParams,
        sessionDisplayId: resolvedSessionId,
        provider: "google",
        biller: "google",
        model: effectiveModel,
        billingType: "subscription",
        resultJson,
        summary: attempt.parsed.summary,
        clearSession: Boolean(clearSessionOnMissingSession && !resolvedSessionId),
      };
    };

    const initial = await runAttempt(sessionId);
    if (
      sessionId &&
      !initial.proc.timedOut &&
      (initial.proc.exitCode ?? 0) !== 0 &&
      isAgySessionUnrecoverableError(initial.proc.stdout, initial.proc.stderr)
    ) {
      await onLog(
        "stdout",
        `[paperclip] Agy conversation "${sessionId}" is unavailable; retrying with a fresh conversation.\n`,
      );
      const retry = await runAttempt(null);
      return toResult(retry, true, true);
    }

    return toResult(initial);
  } finally {
    try {
      await providerStop.collectBeforeRestore();
    } finally {
      await Promise.all([
        paperclipBridge?.stop(),
        restoreRemoteWorkspace?.(),
        localSkillsDir ? fs.rm(localSkillsDir, { recursive: true, force: true }).catch(() => undefined) : Promise.resolve(),
      ]);
    }
  }
}
