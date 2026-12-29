/**
 * 专利撰写引擎
 * 负责提示词组装 → 模型调用 → 输出清洗
 */

const llm = require('./llm');
const P = require('./prompts');

/* ---------- 输出清洗 ---------- */

// 去掉 markdown 代码围栏
function stripFences(t) {
  return String(t || '')
    .replace(/^```[a-zA-Z]*\s*/gm, '')
    .replace(/```\s*$/gm, '')
    .trim();
}

// 去掉模型爱加的开场白
function stripPreamble(t) {
  let s = stripFences(t);
  s = s.replace(/^(好的|以下是|下面我|根据您提供的|我为您|这是)[^\n]{0,40}\n+/i, '');
  s = s.replace(/^(以下|下面)[^\n]{0,30}(：|:)\s*\n+/i, '');
  return s.trim();
}

// 去掉结尾自评
function stripTrailer(t) {
  let s = String(t || '');

  /* 字数统计这类元信息必须清掉。
     模型很爱在正文末尾补一句「（全文共计2586字）」，看着像负责，
     实际是把草稿痕迹交到审查员手上 —— 正经专利文本不会自带字数统计。
     括号形式与裸行形式都要处理，全角半角括号都算。 */
  s = s.replace(/[（(]\s*(?:全文|正文|本文)?\s*(?:共|约|计)?\s*[\d,，]{2,6}\s*字\s*[）)]\s*$/g, '');
  s = s.replace(/\n+(?:全文|正文|本文)\s*(?:共|约|计)?\s*[\d,，]{2,6}\s*字[\s。.]*$/g, '');

  s = s.replace(/\n+(以上|希望|如需要|如需|注：|说明：)[\s\S]{0,120}$/i, '');
  s = s.replace(/\n+(请|若|如果)[^\n]{0,60}(调整|修改|告知|确认)[^\n]{0,20}$/i, '');
  return s.trim();
}

// 统一：全角化中文标点、去掉多余空行
function normalizeText(t) {
  let s = String(t || '');
  s = s.replace(/\r\n/g, '\n');
  s = s.replace(/[ \t]+\n/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  // 中文后接半角标点 → 全角
  s = s.replace(/([\u4e00-\u9fa5])\s*,\s*/g, '$1，');
  s = s.replace(/([\u4e00-\u9fa5])\s*;\s*/g, '$1；');
  s = s.replace(/([\u4e00-\u9fa5])\s*\.\s*(?=\n|$)/g, '$1。');
  // 数字/字母后紧跟中文句号通常是单位误用，保留
  s = s.replace(/。{2,}/g, '。');
  s = s.replace(/，{2,}/g, '，');
  // 去掉行首的编号残留（模型有时给 1. 2. 列表）
  s = s.replace(/^[ \t]*[-*+]\s+/gm, '');
  /* Markdown 行内标记：**加粗**、*斜体*、`代码`、__下划线__。
     专利正文不许有这些符号，导出 Word 会原样带进正文变成"**工作过程如下**"。
     只脱掉符号，文字保留 —— 那段话本身是正文，不是废话。 */
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1');
  s = s.replace(/__([^_\n]+)__/g, '$1');
  s = s.replace(/(?<![*\w])\*([^*\n]+)\*(?![*\w])/g, '$1');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  // 标题井号：行首 1~6 个 # 加空格
  s = s.replace(/^[ \t]*#{1,6}\s+/gm, '');
  return s.trim();
}

function clean(t) {
  return normalizeText(stripTrailer(stripPreamble(t)));
}

/* ---------- 通用调用 ---------- */

async function callModel({ model, system, user, temperature = 0.35, maxTokens = 6000, jsonMode = false, images = null }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });

  if (images && images.length) {
    const content = [{ type: 'text', text: user }];
    images.forEach((img) => {
      content.push({ type: 'image', dataUrl: img.dataUrl || img });
    });
    messages.push({ role: 'user', content });
  } else {
    messages.push({ role: 'user', content: user });
  }

  const r = await llm.chat({ model, messages, temperature, maxTokens, jsonMode });
  return r;
}

