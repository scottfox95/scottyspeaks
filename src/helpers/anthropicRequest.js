// Builds the Messages API body for the Anthropic reasoning path.
//
// Claude 4.x accepts `temperature` and runs without thinking unless asked.
// The 5.x models differ, and each difference is a 400 or an empty reply:
// - sampling parameters (`temperature`) are rejected;
// - thinking is on by default, so the first content block may be a
//   thinking block and thinking tokens count against `max_tokens`.
// Dictation cleanup wants a fast, direct rewrite, so thinking is turned off
// where the model allows it and kept as small as possible where it doesn't.

const CLAUDE_5_PATTERN = /^claude-(opus|sonnet|haiku)-5(?:-|$)/;

// Opus 5.5 can't disable thinking; leave room for it so the answer fits.
const OPUS_5_MIN_MAX_TOKENS = 2048;

function isClaude5(modelId) {
  return CLAUDE_5_PATTERN.test(String(modelId || ""));
}

function buildAnthropicRequest({ modelId, text, systemPrompt, maxTokens, temperature }) {
  const max = maxTokens || Math.max(100, Math.min(text.length * 2, 4096));
  const body = {
    model: modelId,
    messages: [{ role: "user", content: text }],
    system: systemPrompt || "",
    max_tokens: max,
  };

  if (!isClaude5(modelId)) {
    body.temperature = temperature || 0.3;
    return body;
  }

  const family = CLAUDE_5_PATTERN.exec(modelId)[1];
  if (family === "sonnet") {
    // Sonnet 5.5 rejects `disabled`; `between_tools` is its thinking-off mode.
    body.thinking = { type: "between_tools" };
  } else if (family === "haiku") {
    body.thinking = { type: "disabled" };
  } else {
    // Opus 5.5: thinking can't be turned off; lowest effort keeps it short.
    body.output_config = { effort: "low" };
    body.max_tokens = Math.max(max, OPUS_5_MIN_MAX_TOKENS);
  }
  return body;
}

// Thinking blocks can come first on 5.x; take the text blocks only.
function extractAnthropicText(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  return blocks
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
    .trim();
}

module.exports = { buildAnthropicRequest, extractAnthropicText, isClaude5 };
