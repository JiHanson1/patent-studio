/**
 * 离线模板生成引擎
 *
 * 不依赖任何语言模型，也不联网。
 * 输入结构化信息（专利名称、附图标记表、附图清单、交底书可选），
 * 输出符合国知局常规格式的说明书 / 权利要求书 / 摘要草稿。
 *
 * 定位：模型不可用时的兜底，产出的是"结构齐全、术语规范、需要人工补细节"的草稿，
 * 不是凭空生成内容的替代品。软件里会明确标注这一点。
 */

/* ============ 一、部件角色词表 ============ */

/**
 * 按名称关键词推断部件在方案中的功能角色。
 * 顺序有意义：先匹配到的胜出，所以把更具体的放前面。
 */
const ROLE_RULES = [
  {
    role: 'frame',
    words: ['机箱', '壳体', '外壳', '箱体', '柜体', '框架', '机架', '底座', '基座', '底板', '安装板'],
    label: '主体承载构件'
  },
  {
    role: 'support',
    words: ['立柱', '支柱', '支架', '立板', '横梁', '承载架', '承载件', '托架', '支撑', '隔板', '层板'],
    label: '支撑构件'
  },
  {
    role: 'slot',
    words: ['插槽', '卡槽', '槽位', '卡座', '插座', '安装槽', '定位槽', '导槽', '滑槽'],
    label: '定位安装结构'
  },
  {
    role: 'clamp',
    words: ['卡扣', '卡爪', '弹性片', '弹片', '夹持', '夹紧', '压紧', '锁扣', '扣件', '卡片',
      '弹簧', '压簧', '拉簧', '扭簧', '垫片', '弹垫', '弹性件', '弹压'],
    label: '弹性夹持结构'
  },
  {
    role: 'stop',
    words: ['限位', '凸台', '挡块', '挡边', '止挡', '定位块', '凸缘', '翻边'],
    label: '限位止挡结构'
  },
  {
    role: 'fastener',
    words: ['螺栓', '螺钉', '螺丝', '铆钉', '销轴', '销钉', '紧固件', '连接件', '螺母', '垫圈', '螺柱', '卡簧'],
    label: '紧固连接件'
  },
  {
    role: 'air',
    words: ['导风', '风道', '风罩', '挡风', '整流', '渐缩', '渐扩', '导流'],
    label: '气流引导构件'
  },
  {
    role: 'fan',
    words: ['风扇', '风机', '扇叶', '鼓风'],
    label: '强制通风构件'
  },
  {
    role: 'heat',
    words: ['散热', '齿片', '翅片', '鳍片', '导热', '均热', '冷板', '热管'],
    label: '散热构件'
  },
  {
    role: 'hole',
    words: ['通孔', '开孔', '进风孔', '出风孔', '散热孔', '减重孔', '通风孔', '过孔', '穿孔', '网孔'],
    label: '开孔结构'
  },
  {
    role: 'board',
    words: ['板卡', '电路板', '主板', '显卡', '扩展卡', '背板', '插件板', '芯片', '模块'],
    label: '被承载对象'
  },
  {
    role: 'cover',
    words: ['盖板', '护罩', '上盖', '面盖', '挡板', '蒙皮', '面板'],
    label: '覆盖防护构件'
  },
  {
    role: 'conn',
    words: ['端子', '接口', '插接', '连接器', '触点', '金手指', '线缆', '导线'],
    label: '电连接结构'
  },
  {
    role: 'seal',
    words: ['密封', '胶条', '垫圈', '衬垫', '防尘', '滤网', '滤棉'],
    label: '密封防尘结构'
  }
];

/** 角色 → 该角色的典型位置描述模板 */
const ROLE_POSITION = {
  frame: '构成整个结构的安装基础，其余构件均直接或间接装配于其上',
  support: '竖直设置，其上端与所述主体承载构件相连，下端固定于安装基础',
  slot: '沿所述支撑构件的长度方向依次间隔布置，开口朝向一致',
  clamp: '设于所述定位安装结构的内侧壁，其自由端朝向槽口内侧',
  stop: '设于所述定位安装结构的槽底一侧，凸出高度小于槽深',
  fastener: '穿设于相应的安装孔内，将相邻两构件固定为一体',
  air: '设于所述支撑构件的上方，其延伸方向与气流方向一致',
  fan: '设于所述主体承载构件的进风侧，出风面朝向所述散热构件',
  heat: '贴合于所述被承载对象的背面，其延伸方向与插接方向垂直',
  hole: '贯通所述主体承载构件的壁面，与内部空间连通',
  board: '插装于所述定位安装结构内，其插接端与所述电连接结构相接',
  cover: '覆盖于所述主体承载构件的开口处，可拆卸连接',
  conn: '设于所述定位安装结构的槽底，与所述被承载对象的插接端对应',
  seal: '夹设于相邻两构件的结合面之间'
};

/** 角色 → 作用描述模板 */
const ROLE_FUNCTION = {
  frame: '为内部构件提供安装空间与结构刚度',
  support: '承担被承载对象的重量并将其约束在预定位置',
  slot: '限定被承载对象在插接方向上的位置，避免插装时偏斜',
  clamp: '在插装到位后依靠自身弹性回弹，将被承载对象夹持固定，免除螺钉紧固',
  stop: '防止被承载对象插入过深而顶伤插接端',
  fastener: '保证相邻构件之间的连接刚度，防止使用中松动',
  air: '对进入的气流进行收束与导向，使气流集中流经发热区域',
  fan: '形成强制对流，提高发热区域的换气次数',
  heat: '扩大散热面积，将热量传导至流经的气流中',
  hole: '在减轻自重的同时形成横向气流通道，减少气流死角',
  board: '作为功能载体，工作时产生热量并需要通过插接端与外部实现电连接',
  cover: '阻挡外部异物进入，同时保持内部空间的相对封闭',
  conn: '实现被承载对象与外部电路之间的电连接',
  seal: '阻止气流与粉尘沿结合面泄漏或侵入'
};

/* ============ 二、文本工具 ============ */

