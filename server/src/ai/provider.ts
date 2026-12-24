export type LlmProviderName = 'gemini' | 'groq';

export interface LlmRequest {
  systemInstruction: string;
  userPrompt: string;
  jsonMode?: boolean;
  timeoutMs?: number;
  maxOutputTokens?: number;
}

export interface LlmResponse {
  text: string;
  provider: LlmProviderName;
  model: string;
}

export interface LlmClient {
  generate(request: LlmRequest): Promise<LlmResponse | null>;
}

export interface SingleProviderConfig {
  name: LlmProviderName;
  apiKey: string;
  model: string;
  fetchFn?: typeof fetch;
  defaultTimeoutMs?: number;
  maxRetries?: number;
}

export class LlmProviderError extends Error {
  readonly provider: LlmProviderName;
  readonly status?: number;
  readonly isTimeout: boolean;

  constructor(
    provider: LlmProviderName,
    message: string,
    options?: { status?: number; isTimeout?: boolean },
  ) {
    super(message);
    this.provider = provider;
    this.status = options?.status;
    this.isTimeout = Boolean(options?.isTimeout);
  }
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  provider: LlmProviderName,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new LlmProviderError(provider, `${provider} request timed out after ${timeoutMs}ms`, {
        isTimeout: true,
      });
    }
    throw new LlmProviderError(
      provider,
      `${provider} network error: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

function isRetryableError(err: unknown): boolean {
  if (!(err instanceof LlmProviderError)) return false;
  if (err.isTimeout) return false;
  if (err.status === 429) return false; // Respect rate limits immediately and fall back.
  if (err.status !== undefined && err.status >= 500) return true;
  if (err.status === undefined) return true; // Transient network error.
  return false;
}

/**
 * Calls Google Gemini REST generateContent API.
 * Uses header auth (`x-goog-api-key`) and omits deprecated sampling params
 * (`temperature`, `top_p`, `top_k`) per current Gemini 3.5 Flash-Lite / 3.6 Flash docs.
 */
export async function callGemini(
  config: SingleProviderConfig,
  request: LlmRequest,
): Promise<LlmResponse> {
  const fetchFn = config.fetchFn ?? fetch;
  const timeoutMs = request.timeoutMs ?? config.defaultTimeoutMs ?? 5000;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;

  const body: Record<string, unknown> = {
    system_instruction: {
      parts: [{ text: request.systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: request.userPrompt }],
      },
    ],
    generationConfig: {
      ...(request.jsonMode ? { responseMimeType: 'application/json' } : {}),
      ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}),
    },
  };

  const res = await fetchWithTimeout(
    fetchFn,
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    'gemini',
  );

  if (!res.ok) {
    throw new LlmProviderError('gemini', `Gemini HTTP ${res.status}`, { status: res.status });
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const text = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!text) {
    throw new LlmProviderError('gemini', 'Gemini returned an empty response.');
  }

  return { text, provider: 'gemini', model: config.model };
}

/**
 * Calls Groq OpenAI-compatible chat completions API (`api.groq.com/openai/v1/chat/completions`).
 */
export async function callGroq(
  config: SingleProviderConfig,
  request: LlmRequest,
): Promise<LlmResponse> {
  const fetchFn = config.fetchFn ?? fetch;
  const timeoutMs = request.timeoutMs ?? config.defaultTimeoutMs ?? 5000;
  const url = 'https://api.groq.com/openai/v1/chat/completions';

  const body: Record<string, unknown> = {
    model: config.model,
    messages: [
      { role: 'system', content: request.systemInstruction },
      { role: 'user', content: request.userPrompt },
    ],
    ...(request.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
  };

  const res = await fetchWithTimeout(
    fetchFn,
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    'groq',
  );

  if (!res.ok) {
    throw new LlmProviderError('groq', `Groq HTTP ${res.status}`, { status: res.status });
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string };
    }>;
  };

  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new LlmProviderError('groq', 'Groq returned an empty response.');
  }

  return { text, provider: 'groq', model: config.model };
}

export interface FallbackLlmClientOptions {
  geminiApiKey?: string;
  geminiModel?: string;
  groqApiKey?: string;
  groqModel?: string;
  defaultTimeoutMs?: number;
  maxRetries?: number;
  fetchFn?: typeof fetch;
  onProviderFailure?: (provider: LlmProviderName, err: unknown) => void;
}

/**
 * Reusable LLM client: tries Gemini first, falls back to Groq on error/429/timeout,
 * and returns `null` when both fail or are unconfigured so callers fall back to templates.
 */
export class FallbackLlmClient implements LlmClient {
  private readonly providers: Array<{
    config: SingleProviderConfig;
    call: (config: SingleProviderConfig, request: LlmRequest) => Promise<LlmResponse>;
  }> = [];
  private readonly maxRetries: number;
  private readonly onProviderFailure: (provider: LlmProviderName, err: unknown) => void;

  constructor(options: FallbackLlmClientOptions) {
    this.maxRetries = Math.max(0, Math.min(2, options.maxRetries ?? 1));
    this.onProviderFailure =
      options.onProviderFailure ??
      ((provider, err) => {
        const msg = err instanceof Error ? err.message : 'unknown error';
        console.warn(`LLM provider ${provider} failed: ${msg}`);
      });

    if (options.geminiApiKey) {
      this.providers.push({
        config: {
          name: 'gemini',
          apiKey: options.geminiApiKey,
          model: options.geminiModel || 'gemini-3.5-flash-lite',
          fetchFn: options.fetchFn,
          defaultTimeoutMs: options.defaultTimeoutMs ?? 5000,
        },
        call: callGemini,
      });
    }

    if (options.groqApiKey) {
      this.providers.push({
        config: {
          name: 'groq',
          apiKey: options.groqApiKey,
          model: options.groqModel || 'openai/gpt-oss-20b',
          fetchFn: options.fetchFn,
          defaultTimeoutMs: options.defaultTimeoutMs ?? 5000,
        },
        call: callGroq,
      });
    }
  }

  hasAnyProvider(): boolean {
    return this.providers.length > 0;
  }

  async generate(request: LlmRequest): Promise<LlmResponse | null> {
    for (const provider of this.providers) {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          return await provider.call(provider.config, request);
        } catch (err) {
          if (attempt < this.maxRetries && isRetryableError(err)) {
            continue;
          }
          this.onProviderFailure(provider.config.name, err);
          break;
        }
      }
    }
    return null;
  }
}

export function extractJsonObject<T = Record<string, unknown>>(text: string): T | null {
  const trimmed = text.trim();
  const candidates = [trimmed];

  // Strip optional markdown code fences if a fallback model adds them.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidates.unshift(fenced[1].trim());
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as T;
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}
