import { AsyncLocalStorage } from "node:async_hooks";

// Who is asking a language model, so each call can be counted for them without passing the person through every function.
type Who = { d1: D1Database; email: string };
const store = new AsyncLocalStorage<Who>();
export const asPerson = <T>(who: Who, run: () => Promise<T>) => store.run(who, run);
export const whoIsAsking = () => store.getStore();

export type Tokens = { in: number; out: number };
/** Rough count when a provider doesn't say: about four characters to a token. */
export const estimate = (inChars: number, outChars: number): Tokens => ({ in: Math.ceil(inChars / 4), out: Math.ceil(outChars / 4) });

/** Adds one call to today's count for that person. A failure here never breaks the call it counts. */
export async function addUsage(who: Who | undefined, conn: { name: string; model: string }, t: Tokens, now = new Date()) {
  if (!who) return;
  try {
    await who.d1.prepare("insert into ai_usage (day, email, connection, model, calls, tokensIn, tokensOut) values (?1, ?2, ?3, ?4, 1, ?5, ?6) on conflict(day, email, connection, model) do update set calls = calls + 1, tokensIn = tokensIn + ?5, tokensOut = tokensOut + ?6")
      .bind(now.toISOString().slice(0, 10), who.email, conn.name, conn.model, t.in, t.out).run();
  } catch { /* counting is a nicety */ }
}

/** What a provider's answer (or its last streamed piece) says was used. */
export function reported(provider: string, j: any): Partial<Tokens> {
  if (!j) return {};
  if (provider === "anthropic") return { in: j.usage?.input_tokens ?? j.message?.usage?.input_tokens, out: j.usage?.output_tokens ?? j.message?.usage?.output_tokens };
  if (provider === "ollama") return { in: j.prompt_eval_count, out: j.eval_count };
  return { in: j.usage?.prompt_tokens, out: j.usage?.completion_tokens };
}

/** Tokens (in + out) this person has sent to any model today (UTC). */
export async function usedToday(d1: D1Database, email: string, now = new Date()): Promise<number> {
  const r = await d1.prepare("select coalesce(sum(tokensIn + tokensOut), 0) as n from ai_usage where day = ?1 and email = ?2").bind(now.toISOString().slice(0, 10), email).first<{ n: number }>();
  return r?.n ?? 0;
}