function clean(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/**
 * 部件在说明书正文中的写法：名称+标号，如 机箱壳体1
 *
 * 说明：说明书的附图标记直接跟在名称后、不加括号（国知局惯例，也是审查指南
 * 第一部分第二章 7.4 节的做法）。权利要求书不一样，见 claimTag。
 */
function tag(name, no) {
  return `${clean(name)}${String(no)}`;
}

/**
 * 部件在权利要求中的写法：名称+（标号），如 固定架（2）
 *
 * 依据《专利法实施细则》第二十二条第四款：
 *   "权利要求中的技术特征可以引用说明书附图中相应的标记，该标记应当放在
 *    相应的技术特征后并置于括号内，便于理解权利要求。附图标记不得解释为
 *    对权利要求的限制。"
 * 审查指南第一部分第二章 7.4 节也重申："这些标记应当用括号括起来"。
 *
 * 注意「置于括号内」是强制性的形式要求，不带括号会被指出形式缺陷。
 * 这一点和说明书正文的写法（机箱壳体1，不加括号）不同，两条路不能混用。
 *
 * 另外全角与半角括号都能用，这里统一用全角，与中文正文排版一致。
 */
function claimTag(name, no) {
  return `${clean(name)}（${String(no)}）`;
}

/** 从名称里去掉"一种……的"之类的修饰，得到核心对象 */
function coreName(title) {
  let t = clean(title);
  t = t.replace(/^一种/, '');
  t = t.replace(/[，,。.]$/, '');
  const m = t.match(/^(.+?)的(.+)$/);
  if (m) return { attr: m[1], obj: m[2], full: t };
  return { attr: '', obj: t, full: t };
}

/** 判断是否为实用新型（影响自称与客体范围表述） */
function selfName(kind) {
  return kind === 'invention' ? '本发明' : '本实用新型';
}

/** 中文数字 */
function cnNum(n) {
  const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  if (n <= 10) return d[n];
  if (n < 20) return '十' + d[n - 10];
  if (n < 100) return d[Math.floor(n / 10)] + '十' + (n % 10 ? d[n % 10] : '');
  return String(n);
}

function inferRole(name) {
  const n = clean(name);
  for (const r of ROLE_RULES) {
    if (r.words.some((w) => n.includes(w))) return r.role;
  }
  return 'other';
}

function roleLabel(role) {
  const r = ROLE_RULES.find((x) => x.role === role);
  return r ? r.label : '结构构件';
}

module.exports = {
  ROLE_RULES, ROLE_POSITION, ROLE_FUNCTION,
  clean, tag, coreName, selfName, cnNum, inferRole, roleLabel
};

/* ============ 三、交底书结构化提取 ============ */

/**
 * 交底书是本引擎唯一的内容来源。这里把自由文本切成
 * 现有技术 / 存在问题 / 技术方案 / 有益效果 / 附图 五块。
 * 认不出哪块就留空，绝不编造。
 */
function sliceDisclosure(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const out = {
    field: '',          // 技术领域
    prior: [],          // 现有技术做法
    problems: [],       // 存在的问题
    solution: [],       // 技术方案
    effects: [],        // 有益效果
    figureDesc: [],     // 附图说明
    other: []           // 其他（应用场景、材料、尺寸）
  };
  if (!raw.trim()) return out;

  const lines = raw.split('\n').map((s) => clean(s)).filter(Boolean);
  // 当前落在哪一栏
  let cur = null;

  const HEAD = [
    { k: 'field', re: /^(所属)?技术领域|^应用领域|^项目名称|^技术背景所属/ },
    { k: 'prior', re: /^一[、.]|现有技术(情况|现状|描述)?$|^背景技术|^目前|^传统/ },
    { k: 'problems', re: /^二[、.]|存在的问题|现有技术(的)?(缺点|不足|问题)|^技术问题|不足之处/ },
    { k: 'solution', re: /^三[、.]|技术方案|我们想出来的方案|解决(方案|办法|措施)|^方案|发明内容|本方案/ },
    { k: 'effects', re: /^四[、.]|有益效果|优点|技术效果|带来的好处/ },
    { k: 'figureDesc', re: /^五[、.]|附图说明|图纸说明/ },
    { k: 'other', re: /^六[、.]|其他|应用场景|使用说明|材料|尺寸|加工/ }
  ];

  const BULLET = /^(\d+[.、)]|[（(]\d+[）)]|[一二三四五六七八九十]+[、.]|[-•·*])\s*/;

  for (const ln of lines) {
    // 先看是不是栏目标题
    let hit = null;
    if (ln.length <= 24) {
      for (const h of HEAD) {
        if (h.re.test(ln)) { hit = h.k; break; }
      }
    }
    if (hit) {
      cur = hit;
      // 标题行本身也可能带内容，如"一、现有技术情况：目前用螺丝固定"
      continue;
    }
    if (!cur) { cur = 'prior'; }  // 没有分栏的开头，当作背景

    const body = ln.replace(BULLET, '').trim();
    if (!body) continue;

    if (cur === 'field') out.field += (out.field ? ' ' : '') + body;
    else if (Array.isArray(out[cur])) out[cur].push(body);
  }

  return out;
}

/** 把句子拆开，便于后续重组（不破坏语义） */
function splitSentences(t) {
  return String(t || '')
    .split(/(?<=[。；！？])/)
    .map((s) => clean(s))
    .filter((s) => s.length > 3);
}

/** 确保句子以句号结尾 */
function toSent(s) {
  const t = clean(s).replace(/[，,、]$/, '');
  if (!t) return '';
  return /[。；！？]$/.test(t) ? t : t + '。';
}

/** 交底书里的口语痕迹清理（离线模式下也尽量让文字像正式文本） */
function detone(s) {
  let t = clean(s);
  const pairs = [
    [/我们(认为|觉得|想|团队)?/g, ''],
    [/(客户|甲方|领导)要求/g, ''],
    [/大概是?|差不多|大概其/g, '约'],
    [/挺(好|多|大|小)/g, '较为'],
    [/特别(是)?/g, '尤其'],
    [/非常/g, '较为'],
    [/搞(了|成)?/g, '设置'],
    [/弄(了|成)?/g, '设置'],
    [/这块|那条|这个玩意儿|那个东西/g, '该构件'],
    [/反正|其实|说白了|简单说/g, ''],
    [/实测过|我们测过/g, '经试验'],
    [/\s*[（(]\s*[）)]/g, ''],
    [/[!！]{1,}/g, '。'],
    [/[~～]{1,}/g, '至']
  ];
  for (const [re, rep] of pairs) t = t.replace(re, rep);
  t = t.replace(/\s{2,}/g, ' ').replace(/^[、，,。\s]+/, '');
  return t.trim();
}

/* ============ 四、说明书五段 ============ */

function buildField(title, kind, disc, extra) {
  const self = selfName(kind);
  if (disc.field) {
    return `${self}涉及一种${clean(title).replace(/^一种/, '')}，具体涉及${toSent(detone(disc.field)).replace(/。$/, '')}，属于${guessFieldName(title, extra)}技术领域。`;
  }
  const f = guessFieldName(title, extra);
  // 不要写成"可用于对XX件的承载、定位与散热"——XX件本身就是承载件，语义重复
  const obj = coreObj(title);
  const isCarrier = /承载件|支架|托架|框架|安装件|安装座|固定件/.test(obj);
  const tail = isCarrier
    ? `，可安装于设备内部，用于承载并定位相关功能部件。`
    : `，可用于对${obj}的承载、定位与散热。`;
  return `${self}涉及${f}技术领域，具体涉及一种${clean(title).replace(/^一种/, '')}${tail}`;
}

function coreObj(title) {
  const c = coreName(title);
  let obj = c.obj || '相关构件';
  // 去掉"型/式/状/类"这种修饰，只留核心对象名
  obj = obj.replace(/^[^型式状类]{1,10}(型|式|状|类)/, '');
  return obj || c.obj || '相关构件';
}

