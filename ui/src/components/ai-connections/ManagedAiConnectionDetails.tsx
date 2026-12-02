import { useState } from "react";
import { heartbeatsApi } from "@/api/heartbeats";
import { agentsApi } from "@/api/agents";
import { useToastActions } from "@/context/ToastContext";
import { aiSignInRemovalNotice } from "@/features/connections/googleAccessRemoval";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiConnectionsApi } from "@/api/ai-connections";
import { describeError } from "@/api/errors";
import { toolsApi } from "@/api/tools";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { useNavigate } from "@/lib/router";
import { AiConnectionAccountControls } from "./AiConnectionAccountControls";
import { AiConnectionUsagePanel } from "./AiConnectionUsagePanel";
import { AiConnectionAccountDetails } from "./AiConnectionAccountDetails";
import { compatibleAgentsForAiConnection } from "./AiConnectionBindOptIn";
import {
  aiConnectionCatalogSlug,
  aiRuntimeConnectionBindingSchema,
  type Agent,
  type ToolConnection,
  type AiConnectionMetadata,
} from "@paperclipai/shared";
import { aiMethodLabel } from "./model";
import { queryKeys } from "@/lib/queryKeys";
import { retryTransientOnly } from "@/lib/query-client";
import { useAccountSessionQuery } from "@/api/companies-query";
import { useAiConnectionDefaults } from "./useAiConnectionDefaults";
import { AiDefaultError } from "./AiConnectionDefault";
import { AI_PROVIDERS } from "./model";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { cn } from "@/lib/utils";

function agentBindingStatus(agent: Agent, connectionId: string, grantId: string) {
  const adapterConfig =
    agent.adapterConfig && typeof agent.adapterConfig === "object"
      ? (agent.adapterConfig as Record<string, unknown>)
      : {};
  const runtimeConfig =
    agent.runtimeConfig && typeof agent.runtimeConfig === "object"
      ? (agent.runtimeConfig as Record<string, unknown>)
      : {};
  const binding = aiRuntimeConnectionBindingSchema.safeParse(runtimeConfig.aiConnection).data;
  if (
    binding &&
    (binding.mode === "shared" || binding.mode === "delegated") &&
    binding.connectionId === connectionId &&
    binding.grantId === grantId
  ) {
    return { kind: "bound" as const, label: "Using this connection" };
  }
  if (binding?.mode === "responsible_user") {
    return { kind: "responsible_user" as const, label: "Uses responsible user’s default" };
  }
  if (binding) {
    return { kind: "other_connection" as const, label: "Using another connection" };
  }
  if (adapterConfig.homeMode === "preconfigured") {
    return {
      kind: "preconfigured" as const,
      label: "Host credentials (preconfiguredHome) — bypasses Connections",
    };
  }
  return { kind: "unbound" as const, label: "Not bound — using existing authentication" };
}

