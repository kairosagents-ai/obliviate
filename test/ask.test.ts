import assert from "node:assert/strict";
import { test } from "node:test";
import { APICallError } from "ai";
import { ask, CutOff, estimate, type Call } from "../engine/lib/ask.ts";

process.env.ANTHROPIC_API_KEY ??= "not-a-real-key";
const sse = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const head = (text: string) => [
  sse("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } } }),
  sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
  sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
];
const tail = (stop = "end_turn") => [
  sse("content_block_stop", { type: "content_block_stop", index: 0 }),
  sse("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 400 } }),
  sse("message_stop", { type: "message_stop" }),
];
const streamed = (parts: string[], cut?: Error) => new Response(new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); if (cut) c.error(cut); else c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
const failed = (status: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({ type: "error", error: { type: "x", message: `status ${status}` } }), { status, headers: { "content-type": "application/json", ...headers } });
const ok = '{"items":["a"]}';
const fetchOf = (answers: (() => Response)[]) => { let n = 0; return { fetch: (async () => answers[Math.min(n++, answers.length - 1)]()) as typeof fetch, calls: () => n }; };
const call: Call = { model: "anthropic:claude-haiku-5-5", system: "sys", messages: [{ role: "user", content: "hi" }], schema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } } }, effort: "low", thinking: true, maxTokens: 100 };

test("an answer comes back parsed, with its cost from prices.json", async () => {
  const { fetch } = fetchOf([() => streamed([...head(ok), ...tail()])]);
  const { data, usage } = await ask(call, { fetch, waitScale: 0 });
  assert.deepEqual(data, { items: ["a"] });
  assert.deepEqual(usage, { model: call.model, input: 1000, cache_read: 2000, cache_write: 0, output: 400, cost: (1000 * 0.1 + 400 * 0.5 + 2000 * 0.01) / 1e6 });
});

test("a connection that drops halfway through the answer is asked again", async () => {
  const { fetch, calls } = fetchOf([() => streamed(head(ok), new TypeError("terminated")), () => streamed([...head(ok), ...tail()])]);
  await ask(call, { fetch, waitScale: 0 });
  assert.equal(calls(), 2);
});