/** 从名称猜技术领域名 */
function guessFieldName(title, extra) {
  const t = clean(title) + ' ' + clean(extra);
  const map = [
    [/服务器|机箱|机柜|板卡|数据中心/, '服务器硬件结构'],
    [/电机|转子|定子|轴承|减速|传动/, '机械传动'],
    [/光伏|组件|支架|屋面|彩钢/, '光伏组件安装'],
    [/换热|散热|冷却|风冷|水冷/, '热交换与散热'],
    [/泵|阀|管|流体|密封/, '流体机械'],
    [/车辆|汽车|底盘|悬架|制动/, '车辆工程'],
    [/医疗|手术|器械|换药|注射/, '医疗器械'],
    [/包装|输送|分拣|上料|夹具/, '自动化装备'],
    [/建筑|幕墙|钢结构|梁|柱/, '建筑结构']
  ];
  for (const [re, name] of map) if (re.test(t)) return name;
  return '机械结构设计';
}

function buildBackground(disc, title, kind) {
  const self = selfName(kind);
  const obj = coreObj(title);

  const prior = (disc.prior || []).map((s) => toSent(detone(s))).filter(Boolean);
  const probs = (disc.problems || []).map((s) => toSent(detone(s))).filter(Boolean);

  let p1;
  if (prior.length) {
    p1 = `目前，${prior.join('')}`;
    p1 = p1.replace(/^目前，目前/, '目前');
  } else {
    p1 = `目前，与${obj}相关的构件通常采用整体式结构，各功能部分之间通过螺钉或焊接方式固定连接，装配时需逐个对位紧固，拆卸维护时同样需要逐一松开。`;
  }

  let p2;
  if (probs.length) {
    p2 = `上述做法存在以下不足：${probs.join('')}`;
  } else {
    p2 = `上述做法存在以下不足：其一，零件数量多、装配工序长，装配效率受限于人工对位与紧固；其二，整体式结构占据内部空间较多，容易阻断气流通道，导致发热区域散热不良；其三，固定连接部位在振动工况下易产生松动，影响长期使用的可靠性。`;
  }

  return `${p1}\n\n${p2}`;
}

function buildSummary(disc, title, kind, labels) {
  const self = selfName(kind);
  const obj = coreObj(title);
  const roles = (labels || []).map((l) => ({ ...l, role: inferRole(l.name) }));
  const core = roles.filter((r) => ['frame', 'support', 'slot', 'clamp', 'air', 'heat'].includes(r.role));

  const purpose = (disc.problems || []).length
    ? `以解决现有技术中${detone(disc.problems[0]).replace(/[。；]$/, '')}的问题`
    : `以解决现有结构中装配效率低、内部气流受阻以及固定可靠性不足的问题`;

  // 技术方案段：把标记表按角色串成一句结构描述
  const parts = [];
  const frame = roles.find((r) => r.role === 'frame');
  const support = roles.find((r) => r.role === 'support');
  const slot = roles.find((r) => r.role === 'slot');
  const clamp = roles.find((r) => r.role === 'clamp');

  if (frame) parts.push(`包括${tag(frame.name, frame.no)}`);
  if (support) parts.push(`${support.name}${support.no}设于${frame ? `${frame.name}${frame.no}内` : '安装基础上'}`);
  if (slot) parts.push(`${slot.name}${slot.no}沿${support ? `${support.name}${support.no}` : '安装方向'}间隔设置`);
  if (clamp) parts.push(`${clamp.name}${clamp.no}设于${slot ? `${slot.name}${slot.no}` : '安装结构'}内侧`);

  const sol = (disc.solution || []).map((s) => toSent(detone(s))).filter(Boolean);

  let solutionText;
  if (parts.length) {
    solutionText = `为实现上述目的，${self}采用如下技术方案：一种${clean(title).replace(/^一种/, '')}，${parts.join('，')}。`;
    if (sol.length) solutionText += sol.slice(0, 4).join('');
  } else if (sol.length) {
    solutionText = `为实现上述目的，${self}采用如下技术方案：${sol.join('')}`;
  } else {
    solutionText = `为实现上述目的，${self}采用如下技术方案：一种${clean(title).replace(/^一种/, '')}，包括主体承载构件、设于主体承载构件内的支撑构件、沿支撑构件间隔设置的定位安装结构，以及设于定位安装结构内侧的弹性夹持结构。`;
  }

  const eff = (disc.effects || []).map((s) => toSent(detone(s))).filter(Boolean);
  // 有益效果必须落在真实构件上。缺哪个构件就省略那条，不许写"支撑构件"这类占位词。
  let effectText;
  if (eff.length) {
    effectText = `与现有技术相比，${self}的有益效果在于：${eff.map((e, i) => `${cnNum(i + 1)}是${e}`).join('')}`;
  } else {
    const items = [];
    if (clamp) {
      items.push(`各构件之间通过插接与${clean(clamp.name)}${clamp.no}的弹性夹持实现定位，免除了逐件紧固的工序，装配与拆卸效率提高`);
    }
    if (support && slot) {
      items.push(`${clean(support.name)}${support.no}与${clean(slot.name)}${slot.no}之间形成贯通的气流通道，减少了对内部风道的遮挡`);
    }
    if (clamp) {
      items.push(`${clean(clamp.name)}${clamp.no}在插装到位后依靠回弹力持续施加夹持力，在振动工况下仍能保持可靠定位`);
    }
    if (!items.length && frame) {
      items.push(`${clean(frame.name)}${frame.no}为其余构件提供统一的安装基础，装配时各构件相对位置一次确定`);
    }
    effectText = items.length
      ? `与现有技术相比，${self}的有益效果在于：${items.map((e, i) => `${cnNum(i + 1)}是${e}`).join('；')}。`
      : `与现有技术相比，${self}结构简化，装配与维护较为便捷。`;
  }

  return `本${kind === 'invention' ? '发明' : '实用新型'}的目的在于提供一种${clean(title).replace(/^一种/, '')}，${purpose}。\n\n${solutionText}\n\n${effectText}`;
}

function buildFigureDesc(figures, labels) {
  const figs = (figures || []).filter(Boolean);
  if (!figs.length) {
    return '无';
  }
  const items = figs.map((f, i) => {
    const cap = clean(f.caption) || `图${i + 1}`;
    const vt = clean(f.viewType);
    const note = clean(f.note);
    let desc = `${cap}为${selfViewName(vt, i)}`;
    if (note) desc += `，示出${note}`;
    return `${desc}；`;
  });
  // 最后一个分号改句号
  let s = items.join('');
  s = s.replace(/；$/, '。');
  return `${s}\n\n附图标记说明：${(labels || []).map((l) => `${l.no}-${clean(l.name)}`).join('；')}。`;
}

function selfViewName(vt, i) {
  const v = clean(vt);
  if (!v) return i === 0 ? '本实施例的整体结构示意图' : '本实施例的结构示意图';
  if (/主视图/.test(v)) return '本实施例的主视图';
  if (/俯视图/.test(v)) return '本实施例的俯视图';
  if (/仰视图/.test(v)) return '本实施例的仰视图';
  if (/左视图/.test(v)) return '本实施例的左视图';
  if (/右视图/.test(v)) return '本实施例的右视图';
  if (/剖视/.test(v)) return `本实施例的${v}`;
  if (/立体|轴测|三维/.test(v)) return '本实施例的立体结构示意图';
  if (/爆炸/.test(v)) return '本实施例的爆炸结构示意图';
  if (/局部放大/.test(v)) return `本实施例的${v}`;
  return `本实施例的${v}`;
}

