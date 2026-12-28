/**
 * ComfyUI 客户端
 * 默认 http://127.0.0.1:8188
 */

const DEFAULT_HOST = 'http://127.0.0.1:8188';

function host(opts) {
  return ((opts && opts.host) || DEFAULT_HOST).trim().replace(/\/+$/, '');
}

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function getJson(url, ms = 10000) {
  const { signal, done } = withTimeout(ms);
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { done(); }
}

async function probe(opts) {
  const t0 = Date.now();
  const stats = await getJson(host(opts) + '/system_stats', 6000);
  const q = await getJson(host(opts) + '/queue', 6000).catch(() => ({ queue_running: [], queue_pending: [] }));
  return {
    ok: true,
    host: host(opts),
    latency: Date.now() - t0,
    version: (stats.system && stats.system.comfyui_version) || '?',
    os: (stats.system && stats.system.os) || '?',
    vramTotal: stats.system && stats.system.vram_total ? Math.round(stats.system.vram_total / 1024 / 1024 / 1024) : null,
    ramTotal: stats.system && stats.system.ram_total ? Math.round(stats.system.ram_total / 1024 / 1024 / 1024) : null,
    devices: stats.devices || [],
    running: (q.queue_running || []).length,
    pending: (q.queue_pending || []).length
  };
}

async function listCheckpoints(opts) {
  const j = await getJson(host(opts) + '/object_info/CheckpointLoaderSimple', 10000);
  const node = j.CheckpointLoaderSimple;
  const list = (node && node.input && node.input.required && node.input.required.ckpt_name && node.input.required.ckpt_name[0]) || [];
  return list;
}

/** 专利附图风格的前后缀 */
const STYLE = {
  line: {
    positive: 'technical patent drawing, black and white line art, clean uniform thin outlines, orthographic projection, no shading, no color, plain white background, engineering illustration, precise geometry',
    negative: 'color, colorful, photo, photorealistic, shading, gradient, shadow, texture, noise, text, watermark, signature, blurry, deformed, perspective distortion'
  },
  iso: {
    positive: 'technical patent drawing, black and white line art, isometric exploded view, clean uniform thin outlines, no shading, no color, plain white background, engineering illustration',
    negative: 'color, colorful, photo, photorealistic, shading, gradient, shadow, texture, noise, text, watermark, signature, blurry, deformed'
  },
  sectional: {
    positive: 'technical patent drawing, black and white line art, cross section view with hatching lines, clean uniform thin outlines, no color, plain white background, engineering illustration',
    negative: 'color, colorful, photo, photorealistic, gradient, shadow, noise, text, watermark, blurry, deformed'
  }
};

function buildWorkflow({ prompt, negative, ckpt, width, height, steps, cfg, seed, styleKey }) {
  const st = STYLE[styleKey] || STYLE.line;
  const pos = [st.positive, prompt].filter(Boolean).join(', ');
  const neg = [st.negative, negative].filter(Boolean).join(', ');

  const wf = {
    "4": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: ckpt }
    },
    "6": {
      class_type: "CLIPTextEncode",
      inputs: { text: pos, clip: ["4", 1] }
    },
    "7": {
      class_type: "CLIPTextEncode",
      inputs: { text: neg, clip: ["4", 1] }
    },
    "5": {
      class_type: "EmptyLatentImage",
      inputs: { width, height, batch_size: 1 }
    },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed,
        steps,
        cfg,
        sampler_name: "dpmpp_2m",
        scheduler: "karras",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0]
      }
    },
    "8": {
      class_type: "VAEDecode",
      inputs: { samples: ["3", 0], vae: ["4", 2] }
    },
    "9": {
      class_type: "SaveImage",
      inputs: { images: ["8", 0], filename_prefix: "patent" }
    }
  };
  return wf;
}

async function generate(req = {}) {
  const {
    prompt = '',
    negative = '',
    ckpt,
    width = 1024,
    height = 1024,
    steps = 28,
    cfg = 6.5,
    seed = Math.floor(Math.random() * 1e12),
    styleKey = 'line',
    clientId = 'patent-studio'
  } = req;

  const hostUrl = host(req);
  let checkpoint = ckpt;
  if (!checkpoint) {
    const list = await listCheckpoints(req);
    if (!list.length) throw new Error('ComfyUI 没有可用 checkpoint，请先把模型放进 models/checkpoints');
    checkpoint = list.find((n) => /xl/i.test(n)) || list[0];
  }

  const wf = buildWorkflow({ prompt, negative, ckpt: checkpoint, width, height, steps, cfg, seed, styleKey });

  const t0 = Date.now();
  const { signal, done } = withTimeout(30000);
  let promptId;
  try {
    const r = await fetch(hostUrl + '/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: wf, client_id: clientId }),
      signal
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new Error(`提交失败 ${r.status}: ${txt.slice(0, 400)}`);
    }
    const j = await r.json();
    promptId = j.prompt_id;
    if (!promptId) throw new Error('未获得 prompt_id: ' + JSON.stringify(j).slice(0, 300));
  } finally { done(); }

  // 轮询
  const deadline = Date.now() + 10 * 60 * 1000;
  let images = [];
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const h = await getJson(hostUrl + '/history/' + promptId, 10000).catch(() => ({}));
    const entry = h[promptId];
    if (entry) {
      if (entry.status && entry.status.status_str === 'error') {
        const msgs = JSON.stringify(entry.status.messages || []).slice(0, 500);
        throw new Error('ComfyUI 执行出错: ' + msgs);
      }
      const outs = entry.outputs || {};
      for (const nodeId of Object.keys(outs)) {
        const imgs = outs[nodeId].images || [];
        images.push(...imgs);
      }
      if (images.length) break;
      // 完成但无输出
      if (entry.status && entry.status.completed) break;
    }
  }

  if (!images.length) throw new Error('生成超时或没有输出图片');

  const results = [];
  for (const im of images) {
    const q = new URLSearchParams({
      filename: im.filename,
      subfolder: im.subfolder || '',
      type: im.type || 'output'
    });
    const { signal: s2, done: d2 } = withTimeout(30000);
    try {
      const r = await fetch(hostUrl + '/view?' + q.toString(), { signal: s2 });
      if (!r.ok) throw new Error('下载图片失败 HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      results.push({
        filename: im.filename,
        dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
        size: buf.length
      });
    } finally { d2(); }
  }

  return {
    promptId,
    checkpoint,
    seed,
    width, height, steps, cfg,
    elapsed: Date.now() - t0,
    images: results,
    usedPrompt: wf["6"].inputs.text
  };
}

module.exports = { probe, listCheckpoints, generate, STYLE, DEFAULT_HOST };
