import { APICallError, Output, StreamProviderError, jsonSchema, streamText } from "ai";
import { readFileSync } from "node:fs";

(globalThis as any).AI_SDK_LOG_WARNINGS = false;

export type Part = { type: "text"; text: string } | { type: "image"; png: Buffer };
export type Msg = { role: "user" | "assistant"; content: string | Part[] };
export type Call = { model: string; system: string; messages: Msg[]; schema: object; effort: string; thinking: boolean; maxTokens: number; cache?: boolean };
export type Used = { model: string; input: number; cache_read: number; cache_write: number; output: number; cost: number };
type Price = { in: number; out: number; read: number; write: number };
type Provider = { key: string; model: (id: string, fetch?: typeof globalThis.fetch) => any; options: (call: Call) => any; systemOptions?: any; imageTokens: (width: number, height: number) => number };

export class CutOff extends Error {
  usage: Used;
  constructor(usage: Used) { super("max_tokens: the answer hit the output limit"); this.usage = usage; }
}

const PRICES: Record<string, Price> = JSON.parse(readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const API_RETRIES = 12, DROP_TRIES = 4, DROP_WAIT_MS = 5000, TIMEOUT_MS = 600_000;

const split = (model: string) => {
  const m = /^([a-z0-9-]+):(.+)$/.exec(model);
  if (!m) throw new Error(`model must be written provider:model, got ${JSON.stringify(model)}`);
  return { provider: m[1], id: m[2] };
};

export const priceOf = (model: string): Price => {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model} in engine/prices.json`);
  return p;
};

const providers = new Map<string, Promise<Provider>>();
const providerOf = (name: string) => {
  if (!providers.has(name)) providers.set(name, import(`./providers/${name}.ts`).catch(() => { throw new Error(`no provider file for ${name}: engine/lib/providers/${name}.ts`); }));
  return providers.get(name)!;
};

const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
const textOf = (call: Call) => call.system + call.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""))).join("");

export const estimate = async (call: Call) => {
  const { provider } = split(call.model), p = await providerOf(provider);
  const images = call.messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content.filter((x): x is Extract<Part, { type: "image" }> => x.type === "image")));
  const tokens = Math.ceil(textOf(call).length / 4) + images.reduce((a, im) => { const { width, height } = pngSize(im.png); return a + p.imageTokens(width, height); }, 0);
  return { tokens, cost: (tokens * priceOf(call.model).in) / 1e6 };
};

export const models = async () => Promise.all(Object.entries(PRICES).map(async ([id, price]) => {
  const { key } = await providerOf(split(id).provider);
  return { id, key, ready: !!process.env[key], price };
}));

const usedOf = (model: string, u: any): Used => {
  const read = u.inputTokenDetails?.cacheReadTokens ?? 0, write = u.inputTokenDetails?.cacheWriteTokens ?? 0;
  const input = u.inputTokenDetails?.noCacheTokens ?? Math.max(0, (u.inputTokens ?? 0) - read - write), output = u.outputTokens ?? 0, pr = priceOf(model);
  return { model, input, cache_read: read, cache_write: write, output, cost: (input * pr.in + output * pr.out + read * pr.read + write * pr.write) / 1e6 };
};

const once = async (call: Call, fetch?: typeof globalThis.fetch) => {
  const { provider, id } = split(call.model), p = await providerOf(provider);
  priceOf(call.model);
  if (!process.env[p.key]) throw new Error(`${p.key} is not set: ${call.model} needs it`);
  const r = streamText({
    model: p.model(id, fetch),
    system: { role: "system", content: call.system, providerOptions: call.cache === false ? undefined : p.systemOptions },
    messages: call.messages.map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : m.content.map((x) => (x.type === "text" ? x : { type: "file", data: x.png, mediaType: "image/png" })) })) as any,
    output: Output.object({ schema: jsonSchema(call.schema as any) }),
    maxOutputTokens: call.maxTokens,
    maxRetries: 0,
    providerOptions: p.options(call),
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    onError: () => {},
  });
  let error: unknown, finish: string | undefined;
  for await (const part of r.fullStream) {
    if (part.type === "error") error ??= part.error;
    else if (part.type === "finish") finish = part.finishReason;
  }
  if (error) throw error;
  const usage = usedOf(call.model, await r.usage);
  if (finish === "length") throw new CutOff(usage);
  if (finish === "content-filter") throw new Error(`refused: ${call.model} declined to answer`);
  if (finish !== "stop") throw new Error(`the answer ended with finish reason ${finish}`);
  let data: any;
  try { data = await r.output; } catch { throw new Error(`the answer from ${call.model} is not JSON for the schema`); }
  if (data == null) throw new Error(`empty answer from ${call.model}`);
  return { data, usage };
};

const retryAfterMs = (headers?: Record<string, string>) => {
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  let ms = parseFloat(h["retry-after-ms"] ?? "");
  if (Number.isNaN(ms) && h["retry-after"]) { const s = parseFloat(h["retry-after"]); ms = Number.isNaN(s) ? Date.parse(h["retry-after"]) - Date.now() : s * 1000; }
  return ms > 0 && ms <= 2 ** 31 - 1 ? ms : undefined;
};

const kindOf = (e: unknown): "api" | "drop" | "fatal" => {
  if (APICallError.isInstance(e)) {
    if (e.statusCode === 200) return "drop";
    const should = Object.entries(e.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === "x-should-retry")?.[1];
    if (should === "true") return "api";
    if (should === "false") return "fatal";
    const s = e.statusCode;
    return s === undefined || s === 408 || s === 409 || s === 429 || s >= 500 ? "api" : "fatal";
  }
  if (StreamProviderError.isInstance(e)) return "drop";
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return "api";
  return "fatal";
};

export const ask = async (call: Call, opts: { fetch?: typeof globalThis.fetch; waitScale?: number } = {}) => {
  const scale = opts.waitScale ?? 1;
  for (let retries = 0, drops = 0; ; ) {
    try { return await once(call, opts.fetch); }
    catch (e) {
      const kind = kindOf(e);
      if (kind === "api" && retries < API_RETRIES) {
        const wait = retryAfterMs(APICallError.isInstance(e) ? e.responseHeaders : undefined) ?? Math.min(0.5 * 2 ** retries, 8) * 1000 * (1 - Math.random() * 0.25);
        retries++;
        await new Promise((r) => setTimeout(r, wait * scale));
        continue;
      }
      if (kind === "drop" && ++drops < DROP_TRIES) {
        console.log(`stream dropped (${(e as Error).message}), try ${drops + 1} of ${DROP_TRIES}`);
        await new Promise((r) => setTimeout(r, DROP_WAIT_MS * drops * scale));
        continue;
      }
      throw e;
    }
  }
};
