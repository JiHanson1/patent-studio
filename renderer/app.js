/* ============ 草稿自动保存 ============
 * 用户反馈：切到别的流程再回来，刚生成的内容就没了。
 *
 * 两道保险，缺一不可：
 *   ① 状态层：生成即刻写进 S，切页重建 DOM 后能读回来（各页面自己负责）
 *   ② 落盘层：把快照防抖写进 userData/draft.json，关软件/断电也能接上
 *
 * 这里只做第 ② 层。写成防抖是因为附图带 dataUrl，快照动辄几 MB，
 * 每次按键都写盘会把主进程拖死。
 */
let _autoSaveTimer = null;

function autoSave() {
  if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(async () => {
    _autoSaveTimer = null;
    try {
      if (!window.api || !window.api.store || !window.api.store.saveDraft) return;
      await window.api.store.saveDraft({ data: snapshot() });
    } catch (e) {
      // 自动保存失败不该打断用户，记一行就算
      try { logLine('草稿自动保存失败：' + (e && e.message ? e.message : e)); } catch (_) {}
    }
  }, 1200);
}

/* 立即落盘，不等防抖 —— 导出前、关窗口前用 */
async function autoSaveNow() {
  if (_autoSaveTimer) { clearTimeout(_autoSaveTimer); _autoSaveTimer = null; }
  try {
    if (!window.api || !window.api.store || !window.api.store.saveDraft) return;
    await window.api.store.saveDraft({ data: snapshot() });
  } catch (e) {
    /* 忽略：落盘失败不影响当前会话 */
  }
}

/* ============ 全局状态 ============ */
const S = {
  projName: '未命名工程',
  title: '',
  field: '',
  coreIdea: '',
  kind: 'utility',
  figures: [],          // {id, name, dataUrl, caption, viewType, note}
  labels: [],           // {no, name, src}
  specText: '',
  claimsText: '',
  abstractText: '',
  disclosure: '',
  templates: [],        // {id, name, path, sections, samples, raw, style}
  activeTemplate: null,
  issues: [],
  checkStat: null,
  page: 'figures',
  stepDone: {},
  opts: { baseUrl: 'http://127.0.0.1:1234', comfyHost: 'http://127.0.0.1:8188', temperature: 0.30 },
  chatModel: '',
  visionModel: '',
  ckpt: '',
  llmProbe: null,
  comfyProbe: null,
  busy: false
};

/* ============ 工具 ============ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function uid() { return Math.random().toString(36).slice(2, 9); }

function toast(msg, type = '', ms = 3200) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = `<span style="flex:1">${esc(msg)}</span><span class="close">✕</span>`;
  el.querySelector('.close').onclick = () => el.remove();
  box.appendChild(el);
  if (ms) setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, ms);
}

function logLine(text, cls = '') {
  const box = $('#logBox');
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const d = document.createElement('div');
  d.innerHTML = `<span class="t">${t}</span> <span class="${cls}">${esc(text)}</span>`;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
  while (box.children.length > 120) box.removeChild(box.firstChild);
}

function setStatus(text, kind = '') {
  $('#sbText').textContent = text;
  $('#sbDot').className = 'dot ' + (kind === 'ok' ? 'on' : kind === 'er' ? 'off' : kind === 'wait' ? 'wait' : '');
}

function setBusy(b) {
  S.busy = b;
  if (b) setStatus('处理中…', 'wait');
}

function unwrap(res) {
  if (!res) throw new Error('无响应');
  if (res.ok === false) throw new Error(res.error || '未知错误');
  return res.data;
}

function countChars(t) { return String(t || '').replace(/\s/g, '').length; }

/* ============ 模板持久化 ============ */
/** 模板一变就落盘，防止关软件后丢失 */
let tplSaveTimer = null;
function persistTemplates(immediate = false) {
  const doSave = async () => {
    try {
      await window.api.store.saveTemplates({
        templates: S.templates,
        activeTemplate: S.activeTemplate
      });
    } catch (e) {
      console.error('[TPL SAVE]', e);
      toast('模板保存失败：' + e.message, 'er');
    }
  };
  if (tplSaveTimer) clearTimeout(tplSaveTimer);
  if (immediate) return doSave();
  tplSaveTimer = setTimeout(doSave, 400);
}

