import { redact, oneLine } from './redact.js';

/**
 * Multi-provider LLM router with automatic failover.
 * Each provider has its own quota. On 429 / quota exhaustion it is put on cooldown and the
 * next provider is tried immediately. If all are cooling down, the router waits for the
 * soonest one (bounded by maxWaitMs). Plain fetch; fetchImpl/now/sleep are injectable.
 */

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * `prefix` (e.g. "ANALYZER_PICKER") lets one pipeline step use its own keys:
 *   <PREFIX>_GEMINI_KEY, <PREFIX>_GEMINI_KEY_2, <PREFIX>_GROQ_KEY.
 * Anything not set falls back to the shared GEMINI_API_KEY / GEMINI_API_KEY_2 / GROQ_API_KEY.
 */
export function buildProviders(env = process.env, { prefix = '' } = {}) {
  const all = {};
  const own = (name) => (prefix ? (env[`${prefix}_${name}`] || '').trim() : '');
  const key1 = own('GEMINI_KEY') || env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
  const key2 = own('GEMINI_KEY_2') || env.GEMINI_API_KEY_2;
  const groqKey = own('GROQ_KEY') || env.GROQ_API_KEY;

  if (key1) all.gemini = { name: 'gemini', kind: 'gemini', apiKey: key1, model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite' };
  // A different model has its own quota bucket. A second key from the SAME Google project shares quota.
  if (key2 || key1) all['gemini-2'] = { name: 'gemini-2', kind: 'gemini', apiKey: key2 || key1, model: env.GEMINI_MODEL_2 || 'gemini-3.1-flash-lite' };
  if (groqKey) {
    all.groq = { name: 'groq', kind: 'openai', apiKey: groqKey, baseUrl: env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', model: env.GROQ_MODEL || 'openai/gpt-oss-120b' };
  }
  if (env.OPENROUTER_API_KEY) {
    all.openrouter = { name: 'openrouter', kind: 'openai', apiKey: env.OPENROUTER_API_KEY, baseUrl: env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1', model: env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free' };
  }
  if (env.CEREBRAS_API_KEY) {
    all.cerebras = { name: 'cerebras', kind: 'openai', apiKey: env.CEREBRAS_API_KEY, baseUrl: env.CEREBRAS_BASE_URL || 'https://api.cerebras.ai/v1', model: env.CEREBRAS_MODEL || 'gpt-oss-120b' };
  }
  // Any OpenAI-compatible server (Mistral, Together, DeepSeek, local Ollama at http://localhost:11434/v1).
  if (env.LLM_CUSTOM_BASE_URL && env.LLM_CUSTOM_MODEL) {
    all.custom = { name: 'custom', kind: 'openai', apiKey: env.LLM_CUSTOM_API_KEY || '', baseUrl: env.LLM_CUSTOM_BASE_URL, model: env.LLM_CUSTOM_MODEL };
  }

  const defaultOrder = ['gemini', 'groq', 'gemini-2', 'openrouter', 'cerebras', 'custom'];
  const wanted = (env.LLM_PROVIDER_ORDER || '').split(',').map((s) => s.trim()).filter(Boolean);
  return (wanted.length ? wanted : defaultOrder).filter((n) => all[n]).map((n) => all[n]);
}

export class RouterError extends Error {
  constructor(message, attempts = []) {
    super(message);
    this.name = 'RouterError';
    this.attempts = attempts;
  }
}

class ProviderError extends Error {
  constructor(kind, message, { status, cooldownMs = 0 } = {}) {
    super(message);
    this.kind = kind; // rate_limited | quota_exhausted | unavailable | auth | bad_request | bad_output
    this.status = status;
    this.cooldownMs = cooldownMs;
  }
}

function retryAfterMs(headers, body) {
  const header = headers?.get?.('retry-after');
  if (header && /^\d+(\.\d+)?$/.test(header)) return Math.ceil(Number(header) * 1000);
  const m = /retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i.exec(body) || /retry in (\d+(?:\.\d+)?)s/i.exec(body);
  return m ? Math.ceil(Number(m[1]) * 1000) : null;
}

export function classify(status, bodyText, headers) {
  const body = String(bodyText ?? '');
  const hinted = retryAfterMs(headers, body);
  const daily = /PerDay|per day|daily/i.test(body);
  const quotaWords = /RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(body);
  const limited = status === 429 || (quotaWords && (status === 403 || status === 503));
  if (limited) {
    if (daily) return new ProviderError('quota_exhausted', 'daily quota exhausted', { status, cooldownMs: 30 * 60_000 });
    return new ProviderError('rate_limited', 'rate limited', { status, cooldownMs: Math.max(hinted ?? 60_000, 5_000) });
  }
  if (status === 401 || status === 403) return new ProviderError('auth', `authentication rejected (HTTP ${status})`, { status });
  if (status === 404) return new ProviderError('unavailable', 'model or endpoint not found', { status, cooldownMs: 10 * 60_000 });
  if (status === 400 || status === 422) return new ProviderError('bad_request', `request rejected (HTTP ${status}): ${oneLine(body, 160)}`, { status });
  return new ProviderError('unavailable', `HTTP ${status}: ${oneLine(body, 160)}`, { status, cooldownMs: 30_000 });
}
function stripCodeFences(value) {
  let text = String(value ?? '').trim();
  if (text.startsWith('```')) {
    text = text.slice(3);
    if (text.slice(0, 4).toLowerCase() === 'json') text = text.slice(4);
  }
  if (text.endsWith('```')) text = text.slice(0, -3);
  return text.trim();
}
function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

/** Parses JSON that may be wrapped in code fences or surrounded by prose. */
export function parseJson(text) {
  const cleaned = stripCodeFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new SyntaxError('Model did not return JSON.');
  }
}

async function requestProvider(p, { system, prompt, json, temperature, maxTokens }, { fetchImpl, timeoutMs }) {
  let url; let headers; let body;
  if (p.kind === 'gemini') {
    url = `${GEMINI_BASE}/models/${encodeURIComponent(p.model)}:generateContent`;
    headers = { 'Content-Type': 'application/json', 'x-goog-api-key': p.apiKey };
    body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}), ...(maxTokens ? { maxOutputTokens: maxTokens } : {}) },
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {})
    };
  } else {
      url = `${stripTrailingSlashes(p.baseUrl)}/chat/completions`;
    headers = { 'Content-Type': 'application/json', ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}) };
    body = {
      model: p.model,
      temperature,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(json && p.jsonMode !== false ? { response_format: { type: 'json_object' } } : {})
    };
  }

  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new ProviderError('unavailable', timedOut ? 'request timed out' : `network error: ${oneLine(err?.message, 120, [p.apiKey])}`, { cooldownMs: 20_000 });
  }

  const raw = await res.text();
  if (!res.ok) {
    if (p.kind === 'openai' && json && p.jsonMode !== false && res.status === 400 && /response_format|json_object/i.test(raw)) {
      p.jsonMode = false; // this server rejects response_format; retry once without it
      return requestProvider(p, { system, prompt, json, temperature, maxTokens }, { fetchImpl, timeoutMs });
    }
    throw classify(res.status, raw, res.headers);
  }

  let data;
  try { data = JSON.parse(raw); } catch { throw new ProviderError('unavailable', 'provider returned a non-JSON response', { cooldownMs: 20_000 }); }

  if (p.kind === 'gemini') {
    if (data?.promptFeedback?.blockReason) throw new ProviderError('bad_output', `blocked: ${data.promptFeedback.blockReason}`);
    return (data?.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  }
  return data?.choices?.[0]?.message?.content ?? '';
}