/* ---------- 1. 附图 → 说明书 ---------- */

async function fromFigures(req = {}) {
  const {
    title, figures = [], labels = [], techField = '', extra = '',
    disclosure = '', model, temperature = 0.3
  } = req;

  if (!figures.length) throw new Error('请先添加至少一张附图');

  // 名称缺失时拒绝生成 —— 模型会照着错名字写整篇，代价比报错大得多
  const pend = (labels || []).filter((l) => !l.name || l.name === '待确认');
  if (pend.length) {
    throw new Error(`附图标记表有 ${pend.length} 项缺名称（标号 ${pend.map((l) => l.no).join('、')}），请补全后再生成`);
  }

  const pr = P.figuresPrompt({ title, figures, labels, techField, extra, disclosure });
  // 带交底书时上下文长很多，输出上限跟着放宽，否则实施方式会被截断
  const maxTokens = String(disclosure || '').trim() ? 8000 : 6000;
  const r = await callModel({
    model, system: pr.system, user: pr.user,
    temperature, maxTokens
  });

  const text = clean(r.text);
  const inj = injectLabels(text, labels || []);
  const soft = softenFabricatedNumbers(inj.text);
  return {
    text: soft.text,
    split: splitFigurePart(soft.text),
    usage: r.usage,
    raw: r.raw,
    postprocess: {
      labelsAdded: inj.added,
      labelsMissed: inj.missed,
      numbersSoftened: soft.changes,
      audit: auditLabels(soft.text, labels || [])
    }
  };
}

function splitFigurePart(text) {
  const t = String(text || '');
  const di = t.search(/附图说明/);
  const si = t.search(/具体实施方式/);
  if (di >= 0 && si > di) {
    return {
      figureDesc: t.slice(di + 4, si).replace(/^[：:\s]+/, '').trim(),
      embodiment: t.slice(si + 6).replace(/^[：:\s]+/, '').trim()
    };
  }
  if (si >= 0) {
    return { figureDesc: '', embodiment: t.slice(si + 6).replace(/^[：:\s]+/, '').trim() };
  }
  return { figureDesc: '', embodiment: t };
}

/* ---------- 2. 交底书 → 说明书 ---------- */

async function fromDisclosure(req = {}) {
  const {
    title, disclosure, labels = [], style = 'utility', templateSample = '',
    model, temperature = 0.3
  } = req;

  if (!disclosure || disclosure.trim().length < 60) {
    throw new Error('交底书内容过短（少于 60 字），请确认已正确读取');
  }

  const pr = P.disclosurePrompt({ title, disclosure, labels, style, templateSample });
  const r = await callModel({
    model, system: pr.system, user: pr.user,
    temperature, maxTokens: 8000
  });

  const cleaned = clean(r.text);
  // 二次处理：补标记 + 软化编造数据（模型经常不听话，这里用确定性规则兜底）
  const inj = injectLabels(cleaned, labels || []);
  const soft = softenFabricatedNumbers(inj.text);
  const audit = auditLabels(soft.text, labels || []);

  return {
    text: soft.text,
    usage: r.usage,
    raw: r.raw,
    postprocess: {
      labelsAdded: inj.added,
      labelsMissed: inj.missed,
      numbersSoftened: soft.changes,
      audit
    }
  };
}

/* ---------- 3. 权利要求书 ---------- */

/**
 * 把权利要求里的附图标记强制规范成"名称（数字）"。
 *
 * 为什么要这一道：提示词里写了要求，但模型经常不照做 —— 实测本地 14B 会写成
 * "固定架2"，甚至同一个词前面带括号后面不带。只靠提示词不可靠，这里按标记表
 * 做一遍确定性替换，模型听不听话都能保证格式对。
 *
 * 依据《专利法实施细则》第二十二条第四款：标记须"置于括号内"。
 *
 * 做法：用标记表里的真实部件名 + 编号构造匹配，只对"名称紧跟该编号且尚未带
 * 括号"的写法补括号。编号必须来自标记表，避免把"图2""权利要求2"误伤。
 */