async function loadTemplates() {
  try {
    const r = unwrap(await window.api.store.loadTemplates());
    S.templates = r.templates || [];
    S.activeTemplate = r.activeTemplate || null;
    if (S.templates.length) {
      logLine(`已载入 ${S.templates.length} 个已保存的模板`, 'ok');
    }
  } catch (e) {
    console.error('[TPL LOAD]', e);
    S.templates = [];
    S.activeTemplate = null;
  }
}

/* 展示后处理结果：软件自动补了标记、软化了编造数据 */
function showPostprocess(pp) {
  if (!pp) return;
  const parts = [];
  if (pp.labelsAdded && pp.labelsAdded.length) {
    parts.push(`自动补标注 ${pp.labelsAdded.length} 处（标记 ${pp.labelsAdded.join('、')}）`);
  }
  if (pp.numbersSoftened && pp.numbersSoftened.length) {
    parts.push(`软化无依据数据 ${pp.numbersSoftened.length} 处`);
  }
  if (pp.audit && pp.audit.length) {
    parts.push(`${pp.audit.length} 个标记未覆盖`);
  }
  if (!parts.length) return;
  logLine('后处理: ' + parts.join('；'), 'wn');
  if (pp.numbersSoftened && pp.numbersSoftened.length) {
    toast('已自动写入附图标记，并软化了 ' + pp.numbersSoftened.length + ' 处无出处数据（如"' + pp.numbersSoftened[0] + '"），请核对', '', 6500);
  }
}

function countClaims(t) {
  return (String(t || '').match(/^\s*\d+[.．、]/gm) || []).length;
}

/* 更新右侧指标 */
function refreshMetrics() {
  $('#mFig').textContent = S.figures.length;
  $('#mLabel').textContent = S.labels.length;
  $('#mSpec').textContent = countChars(S.specText).toLocaleString();
  $('#mClaim').textContent = countClaims(S.claimsText);
  $('#mIssue').textContent = S.checkStat ? `${S.checkStat.error}/${S.checkStat.warn}` : '—';
  $('#mIssue').style.color = S.checkStat && S.checkStat.error ? 'var(--red)' : '';
  $('#docName').textContent = S.projName + '.uwp';
  $('#sbModel').textContent = S.chatModel || '—';
  renderSidebar();
}

/* ============ 步骤定义 ============
 * 原则：以「素材」为中心，不是「一条路走到底」。
 * 名称 / 交底文件 / 说明书 三样任意一样在手，就能长出 摘要 / 权利要求 / 说明书 / 说明书附图 这四项；
 * 四项之间也能互相喂。侧栏顺序即国知局提交顺序。
 */
const STEPS = [
  { id: 'title', no: 1, label: '专利名称', desc: '一切的起点。改名称会提示下游哪些内容需要重生成' },
  { id: 'abstract', no: 2, label: '说明书摘要', desc: '二百字以内的技术方案概述，可由名称/交底/说明书任意一项生成' },
  { id: 'claims', no: 3, label: '权利要求书', desc: '独立权利要求 + 层层递进的从属权利要求' },
  { id: 'spec', no: 4, label: '说明书', desc: '技术领域、背景技术、发明内容、附图说明、具体实施方式五段齐全' },
  { id: 'specfigs', no: 5, label: '说明书附图', desc: '手动添加附图（图片 / CAD）+ 附图绘制（矢量绘制 / 概念草图），并生成附图说明' },
  { id: 'disclosure', no: 6, label: '交底文件', desc: '技术交底书。导入后可作为下游各部分的撰写依据' },
  { id: 'check', no: 7, label: '文稿检查', desc: '标点、格式、标记一致性、权利要求引用逻辑，规则引擎秒级出结果' },
  { id: 'template', no: 8, label: '模板与导出', desc: '导入专利模板，按它的结构与格式输出 Word' }
];

/* 素材齐备度：让用户随时知道「现在手里有什么、还能生成什么」 */
function materialState() {
  return [
    { k: 'title', label: '名称', has: !!String(S.title || '').trim() },
    { k: 'disclosure', label: '交底', has: !!String(S.disclosure || '').trim() },
    { k: 'spec', label: '说明书', has: !!String(S.specText || '').trim() },
    { k: 'claims', label: '权利要求', has: !!String(S.claimsText || '').trim() },
    { k: 'abstract', label: '摘要', has: !!String(S.abstractText || '').trim() },
    { k: 'figures', label: '附图', has: (S.figures || []).length > 0 }
  ];
}

