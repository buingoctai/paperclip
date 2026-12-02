// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagedAiConnectionDetails } from "./ManagedAiConnectionDetails";

const mocks = vi.hoisted(() => ({
  bindAgents: vi.fn(),
  listAiConnections: vi.fn(),
  listAgents: vi.fn(),
  listGrants: vi.fn(),
  activeRuns: vi.fn(),
  pushToast: vi.fn(),
}));

vi.mock("@/lib/router", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("@/context/ToastContext", () => ({
  useToastActions: () => ({ pushToast: mocks.pushToast }),
  useOptionalToastActions: () => ({ pushToast: mocks.pushToast }),
}));

vi.mock("@/api/ai-connections", () => ({
  aiConnectionsApi: {
    activeRuns: mocks.activeRuns,
    list: mocks.listAiConnections,
    bindAgents: mocks.bindAgents,
    accountIdentity: vi.fn().mockResolvedValue({ status: "ok", accountLabel: "Max" }),
    probeUsage: vi.fn().mockResolvedValue({ status: "ok" }),
    setDefault: vi.fn(),
  },
}));

vi.mock("@/api/agents", () => ({
  agentsApi: {
    list: mocks.listAgents,
  },
}));

vi.mock("@/api/tools", () => ({
  toolsApi: {
    listConnectionGrants: mocks.listGrants,
    revokeConnectionGrant: vi.fn(),
  },
}));

vi.mock("@/api/companies-query", () => ({
  useAccountSessionQuery: () => ({
    data: { user: { id: "user-1" } },
    isSuccess: true,
    isPending: false,
    isFetching: false,
    error: null,
  }),
}));

vi.mock("@/api/heartbeats", () => ({
  heartbeatsApi: { cancel: vi.fn() },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mocks.activeRuns.mockResolvedValue([]);
  mocks.listGrants.mockResolvedValue({
    grants: [{ id: "grant-1", kind: "organization", status: "active", updatedAt: new Date(0) }],
  });
  mocks.listAiConnections.mockResolvedValue({
    currentUserId: "user-1",
    canManageConnections: true,
    connections: [{
      id: "conn-1",
      grantId: "grant-1",
      companyId: "company-1",
      provider: "anthropic",
      method: "subscription",
      name: "VPS Claude Max",
      ownership: "shared",
      isDefault: false,
      status: "connected",
    }],
  });
  mocks.listAgents.mockResolvedValue([
    {
      id: "agent-unbound",
      companyId: "company-1",
      name: "Claude Unbound",
      status: "idle",
      adapterType: "claude_local",
      adapterConfig: {},
      runtimeConfig: {},
    },
    {
      id: "agent-preconfigured",
      companyId: "company-1",
      name: "Claude Host",
      status: "idle",
      adapterType: "claude_local",
      adapterConfig: { homeMode: "preconfigured" },
      runtimeConfig: {},
    },
    {
      id: "agent-codex",
      companyId: "company-1",
      name: "Codex Engineer",
      status: "idle",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
    },
  ]);
  mocks.bindAgents.mockResolvedValue({
    updatedAgentIds: ["agent-unbound", "agent-preconfigured"],
    skippedAgents: [],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("ManagedAiConnectionDetails agent bindings", () => {
  it("lists compatible agents with their binding/preconfiguredHome state and binds selected agents on click", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    flushSync(() => {
      root.render(
        <QueryClientProvider client={client}>
          <ManagedAiConnectionDetails
            connection={{
              id: "conn-1",
              companyId: "company-1",
              name: "VPS Claude Max",
              connectionPurpose: "ai",
              credentialPolicy: "shared",
              config: { ai: { provider: "anthropic", method: "subscription" } },
            } as never}
          />
        </QueryClientProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Claude Unbound");
      expect(host.textContent).toContain("Claude Host");
    });
    expect(host.textContent).not.toContain("Codex Engineer");
    expect(host.textContent).toContain("Not bound — using existing authentication");
    expect(host.textContent).toContain("Host credentials (preconfiguredHome) — bypasses Connections");

    const bindButton = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Bind selected agent"),
    ) as HTMLButtonElement | undefined;
    expect(bindButton).toBeDefined();
    flushSync(() => bindButton!.click());

    await vi.waitFor(() => {
      expect(mocks.bindAgents).toHaveBeenCalledWith("company-1", "conn-1", {
        agentIds: ["agent-unbound"],
        mode: "shared",
      });
    });
  });
});
