/**
 * docx 读写
 * 读：mammoth 提取纯文本 + 段落结构
 * 写：docx 库按国知局格式生成
 */

const fs = require('fs');
const path = require('path');
const mammoth = require('mammoth');
const {
  Document, Packer, Paragraph, TextRun, AlignmentType,
  HeadingLevel, PageNumber, Header, Footer, convertMillimetersToTwip,
  ImageRun
} = require('docx');

/* ================= 读 ================= */

async function readDocx(filePath) {
  const buf = fs.readFileSync(filePath);
  const r = await mammoth.extractRawText({ buffer: buf });
  return (r.value || '').replace(/\r\n/g, '\n').trim();
}

/** 解析模板：提取章节骨架 + 真实排版格式（字体/字号/行距/缩进/对齐） */
async function parseTemplate(filePath) {
  const buf = fs.readFileSync(filePath);
  const raw = (await mammoth.extractRawText({ buffer: buf })).value || '';

  // 识别章节标题
  const SECTION_KEYS = [
    '技术领域', '背景技术', '发明内容', '实用新型内容', '附图说明',
    '具体实施方式', '权利要求书', '说明书摘要', '摘要附图',
    '发明名称', '技术方案', '有益效果'
  ];

  const lines = raw.split('\n').map((s) => s.trim());
  const outline = [];
  const samples = [];
  let curKey = null;
  let curBuf = [];

  lines.forEach((ln) => {
    if (!ln) return;
    const hit = SECTION_KEYS.find((k) => ln.replace(/[\s　:：]/g, '') === k || ln.startsWith(k));
    if (hit && ln.length < 30) {
      if (curKey) samples.push({ section: curKey, text: curBuf.join('\n').slice(0, 600) });
      curKey = hit;
      curBuf = [];
      outline.push({ type: 'heading', text: ln, key: hit });
    } else {
      if (curKey) curBuf.push(ln);
      outline.push({ type: 'para', text: ln });
    }
  });
  if (curKey) samples.push({ section: curKey, text: curBuf.join('\n').slice(0, 600) });

  // 从 XML 直接读真实排版参数（mammoth 读不到字体字号）
  const style = await readRealStyle(buf);

  return {
    raw,
    outline,
    sections: [...new Set(outline.filter((o) => o.type === 'heading').map((o) => o.key))],
    samples,
    style,
    charCount: raw.replace(/\s/g, '').length
  };
}

/**
 * 直接解析 document.xml，提取正文最常用的排版参数。
 * 取法：统计所有 run/paragraph 的属性，取出现次数最多的那组（众数），
 * 比"取第一段"更稳 —— 模板第一段常是标题，不代表正文。
 */
async function readRealStyle(buf) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(buf);
  const xml = (await zip.file('word/document.xml').async('string')) || '';
  const stylesXml = zip.file('word/styles.xml')
    ? (await zip.file('word/styles.xml').async('string')) : '';

  const all = xml + stylesXml;

  const mode = (re, pick) => {
    const cnt = new Map();
    let m;
    const g = new RegExp(re.source, 'g');
    while ((m = g.exec(all)) !== null) {
      const v = pick(m);
      if (v) cnt.set(v, (cnt.get(v) || 0) + 1);
    }
    if (!cnt.size) return null;
    return [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };

  // 中文字体
  const eastAsia = mode(/w:eastAsia="([^"]+)"/, (m) => m[1]);
  const ascii = mode(/w:ascii="([^"]+)"/, (m) => m[1]);

  // 字号：w:sz 半磅值，24 = 小四(12pt)
  const szRaw = mode(/<w:sz w:val="(\d+)"\/>/, (m) => m[1]);
  const size = szRaw ? parseInt(szRaw, 10) : 24;

  // 行距：w:line（240 = 单倍，360 = 1.5倍）
  const lineRaw = mode(/<w:line w:val="(\d+)"[^>]*w:lineRule="auto"/, (m) => m[1])
    || mode(/w:line="(\d+)"/, (m) => m[1]);
  const line = lineRaw ? parseInt(lineRaw, 10) : 360;

  // 首行缩进：w:firstLine
  const firstRaw = mode(/<w:ind[^>]*w:firstLine="(\d+)"/, (m) => m[1])
    || mode(/w:firstLine="(\d+)"/, (m) => m[1]);
  const firstLine = firstRaw ? parseInt(firstRaw, 10) : 480;

  // 对齐
  const jcRaw = mode(/<w:jc w:val="(\w+)"\/>/, (m) => m[1]);

  // 颜色（只看正文，不看 styles.xml 里的主题色，否则误报一堆）
  const colors = [...new Set((xml.match(/<w:color w:val="([^"]+)"/g) || [])
    .map((s) => (s.match(/"([^"]+)"/) || [])[1])
    .filter((c) => c && !/^(auto|000000)$/i.test(c)))];

  return {
    font: { eastAsia: eastAsia || '宋体', ascii: ascii || 'Times New Roman' },
    size,
    sizePt: (size / 2).toFixed(1),
    line,
    lineDesc: line === 240 ? '单倍' : line === 360 ? '1.5 倍' : line === 480 ? '2 倍' : (line / 240).toFixed(2) + ' 倍',
    firstLine,
    // twips → 字符数：1 字符宽 ≈ 字号磅值 = size/2 pt = size/2*20 twips
    firstLineChars: (firstLine / (size * 10)).toFixed(1),
    align: jcRaw || 'both',
    foreignColors: colors,
    // 兼容旧字段
    hasNumberedHeadings: false,
    headingCount: 0,
    paraCount: lines0(xml),
    sample: ''
  };
}

