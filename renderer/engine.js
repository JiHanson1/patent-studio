/* ============================================================================
 * 素材驱动的生成引擎
 *
 * 设计原则：不是「一条流水线走到底」，而是「手里有什么，就能长出什么」。
 *   名称 ─┐
 *   交底 ─┼─→ 摘要 / 权利要求 / 说明书 / 说明书附图（四项都能互相喂）
 *   说明书┘
 *
 * 每个生成器都做三件事：
 *   1. 自己挑最合适的素材来源（也有界面上手动指定）
 *   2. 在线走模型、离线走规则引擎，两条路都能出活
 *   3. 缺素材时明确告诉用户缺什么 —— 静默跳过是最坏的行为
 * ========================================================================== */

const GEN = {};

/* 素材快照：一次读完，避免生成中途被改 */
GEN.mat = function () {
  return {
    title: String(S.title || '').trim(),
    field: String(S.field || '').trim(),
    disclosure: String(S.disclosure || '').trim(),
    spec: String(S.specText || '').trim(),
    claims: String(S.claimsText || '').trim(),
    abstract: String(S.abstractText || '').trim(),
    figures: (S.figures || []).length,
    labels: (S.labels || []).length
  };
};

/* ---------- 附图说明段落的读写（说明书里那一段） ---------- */

/** 把「附图说明」这一段换成新内容；没有这一段就插到「具体实施方式」前面 */
GEN.setFigureSection = function (specText, figureDesc) {
  const fd = String(figureDesc || '').trim();
  if (!fd) return specText;
  let t = String(specText || '');

  if (/附图说明/.test(t)) {
    // 抓到「附图说明」到「具体实施方式」之间（或到结尾）
    return t.replace(
      /附图说明[\s\S]*?(?=\n*具体实施方式|$)/,
      '附图说明\n' + fd + '\n\n'
    );
  }
  if (/具体实施方式/.test(t)) {
    return t.replace(/具体实施方式/, '附图说明\n' + fd + '\n\n具体实施方式');
  }
  return t ? t + '\n\n附图说明\n' + fd : '附图说明\n' + fd;
};

/** 取出「附图说明」这一段正文（给附图页回填用） */
GEN.getFigureSection = function (specText) {
  const m = String(specText || '').match(/附图说明\s*\n([\s\S]*?)(?=\n*具体实施方式|$)/);
  return m ? m[1].trim() : '';
};

/* ---------- 说明书五段齐备度 ---------- */

GEN.SPEC_PARTS = [
  { k: 'field', label: '技术领域' },
  { k: 'background', label: '背景技术' },
  { k: 'summary', label: '发明内容' },
  { k: 'figureDesc', label: '附图说明' },
  { k: 'embodiment', label: '具体实施方式' }
];

GEN.specParts = function (specText) {
  const t = String(specText || '');
  return GEN.SPEC_PARTS.map((p) => ({
    ...p,
    has: new RegExp(p.label).test(t)
  }));
};

/* ---------- 各目标的最佳素材来源 ---------- */

/**
 * 摘要与权利要求：说明书 > 交底书 > 权利要求/摘要自身 > 名称
 * 说明书：交底书优先（有原文细节），否则名称
 * @param {string} target  abstract | claims | spec | specfigs
 * @param {string} [force] 强制指定来源：spec / disclosure / claims / abstract / title
 */
