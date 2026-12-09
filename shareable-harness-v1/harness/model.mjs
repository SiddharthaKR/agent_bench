// OpenAI-compatible model client, limited to the team servers .127 and .187.
// Set HARNESS_SERVER_127 / HARNESS_SERVER_187 to the server's /v1 base URL
// (and HARNESS_SERVER_<n>_API_KEY if it needs one).

export const SERVERS = ["127", "187"];

export function connect(server) {
  if (!SERVERS.includes(server)) throw new Error("Choose --server 127 or --server 187.");
  const variable = `HARNESS_SERVER_${server}`;
  const value = process.env[variable];
  if (!value) throw new Error(`Set ${variable} to the server's OpenAI-compatible base URL, for example http://<host>:1234/v1`);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${variable} must be a plain http(s) base URL.`);
  }
  const base = url.toString().replace(/\/+$/, "");
  const key = process.env[`${variable}_API_KEY`];
  const call = async (route, { body, signal } = {}) => {
    const response = await fetch(`${base}/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ?? AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Server .${server} returned HTTP ${response.status} for /${route}.`);
    return response.json();
  };

  return {
    async models() {
      let result;
      try { result = await call("models"); }
      catch (error) { throw new Error(`Cannot list models on .${server} (${error.message}). Check the URL and that you can reach the server.`); }
      const ids = [...new Set((result.data ?? []).map(m => m?.id).filter(id => typeof id === "string" && id))].sort();
      if (!ids.length) throw new Error(`Server .${server} lists no models.`);
      return ids;
    },
    chat(model) {
      return async (messages, { signal }) => {
        const reply = await call("chat/completions", { signal, body: { model, messages, temperature: 0, max_tokens: 4096, stream: false } });
        const text = reply.choices?.[0]?.message?.content;
        if (typeof text !== "string") throw new Error("Server returned no text.");
        return text;
      };
    },
  };
}