function lines0(xml) {
  return (xml.match(/<w:p[ >]/g) || []).length;
}

/* ================= 写 ================= */

const CN_SONG = '宋体';
const CN_HEI = '黑体';
const EN_TIMES = 'Times New Roman';
// 交付文档字体颜色一律黑色（避免继承模板里的红色占位提示）
const INK = '000000';

/** 1×1 透明 PNG。SVG 附图在 Word 2016 及更早版本里需要一个位图兜底，否则整块空白。 */
/* 附图在纸面上的尺寸上限（px @96dpi）。
   W=560 对应 14.8cm，版心宽 16cm 留一点余量；
   H=420 对应 11.1cm，按「一页放两张图」倒推 —— 版心高 247mm 扣掉标题和两行图注，
   每张最多 111mm。设大了方图会到 14.8cm，两张必然排不进一页。
   放成模块级常量是为了让测试能读到，不用在测试里手抄数字。 */
const FIG_MAX_W = 560;
const FIG_MAX_H = 420;

const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * 排版参数默认值（国知局常规格式）。
 * 导入模板后由 applyTemplateStyle() 覆盖 —— 用户说"参照模板撰写"，
 * 那字号行距缩进这些就得真的跟着模板走，不是只学章节名。
 */
const FMT = {
  song: CN_SONG,      // 正文字体
  hei: CN_HEI,        // 标题字体
  en: EN_TIMES,       // 西文字体
  bodySize: 24,       // 正文 小四
  titleSize: 32,      // 专利名称 三号
  secSize: 24,        // 章节标题 小四
  line: 360,          // 1.5 倍行距
  firstLine: 480      // 首行缩进 2 字符
};

function applyTemplateStyle(st) {
  if (!st) return;
  if (st.font) {
    if (st.font.eastAsia) FMT.song = st.font.eastAsia;
    if (st.font.ascii) FMT.en = st.font.ascii;
  }
  if (Number.isFinite(st.size) && st.size >= 16 && st.size <= 48) FMT.bodySize = st.size;
  if (Number.isFinite(st.line) && st.line >= 200 && st.line <= 720) FMT.line = st.line;
  if (Number.isFinite(st.firstLine) && st.firstLine >= 0 && st.firstLine <= 1200) FMT.firstLine = st.firstLine;
  // 标题比正文大一号，跟随模板正文比例
  FMT.secSize = FMT.bodySize;
  FMT.titleSize = Math.min(48, FMT.bodySize + 8);
}

function resetStyle() {
  FMT.song = CN_SONG; FMT.hei = CN_HEI; FMT.en = EN_TIMES;
  FMT.bodySize = 24; FMT.titleSize = 32; FMT.secSize = 24;
  FMT.line = 360; FMT.firstLine = 480;
}

/** 正文段落：默认宋体小四(12pt)，1.5倍行距，首行缩进2字符（可被模板覆盖） */
function bodyPara(text, opts = {}) {
  const {
    indent = true, bold = false, align = AlignmentType.JUSTIFIED,
    size = FMT.bodySize, spacing = FMT.line, spaceAfter = 0
  } = opts;
  return new Paragraph({
    alignment: align,
    spacing: { line: spacing, lineRule: 'auto', after: spaceAfter, before: 0 },
    indent: indent ? { firstLine: FMT.firstLine } : undefined,
    children: [
      new TextRun({
        text: String(text == null ? '' : text),
        font: { ascii: FMT.en, eastAsia: bold ? FMT.hei : FMT.song, hAnsi: FMT.en },
        size,
        bold,
        color: INK
      })
    ]
  });
}