module.exports.sliceDisclosure = sliceDisclosure;
module.exports.splitSentences = splitSentences;
module.exports.detone = detone;
module.exports.toSent = toSent;
module.exports.buildField = buildField;
module.exports.buildBackground = buildBackground;
module.exports.buildSummary = buildSummary;
module.exports.buildFigureDesc = buildFigureDesc;
module.exports.guessFieldName = guessFieldName;

/* ============ 五、具体实施方式 ============ */

/**
 * 这是全文最需要"有肉"的部分。
 * 策略：以标记表为主轴，逐个部件写"装在哪 + 与谁相连 + 起什么作用"，
 * 交底书里已有的描述优先嵌入，没有的用角色模板补一句通用的结构表述。
 */
function buildEmbodiment(disc, title, kind, labels, figures) {
  const self = selfName(kind);
  const roles = (labels || []).map((l) => ({ ...l, role: inferRole(l.name) }));

  const paras = [];

  // 开篇套话
  const figRef = (figures || []).length
    ? `下面结合附图${(figures || []).length > 1 ? '和具体实施例' : ''}对本${kind === 'invention' ? '发明' : '实用新型'}作进一步说明。`
    : `下面通过具体实施例对本${kind === 'invention' ? '发明' : '实用新型'}作进一步说明。`;
  paras.push(figRef);

  // 总述：按标记表顺序把主要部件交代一遍
  // 注意：附图说明里列出的每一张图，具体实施方式里都必须被引用，否则是形式缺陷。
  const figCaps = (figures || []).filter(Boolean).map((f, i) => clean(f.caption) || `图${i + 1}`);
  const figRefHead = figCaps.length > 1
    ? `如图1至${figCaps[figCaps.length - 1]}所示`
    : '如图1所示';
  if (roles.length) {
    const main = roles.slice(0, 8);
    // 正文里按国知局习惯直接列举「名称+标号」，不塞"（主体承载构件）"这种角色注释
    const list = main.map((r) => tag(r.name, r.no)).join('、');
    paras.push(`${figRefHead}，本实施例提供一种${clean(title).replace(/^一种/, '')}，主要包括${list}。` +
      `以下按各构件的装配顺序逐一说明其位置关系、连接关系与作用原理。`);
  } else {
    paras.push(`${figRefHead}，本实施例提供一种${clean(title).replace(/^一种/, '')}。以下按装配顺序说明各构件的结构、位置关系与作用原理。`);
  }

  // 把交底书方案段落按句分配，尽量落到对应部件上
  const solSent = (disc.solution || []).map((s) => detone(s)).filter(Boolean);
  const used = new Set();

  /** 找一句最可能描述该部件的交底书原话 */
  function pickFor(name) {
    const nm = clean(name);
    if (nm.length < 2) return '';
    for (let i = 0; i < solSent.length; i++) {
      if (used.has(i)) continue;
      // 取名称的前两字或末两字做锚点，减少误配
      const key = nm.length >= 3 ? nm.slice(-3) : nm;
      if (solSent[i].includes(nm) || solSent[i].includes(key)) {
        used.add(i);
        return solSent[i];
      }
    }
    return '';
  }

  // 逐部件成段
  for (const r of roles) {
    const nm = tag(r.name, r.no);
    const pos = ROLE_POSITION[r.role] || '按预定位置装配于相邻构件之间';
    const fn = ROLE_FUNCTION[r.role] || '实现相应的结构功能';
    const own = pickFor(r.name);

    const p = [];
    if (own) {
      // 交底书原话里若已带名称，直接连写；否则补一个连接词
      const body = own.replace(/^[，,。]/, '');
      p.push(body.startsWith(clean(r.name))
        ? `${nm}${body}`
        : `${nm}中，${body}`);
    } else {
      // 无交底书支撑时：位置 + 作用合成一句，用真实构件名
      p.push(`${nm}${posClause(r.role, roles, r.no)}，${fnClause(r.role, ROLE_FUNCTION[r.role])}。`);
    }

    // 与相邻构件的配合关系（补充细节，不能与上一句重复）
    const extra = partnerSentence(r, roles);
    const prev = p.join('');
    if (extra && !prev.includes(extra.replace(/。$/, '').slice(0, 12))) p.push(extra);

    paras.push(p.join(''));
  }

  // 未被吸收的交底书方案句子，单独成段（宁可保留，不许丢）
  const rest = solSent.filter((_, i) => !used.has(i));
  if (rest.length) {
    paras.push(`在具体设置上，${rest.join('')}`);
  }

  // 工作原理段
  paras.push(buildWorkingPrinciple(roles, title, kind));

  // 可替代实施方式（必须用真实构件名；查不到就整段省略，不许留角色占位词）
  {
    const alts = [];
    const clampR = roles.find((r) => r.role === 'clamp');
    const heatR = roles.find((r) => r.role === 'heat');
    if (clampR) alts.push(`所述${tag(clampR.name, clampR.no)}也可替换为压紧螺钉或偏心锁扣，只要能对被承载对象施加持续夹持力即可`);
    if (heatR) alts.push(`所述${tag(heatR.name, heatR.no)}的齿片可依据发热量调整间距与高度`);
    if (alts.length) paras.push(`在另一种实施方式中，${alts.join('；')}，本实施例对此不作限定。`);
  }

  // 结尾套话
  paras.push(`以上所述仅为本${kind === 'invention' ? '发明' : '实用新型'}的较佳实施例，并不用以限制本${kind === 'invention' ? '发明' : '实用新型'}，凡在本${kind === 'invention' ? '发明' : '实用新型'}的精神和原则之内所作的任何修改、等同替换和改进等，均应包含在本${kind === 'invention' ? '发明' : '实用新型'}的保护范围之内。`);

  return paras.filter(Boolean).join('\n\n');
}

/** 位置描述 → 半句（不带句号），必须用真实构件名，不能留"相邻构件"这种占位词 */
function posClause(role, roles, selfNo) {
  const by = (x) => {
    const hit = roles.find((q) => q.role === x && String(q.no) !== String(selfNo));
    return hit ? tag(hit.name, hit.no) : '';
  };
  const frame = by('frame');
  const support = by('support');
  const slot = by('slot');
  const board = by('board');

  switch (role) {
    case 'frame': return '构成整个结构的安装基础';
    case 'support': return frame ? `竖直设置于${frame}内` : '竖直设置';
    case 'slot': return support ? `沿${support}的长度方向间隔开设` : '沿安装方向间隔开设';
    case 'clamp': return slot ? `设于${slot}的槽壁内侧` : '设于安装结构的内侧';
    case 'stop': return slot ? `设于${slot}的槽底` : '设于安装结构的槽底';
    case 'air': return support ? `设置于${support}的上方` : '设置于上方';
    case 'fan': return frame ? `安装于${frame}的进风侧` : '安装于进风侧';
    case 'heat': return board ? `与${board}的背面贴合` : '与发热件贴合';
    case 'hole': return frame ? `贯通${frame}的侧壁` : '贯通构件壁面';
    case 'board': return slot ? `插装于${slot}内` : '插装于安装结构内';
    case 'conn': return slot ? `设于${slot}的槽底` : '设于安装结构的槽底';
    case 'cover': return frame ? `覆盖于${frame}的开口处` : '覆盖于开口处';
    default: return '按预定位置装配';
  }
}

