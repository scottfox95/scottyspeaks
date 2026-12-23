// Saved choices whose model is gone: launch the real settings store, audio
// manager and cleanup service on that storage, and talk to stand-in providers
// that refuse retired models and enforce the documented request shapes.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const registry = require("../src/models/modelRegistryData.json");

const bundle = esbuild.buildSync({
  stdin: {
    contents: `
      export { default as AudioManager } from "./src/helpers/audioManager.js";
      export { default as ReasoningService } from "./src/services/ReasoningService";
      export { useSettingsStore } from "./src/stores/settingsStore";
      export { getModelProvider, getAllReasoningModels } from "./src/models/ModelRegistry";
      export * from "./src/models/retiredModels";
    `,
    resolveDir: root,
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  loader: { ".svg": "text", ".png": "text", ".css": "empty" },
  logLevel: "silent",
}).outputFiles[0].text;

const live = {
  text: new Set(registry.cloudProviders.flatMap((p) => p.models.map((m) => m.id))),
  speech: new Set(registry.transcriptionProviders.flatMap((p) => p.models.map((m) => m.id))),
};
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Every provider's public API, as far as this app uses it. */
function provider(requests) {
  return async (url, init = {}) => {
    const { hostname, pathname } = new URL(url);
    if (init.body instanceof FormData) {
      const fields = [...init.body.entries()].filter(([name]) => name !== "file");
      const model = init.body.get("model");
      requests.push({ hostname, pathname, model, fields });
      if (hostname === "speech.example.test") return json(200, { text: "hello there" });
      if (!live.speech.has(model)) return json(404, { error: { message: "model_not_found" } });
      if (model === "gpt-transcribe") {
        if (init.body.has("language")) return json(400, { error: { message: "use languages" } });
        if (init.body.getAll("keywords[]").some((word) => !word || /[<>\r\n]/.test(word)))
          return json(400, { error: { message: "bad keyword" } });
        if (init.body.getAll("languages[]").includes("mi"))
          return json(400, { error: { message: "unsupported language" } });
        if (init.body.get("stream") !== "true") return json(200, { text: "hello there" });
        const events = [
          { type: "transcript.text.delta", delta: "hello " },
          { type: "transcript.text.done", text: "hello there" },
        ];
        return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return json(200, { text: "hello there" });
    }
    const body = JSON.parse(init.body);
    requests.push({ hostname, pathname, model: body.model, body });
    const gemini = /models\/([^:]+):/.exec(pathname);
    const model = gemini ? gemini[1] : body.model;
    if (hostname !== "text.example.test" && !live.text.has(model))
      return json(404, { error: { message: "model_not_found" } });
    if (gemini)
      return json(200, { candidates: [{ content: { parts: [{ text: "Cleaned." }] } }] });
    if (pathname.endsWith("/responses"))
      return json(200, {
        output: [{ type: "message", content: [{ type: "output_text", text: "Cleaned." }] }],
      });
    return json(200, { choices: [{ message: { content: "Cleaned." } }] });
  };
}

// Each launch starts a cache timer that would keep this process alive.
const launched = [];
test.after(() => launched.forEach((app) => app.ReasoningService.destroy()));

/** One app launch on `saved` storage. */
function launch(saved = {}, api = {}) {
  const values = new Map(Object.entries({ localFirstDefaultsMigrated: "1", ...saved }));
  const localStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  const requests = [];
  const key = async () => "test-value";
  const window = {
    localStorage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    location: { search: "", href: "http://localhost/" },
    electronAPI: {
      getOpenAIKey: key,
      getGroqKey: key,
      getGeminiKey: key,
      getMistralKey: key,
      getCustomTranscriptionKey: key,
      getCustomReasoningKey: key,
      processAnthropicReasoning: async (_text, model) => {
        requests.push({ hostname: "api.anthropic.com", model });
        return live.text.has(model)
          ? { success: true, text: "Cleaned." }
          : { success: false, error: "model_not_found" };
      },
      ...api,
    },
  };
  const module = { exports: {} };
  new Function("module", "exports", "require", "window", "localStorage", "fetch", bundle)(
    module,
    module.exports,
    require,
    window,
    localStorage,
    provider(requests)
  );
  const app = module.exports;
  launched.push(app);
  const audio =Object.create(app.AudioManager.prototype);
  Object.assign(audio, {
    context: "dictation",
    cachedApiKey: null,
    skipReasoning: true,
    onStateChange() {},
  });
  audio.isReasoningAvailable = async () => false;
  const speak = () =>
    audio.processWithOpenAIAPI(new Blob([new Uint8Array(64)], { type: "audio/webm" }), {
      durationSeconds: 5,
    });
  const clean = () => {
    const { reasoningModel } = app.useSettingsStore.getState();
    return app.ReasoningService.processText("some dictated words", reasoningModel, null, {
      systemPrompt: "Clean this up.",
      provider: app.getModelProvider(reasoningModel),
      baseUrl: app.useSettingsStore.getState().cloudReasoningBaseUrl,
    });
  };
  return { app, audio, requests, values, speak, clean };
}

const { app: models } = launch();
const providerOf = (id) => {
  const next = models.RETIRED_REASONING_MODELS[id];
  return registry.cloudProviders.find((p) => p.models.some((m) => m.id === next))?.id;
};

test("no replacement is itself retired or missing from the list", () => {
  for (const [old, next] of Object.entries(models.RETIRED_REASONING_MODELS)) {
    assert.ok(live.text.has(next), `${old} → ${next}`);
    assert.ok(!live.text.has(old), `${old} is still offered`);
  }
  for (const [old, next] of Object.entries(models.RETIRED_TRANSCRIPTION_MODELS)) {
    assert.ok(live.speech.has(next), `${old} → ${next}`);
    assert.ok(!live.speech.has(old), `${old} is still offered`);
  }
  for (const [id, next] of Object.entries(models.DEFAULT_TRANSCRIPTION_MODELS))
    assert.ok(
      registry.transcriptionProviders.find((p) => p.id === id).models.some((m) => m.id === next)
    );
});

for (const old of Object.keys(models.RETIRED_REASONING_MODELS)) {
  test(`saved text model ${old} cleans up a dictation without an error`, async () => {
    const h = launch({ reasoningProvider: providerOf(old), reasoningModel: old });
    assert.equal(await h.clean(), "Cleaned.");
    assert.equal(h.requests.length, 1, "first request succeeds; no retry or fallback");
    assert.equal(h.values.get("reasoningModel"), models.RETIRED_REASONING_MODELS[old]);
    assert.equal(h.values.get("reasoningProvider"), providerOf(old));
  });
}

for (const old of ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]) {
  test(`saved speech model ${old} transcribes without an error`, async () => {
    const h = launch({ cloudTranscriptionProvider: "openai", cloudTranscriptionModel: old });
    assert.equal((await h.speak()).text, "hello there");
    assert.deepEqual(
      h.requests.map((r) => r.model),
      ["gpt-transcribe"]
    );
    assert.equal(h.values.get("cloudTranscriptionModel"), "gpt-transcribe");
  });
}

test("the move is stable: a second launch changes nothing", () => {
  const first = launch({
    reasoningProvider: "openai",
    reasoningModel: "gpt-4.1",
    cloudTranscriptionModel: "whisper-1",
  });
  const before = Object.fromEntries(first.values);
  assert.deepEqual(Object.fromEntries(launch(before).values), before);
});

test("choices that still exist, and unset ones, are left alone", () => {
  for (const p of [...registry.cloudProviders, ...registry.localProviders])
    for (const m of p.models) {
      const h = launch({ reasoningProvider: p.id, reasoningModel: m.id });
      assert.equal(h.values.get("reasoningModel"), m.id);
      assert.equal(h.values.get("reasoningProvider"), p.id);
    }
  for (const p of registry.transcriptionProviders)
    for (const m of p.models) {
      const h = launch({ cloudTranscriptionProvider: p.id, cloudTranscriptionModel: m.id });
      assert.equal(h.audio.getTranscriptionModel(), m.id);
    }
  const empty = launch({ reasoningModel: "", reasoningProvider: "openai" });
  assert.equal(empty.values.get("reasoningModel"), "");
  assert.equal(launch().values.has("cloudTranscriptionModel"), false);
});

test("an id we have never heard of moves to its provider's first model", () => {
  const cloud = launch({ reasoningProvider: "gemini", reasoningModel: "gemini-1.0-lost" });
  assert.equal(cloud.values.get("reasoningModel"), registry.cloudProviders[2].models[0].id);
  const local = launch({ reasoningProvider: "mistral", reasoningModel: "mistral-7b-instruct-v0.3-q4_k_m" });
  assert.equal(local.values.get("reasoningModel"), "qwen3-4b-instruct-2507-q4_k_m");
  assert.equal(local.values.get("reasoningProvider"), "qwen");
});

test("the saved provider follows the model, so Settings shows it selected", () => {
  const cases = [
    ["openai", "llama-3.3-70b-versatile", "groq", "openai/gpt-oss-120b"],
    ["openai", "claude-sonnet-4-5", "anthropic", "claude-sonnet-5-5"],
    ["openai", "claude-3-5-sonnet-20241022", "anthropic", "claude-sonnet-5-5"],
    ["groq", "gpt-4o", "openai", "gpt-6.1-terra"],
  ];
  for (const [reasoningProvider, reasoningModel, owner, next] of cases) {
    const h = launch({ reasoningProvider, reasoningModel });
    assert.equal(h.values.get("reasoningProvider"), owner);
    assert.equal(h.values.get("reasoningModel"), next);
  }
  // The oldest installs saved a model and no provider.
  const old = launch({ reasoningModel: "claude-sonnet-4-5", localFirstDefaultsMigrated: "0" });
  assert.equal(old.values.get("reasoningProvider"), "anthropic");
});

test("a rejected custom address goes to OpenAI with a model OpenAI has", async () => {
  const h = launch({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionBaseUrl: "http://speech.example.test/v1",
    cloudTranscriptionModel: "whisper-1",
  });
  assert.equal((await h.speak()).text, "hello there");
  assert.equal(h.requests[0].hostname, "api.openai.com");
  assert.equal(h.requests[0].model, "gpt-transcribe");
});

test("vendor addresses typed by hand count as the vendor", () => {
  const { resolveReasoningChoice: text, resolveTranscriptionModel: speech } = models;
  assert.equal(speech("custom", "whisper-1", "https://eu.api.openai.com/v1"), "gpt-transcribe");
  assert.equal(text("custom", "gpt-4.1", "https://eu.api.openai.com/v1").model, "gpt-6-luna");
  const groq = "https://api.groq.com/openai/v1";
  assert.equal(text("custom", "llama-3.1-8b-instant", groq).model, "openai/gpt-oss-20b");
  assert.equal(text("custom", "gpt-4.1", groq).model, "gpt-4.1");
});

test("someone's own server keeps the model they typed", async () => {
  const h = launch({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionBaseUrl: "https://speech.example.test/v1",
    cloudTranscriptionModel: "whisper-1",
    preferredLanguage: "fr",
    customDictionary: JSON.stringify(["Aravo"]),
    reasoningProvider: "custom",
    cloudReasoningBaseUrl: "https://text.example.test/v1",
    reasoningModel: "gpt-4.1",
  });
  assert.equal((await h.speak()).text, "hello there");
  assert.deepEqual(h.requests[0].fields, [
    ["model", "whisper-1"],
    ["language", "fr"],
    ["prompt", "Aravo"],
  ]);
  assert.equal(await h.clean(), "Cleaned.");
  assert.equal(h.requests[1].model, "gpt-4.1");
  assert.equal(h.requests[1].body.reasoning, undefined);
});

test("a custom address that is really OpenAI moves too", async () => {
  const h = launch({
    cloudTranscriptionProvider: "custom",
    cloudTranscriptionBaseUrl: "https://api.openai.com/v1",
    cloudTranscriptionModel: "whisper-1",
    reasoningProvider: "custom",
    cloudReasoningBaseUrl: "https://api.openai.com/v1",
    reasoningModel: "gpt-4.1-mini",
  });
  assert.equal((await h.speak()).text, "hello there");
  assert.equal(await h.clean(), "Cleaned.");
  assert.equal(models.isOpenAIAddress("https://api.openai.com.example.test/v1"), false);
});

test("gpt-transcribe gets languages[] and one clean keyword per dictionary word", async () => {
  const h = launch({
    preferredLanguage: "zh-TW",
    customDictionary: JSON.stringify(["Aravo", "Six <Points>", "two\nlines", "Aravo", "<>"]),
  });
  await h.speak();
  assert.deepEqual(h.requests[0].fields, [
    ["model", "gpt-transcribe"],
    ["languages[]", "zh-tw"],
    ["keywords[]", "Aravo"],
    ["keywords[]", "Six  Points"],
    ["keywords[]", "two lines"],
    ["stream", "true"],
  ]);
  const auto = launch({ preferredLanguage: "auto" });
  await auto.speak();
  assert.deepEqual(auto.requests[0].fields, [
    ["model", "gpt-transcribe"],
    ["stream", "true"],
  ]);
});

test("a rejected hint costs one retry, not the dictation", async () => {
  const h = launch({ preferredLanguage: "mi" });
  assert.equal((await h.speak()).text, "hello there");
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.requests[1].fields, [
    ["model", "gpt-transcribe"],
    ["stream", "true"],
  ]);
});