GEN.sourceFor = function (target, force) {
  const m = GEN.mat();
  // 强制指定就只认这一样，没有也如实返回 null，绝不偷偷换源
  if (force) {
    const map = {
      spec: { kind: 'spec', text: m.spec, label: '说明书' },
      disclosure: { kind: 'disclosure', text: m.disclosure, label: '交底书' },
      claims: { kind: 'claims', text: m.claims, label: '权利要求书' },
      abstract: { kind: 'abstract', text: m.abstract, label: '说明书摘要' },
      title: { kind: 'title', text: m.title, label: '专利名称' }
    };
    const hit = map[force];
    return hit && hit.text ? hit : null;
  }
  if (target === 'abstract') {
    if (m.spec) return { kind: 'spec', text: m.spec, label: '说明书' };
    if (m.disclosure) return { kind: 'disclosure', text: m.disclosure, label: '交底书' };
    if (m.claims) return { kind: 'claims', text: m.claims, label: '权利要求书' };
    if (m.title) return { kind: 'title', text: m.title, label: '专利名称' };
    return null;
  }
  if (target === 'claims') {
    if (m.spec) return { kind: 'spec', text: m.spec, label: '说明书' };
    if (m.disclosure) return { kind: 'disclosure', text: m.disclosure, label: '交底书' };
    if (m.abstract) return { kind: 'abstract', text: m.abstract, label: '说明书摘要' };
    if (m.title) return { kind: 'title', text: m.title, label: '专利名称' };
    return null;
  }
  if (target === 'spec') {
    if (m.spec) return { kind: 'spec', text: m.spec, label: '已有说明书' };
    if (m.disclosure) return { kind: 'disclosure', text: m.disclosure, label: '交底书' };
    if (m.title) return { kind: 'title', text: m.title, label: '专利名称' };
    return null;
  }
  if (target === 'specfigs') {
    if (m.title) return { kind: 'title', text: m.title, label: '专利名称' };
    return null;
  }
  return null;
};

/* ---------- 离线/在线统一写法 ---------- */

/** 跑一次离线引擎，缓存结果，避免一次全生成里重复跑四遍 */
GEN._offlineCache = null;
GEN.offline = async function (opts = {}) {
  const key = JSON.stringify([
    S.title, S.field, S.disclosure, S.claimsText,
    S.labels.map((l) => l.no + l.name),
    S.figures.map((f) => f.caption + f.viewType),
    opts.claimsCount || 8
  ]);
  if (GEN._offlineCache && GEN._offlineCache.key === key) return GEN._offlineCache.val;

  const o = await offlineRun('write', {
    title: S.title || '一种结构件',
    field: S.field,
    extra: S.coreIdea || '',
    disclosure: S.disclosure || '',
    labels: S.labels,
    figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
    kind: S.kind,
    claimsCount: opts.claimsCount || 8
  });
  GEN._offlineCache = { key, val: o };
  return o;
};

/** 任何写操作后让缓存失效 */
GEN.invalidate = function () { GEN._offlineCache = null; };

/**
 * 光栅化一张矢量附图。
 * svgToPng 靠 img.onload 触发，窗口不可见/被遮挡时这个事件可能永远不来，
 * 会让整条生成链路静默卡死。这里加超时兜底：转不出来就退化成只存 SVG，
 * 图纸在预览里照样能看，导出时 Word 也能吃 SVG，不能因为一张 PNG 卡住全流程。
 */
GEN.raster = async function (svg, scale = 2, ms = 4000) {
  const to = new Promise((_, rej) => setTimeout(() => rej(new Error('光栅化超时')), ms));
  try {
    return await Promise.race([FIG.svgToPng(svg, scale), to]);
  } catch (e) {
    logLine('附图光栅化失败（' + e.message + '），改用矢量原图', 'wn');
    return '';
  }
};

/* ---------- 四个生成器 ---------- */

/**
 * 生成说明书摘要
 * @param {object} o { force:是否覆盖已有内容 }
 */
GEN.abstract = async function (o = {}) {
  const m = GEN.mat();
  if (m.abstract && !o.force) {
    return { skipped: true, reason: '已有摘要，未覆盖' };
  }
  const src = o.src || GEN.sourceFor('abstract');
  if (!src) throw new Error('没有素材。至少需要：专利名称 / 交底书 / 说明书，任一样');

  logLine(`生成摘要 ← ${src.label}`);
  let text = '';

  // 模型路径：只有真连上模型才走；失败一律落到离线，绝不让用户看到空手而归
  if (hasModel()) {
    try {
      const r = unwrap(await window.api.patent.makeAbstract({
        title: S.title, specText: src.text, model: S.chatModel
      }));
      text = r.text;
    } catch (e) {
      logLine('模型生成摘要失败，改用规则引擎：' + e.message, 'wn');
    }
  }
  if (!text) {
    const off = await GEN.offline();
    text = off.abstractText;
  }

  S.abstractText = text;
  S.stepDone.abstract = true;
  return { text, from: src.label };
};

/**
 * 生成权利要求书
 */
