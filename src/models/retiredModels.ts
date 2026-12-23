// Moves saved model choices off models their provider has switched off.
//
// Runs on every launch, before the settings store reads storage (see
// settingsStore.ts), so a restored settings archive is covered too. Kept free
// of settingsStore and ModelRegistry imports: both load after this.
import registry from "./modelRegistryData.json";
import { DEFAULT_POLISH_MODEL, DEFAULT_POLISH_PROVIDER } from "../stores/localFirstDefaults";

type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Cloud text models this app offered and has since dropped, with the provider's
 * own recommended replacement where it names one. Ids missing here move to
 * their vendor's first model instead. Sources (checked 2026-12-22): OpenAI,
 * Groq, Gemini and Anthropic deprecation pages.
 */
export const RETIRED_REASONING_MODELS: Readonly<Record<string, string>> = {
  // OpenAI
  "gpt-5-mini": "gpt-6.1-terra",
  "gpt-5-nano": "gpt-6-luna",
  "gpt-4.1": "gpt-6-luna",
  "gpt-4.1-mini": "gpt-6-luna",
  "gpt-4.1-nano": "gpt-6-luna",
  // Groq
  "qwen/qwen3-32b": "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile": "openai/gpt-oss-120b",
  "llama-3.1-8b-instant": "openai/gpt-oss-20b",
  "meta-llama/llama-4-scout-17b-16e-instruct": "openai/gpt-oss-120b",
  "meta-llama/llama-4-maverick-17b-128e-instruct": "openai/gpt-oss-120b",
  "groq/compound": "openai/gpt-oss-120b",
  "groq/compound-mini": "openai/gpt-oss-20b",
  "moonshotai/kimi-k2-instruct": "openai/gpt-oss-120b",
  "moonshotai/kimi-k2-instruct-0905": "openai/gpt-oss-120b",
  "gemma2-9b-it": "openai/gpt-oss-20b",
  "mixtral-8x7b-32768": "openai/gpt-oss-120b",
  "llama3-70b-8192": "openai/gpt-oss-120b",
  "llama3-8b-8192": "openai/gpt-oss-20b",
  // Gemini
  "gemini-3-pro-preview": "gemini-3.1-pro-preview",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.0-flash": "gemini-3.5-flash-lite",
  // Anthropic
  "claude-sonnet-4-5": "claude-sonnet-5-5",
  "claude-opus-4-5": "claude-opus-5-5",
};

/** OpenAI turns all of these off on 2027-02-26. */
export const RETIRED_TRANSCRIPTION_MODELS: Readonly<Record<string, string>> = {
  "whisper-1": "gpt-transcribe",
  "gpt-4o-transcribe": "gpt-transcribe",
  "gpt-4o-mini-transcribe": "gpt-transcribe",
  "gpt-4o-transcribe-diarize": "gpt-transcribe",
};

export const DEFAULT_TRANSCRIPTION_MODELS: Readonly<Record<string, string>> = {
  openai: "gpt-transcribe",
  groq: "whisper-large-v3-turbo",
  mistral: "voxtral-mini-latest",
};

const own = (map: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

const onHost = (url: string, host: string): boolean => {
  try {
    const { hostname } = new URL(url);
    return hostname === host || hostname.endsWith(`.${host}`);
  } catch {
    return false;
  }
};

/**
 * Includes regional addresses such as eu.api.openai.com. A blank custom address
 * falls back to OpenAI, so it counts as OpenAI here.
 */
export function isOpenAIAddress(url?: string | null): boolean {
  const trimmed = (url || "").trim();
  return !trimmed || onHost(trimmed, "api.openai.com");
}

const providers = [...registry.cloudProviders, ...registry.localProviders];
const ownerOf = (model: string): string | undefined =>
  providers.find((entry) => entry.models.some((candidate) => candidate.id === model))?.id;

/** The vendor an id we no longer know belongs to, going by its name. */
const vendorOf = (model: string): string | undefined => {
  if (/^claude-/i.test(model)) return "anthropic";
  if (/^gemini-/i.test(model)) return "gemini";
  if (/^(gpt-\d|o\d)/i.test(model)) return "openai";
  return undefined;
};

/**
 * The transcription model to actually request. A custom address keeps whatever
 * the person typed ("whisper-1" is what most self-hosted servers answer to),
 * unless that address is OpenAI itself.
 */
export function resolveTranscriptionModel(
  provider: string,
  model?: string | null,
  baseUrl?: string | null
): string {
  const saved = (model || "").trim();
  if (provider === "custom") {
    if (!isOpenAIAddress(baseUrl)) return saved || "whisper-1";
    return own(RETIRED_TRANSCRIPTION_MODELS, saved) || saved || DEFAULT_TRANSCRIPTION_MODELS.openai;
  }
  const known = registry.transcriptionProviders.find((entry) => entry.id === provider);
  if (known?.models.some((entry) => entry.id === saved)) return saved;
  return own(DEFAULT_TRANSCRIPTION_MODELS, provider) || DEFAULT_TRANSCRIPTION_MODELS.openai;
}

/** The text model (and provider) a saved choice should use now. */
export function resolveReasoningChoice(
  provider: string,
  model: string,
  baseUrl?: string | null
): { provider: string; model: string } {
  const saved = model.trim();
  if (provider === "custom") {
    // Someone else's server may still run any of these; the vendor's own won't.
    const vendor = isOpenAIAddress(baseUrl)
      ? "openai"
      : onHost((baseUrl || "").trim(), "api.groq.com")
        ? "groq"
        : undefined;
    const replacement = own(RETIRED_REASONING_MODELS, saved);
    const moves = !!vendor && !!replacement && ownerOf(replacement) === vendor;
    return { provider, model: moves ? replacement : saved };
  }

  // The provider follows the model: Settings shows nothing selected otherwise.
  const current = own(RETIRED_REASONING_MODELS, saved) || saved;
  const owner = ownerOf(current);
  if (owner) return { provider: owner, model: current };

  // Not in any list we know: an id the picker can't show and the app can't run.
  const vendor = vendorOf(saved) || provider;
  const cloud = registry.cloudProviders.find((entry) => entry.id === vendor);
  if (cloud) return { provider: cloud.id, model: cloud.models[0].id };
  return { provider: DEFAULT_POLISH_PROVIDER, model: DEFAULT_POLISH_MODEL };
}

/**
 * Rewrites saved choices in place. An empty or missing choice is left alone:
 * the store's defaults handle it. Returns the storage keys that changed.
 */
export function migrateRetiredModels(storage: SettingsStorage): string[] {
  const changed: string[] = [];
  const write = (key: string, before: string | null, after: string) => {
    if (before === after) return;
    storage.setItem(key, after);
    changed.push(key);
  };

  const transcriptionModel = storage.getItem("cloudTranscriptionModel");
  if (transcriptionModel?.trim()) {
    write(
      "cloudTranscriptionModel",
      transcriptionModel,
      resolveTranscriptionModel(
        storage.getItem("cloudTranscriptionProvider") || "openai",
        transcriptionModel,
        storage.getItem("cloudTranscriptionBaseUrl")
      )
    );
  }

  const reasoningModel = storage.getItem("reasoningModel");
  if (reasoningModel?.trim()) {
    const provider = storage.getItem("reasoningProvider");
    const next = resolveReasoningChoice(
      provider || DEFAULT_POLISH_PROVIDER,
      reasoningModel,
      storage.getItem("cloudReasoningBaseUrl")
    );
    write("reasoningModel", reasoningModel, next.model);
    if (provider) write("reasoningProvider", provider, next.provider);
  }
  return changed;
}