/** 章节标题：黑体小四加粗，居中或左对齐，不缩进 */
function sectionTitle(text, opts = {}) {
  const { align = AlignmentType.LEFT } = opts;
  return new Paragraph({
    alignment: align,
    spacing: { line: FMT.line, lineRule: 'auto', before: 240, after: 120 },
    children: [
      new TextRun({
        text: String(text),
        font: { ascii: FMT.en, eastAsia: FMT.hei, hAnsi: FMT.en },
        size: FMT.secSize,
        bold: true,
        color: INK
      })
    ]
  });
}

/** 大标题（专利名称）：黑体三号(16pt) 居中 */
function mainTitle(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { line: 400, lineRule: 'auto', after: 320 },
    children: [
      new TextRun({
        text: String(text),
        font: { ascii: FMT.en, eastAsia: FMT.hei, hAnsi: FMT.en },
        size: FMT.titleSize,
        bold: true,
        color: INK
      })
    ]
  });
}

/** 每份文稿的居中大标题（说明书/权利要求书/说明书摘要/说明书附图 共用） */
function docTitle(text) {
  return [new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { line: FMT.line, lineRule: 'auto', before: 0, after: 240 },
    children: [new TextRun({
      text: String(text),
      font: { ascii: FMT.en, eastAsia: FMT.hei, hAnsi: FMT.en },
      size: FMT.titleSize, bold: true, color: INK
    })]
  })];
}

/**
 * 把被硬拆成两行的同一句话接回去。
 *
 * 模型输出常常按它自己的"视觉宽度"断行，于是一句话被切成两行：
 *   本实用新型涉及计算机硬件设备技术领域
 *   具体为一种用于服务器机箱的通风散热型板卡承载件。
 * 导进 Word 就是两个独立段落，前一段没有句末标点、后一段以小写语意开头，
 * 排版上是明显的不规范 —— 每段都还带着 2 字符首行缩进，读起来像断气。
 *
 * 只在"上一行没有句末标点"时合并。句号、分号、问号、叹号、引号收尾的一律不动，
 * 因为那是真的段落边界。标题行也跳过。
 */
function mergeSoftBreaks(text) {
  const HEAD = /^(技术领域|背景技术|发明内容|附图说明|具体实施方式|权利要求书|说明书摘要|说明书|实施例\s*[一二三四五六七八九十\d]*)$/;
  const ENDS_OK = /[。！？；：…"'"）)】》]\s*$/;
  const STARTS_LIST = /^\s*(?:\d+[.．、]|[（(]\d+[）)]|[一二三四五六七八九十]+[、.]|[-*+·•])/;

  const out = [];
  String(text || '').split(/\n/).forEach((raw) => {
    const ln = raw.trim();
    if (!ln) { out.push(''); return; }

    const prev = out.length ? out[out.length - 1] : '';
    const prevIsBody = prev && !HEAD.test(prev) && !ENDS_OK.test(prev);
    const curIsBody = !HEAD.test(ln) && !STARTS_LIST.test(ln);

    /* 上一段没收尾、这一行也不是新标题/新列表项 → 接上。
       接之前要看接缝处会不会连成病句：
       上一行结尾是"技术领域"这种名词性片段、下一行以"具体为/即为/其中"开头时，
       直接拼起来会变成"技术领域具体为…"，读着像口吃，得补个逗号。
       中文本来不分词间空格，其他情况一律不加任何字符。 */
    if (prevIsBody && curIsBody) {
      const needComma = /(?:领域|部分|方面|要点|内容)$/.test(prev)
        && /^(?:具体|即|其中|尤其|主要|通常|一般)/.test(ln);
      out[out.length - 1] = prev + (needComma ? '，' : '') + ln;
    } else {
      out.push(ln);
    }
  });

  return out.join('\n');
}

/**
 * 清掉正文里的"草稿痕迹"：字数统计、自我评价、待办提醒。
 *
 * 这一道必须放在导出层，不能只放在生成层。理由很实在：
 * specText 是从界面文本框里读出来的，用户可能手改过、可能粘贴过别处的稿子、
 * 也可能是上一版遗留的内容。生成时清过一遍不代表导出时还是干净的。
 * 而"（全文共计2586字）"这种东西一旦进了 Word，就是明摆着把草稿交给审查员。
 */
