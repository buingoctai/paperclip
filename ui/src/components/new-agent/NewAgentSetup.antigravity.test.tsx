// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToastProvider } from "@/context/ToastContext";
import { NewAgentSetup } from "./NewAgentSetup";

const mocks = vi.hoisted(() => ({
  adapterModels: vi.fn(),
  agentCreate: vi.fn(),
  agentUpdate: vi.fn(),
  adaptersList: vi.fn(),
  agentsList: vi.fn(),
  environmentsList: vi.fn(),
  environmentCaps: vi.fn(),
  settingsGet: vi.fn(),
  experimentalGet: vi.fn(),
  generalGet: vi.fn(),
  secretsList: vi.fn(),
  userSecretsList: vi.fn(),
  aiConnectionsList: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/api/agents", () => ({
  agentsApi: {
    list: mocks.agentsList,
    adapterModels: mocks.adapterModels,
    create: mocks.agentCreate,
    update: mocks.agentUpdate,
    get: vi.fn(),
  },
}));
vi.mock("@/api/adapters", () => ({ adaptersApi: { list: mocks.adaptersList } }));
vi.mock("@/api/environments", () => ({
  environmentsApi: {
    list: mocks.environmentsList,
    capabilities: mocks.environmentCaps,
  },
}));
vi.mock("@/api/instanceSettings", () => ({
  instanceSettingsApi: {
    get: mocks.settingsGet,
    getExperimental: mocks.experimentalGet,
    getGeneral: mocks.generalGet,
  },
}));
vi.mock("@/api/secrets", () => ({
  secretsApi: {
    list: mocks.secretsList,
    listMyUserSecrets: mocks.userSecretsList,
  },
}));
vi.mock("@/api/ai-connections", () => ({
  aiConnectionsApi: {
    list: mocks.aiConnectionsList,
  },
}));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({
    companies: [{ id: "company-1", name: "Paperclip", issuePrefix: "CO" }],
    selectedCompanyId: "company-1",
    selectedCompany: { id: "company-1", name: "Paperclip", issuePrefix: "CO" },
  }),
}));
vi.mock("@/context/DialogContext", () => ({
  useDialogActions: () => ({ openNewIssue: vi.fn() }),
}));
vi.mock("@/hooks/useCloudInstance", () => ({ useCloudInstance: () => false }));
vi.mock("@/hooks/useCloudHarnessPolicy", () => ({
  useCloudHarnessPolicy: () => ({
    isCloudHarnessAllowed: () => true,
    isCloudRunnerProviderAllowed: () => true,
  }),
}));
vi.mock("@/hooks/useAgentAppearanceDraft", () => ({
  useAgentAppearanceDraft: () => ({
    icon: "bot",
    color: "var(--primary)",
    name: "Antigravity Agent",
    reset: vi.fn(),
  }),
}));
vi.mock("@/lib/router", () => ({
  useSearchParams: () => [
    new URLSearchParams({
      name: "Antigravity Agent",
      adapterType: "paperclip_runner",
      runnerProvider: "antigravity",
    }),
  ],
  useNavigate: () => mocks.navigate,
}));
vi.mock("./AgentProviderConnection", () => ({
  AgentProviderConnection: ({
    onConnected,
  }: {
    onConnected: (connection: {
      aiConnection: { provider: "google"; method: "subscription" | "api_key"; mode: "responsible_user" };
      label: string;
    }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onConnected({
          aiConnection: { provider: "google", method: "subscription", mode: "responsible_user" },
          label: "Google account",
        })
      }
    >
      Connect Google
    </button>
  ),
}));
vi.mock("../AgentCharacter", () => ({
  AgentCharacter: () => <div data-testid="agent-character" />,
}));
vi.mock("./AgentBasicsDialog", () => ({
  AgentBasicsDialog: () => null,
  AdapterMark: () => null,
}));
vi.mock("../ai-connections/AiConnectionField", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ai-connections/AiConnectionField")>();
  return {
    ...actual,
    AiConnectionField: () => <div data-testid="ai-connection-field" />,
  };
});

async function act(callback: () => void | Promise<void>) {
  let result: void | Promise<void> = undefined;
  flushSync(() => {
    result = callback();
  });
  await result;
}