/* 现在能生成哪几项（有名称就够了，其余靠规则/模型补） */
function canGenerate() {
  const t = String(S.title || '').trim();
  const d = String(S.disclosure || '').trim();
  const s = String(S.specText || '').trim();
  return {
    any: !!(t || d || s),
    abstract: !!(t || d || s || String(S.claimsText || '').trim()),
    claims: !!(t || d || s || String(S.abstractText || '').trim()),
    spec: !!(t || d || s),
    specfigs: !!t
  };
}

function renderMatBar() {
  const el = $('#matBar');
  if (!el) return;
  const mats = materialState();
  el.innerHTML = mats.map((m) =>
    `<span class="mat-pill ${m.has ? 'on' : ''}" title="${m.has ? '已有' : '还没有'}${esc(m.label)}">
      <span class="mat-dot"></span>${esc(m.label)}
    </span>`).join('')
    + `<span class="spacer"></span>
       <button class="btn sm" id="btnGenAll" title="按现有素材，把摘要/权利要求/说明书/附图一次生成">一键生成全文</button>`;
  const b = $('#btnGenAll');
  if (b) b.onclick = () => window.__PS__.genAll();
}


function renderSidebar() {
  const nav = $('#navList');
  nav.innerHTML = STEPS.map((s) => {
    const done = S.stepDone[s.id];
    let badge = '';
    if (s.id === 'check' && S.checkStat) {
      const n = S.checkStat.error + S.checkStat.warn;
      badge = `<span class="badge ${n ? '' : 'ok'}">${n ? n : '✓'}</span>`;
    }
    return `<div class="nav-item ${S.page === s.id ? 'active' : ''} ${done ? 'done' : ''}" data-page="${s.id}">
      <span class="idx">${s.no}</span>
      <span class="lbl">${s.label}</span>
      ${badge}
    </div>`;
  }).join('');

  $$('.nav-item', nav).forEach((el) => {
    el.onclick = () => go(el.dataset.page);
  });

  // 素材
  const lit = $('#litList');
  const parts = [];
  if (S.figures.length) {
    parts.push(`<div class="side-lit" data-goto="specfigs"><span class="tag">图</span>附图 ${S.figures.length} 张</div>`);
  }
  if (S.labels.length) {
    parts.push(`<div class="side-lit" data-goto="specfigs"><span class="tag">标</span>标记 ${S.labels.length} 项</div>`);
  }
  if (S.disclosure) {
    parts.push(`<div class="side-lit" data-goto="disclosure"><span class="tag">底</span>交底书 ${countChars(S.disclosure)} 字</div>`);
  }
  if (S.specText) {
    parts.push(`<div class="side-lit" data-goto="spec"><span class="tag">说</span>说明书 ${countChars(S.specText)} 字</div>`);
  }
  if (S.claimsText) {
    parts.push(`<div class="side-lit" data-goto="claims"><span class="tag">权</span>权利要求 ${countClaims(S.claimsText)} 项</div>`);
  }
  if (S.abstractText) {
    parts.push(`<div class="side-lit" data-goto="abstract"><span class="tag">摘</span>摘要 ${countChars(S.abstractText)} 字</div>`);
  }
  S.templates.forEach((t) => {
    parts.push(`<div class="side-lit" data-goto="template" title="${esc(t.name)}"><span class="tag">模</span>${esc(t.name)}</div>`);
  });
  if (!parts.length) parts.push('<div class="side-empty">还没有素材。先在「专利名称」填个名称，或导入交底文件。</div>');
  lit.innerHTML = parts.join('');
  $$('.side-lit', lit).forEach((el) => {
    el.onclick = () => go(el.dataset.goto);
  });
}

/* ============ 路由 ============ */
function go(page) {
  S.page = page;
  const step = STEPS.find((s) => s.id === page);
  const ws = $('#workspace');
  const sub = step ? step.desc : '';
  ws.innerHTML = `<div class="ws-head">
      <div>
        <h2 class="ws-title">${step ? `${step.no}. ${step.label}` : ''}</h2>
        <p class="ws-sub">${esc(sub)}</p>
      </div>
    </div>
    <div class="mat-bar" id="matBar"></div>
    <div class="ws-body" id="wsBody"></div>`;
  renderMatBar();
  PAGES[page] ? PAGES[page]($('#wsBody')) : ($('#wsBody').innerHTML = '<div class="empty">页面不存在</div>');
  // 切页时右栏概况要跟着走 —— 否则在别处填的内容，这里还是旧数字
  refreshMetrics();
  renderSidebar();
  ws.scrollTop = 0;
}