function scrubMeta(text) {
  let t = String(text || '');

  // 括号包裹的字数统计：全角半角都算，出现在末尾或独占一行
  // 注意「共计」「约计」「合计」都是两个字，不能只写单个「共|约|计」
  t = t.replace(/[（(]\s*(?:全文|正文|本文)?\s*(?:共计|约计|合计|共|约|计)?\s*[\d,，]{2,6}\s*字\s*[）)][ \t]*$/gm, '');
  // 裸行字数统计：「全文共计 2586 字」「正文约3000字。」
  t = t.replace(/^[ \t]*(?:全文|正文|本文)?\s*(?:共计|约计|合计|共|约|计)\s*[\d,，]{2,6}\s*字[。.]?[ \t]*$/gm, '');
  // 单独的「共 2586 字」行
  t = t.replace(/^[ \t]*(?:共计|合计|共)\s*[\d,，]{2,6}\s*字[。.]?[ \t]*$/gm, '');

  // 结尾自我评价 / 客套话
  t = t.replace(/\n+(?:以上(?:内容)?(?:仅供|为)|希望(?:以上)?|如需|如需要|注：|说明：)[\s\S]{0,120}$/i, '');
  // 结尾"请确认/请调整"这类对话残留
  t = t.replace(/\n+(?:请|若|如果)[^\n]{0,60}(?:调整|修改|告知|确认)[^\n]{0,20}$/i, '');

  // 清完可能留下多余空行
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

const SPEC_SECTIONS = ['技术领域', '背景技术', '发明内容', '附图说明', '具体实施方式'];

/**
 * 导出时按「实际有几张附图」重建「附图说明」，并清掉越界图号引用。
 *
 * 为什么必须在导出这一层做，而不是生成时：
 * 生成和配图是两件先后发生的事。用户常常先点「生成全文」拿到文字（此时一张图都没有，
 * 于是附图说明被清洗成「无」），之后才去「说明书附图」页画图或导图。
 * 等到导出这一刻，手上已经有 4 张图，可说明书的附图说明还写着「无」——
 * 这是自相矛盾，审查员一眼就看出来，而且用户自己未必会翻到那一节。
 *
 * 所以：以导出时的真实附图为准，把这一节改写掉。
 * 已有合规的附图说明（条数够、图号对得上）则一字不动 —— 用户手改过的内容要尊重。
 */
function syncFigureDesc(specText, figures) {
  let t = String(specText || '');
  const figs = (figures || []).filter((f) => f && (f.dataUrl || f.svg));
  if (!figs.length) return t;   // 一张图都没有，原样返回，别乱改

  const lines = figs.map((f, i) => `图${i + 1}为${figDescText(f, i)}；`);

  /* 定位「附图说明」小节：到下一个一级标题或文末为止 */
  const SEC_RE = /\n*\s*(附图说明)\s*\n([\s\S]*?)(?=\n\s*(?:具体实施方式|实施例[一二三四五六七八九十\d]*|技术领域|背景技术|发明内容)\s*\n|$)/;
  const m = t.match(SEC_RE);

  if (m) {
    /* 已有的说明够不够用：数「图N为」的条数。
       只要条数覆盖了实际张数就先认，避免把用户精修过的措辞覆盖成机器腔。 */
    const declared = new Set();
    (m[2].match(/图\s*(\d+)\s*为/g) || []).forEach((x) => {
      const n = x.replace(/\D/g, '');
      if (n) declared.add(n);
    });
    if (declared.size < figs.length) {
      t = t.replace(SEC_RE, `\n附图说明\n${lines.join('\n')}\n`);
    }
  } else {
    /* 整节缺失：插在「发明内容」之后。放这里是因为国知局的行文顺序就是
       技术领域 → 背景技术 → 发明内容 → 附图说明 → 具体实施方式。 */
    const anchor = t.match(/\n\s*(具体实施方式)\s*\n/);
    if (anchor) {
      t = t.replace(/\n\s*(具体实施方式)\s*\n/, `\n附图说明\n${lines.join('\n')}\n\n$1\n`);
    }
  }

  /* 越界图号：正文引用了图9，可只有 4 张图。
     只摘引用短语、保留句子骨架 —— 整句删掉会把段落掏空。 */
  t = t.replace(
    /[（(]?\s*(?:如|见|参见|详见)\s*图\s*(\d+)(?:\s*[、，,和及至-]\s*\d+)*\s*(?:所示)?\s*[）)]?\s*[，,]?/g,
    (full, no) => (parseInt(no, 10) > figs.length ? '' : full)
  );
  t = t.replace(/[（(]\s*[）)]/g, '').replace(/([。；])[，,]\s*/g, '$1');

  return t;
}

/** 单张附图的说明文字。优先用用户填的描述，其次视图类型，最后给个中性说法 */
function figDescText(f, i) {
  const clean1 = (s) => String(s || '').replace(/[。；;.\s]+$/, '').trim();

  // ① 用户明确写的说明
  const desc = clean1(f.desc);
  if (desc && desc.length >= 2) return ensureTu(desc);

  // ② 视图类型（主视图/俯视图/剖视图/立体图…）
  const vt = clean1(f.viewType);
  if (vt && vt.length >= 2 && !/^图\s*\d+$/.test(vt)) return ensureTu(vt);

  // ③ 文件名里常藏着「主视图」这种词，比「示意图」具体
  const nm = clean1(f.caption || f.name).replace(/\.(png|jpe?g|svg|dxf|dwg)$/i, '');
  if (nm && !/^图\s*\d+$/.test(nm) && nm.length >= 2 && nm.length <= 12) return ensureTu(nm);

  // ④ 兜底：中性表述，不编造具体视角
  return '本实用新型的结构示意图';
}

/** 确保以「图」结尾：「主视」→「主视图」，「主视图」→ 不变 */
function ensureTu(s) {
  const t = String(s);
  if (/图$/.test(t)) return t;
  if (/视$/.test(t)) return t + '图';
  return t + '图';
}

function splitSections(text) {
  const out = [];
  let cur = { title: null, lines: [] };
  const keys = SPEC_SECTIONS.concat(['权利要求书', '说明书摘要', '摘要']);
  String(text || '').split(/\n/).forEach((ln) => {
    const t = ln.trim();
    if (!t) return;
    const hit = keys.find((k) => t === k || t === k + '：' || t === k + ':');
    if (hit) {
      if (cur.title || cur.lines.length) out.push(cur);
      cur = { title: hit, lines: [] };
    } else {
      cur.lines.push(t);
    }
  });
  if (cur.lines.length || cur.title) out.push(cur);
  return out;
}

/**
 * 把附图数组整理成 docx 段落。
 *
 * 每张图：居中一张图 + 图下一行「图N」，图与图之间留白，不让两张图黏在一起。
 * 版心宽度 = 210 - 25*2 = 160mm ≈ 6.30in ≈ 605px（96dpi）。
 * 实践中留点余量取 560px，超宽的按比例缩高，绝不让图撑出版心。
 *
 * 兼容三种输入：
 *  - dataUrl：标准 PNG/JPEG，直接用
 *  - svg：只有矢量原图（光栅化超时/失败），Word 2019+ 能吃 SVG，但必须带 fallback
 *  - 都没有：跳过，记一条日志，不静默吞掉
 */
function buildFigures(figures) {
  const out = [];
  if (!Array.isArray(figures) || !figures.length) return out;

  // 版心可用宽度（px @96dpi），留 40px 余量给图注和轻微缩进
  const MAX_W = FIG_MAX_W;

  figures.forEach((f, i) => {
    const cap = String((f && (f.caption || f.name)) || `图${i + 1}`).replace(/\.(png|jpe?g|svg)$/i, '');
    const label = /^图\s*\d+/.test(cap) ? cap : `图${i + 1}`;

    const img = figureRun(f, MAX_W);
    if (!img) return;   // 这张没有可用数据，跳过（调用方已记日志）

    if (out.length) {
      /* 图与图之间留白，避免 Word 里两张图挤成一条。
         间距别调太大：版心高 24.7cm，两张 14.8×10.1cm 的横图画完还剩不到 4cm，
         图注 2 行 + 图间距一挤就换页，四张图能变成四页纸。 */
      /* 这一段只负责留白。行高设成固定 20 磅：默认行距下这个空段自己会占掉
         将近一整行的高度，两张图之间凭空多出 1.5cm，正好把第二张挤到下一页。 */
      out.push(new Paragraph({
        children: [],
        spacing: { before: 60, after: 60, line: 400, lineRule: 'exact' }
      }));
    }
    out.push(img.para);
    out.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { line: FMT.line, lineRule: 'auto', before: 40, after: 120 },
        /* 图注是这一组的最后一段。keepLines 让图注自己不被拆成两行分处两页；
           不加 keepNext —— 加了会把图注和「下一张图」绑在一起，四张图连成一串，
           反而全被推到各自的新页上（试过，退回每图一页）。 */
        keepLines: true,
        children: [new TextRun({
          text: label,
          font: { ascii: FMT.en, eastAsia: FMT.song, hAnsi: FMT.en },
          size: FMT.bodySize, color: INK
        })]
      })
    );

    /* 只有矢量原图 = 老版本 Word 会看到占位块。
       与其让用户打开文档才发现四张图全没了，不如在图下直接写明白怎么救。 */
    if (img.degraded) {
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { line: FMT.line, lineRule: 'auto', before: 0, after: 180 },
          children: [new TextRun({
            text: `（${label} 当前为矢量格式，Word 2016 及更早版本无法显示；请用 Word 2019 以上打开，或在「说明书附图」页重新导出位图）`,
            font: { ascii: FMT.en, eastAsia: FMT.song, hAnsi: FMT.en },
            size: Math.max(16, FMT.bodySize - 6), color: INK
          })]
        })
      );
    }
  });

  return out;
}