export function createRouter({
  providers,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxWaitMs = 90_000,
  rounds = 2,
  timeoutMs = 90_000,
  log = () => {}
} = {}) {
  const list = (providers ?? []).map((p) => ({ ...p }));
  const state = new Map(list.map((p) => [p.name, { until: 0, disabled: null }]));
  const secrets = list.map((p) => p.apiKey).filter(Boolean);

  const orderFor = (prefer = []) => {
    const first = prefer.map((n) => list.find((p) => p.name === n)).filter(Boolean);
    return [...first, ...list.filter((p) => !first.includes(p))];
  };

  async function complete({ system, prompt, json = false, prefer = [], temperature = 0.2, maxTokens, parse } = {}) {
    if (!list.length) throw new RouterError('No LLM provider is configured. Set GEMINI_API_KEY and/or GROQ_API_KEY (see .env.example).');
    const attempts = [];
    const record = (p, outcome) => attempts.push({ provider: p.name, model: p.model, outcome, timestamp: new Date(now()).toISOString() });

    for (let round = 0; round < rounds; round += 1) {
      let soonest = Infinity;
      for (const p of orderFor(prefer)) {
        const st = state.get(p.name);
        if (st.disabled) continue;
        if (st.until > now()) { soonest = Math.min(soonest, st.until); continue; }
        try {
          const text = await requestProvider(p, { system, prompt, json, temperature, maxTokens }, { fetchImpl, timeoutMs });
          if (!String(text).trim()) throw new ProviderError('bad_output', 'empty answer');
          let value = text;
          if (parse) {
            try { value = parse(text); } catch (err) { throw new ProviderError('bad_output', `unusable answer: ${oneLine(err.message, 100)}`); }
          }
          record(p, 'success');
          st.until = 0;
          return { value, text, provider: p.name, model: p.model, attempts };
        } catch (err) {
          const e = err instanceof ProviderError ? err : new ProviderError('unavailable', oneLine(err?.message, 120, secrets), { cooldownMs: 20_000 });
          record(p, e.kind === 'rate_limited' ? 'rate_limited' : e.kind === 'quota_exhausted' ? 'quota_exhausted' : 'failed');
          if (e.kind === 'auth') st.disabled = e.message;
          else if (e.cooldownMs) st.until = now() + e.cooldownMs;
          if (st.until && !st.disabled) soonest = Math.min(soonest, st.until);
          log(`LLM ${p.name} (${p.model}): ${e.kind} - ${oneLine(e.message, 120, secrets)}`);
        }
      }
      const wait = soonest - now();
      if (round < rounds - 1 && Number.isFinite(soonest) && wait <= maxWaitMs) {
        log(`All LLM providers are busy. Waiting ${Math.ceil(wait / 1000)}s for the soonest one.`);
        await sleep(Math.max(wait, 0) + 250);
        continue;
      }
      break;
    }
    const summary = attempts.map((a) => `${a.provider}:${a.outcome}`).join(', ') || 'none available (all cooling down or disabled)';
    throw new RouterError(redact(`All LLM providers failed (${summary}).`, secrets), attempts);
  }

  async function completeJson(opts = {}) {
    const { validate, ...rest } = opts;
    return complete({
      ...rest,
      json: true,
      parse: (text) => {
        const value = parseJson(text);
        if (typeof validate === 'function') validate(value);
        return value;
      }
    });
  }

  function status() {
    return list.map((p) => {
      const st = state.get(p.name);
      return { name: p.name, model: p.model, disabled: st.disabled, cooldownMs: Math.max(0, st.until - now()) };
    });
  }

  return { complete, completeJson, status, providers: list.map((p) => ({ name: p.name, model: p.model })) };
}

let shared;
/** One router per process, so cooldowns learned on issue 1 are remembered for issue 2. */
export function getDefaultRouter(env = process.env, opts = {}) {
  shared ??= createRouter({ providers: buildProviders(env), ...opts });
  return shared;
}
const stepRouters = new Map();
/** One router per analyzer step (PICKER, ANALYSIS, DECISION), each with its own keys and quota. */
export function getStepRouter(step, env = process.env, opts = {}) {
  if (!stepRouters.has(step)) {
    stepRouters.set(step, createRouter({ providers: buildProviders(env, { prefix: `ANALYZER_${step}` }), ...opts }));
  }
  return stepRouters.get(step);
}
export function resetDefaultRouter() { shared = undefined; stepRouters.clear(); }