GEN.claims = async function (o = {}) {
  const m = GEN.mat();
  if (m.claims && !o.force) {
    return { skipped: true, reason: '已有权利要求书，未覆盖' };
  }
  const src = o.src || GEN.sourceFor('claims');
  if (!src) throw new Error('没有素材。至少需要：专利名称 / 交底书 / 说明书 / 摘要，任一样');

  const count = o.count || 8;
  logLine(`生成权利要求 ← ${src.label}`);
  let text = '';

  if (hasModel()) {
    try {
      const r = unwrap(await window.api.patent.claims({
        title: S.title || '一种结构件',
        specText: src.kind === 'spec' ? src.text : '',
        disclosure: src.kind === 'disclosure' ? src.text : (src.kind === 'title' ? '' : ''),
        count, kind: S.kind,
        model: S.chatModel,
        temperature: S.opts.temperature * 0.9
      }));
      text = r.text;
    } catch (e) {
      logLine('模型生成权利要求失败，改用离线引擎：' + e.message, 'wn');
    }
  }
  if (!text) {
    const off = await GEN.offline({ claimsCount: count });
    text = off.claimsText;
  }

  S.claimsText = text;
  S.stepDone.claims = true;
  return { text, from: src.label, count: countClaims(text) };
};

/**
 * 生成说明书
 */
GEN.spec = async function (o = {}) {
  const m = GEN.mat();
  if (m.spec && !o.force) {
    return { skipped: true, reason: '已有说明书，未覆盖' };
  }
  const src = o.src || GEN.sourceFor('spec');
  if (!src) throw new Error('没有素材。至少需要：交底书 / 专利名称');

  logLine(`生成说明书 ← ${src.label}`);
  let text = '';

  if (hasModel()) {
    try {
      if (src.kind === 'disclosure') {
        const r = unwrap(await window.api.patent.fromDisclosure({
          title: S.title, disclosure: src.text, labels: S.labels,
          style: S.kind,
          templateSample: (S.templates.find((t) => t.id === S.activeTemplate) || {}).samples
            ? (S.templates.find((t) => t.id === S.activeTemplate).samples || []).map((x) => x.text).join('\n\n')
            : '',
          model: S.chatModel, temperature: S.opts.temperature
        }));
        text = r.text;
      } else {
        const r = unwrap(await window.api.patent.fromTitle({
          title: S.title, field: S.field, coreIdea: S.coreIdea,
          labels: S.labels, kind: S.kind, count: 8,
          model: S.chatModel, temperature: S.opts.temperature + 0.05
        }));
        text = r.specText;
      }
    } catch (e) {
      logLine('模型生成说明书失败，改用离线引擎：' + e.message, 'wn');
    }
  }
  if (!text) {
    const off = await GEN.offline();
    text = off.specText;
  }

  S.specText = text;
  S.stepDone.spec = true;
  return { text, from: src.label, chars: countChars(text) };
};

/**
 * 生成说明书附图（图 + 附图说明文字）
 *  - 没有附图时用矢量引擎画 4 张（主视/俯视/局部放大/立体）
 *  - 有附图时只用现有附图
 *  - 然后生成「附图说明」段落并写回说明书
 */