/**
 * 单张附图 → 一个居中的图片段落；没数据返回 null
 *
 * 返回 { para, degraded }：degraded 表示只有矢量原图、没有位图，
 * 调用方要据此在图下补一行提示 —— 老版本 Word 看到的是空白/占位块，不能装作没事。
 */
function figureRun(f, maxW) {
  if (!f) return null;

  const { w, h } = figSize(f, maxW);

  // ① 位图优先
  if (f.dataUrl && /^data:image\//.test(f.dataUrl)) {
    const m = f.dataUrl.match(/^data:image\/(\w+);base64,/);
    const type = m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'png';
    if (['png', 'jpg', 'gif', 'bmp'].includes(type)) {
      return {
        degraded: false,
        para: new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 80, after: 0 },
          /* 图与它下面那行「图N」必须待在一起。
             否则图刚好画到页底时，图注会被挤到下一页顶部 —— 读者看到一页
             只有「图2」两个字、图在上一页，等于没标注。这条老版本 Word 认识。 */
          keepNext: true,
          children: [new ImageRun({
            type,
            data: Buffer.from(f.dataUrl.replace(/^data:image\/\w+;base64,/, ''), 'base64'),
            transformation: { width: w, height: h }
          })]
        })
      };
    }
  }

  /* ② 只有 SVG 原图。
     Word 2019/365 能直接渲染 SVG，但 2016 及更早版本不认 —— docx 库给的
     fallback 是 1×1 透明 PNG，Word 2013 里就显示成一块珊瑚粉占位块。
     正常链路下主进程导出前会先把 SVG 光栅化成 PNG（src/raster.js），
     走到这里说明光栅化也失败了，所以必须把这件事说出来，不能静默交付。 */
  if (f.svg && /<svg[\s>]/i.test(f.svg)) {
    return {
      degraded: true,
      para: new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 80, after: 0 },
        keepNext: true,
        children: [new ImageRun({
          type: 'svg',
          data: Buffer.from(f.svg, 'utf8'),
          transformation: { width: w, height: h },
          fallback: { type: 'png', data: PLACEHOLDER_PNG }
        })]
      })
    };
  }

  return null;
}

