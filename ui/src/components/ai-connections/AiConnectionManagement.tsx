import { Button } from "@/components/ui/button";

export function AiConnectionLegacyNotice({
  onAdopt,
  readOnly = false,
  providerName,
  homeMode,
  connectedProviderCount = 0,
  hasStaticEnvCredential = false,
}: {
  onAdopt: () => void;
  readOnly?: boolean;
  providerName?: string;
  homeMode?: string;
  connectedProviderCount?: number;
  hasStaticEnvCredential?: boolean;
}) {
  const isPreconfiguredHome = homeMode === "preconfigured";
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h3 className="text-sm font-semibold">
        {isPreconfiguredHome
          ? "Host credentials (preconfiguredHome) — not managed by Connections"
          : "No managed AI connection bound — using existing authentication"}
      </h3>
      <p className="text-sm text-muted-foreground">
        {isPreconfiguredHome
          ? "This agent uses preconfigured host credentials (homeMode: preconfigured), which bypasses Paperclip aiBinding and managedAiConnection. Choose a managed connection and switch off preconfigured home mode to use isolated credentials."
          : `This agent has no runtimeConfig.aiConnection${hasStaticEnvCredential ? " (static credential environment variables are configured)" : ""}, so it falls back to host CLI credentials or environment variables until you choose and test a managed connection.`}
      </p>
      {connectedProviderCount > 0 && (
        <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
          {connectedProviderCount} connected {providerName ?? "provider"}{" "}
          {connectedProviderCount === 1 ? "account is" : "accounts are"} available in Apps → Connections, but this agent will not use{" "}
          {connectedProviderCount === 1 ? "it" : "them"} until you bind a managed connection below.
        </p>
      )}
      {!readOnly && (
        <Button variant="outline" className="self-start" onClick={onAdopt}>
          Choose a managed connection
        </Button>
      )}
    </div>
  );
}
