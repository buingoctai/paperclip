import { describe, expect, it } from "vitest";
import type { Agent, AiConnectionList } from "@paperclipai/shared";
import {
  antigravityModelGroup,
  nativeTaskModelCatalogOptions,
  onboardingConnectionModelDropdownProps,
  resolveEffectiveAiConnectionMethod,
} from "./native-model-catalog";
import { isNewAgentAdapterAllowed } from "./new-agent-adapters";

const agent = { id: "google-agent", adapterType: "paperclip_runner", adapterConfig: { provider: "acpx", acpxAgent: "antigravity" } } as unknown as Agent;
describe("Antigravity model catalog scope", () => {
  it("binds discovery to the assignee and selected Google account", () => {
    const binding = { provider: "google", method: "subscription", mode: "responsible_user" } as const;
    expect(nativeTaskModelCatalogOptions({ ...agent, runtimeConfig: { aiConnection: binding } })).toEqual({
      acpxAgent: "antigravity", agentId: agent.id, aiConnection: binding,
    });
    expect(nativeTaskModelCatalogOptions({ ...agent, runtimeConfig: { aiConnection: {
      provider: "google", method: "api_key", mode: "responsible_user",
    } } })).not.toEqual(nativeTaskModelCatalogOptions({ ...agent, runtimeConfig: { aiConnection: binding } }));
  });
  it("does not substitute Claude for a missing saved account", () => {
    expect(nativeTaskModelCatalogOptions(agent)).toEqual({ acpxAgent: "antigravity", agentId: agent.id, aiConnection: undefined });
    expect(nativeTaskModelCatalogOptions({ ...agent, adapterConfig: { provider: "acpx", acpxAgent: "claude" } })).toBeUndefined();
  });
  it("allows qualified Antigravity without an experimental Runner toggle or candidate grant", () => {
    expect(isNewAgentAdapterAllowed("paperclip_runner", { cloud: false, nativeRunnerEnabled: false, runnerProvider: "antigravity" })).toBe(true);
  });

  it("resolves the effective auth method for responsible_user from the current user's personal default", () => {
    const accounts: AiConnectionList = {
      currentUserId: "user-1",
      canManageConnections: true,
      connections: [
        {
          id: "conn-sub",
          grantId: "grant-sub",
          companyId: "company-1",
          name: "My Antigravity account",
          provider: "google",
          method: "subscription",
          ownership: "personal",
          ownerUserId: "user-1",
          ownerName: "You",
          isDefault: false,
          status: "connected",
        },
        {
          id: "conn-key",
          grantId: "grant-key",
          companyId: "company-1",
          name: "My Gemini API key",
          provider: "google",
          method: "api_key",
          ownership: "personal",
          ownerUserId: "user-1",
          ownerName: "You",
          isDefault: true,
          status: "connected",
        },
      ],
    };

    expect(
      resolveEffectiveAiConnectionMethod(
        { provider: "google", method: "subscription", mode: "responsible_user" },
        accounts,
        "company-1",
      ),
    ).toBe("api_key");

    expect(
      resolveEffectiveAiConnectionMethod(
        {
          provider: "google",
          method: "api_key",
          mode: "shared",
          connectionId: "conn-sub",
          grantId: "grant-sub",
        },
        accounts,
        "company-1",
      ),
    ).toBe("subscription");

    expect(
      resolveEffectiveAiConnectionMethod(
        { provider: "google", method: "subscription", mode: "responsible_user" },
        undefined,
        "company-1",
      ),
    ).toBe("subscription");
  });

  it("groups Antigravity models by family with canonical level order and method-aware legacy labels", () => {
    const apiKeyGroup = antigravityModelGroup("api_key");
    const subGroup = antigravityModelGroup("subscription");

    expect(apiKeyGroup({ id: "gemini-3.5-flash-low", label: "Gemini 3.5 Flash (Low)" })).toEqual({
      group: "Gemini 3.5 Flash",
      label: "Low",
      order: 4,
    });
    expect(subGroup({ id: "gemini-3.5-flash-low", label: "gemini-3.5-flash-low" })).toEqual({
      group: "Gemini 3.5 Flash",
      label: "Medium",
      order: 3,
    });
    expect(apiKeyGroup({
      id: "gemini-4-neon-extra_high",
      label: "Gemini 4 Neon (Extra high) · needs a paid Gemini API plan",
    })).toEqual({
      group: "Gemini 4 Neon",
      label: "Extra high",
      order: 1,
      note: "needs a paid Gemini API plan",
    });
    expect(subGroup({ id: "gemini-4-neon-max", label: "Gemini 4 Neon (Max)" })).toEqual({
      group: "Gemini 4 Neon",
      label: "Max",
      order: 0,
    });
  });

  it("configures OnboardingWizard ModelDropdown with Antigravity grouping, preserveOrder, and searchable presentation", () => {
    const accounts: AiConnectionList = {
      currentUserId: "user-1",
      canManageConnections: true,
      connections: [
        {
          id: "conn-key",
          grantId: "grant-key",
          companyId: "company-1",
          name: "My Gemini API key",
          provider: "google",
          method: "api_key",
          ownership: "personal",
          ownerUserId: "user-1",
          ownerName: "You",
          isDefault: true,
          status: "connected",
        },
      ],
    };

    const antigravityProps = onboardingConnectionModelDropdownProps({
      adapterType: "antigravity_runtime",
      binding: { provider: "google", method: "subscription", mode: "responsible_user" },
      accountsData: accounts,
      companyId: "company-1",
    });
    expect(antigravityProps.presentation).toBe("searchable");
    expect(antigravityProps.preserveOrder).toBe(true);
    expect(antigravityProps.groupModel?.({ id: "gemini-3.5-flash-low", label: "Gemini 3.5 Flash (Low)" })).toEqual({
      group: "Gemini 3.5 Flash",
      label: "Low",
      order: 4,
    });

    const otherProps = onboardingConnectionModelDropdownProps({
      adapterType: "claude_local",
      binding: { provider: "openrouter", method: "api_key", mode: "responsible_user" },
      accountsData: accounts,
      companyId: "company-1",
    });
    expect(otherProps).toEqual({
      presentation: "native",
      preserveOrder: true,
      groupModel: undefined,
    });
  });
});