/**
 * 算图在版心里的显示尺寸。
 *
 * 规则不是「原图多大就显示多大」—— 原图像素是拍摄/导出分辨率，跟纸面尺寸无关。
 * 一张 2000px 的图按 2000px 摆会撑出版心，一张 2px 的图按 2px 摆在 Word 里就是
 * 一个看不见的点。所以统一按版心铺：宽度铺满，高度按原比例；超高时反过来压高度。
 *
 * 宽度取 560px（14.8cm）：版心 160mm ≈ 605px@96dpi，留 40px 给图注和轻微缩进。
 *
 * 高度上限 420px（11.1cm）—— 这个值是按「一页放两张图」倒推的，不是拍的：
 * 版心高 247mm，扣掉「说明书附图」标题约 12mm、两张图各一行图注约 12mm，
 * 剩 223mm 给两张图，每张最多 111mm。之前设 620px（16.4cm），一张方图就 14.8cm，
 * 两张必然排不进一页，四张图变成四页纸，交上去显得很业余。
 * 压到 420 之后：横图仍按宽度铺满（10.1cm），方图被限到 11.1cm，两图一页。
 */
function figSize(f, maxW) {
  const MAX_H = FIG_MAX_H;
  let nw = Number(f.w) || 0;
  let nh = Number(f.h) || 0;

  // 前端没给尺寸就从图片本身读 —— 比例必须是真比例，不能硬拉成 4:3
  if (!nw || !nh) {
    const real = measureImage(f);
    if (real) { nw = real.w; nh = real.h; }
  }

  if (nw > 0 && nh > 0) {
    let w = maxW;
    let h = Math.round((maxW * nh) / nw);
    // 特别高的图（竖长条）不能让高度超出版心，反过来按高度约束
    if (h > MAX_H) {
      h = MAX_H;
      w = Math.round((MAX_H * nw) / nh);
    }
    return { w, h };
  }
  // 实在读不出来（畸形文件）才退化，至少别崩
  return { w: maxW, h: Math.round(maxW * 0.75) };
}