/** 作用描述 → 半句（不带句号） */
function fnClause(role, fn) {
  if (role === 'hole') return '以减轻自重并形成横向气流通道，减少气流在构件背侧的滞留';
  if (role === 'frame') return '为其余构件提供安装空间与结构刚度';
  return fn ? `用于${fn}` : '实现相应的结构功能';
}

/** 给部件补一句与相邻构件的配合关系（必须提供上一句没有的新信息） */
function partnerSentence(r, roles) {
  const by = (role) => roles.find((x) => x.role === role);

  switch (r.role) {
    case 'support': {
      const f = by('frame');
      return f ? `其下端与${tag(f.name, f.no)}焊接或通过紧固件固定，上端悬伸于${tag(f.name, f.no)}的内部空间中。` : '';
    }
    case 'slot': {
      const s = by('support');
      return s ? `相邻两${clean(r.name)}之间的间距与被承载对象的厚度相适配。` : '';
    }
    case 'clamp': {
      const sl = by('slot');
      return sl ? `其自由端朝向${tag(sl.name, sl.no)}的槽口，根部与槽壁一体成型。` : '';
    }
    case 'stop': {
      return `其凸出高度小于槽深，以避免与被承载对象的插接端接触。`;
    }
    case 'air': {
      const s = by('support');
      return s ? `其下端与${tag(s.name, s.no)}的上端卡接，可整体取下。` : '';
    }
    case 'heat': {
      const b = by('board');
      return b ? `其延伸方向与${tag(b.name, b.no)}的插接方向垂直。` : '';
    }
    case 'hole': {
      return `各开孔沿气流方向排列成排。`;
    }
    case 'fan': {
      return `其出风面朝向内部发热区域。`;
    }
    case 'board': {
      const sl = by('slot');
      const cn = by('conn');
      const a = sl ? `所述${tag(r.name, r.no)}插装于${tag(sl.name, sl.no)}内` : '';
      const b = cn ? `，其插接端与${tag(cn.name, cn.no)}相接` : '';
      return a ? `${a}${b}。` : '';
    }
    case 'conn': {
      const sl = by('slot');
      return sl ? `所述${tag(r.name, r.no)}设于${tag(sl.name, sl.no)}的槽底，位置与被承载对象的插接端相对应。` : '';
    }
    case 'hole': {
      const f = by('frame');
      return f ? `所述${tag(r.name, r.no)}贯通${tag(f.name, f.no)}的侧壁，沿气流方向排列成排。` : '';
    }
    case 'fan': {
      const f = by('frame');
      return f ? `所述${tag(r.name, r.no)}安装于${tag(f.name, f.no)}的进风侧，其出风面朝向内部发热区域。` : '';
    }
    default:
      return '';
  }
}

function buildWorkingPrinciple(roles, title, kind) {
  const has = (role) => roles.some((r) => r.role === role);
  const find = (role) => roles.find((r) => r.role === role);

  const steps = [];

  // 装配过程
  const b = find('board');
  const sl = find('slot');
  const cl = find('clamp');
  const st = find('stop');

  if (sl && b) {
    let s = `装配时，将${tag(b.name, b.no)}沿${tag(sl.name, sl.no)}的槽口方向推入`;
    if (cl) s += `，${tag(cl.name, cl.no)}在${tag(b.name, b.no)}的挤压下向外张开`;
    if (st) s += `，直至${tag(b.name, b.no)}的插接端抵靠于${tag(st.name, st.no)}`;
    s += cl ? `；松开后${tag(cl.name, cl.no)}回弹，将${tag(b.name, b.no)}夹持定位。` : '。';
    steps.push(s);
  }

  // 气流过程
  const air = find('air');
  const heat = find('heat');
  const fan = find('fan');
  const hole = find('hole');
  if (air || heat || fan) {
    let s = '工作时，冷却气流自进风侧进入';
    if (air) s += `，经${tag(air.name, air.no)}收束后流速提高，集中流经${b ? tag(b.name, b.no) : '发热区域'}的表面`;
    if (heat) s += `，${tag(heat.name, heat.no)}将热量传导至流经其间的气流中`;
    if (fan) s += `，${tag(fan.name, fan.no)}提供强制对流，加快热量排出`;
    if (hole) s += `；${tag(hole.name, hole.no)}形成横向通道，减少气流在${find('support') ? tag(find('support').name, find('support').no) : '构件'}背侧的滞留`;
    s += '。';
    steps.push(s);
  }

  if (!steps.length) {
    steps.push(`使用时，各构件按上述位置关系装配为一体` +
      (sl ? `，被承载对象由${tag(sl.name, sl.no)}约束位置` : '') +
      (cl ? `，由${tag(cl.name, cl.no)}施加夹持力` : '') +
      `，从而实现免工具拆装与可靠定位。`);
  }

  return `本实施例的工作过程如下：${steps.join('')}`;
}

/* ============ 六、权利要求书 ============ */

/**
 * 权利要求按"独权 + 逐层从属"构造。
 * 独权只写解决技术问题的必要特征：主体 + 支撑 + 定位 + 夹持。
 * 从属逐层细化：具体结构 → 连接方式 → 辅助结构。
 */
