/**
 * 专利文稿检查引擎
 * 纯规则，零 token 消耗，毫秒级返回
 */

/* ---------- 标点与格式 ---------- */

// 中文语境下不该出现的半角标点
const HALF_PUNCT = [
  { re: /[,]/g, to: '，', name: '半角逗号' },
  { re: /[;]/g, to: '；', name: '半角分号' },
  { re: /[?]/g, to: '？', name: '半角问号' },
  { re: /[!]/g, to: '！', name: '半角叹号' }
];

const RULES = [
  /* ============ 硬伤级 ============ */
  {
    id: 'claim-no-char',
    level: 'error',
    rule: '权利要求缺少"其特征在于"',
    run(ctx) {
      const out = [];
      ctx.claimItems.forEach((c) => {
        if (!/其特征在[于与]/.test(c.text)) {
          out.push({ detail: `第 ${c.no} 项权利要求未出现"其特征在于"`, context: clip(c.text, 0, 40) });
        }
      });
      return out;
    }
  },
  {
    id: 'claim-ref-order',
    level: 'error',
    rule: '从属权利要求引用编号错误',
    run(ctx) {
      const out = [];
      ctx.claimItems.forEach((c) => {
        if (c.no === 1) return;
        const m = c.text.match(/根据权利要求\s*([\d\s至~\-和或、]+)\s*所述/);
        if (!m) return;
        const refs = parseRefs(m[1]);
        if (!refs.length) {
          out.push({ detail: `第 ${c.no} 项引用格式不规范："${m[0]}"`, context: clip(c.text, 0, 50) });
          return;
        }
        refs.forEach((r) => {
          if (r >= c.no) {
            out.push({ detail: `第 ${c.no} 项引用了第 ${r} 项，引用编号必须小于本条编号`, context: clip(c.text, 0, 50) });
          }
        });
        // 多项从属不能再作多项从属的基础
        if (refs.length > 1) {
          refs.forEach((r) => {
            const target = ctx.claimItems.find((x) => x.no === r);
            if (target && /根据权利要求\s*[\d\s至~\-和或、]+\s*所述/.test(target.text)) {
              const tm = target.text.match(/根据权利要求\s*([\d\s至~\-和或、]+)\s*所述/);
              if (tm && parseRefs(tm[1]).length > 1) {
                out.push({
                  detail: `第 ${c.no} 项为多项从属权利要求，却引用了同为多项从属的第 ${r} 项`,
                  context: clip(c.text, 0, 50)
                });
              }
            }
          });
        }
      });
      return out;
    }
  },
  {
    id: 'claim-fig-ref',
    level: 'error',
    rule: '权利要求引用说明书或附图',
    run(ctx) {
      const out = [];
      ctx.claimItems.forEach((c) => {
        const m = c.text.match(/如(?:图|附图)[\s\S]{0,20}所示|如说明书(?:所述|所示)|参见说明书/);
        if (m) out.push({ detail: `第 ${c.no} 项出现"${m[0]}"，权利要求不得引用说明书或附图`, context: clip(c.text, 0, 50) });
      });
      return out;
    }
  },
  {
    id: 'claim-trademark',
    level: 'error',
    rule: '权利要求含商标或型号',
    run(ctx) {
      const out = [];
      ctx.claimItems.forEach((c) => {
        const m = c.text.match(/[A-Z]{2,}[-_]?\d{2,}|®|™|商标/);
        if (m) out.push({ detail: `第 ${c.no} 项含疑似型号/商标"${m[0]}"`, context: clip(c.text, 0, 50) });
      });
      return out;
    }
  },

  /* ============ 警示级 ============ */
  {
    id: 'label-undefined',
    level: 'warn',
    rule: '正文标记未在标记表中定义',
    run(ctx) {
      if (!ctx.labels.length) return [];
      const known = new Set(ctx.labels.map((l) => String(l.no)));
      const found = new Map();
      const re = /([\u4e00-\u9fa5]{2,10})(\d{1,3})(?![\d.])/g;
      let m;
      while ((m = re.exec(ctx.specBody))) {
        const no = m[2];
        if (known.has(no)) continue;
        if (/图$/.test(m[1])) continue;
        if (isFalsePositive(m[1])) continue;
        if (!found.has(no)) found.set(no, new Set());
        found.get(no).add(m[1]);
      }
      return [...found.entries()].map(([no, names]) => ({
        detail: `标记 "${[...names].join('/')}${no}" 中的编号 ${no} 不在标记表中`,
        context: null
      }));
    }
  },
  {
    id: 'label-unused',
    level: 'warn',
    rule: '标记表中的部件未在正文出现',
    run(ctx) {
      if (!ctx.labels.length) return [];
      return ctx.labels
        .filter((l) => {
          const re = new RegExp(escapeRe(l.name) + String(l.no) + '(?![\\d])');
          return !re.test(ctx.specBody);
        })
        .map((l) => ({ detail: `标记 ${l.no}（${l.name}）在具体实施方式中未被引用`, context: null }));
    }
  },
  {
    id: 'label-repeat',
    level: 'error',
    rule: '同一编号对应不同部件',
    run(ctx) {
      const map = new Map();
      ctx.labels.forEach((l) => {
        const k = String(l.no);
        if (map.has(k) && map.get(k).name !== l.name) {
          // 留给下方 dup 检查
        }
        map.set(k, l);
      });
      const seen = new Map();
      const out = [];
      ctx.labels.forEach((l) => {
        const k = String(l.no);
        if (seen.has(k) && seen.get(k) !== l.name) {
          out.push({ detail: `编号 ${k} 同时对应"${seen.get(k)}"和"${l.name}"`, context: null });
        } else if (!seen.has(k)) {
          seen.set(k, l.name);
        }
      });
      return out;
    }
  },
  {
    id: 'half-punct',
    level: 'warn',
    rule: '中英文标点混用',
    run(ctx) {
      const out = [];
      const t = ctx.fullText;
      HALF_PUNCT.forEach((p) => {
        const cjkNear = new RegExp(`[\\u4e00-\\u9fa5]\\s*\\${p.to === '，' ? ',' : p.to === '；' ? ';' : p.to === '？' ? '?' : '!'}`, 'g');
        const matches = t.match(cjkNear) || [];
        if (matches.length) {
          out.push({
            detail: `出现 ${matches.length} 处中文语境下的${p.name}，应改为全角"${p.to}"`,
            context: matches.slice(0, 3).join(' / ')
          });
        }
      });
      // 半角括号包中文
      const paren = t.match(/\([^)（）]{1,20}[\u4e00-\u9fa5][^)（）]{0,20}\)/g) || [];
      if (paren.length) {
        out.push({ detail: `出现 ${paren.length} 处半角括号包裹中文，应改为全角"（）"`, context: paren.slice(0, 2).join(' / ') });
      }
      // 英文句点紧跟中文
      const dot = t.match(/[\u4e00-\u9fa5]\.(?![a-zA-Z0-9])/g) || [];
      if (dot.length) {
        out.push({ detail: `出现 ${dot.length} 处中文后接半角句点"."，应改为"。"`, context: dot.slice(0, 3).join(' / ') });
      }
      return out;
    }
  },
  {
    id: 'double-space',
    level: 'info',
    rule: '多余空格',
    run(ctx) {
      const lines = ctx.fullText.split('\n');
      const out = [];
      lines.forEach((ln, i) => {
        if (/ {2,}/.test(ln) && ln.trim()) {
          out.push({ detail: `第 ${i + 1} 行含连续多个空格`, context: clip(ln, 0, 40) });
        }
        if (/^[ \t\u3000]+$/.test(ln) && ln.length > 0) {
          out.push({ detail: `第 ${i + 1} 行为纯空白行（含空格），应清空`, context: null });
        }
      });
      return out.slice(0, 10);
    }
  },
  {
    id: 'fullwidth-alnum',
    level: 'warn',
    rule: '全角数字或字母',
    run(ctx) {
      const m = ctx.fullText.match(/[０-９Ａ-Ｚａ-ｚ]+/g) || [];
      if (!m.length) return [];
      return [{ detail: `存在 ${m.length} 处全角数字/字母，应改为半角`, context: m.slice(0, 3).join(' / ') }];
    }
  },
  {
    id: 'forbidden-word',
    level: 'warn',
    rule: '宣传性、口语化或绝对化用语',
    run(ctx) {
      const words = ['最佳', '最好', '最优', '最优越', '显然', '众所周知', '毫无疑问', '极其', '非常', '十分', '完美', '革命性', '划时代', '世界领先', '填补空白', '大大地', '有效地', '显著地'];
      const out = [];
      words.forEach((w) => {
        const c = (ctx.fullText.match(new RegExp(escapeRe(w), 'g')) || []).length;
        if (c) out.push({ detail: `出现"${w}" ${c} 次`, context: null });
      });
      return out;
    }
  },
  {
    id: 'ai-flavor',
    level: 'info',
    rule: 'AI 生成痕迹特征',
    run(ctx) {
      const t = ctx.fullText;
      const out = [];
      const checks = [
        { re: /通过[^。；]{2,20}的方式(?:来)?(?:实现|进行|完成)/g, name: '"通过……的方式"句式' },
        { re: /不仅[^。；]{2,20}而且[^。；]{2,20}[，。]/g, name: '"不仅……而且"堆叠' },
        { re: /在[^。；]{2,15}方面[，,]/g, name: '"在……方面"填充句' },
        { re: /随着[^。；]{2,20}的(?:不断)?(?:发展|进步|提高)[，,]/g, name: '背景技术套话"随着……的发展"' },
        { re: /具有(?:重要|深远)的(?:意义|作用)/g, name: '空泛价值判断' },
        { re: /极大(?:地)?(?:提高|改善|增强|提升)/g, name: '"极大提高"式夸大' },
        { re: /能够(?:有效地|很好地)/g, name: '"能够有效地"' },
        { re: /值得注意的是[，,]/g, name: '"值得注意的是"' },
        { re: /综上所述[，,]/g, name: '"综上所述"' },
        { re: /首先[^。；]{2,30}其次[^。；]{2,30}最后/g, name: '"首先其次最后"模板结构' }
      ];
      checks.forEach((c) => {
        const m = t.match(c.re) || [];
        if (m.length) out.push({ detail: `${c.name} 出现 ${m.length} 次`, context: m.slice(0, 2).join(' / ') });
      });
      // 句长方差
      const sents = t.split(/[。；！？]/).map((s) => s.trim()).filter((s) => s.length > 4);
      if (sents.length > 12) {
        const avg = sents.reduce((a, s) => a + s.length, 0) / sents.length;
        const variance = sents.reduce((a, s) => a + Math.pow(s.length - avg, 2), 0) / sents.length;
        const sd = Math.sqrt(variance);
        if (sd < 9) {
          out.push({ detail: `句长标准差仅 ${sd.toFixed(1)}，句子长度过于均匀（人类写作通常 > 11），建议长短交错`, context: null });
        }
      }
      return out;
    }
  },
  {
    id: 'para-uniform',
    level: 'info',
    rule: '段落长度过于统一',
    run(ctx) {
      const paras = ctx.specBody.split('\n').map((s) => s.trim()).filter((s) => s.length > 30);
      if (paras.length < 5) return [];
      const avg = paras.reduce((a, s) => a + s.length, 0) / paras.length;
      const sd = Math.sqrt(paras.reduce((a, s) => a + Math.pow(s.length - avg, 2), 0) / paras.length);
      if (sd < 22) {
        return [{ detail: `段落长度标准差 ${sd.toFixed(1)}，各段字数接近（均值 ${Math.round(avg)} 字），建议有的段短到一句话`, context: null }];
      }
      return [];
    }
  },
  {
    id: 'sent-too-long',
    level: 'warn',
    rule: '句子过长影响清楚表达',
    run(ctx) {
      const sents = ctx.fullText.split(/[。；！？]/).map((s) => s.trim());
      const out = [];
      sents.forEach((s) => {
        if (s.length > 110) out.push({ detail: `存在 ${s.length} 字长句`, context: clip(s, 0, 45) });
      });
      return out.slice(0, 6);
    }
  },
  {
    id: 'missing-sections',
    level: 'error',
    rule: '说明书缺少必要部分',
    run(ctx) {
      const need = ['技术领域', '背景技术', '发明内容', '具体实施方式'];
      const out = [];
      need.forEach((s) => {
        if (!new RegExp(s).test(ctx.fullText)) {
          out.push({ detail: `未找到"${s}"部分`, context: null });
        }
      });
      if (ctx.kind === 'utility' && /本发明/.test(ctx.fullText)) {
        out.push({ detail: '实用新型文本中出现"本发明"，应改为"本实用新型"', context: null });
      }
      if (ctx.kind === 'invention' && /本实用新型/.test(ctx.fullText)) {
        out.push({ detail: '发明专利文本中出现"本实用新型"，应改为"本发明"', context: null });
      }
      return out;
    }
  },
  {
    id: 'fig-mismatch',
    level: 'warn',
    rule: '附图说明与正文引用不一致',
    run(ctx) {
      const declared = new Set();
      const dm = ctx.fullText.match(/图\s*(\d+)\s*为/g) || [];
      (ctx.fullText.match(/图(\d+)/g) || []).forEach((x) => {
        const n = x.replace(/\D/g, '');
        if (n) declared.add(n);
      });
      const bodyNums = new Set();
      (ctx.specBody.match(/如图\s*(\d+)|结合图\s*(\d+)/g) || []).forEach((x) => {
        const n = x.replace(/\D/g, '');
        if (n) bodyNums.add(n);
      });
      const out = [];
      bodyNums.forEach((n) => {
        if (!declared.has(n)) out.push({ detail: `正文引用了图${n}，但附图说明中未列出`, context: null });
      });
      return out;
    }
  },
  {
    id: 'bracket-label',
    level: 'warn',
    rule: '权利要求书的附图标记未加括号',
    run(ctx) {
      /* 依据《专利法实施细则》第二十二条第四款：权利要求中的附图标记应当放在
       * 相应技术特征后"并置于括号内"。审查指南第一部分第二章 7.4 节重申。
       *
       * 只有权利要求书需要括号；说明书正文写"机箱壳体1"不加括号是对的。
       * 因此本规则只扫 claimsText，不去动说明书。
       *
       * 判定方式：权利要求里出现"部件名+裸数字"（数字后紧跟非括号字符）即报警。
       * 排除英文缩写与已知的引用语（如"权利要求1所述的"、"图1"）。 */
      const text = String(ctx.claimsText || '');
      if (!text.trim()) return [];

      // 先摘掉合理出现裸数字的地方，避免误报
      const masked = text
        .replace(/权利要求\s*\d+/g, '权利要求X')   // 引用权项编号
        .replace(/图\s*\d+/g, '图X')               // 图号
        .replace(/步骤\s*[A-Z\d]+/g, '步骤X');      // 方法类权项的步骤号

      // 中文部件名后紧跟 1~3 位数字、且数字后面不是"）" —— 就是漏了括号
      const bad = [];
      const re = /([\u4e00-\u9fa5]{2,10})(\d{1,3})(?![\d）)])/g;
      let m;
      while ((m = re.exec(masked)) !== null) {
        bad.push(`${m[1]}${m[2]}`);
        if (bad.length >= 20) break;
      }
      if (!bad.length) return [];
      return [{
        detail: `权利要求中有 ${bad.length} 处附图标记未加括号。依《专利法实施细则》第二十二条，权利要求书中的标记应为"部件名（数字）"`,
        context: bad.slice(0, 5).join(' / ')
      }];
    }
  },

  /* ============ 摘要 ============ */
  {
    id: 'abstract-len',
    level: 'warn',
    rule: '说明书摘要超长',
    run(ctx) {
      const n = (ctx.abstractText || '').replace(/\s/g, '').length;
      if (!n) return [];
      // 专利法实施细则：摘要文字部分不得超过 300 个字
      if (n > 300) {
        return [{ detail: `摘要 ${n} 字，超过法定 300 字上限，需要删减 ${n - 300} 字`, context: null }];
      }
      return [];
    }
  },
  {
    id: 'abstract-missing',
    level: 'warn',
    rule: '缺说明书摘要',
    run(ctx) {
      if (ctx.specText && !(ctx.abstractText || '').trim()) {
        return [{ detail: '已有说明书正文，但没有说明书摘要。摘要与说明书是两份独立文件，提交时必须齐备', context: null }];
      }
      return [];
    }
  },
  {
    id: 'abstract-trademark',
    level: 'warn',
    rule: '摘要出现商标或广告性用语',
    run(ctx) {
      const t = ctx.abstractText || '';
      if (!t) return [];
      const bad = ['商标', '名牌', '专利产品', '独家', '首创', '领先', '最好', '最佳', '第一品牌'];
      const hit = bad.filter((w) => t.includes(w));
      if (hit.length) {
        return [{ detail: `摘要含不宜出现的表述：${hit.join('、')}`, context: clip(t, 0, 60) }];
      }
      return [];
    }
  },

  /* ============ 附图 ============ */
  {
    id: 'fig-count-mismatch',
    level: 'warn',
    rule: '附图说明与附图数量不符',
    run(ctx) {
      const declared = new Set();
      // 只认附图说明段里的「图N为」
      (ctx.fullText.match(/图\s*(\d+)\s*为/g) || []).forEach((x) => {
        const n = x.replace(/\D/g, '');
        if (n) declared.add(n);
      });
      if (!declared.size) return [];
      const have = Number(ctx.figureCount) || 0;
      const maxDeclared = Math.max(...[...declared].map(Number));
      const out = [];
      if (have === 0) {
        out.push({ detail: `附图说明列了 ${declared.size} 张图（最大图${maxDeclared}），但一张附图都没导入`, context: null });
      } else if (have < maxDeclared) {
        out.push({ detail: `附图说明写到图${maxDeclared}，实际只有 ${have} 张附图`, context: null });
      } else if (have > declared.size && maxDeclared === declared.size) {
        out.push({ detail: `实际有 ${have} 张附图，附图说明只列了 ${declared.size} 张，编号可能断号`, context: null });
      }
      return out;
    }
  },
  {
    id: 'fig-no-desc',
    level: 'warn',
    rule: '有附图但缺附图说明',
    run(ctx) {
      const have = Number(ctx.figureCount) || 0;
      if (!have) return [];
      const hasDesc = /附图说明/.test(ctx.specText || '');
      if (!hasDesc) {
        return [{ detail: `已导入 ${have} 张附图，但说明书里没有"附图说明"这一节`, context: null }];
      }
      return [];
    }
  },
  {
    id: 'fig-desc-none-but-has',
    level: 'error',
    rule: '附图说明写"无"却附有附图',
    run(ctx) {
      const have = Number(ctx.figureCount) || 0;
      if (!have) return [];
      const spec = ctx.specText || '';
      const i = spec.search(/附图说明/);
      if (i < 0) return [];
      // 截到下一节为止，只看这一节的内容
      const rest = spec.slice(i).replace(/^附图说明[:：]?\s*/, '');
      const end = rest.search(/\n\s*(具体实施方式|实施例)/);
      const body = (end >= 0 ? rest.slice(0, end) : rest).trim();
      if (/^无[。.]?$/.test(body) || body === '') {
        return [{
          detail: `附图说明一栏写的是"无"，但已经导入了 ${have} 张附图。两者对不上，审查时会被要求补正`,
          context: null
        }];
      }
      return [];
    }
  },
  {
    id: 'fig-desc-count',
    level: 'warn',
    rule: '附图说明条数与附图张数不符',
    run(ctx) {
      const have = Number(ctx.figureCount) || 0;
      if (!have) return [];
      const spec = ctx.specText || '';
      const i = spec.search(/附图说明/);
      if (i < 0) return [];
      const rest = spec.slice(i).replace(/^附图说明[:：]?\s*/, '');
      const end = rest.search(/\n\s*(具体实施方式|实施例)/);
      const body = end >= 0 ? rest.slice(0, end) : rest;
      const declared = new Set();
      (body.match(/图\s*(\d+)\s*为/g) || []).forEach((x) => {
        const n = x.replace(/\D/g, '');
        if (n) declared.add(n);
      });
      if (declared.size && declared.size !== have) {
        return [{
          detail: `附图说明列了 ${declared.size} 条，实际有 ${have} 张附图，建议一一对应`,
          context: null
        }];
      }
      return [];
    }
  },
  {
    id: 'trailer-wordcount',
    level: 'error',
    rule: '正文残留字数统计等元信息',
    run(ctx) {
      const t = ctx.specText || '';
      if (/[（(]\s*(?:全文|正文|本文)?\s*(?:共计|约计|合计|共|约|计)?\s*[\d,]{2,6}\s*字\s*[）)]/.test(t)) {
        return [{ detail: '正文末尾有"（全文共计XXXX字）"这类字数统计，正式文稿不能带', context: null }];
      }
      return [];
    }
  },
  {
    /* 附图只有矢量没有位图 —— Word 2016 及更早版本根本显示不出来，是一片占位块。
       这条检查的意义在于：用户在软件里看预览一切正常（浏览器能渲染 SVG），
       导出的 docx 拿去提交才发现图全丢了。所以必须在导出前把这件事摆到台面上。 */
    id: 'fig-svg-only',
    level: 'warn',
    rule: '附图只有矢量格式，老版本 Word 无法显示',
    run(ctx) {
      const figs = Array.isArray(ctx.figures) ? ctx.figures : [];
      if (!figs.length) return [];
      const bad = figs.filter((f) => {
        if (!f) return false;
        const hasPng = f.dataUrl && /^data:image\/(png|jpe?g|gif|bmp);base64,/i.test(f.dataUrl);
        return !hasPng && f.svg && /<svg[\s>]/i.test(f.svg);
      });
      if (!bad.length) return [];
      const names = bad.map((f, i) => f.caption || f.name || `图${i + 1}`).join('、');
      return [{
        detail: `${names} 只有矢量原图、没有位图。Word 2016 及更早版本会显示为占位块 —— 重新导出时软件会自动补位图，若仍失败请换 Word 2019 以上打开`,
        context: null
      }];
    }
  },
  {
    level: 'warn',
    rule: '重复段落',
    run(ctx) {
      const paras = ctx.fullText.split('\n').map((s) => s.trim()).filter((s) => s.length > 25);
      const seen = new Map();
      const out = [];
      paras.forEach((p) => {
        const key = p.slice(0, 30);
        if (seen.has(key) && seen.get(key) === p) {
          out.push({ detail: '存在内容完全相同的段落', context: clip(p, 0, 40) });
        }
        seen.set(key, p);
      });
      return out.slice(0, 5);
    }
  },
  {
    id: 'claim-single-para',
    level: 'error',
    rule: '权利要求书结构异常',
    run(ctx) {
      if (!ctx.claimsText) return [];
      const out = [];
      const nums = (ctx.claimsText.match(/^\s*(\d+)[.．、]\s*/gm) || []).map((s) => parseInt(s, 10));
      if (!nums.length) {
        out.push({ detail: '未识别到权利要求编号，请确认格式为"1."开头', context: null });
        return out;
      }
      const expect = nums.map((_, i) => i + 1);
      if (nums.join(',') !== expect.join(',')) {
        out.push({ detail: `权利要求编号不连续：实际 ${nums.join(',')}`, context: null });
      }
      return out;
    }
  }
];

