import { describe, expect, it } from "vitest";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { openaiToAntigravityRequest } from "../../open-sse/translator/request/openai-to-gemini.js";

const credentials = { projectId: "test-project", connectionId: "test-connection" };

describe("Antigravity chat envelope matches 9router upstream contract", () => {
  it.each(["gemini-3.8-flash-high", "gemini-3.8-flash-low", "claude-sonnet-4-6"])(
    "omits requestType in translated and final %s chat envelopes", (model) => {
      const body = openaiToAntigravityRequest(model, {
        messages: [{ role: "user", content: "hello" }],
      }, true, credentials);
      expect(body).not.toHaveProperty("requestType");
      const sent = new AntigravityExecutor().transformRequest(model, body, true, credentials);
      expect(sent).not.toHaveProperty("requestType");
      expect(sent.project).toBe("test-project");
      expect(sent.model).toBe(model);
      expect(sent.userAgent).toBe("antigravity");
      expect(sent.requestId).toMatch(/^agent\//);
      expect(sent.request.contents).not.toHaveLength(0);
    }
  );

  it.each(["agent", "search", "image_gen"])("does not leak incoming requestType %s into a chat request", (requestType) => {
    const body = {
      requestType,
      request: { contents: [{ role: "user", parts: [{ text: "hello" }] }] },
    };
    const sent = new AntigravityExecutor().transformRequest("gemini-3.8-flash-low", body, true, credentials);
    expect(sent).not.toHaveProperty("requestType");
  });

  it("preserves the separate image generation requestType", () => {
    const sent = new AntigravityExecutor().transformRequest("gemini-3.1-flash-image", {
      request: { contents: [{ role: "user", parts: [{ text: "Draw a tree" }] }] },
    }, true, credentials);
    expect(sent.requestType).toBe("image_gen");
  });
});