function buildClaims(disc, title, kind, labels, count) {
  const n = Math.max(1, Math.min(20, count || 8));
  const roles = (labels || []).map((l) => ({ ...l, role: inferRole(l.name) }));
  const find = (role) => roles.find((r) => r.role === role);
  const name = clean(title).replace(/^一种/, '') || coreObj(title);

  const frame = find('frame');
  const support = find('support');
  const slot = find('slot');
  const clamp = find('clamp');

  /* 权利要求里一律用 claimTag（带括号），与说明书正文的 tag 分开。
   * 依据：《专利法实施细则》第二十二条第四款 —— 标记须"置于括号内"。 */
  const T = (x) => (x ? claimTag(x.name, x.no) : '');
  /* 取某个角色的标号写法。
   *
   * 关键：找不到真实构件时不能编一个出来。早期版本兜底成"所述定位安装结构""所述
   * 支撑构件"这类角色占位词，但标记表里根本没有这个构件 —— 权利要求里凭空出现
   * 一个未定义的部件名，属于典型的形式缺陷，审查员会直接指出。
   * 现在返回空字符串，由调用方判断后整句跳过，宁可少写一句也不写错的。 */
  const TR = (role) => {
    const h = find(role);
    return h ? claimTag(h.name, h.no) : '';
  };

  const out = [];

  /* ---- 1. 独立权利要求 ----
   * 注意：独立权利要求里构件都是首次出现，一律不加「所述」前缀。
   * 写成「包括所述机箱壳体（1）」是形式缺陷，审查员会挑。 */
  const ess = [];
  if (frame) ess.push(T(frame));
  if (support) ess.push(`${frame ? `设于${T(frame)}上的` : ''}${T(support)}`);
  if (slot) ess.push(`${support ? `沿${T(support)}间隔设置的` : '间隔设置的'}${T(slot)}`);
  /* 没有槽时不能只写"设于内侧的X" —— 内侧是谁的内侧？语义不完整，
   * 独权里出现这种悬空限定是会被挑的。有壳就落到壳上。 */
  if (clamp) {
    if (slot) ess.push(`设于${T(slot)}内侧的${T(clamp)}`);
    else if (frame) ess.push(`设于${T(frame)}内侧的${T(clamp)}`);
    else ess.push(T(clamp));
  }

  let indep;
  if (ess.length >= 3) {
    indep = `1. 一种${name}，其特征在于，包括${ess.join('、')}；` +
      `${clamp && slot ? `所述${T(clamp)}的自由端朝向${T(slot)}的槽口，用于对被承载对象施加夹持力。` : `各构件之间通过插接定位。`}`;
  } else {
    /* 角色识别不出来时的兜底：直接用标记表里的真实构件名，不写"主体承载构件"这类占位词 */
    const real = roles.slice(0, 4);
    if (real.length) {
      indep = `1. 一种${name}，其特征在于，包括${real.map((r) => claimTag(r.name, r.no)).join('、')}。`;
    } else {
      indep = `1. 一种${name}，其特征在于，包括主体承载件与设于其上的功能构件。`;
    }
  }
  out.push(indep);

  /* ---- 2..n 从属权利要求 ----
   * 每条都要求所依赖的真实构件存在，缺了就不写这句。
   * 宁可少一条，也不让"所述某某结构"这种标记表里没有的名字混进权利要求。 */
  const deps = [];

  if (slot) deps.push(`${T(slot)}在${support ? T(support) : '承载面上'}等间距开设，相邻两${clean(slot.name)}之间的间距与被承载对象的厚度相适配`);  /* 同角色的部件可能不止一个（比如同时有"弹性垫片"和"缓冲弹簧"）。
   * 早期只用 find() 取第一个，后面的全被丢掉。这里改成遍历，每个都给一句。 */
  const clamps = roles.filter((r) => r.role === 'clamp');
  clamps.forEach((cp, k) => {
    if (slot) {
      deps.push(`${T(cp)}的根部与${T(slot)}的槽壁${k === 0 ? '一体成型' : '相抵接'}，其自由端向槽口内侧倾斜`);
    } else {
      deps.push(`${T(cp)}的一端抵靠于${frame ? T(frame) : '所述承载结构'}，另一端向被承载对象施加弹性力`);
    }
  });
  const stop = find('stop');
  if (stop && slot) deps.push(`${T(stop)}设于${T(slot)}的槽底，其凸出高度小于槽深`);
  /* conn 不强制依赖 slot。
   * 早期写法要求必须有"槽"才写触点，结果标记表里填了"导电触点组件"却在权项里
   * 完全消失 —— 用户填的东西不能白填。没有槽就退一步，写它与既有构件的连接。 */
  const conns = roles.filter((r) => r.role === 'conn');
  for (const cn of conns) {
    if (slot) deps.push(`${T(cn)}设于${T(slot)}的槽底，位置与被承载对象的插接端相对应`);
    else deps.push(`${T(cn)}设于${frame ? T(frame) : '所述承载结构'}内，位置与被承载对象的插接端相对应`);
  }
  const air = find('air');
  if (air) deps.push(`${T(air)}设于${support ? T(support) : '承载面上方'}的上方，其横截面自进风侧向出风侧逐渐收窄`);
  if (air && support) deps.push(`${T(air)}与${T(support)}的上端卡接，可整体拆卸`);
  const heat = find('heat');
  if (heat) deps.push(`${T(heat)}贴合于被承载对象的背面，其延伸方向与插接方向垂直`);
  if (heat) deps.push(`${T(heat)}包括若干平行排列的齿片，相邻两齿片之间形成气流通道`);
  const fan = find('fan');
  if (fan) deps.push(`${T(fan)}设于${frame ? T(frame) : '壳壁'}的进风侧${heat ? `，其出风面朝向${T(heat)}` : ''}`);
  const hole = find('hole');
  if (hole) deps.push(`${T(hole)}贯通${frame ? T(frame) : '壳壁'}的侧壁，沿气流方向排列成排`);
  if (support) deps.push(`${T(support)}的横截面呈L形，其一边抵靠于被承载对象的一侧`);
  if (frame) deps.push(`${T(frame)}的侧壁上设有减重孔，所述减重孔与内部空间连通`);

  /* 标记表里填了、但角色没认出来的部件，也要给它们位置。
   *
   * 之前这些一律被判成 other 然后直接丢掉 —— 用户认认真真填了六个部件，
   * 权利要求里只出现四个，剩下两个凭空消失，这不能算"生成完整"。
   * 这里把它们按顺序补进从属项，用中性但成立的表述（安装关系 + 功能配合），
   * 不猜具体结构，避免编造。
   */
  const unroled = roles.filter((r) => !r.role || r.role === 'other' || r.role === 'board');
  for (const r of unroled) {
    const tag = claimTag(r.name, r.no);
    // 交替给两种中性表述，避免整段句式雷同
    if (unroled.indexOf(r) % 2 === 0) {
      deps.push(`${tag}设置于${frame ? T(frame) : '所述承载结构'}上，与相邻部件之间保持定位配合`);
    } else {
      deps.push(`${tag}的连接端与${frame ? T(frame) : '所述承载结构'}相接，其工作端朝向被作用部位`);
    }
  }

  // 兜底，保证从属项数量够。全部用真实构件名，不许出现"所述主体承载构件"这类角色占位词。
  const fb = (role) => TR(role);
  const fbFrame = fb('frame'), fbSupport = fb('support'), fbSlot = fb('slot'), fbClamp = fb('clamp'), fbHeat = fb('heat');
  const fallback = [
    fbClamp ? `${fbClamp}的表面设有防滑纹路` : '',
    fbSlot ? `${fbSlot}的入口处设有导向斜面` : '',
    fbFrame ? `${fbFrame}的底部设有加强筋` : '',
    fbSupport && fbFrame ? `${fbSupport}与${fbFrame}之间设有定位销` : '',
    fbClamp ? `${fbClamp}采用弹簧钢制成` : '',
    fbHeat ? `${fbHeat}的齿片表面设有导热涂层` : '',
    fbFrame ? `${fbFrame}的转角处设有过渡圆角，以减小应力集中` : '',
    fbSupport ? `${fbSupport}的安装面上设有与紧固件相配合的沉孔` : '',
    fbSlot ? `${fbSlot}沿其长度方向的截面为梯形` : '',
    fbHeat ? `${fbHeat}与${fbFrame || '壳体'}之间涂覆有导热硅脂` : '',
    fbFrame ? `${fbFrame}的外壁设有加强凸筋` : '',
    fbSupport ? `${fbSupport}由钣金一体冲压成型` : ''
  ].filter(Boolean);

  /* 两个列表各用各的游标。
   * 早期版本共用一个 i，导致 deps 用完后 fallback 从 0 重新开始，
   * 于是第 4 项和第 6 项一模一样 —— 权利要求书里出现两项相同是硬伤。 */
  let di = 0;      // deps 游标
  let fi = 0;      // fallback 游标
  const used = new Set();  // 已用过的正文，防止重复

  const pickNext = () => {
    while (di < deps.length) {
      const b = deps[di++];
      if (!used.has(b)) { used.add(b); return b; }
    }
    let guard = 0;
    while (fi < fallback.length * 3 && guard++ < 200) {
      const b = fallback[fi % fallback.length];
      fi += 1;
      if (!used.has(b)) { used.add(b); return b; }
    }
    return '';
  };

  for (let k = 2; k <= n; k++) {
    const body = pickNext();
    // 没有可用正文就不再硬凑，避免输出空的特征
    if (!body) break;

    // 引用关系形成梯度：偶数引 1，奇数引前一条
    const ref = k === 2 ? 1 : (k % 2 === 0 ? 1 : k - 1);
    out.push(`${k}. 根据权利要求${ref}所述的${name}，其特征在于，${body}。`);
  }

  return out.join('\n');
}