test("an error event in the middle of the stream is asked again", async () => {
  const { fetch, calls } = fetchOf([() => streamed([...head(ok), sse("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } })]), () => streamed([...head(ok), ...tail()])]);
  await ask(call, { fetch, waitScale: 0 });
  assert.equal(calls(), 2);
});

test("a dropped stream gives up after the fourth try", async () => {
  const { fetch, calls } = fetchOf([() => streamed(head(ok), new TypeError("terminated"))]);
  await assert.rejects(ask(call, { fetch, waitScale: 0 }));
  assert.equal(calls(), 4);
});

test("429, 529 and 500 are retried, and retry-after is waited out", async () => {
  const { fetch, calls } = fetchOf([() => failed(429, { "retry-after": "2" }), () => failed(529), () => failed(500), () => streamed([...head(ok), ...tail()])]);
  const t0 = Date.now();
  await ask(call, { fetch, waitScale: 0.01 });
  assert.equal(calls(), 4);
  assert.ok(Date.now() - t0 >= 20);
});

test("rate limits give up after 12 retries", async () => {
  const { fetch, calls } = fetchOf([() => failed(429)]);
  await assert.rejects(ask(call, { fetch, waitScale: 0 }), (e) => APICallError.isInstance(e) && e.statusCode === 429);
  assert.equal(calls(), 13);
});

test("a 400 is not asked again, and x-should-retry false wins over a 500", async () => {
  for (const r of [() => failed(400), () => failed(500, { "x-should-retry": "false" })]) {
    const { fetch, calls } = fetchOf([r]);
    await assert.rejects(ask(call, { fetch, waitScale: 0 }));
    assert.equal(calls(), 1);
  }
});

test("an answer cut at the output limit throws CutOff with what it spent", async () => {
  const { fetch, calls } = fetchOf([() => streamed([...head('{"items":["a"'), ...tail("max_tokens")])]);
  await assert.rejects(ask(call, { fetch, waitScale: 0 }), (e) => e instanceof CutOff && /max_tokens/.test(e.message) && e.usage.output === 400);
  assert.equal(calls(), 1);
});

test("a refusal and an answer that is not JSON stop the run without a retry", async () => {
  for (const [stop, text, why] of [["refusal", "", /refused/], ["end_turn", "not json", /not JSON/]] as const) {
    const { fetch, calls } = fetchOf([() => streamed([...head(text), ...tail(stop)])]);
    await assert.rejects(ask(call, { fetch, waitScale: 0 }), why);
    assert.equal(calls(), 1);
  }
});

test("a model without a price row or a provider file is refused before any call", async () => {
  const { fetch, calls } = fetchOf([() => streamed([...head(ok), ...tail()])]);
  await assert.rejects(ask({ ...call, model: "anthropic:claude-unknown" }, { fetch }), /no price for anthropic:claude-unknown/);
  await assert.rejects(ask({ ...call, model: "nope:model" }, { fetch }), /no provider file for nope/);
  await assert.rejects(ask({ ...call, model: "claude-haiku-5-5" }, { fetch }), /provider:model/);
  assert.equal(calls(), 0);
});

const openaiStream = (text: string) => streamed([
  { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-6-luna" } },
  { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
  { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1" } },
  { type: "response.completed", response: { incomplete_details: null, usage: { input_tokens: 3000, input_tokens_details: { cached_tokens: 2000 }, output_tokens: 400, output_tokens_details: { reasoning_tokens: 100 } } } },
].map((e) => `data: ${JSON.stringify(e)}\n\n`));

test("an OpenAI call is not stored, carries the effort, and counts cached tokens at the cache price", async () => {
  process.env.OPENAI_API_KEY ??= "not-a-real-key";
  const bodies: any[] = [];
  const fetch = (async (url: string, init: RequestInit) => { bodies.push({ url, ...JSON.parse(String(init.body)) }); return openaiStream(ok); }) as typeof globalThis.fetch;
  const { data, usage } = await ask({ ...call, model: "openai:gpt-6-luna" }, { fetch });
  await ask({ ...call, model: "openai:gpt-6-luna", thinking: false, effort: "high" }, { fetch });
  assert.deepEqual(data, { items: ["a"] });
  assert.deepEqual(usage, { model: "openai:gpt-6-luna", input: 1000, cache_read: 2000, cache_write: 0, output: 400, cost: (1000 * 0.1 + 400 * 0.5 + 2000 * 0.01) / 1e6 });
  assert.match(bodies[0].url, /\/responses$/);
  assert.deepEqual([bodies[0].store, bodies[0].reasoning?.effort, bodies[1].reasoning?.effort], [false, "low", "none"]);
});

test("a model whose provider key is not set is refused before any call", async () => {
  const saved = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const { fetch, calls } = fetchOf([() => openaiStream(ok)]);
  await assert.rejects(ask({ ...call, model: "openai:gpt-6-luna" }, { fetch }), /OPENAI_API_KEY is not set: openai:gpt-6-luna needs it/);
  assert.equal(calls(), 0);
  if (saved !== undefined) process.env.OPENAI_API_KEY = saved;
});

test("the estimate is characters over four plus each image at the provider's rate", async () => {
  const png = Buffer.alloc(24); png.writeUInt32BE(750, 16); png.writeUInt32BE(1000, 20);
  const e = await estimate({ ...call, system: "x".repeat(400), messages: [{ role: "user", content: [{ type: "text", text: "y".repeat(400) }, { type: "image", png }] }] });
  assert.equal(e.tokens, 200 + 1000);
  assert.equal(e.cost, (1200 * 0.1) / 1e6);
});