GEN.specfigs = async function (o = {}) {
  const m = GEN.mat();
  if (!m.title) throw new Error('附图要按名称画，请先填专利名称');

  let drawn = 0;
  if (!m.figures) {
    if (o.force === false) return { skipped: true, reason: '还没有附图，且已关闭自动绘制' };
    logLine('没有附图，用矢量引擎绘制 4 张标准视图…');
    const VECS = [
      { kind: 'main', name: '主视图' },
      { kind: 'top', name: '俯视图' },
      { kind: 'detail', name: '局部放大图' },
      { kind: 'iso', name: '立体示意图' }
    ];
    const labelsObj = Object.fromEntries(S.labels.map((l) => [l.no, l.no]));
    for (const v of VECS) {
      const svg = FIG.draw(v.kind, { labels: labelsObj });
      const png = await GEN.raster(svg, 2);
      S.figures.push({
        id: uid(), name: v.name + '.png', dataUrl: png || '', svg,
        caption: '图' + (S.figures.length + 1),
        viewType: v.name, note: '矢量绘制',
        isSvg: !png
      });
      drawn++;
    }
    logLine(`已绘制 ${drawn} 张矢量附图`);
  }

  // 生成附图说明文字
  logLine('生成附图说明段落…');
  let figureDesc = '';
  let embodiment = '';

  if (hasModel()) {
    try {
      const r = unwrap(await window.api.patent.fromFigures({
        title: S.title, field: S.field, kind: S.kind,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        labels: S.labels,
        extra: S.coreIdea || '',
        disclosure: S.disclosure || '',
        model: S.chatModel,
        temperature: S.opts.temperature
      }));
      figureDesc = r.split.figureDesc || '';
      embodiment = r.split.embodiment || '';
    } catch (e) {
      logLine('模型生成附图说明失败，改用离线引擎：' + e.message, 'wn');
    }
  }
  if (!figureDesc) {
    const r = unwrap(await window.api.offline.fromFigures({
      title: S.title, kind: S.kind, labels: S.labels,
      figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
      disclosure: S.disclosure || '', extra: S.coreIdea || ''
    }));
    figureDesc = r.split.figureDesc || '';
    embodiment = r.split.embodiment || '';
  }

  /* 附图说明写回说明书。
   * 用户自己写过的「附图说明」不冲掉 —— 只有空段或者只写了"无"才回填，
   * 否则等于把人家改好的东西悄悄替换了。想强制覆盖传 overwriteFigDesc:true。 */
  let wroteSpec = false;
  let keptExisting = false;
  if (S.specText && figureDesc) {
    const cur = GEN.getFigureSection(S.specText);
    const trivial = !cur || /^无[。.]?$/.test(cur.trim());
    if (trivial || o.overwriteFigDesc) {
      S.specText = GEN.setFigureSection(S.specText, figureDesc);
      wroteSpec = true;
      logLine('附图说明已写入说明书');
    } else {
      keptExisting = true;
      logLine('说明书里已有附图说明，未覆盖（需要替换请在生成结果里手动采纳）', 'wn');
    }
  }
  S.stepDone.specfigs = true;

  return { figureDesc, embodiment, drawn, total: S.figures.length, wroteSpec, keptExisting };
};

/* ---------- 一键全生成 ---------- */

/**
 * 按现有素材，把四项一次生成。
 * 顺序有讲究：说明书先出来，摘要和权利要求才有最好的素材可用。
 * 已经有内容的默认不覆盖 —— 用户改过的东西，不许被自动流程冲掉。
 */
GEN.all = async function (o = {}) {
  const m = GEN.mat();
  if (!m.title && !m.disclosure && !m.spec) {
    throw new Error('手里还没有素材。先填一个专利名称，或导入交底书/说明书');
  }
  GEN.invalidate();

  const log = [];
  const step = async (name, fn) => {
    setStatus(`生成${name}…`, 'wait');
    try {
      const r = await fn();
      if (r.skipped) {
        log.push({ name, ok: false, msg: r.reason });
        logLine(`${name}：跳过（${r.reason}）`, 'wn');
      } else {
        log.push({ name, ok: true, msg: r.from ? `依据${r.from}` : '' });
        logLine(`${name}：完成`, 'ok');
      }
    } catch (e) {
      log.push({ name, ok: false, msg: e.message });
      logLine(`${name}：失败（${e.message}）`, 'er');
    }
  };

  // 说明书 → 附图 → 权利要求 → 摘要
  // 说明书要是刚由本流程生成，附图说明段是空的，必须允许回填
  let specFresh = false;
  await step('说明书', async () => {
    const r = await GEN.spec(o);
    specFresh = !r.skipped;
    return r;
  });
  await step('说明书附图', () => GEN.specfigs({ ...o, overwriteFigDesc: specFresh || o.overwriteFigDesc }));
  await step('权利要求书', () => GEN.claims(o));
  await step('说明书摘要', () => GEN.abstract(o));

  GEN.invalidate();
  refreshMetrics();

  const ok = log.filter((x) => x.ok).length;
  const fail = log.filter((x) => !x.ok);
  if (ok) {
    toast(`生成完成 ${ok} 项${fail.length ? '，' + fail.length + ' 项跳过' : ''}`, fail.length ? 'wn' : 'ok', 6000);
  } else {
    toast('没有生成任何内容：' + fail.map((f) => f.name + '-' + f.msg).join('；'), 'er', 8000);
  }
  return log;
};

/* 挂到调试钩子上，供自动化测试直接调用 */
window.__PS__ = window.__PS__ || {};
window.__PS__.GEN = GEN;
window.__PS__.genAll = () => GEN.all();