/* ============ 七、摘要 ============ */

function buildAbstract(disc, title, kind, labels) {
  const self = selfName(kind);
  const name = clean(title).replace(/^一种/, '') || coreObj(title);
  const roles = (labels || []).map((l) => ({ ...l, role: inferRole(l.name) }));
  const find = (role) => roles.find((r) => r.role === role);

  const parts = [];
  const frame = find('frame');
  const support = find('support');
  const slot = find('slot');
  const clamp = find('clamp');
  const air = find('air');

  if (frame) parts.push(`包括${clean(frame.name)}`);
  if (support) parts.push(`${clean(support.name)}`);
  if (slot) parts.push(`${clean(slot.name)}`);
  if (clamp) parts.push(`${clean(clamp.name)}`);

  const body = parts.length
    ? `${self}公开了一种${name}，${parts.join('、')}。${clamp ? `${clean(clamp.name)}在插装到位后回弹夹持被承载对象，免除螺钉紧固。` : ''}${air ? `${clean(air.name)}将气流收束后导向发热区域。` : ''}`
    : `${self}公开了一种${name}，通过在主体承载构件内设置支撑构件与定位安装结构，并在定位安装结构内侧设置弹性夹持结构，实现免工具装配与可靠定位。`;

  const effect = (disc.effects || []).length
    ? `本${kind === 'invention' ? '发明' : '实用新型'}${toSent(detone(disc.effects[0])).replace(/。$/, '')}。`
    : `本${kind === 'invention' ? '发明' : '实用新型'}结构简单、装配便捷，且有利于改善内部散热。`;

  return `${body}${effect}`;
}

/* ============ 八、对外统一入口 ============ */

/**
 * 生成说明书全文（五段齐全）。
 * 返回结构与 patent.fromDisclosure / fromTitle 保持一致，前端无需分支。
 */
function write({ title, kind = 'utility', labels = [], figures = [], disclosure = '', extra = '', claimsCount = 8 }) {
  if (!clean(title)) throw new Error('请先填写专利名称');

  const disc = sliceDisclosure(disclosure);
  if (extra && clean(extra)) {
    // 补充说明当作方案内容追加，不丢用户输入
    disc.solution.push(clean(extra));
  }

  const self = selfName(kind);

  const field = buildField(title, kind, disc, extra);
  const background = buildBackground(disc, title, kind);
  const summary = buildSummary(disc, title, kind, labels);
  const figureDesc = buildFigureDesc(figures, labels);
  const embodiment = buildEmbodiment(disc, title, kind, labels, figures);

  const specText = [
    `技术领域`, field,
    `背景技术`, background,
    `发明内容`, summary,
    `附图说明`, figureDesc,
    `具体实施方式`, embodiment
  ].join('\n\n');

  const claimsText = buildClaims(disc, title, kind, labels, claimsCount);
  const abstractText = buildAbstract(disc, title, kind, labels);

  // 交付前形式自检：把会被审查员挑错的硬伤拦在出口处
  const defects = lintOutput({ specText, claimsText, labels });

  // 交给上层做与在线模式相同的后处理（补标记、软化数字、审计）
  return {
    specText,
    claimsText,
    abstractText,
    full: specText,
    offline: true,
    defects,
    stats: {
      labelsUsed: labels.length,
      figuresUsed: figures.length,
      discChars: clean(disclosure).length,
      specChars: specText.replace(/\s/g, '').length
    }
  };
}

/**
 * 形式自检。规则来自实际审查中会被挑出的硬伤，宁可误报也不放过：
 *  1. 出现角色占位词（"支撑构件""定位安装结构"等）却没对应真实构件名 → 一定是模板漏填
 *  2. 附图标记说明里编号重复（"1-机箱壳体1"）
 *  3. 独立权利要求里出现"包括所述XXX"
 *  4. 权利要求引用编号不小于本条
 */
const PLACEHOLDER_WORDS = [
  '主体承载构件', '支撑构件', '定位安装结构', '弹性夹持结构',
  '气流引导构件', '强制通风构件', '散热构件', '开孔结构', '限位止挡结构'
];

function lintOutput({ specText, claimsText, labels }) {
  const out = [];
  const names = (labels || []).map((l) => String(l.name || '').trim()).filter(Boolean);

  // 1. 角色占位词
  const hay = `${specText}\n${claimsText}`;
  for (const w of PLACEHOLDER_WORDS) {
    if (!hay.includes(w)) continue;
    // 如果这个占位词对应的真实构件存在于标记表，说明本该写真实名却写了占位词
    const mapped = names.some((n) => inferRole(n) && roleLabel(inferRole(n)) === w);
    if (mapped) out.push(`正文出现角色占位词「${w}」，应替换为标记表中的真实构件名`);
  }

  // 2. 附图标记说明编号重复
  const mk = specText.match(/附图标记说明：([^\n]+)/);
  if (mk) {
    const bad = mk[1].split(/[；;]/).filter((seg) => /^\s*\d+\s*-\s*.+\d+\s*$/.test(seg));
    if (bad.length) out.push(`附图标记说明编号重复：${bad.slice(0, 3).join('、')}`);
  }

  // 3. 独权"包括所述"
  const first = (claimsText.split('\n')[0] || '');
  if (/包括[^。；]*所述/.test(first)) out.push('独立权利要求首次出现构件时误用「所述」');

  // 4. 引用编号合法
  const lines = claimsText.split('\n').filter((s) => /^\s*\d+[.．、]/.test(s));
  for (const ln of lines) {
    const no = parseInt(ln.match(/^\s*(\d+)/)[1], 10);
    const m = ln.match(/根据权利要求\s*(\d+)/);
    if (m && parseInt(m[1], 10) >= no) out.push(`第${no}项权利要求引用了不存在的在先权项${m[1]}`);
  }

  // 5. 附图说明列出的图必须在具体实施方式里被引用
  const figDecl = specText.match(/附图说明\s*\n([\s\S]*?)\n\n/);
  if (figDecl) {
    const caps = (figDecl[1].match(/图\s*\d+/g) || []).map((s) => s.replace(/\s/g, ''));
    const emb = (specText.split('具体实施方式')[1] || '');
    for (const c of new Set(caps)) {
      if (!emb.includes(c)) {
        // 允许用"图1至图N"的区间写法覆盖
        const n = parseInt(c.replace('图', ''), 10);
        const covered = emb.includes(`图1至图${n}`) || emb.includes(`图1至图${c.replace('图', '')}`);
        if (!covered) out.push(`附图说明列有${c}，但具体实施方式未引用该图`);
      }
    }
  }

  return out;
}

