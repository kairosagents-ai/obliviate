import { createAnthropic } from "@ai-sdk/anthropic";
import type { Call } from "../ask.ts";

export const key = "ANTHROPIC_API_KEY";
export const model = (id: string, fetch?: typeof globalThis.fetch) => createAnthropic({ fetch })(id);

export const options = (call: Call) => ({
  anthropic: { effort: call.effort, structuredOutputMode: "outputFormat", ...(call.thinking ? { thinking: { type: "adaptive" } } : {}) },
});

export const systemOptions = { anthropic: { cacheControl: { type: "ephemeral" } } };

export const imageTokens = (width: number, height: number) => {
  const s = Math.min(1, 1568 / Math.max(width, height), Math.sqrt(1_150_000 / (width * height)));
  return Math.ceil((width * s * height * s) / 750);
};
