// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurationTab } from "./AgentDetail";

const mocks = vi.hoisted(() => ({
  adapterModels: vi.fn(),
  capturedFormProps: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/router", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ tab: "runtime" }),
  Link: ({ children }: { children: unknown }) => children,
  Navigate: () => null,
  useLocation: () => ({ pathname: "/agents/agent-1/runtime", search: "" }),
  useBeforeUnload: () => {},
}));

vi.mock("@/context/ToastContext", () => ({
  useToastActions: () => ({ pushToast: vi.fn() }),
}));

vi.mock("@/api/agents", () => ({
  agentsApi: {
    adapterModels: mocks.adapterModels,
    list: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/api/issues", () => ({
  issuesApi: { list: vi.fn().mockResolvedValue([]) },
}));

vi.mock("@/components/AgentConfigForm", () => ({
  AgentConfigForm: (props: Record<string, unknown>) => {
    mocks.capturedFormProps = props;
    return <div data-testid="agent-config-form" />;
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.capturedFormProps = null;
  mocks.adapterModels.mockImplementation(async (_companyId, _adapterType, options) => {
    if (options?.acpxAgent === "antigravity") {
      return [{ id: "gemini-3-flash-low", label: "Gemini 3 Flash (Low)" }];
    }
    return [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }];
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

function renderConfigurationTab(agentOverrides: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const agent = {
    id: "agent-antigravity",
    companyId: "company-1",
    name: "Antigravity Agent",
    role: "engineer",
    status: "idle",
    adapterType: "paperclip_runner",
    adapterConfig: { provider: "acpx", acpxAgent: "antigravity" },
    runtimeConfig: {
      aiConnection: { provider: "google", method: "subscription", mode: "responsible_user" },
    },
    permissions: {},
    ...agentOverrides,
  };
  flushSync(() => {
    root.render(
      <QueryClientProvider client={client}>
        <ConfigurationTab
          agent={agent as never}
          companyId="company-1"
          content="runtime"
          onDirtyChange={vi.fn()}
          onSaveActionChange={vi.fn()}
          onCancelActionChange={vi.fn()}
          onSavingChange={vi.fn()}
          updatePermissions={{ mutate: vi.fn(), isPending: false }}
        />
      </QueryClientProvider>,
    );
  });
}

describe("AgentDetail ConfigurationTab model catalog scoping", () => {
  it("passes acpxAgent, agentId, and aiConnection for Antigravity instead of leaking claude_local models", async () => {
    renderConfigurationTab({});
    await vi.waitFor(() => {
      expect(mocks.adapterModels).toHaveBeenCalled();
    });
    expect(mocks.adapterModels).toHaveBeenCalledWith("company-1", "paperclip_runner", {
      provider: "acpx",
      acpxAgent: "antigravity",
      agentId: "agent-antigravity",
      aiConnection: { provider: "google", method: "subscription", mode: "responsible_user" },
    });
    await vi.waitFor(() => {
      expect(mocks.capturedFormProps?.adapterModels).toEqual([
        { id: "gemini-3-flash-low", label: "Gemini 3 Flash (Low)" },
      ]);
    });
  });

  it("does not query adapterModels when provider is acpx and acpxAgent is missing", async () => {
    renderConfigurationTab({
      id: "agent-missing-acpx",
      adapterConfig: { provider: "acpx" },
      runtimeConfig: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(mocks.adapterModels).not.toHaveBeenCalled();
  });
});