/**
 * 从 PNG / JPEG 头部读像素尺寸。
 * 只读必要的几十个字节，不整张解码 —— 满屏的高清工程图解码一次要几百毫秒。
 */
function measureImage(f) {
  // PNG：8 字节签名 + 4 长度 + "IHDR" + 4 宽 + 4 高
  const b64 = f.dataUrl && f.dataUrl.match(/^data:image\/png;base64,(.+)$/);
  if (b64) {
    try {
      const buf = Buffer.from(b64[1], 'base64');
      if (buf.length > 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
        return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
      }
    } catch (e) { /* 落到下面 */ }
  }

  // JPEG：扫 SOF0/SOF1/SOF2 段
  const jpg = f.dataUrl && f.dataUrl.match(/^data:image\/jpe?g;base64,(.+)$/);
  if (jpg) {
    try {
      const buf = Buffer.from(jpg[1], 'base64');
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const mk = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        // SOF0..SOF15，排除 DHT(C4)、JPG(C8)、DAC(CC)
        if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
          return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        }
        i += 2 + len;
      }
    } catch (e) { /* 落到下面 */ }
  }

  // SVG：读 width/height，没有就读 viewBox
  if (f.svg) {
    const wAttr = f.svg.match(/\bwidth\s*=\s*["']?\s*([\d.]+)/i);
    const hAttr = f.svg.match(/\bheight\s*=\s*["']?\s*([\d.]+)/i);
    if (wAttr && hAttr) return { w: +wAttr[1], h: +hAttr[1] };
    const vb = f.svg.match(/\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
    if (vb) return { w: +vb[1], h: +vb[2] };
  }

  return null;
}


async function writeDocx(filePath, req = {}) {
  const {
    title = '专利文稿',
    specText = '',
    claimsText = '',
    abstractText = '',
    figures = [],
    wantsFigures = false,
    labels = [],
    kind = 'utility',
    includeCover = true,
    tplStyle = null
  } = req;

  // 套用模板排版（若有），导出后恢复默认，避免污染下一次导出
  resetStyle();
  applyTemplateStyle(tplStyle);

  /* 导出前的最后三道整容，顺序不能反：
     ① 先清草稿痕迹 —— 字数统计这类行会被后面的合段并进正文，清晚就混进去了；
     ② 再把被硬拆的句子接回去 —— 否则按行算的「附图说明」条数会把半句话当一条；
     ③ 最后按真实附图重建附图说明 —— 生成时没图、导出时才有图，这一节必须对齐。 */
  const specClean = syncFigureDesc(mergeSoftBreaks(scrubMeta(specText)), figures);

  /* 按国知局提交顺序拼装：摘要 → 权利要求书 → 说明书 → 说明书附图。
     顺序不是排版喜好，是受理窗口的装订要求；打乱了要重新整理。 */
  const children = [];

  /* ================= 一、说明书摘要 ================= */
  if (abstractText && abstractText.trim()) {
    children.push(...docTitle('说明书摘要'));
    String(abstractText).split(/\n/).forEach((ln) => {
      if (ln.trim()) children.push(bodyPara(ln.trim()));
    });
  }

  /* ================= 二、权利要求书 ================= */
  if (claimsText && claimsText.trim()) {
    if (children.length) children.push(new Paragraph({ children: [], pageBreakBefore: true }));
    children.push(...docTitle('权利要求书'));
    const items = splitClaims(claimsText);
    if (items.length) {
      items.forEach((it) => {
        children.push(bodyPara(`${it.no}. ${it.text}`, { indent: true }));
      });
    } else {
      String(claimsText).split(/\n/).forEach((ln) => {
        if (ln.trim()) children.push(bodyPara(ln.trim()));
      });
    }
  }

  /* ================= 三、说明书 ================= */
  if (children.length) children.push(new Paragraph({ children: [], pageBreakBefore: true }));
  if (includeCover) children.push(...docTitle('说明书'));

  children.push(mainTitle(title));

  const secs = splitSections(specClean);
  if (secs.length === 0 && specClean) {
    // 无明确分节，整体按段落铺
    String(specClean).split(/\n/).forEach((ln) => {
      if (ln.trim()) children.push(bodyPara(ln.trim()));
    });
  } else {
    secs.forEach((s) => {
      if (s.title) children.push(sectionTitle(s.title));
      s.lines.forEach((ln) => {
        // 附图说明里每条单独分号结尾，不缩进更规范 —— 这里统一缩进
        children.push(bodyPara(ln));
      });
    });
  }

  /* ================= 四、说明书附图 ================= */
  const figBlock = buildFigures(figures);
  if (figBlock.length) {
    children.push(new Paragraph({ children: [], pageBreakBefore: true }));
    children.push(...docTitle('说明书附图'));
    children.push(...figBlock);
  } else if (wantsFigures) {
    // 说了要附图却一张也没进来，别装作没事发生 —— 在文末留一行白条提醒
    children.push(new Paragraph({ children: [], pageBreakBefore: true }));
    children.push(...docTitle('说明书附图'));
    children.push(bodyPara('（本次导出未附带附图图片，请在软件「说明书附图」页补齐后重新导出。）'));
  }

  const doc = new Document({
    creator: '专利工坊',
    title,
    description: '由专利工坊生成',
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: FMT.en, eastAsia: FMT.song, hAnsi: FMT.en },
            size: FMT.bodySize,
            color: INK
          },
          paragraph: {
            spacing: { line: 360, lineRule: 'auto' }
          }
        }
      }
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: convertMillimetersToTwip(210),
              height: convertMillimetersToTwip(297)
            },
            margin: {
              top: convertMillimetersToTwip(25),
              bottom: convertMillimetersToTwip(25),
              left: convertMillimetersToTwip(25),
              right: convertMillimetersToTwip(25)
            }
          }
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    children: ['第 ', PageNumber.CURRENT, ' 页 共 ', PageNumber.TOTAL_PAGES, ' 页'],
                    font: { ascii: FMT.en, eastAsia: FMT.song, hAnsi: FMT.en },
                    size: 20, color: INK
                  })
                ]
              })
            ]
          })
        },
        children
      }
    ]
  });

  const buf = await Packer.toBuffer(doc);
  const inked = await forceBlackInk(buf);
  fs.writeFileSync(filePath, inked);
  return { path: filePath, size: inked.length };
}

