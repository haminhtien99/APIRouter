import { describe, expect, it } from "vitest";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { getModelTargetFormat } from "../../open-sse/config/providerModels.js";

// Regression: Claude Code sends thinking effort "max" (its top level). When
// apirouter routes to an OpenAI-format provider, applyThinking() case "openai"
// must clamp "max"→"xhigh" because OpenAI's reasoning_effort enum has no "max"
// (L.openai caps at "xhigh"). Without the clamp, upstream returns HTTP 400
// "max effort not support". See open-sse/providers/thinkingLevels.js:10.
describe("applyThinking (openai): clamp max effort to xhigh", () => {
  it("client output_config.effort:\"max\" → reasoning_effort:\"xhigh\" (not \"max\")", () => {
    const body = { output_config: { effort: "max" } };
    const out = applyThinking(FORMATS.OPENAI, "gpt-5", body, "openai");
    expect(out.reasoning_effort).toBe("xhigh");
  });

  it("direct reasoning_effort:\"max\" clamped to \"xhigh\"", () => {
    const body = { reasoning_effort: "max" };
    const out = applyThinking(FORMATS.OPENAI, "gpt-5", body, "openai");
    expect(out.reasoning_effort).toBe("xhigh");
  });

  it("\"xhigh\" passes through unchanged (highest valid OpenAI level)", () => {
    const body = { reasoning_effort: "xhigh" };
    const out = applyThinking(FORMATS.OPENAI, "gpt-5", body, "openai");
    expect(out.reasoning_effort).toBe("xhigh");
  });

  it("\"high\" passes through unchanged", () => {
    const body = { reasoning_effort: "high" };
    const out = applyThinking(FORMATS.OPENAI, "gpt-5", body, "openai");
    expect(out.reasoning_effort).toBe("high");
  });

  it("max budget (thinking.budget_tokens:128000) → reasoning_effort:\"xhigh\" (budgetToLevel caps at xhigh)", () => {
    const body = { thinking: { type: "enabled", budget_tokens: 128000 } };
    const out = applyThinking(FORMATS.OPENAI, "gpt-5", body, "openai");
    expect(out.reasoning_effort).toBe("xhigh");
  });
});

it("routes GPT-6.2 tool calls through OpenAI Responses and keeps its supported effort", () => {
  const model = "gpt-6.2-sol";
  const target = getModelTargetFormat("openai", model);
  const executor = new DefaultExecutor("openai");
  const request = translateRequest(FORMATS.OPENAI, target, model, {
    messages: [{ role: "user", content: "hello" }],
    tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
    tool_choice: { type: "function", function: { name: "lookup" } },
    reasoning_effort: "max",
    temperature: 0.7,
  }, true, {}, "openai");
  const body = executor.transformRequest(model, request);

  expect(executor.buildUrl(model, true)).toBe("https://api.openai.com/v1/responses");
  expect(executor.buildUrl("gpt-5", true)).toBe("https://api.openai.com/v1/chat/completions");
  expect(body.tools[0]).toMatchObject({ type: "function", name: "lookup" });
  expect(body.tool_choice).toEqual({ type: "function", name: "lookup" });
  expect(body.reasoning.effort).toBe("max");
  expect(body).not.toHaveProperty("reasoning_effort");
  expect(body).not.toHaveProperty("temperature");
});