/* 调试/自检钩子：只读引用，不改变行为 */
window.__PS__ = {
  S: () => S,
  go,
  rerender: () => go(S.page)
};

/* ============ 模型探测 ============ */
async function probeAll() {
  // LMStudio
  const dLlm = $('#dotLlm'), bLlm = $('#bodyLlm');
  dLlm.className = 'dot wait';
  bLlm.textContent = '探测中…';
  try {
    const p = unwrap(await window.api.llm.probe({ baseUrl: S.opts.baseUrl }));
    S.llmProbe = p;
    dLlm.className = 'dot on';
    bLlm.innerHTML = `<div class="kv"><b>延迟</b><span>${p.latency}ms</span></div>
      <div class="kv"><b>模型</b><span>${p.chatModels.length} 个可对话</span></div>
      <div class="kv"><b>视觉</b><span>${p.visionModels.length ? p.visionModels.map((m) => m.id).join(', ') : '无'}</span></div>`;

    // 填模型下拉
    const selChat = $('#selChatModel');
    selChat.innerHTML = p.chatModels.map((m) => `<option value="${esc(m.id)}">${esc(m.id)}</option>`).join('')
      || '<option value="">无可用模型</option>';
    const prefer = ['qwen3-14b', 'qwen2.5-14b', 'qwen3-8b'];
    const hit = p.chatModels.find((m) => prefer.includes(m.id)) || p.chatModels.find((m) => !/vl|vision/i.test(m.id));
    if (hit) selChat.value = hit.id;
    S.chatModel = selChat.value;
    selChat.onchange = () => { S.chatModel = selChat.value; refreshMetrics(); };

    const selVis = $('#selVisionModel');
    selVis.innerHTML = (p.visionModels.length ? p.visionModels : p.chatModels)
      .map((m) => `<option value="${esc(m.id)}">${esc(m.id)}</option>`).join('');
    S.visionModel = selVis.value;
    selVis.onchange = () => { S.visionModel = selVis.value; };
    if (!p.visionModels.length) {
      selVis.insertAdjacentHTML('afterend', '<div style="font-size:10px;color:var(--amber);margin-top:3px;line-height:1.5;">未检测到视觉模型，读图功能不可用</div>');
    }
    logLine(`LMStudio 已连接（${p.chatModels.length} 模型）`, 'ok');
  } catch (e) {
    dLlm.className = 'dot off';
    bLlm.innerHTML = `<div class="svc-err">未连接</div>
      <div class="svc-hint">启动 LMStudio → Developer → Start Server（端口 1234）</div>`;
    logLine('LMStudio 连接失败: ' + e.message, 'er');
  }

  // ComfyUI
  const dC = $('#dotComfy'), bC = $('#bodyComfy');
  dC.className = 'dot wait';
  bC.textContent = '探测中…';
  try {
    const p = unwrap(await window.api.comfy.probe({ host: S.opts.comfyHost }));
    S.comfyProbe = p;
    dC.className = 'dot on';
    bC.innerHTML = `<div class="kv"><b>版本</b><span>${p.version}</span></div>
      <div class="kv"><b>显存</b><span>${p.vramTotal ? p.vramTotal + ' GB' : '—'}</span></div>
      <div class="kv"><b>队列</b><span>${p.running} 运行 / ${p.pending} 等待</span></div>`;

    const list = unwrap(await window.api.comfy.checkpoints({ host: S.opts.comfyHost }));
    const sel = $('#selCkpt');
    sel.innerHTML = (list || []).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('') || '<option value="">无 checkpoint</option>';
    const pick = (list || []).find((n) => /realvis/i.test(n)) || (list || []).find((n) => /xl/i.test(n)) || list[0];
    if (pick) sel.value = pick;
    S.ckpt = sel.value;
    sel.onchange = () => { S.ckpt = sel.value; };
    logLine(`ComfyUI 已连接（v${p.version}，${(list || []).length} 个 checkpoint）`, 'ok');
  } catch (e) {
    dC.className = 'dot off';
    bC.innerHTML = `<div class="svc-err">未连接</div>
      <div class="svc-hint">启动 ComfyUI（默认 8188）后点"重新探测"</div>`;
    logLine('ComfyUI 连接失败: ' + e.message, 'er');
  }

  refreshMetrics();
}

