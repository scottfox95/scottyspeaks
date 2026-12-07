// Turning local polish on from anywhere (onboarding, the background polish
// download) goes through here, so the provider is always the model's family id
// ("qwen", "granite", …). The Settings picker matches reasoningProvider
// against family ids; the old onboarding wrote "local", which the picker
// silently replaced with a cloud provider, turning polish off (SS3 bug 1).
import modelData from "../models/modelRegistryData.json";
import { DEFAULT_POLISH_PROVIDER } from "./localFirstDefaults";

interface LocalProvider {
  id: string;
  models: Array<{ id: string }>;
}

export function localFamilyFor(modelId: string): string | null {
  const providers = (modelData as { localProviders: LocalProvider[] }).localProviders;
  for (const provider of providers) {
    if (provider.models.some((model) => model.id === modelId)) return provider.id;
  }
  return null;
}

export interface PolishSettingsTarget {
  setUseReasoningModel: (value: boolean) => void;
  setReasoningModel: (value: string) => void;
  setReasoningProvider: (value: string) => void;
}

export function enableLocalPolish(store: PolishSettingsTarget, modelId: string): void {
  store.setReasoningModel(modelId);
  store.setReasoningProvider(localFamilyFor(modelId) ?? DEFAULT_POLISH_PROVIDER);
  store.setUseReasoningModel(true);
}
