/**
 * A local model behind an OpenAI-compatible API (Ollama on 11434, LM Studio on 1234, or CREW_LOCAL_URL):
 * free text work for the crew, such as summaries and sorting. It never touches files.
 */

type Fetch = typeof fetch;

export const LOCAL_CANDIDATES = ["http://127.0.0.1:11434/v1", "http://127.0.0.1:1234/v1"];
const PROBE_MS = 1500;
const RUN_MS = 180_000;

/** The base URL as given, ending in /v1 without a trailing slash. */
export function normalizeBase(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  return /\/v1$/.test(u) ? u : `${u}/v1`;
}

/** Find a local server that answers and a model it serves. `want` picks a model when given. */
export async function probeLocal(urls: string[], want: string | null = null, f: Fetch = fetch): Promise<{ endpoint: string; model: string } | null> {
  for (const raw of urls) {
    const endpoint = normalizeBase(raw);
    try {
      const res = await f(`${endpoint}/models`, { signal: AbortSignal.timeout(PROBE_MS) });
      if (!res.ok) continue;
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (body.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === "string" && !!x);
      // Embedding models cannot chat.
      const chat = ids.filter((id) => !/embed/i.test(id));
      // DevHub's own build (runner/local/Modelfile, longer context) goes first when present.
      const model = want && ids.includes(want) ? want : (chat.find((id) => /^devhub-/.test(id)) ?? chat[0] ?? want);
      if (model) return { endpoint, model };
    } catch {
      /* not running */
    }
  }
  return null;
}

/** One chat completion. Throws with a short reason when the server says no. */
export async function runLocal(endpoint: string, model: string, system: string, prompt: string, f: Fetch = fetch): Promise<string> {
  const res = await f(`${normalizeBase(endpoint)}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: false, temperature: 0.2, ...(process.env.CREW_LOCAL_THINK === "1" ? {} : { reasoning_effort: "none" }), messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
    signal: AbortSignal.timeout(RUN_MS),
  });
  if (!res.ok) throw new Error(`로컬 모델 ${res.status}`);
  const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = body.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("로컬 모델이 빈 답을 냈습니다");
  return text;
}

export const LOCAL_SYSTEM = "당신은 작업반의 참여자입니다. 주어진 정보만으로 맡은 일을 합니다. 파일을 볼 수 없으니 추측하지 말고, 모르는 것은 모른다고 씁니다. 한국어로 짧게 답합니다.";