test("cleanup asks each model for the least reasoning it accepts", async () => {
  const effort = async (provider, model) => {
    const h = launch({ reasoningProvider: provider, reasoningModel: model });
    await h.clean();
    return h.requests[0].body.reasoning?.effort ?? h.requests[0].body.reasoning_effort;
  };
  assert.equal(await effort("openai", "gpt-6.1-terra"), "none");
  assert.equal(await effort("openai", "gpt-6-luna"), "none");
  assert.equal(await effort("openai", "gpt-6.2-sol"), "low"); // rejects "none"
  assert.equal(await effort("openai", "gpt-5.2"), undefined);
  assert.equal(await effort("groq", "openai/gpt-oss-120b"), "low");
});

test("an install a retired model pushed onto the old endpoint comes back", async () => {
  const h = launch({
    reasoningProvider: "openai",
    reasoningModel: "gpt-5-mini",
    openAiEndpointPreference: JSON.stringify({ "https://api.openai.com/v1": "chat" }),
  });
  await h.clean();
  assert.equal(h.requests[0].pathname, "/v1/responses");
});

test("the wake-up uses the exact prompt the cleanup will use", async () => {
  const warmed = [];
  const h = launch(
    { reasoningProvider: "qwen", reasoningModel: "qwen3-4b-instruct-2507-q4_k_m" },
    {
      warmLocalReasoning: async (model, prompt) => warmed.push({ model, prompt }),
      processLocalReasoning: async (text, model, _agent, config) => {
        warmed.push({ model, prompt: config.systemPrompt });
        return { success: true, text };
      },
    }
  );
  h.audio.skipReasoning = false;
  const snapshot = await h.audio.snapshotCaptureSettings({ appName: "Notes" });
  h.audio.warmPolish(snapshot);
  await h.audio.processTranscription("please send the report to the whole team today", "test", {
    snapshot,
  });
  assert.equal(warmed.length, 2);
  assert.deepEqual(warmed[0], warmed[1]);
  assert.match(warmed[0].prompt, /Notes/);
});

