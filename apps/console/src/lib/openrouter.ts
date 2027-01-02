import "server-only";

// AI models through one OpenRouter account (ADR 0012). Which model does what is a client setting.
const API = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 270_000;   // under the 300-second limit of a server run
const SEARCH_TIMEOUT_MS = 230_000;   // the research step also reads the website and the cited pages

export type Usage = { model: string; tokens_in: number; tokens_out: number; cost: number };
export type Answer = { text: string; usage: Usage };
/** A failed call that still cost something, so the cost is kept. */
export class AiError extends Error { constructor(message: string, readonly usage?: Usage) { super(message); } }

export const aiReady = () => Boolean(process.env.OPENROUTER_API_KEY);

const PLAIN: Record<number, string> = {
  401: "OpenRouter didn't accept the key. Check OPENROUTER_API_KEY in Vercel.",
  402: "The OpenRouter account is out of credit.",
  403: "OpenRouter blocked the request (check the key's spending limit).",
  429: "OpenRouter is busy right now. Try again in a few minutes.",
};

type Body = {
  error?: { code?: number; message?: string }; usage?: Record<string, number>;
  choices?: { message?: { content?: string }; finish_reason?: string; error?: { message?: string } }[];
  output?: { type?: string; content?: { type?: string; text?: string }[] }[]; status?: string;
};

async function call(path: string, model: string, body: Record<string, unknown>, timeout = TIMEOUT_MS): Promise<{ json: Body; usage: Usage }> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new AiError("The AI key isn't set up yet (OPENROUTER_API_KEY in Vercel).");
  let res: Response, json: Body;
  try {
    res = await fetch(`${API}${path}`, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      // Only providers that don't keep or train on what we send.
      body: JSON.stringify({ model, provider: { data_collection: "deny" }, ...body }),
    });
    json = JSON.parse(await res.text()) as Body;
  } catch (e) {
    throw new AiError(e instanceof Error && e.name === "TimeoutError" ? "The AI took too long to answer. Try again." : "The AI service didn't answer. Try again.");
  }
  const u = json.usage ?? {};
  const usage = { model, tokens_in: u.input_tokens ?? u.prompt_tokens ?? 0, tokens_out: u.output_tokens ?? u.completion_tokens ?? 0, cost: Number(u.cost ?? 0) };
  const err = json.error ?? json.choices?.[0]?.error;
  if (!res.ok || err) {
    const code = json.error?.code ?? res.status;
    throw new AiError(PLAIN[code] ?? `The AI service returned an error: ${(err?.message ?? String(res.status)).slice(0, 300)}`, usage);
  }
  return { json, usage };
}

/** An answer in JSON from the material given. No web access. */
export async function ask(model: string, system: string, user: string): Promise<Answer> {
  const { json, usage } = await call("/chat/completions", model, {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: { type: "json_object" }, reasoning: { effort: "low" }, max_tokens: 24_000,
  });
  const c = json.choices?.[0];
  if (c?.finish_reason === "length" || !c?.message?.content) throw new AiError("The AI's answer was cut off. Try again.", usage);
  return { text: c.message.content, usage };
}

/** An answer from a model that may search the web. */
export async function searchWeb(model: string, prompt: string): Promise<Answer> {
  const { json, usage } = await call("/responses", model, {
    input: prompt, max_output_tokens: 24_000, reasoning: { effort: "medium" }, max_tool_calls: 12,
    tools: [{ type: "openrouter:web_search", parameters: { max_results: 6, max_total_results: 50, search_context_size: "medium" } }],
  }, SEARCH_TIMEOUT_MS);
  const text = (json.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("");
  if (json.status === "incomplete" || !text) throw new AiError("The research answer was cut off. Try again.", usage);
  return { text, usage };
}
