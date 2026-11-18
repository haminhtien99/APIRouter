import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getSettings: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  getAntigravityUsage: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getSettings: mocks.getSettings,
  getProxyPools: vi.fn(),
  validateApiKey: vi.fn(),
  updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("open-sse/services/usage/google.js", () => ({
  getAntigravityUsage: mocks.getAntigravityUsage,
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));

const { getAntigravityQuotaCache, handleAntigravityQuotaError, refreshAntigravityQuota } = await import("@/sse/services/antigravityQuota.js");
const { getProviderCredentials } = await import("@/sse/services/auth.js");

const MODEL = "claude-opus-4-6-thinking";
const FUTURE_RESET = "2026-09-01T00:00:00.000Z";

beforeEach(() => {
  vi.clearAllMocks();
  getAntigravityQuotaCache().clear();
  mocks.resolveConnectionProxyConfig.mockResolvedValue({});
  mocks.getSettings.mockResolvedValue({});
});

describe("Antigravity quota-aware routing", () => {
  it("records exhausted upstream quota after 429 and returns its exact reset time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T00:00:00.000Z"));
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {
      [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET },
    } });

    try {
      await expect(handleAntigravityQuotaError("ag-a", 429, MODEL, "token", {}))
        .resolves.toBe(Date.parse(FUTURE_RESET));
      expect(getAntigravityQuotaCache().get("ag-a")[MODEL]).toEqual({
        remainingPercentage: 0,
        resetAt: FUTURE_RESET,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips exhausted account/model and selects the next account", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T00:00:00.000Z"));
    mocks.getProviderConnections.mockResolvedValue([
      { id: "ag-a", email: "a@example.com", isActive: true },
      { id: "ag-b", email: "b@example.com", isActive: true },
    ]);
    getAntigravityQuotaCache().set("ag-a", {
      [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET },
    });

    try {
      await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({
        connectionId: "ag-b",
        connectionName: "b@example.com",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports retry time when every account is cache-blocked", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T00:00:00.000Z"));
    mocks.getProviderConnections.mockResolvedValue([{ id: "ag-a", email: "a@example.com", isActive: true }]);
    getAntigravityQuotaCache().set("ag-a", {
      [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET },
    });

    try {
      await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({
        allRateLimited: true,
        retryAfter: FUTURE_RESET,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets account back into rotation once reset time has passed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T00:00:01.000Z"));
    mocks.getProviderConnections.mockResolvedValue([{ id: "ag-a", email: "a@example.com", isActive: true }]);
    getAntigravityQuotaCache().set("ag-a", {
      [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET },
    });

    try {
      await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({
        connectionId: "ag-a",
        connectionName: "a@example.com",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces concurrent quota refreshes for one account", async () => {
    let resolveUsage;
    mocks.getAntigravityUsage.mockReturnValue(new Promise(resolve => { resolveUsage = resolve; }));

    const first = refreshAntigravityQuota("ag-concurrent", "token", {});
    const second = refreshAntigravityQuota("ag-concurrent", "token", {});
    resolveUsage({ quotas: { [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET } } });

    await expect(Promise.all([first, second])).resolves.toEqual([
      { [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET } },
      { [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET } },
    ]);
    expect(mocks.getAntigravityUsage).toHaveBeenCalledTimes(1);
  });

  it("preserves strict proxy policy for usage refresh", async () => {
    mocks.resolveConnectionProxyConfig.mockResolvedValue({ strictProxy: true });
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {} });

    await refreshAntigravityQuota("ag-strict-proxy", "token", {});

    expect(mocks.getAntigravityUsage).toHaveBeenCalledWith("token", {}, expect.objectContaining({
      strictProxy: true,
    }));
  });

  it("keeps known cache when quota endpoint returns an error payload", async () => {
    const cached = { [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET } };
    getAntigravityQuotaCache().set("ag-error-response", cached);
    mocks.getAntigravityUsage.mockResolvedValue({ message: "Unauthorized", quotas: {} });

    await expect(refreshAntigravityQuota("ag-error-response", "token", {})).resolves.toBeNull();
    expect(getAntigravityQuotaCache().get("ag-error-response")).toBe(cached);
  });

  it("preserves known model cache when only the model quota source failed", async () => {
    const cached = { [MODEL]: { remainingPercentage: 0, resetAt: FUTURE_RESET } };
    getAntigravityQuotaCache().set("ag-model-source-error", cached);
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {}, quotaSources: { models: "error", weekly: "ok" } });
    await expect(refreshAntigravityQuota("ag-model-source-error", "token", {})).resolves.toBeNull();
    expect(getAntigravityQuotaCache().get("ag-model-source-error")).toBe(cached);
  });

  it.each([undefined, null])("treats missing model percentage %s as unknown, not exhausted", async (remainingPercentage) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T00:00:00.000Z"));
    const id = `ag-unknown-percentage-${String(remainingPercentage)}`;
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {
      [MODEL]: { remainingPercentage, resetAt: FUTURE_RESET },
    } });
    try {
      await expect(handleAntigravityQuotaError(id, 429, MODEL, "token", {})).resolves.toBeNull();
      await expect(handleAntigravityQuotaError(id, 429, MODEL, "token", {})).resolves.toBeNull();
      await expect(handleAntigravityQuotaError(id, 429, MODEL, "token", {}))
        .resolves.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("throttles failed refresh attempts for 30 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-26T00:00:00.000Z"));
    mocks.getAntigravityUsage.mockRejectedValue(new Error("usage unavailable"));

    try {
      await refreshAntigravityQuota("ag-failed-refresh", "token", {});
      await refreshAntigravityQuota("ag-failed-refresh", "token", {});
      expect(mocks.getAntigravityUsage).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(30_000);
      await refreshAntigravityQuota("ag-failed-refresh", "token", {});
      expect(mocks.getAntigravityUsage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([409, 429])("never synthesizes a block after repeated %s with available quota", async (status) => {
    const id = `ag-available-${status}`;
    const quota = { remainingPercentage: 90, resetAt: FUTURE_RESET };
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: { [MODEL]: quota } });
    mocks.getProviderConnections.mockResolvedValue([{ id, email: "a@example.com", isActive: true }]);

    for (let i = 0; i < 6; i++) {
      await expect(handleAntigravityQuotaError(id, status, MODEL, "token", {})).resolves.toBeNull();
    }
    expect(getAntigravityQuotaCache().get(id)?.[MODEL]).toEqual(quota);
    await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({ connectionId: id });
  });

  it.each([409, 429])("never synthesizes a block after repeated %s when quota is unavailable", async (status) => {
    const id = `ag-unavailable-${status}`;
    mocks.getAntigravityUsage.mockResolvedValue({ message: "forbidden", quotas: {} });
    for (let i = 0; i < 6; i++) {
      await expect(handleAntigravityQuotaError(id, status, MODEL, "token", {})).resolves.toBeNull();
    }
    expect(getAntigravityQuotaCache().has(id)).toBe(false);
  });

  it.each([null, undefined, -1])("does not pre-filter unknown or invalid quota %s", async (remainingPercentage) => {
    const id = `ag-select-unknown-${String(remainingPercentage)}`;
    mocks.getProviderConnections.mockResolvedValue([{ id, email: "a@example.com", isActive: true }]);
    getAntigravityQuotaCache().set(id, { [MODEL]: { remainingPercentage, resetAt: new Date(Date.now() + 60_000).toISOString() } });
    await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({ connectionId: id });
  });

  it.each([90, null, undefined, -1])("does not report healthy or unknown quota %s as a lock when all accounts are excluded", async (remainingPercentage) => {
    const id = `ag-excluded-${String(remainingPercentage)}`;
    mocks.getProviderConnections.mockResolvedValue([{ id, email: "a@example.com", isActive: true }]);
    getAntigravityQuotaCache().set(id, { [MODEL]: {
      remainingPercentage, resetAt: new Date(Date.now() + 86400_000).toISOString(),
    } });
    await expect(getProviderCredentials("antigravity", new Set([id]), MODEL)).resolves.toBeNull();
  });

  it.each(["not-a-date", "2020-01-01T00:00:00.000Z", null])("does not return an invalid or expired upstream reset %s", async (resetAt) => {
    const id = `ag-invalid-reset-${String(resetAt)}`;
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {
      [MODEL]: { remainingPercentage: 0, resetAt },
    } });
    await expect(handleAntigravityQuotaError(id, 429, MODEL, "token", {})).resolves.toBeNull();
    mocks.getProviderConnections.mockResolvedValue([{ id, email: "a@example.com", isActive: true }]);
    await expect(getProviderCredentials("antigravity", null, MODEL)).resolves.toMatchObject({ connectionId: id });
  });

  it("keeps the optimistic path null without touching the quota cache", async () => {
    mocks.getAntigravityUsage.mockResolvedValue({ quotas: {
      [MODEL]: { remainingPercentage: 90, resetAt: FUTURE_RESET },
    } });

    await expect(handleAntigravityQuotaError("ag-optimistic", 429, MODEL, "token", {}))
      .resolves.toBeNull();
    // Optimistic reading must NOT poison the shared cache (auth pre-filter
    // treats cached 0% as exhausted).
    expect(getAntigravityQuotaCache().get("ag-optimistic")?.[MODEL]?.remainingPercentage).toBe(90);
  });
});