/* ============ 通用：生成时的 UI 反馈 ============ */
/**
 * 生成按钮的统一壳子。
 * 没有模型时不再直接挡死——自动转调离线模板引擎，
 * 让软件在完全离线的情况下也能产出一份合规草稿。
 */
function bindGenBtn(btn, fn) {
  if (!btn) return;
  btn.onclick = async () => {
    if (S.busy) return;
    btn.classList.add('loading');
    btn.disabled = true;
    setBusy(true);
    const t0 = Date.now();
    try {
      await fn();
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      setStatus(`完成，用时 ${dt}s`, 'ok');
      logLine(`生成完成，${dt}s`, 'ok');
    } catch (e) {
      toast('生成失败：' + e.message, 'er', 6000);
      logLine('失败: ' + e.message, 'er');
      setStatus('失败', 'er');
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
      S.busy = false;
    }
  };
}

/** 当前是否有可用的文本模型 */
function hasModel() {
  return !!(S.chatModel && S.llmProbe);
}

/**
 * 离线生成的统一入口。
 * 调主进程的 offline:* 接口，走规则引擎，不碰任何模型。
 */
async function offlineRun(kind, payload) {
  logLine('未检测到文本模型，改用离线模板引擎生成…', 'wn');
  const r = unwrap(await (kind === 'figures'
    ? window.api.offline.fromFigures(payload)
    : window.api.offline.write(payload)));
  logLine('离线生成完成（规则引擎，不需要模型）', 'ok');

  // 形式自检结果必须让用户看见——藏起来等于没查
  const defects = r.defects || [];
  if (defects.length) {
    logLine(`形式自检发现 ${defects.length} 处待修：`, 'er');
    defects.forEach((d) => logLine('  · ' + d, 'er'));
    toast('稿件已生成，但有 ' + defects.length + ' 处形式问题已在日志列出，导出前请按提示修改', 'wn', 9000);
  } else {
    logLine('形式自检：未发现占位词、标记重复、引用越界等问题', 'ok');
  }
  return r;
}

/* ============ 工程序列化 ============ */
function snapshot() {
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    projName: S.projName, title: S.title, field: S.field, coreIdea: S.coreIdea,
    kind: S.kind,
    figures: S.figures.map((f) => ({ id: f.id, name: f.name, caption: f.caption, viewType: f.viewType, note: f.note, dataUrl: f.dataUrl })),
    labels: S.labels,
    specText: S.specText, claimsText: S.claimsText, abstractText: S.abstractText,
    disclosure: S.disclosure,
    templates: S.templates,
    activeTemplate: S.activeTemplate,
    stepDone: S.stepDone,
    opts: S.opts
  };
}

function restore(data) {
  S.projName = data.projName || '未命名工程';
  S.title = data.title || '';
  S.field = data.field || '';
  S.coreIdea = data.coreIdea || '';
  S.kind = data.kind || 'utility';
  S.figures = (data.figures || []).map((f) => ({ ...f, id: f.id || uid() }));
  S.labels = data.labels || [];
  S.specText = data.specText || '';
  S.claimsText = data.claimsText || '';
  S.abstractText = data.abstractText || '';
  S.disclosure = data.disclosure || '';
  S.templates = data.templates || [];
  S.activeTemplate = data.activeTemplate || null;
  S.stepDone = data.stepDone || {};
  S.opts = Object.assign(S.opts, data.opts || {});
  S.issues = [];
  S.checkStat = null;
  refreshMetrics();
  go(S.page);
}

/* ============ 模态预览 ============ */
let modalData = null;
function openImage(dataUrl, title, fileName) {
  modalData = { dataUrl, fileName };
  $('#modalImg').src = dataUrl;
  $('#modalTitle').textContent = title || '预览';
  $('#modalMask').classList.add('on');
}

/* ============ 默认附图模板（矢量） ============ */
async function loadSample(which) {
  try {
    const r = unwrap(await window.api.sample.load(which));
    return r;
  } catch (e) {
    toast('读取样例失败：' + e.message, 'er');
    return null;
  }
}
