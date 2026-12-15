import { createOpenAI } from "@ai-sdk/openai";
import type { Call } from "../ask.ts";

export const key = "OPENAI_API_KEY";
export const model = (id: string, fetch?: typeof globalThis.fetch) => createOpenAI({ fetch })(id);
export const options = (call: Call) => ({
  openai: { store: false, reasoningEffort: call.thinking ? call.effort : "none" },
});
export const systemOptions = undefined;
export const imageTokens = (width: number, height: number) => Math.ceil(Math.ceil(width / 32) * Math.ceil(height / 32) * 1.2);
