const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildAnthropicRequest,
  extractAnthropicText,
} = require("../src/helpers/anthropicRequest");

const base = { text: "so um fix this", systemPrompt: "Clean up.", maxTokens: 300 };

test("Claude 4.x keeps temperature and no thinking settings", () => {
  const body = buildAnthropicRequest({ ...base, modelId: "claude-sonnet-4-6", temperature: 0.2 });
  assert.equal(body.temperature, 0.2);
  assert.equal(body.thinking, undefined);
  assert.equal(body.max_tokens, 300);
});

test("Claude 5.5 models never send temperature", () => {
  for (const modelId of ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"]) {
    const body = buildAnthropicRequest({ ...base, modelId, temperature: 0.3 });
    assert.equal("temperature" in body, false, modelId);
  }
});

test("thinking is turned off the way each 5.5 model accepts", () => {
  assert.deepEqual(buildAnthropicRequest({ ...base, modelId: "claude-sonnet-5-5" }).thinking, {
    type: "between_tools",
  });
  assert.deepEqual(buildAnthropicRequest({ ...base, modelId: "claude-haiku-5-5" }).thinking, {
    type: "disabled",
  });
  const opus = buildAnthropicRequest({ ...base, modelId: "claude-opus-5-5" });
  assert.equal(opus.thinking, undefined);
  assert.deepEqual(opus.output_config, { effort: "low" });
  assert.equal(opus.max_tokens, 2048);
});

test("reply text skips thinking blocks", () => {
  const text = extractAnthropicText({
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text: " Fix this. " },
    ],
  });
  assert.equal(text, "Fix this.");
  assert.equal(extractAnthropicText({}), "");
});