async function flushReact() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  });
}

describe("NewAgentSetup Antigravity model catalog", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.adaptersList.mockResolvedValue([
      {
        type: "paperclip_runner",
        loaded: true,
        disabled: false,
        supportedRunners: ["paperclip"],
        defaultRunner: "paperclip",
        candidateHarnesses: [{ agent: "antigravity", model: "gemini-3.8-flash-high" }],
      },
    ]);
    mocks.agentsList.mockResolvedValue([]);
    mocks.agentCreate.mockResolvedValue({
      id: "agent-draft-1",
      companyId: "company-1",
      name: "Antigravity Agent",
      role: "ceo",
      status: "paused",
      pauseReason: "setup",
      adapterType: "paperclip_runner",
      adapterConfig: { provider: "acpx", acpxAgent: "antigravity" },
      runtimeConfig: {},
      defaultEnvironmentId: null,
    });
    mocks.agentUpdate.mockImplementation(async (_id: string, body: Record<string, unknown>) => ({
      id: "agent-draft-1",
      companyId: "company-1",
      name: "Antigravity Agent",
      role: "ceo",
      status: "paused",
      pauseReason: "setup",
      adapterType: "paperclip_runner",
      adapterConfig: { provider: "acpx", acpxAgent: "antigravity" },
      runtimeConfig: body.runtimeConfig ?? {},
      defaultEnvironmentId: null,
    }));
    mocks.environmentsList.mockResolvedValue([
      { id: "env-local", name: "Local", driver: "local", status: "active", config: {}, envVars: {} },
    ]);
    mocks.environmentCaps.mockResolvedValue({ sandboxProviders: {} });
    mocks.settingsGet.mockResolvedValue({ defaultEnvironmentId: "env-local" });
    mocks.experimentalGet.mockResolvedValue({ enableManagedSandboxOnly: false });
    mocks.generalGet.mockResolvedValue({ executionMode: "any" });
    mocks.secretsList.mockResolvedValue([]);
    mocks.userSecretsList.mockResolvedValue([]);
    mocks.aiConnectionsList.mockResolvedValue({
      currentUserId: "user-1",
      canManageConnections: true,
      connections: [
        {
          id: "conn-google-key",
          grantId: "grant-google-key",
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
    });
    mocks.adapterModels.mockResolvedValue([
      { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
      { id: "gemini-3.5-flash-low", label: "Gemini 3.5 Flash (Low)" },
      { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Low) · needs a paid Gemini API plan" },
      { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium) · needs a paid Gemini API plan" },
      { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High) · needs a paid Gemini API plan" },
    ]);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders searchable grouped Antigravity models with resolved personal default auth method and canonical level ordering", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <TooltipProvider>
              <NewAgentSetup />
            </TooltipProvider>
          </ToastProvider>
        </QueryClientProvider>,
      );
    });
    await flushReact();

    let connectBtn: HTMLButtonElement | undefined;
    await vi.waitFor(() => {
      connectBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Connect Google"));
      expect(connectBtn).toBeDefined();
      expect(connectBtn!.closest("fieldset")?.disabled).toBe(false);
    });

    await act(async () => {
      connectBtn!.click();
    });
    await flushReact();

    await vi.waitFor(() => {
      expect(host.querySelector('[aria-label="Model"]')).not.toBeNull();
    });

    // Must use searchable dropdown rather than native <select> so grouped headings and paid-plan notes render cleanly
    expect(host.querySelector('select[aria-label="Model"]')).toBeNull();
    const modelTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="Model"]');
    expect(modelTrigger).not.toBeNull();

    await act(async () => {
      modelTrigger!.click();
    });
    await flushReact();

    const headings = Array.from(document.body.querySelectorAll<HTMLElement>('[role="presentation"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(headings).toEqual(["Gemini 3.8 Flash", "Gemini 3.5 Flash", "Gemini 4 Carbon"]);

    const options = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(options).toEqual([
      "High",
      "Low",
      "Highneeds a paid Gemini API plan",
      "Mediumneeds a paid Gemini API plan",
      "Lowneeds a paid Gemini API plan",
    ]);
  });
});