/**
 * 强制全文黑色 —— 交付文档的硬规则。
 * docx 库会带入主题色（标题蓝、超链接蓝等），套模板时也可能继承红色占位。
 * 这里对 xml 内所有 w:color 做统一改写，并清掉主题色引用，确保肉眼所及全是黑的。
 */
async function forceBlackInk(buf) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(buf);
  const targets = Object.keys(zip.files).filter((n) =>
    /^word\/(document|styles|header\d*|footer\d*|numbering|footnotes|endnotes)\.xml$/.test(n)
  );
  for (const name of targets) {
    const raw = await zip.file(name).async('string');
    let out = raw
      // <w:color w:val="2E74B5" w:themeColor="accent1"/> → 000000，且去掉主题色属性
      .replace(/<w:color\b[^>]*\/>/g, `<w:color w:val="${INK}"/>`)
      // 兜底：非自闭合写法
      .replace(/<w:color\b[^>]*>([\s\S]*?)<\/w:color>/g, `<w:color w:val="${INK}"/>`)
      // 主题色引用（<w:themeColor>、高亮）
      .replace(/\s+w:themeColor="[^"]*"/g, '')
      .replace(/\s+w:themeTint="[^"]*"/g, '')
      .replace(/\s+w:themeShade="[^"]*"/g, '');
    zip.file(name, out);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function splitClaims(text) {
  const out = [];
  let cur = null;
  String(text).split(/\n/).forEach((ln) => {
    const m = ln.match(/^\s*(\d+)[.．、]\s*(.*)$/);
    if (m) {
      if (cur) out.push(cur);
      cur = { no: m[1], text: m[2].trim() };
    } else if (cur && ln.trim()) {
      cur.text += ln.trim();
    }
  });
  if (cur) out.push(cur);
  return out;
}

/** 生成纯文本版（用于复制） */
function toPlainText(req = {}) {
  const { title, specText, claimsText, abstractText } = req;
  const parts = [];
  if (title) parts.push(`说明书\n\n${title}\n`);
  if (specText) parts.push(specText);
  if (claimsText) parts.push(`\n\n权利要求书\n\n${claimsText}`);
  if (abstractText) parts.push(`\n\n说明书摘要\n\n${abstractText}`);
  return parts.join('\n');
}

module.exports = { readDocx, parseTemplate, writeDocx, toPlainText, splitClaims, splitSections, FIG_MAX_W, FIG_MAX_H };