/**
 * 按栏目标题把原始文本切开，返回指定栏的原文（保留行首编号，不做列表符号清洗）
 * 与 sliceDisclosure 的区别：sliceDisclosure 会清掉 "1." 这类前缀，这里刻意保留，
 * 因为附图标记抽取恰恰要靠前缀。
 */
function rawSection(raw, want) {
  const HEAD = [
    { k: 'field', re: /^(所属)?技术领域|^应用领域|^项目名称/ },
    { k: 'prior', re: /^一[、.]|现有技术(情况|现状|描述)?$|^背景技术/ },
    { k: 'problems', re: /^二[、.]|存在的问题|现有技术(的)?(缺点|不足|问题)|^技术问题|不足之处/ },
    { k: 'solution', re: /^三[、.]|技术方案|我们想出来的方案|解决(方案|办法|措施)|^方案|发明内容|本方案/ },
    { k: 'effects', re: /^四[、.]|有益效果|优点|技术效果|带来的好处/ },
    { k: 'figureDesc', re: /^五[、.]|附图说明|图纸说明/ },
    { k: 'other', re: /^六[、.]|其他|应用场景|使用说明|材料|尺寸|加工/ }
  ];
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let cur = null;
  for (const ln of lines) {
    const t = ln.trim();
    if (t && t.length <= 24) {
      let hit = null;
      for (const h of HEAD) if (h.re.test(t)) { hit = h.k; break; }
      if (hit) { cur = hit; continue; }
    }
    if (cur === want && t) out.push(t);
  }
  return out.join('\n');
}

/**
 * 交底书解析预览：导入后立刻告诉用户「读到了什么、缺什么」
 * 只做统计与提示，不改写内容 —— 让用户有机会在生成前补正
 */
function parseDisclosure(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const chars = raw.replace(/\s/g, '').length;
  const disc = sliceDisclosure(raw);
  const buckets = [
    { k: 'prior', label: '现有技术/背景' },
    { k: 'problems', label: '存在的问题' },
    { k: 'solution', label: '技术方案' },
    { k: 'effects', label: '有益效果' },
    { k: 'figureDesc', label: '附图说明' },
    { k: 'other', label: '其他补充' }
  ].map((b) => ({ ...b, count: (disc[b.k] || []).length }));

  const missing = [];
  if (!(disc.solution || []).length) missing.push('技术方案');
  if (!(disc.effects || []).length) missing.push('有益效果');
  if (!(disc.problems || []).length) missing.push('存在的问题');

  // 附图标记抽取：**只从「技术方案」栏抽**
  // 为什么这么严：① 有益效果的 "1. 免螺丝装配" 是效果条目不是标记，抽进标记表会毁整篇
  // ② "1螺丝固定的方式" 是句子序号，没有分隔符一律不认
  // 宁可少抽让用户手填，也绝不错抽 —— 错一条，整篇说明书构件名全错。
  const src = rawSection(raw, 'solution') || raw;

  const STOP = /^(的|了|是|在|和|与|或|等|个|月|年|天|次|种|项|层|只|块|条|片|根|套|组|位|号|点|度|倍)/;
  const NOT_PART = /(方式|方法|之后|之前|以后|以前|时候|情况|问题|步骤|工序|效果|优点|缺点|方案|实施|过程|原理|目的|原因|其中|如图|所示)/;
  const idx = [];
  const re = /(?:^|[\s，。；、：:]|（|\()(\d{1,2})\s*(?:[-–—.、)）:：]|、|）|\))\s*([\u4e00-\u9fa5]{2,8}?)(?=[，。；、,.:：\s（(）)]|$)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const no = String(m[1]);
    const name = (m[2] || '').trim();
    if (!no || !name) continue;
    if (STOP.test(name)) continue;
    if (NOT_PART.test(name)) continue;
    if (!idx.find((x) => x.no === no && x.name === name)) idx.push({ no, name });
  }

  // 行首写法：「1-机箱壳体，采用钣金折弯成型」「6 导风罩」—— 名称后面可以还有内容
  for (const ln of src.split('\n')) {
    const t = clean(ln);
    if (!t || t.length > 60) continue;
    const h = t.match(/^\(?（?(\d{1,2})[)）]?\s*[-–—.、)）:：]\s*([\u4e00-\u9fa5]{2,10})(?=[，。；、,.:：\s（(）)]|$)/)
      || t.match(/^(\d{1,2})\s+([\u4e00-\u9fa5]{2,10})(?=[，。；、,.:：\s（(）)]|$)/);
    if (!h) continue;
    const no = String(h[1]);
    const name = h[2].trim();
    if (STOP.test(name) || NOT_PART.test(name)) continue;
    if (!idx.find((x) => x.no === no && x.name === name)) idx.push({ no, name });
  }

  return {
    chars,
    paragraphs: raw.split(/\n+/).filter((s) => s.trim()).length,
    field: disc.field || '',
    buckets,
    missing,
    labelsFound: idx.slice(0, 40),
    tip: chars === 0
      ? '交底书为空，将只按附图标记表推断实施方式'
      : (missing.length
        ? `交底书能读到技术方案/效果，但缺「${missing.join('、')}」，正文相关段落只能按标记表推`
        : '交底书六类信息基本齐全，可优先采用原文改写')
  };
}

/** 只生成附图说明 + 具体实施方式（对应第 1 页） */
function fromFigures({ title, kind = 'utility', labels = [], figures = [], disclosure = '', extra = '' }) {
  if (!clean(title)) throw new Error('请先填写专利名称');
  if (!figures.length) throw new Error('请先添加至少一张附图');

  const disc = sliceDisclosure(disclosure);
  if (extra && clean(extra)) disc.solution.push(clean(extra));

  const figureDesc = buildFigureDesc(figures, labels);
  const embodiment = buildEmbodiment(disc, title, kind, labels, figures);

  const text = `附图说明\n${figureDesc}\n\n具体实施方式\n${embodiment}`;
  return {
    text,
    split: { figureDesc, embodiment },
    offline: true,
    // 交底书利用情况：让用户知道哪些段落真用了原文、哪些是兜底生成的
    discUsage: {
      chars: clean(disclosure).length,
      solutionSentences: (disc.solution || []).length,
      effectSentences: (disc.effects || []).length
    }
  };
}

module.exports.parseDisclosure = parseDisclosure;

module.exports.write = write;
module.exports.fromFigures = fromFigures;
module.exports.buildClaims = buildClaims;
module.exports.buildAbstract = buildAbstract;
module.exports.buildEmbodiment = buildEmbodiment;
module.exports.lintOutput = lintOutput;
