// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppsConnect } from "./AppsConnect";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  searchParams: new URLSearchParams(),
  params: {} as { appKey?: string },
}));

vi.mock("@/lib/router", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => mocks.params,
  useSearchParams: () => [mocks.searchParams, vi.fn()] as const,
}));

vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompanyId: "company-1" }),
}));

vi.mock("@/api/ai-connections", () => ({
  aiConnectionsApi: {
    list: vi.fn().mockResolvedValue({ connections: [], canManageConnections: true }),
    loginSetup: vi.fn(),
    create: vi.fn().mockResolvedValue({ connectionId: "conn-new", grantId: "grant-new" }),
    bindAgents: vi.fn().mockResolvedValue({ updatedAgentIds: ["agent-claude"], skippedAgents: [] }),
    startLocalLogin: vi.fn().mockResolvedValue({
      attemptId: "attempt-1",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=antigravity-state",
    }),
    checkLocalLogin: vi.fn().mockResolvedValue({
      status: "sign_in_required",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=antigravity-state",
    }),
    cancelLocalLogin: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

vi.mock("@/api/agents", () => ({
  agentsApi: {
    list: vi.fn().mockResolvedValue([]),
    getAdapterAuthSignal: vi.fn().mockResolvedValue({ status: "missing" }),
  },
}));

vi.mock("@/api/environments", () => ({
  environmentsApi: {
    list: vi.fn().mockResolvedValue([]),
    capabilities: vi.fn().mockResolvedValue({ environments: {} }),
  },
}));

vi.mock("@/api/instanceSettings", () => ({
  instanceSettingsApi: {
    get: vi.fn().mockResolvedValue({}),
    getExperimental: vi.fn().mockResolvedValue({}),
    getGeneral: vi.fn().mockResolvedValue({ executionMode: "standard" }),
  },
}));

vi.mock("@/api/health", () => ({
  healthApi: {
    get: vi.fn().mockResolvedValue({
      status: "ok",
      deploymentMode: "authenticated",
      deploymentExposure: "public",
      localAiLoginSupported: false,
      hostedGoogleAiLoginSupported: true,
    }),
  },
}));

vi.mock("@/api/tools", () => ({
  toolsApi: {
    listGallery: vi.fn().mockResolvedValue({ apps: [] }),
    listConnections: vi.fn().mockResolvedValue({ connections: [] }),
  },
}));

vi.mock("@/components/new-agent/useSavedProviderKeys", () => ({
  useSavedProviderKeys: () => ({
    options: [],
    subscriptions: [],
    loading: false,
    storedLogin: { data: undefined, isPending: false, isError: false },
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.params = {};
  mocks.searchParams = new URLSearchParams();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

function renderAppsConnect() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  flushSync(() => {
    root.render(
      <QueryClientProvider client={client}>
        <AppsConnect />
      </QueryClientProvider>,
    );
  });
}

describe("AppsConnect Antigravity routing and branding", () => {
  it.each(["google", "google-ai"])("redirects legacy source=%s links to source=antigravity while preserving query params", async (legacySource) => {
    mocks.searchParams = new URLSearchParams({ source: legacySource, reconnect: "conn-123" });
    renderAppsConnect();
    await vi.waitFor(() => {
      expect(mocks.navigate).toHaveBeenCalledWith(
        "/apps/connect?source=antigravity&reconnect=conn-123",
        { replace: true },
      );
    });
  });

  it("renders Connect Antigravity with the Antigravity logo and hosted sign-in prompt for source=antigravity", async () => {
    mocks.searchParams = new URLSearchParams({ source: "antigravity" });
    renderAppsConnect();

    await vi.waitFor(() => {
      expect(host.querySelector("h2")?.textContent).toBe("Connect Antigravity");
    });
    await vi.waitFor(() => {
      expect(host.querySelector('input[aria-label="Antigravity redirect URL"]')).not.toBeNull();
    });
    expect(host.querySelector('img[src="/brands/apps/antigravity.svg"]')).not.toBeNull();
    expect(host.textContent).toContain("Sign in to Antigravity");
    expect(host.textContent).not.toContain("Connect Google");
    const primarySignIn = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Sign in to Antigravity",
    ) as HTMLButtonElement | undefined;
    expect(primarySignIn).toBeDefined();
    expect(primarySignIn!.disabled).toBe(false);
  });

  it("offers explicit opt-in agent binding and warns about unbound compatible agents when connecting from Apps -> Connections", async () => {
    const { agentsApi } = await import("@/api/agents");
    const { aiConnectionsApi } = await import("@/api/ai-connections");
    vi.mocked(agentsApi.list).mockResolvedValue([
      {
        id: "agent-claude",
        companyId: "company-1",
        name: "Claude Engineer",
        status: "idle",
        adapterType: "claude_local",
        adapterConfig: { model: "claude-sonnet-4-6" },
        runtimeConfig: {},
      } as never,
    ]);

    mocks.searchParams = new URLSearchParams({ source: "openrouter" });
    renderAppsConnect();

    await vi.waitFor(() => {
      expect(host.querySelector("h2")?.textContent).toBe("Connect OpenRouter");
    });
    await vi.waitFor(() => {
      expect(host.textContent).toContain("Bind compatible agents to use this connection");
    });
    expect(host.textContent).toContain("Existing unbound agents will not use this connection");

    const bindCheckbox = host.querySelector<HTMLElement>('[aria-label="Bind compatible agents to use this connection"]');
    expect(bindCheckbox).not.toBeNull();
    flushSync(() => {
      bindCheckbox!.click();
    });

    const apiKeyInput = host.querySelector<HTMLInputElement>('input[aria-label="API key"]')!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(apiKeyInput, "sk-or-test");
      apiKeyInput.dispatchEvent(new Event("input", { bubbles: true }));
      apiKeyInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const submitButton = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Connect",
    ) as HTMLButtonElement;
    flushSync(() => submitButton.click());

    await vi.waitFor(() => {
      expect(aiConnectionsApi.create).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect((aiConnectionsApi as { bindAgents?: unknown }).bindAgents).toHaveBeenCalledWith(
        "company-1",
        "conn-new",
        expect.objectContaining({ allAgents: true }),
      );
    });
  });
});
