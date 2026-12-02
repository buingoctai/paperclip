import {
  isAiConnectionCompatible,
  type Agent,
  type AiConnectionMetadata,
} from "@paperclipai/shared";
import { Checkbox } from "@/components/ui/checkbox";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function compatibleAgentsForAiConnection(
  agents: Agent[],
  requirements: AiConnectionMetadata | AiConnectionMetadata[],
): Agent[] {
  const list = Array.isArray(requirements) ? requirements : [requirements];
  return agents.filter((agent) => {
    if (agent.status === "terminated") return false;
    const adapterConfig = asRecord(agent.adapterConfig);
    return list.some((requirement) => {
      const effectiveModel =
        adapterConfig.model ??
        (agent.adapterType === "pi_local" ? `${requirement.provider}/` : undefined);
      return isAiConnectionCompatible(
        requirement,
        agent.adapterType,
        effectiveModel,
        adapterConfig.provider,
        adapterConfig.acpxAgent,
      );
    });
  });
}

export function AiConnectionBindOptIn({
  agents,
  requirements,
  ownership,
  checked,
  onCheckedChange,
  disabled = false,
}: {
  agents: Agent[];
  requirements: AiConnectionMetadata | AiConnectionMetadata[];
  ownership: "personal" | "shared";
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const compatibleAgents = compatibleAgentsForAiConnection(agents, requirements);
  if (compatibleAgents.length === 0) return null;

  const unboundAgents = compatibleAgents.filter((agent) => {
    const runtimeConfig = asRecord(agent.runtimeConfig);
    return !runtimeConfig.aiConnection;
  });
  const preconfiguredCount = unboundAgents.filter(
    (agent) => asRecord(agent.adapterConfig).homeMode === "preconfigured",
  ).length;

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/30 px-4 py-3 text-xs">
      <label className="flex cursor-pointer items-start gap-2.5">
        <Checkbox
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          disabled={disabled}
          aria-label="Bind compatible agents to use this connection"
          className="mt-0.5"
        />
        <span className="space-y-1 text-foreground">
          <span className="block font-medium">Bind compatible agents to use this connection</span>
          <span className="block text-muted-foreground">
            Updates {compatibleAgents.length} compatible{" "}
            {compatibleAgents.length === 1 ? "agent" : "agents"} ({unboundAgents.length}{" "}
            currently unbound).
          </span>
        </span>
      </label>
      {!checked && unboundAgents.length > 0 && (
        <p className="text-muted-foreground">
          Existing unbound agents will not use this connection unless you check this option or
          select this connection in each agent’s configuration.
        </p>
      )}
      {ownership === "personal" && (
        <p className="text-muted-foreground">
          Personal connections require explicit agent binding or an agent configured for
          “Responsible user’s default” with this account set as your personal default.
        </p>
      )}
      {preconfiguredCount > 0 && (
        <p className="text-muted-foreground">
          {preconfiguredCount} compatible{" "}
          {preconfiguredCount === 1 ? "agent uses" : "agents use"} Host credentials
          (preconfiguredHome) and will keep bypassing Connections until switched off
          preconfiguredHome.
        </p>
      )}
    </div>
  );
}