export function ManagedAiConnectionRow({
  connection,
}: {
  connection: ToolConnection;
}) {
  const metadata = connection.config?.ai as AiConnectionMetadata | undefined;
  if (!metadata) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {metadata.routing ? metadata.routing.kind === "bedrock" ? `Bedrock · ${metadata.routing.region}` : metadata.routing.kind === "openrouter" ? "OpenRouter" : metadata.routing.baseUrl : aiMethodLabel(metadata.provider, metadata.method)} ·{" "}
      {connection.credentialPolicy === "per_user"
        ? "Personal"
        : "Company shared"}
    </p>
  );
}
export function ManagedAiConnectionDetails({
  connection,
}: {
  connection: ToolConnection;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const runs = useQuery({
    queryKey: ["ai-connection-active-runs", connection.id],
    queryFn: () =>
      aiConnectionsApi.activeRuns(connection.companyId, connection.id),
  });
  const agents = useQuery({
    queryKey: queryKeys.agents.list(connection.companyId),
    queryFn: () => agentsApi.list(connection.companyId),
  });
  const session = useAccountSessionQuery();
  const defaults = useAiConnectionDefaults(connection.companyId, {
    userId: session.data?.user.id ?? null,
    settled: session.isSuccess,
  });
  const accounts = defaults.accounts;
  const grants = useQuery({
    queryKey: queryKeys.tools.connectionGrants(connection.id),
    queryFn: ({ signal }) => toolsApi.listConnectionGrants(connection.id, { signal }),
    retry: retryTransientOnly(1),
  });
  const runsView = useQueryView(runs);
  const agentsView = useQueryView(agents);
  const sessionView = useQueryView(session);
  const accountsView = useQueryView(accounts);
  const grantsView = useQueryView(grants);
  const refresh = () => client.invalidateQueries();
  const { pushToast } = useToastActions();
  const [selectedAgentIds, setSelectedAgentIds] = useState<Set<string> | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) =>
      toolsApi.revokeConnectionGrant(connection.id, id),
    onSuccess: (revoked) => {
      const notice = aiSignInRemovalNotice(revoked.signInRemoval);
      if (notice) pushToast({ title: "Account disconnected", body: notice.body, tone: notice.tone, ...(notice.action ? { action: notice.action } : {}) });
      return refresh();
    },
  });
  const stop = useMutation({
    mutationFn: (id: string) => heartbeatsApi.cancel(id),
    onSuccess: refresh,
  });
  const visibleGrants = new Set(grants.data?.grants.map(grant => grant.id));
  const candidates = defaults.data?.connections.filter(account => account.id === connection.id && account.companyId === connection.companyId && visibleGrants.has(account.grantId)) ?? [];
  // Routed personal accounts also need details; default eligibility excludes them.
  const ownPersonal = (account: (typeof candidates)[number]) => account.ownership === "personal" && account.ownerUserId === defaults.data?.currentUserId;
  const account = candidates.find(account => ownPersonal(account) && account.isDefault)
    ?? candidates.find(ownPersonal) ?? candidates[0];
  const grant = grants.data?.grants.find((g) => g.id === account?.grantId);
  const bindMutation = useMutation({
    mutationFn: (input: { agentIds?: string[]; allAgents?: boolean; mode: "shared" | "delegated" }) =>
      aiConnectionsApi.bindAgents(connection.companyId, connection.id, input),
    onSuccess: (result) => {
      const updated = result.updatedAgentIds.length;
      const skipped = result.skippedAgents.length;
      pushToast({
        title: updated > 0 ? "Agents bound to connection" : "No agents updated",
        body:
          updated > 0
            ? `Updated ${updated} ${updated === 1 ? "agent" : "agents"}${skipped > 0 ? ` (${skipped} skipped)` : ""}.`
            : "Selected agents are already bound or cannot use this connection.",
        tone: updated > 0 ? "success" : "info",
      });
      setSelectedAgentIds(null);
      return refresh();
    },
  });
  const loadError = [sessionView, accountsView, grantsView].find((view) => view.kind === "error")?.error;
  const error = stop.error;
  const loadFailure = loadError ? (
    <div role="alert" className="space-y-2">
      <p className="text-sm text-destructive">{describeError(loadError).body}</p>
      <Button
        variant="outline"
        size="sm"
        disabled={sessionView.isFetching || accounts.isFetching || grants.isFetching}
        onClick={() => {
          if (sessionView.kind === "error") {
            sessionView.retry();
            return;
          }
          if (accounts.error) void accounts.refetch();
          if (grants.error) void grants.refetch();
        }}
      >
        Retry
      </Button>
    </div>
  ) : null;
  if ((!account || !grant) && loadFailure) return loadFailure;
  if (!account || !grant)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {accounts.isPending || grants.isPending || sessionView.kind === "reconnecting" || accountsView.kind === "reconnecting" || grantsView.kind === "reconnecting"
          ? "Loading AI account…"
          : "This account is not available to you."}
      </p>
    );

  const compatibleAgents = compatibleAgentsForAiConnection(agents.data ?? [], {
    provider: account.provider,
    method: account.method,
    ...(account.routing ? { routing: account.routing } : {}),
  });
  const agentStatuses = compatibleAgents.map((agent) => ({
    agent,
    status: agentBindingStatus(agent, account.id, grant.id),
  }));
  const defaultCheckedIds = new Set(
    agentStatuses
      .filter((entry) => entry.status.kind === "unbound")
      .map((entry) => entry.agent.id),
  );
  const checkedAgentIds = selectedAgentIds ?? defaultCheckedIds;
  const bindableSelectedIds = [...checkedAgentIds].filter((id) =>
    agentStatuses.some((entry) => entry.agent.id === id && entry.status.kind !== "bound"),
  );
  const hasResponsibleUserAgents = agentStatuses.some(
    (entry) => entry.status.kind === "responsible_user",
  );
  const personalDefaultSet = Boolean(
    defaults.data?.connections.some(
      (candidate) =>
        candidate.provider === account.provider &&
        candidate.ownership === "personal" &&
        candidate.ownerUserId === defaults.data?.currentUserId &&
        candidate.isDefault,
    ),
  );

  return (
    <div className="space-y-4">
      {loadFailure}
      {error && <p role="alert" className="text-sm text-destructive">{describeError(error).body}</p>}
      {defaults.error && defaults.failedProvider && <AiDefaultError provider={AI_PROVIDERS[defaults.failedProvider].name}
        pending={defaults.pending(defaults.failedProvider)} onRetry={defaults.retry} />}
      <AiConnectionAccountDetails account={account} grant={grant} />
      {account.routing && <details className="rounded-lg border border-border p-4"><summary className="cursor-pointer text-sm font-medium">Provider settings</summary><dl className="mt-4 grid grid-cols-2 gap-3 text-sm"><dt className="text-muted-foreground">Destination</dt><dd className="break-all">{account.routing.baseUrl ?? (account.routing.kind === "bedrock" ? account.routing.region : "OpenRouter")}</dd><dt className="text-muted-foreground">API format</dt><dd>{account.routing.kind === "openrouter" ? "Selected by harness" : account.routing.protocol}</dd><dt className="text-muted-foreground">Authentication</dt><dd>{account.routing.auth}</dd><dt className="text-muted-foreground">Models</dt><dd>{account.routing.models.map(m => m.label ?? m.id).join(", ") || "Enter a model ID on the agent"}</dd></dl></details>}
      <section className="space-y-3 rounded-lg border border-border p-4" aria-label="Agent bindings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Agent bindings</h3>
            <p className="text-xs text-muted-foreground">
              Agents only use this connection when bound here, in agent settings, or via “Responsible user’s default”.
            </p>
          </div>
          {bindableSelectedIds.length > 0 && account.status === "connected" && (
            <Button
              size="sm"
              disabled={bindMutation.isPending}
              onClick={() =>
                bindMutation.mutate({
                  agentIds: bindableSelectedIds,
                  mode: account.ownership === "shared" ? "shared" : "delegated",
                })
              }
            >
              {bindMutation.isPending
                ? "Binding…"
                : `Bind ${bindableSelectedIds.length === 1 ? "selected agent" : `${bindableSelectedIds.length} agents`}`}
            </Button>
          )}
        </div>
        {hasResponsibleUserAgents && account.ownership === "personal" && !personalDefaultSet && (
          <p className="text-xs text-muted-foreground">
            At least one compatible agent uses “Responsible user’s default”, but you have no personal default set for {AI_PROVIDERS[account.provider].name}.
          </p>
        )}
        {bindMutation.error && (
          <p role="alert" className="text-xs text-destructive">
            {describeError(bindMutation.error).body}
          </p>
        )}
        {agentsView.kind === "error" && (
          <QueryErrorState
            size="inline"
            error={agents.error}
            action="load agents"
            onRetry={agentsView.retry}
            retrying={agentsView.isFetching}
          />
        )}
        {agents.isPending ? (
          <p role="status" className="text-xs text-muted-foreground">Loading compatible agents…</p>
        ) : agentStatuses.length === 0 ? (
          <p className="text-xs text-muted-foreground">No compatible agents in this company yet.</p>
        ) : (
          <ul className="space-y-2">
            {agentStatuses.map(({ agent, status }) => {
              const selectable = status.kind !== "bound" && account.status === "connected";
              const isChecked = status.kind === "bound" || checkedAgentIds.has(agent.id);
              return (
                <li key={agent.id} className="flex items-start justify-between gap-3 text-xs">
                  <label className={cn("flex items-start gap-2.5", selectable && "cursor-pointer")}>
                    <Checkbox
                      checked={isChecked}
                      disabled={!selectable || bindMutation.isPending}
                      aria-label={`Select ${agent.name} for binding`}
                      className="mt-0.5"
                      onCheckedChange={(value) => {
                        const next = new Set(checkedAgentIds);
                        if (value === true) next.add(agent.id);
                        else next.delete(agent.id);
                        setSelectedAgentIds(next);
                      }}
                    />
                    <span>
                      <span className={cn("block font-medium text-foreground", ANALYTICS_MASK_CLASS)}>
                        {agent.name}
                      </span>
                      <span className="block text-muted-foreground">{status.label}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <AiConnectionAccountControls
        account={account}
        grant={grant}
        currentUserId={accounts.data!.currentUserId}
        defaultPending={defaults.pending(account.provider)}
        onMakeDefault={() => defaults.choose(account)}
        onRevoke={() => revoke.mutateAsync(grant.id).then(() => undefined)}
        revocationDetails={
          <div className="space-y-2">
            {runsView.kind === "error" && (
              <QueryErrorState
                size="inline"
                error={runs.error}
                action="load active runs"
                onRetry={runsView.retry}
                retrying={runsView.isFetching}
              />
            )}
            {runs.data?.map((run) => (
              <div
                key={run.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className={ANALYTICS_MASK_CLASS}>
                  {run.agentName} · {run.status}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={stop.isPending}
                  onClick={() => stop.mutate(run.id)}
                >
                  Stop run
                </Button>
              </div>
            ))}
          </div>
        }
        onReconnect={() =>
          navigate(
            `/apps/connect?source=${aiConnectionCatalogSlug(account.provider)}&reconnect=${connection.id}&method=ai-${account.method}`,
          )
        }
      />
      <AiConnectionUsagePanel key={`${account.id}:${account.grantId}:${account.status}`} account={account} />
    </div>
  );
}