function normalizeClaimLabels(text, labels) {
  const list = Array.isArray(labels) ? labels.filter((l) => l && l.name && l.no != null) : [];
  if (!list.length) return { text: String(text || ''), fixed: 0 };

  let s = String(text || '');
  let fixed = 0;

  // 长名称优先替换，避免"压力传感器"被"传感器"抢先匹配掉一半
  const sorted = list.slice().sort((a, b) => String(b.name).length - String(a.name).length);

  for (const l of sorted) {
    const nm = String(l.name).replace(/\s+/g, '');
    const no = String(l.no);
    if (!nm) continue;

    // 已经带括号的（全角或半角）先跳过，不做二次包裹
    // 匹配：名称 + 可选空白 + 该编号，且编号后面不能是数字或右括号
    const esc = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${esc}\\s*${no}(?![\\d）)])`, 'g');
    s = s.replace(re, () => { fixed += 1; return `${nm}（${no}）`; });
  }

  // 把"（（2））"这类重复括号收一下
  s = s.replace(/（\s*（(\d{1,3})）\s*）/g, '（$1）');
  s = s.replace(/（\s*(\d{1,3})\s*）/g, '（$1）');

  return { text: s, fixed };
}

async function claims(req = {}) {
  const { title, specText, disclosure, count = 8, kind = 'utility', model, temperature = 0.28, labels = [] } = req;

  const pr = P.claimsPrompt({ title, specText, disclosure, count, kind, labels });
  const r = await callModel({
    model, system: pr.system, user: pr.user,
    temperature, maxTokens: 5000
  });

  let text = clean(r.text);
  // 去掉模型可能加上的标题
  text = text.replace(/^#*\s*权利要求书\s*\n+/i, '');

  const problems = [];

  // 附图标记格式兜底：按标记表强制补括号，不依赖模型是否遵守提示词
  const nrm = normalizeClaimLabels(text, labels);
  text = nrm.text;
  if (nrm.fixed) problems.push(`已自动为 ${nrm.fixed} 处附图标记补上括号`);

  // 校验编号连续性
  const nums = (text.match(/^\s*(\d+)[.．、]/gm) || []).map((s) => parseInt(s, 10));
  if (!nums.length) problems.push('未识别到"1."格式的编号');
  else {
    const expect = nums.map((_, i) => i + 1);
    if (nums.join(',') !== expect.join(',')) problems.push(`编号不连续：${nums.join(',')}`);
  }

  return { text, items: parseClaims(text), usage: r.usage, problems };
}

function parseClaims(text) {
  const out = [];
  let cur = null;
  String(text).split(/\n/).forEach((ln) => {
    const m = ln.match(/^\s*(\d+)[.．、]\s*(.*)$/);
    if (m) {
      if (cur) out.push(cur);
      cur = { no: parseInt(m[1], 10), text: m[2].trim(), type: m[1] === '1' ? '独立' : '从属' };
    } else if (cur && ln.trim()) {
      cur.text += ln.trim();
    }
  });
  if (cur) out.push(cur);
  out.forEach((c) => {
    if (c.no > 1) c.type = /根据权利要求\s*[\d\s至~\-和或、]+所述/.test(c.text) ? '从属' : '独立';
    const rm = c.text.match(/根据权利要求\s*([\d\s至~\-和或、]+)\s*所述/);
    c.refs = rm ? rm[1].replace(/\s/g, '') : null;
  });
  return out;
}

/* ---------- 4. 名称 → 全文 ---------- */

async function fromTitle(req = {}) {
  const {
    title, field = '', coreIdea = '', labels = [], kind = 'utility', count = 8,
    model, temperature = 0.4, withClaims = true
  } = req;

  if (!title || !title.trim()) throw new Error('请先填写专利名称');

  const pr = P.fromTitlePrompt({ title, field, coreIdea, labels, kind, count });
  const r = await callModel({
    model, system: pr.system, user: pr.user,
    temperature, maxTokens: 9000
  });

  let text = clean(r.text);
  const { spec, claimsPart, abstract } = splitFullDoc(text);

  /* 先清掉编造的图号与标记，再补标记 —— 顺序不能反。
     反过来的话，先补的标记会被后面的清洗当成"编造"再擦一次。 */
  let strip = stripPhantomRefs(spec, { figureCount: 0, labels: [] });
  let expanded = null;

  /* 具体实施方式不够长就单独再要一轮。
     本地 14B 这一档一次写不到位，实测常停在 800~1000 字；
     与其放宽指标让它永远不达标，不如只针对这一段再要一次，成本可控。 */
  const EMB_MIN = 1100;
  const si = strip.text.search(/具体实施方式/);
  const embLen = si >= 0 ? (strip.text.slice(si).match(/[\u4e00-\u9fa5]/g) || []).length : 0;

  if (embLen > 200 && embLen < EMB_MIN) {
    try {
      const ep = P.expandPrompt({ title, specText: strip.text, labels });
      const er = await callModel({
        model, system: ep.system, user: ep.user,
        temperature: Math.min(0.6, temperature + 0.08), maxTokens: 4000
      });
      const add = clean(stripTrailer(er.text));
      if ((add.match(/[\u4e00-\u9fa5]/g) || []).length >= 150) {
        // 接在实施方式末尾，前面已写的内容一个字不动
        const merged = strip.text.replace(/\s+$/, '') + '\n\n' + add;
        // 再清一遍：补写同样可能带图号与标记
        strip = stripPhantomRefs(merged, { figureCount: 0, labels: [] });
        expanded = { before: embLen, added: (add.match(/[\u4e00-\u9fa5]/g) || []).length };
      }
    } catch (e) {
      /* 补写失败不影响主流程 —— 已经有一份能用的稿子在手上，
         不能因为"锦上添花"的那一步失败，把整篇稿子丢掉。 */
      expanded = { error: e.message };
    }
  }

  // 补标记 + 软化编造数据
  const inj = injectLabels(strip.text, labels || []);
  const soft = softenFabricatedNumbers(inj.text);

  return {
    specText: soft.text,
    claimsText: withClaims ? claimsPart : '',
    abstractText: abstract,
    full: text,
    usage: r.usage,
    postprocess: {
      labelsAdded: inj.added,
      labelsMissed: inj.missed,
      numbersSoftened: soft.changes,
      phantomRefs: strip.removedRefs,
      phantomLabels: strip.removedLabels,
      expanded,
      audit: auditLabels(soft.text, labels || [])
    }
  };
}

function splitFullDoc(text) {
  const t = String(text || '');
  // 定位权利要求书
  let spec = t, claimsPart = '', abstract = '';
  const ci = t.search(/\n\s*#*\s*权利要求书/);
  if (ci > 0) {
    spec = t.slice(0, ci).trim();
    claimsPart = t.slice(ci).replace(/^\s*#*\s*权利要求书\s*\n*/, '').trim();
  }
  // 摘要
  const ai = spec.search(/\n\s*#*\s*说明书摘要/);
  if (ai > 0) {
    abstract = spec.slice(ai).replace(/^\s*#*\s*说明书摘要\s*\n*/, '').trim();
    spec = spec.slice(0, ai).trim();
  }
  // 去掉说明书标题残留
  spec = spec.replace(/^\s*#*\s*说明书\s*\n+/, '').trim();
  return { spec, claimsPart, abstract };
}

/* ---------- 5. 润色 ---------- */

async function polish(req = {}) {
  const { text, mode = 'deai', model, temperature = 0.45, chunk = 3200 } = req;
  if (!text || text.trim().length < 40) throw new Error('文本过短，无需润色');

  const pr = P.polishPrompt({ text: '__CHUNK__', mode });

  // 长文本分块处理，按段落边界切
  const chunks = splitByLength(text, chunk);
  const outs = [];
  for (let i = 0; i < chunks.length; i++) {
    const user = pr.user.replace('__CHUNK__', chunks[i]);
    const r = await callModel({
      model, system: pr.system, user,
      temperature, maxTokens: Math.min(8000, Math.ceil(chunks[i].length * 2.2))
    });
    outs.push(clean(r.text));
  }
  return { text: outs.join('\n\n'), chunkCount: chunks.length };
}

function splitByLength(text, max) {
  const paras = String(text).split(/\n\n+/);
  const out = [];
  let buf = '';
  for (const p of paras) {
    if ((buf + '\n\n' + p).length > max && buf) {
      out.push(buf.trim());
      buf = p;
    } else {
      buf = buf ? buf + '\n\n' + p : p;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.length ? out : [String(text)];
}

/* ---------- 6. 视觉识别附图 ---------- */

async function recognizeFigure(req = {}) {
  const { image, title, knownLabels = [], model } = req;
  const prompt = P.visionPrompt({ title, knownLabels });

  const r = await callModel({
    model,
    system: '你是专利附图识别专家。只输出合法 JSON。',
    user: prompt,
    temperature: 0.1,
    maxTokens: 2500,
    images: [image]
  });

  const parsed = parseJsonLoose(r.text);
  return { result: parsed, raw: r.text };
}

function parseJsonLoose(t) {
  let s = String(t || '').trim();
  s = s.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i >= 0 && j > i) s = s.slice(i, j + 1);
  try {
    return JSON.parse(s);
  } catch {
    // 尝试修复常见问题：单引号、尾逗号
    const fixed = s
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/'/g, '"');
    try { return JSON.parse(fixed); } catch { return null; }
  }
}

/* ---------- 7. 摘要生成 ---------- */

async function makeAbstract(req = {}) {
  const { title, specText, model } = req;
  const r = await callModel({
    model,
    system: P.SYS_EXAMINER,
    user: `请为下面的专利撰写说明书摘要，不超过 300 字，一段话，不换行，不出现"本实用新型"以外的自称，末尾加一句"摘要附图：图1"。

【专利名称】${title}

【说明书】
${String(specText).slice(0, 5000)}`,
    temperature: 0.25,
    maxTokens: 900
  });
  return { text: clean(r.text) };
}

/* ---------- 附图标记注入（确定性，不依赖模型） ---------- */

/**
 * 模型经常漏写附图标记（"立柱" 而非 "立柱3"）。
 * 这里用规则方式在正文首次出现部件名时补上编号，
 * 后续出现保持原文，避免通篇堆数字。
 *
 * @param {string} text  说明书正文
 * @param {Array}  labels [{no:'3', name:'承载架立柱'}]
 * @param {object} opt
 *   repeat  {boolean} 是否每次出现都补编号
 *   bracket {boolean} 补出来的标号要不要带括号（权利要求书为 true）
 */
function injectLabels(text, labels, opt = {}) {
  if (!text || !labels || !labels.length) return { text, added: [], missed: [] };

  const { repeat = false } = opt;
  let out = String(text);
  const added = [];
  const missed = [];

  // 说明书的附图说明段与结尾套话不注入
  const guardRe = /^(附图说明|技术领域|背景技术|发明内容)\s*$/;
  const tailRe = /以上所述仅为本实用新型|以上所述仅为本发明/;
  /* 「附图标记说明：1-机箱壳体；2-进风孔…」这一行本身已经是"标号-名称"格式，
   * 再注入编号会变成「1-机箱壳体1」，是明显的形式错误。整行跳过。 */
  const markListRe = /附图标记说明/;

  // 按行处理，便于跳过标题行
  const lines = out.split('\n');
  const res = [];

  for (const line of lines) {
    if (guardRe.test(line.trim())) { res.push(line); continue; }
    if (markListRe.test(line)) {
      // 标记说明行里的部件视为"已出现"，避免被统计成 missed
      for (const l of labels) {
        const nm = String(l.name || '').trim();
        if (nm && line.includes(nm) && !added.includes(String(l.no))) added.push(String(l.no));
      }
      res.push(line);
      continue;
    }

    let ln = line;
    // 结尾套话段整段跳过
    if (tailRe.test(ln)) { res.push(ln); continue; }

    for (const l of labels) {
      const no = String(l.no);
      const name = String(l.name || '').trim();
      if (!name) continue;

      /* 已经标过号的三种写法都要认，否则会重复注入：
       *   权利要求书  固定架（2）   ← 离线和在线模型给权利要求用的格式
       *   说明书正文  固定架2       ← 本实用新型正文的写法
       *   半角括号    固定架(2)     ← 模型偶尔吐半角
       * 只认最后一种的话，权利要求里正确的「固定架（2）」会被当成没标号，
       * 再注入一次变成「固定架2（2）」—— 我第一版就是这么错的。 */
      const esc = escapeRe(name);
      const bracketed = new RegExp(esc + '\\s*[（(]\\s*' + escapeRe(no) + '\\s*[）)](?!\\d)');
      const bare = new RegExp(esc + '\\s*' + escapeRe(no) + '(?!\\d)');
      if (bracketed.test(ln) || bare.test(ln)) {
        if (!added.includes(no)) added.push(no);
        continue;
      }

      // 找到名称出现位置，在首次（或每次）出现后插入编号
      const nameRe = new RegExp(esc, 'g');
      if (!nameRe.test(ln)) { continue; }

      // 只处理短名称，长名称容易误伤
      if (name.length > 8) continue;

      /* 权利要求书里的标号必须带括号（专利法实施细则第二十二条第四款），
       * 说明书正文里不带括号。同一个函数两边都用，靠这个开关区分。 */
      const wrap = opt.bracket ? `（${no}）` : no;

      let count = 0;
      ln = ln.replace(nameRe, (m, offset, full) => {
        count += 1;
        if (!repeat && count > 1) return m;
        // 后面紧跟数字的不要重复加
        const after = full.slice(offset + m.length, offset + m.length + 3);
        if (/^\d/.test(after)) return m;
        // 后面已经有括号数字的也不要再加
        if (/^\s*[（(]\s*\d+\s*[）)]/.test(after)) return m;
        return m + wrap;
      });

      if (count > 0 && !added.includes(no)) added.push(no);
    }
    res.push(ln);
  }

  // 统计完全没出现的部件（带括号与不带括号都算出现）
  const body = res.join('\n');
  for (const l of labels) {
    const no = String(l.no);
    const esc = escapeRe(String(l.name || ''));
    const seen = new RegExp(esc + '\\s*(?:[（(]\\s*' + escapeRe(no) + '\\s*[）)]|' + escapeRe(no) + '(?!\\d))');
    if (!seen.test(body)) missed.push({ no, name: l.name });
  }

  return { text: res.join('\n'), added, missed };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 清掉没有依据的图号与编造的标记。
 *
 * 为什么必须有这道：模型拿到一个光秃秃的专利名称时，很爱在背景技术里
 * 顺手写「如图1所示」「固定架10与主板20连接」，读起来特别像真专利，
 * 但用户手上根本没有这些图和标记。交到审查员手里，说明书引用了不存在的
 * 附图，是明摆着的硬伤，而且用户未必看得出来。
 *
 * 关键取舍：只拆掉引用短语本身，不删整句。
 * 早期版本把带「如图1所示」的句子整句删掉，结果「具体实施方式」里每段
 * 都带一句"如图1所示"，删完只剩空标题 —— 那比留着错引用还糟。现在改成
 * 只摘掉引用部分，句子余下的结构描述全部保留。
 *
 * @param {string} text  待清洗正文
 * @param {object} opt   { figureCount: 实际图张数, labels: 附图标记表 }
 */
function stripPhantomRefs(text, opt = {}) {
  const { figureCount = 0, labels = [] } = opt;
  if (!text) return { text, removedRefs: 0, removedLabels: 0 };

  let out = String(text);
  let removedRefs = 0;
  let removedLabels = 0;

  /* ---- 一、处理图号引用 ---- */
  if (figureCount <= 0) {
    /* 没有图。按「引用短语」逐种拆掉，句子骨架留着。
       顺序要从长到短，否则短的先匹配会把长的拆碎。 */
    const pats = [
      // 「下面结合图1、图2对本实施例作进一步说明」—— 引导句，整句都是废话，删整句
      /本(?:实施|实用新)例?[^。；\n]{0,12}结合附图[^。；\n]*[。；]/g,
      /下面结合(?:附图|图\s*\d+[^。；\n]{0,20})[^。；\n]*[。；]/g,
      // 「如图1所示，」/「参见图2，」/「（如图3所示）」—— 只拆短语
      /[（(]?\s*(?:如|见|参见|详见)\s*图\s*\d+(?:\s*[、，,和及至-]\s*\d+)*\s*(?:所示)?\s*[）)]?\s*[，,]?/g,
      // 「图1中」「图1、图2中」
      /图\s*\d+(?:\s*[、，,和及至-]\s*\d+)*\s*(?:中|所示|所示意)?\s*[，,]?/g
    ];
    for (const re of pats) {
      out = out.replace(re, () => { removedRefs += 1; return ''; });
    }

    /* 清理拆完留下的疤痕：行首逗号、连续空白、空括号 */
    out = out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[（(]\s*[）)]/g, '')
      .replace(/\n[，,、]\s*/g, '\n')
      .replace(/([。；])[，,、]\s*/g, '$1')
      .replace(/^[，,、]\s*/gm, '');

    /* 附图说明段整体改成「无」—— 留着一段假图号比写「无」更糟 */
    out = out.replace(
      /(附图说明)\s*\n+([\s\S]*?)(?=\n\s*具体实施方式)/,
      (m, head) => head + '\n无\n\n'
    );
  } else {
    /* 有图：只拆掉指向不存在图号的引用（只有 4 张图却引用图7） */
    out = out.replace(
      /[（(]?\s*(?:如|见|参见|详见)\s*图\s*(\d+)(?:\s*[、，,和及至-]\s*\d+)*\s*(?:所示)?\s*[）)]?\s*[，,]?/g,
      (m, no) => {
        if (parseInt(no, 10) > figureCount) { removedRefs += 1; return ''; }
        return m;
      }
    );
  }

  /* ---- 二、处理编造的数字标记 ---- */
  const known = new Set((labels || []).map((l) => String(l.name || '').trim()).filter(Boolean));
  const knownNos = new Set((labels || []).map((l) => String(l.no)));
  const noLabelTable = known.size === 0;

  /* 段落标题行不能动。否则「具体实施方式」会被当成"部件名+无编号"处理，
     连同标题一起吞掉，整篇结构就散了。 */
  const HEAD_RE = /^(技术领域|背景技术|发明内容|附图说明|具体实施方式|权利要求书|说明书摘要|实施例\d*|本实施例)\s*$/;

  /* 按行处理：拆完引用之后，先修掉纯标题行被粘连的情况 */
  out = out
    .replace(/(技术领域|背景技术|发明内容|附图说明|具体实施方式)\s*[，,、]\s*/g, '$1\n')
    .replace(/(具体实施方式)([^\n])/g, '$1\n$2');

  if (noLabelTable) {
    /* 没有标记表：模型写的"固定架10""主板20"全是编的。
       汉字 + 1~2 位数字 的紧贴组合，去掉数字部分。
       注意几个不能碰的：
         - 带单位的（8-12℃、200mm、3个）是真实数值，不是标记
         - "第一""第二"这类序数用汉字数字，不会命中 \d
         - 标题行整行跳过 */
    out = out.replace(
      /([\u4e00-\u9fa5]{2,8})(\d{1,3})(?![\d%．.℃个条倍米克吨秒分时天度元\-～~A-Za-z])/g,
      (m, name, no) => {
        if (parseInt(no, 10) > 99) return m;          // 三位数多半是真实数量
        if (/^(约|大于|小于|超过|不足|达到|降至|升至|为|是|第)$/.test(name)) return m;
        if (/图$/.test(name)) return m;                // 「如图1」不是部件标记
        removedLabels += 1;
        return name;
      }
    );
  } else {
    /* 有标记表：只保留表里有的编号，其余去掉或改成表里的编号 */
    out = out.replace(
      /([\u4e00-\u9fa5]{2,8})(\d{1,3})(?![\d%．.℃个条倍米克吨秒分时天度元\-～~A-Za-z])/g,
      (m, name, no) => {
        if (parseInt(no, 10) > 99) return m;
        if (/图$/.test(name)) return m;                // 「如图1」是图号不是部件标记
        if (knownNos.has(no) && known.has(name)) return m;
        if (known.has(name)) {
          const hit = labels.find((l) => String(l.name).trim() === name);
          if (hit) { removedLabels += 1; return name + hit.no; }
        }
        removedLabels += 1;
        return name;
      }
    );
  }

  /* ---- 三、收拾清扫后的疤痕 ---- */
  const lines = out.split('\n').map((ln) => {
    // 纯标点行、只剩空白的行清除
    if (/^[\s，,、；;。]*$/.test(ln)) return '';
    return ln.replace(/[ \t]{2,}/g, ' ').trimEnd();
  });
  out = lines.join('\n');
  out = out.replace(/\n{3,}/g, '\n\n').trim() + '\n';

  return { text: out, removedRefs, removedLabels };
}

/**
 * 清理模型编造的效果数据。
 * 专利文本中出现"提高XX%""降低XX%""缩短约70%"这类无依据数字，
 * 审查时会被要求补充实验数据，风险很高。
 * 这里把没有出处的百分比/倍数表述软化为定性说法。
 */
function softenFabricatedNumbers(text, allowedNumbers = []) {
  if (!text) return { text, changes: [] };
  const changes = [];
  let out = String(text);

  // 百分比：提升28% / 下降约30% / 提高 45 % 以上
  // 尾部的「以上/左右/多」必须一起吃掉，否则会剩下"提升明显以上"这种病句
  out = out.replace(
    /(提高|提升|增加|降低|减少|下降|缩短|节省|改善|增大|减小)(了|约|大约|近|达|幅度约)?\s*(\d{1,3}(?:\.\d+)?)\s*[%％]\s*(?:以上|以下|左右|多|余)?/g,
    (m, verb, soft, num) => {
      if (allowedNumbers.includes(num)) return m;
      changes.push(m);
      return `${verb}明显`;
    }
  );

  // 倍数：3倍 / 两倍
  out = out.replace(
    /(提高|提升|增加|降低|减少|缩短)(了|约|近|达)?\s*(\d+(?:\.\d+)?|一|二|两|三|四|五|六|七|八|九|十)\s*倍/g,
    (m) => { changes.push(m); return m.replace(/\s*(\d+(?:\.\d+)?|[一二两三四五六七八九十])\s*倍/, '较多'); }
  );

  // 软化后可能产生"下降明显。也就是下降明显。"这类重复句，做一次去重
  out = out.replace(/([^。；\n]{4,30})。\s*(也就是|即|亦即是)\1。/g, '$1。');

  return { text: out, changes };
}

/** 模型自检：找出正文里仍在但标记表没覆盖的裸部件名 */
function auditLabels(text, labels) {
  const issues = [];
  const body = String(text || '');
  (labels || []).forEach((l) => {
    const no = String(l.no);
    const name = String(l.name || '');
    if (!name) return;
    const hasNo = new RegExp(escapeRe(name) + '\\s*' + escapeRe(no) + '(?!\\d)').test(body);
    const bare = new RegExp('(^|[^\\u4e00-\\u9fa5])' + escapeRe(name) + '(?![\\u4e00-\\u9fa5\\d])').test(body);
    if (!hasNo && bare) {
      issues.push({ no, name, type: 'missing-number', msg: `"${name}"在正文中出现但未标注编号${no}` });
    } else if (!hasNo && !bare) {
      issues.push({ no, name, type: 'absent', msg: `"${name}"未在正文中出现` });
    }
  });
  return issues;
}

module.exports = {
  fromFigures, fromDisclosure, claims, fromTitle, polish,
  recognizeFigure, makeAbstract,
  parseClaims, splitFullDoc, clean, splitByLength, parseJsonLoose,
  injectLabels, softenFabricatedNumbers, auditLabels, stripPhantomRefs,
  normalizeClaimLabels
};
