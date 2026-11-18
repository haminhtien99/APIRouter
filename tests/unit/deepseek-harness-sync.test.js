import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";
import { buildHarnessModels, updateHarnessPatch } from "../../src/lib/deepSeekHarnessConfig.js";

vi.mock("../../src/app/api/v1/models/route.js", () => ({
  buildModelsList: async () => [{ id: "cx/gpt-6.2-sol", owned_by: "cx" }],
}));

const profile = `# Local plugin settings
- id: llm-pi-ai
  config:
    providers:
      apirouter:
        api: openai-completions
        apiKeyEnv: ROUTER_KEY
        baseURL: http://localhost:20228/v1
        models:
          - id: ds/deepseek-flash
            compat:
              thinkingFormat: deepseek
      other:
        baseURL: https://example.com/v1
- id: subagent-model-selection-settings
  config:
    enabled: true
    allowedModels:
      - provider: other
        model: keep-me
      - provider: apirouter
        model: retired
- id: subagent
  config:
    maxActiveSubagents: !!js 3
`;

afterEach(() => {
  vi.unstubAllEnvs();
});

it("uses Codex presets for GPT and provider-scoped online metadata for other models", () => {
  const models = buildHarnessModels([
    { id: "cx/gpt-6.2-sol-review", owned_by: "cx" },
    { id: "ds/new-model", owned_by: "ds", capabilities: { vision: true } },
    { id: "ds/deepseek-flash", owned_by: "ds" },
    { id: "ag/gemini-3.8-flash-high", owned_by: "ag" },
  ], [{
    slug: "gpt-6.2-sol",
    context_window: 500000,
    input_modalities: ["text", "image"],
    supported_reasoning_levels: ["low", "max", "ultra"].map((effort) => ({ effort })),
  }], { deepseek: { "new-model": { i: [], c: 32000, o: 8000 } } });

  expect(models[0]).toMatchObject({
    input: ["text", "image"],
    contextWindow: 500000,
    reasoningEfforts: { low: "low", max: "max" },
  });
  expect(models[0].reasoningEfforts).not.toHaveProperty("ultra");
  expect(models[1]).toMatchObject({ input: ["text"], contextWindow: 32000, maxTokens: 8000 });
  expect(models[2].reasoningEfforts).toEqual({ off: "none", low: "low", high: "high", max: "max" });
  expect(models[3].reasoningEfforts).toBe(false);
});

it("syncs the model list and subagent allowlist while preserving other providers and plugin settings", () => {
  const models = [{ id: "cx/gpt-6.2-sol" }, { id: "ds/deepseek-flash", input: ["text", "image"] }];
  const updated = updateHarnessPatch(profile, models);
  const document = parseDocument(updated, { customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (source) => source }] });
  const [provider, subagent] = document.toJS();
  expect(provider.config.providers.other.baseURL).toBe("https://example.com/v1");
  expect(provider.config.providers.apirouter).toMatchObject({
    apiKeyEnv: "ROUTER_KEY",
    models: [{ id: "cx/gpt-6.2-sol" }, { id: "ds/deepseek-flash", compat: { thinkingFormat: "deepseek" } }],
  });
  expect(subagent.config.allowedModels).toEqual([
    { provider: "other", model: "keep-me" },
    { provider: "apirouter", model: "cx/gpt-6.2-sol" },
    { provider: "apirouter", model: "ds/deepseek-flash" },
  ]);
  expect(updated).toContain("# Local plugin settings");
  expect(updated).toContain("!!js 3");
  expect(updateHarnessPatch(updated, models)).toBe(updated);
});

it("syncs the initialized profile through the API", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "apirouter-dsh-"));
  try {
    vi.stubEnv("DSH_HOME", path.join(root, "dsh"));
    vi.stubEnv("CODEX_HOME", path.join(root, "codex"));
    vi.stubEnv("DATA_DIR", path.join(root, "data"));
    await fs.mkdir(process.env.CODEX_HOME);
    await fs.writeFile(path.join(process.env.CODEX_HOME, "models_cache.json"), JSON.stringify({ models: [{
      slug: "gpt-6.2-sol",
      context_window: 200000,
      input_modalities: ["text"],
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
    }] }));
    const dir = path.join(process.env.DSH_HOME, "profiles", "web");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "cordis.yml"), "[]\n");
    await fs.writeFile(path.join(dir, "cordis.patch.yml"), profile);
    const { PUT } = await import("../../src/app/api/cli-tools/deepseek-harness-settings/route.js");
    const response = await PUT(new Request("http://localhost/api/cli-tools/deepseek-harness-settings"));
    expect(await response.json()).toMatchObject({ success: true, profile: "web", baseUrl: "http://localhost:20228/v1" });
    const updated = await fs.readFile(path.join(dir, "cordis.patch.yml"), "utf8");
    const [plugin] = parseDocument(updated).toJS();
    expect(plugin.config.providers.apirouter.models).toMatchObject([{
      id: "cx/gpt-6.2-sol", input: ["text"], contextWindow: 200000,
      reasoningEfforts: { low: "low", high: "high" },
    }]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