test("nothing is woken when cleanup won't run locally", async () => {
  const cases = [
    { useReasoningModel: "false" },
    { dictationExact: "true" },
    { reasoningProvider: "openai", reasoningModel: "gpt-6-luna" },
  ];
  for (const saved of cases) {
    let calls = 0;
    const h = launch(saved, { warmLocalReasoning: async () => calls++ });
    h.audio.skipReasoning = false;
    h.audio.warmPolish(await h.audio.snapshotCaptureSettings({ appName: "Notes" }));
    assert.equal(calls, 0, JSON.stringify(saved));
  }
  // A warm-up that fails, or an older preload without it, changes nothing.
  for (const api of [{}, { warmLocalReasoning: () => Promise.reject(new Error("no model")) }]) {
    const h = launch({}, api);
    h.audio.skipReasoning = false;
    h.audio.warmPolish(await h.audio.snapshotCaptureSettings({ appName: "Notes" }));
  }
});

test("the speech engine is woken only when it is up and idle", async () => {
  const ParakeetServerManager = require("../src/helpers/parakeetServer");
  const manager = new ParakeetServerManager();
  const calls = [];
  manager.isCoreml = () => true;
  manager.coremlServer = {
    ready: false,
    pending: [],
    transcribe: async (samples) => {
      calls.push(samples.length);
      throw new Error("no speech");
    },
  };
  await manager.warm();
  manager.coremlServer.ready = true;
  manager.coremlServer.pending = [{}];
  await manager.warm();
  assert.equal(calls.length, 0);
  manager.coremlServer.pending = [];
  await manager.warm(); // a failure is swallowed
  assert.deepEqual(calls, [64000]);
});
