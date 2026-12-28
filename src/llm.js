/**
 * LMStudio / 任意 OpenAI 兼容接口客户端
 * 默认 http://127.0.0.1:1234/v1
 */

const DEFAULT_BASE = 'http://127.0.0.1:1234/v1';
const DEFAULT_MODEL = 'qwen3-14b';

function baseUrl(opts) {
  let b = (opts && opts.baseUrl) || DEFAULT_BASE;
  b = b.trim().replace(/\/+$/, '');
  if (!/\/v1$/.test(b)) b += '/v1';
  return b;
}

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function listModels(opts) {
  const { signal, done } = withTimeout(opts && opts.timeout || 8000);
  try {
    const r = await fetch(baseUrl(opts) + '/models', { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${r.statusText}`);
    const j = await r.json();
    return (j.data || []).map((m) => ({ id: m.id, owned: m.owned_by }));
  } finally { done(); }
}

async function probe(opts) {
  const t0 = Date.now();
  const models = await listModels(opts);
  return {
    ok: true,
    baseUrl: baseUrl(opts),
    latency: Date.now() - t0,
    models,
    chatModels: models.filter((m) => !/embed/i.test(m.id)),
    visionModels: models.filter((m) => /vl|vision|llava|minicpm-v|gemma3/i.test(m.id))
  };
}

/** 剥掉 qwen3 的思考段 */
function stripThinking(text) {
  if (!text) return '';
  let t = String(text);
  t = t.replace(/<\s*think\s*>[\s\S]*?<\s*\/\s*think\s*>/gi, '');
  t = t.replace(/^\s*<\s*\/?\s*think\s*>\s*/gi, '');
  t = t.replace(/^[\s\S]*?<\s*\/\s*think\s*>/i, '');
  return t.trim();
}

function normalizeMessages(messages) {
  return (messages || []).map((m) => {
    if (Array.isArray(m.content)) {
      return {
        role: m.role,
        content: m.content.map((part) => {
          if (part.type === 'image' && part.dataUrl) {
            return { type: 'image_url', image_url: { url: part.dataUrl } };
          }
          return part;
        })
      };
    }
    return { role: m.role, content: m.content };
  });
}

async function chat(req = {}) {
  const {
    model = DEFAULT_MODEL,
    messages = [],
    temperature = 0.35,
    maxTokens = 4096,
    timeout = 300000,
    jsonMode = false,
    topP = 0.9,
    stop = null
  } = req;

  const body = {
    model,
    messages: normalizeMessages(messages),
    temperature,
    max_tokens: maxTokens,
    top_p: topP,
    stream: false
  };
  if (jsonMode) body.response_format = { type: 'json_object' };
  if (stop) body.stop = stop;
  // 关闭 qwen3 思考，专利文本不需要推理链，且能显著提速
  if (/qwen3/i.test(model)) body.chat_template_kwargs = { enable_thinking: false };

  const { signal, done } = withTimeout(timeout);
  try {
    const r = await fetch(baseUrl(req) + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new Error(`模型返回 ${r.status}: ${txt.slice(0, 300)}`);
    }
    const j = await r.json();
    const msg = j.choices && j.choices[0] && j.choices[0].message;
    const raw = msg ? (msg.content || '') : '';
    return {
      text: stripThinking(raw),
      raw,
      usage: j.usage || null,
      model: j.model || model,
      finish: j.choices && j.choices[0] ? j.choices[0].finish_reason : null
    };
  } finally { done(); }
}

async function chatStream(req = {}) {
  const {
    model = DEFAULT_MODEL,
    messages = [],
    temperature = 0.35,
    maxTokens = 4096,
    timeout = 600000,
    onDelta = () => {}
  } = req;

  const body = {
    model,
    messages: normalizeMessages(messages),
    temperature,
    max_tokens: maxTokens,
    stream: true
  };
  if (/qwen3/i.test(model)) body.chat_template_kwargs = { enable_thinking: false };

  const { signal, done } = withTimeout(timeout);
  try {
    const r = await fetch(baseUrl(req) + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new Error(`模型返回 ${r.status}: ${txt.slice(0, 300)}`);
    }

    const reader = r.body.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '';
    let acc = '';

    while (true) {
      const { value, done: rd } = await reader.read();
      if (rd) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('data:')) continue;
        const payload = s.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          const piece = d && d.content;
          if (piece) { acc += piece; onDelta(piece); }
        } catch { /* 忽略半包 */ }
      }
    }
    return { text: stripThinking(acc) };
  } finally { done(); }
}

module.exports = { listModels, probe, chat, chatStream, stripThinking, DEFAULT_MODEL, DEFAULT_BASE };