/* ---------- 工具 ---------- */
function clip(s, a, b) {
  if (!s) return null;
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length <= b ? t : t.slice(a, b) + '…';
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function parseRefs(s) {
  const out = new Set();
  const t = String(s).replace(/\s/g, '');
  // 支持 1-3、1至3、1和2、1或2、1、2
  const rangeRe = /(\d+)\s*[-~至到]\s*(\d+)/g;
  let m;
  while ((m = rangeRe.exec(t))) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
  }
  const rest = t.replace(rangeRe, ',');
  (rest.match(/\d+/g) || []).forEach((n) => out.add(parseInt(n, 10)));
  return [...out].sort((a, b) => a - b);
}
function isFalsePositive(name) {
  const bad = ['图', '第', '实施例', '步骤', 'S', '表', '公式'];
  return bad.some((b) => name.endsWith(b) || name.startsWith(b));
}

/* ---------- 主入口 ---------- */
function run(req = {}) {
  const {
    title = '',
    specText = '',
    claimsText = '',
    abstractText = '',
    figureCount = 0,
    figures = [],
    labels = [],
    kind = 'utility'
  } = req;

  const fullText = [title, specText, claimsText, abstractText].filter(Boolean).join('\n');

  // 拆分权利要求项
  const claimItems = [];
  if (claimsText) {
    const lines = claimsText.split(/\n/);
    let cur = null;
    lines.forEach((ln) => {
      const m = ln.match(/^\s*(\d+)[.．、]\s*(.*)$/);
      if (m) {
        if (cur) claimItems.push(cur);
        cur = { no: parseInt(m[1], 10), text: m[2] };
      } else if (cur && ln.trim()) {
        cur.text += ln.trim();
      }
    });
    if (cur) claimItems.push(cur);
  }

  // 分离说明书正文（去掉附图说明中的罗列，避免标记误判）
  let specBody = specText;
  const di = specBody.search(/附图说明/);
  if (di >= 0) {
    const end = specBody.search(/具体实施方式/);
    if (end > di) {
      specBody = specBody.slice(0, di) + specBody.slice(end);
    }
  }

  const ctx = {
    title, specText, claimsText, abstractText, figureCount, figures, labels, kind,
    fullText, specBody, claimItems
  };

  const issues = [];
  let seq = 0;
  RULES.forEach((r) => {
    let res = [];
    try { res = r.run(ctx) || []; } catch (e) { res = []; }
    res.forEach((it) => {
      issues.push({
        id: 'i' + (++seq),
        ruleId: r.id,
        rule: r.rule,
        level: it.level || r.level,
        detail: it.detail,
        context: it.context || null
      });
    });
  });

  const stat = {
    total: issues.length,
    error: issues.filter((i) => i.level === 'error').length,
    warn: issues.filter((i) => i.level === 'warn').length,
    info: issues.filter((i) => i.level === 'info').length
  };

  // 字数统计
  const stats = {
    specChars: (specText || '').replace(/\s/g, '').length,
    claimChars: (claimsText || '').replace(/\s/g, '').length,
    claimCount: claimItems.length,
    paraCount: (specText || '').split('\n').filter((s) => s.trim().length > 2).length,
    labelCount: labels.length,
    abstractChars: (abstractText || '').replace(/\s/g, '').length,
    figureCount: Number(figureCount) || 0
  };

  return { issues, stat, stats, pass: stat.error === 0 };
}

module.exports = { run, RULES, parseRefs };
