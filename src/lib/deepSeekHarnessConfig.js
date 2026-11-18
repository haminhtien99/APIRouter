import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isMap, isSeq, parseDocument } from "yaml";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { modelIdentity, readCodexModelCache } from "@/lib/codexModelCatalog";
import { CATALOG_RAW_FILE } from "open-sse/providers/catalogOverride.js";
import { PROVIDER_ALIASES } from "@/lib/modelCatalog/sync";

const PROVIDER = "apirouter";
const PI_AI = "llm-pi-ai";
const SUBAGENT_SETTINGS = "subagent-model-selection-settings";
const DEFAULT_MODEL = "agent-default-model";
const HARNESS_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);
const PATCH_OPTIONS = {
  customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (source) => source }],
};

export function getHarnessProfilePath(profile) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  return path.join(home, "profiles", profile, "cordis.patch.yml");
}

async function readPatch(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function parsePatch(source) {
  const document = parseDocument(source || "[]", PATCH_OPTIONS);
  if (document.errors.length || !isSeq(document.contents)) {
    throw new Error("DeepSeek Harness profile patch must be a valid YAML list");
  }
  return document;
}

function pluginConfig(document, id, create = false) {
  const entries = document.contents.items;
  let entry = entries.findLast((node) => isMap(node) && node.get("id") === id && node.has("config"));
  if (!entry && create) {
    entry = document.createNode({ id, config: {} });
    entries.push(entry);
  }
  const config = entry?.get("config", true);
  if (entry && !isMap(config)) throw new Error(`DeepSeek Harness plugin "${id}" needs a mapping config`);
  return config;
}

function ensureMap(document, parent, key) {
  if (!parent.has(key)) parent.set(key, document.createNode({}));
  const value = parent.get(key, true);
  if (!isMap(value)) throw new Error(`DeepSeek Harness "${key}" needs a mapping config`);
  return value;
}

function reasoningEfforts(identity, caps, preset, onlineModel) {
  if (identity.presetEffort) return false;
  let levels = preset?.supported_reasoning_levels?.map(({ effort }) => effort) || onlineModel?.efforts;
  if (!levels) {
    if (onlineModel?.r === false || !caps.reasoning) return false;
    if (caps.thinkingFormat === "deepseek") {
      levels = ["none", "low", "high", "max"];
    } else if (caps.thinkingFormat === "zai" && caps.thinkingEffortSupported) {
      levels = ["none", "low", "high", "max"];
    } else {
      levels = getThinkingLevels(identity.provider, identity.id) || [];
    }
  }
  if (/^gemini-3\.[78]-flash$/.test(identity.id)) levels = levels.filter((level) => level !== "minimal");
  const efforts = {};
  for (const level of levels) {
    if (HARNESS_LEVELS.has(level)) efforts[level] = level;
    // APIRouter translates OpenAI's "none" to each upstream's disable flag.
    if ((level === "none" || level === "off") && caps.thinkingCanDisable !== false) efforts.off = "none";
    if (level === "thinking" || level === "on") efforts.high = "high";
  }
  return Object.keys(efforts).some((level) => level !== "off") ? efforts : false;
}

export function buildHarnessModels(models, codexModels = [], onlineCatalog = {}) {
  const native = new Map(codexModels.map((model) => [model.slug, model]));
  return models.map((model) => {
    if (model.owned_by === "combo") return { id: model.id, input: ["text"], reasoningEfforts: false };
    const identity = modelIdentity(model);
    const caps = getCapabilitiesForModel(identity.provider, identity.id);
    const isGpt = /^gpt-/i.test(identity.id);
    const preset = isGpt ? native.get(identity.id) : null;
    // The public OpenAI API has its own limits and effort levels; Codex presets
    // describe the authenticated Codex route.
    const codexPreset = identity.provider === "codex" ? preset : null;
    const catalogProvider = PROVIDER_ALIASES[identity.provider] || identity.provider;
    const onlineModel = !isGpt && onlineCatalog?.[catalogProvider]?.[identity.id.toLowerCase()];
    const vision = codexPreset?.input_modalities?.includes("image")
      ?? onlineModel?.i?.includes("image")
      ?? model.capabilities?.vision
      ?? preset?.input_modalities?.includes("image")
      ?? caps.vision;
    const contextWindow = codexPreset?.context_window || onlineModel?.c || model.context_length || caps.contextWindow;
    const maxTokens = Math.min(onlineModel?.o || model.max_completion_tokens || caps.maxOutput, contextWindow);
    return {
      id: model.id,
      input: vision ? ["text", "image"] : ["text"],
      contextWindow,
      maxTokens,
      reasoningEfforts: reasoningEfforts(identity, caps, codexPreset, onlineModel),
    };
  });
}

export async function getHarnessStatus(profile) {
  const file = getHarnessProfilePath(profile);
  const installed = await fs.access(path.join(path.dirname(file), "cordis.yml")).then(() => true, () => false);
  const document = parsePatch(await readPatch(file));
  const provider = pluginConfig(document, PI_AI)?.getIn(["providers", PROVIDER], true);
  const allowed = pluginConfig(document, SUBAGENT_SETTINGS)?.get("allowedModels", true);
  return {
    installed,
    profile,
    configPath: file,
    hasAPIRouter: isMap(provider),
    baseUrl: provider?.get?.("baseURL") || null,
    modelCount: provider?.get?.("models", true)?.items?.length || 0,
    subagentModelCount: allowed?.items?.filter((entry) => entry.get?.("provider") === PROVIDER).length || 0,
  };
}

export function updateHarnessPatch(source, models, { baseUrl } = {}) {
  if (!models.length) throw new Error("No APIRouter models are available to sync");
  const document = parsePatch(source);
  const providers = ensureMap(document, pluginConfig(document, PI_AI, true), "providers");
  if (!providers.has(PROVIDER) && !baseUrl) throw new Error("Configure the APIRouter endpoint for this profile first");
  const provider = ensureMap(document, providers, PROVIDER);
  if (!provider.has("api")) provider.set("api", "openai-completions");
  if (!provider.has("displayName")) provider.set("displayName", "APIRouter");
  if (!provider.has("apiKeyEnv")) provider.set("apiKeyEnv", "APIROUTER_API_KEY");
  if (baseUrl) provider.set("baseURL", baseUrl);

  const previous = provider.get("models", true);
  if (previous && !isSeq(previous)) throw new Error('DeepSeek Harness "models" needs a YAML list');
  const byId = new Map(previous?.items.filter(isMap).map((entry) => [entry.get("id"), entry]));
  const rows = previous || document.createNode([]);
  rows.items = models.map((model) => {
    const row = byId.get(model.id) || document.createNode({});
    for (const [key, value] of Object.entries(model)) row.set(key, value);
    return row;
  });
  provider.set("models", rows);

  const subagent = pluginConfig(document, SUBAGENT_SETTINGS, true);
  const allowed = subagent.get("allowedModels", true);
  if (allowed && !isSeq(allowed)) throw new Error('DeepSeek Harness "allowedModels" needs a YAML list');
  const routes = allowed || document.createNode([]);
  routes.items = routes.items.filter((entry) => entry.get?.("provider") !== PROVIDER);
  for (const { id } of models) routes.add({ provider: PROVIDER, model: id });
  subagent.set("allowedModels", routes);
  if (!subagent.has("enabled")) subagent.set("enabled", true);

  const selected = pluginConfig(document, DEFAULT_MODEL);
  if (selected?.get("provider") === PROVIDER) {
    const current = models.find(({ id }) => id === selected.get("model"));
    if (!current) selected.set("model", models[0].id);
    const effort = selected.get("reasoningEffort");
    if (effort && !current?.reasoningEfforts?.[effort]) selected.delete("reasoningEffort");
  }
  return document.toString();
}

export async function loadHarnessModelMetadata(availableModels) {
  const [codexModels, onlineCatalog] = await Promise.all([
    readCodexModelCache(),
    fs.readFile(CATALOG_RAW_FILE, "utf8").then(JSON.parse).catch(() => ({})),
  ]);
  return buildHarnessModels(availableModels, codexModels, onlineCatalog);
}

export async function syncHarnessModels(profile, availableModels, options) {
  const file = getHarnessProfilePath(profile);
  await fs.access(path.join(path.dirname(file), "cordis.yml"));
  const [source, models] = await Promise.all([readPatch(file), loadHarnessModelMetadata(availableModels)]);
  const updated = updateHarnessPatch(source, models, options);
  if (source !== updated) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, updated, { mode: 0o600 });
      if (await readPatch(file) !== source) throw new Error("DeepSeek Harness profile changed during sync. Retry sync.");
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  return getHarnessStatus(profile);
}
