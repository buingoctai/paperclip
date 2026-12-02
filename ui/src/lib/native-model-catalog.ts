import {
  aiConnectionBindingSchema,
  antigravityModelChoice,
  type Agent,
  type AiAuthMethod,
  type AiConnectionBinding,
  type AiConnectionList,
  type AntigravityModelLevel,
} from "@paperclipai/shared";
import { personalAiDefault } from "@/components/ai-connections/model";
import { COPILOT_MODEL_DISCOVERY_QUERY_OPTIONS, copilotTaskModelCatalogOptions } from "./copilot-task-model-catalog";

/** These ACP catalogs resolve the selected account rather than a generic list. */
export function isAccountBoundAcpxAgent(agent: unknown): agent is "copilot" | "antigravity" {
  return agent === "copilot" || agent === "antigravity";
}

export function nativeTaskModelCatalogOptions(agent: Agent | null | undefined) {
  if (agent?.adapterType === "paperclip_runner" && agent.adapterConfig.provider === "acpx" && agent.adapterConfig.acpxAgent === "antigravity") {
    return { acpxAgent: "antigravity", agentId: agent.id,
      aiConnection: aiConnectionBindingSchema.safeParse(agent.runtimeConfig?.aiConnection).data };
  }
  return copilotTaskModelCatalogOptions(agent);
}

export function agentDetailAdapterModelCatalogParams(agent: {
  id: string;
  adapterType: string;
  adapterConfig: Record<string, unknown>;
  runtimeConfig?: Record<string, unknown> | null;
}) {
  const catalogProvider =
    agent.adapterType === "paperclip_runner"
      ? String(agent.adapterConfig.provider ?? "codex")
      : undefined;
  const rawAcpxAgent =
    agent.adapterType === "paperclip_runner" && catalogProvider === "acpx"
      ? agent.adapterConfig.acpxAgent
      : undefined;
  const catalogAcpxAgent =
    typeof rawAcpxAgent === "string" && rawAcpxAgent.trim()
      ? rawAcpxAgent.trim()
      : undefined;
  const accountBound = isAccountBoundAcpxAgent(catalogAcpxAgent);
  const aiConnection = accountBound
    ? aiConnectionBindingSchema.safeParse(agent.runtimeConfig?.aiConnection).data
    : undefined;
  const cacheIdentity = accountBound
    ? `${catalogProvider}:${catalogAcpxAgent}:${agent.id}:${JSON.stringify(aiConnection ?? null)}`
    : catalogAcpxAgent
      ? `${catalogProvider}:${catalogAcpxAgent}`
      : catalogProvider;
  const enabled =
    !["openai_dot", "grok_bot", "muse"].includes(catalogProvider ?? "") &&
    (catalogProvider !== "acpx" || Boolean(catalogAcpxAgent));
  return {
    enabled,
    accountBound,
    cacheIdentity,
    options: {
      provider: catalogProvider,
      ...(catalogAcpxAgent ? { acpxAgent: catalogAcpxAgent } : {}),
      ...(accountBound ? { agentId: agent.id, aiConnection } : {}),
    },
  };
}

/** Account reconciliation must not repeatedly provision catalog discovery. */
export const ACCOUNT_BOUND_MODEL_DISCOVERY_QUERY_OPTIONS = COPILOT_MODEL_DISCOVERY_QUERY_OPTIONS;

export function resolveEffectiveAiConnectionMethod(
  binding: AiConnectionBinding | undefined,
  accountsData: AiConnectionList | undefined,
  companyId: string | null | undefined,
): AiAuthMethod | undefined {
  if (!binding) return undefined;
  if (accountsData) {
    if (binding.mode === "responsible_user") {
      const personalDefault = companyId
        ? personalAiDefault(
            accountsData.connections ?? [],
            { companyId, provider: binding.provider },
            accountsData.currentUserId ?? "",
          )
        : undefined;
      if (personalDefault) return personalDefault.method;
    } else {
      const matched = accountsData.connections?.find(
        (c) => c.id === binding.connectionId && c.grantId === binding.grantId,
      );
      if (matched) return matched.method;
    }
  }
  return binding.method;
}

const ANTIGRAVITY_LEVEL_ORDER: Record<AntigravityModelLevel, number> = {
  max: 0,
  extra_high: 1,
  high: 2,
  medium: 3,
  low: 4,
  minimal: 5,
};

/** Google Antigravity ids are `<family>-<thinking level>`. The picker groups
 * them by family and shows the level, with the paid-plan note the API-key
 * catalog carries for Gemini 4. A Google account's own catalog uses the
 * account level spellings. */
export function antigravityModelGroup(method: string | undefined) {
  const catalog = method === "api_key" ? "server" as const : "account" as const;
  return (model: { id: string; label: string }) => {
    const choice = antigravityModelChoice(model, { catalog });
    if (!choice) return null;
    const note = model.label.includes(" · ") ? model.label.slice(model.label.indexOf(" · ") + 3) : undefined;
    return {
      group: choice.familyLabel,
      label: choice.levelLabel,
      order: ANTIGRAVITY_LEVEL_ORDER[choice.level],
      ...(note ? { note } : {}),
    };
  };
}

export function onboardingConnectionModelDropdownProps(options: {
  adapterType: string;
  binding: AiConnectionBinding | undefined;
  accountsData?: AiConnectionList;
  companyId?: string | null;
}) {
  const isAntigravity = options.adapterType === "antigravity_runtime";
  const effectiveMethod = resolveEffectiveAiConnectionMethod(
    options.binding,
    options.accountsData,
    options.companyId,
  );
  return {
    presentation: isAntigravity ? ("searchable" as const) : ("native" as const),
    preserveOrder: true,
    groupModel: isAntigravity ? antigravityModelGroup(effectiveMethod) : undefined,
  };
}
