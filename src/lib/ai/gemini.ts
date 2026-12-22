import { resolveSourceMimeType } from "@/lib/ai/sourceDocument";

type GeminiPart = { text?: string; inline_data?: { mime_type: string; data: string } };

type GenerateContentOptions = {
  parts: GeminiPart[];
  json?: boolean;
  temperature?: number;
  systemInstruction?: string;
  thinkingLevel?: "low" | "medium" | "high";
  busyRetryCount?: number;
  onResponseMetrics?: (metrics: { outputTokens: number | null; promptTokens: number | null; finishReason: string | null }) => void;
};

let nextGeminiKeyIndex = 0;

function splitConfigList(value: string | undefined) {
  return (value || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getGeminiApiKeys() {
  const all = [
    ...splitConfigList(process.env.GEMINI_API_KEY),
    ...splitConfigList(process.env.GOOGLE_GEMINI_API_KEY),
    ...splitConfigList(process.env.GEMINI_API_KEYS),
  ];
  return [...new Set(all)];
}

function rotateApiKeyOrder(apiKeys: string[]) {
  if (apiKeys.length < 2) return apiKeys;
  const start = nextGeminiKeyIndex % apiKeys.length;
  nextGeminiKeyIndex = (nextGeminiKeyIndex + 1) % apiKeys.length;
  return [...apiKeys.slice(start), ...apiKeys.slice(0, start)];
}

function getGeminiModels() {
  const models = splitConfigList(process.env.GEMINI_MODELS || process.env.GEMINI_MODEL);
  return models.length
    ? [...new Set(models)]
    : ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
}

function getGeminiConfig() {
  const keys = getGeminiApiKeys();
  const models = getGeminiModels();
  return { apiKeys: keys, model: models[0] || "gemini-2.0-flash", models };
}

export function isGeminiConfigured() {
  return getGeminiApiKeys().length > 0;
}

export function getGeminiModelName() {
  return getGeminiConfig().model;
}

function isTransientGeminiError(message: string, status?: number) {
  return (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /resource exhausted|too many requests|temporar|high demand|try again later|overloaded|service unavailable|rate limit|fetch failed|network error/i.test(message)
  );
}

function isUnavailableModelError(status: number, message: string) {
  return (
    status === 404 ||
    /model[^\n]*(not found|not available|no longer available|does not exist|unsupported)|(?:not found|not available|no longer available|does not exist|unsupported)[^\n]*model/i.test(
      message,
    )
  );
}

function readGeminiErrorMessage(body: string, status: number) {
  if (!body) return `Gemini request failed (${status})`;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Keep the response body when it is not a Gemini JSON error.
  }
  return body;
}

function formatGeminiError(message: string) {
  if (/free tier is not available for this project|project unavailable/i.test(message)) {
    return "Gemini is unavailable because the Google Cloud project for the server's API key does not have free-tier access. Enable billing for that project at https://aistudio.google.com/billing, or configure an API key from a project with Gemini access. See https://ai.google.dev/gemini-api/docs/troubleshooting#project-unavailable.";
  }
  return message;
}

/** Google AI Studio keys use model id in the URL — there is no model picker on the key page. */
export async function geminiGenerateContent(options: GenerateContentOptions): Promise<string> {
  const { apiKeys: configuredApiKeys, models } = getGeminiConfig();
  const apiKeys = rotateApiKeyOrder(configuredApiKeys);
  if (!apiKeys.length) {
    throw new Error(
      "Gemini is not configured. Set GEMINI_API_KEY or GEMINI_API_KEYS in .env.local (from Google AI Studio), and optionally configure GEMINI_MODELS for fallback model rotation.",
    );
  }

  let lastError: Error | null = null;

  const rejectedKeys = new Set<string>();

  modelLoop: for (const model of models) {
    for (const apiKey of apiKeys) {
      if (rejectedKeys.has(apiKey)) continue;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      let requestTimeout: ReturnType<typeof setTimeout> | undefined;
      const startedAt = Date.now();
      try {
        const controller = new AbortController();
        requestTimeout = setTimeout(() => controller.abort(), 25_000);
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            ...(options.systemInstruction
              ? { systemInstruction: { parts: [{ text: options.systemInstruction }] } }
              : {}),
            contents: [{ role: "user", parts: options.parts }],
            generationConfig: {
              // Gemini 3.6+ and Gemini 4 ignore temperature and are moving toward
              // rejecting custom values. Keep sampling controls only for older models.
              ...(!/^gemini-(?:3\.[6-9]\d*|[4-9])(?:-|$)/i.test(model)
                ? { temperature: options.temperature ?? 0.2 }
                : {}),
              ...(options.json ? { responseMimeType: "application/json" } : {}),
              // Apply a caller-selected reasoning budget only to Gemini 3.x models.
              ...(/^gemini-3\./i.test(model) && options.thinkingLevel
                ? { thinkingConfig: { thinkingLevel: options.thinkingLevel } }
                : {}),
            },
          }),
        });
        clearTimeout(requestTimeout);
        requestTimeout = undefined;
        console.info("[Gemini] generateContent response", {
          model,
          status: res.status,
          durationMs: Date.now() - startedAt,
        });

        if (!res.ok) {
          const body = await res.text().catch(() => "");
          const message = readGeminiErrorMessage(body, res.status);
          const err = new Error(formatGeminiError(message));
          lastError = err;

          // Credential errors belong to the key, so try another configured project key.
          if (res.status === 401 || res.status === 403) {
            rejectedKeys.add(apiKey);
            continue;
          }

          // A missing/retired model will fail for every key. Move directly to the next model.
          if (isUnavailableModelError(res.status, message)) continue;

          // Capacity/overload is model-wide more often than key-specific; try another model.
          if (res.status === 503 || res.status === 500 || res.status === 502 || res.status === 504) {
            continue modelLoop;
          }

          // A 429 can be project-specific; try the next project key before changing models.
          if (res.status === 429 || isTransientGeminiError(message, res.status)) continue;
          throw err;
        }

        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
          usageMetadata?: { candidatesTokenCount?: number; promptTokenCount?: number; thoughtsTokenCount?: number };
          error?: { message?: string };
        };

        if (json.error?.message) {
          const err = new Error(formatGeminiError(json.error.message));
          lastError = err;
          if (/model[^\n]*(not found|not available|no longer available|does not exist|unsupported)/i.test(json.error.message)) {
            continue;
          }
          if (isTransientGeminiError(json.error.message)) continue;
          throw err;
        }

        const finishReason = json.candidates?.[0]?.finishReason ?? null;
        const outputTokens = typeof json.usageMetadata?.candidatesTokenCount === "number" ? json.usageMetadata.candidatesTokenCount : null;
        const promptTokens = typeof json.usageMetadata?.promptTokenCount === "number" ? json.usageMetadata.promptTokenCount : null;
        options.onResponseMetrics?.({ outputTokens, promptTokens, finishReason });
        if (finishReason === "MAX_TOKENS") throw new Error("Gemini response was truncated by its output-token limit. Reduce the table mapping output and retry.");
        const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
        if (!text.trim()) {
          const err = new Error("Gemini returned an empty response.");
          lastError = err;
          continue;
        }

        return text.trim();
      } catch (error) {
        if (requestTimeout) clearTimeout(requestTimeout);
        const err = error instanceof Error ? error : new Error("Gemini request failed");
        console.warn("[Gemini] generateContent request failed", {
          model,
          errorName: err.name,
          durationMs: Date.now() - startedAt,
        });
        lastError = err;
        if (err.name === "AbortError") {
          lastError = new Error(`Gemini request timed out for ${model} after 25 seconds`);
        }
        if (isTransientGeminiError(err.message)) {
          continue;
        }
        if (err.name === "AbortError") continue;
        throw err;
      }
    }
  }

  if (
    models.length === 1 &&
    lastError &&
    (options.busyRetryCount || 0) < 2 &&
    /high demand|overloaded|service unavailable/i.test(lastError.message)
  ) {
    const retryCount = options.busyRetryCount || 0;
    await new Promise((resolve) => setTimeout(resolve, retryCount === 0 ? 900 : 1_800));
    return geminiGenerateContent({ ...options, busyRetryCount: retryCount + 1 });
  }
  throw lastError ?? new Error("Gemini request failed");
}

export async function fileToBase64(file: File | Blob): Promise<{ mimeType: string; data: string }> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  const data = typeof Buffer !== "undefined" ? Buffer.from(bytes).toString("base64") : btoa(binary);
  const name = "name" in file && typeof file.name === "string" ? file.name : undefined;
  const resolved =
    resolveSourceMimeType({ name, type: file.type }) ||
    file.type ||
    "application/octet-stream";
  return { mimeType: resolved, data };
}
