/**
 * Claude (Anthropic API) for the campaign brief writer.
 *
 * Server-side only: the key never reaches a browser. Set ANTHROPIC_API_KEY to
 * switch the writer on; without it the employer app uses its built-in
 * templates. ANTHROPIC_MODEL picks the model (a small, fast one is enough).
 */
const URL = "https://api.anthropic.com/v1/messages";

const enabled = () => Boolean(process.env.ANTHROPIC_API_KEY);

/**
 * Send one request and return the text of the reply.
 * @param {{system: string, user: string, maxTokens?: number}} p
 */
const complete = async ({ system, user, maxTokens = 1500 }) => {
  if (!enabled()) throw new Error("AI writer is not configured.");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(URL, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001",
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
      }),
    });
    if (!res.ok) throw new Error(`AI writer error ${res.status}`);
    const data = await res.json();
    return (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  } finally {
    clearTimeout(timer);
  }
};

module.exports = { enabled, complete };
