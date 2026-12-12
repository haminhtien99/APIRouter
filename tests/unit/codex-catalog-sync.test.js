import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

let root;
let syncCodexModels;
let listProviderModels;
let connectionId;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "apirouter-codex-sync-"));
  vi.stubEnv("DATA_DIR", path.join(root, "data"));
  vi.stubEnv("CODEX_HOME", path.join(root, "codex"));
  const database = await import("../../src/lib/localDb.js");
  const connection = await database.createProviderConnection({
    provider: "codex", authType: "oauth", name: "Test", accessToken: "test-token",
  });
  connectionId = connection.id;
  ({ PUT: syncCodexModels } = await import("../../src/app/api/cli-tools/codex-settings/route.js"));
  ({ GET: listProviderModels } = await import("../../src/app/api/providers/[id]/models/route.js"));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

it("syncs a Codex model into the configured APIRouter profile", async () => {
  const codexHome = process.env.CODEX_HOME;
  const profilePath = path.join(codexHome, "apirouter.config.toml");
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(profilePath, 'model_provider = "apirouter"\nmodel = "cx/gpt-6.2-sol"\n');

  const response = await syncCodexModels();
  expect(response.ok).toBe(true);
  const synced = await response.json();
  expect(synced.launchCommand).toBe("codex -p apirouter");
  const catalog = JSON.parse(await fs.readFile(synced.modelCatalog.path, "utf8"));
  const astra = catalog.models.find((entry) => entry.slug === "cx/gpt-6.3-astra");
  expect(astra).toMatchObject({ visibility: "list", context_window: 272000 });
  expect(astra.supported_reasoning_levels.map(({ effort }) => effort)).toEqual([
    "low", "medium", "high", "xhigh", "max", "ultra", "persistent",
  ]);
  expect(catalog.models.some((entry) => /^cx\/gpt-5\.6-(sol|terra)(-review)?$/.test(entry.slug))).toBe(false);
  expect(catalog.models.find((entry) => entry.slug === "cx/gpt-6.2-sol")).toMatchObject({
    slug: "cx/gpt-6.2-sol",
    visibility: "list",
    supported_in_api: true,
  });
  const profile = await fs.readFile(profilePath, "utf8");
  expect(profile).toContain(`model_catalog_json = "${synced.modelCatalog.path}"`);
});

it("refreshes a legacy APIRouter config with its saved endpoint and headers", async () => {
  const codexHome = process.env.CODEX_HOME;
  const configPath = path.join(codexHome, "config.toml");
  await fs.mkdir(codexHome, { recursive: true });
  await fs.rm(path.join(codexHome, "apirouter.config.toml"), { force: true });
  await fs.writeFile(configPath, [
    'model_provider = "apirouter"',
    'model = "cx/gpt-6.2-sol"',
    '[model_providers.apirouter]',
    'base_url = "http://localhost:20228/v1"',
    '[model_providers.apirouter.http_headers]',
    'Authorization = "Bearer test"',
  ].join("\n"));

  const response = await syncCodexModels();
  expect(response.ok).toBe(true);
  const synced = await response.json();
  expect(synced.launchCommand).toBe("codex");
  const config = await fs.readFile(configPath, "utf8");
  expect(config).toContain('Authorization = "Bearer test"');
  expect(config).toContain(`model_catalog_json = "${synced.modelCatalog.path}"`);
});

it("uses the current Codex identity and lists only selectable models from the account catalog", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    models: [
      { slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list" },
      { slug: "example-hidden-model", visibility: "hide" },
    ],
  }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const response = await listProviderModels(null, { params: { id: connectionId } });
    expect(response.ok).toBe(true);
    const { models } = await response.json();
    expect(models.map(({ id }) => id)).toEqual(["gpt-6.3-astra", "gpt-6.3-astra-review"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://chatgpt.com/backend-api/codex/models?client_version=0.177.3",
      expect.objectContaining({ headers: expect.objectContaining({ "User-Agent": "codex_cli_rs/0.177.3" }) }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
