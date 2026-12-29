/* ============ 页面：说明书附图（手动添加 / 附图绘制）============ */
const PAGES = {};

PAGES.specfigs = function (root) {
  // 两个子模式：manual（手动添加附图）/ draw（附图绘制）
  const mode = S.figMode === 'draw' ? 'draw' : 'manual';

  root.innerHTML = `
  <div class="seg-bar" id="figSeg">
    <button class="seg ${mode === 'manual' ? 'on' : ''}" data-m="manual">手动添加附图</button>
    <button class="seg ${mode === 'draw' ? 'on' : ''}" data-m="draw">附图绘制</button>
    <span class="spacer"></span>
    <span class="chip ${S.figures.length ? 'green' : 'amber'}">已加入 ${S.figures.length} 张</span>
  </div>
  <div id="figModeBody"></div>`;

  $$('.seg', $('#figSeg', root)).forEach((b) => {
    b.onclick = () => {
      S.figMode = b.dataset.m;
      PAGES.specfigs(root);
    };
  });

  const body = $('#figModeBody', root);
  if (mode === 'manual') renderManual(body);
  else renderDraw(body);
};

/* ---------- 模式一：手动添加附图 ---------- */
function renderManual(root) {
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">附图清单<span class="hint">图上要有引线标号，例如 1、2、3；可导入图片或 CAD 图纸（DWG / DXF）</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="figSample">用内置样例</button>
      <button class="btn sm" id="figImport">导入图片 / CAD</button>
      <button class="btn sm" id="figDraw">去绘制</button>
    </div>
    <div class="fig-grid" id="figGrid"></div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">附图标记表<span class="hint">最关键的一项，名称要准确</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="lblSample">填充样例</button>
      <button class="btn sm" id="lblAI">从图中识别</button>
      <button class="btn sm" id="lblAdd">+ 添加</button>
    </div>
    <div class="label-table" id="labelTable"></div>
    <div class="field-hint">标号必须与图中引线数字一致。生成时会把「名称+编号」写进正文，编号错一位整篇都要改。</div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">生成附图说明<span class="hint">只出「图1为…；图2为…」这一段，写进说明书</span></span>
    </div>
    <div class="field">
      <label class="field-label">补充说明（可选）</label>
      <textarea class="ta" id="inpExtra" style="min-height:64px" placeholder="例如：强调导风罩的渐缩角度；某个部件是改进重点…"></textarea>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnGenFig"><span class="sp"></span><span>生成附图说明与具体实施方式</span></button>
    </div>
  </div>

  <div class="card" id="outCard" style="display:none">
    <div class="card-head">
      <span class="card-title">生成结果<span class="hint">可直接编辑，改完再采纳</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnCopyFig">复制</button>
      <button class="btn sm primary" id="btnAdoptFig">采纳到说明书</button>
    </div>
    <div class="two-pane">
      <div>
        <label class="field-label">附图说明</label>
        <textarea class="out-ta" id="outFigDesc" style="min-height:180px"></textarea>
      </div>
      <div>
        <label class="field-label">具体实施方式</label>
        <textarea class="out-ta" id="outEmbod" style="min-height:180px"></textarea>
      </div>
    </div>
  </div>`;

  /* 附图网格、标记表、生成、采纳的逻辑全部复用原来的实现 */
  bindManualFigLogic(root);

  /* 说明书里已经有这两章的话，进页面就把它们切出来填好。
   * 不然切走再切回来，这块卡片又变空白，用户以为生成的东西没了。 */
  if (S.specText) {
    const fd = splitSection(S.specText, '附图说明', ['具体实施方式']);
    const em = splitSection(S.specText, '具体实施方式', []);
    if (fd || em) {
      $('#outCard', root).style.display = '';
      if (fd) $('#outFigDesc', root).value = fd;
      if (em) $('#outEmbod', root).value = em;
    }
  }
}

/**
 * 从说明书全文里切出某一章节的正文。
 * @param {string} text 全文
 * @param {string} title 章节标题，如"附图说明"
 * @param {string[]} nextTitles 后面可能紧跟的其他章节标题，用于确定结束位置
 */
function splitSection(text, title, nextTitles) {
  const t = String(text || '');
  const i = t.indexOf(title);
  if (i < 0) return '';
  let body = t.slice(i + title.length);
  // 去掉紧随的冒号或换行
  body = body.replace(/^[：:\s]*\n?/, '');
  // 找最近的后续章节
  let end = body.length;
  for (const nt of nextTitles) {
    const j = body.indexOf(nt);
    if (j >= 0 && j < end) end = j;
  }
  return body.slice(0, end).trim();
}

/* ---------- 模式一的实际绑定逻辑（附图清单 / 标记表 / 生成 / 采纳）---------- */
function bindManualFigLogic(root) {
  /* ---- 附图网格 ---- */
  /* 有 SVG 但没 PNG 的（光栅化超时/失败），直接用内联 SVG 占位，不能显示成破图 */
  function thumbHtml(f) {
    if (f.dataUrl) return `<img class="fig-thumb" src="${esc(f.dataUrl)}" title="点击放大">`;
    if (f.svg) return `<div class="fig-thumb fig-thumb-svg">${f.svg}</div>`;
    return `<div class="fig-thumb fig-thumb-none">无法预览</div>`;
  }

  function renderFigs() {
    const g = $('#figGrid', root);
    const items = S.figures.map((f, i) => `
      <div class="fig-card" data-id="${f.id}">
        <div class="fig-thumb-wrap">
          ${thumbHtml(f)}
        </div>
        ${f.source && f.source !== 'image' ? `<span class="fig-badge">${esc(String(f.source).toUpperCase())}</span>` : ''}
        ${f.warnings && f.warnings.length ? `<span class="fig-warn" title="${esc(f.warnings.join(' '))}">!</span>` : ''}
        ${f.viewType ? `<span class="fig-viewtype">${esc(f.viewType)}</span>` : ''}
        <div class="fig-meta">
          <input class="fig-cap" value="${esc(f.caption || '图' + (i + 1))}" data-id="${f.id}">
          <button class="fig-del" data-id="${f.id}" title="移除">×</button>
        </div>
      </div>`).join('');
    g.innerHTML = items + `<div class="fig-add" id="figAddBox"><span class="plus">+</span><span style="font-size:11px">添加附图 / CAD</span></div>`;

    $$('.fig-thumb', g).forEach((img) => {
      img.onclick = async () => {
        const id = img.parentElement.dataset.id;
        const f = S.figures.find((x) => x.id === id);
        if (!f) return;
        let src = f.dataUrl;
        // 只有矢量原图的，点开时再试着光栅化一次
        if (!src && f.svg) src = await GEN.raster(f.svg, 3, 6000);
        if (!src) { toast('这张图只有矢量原图，无法放大预览', 'wn'); return; }
        openImage(src, f.caption || f.name, f.name);
      };
    });
    $$('.fig-cap', g).forEach((inp) => {
      inp.onchange = () => {
        const f = S.figures.find((x) => x.id === inp.dataset.id);
        if (f) f.caption = inp.value.trim();
      };
    });
    $$('.fig-del', g).forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        S.figures = S.figures.filter((x) => x.id !== b.dataset.id);
        renderFigs(); refreshMetrics();
      };
    });
    const add = $('#figAddBox', g);
    if (add) add.onclick = importImages;
  }

  async function importImages() {
    try {
      const r = unwrap(await window.api.docx.pickImage());
      if (r.canceled) return;

      const warns = [];
      let added = 0;
      for (const f of r.files) {
        if (f.failed) {
          warns.push(f.name + '：导入失败');
          if (f.warnings && f.warnings.length) logLine(f.warnings[0], 'er');
          continue;
        }

        if (f.kind === 'cad') {
          // CAD → SVG → PNG。SVG 保留下来，导出时可交给 Word 用矢量图
          let png = '';
          try {
            png = await FIG.svgToPng(f.svg, 2);
          } catch (e) {
            warns.push(f.name + '：图纸转图片失败（' + e.message + '）');
            logLine(f.name + ' 转图片失败：' + e.message, 'er');
            continue;
          }
          S.figures.push({
            id: uid(),
            name: f.name.replace(/\.(dwg|dxf)$/i, '') + '.png',
            dataUrl: png,
            svg: f.svg,
            source: f.ext,
            caption: '图' + (S.figures.length + 1),
            viewType: '',
            note: '',
            warnings: f.warnings || []
          });
          added++;
          logLine(`导入 ${f.name}（${f.ext.toUpperCase()}，${f.entityCount} 个图元）`, 'ok');
          (f.warnings || []).forEach((w) => warns.push(f.name + '：' + w));
          continue;
        }

        S.figures.push({
          id: uid(),
          name: f.name,
          dataUrl: f.dataUrl,
          source: 'image',
          caption: '图' + (S.figures.length + 1),
          viewType: '',
          note: '',
          warnings: []
        });
        added++;
      }

      renderFigs(); refreshMetrics();
      if (added) logLine(`导入 ${added} 张附图`, 'ok');

      // 块丢失等风险必须当面讲清楚，不许静默
      if (warns.length) {
        showImportWarnings(warns);
      }
    } catch (e) { toast('导入失败：' + e.message, 'er'); }
  }

  /* 导入警告弹窗：块丢失 / 插件图纸 / 格式不支持 —— 逐条列出，由用户决定是否保留 */
  function showImportWarnings(list) {
    const old = document.getElementById('impWarnMask');
    if (old) old.remove();
    const mask = document.createElement('div');
    mask.id = 'impWarnMask';
    mask.className = 'modal-mask on';
    mask.innerHTML = `
      <div class="modal" style="max-width:600px;padding:0">
        <div class="modal-bar" style="padding:12px 14px 10px;margin:0;border-bottom:1px solid var(--line)">
          <b style="font-size:13px">附图导入提示</b>
          <span class="spacer"></span>
        </div>
        <div style="padding:14px;max-height:52vh;overflow:auto">
          <p style="margin:0 0 10px;color:#b45309;font-weight:600;font-size:13px">
            以下情况需要你确认，图上可能有缺失：
          </p>
          <ul style="margin:0;padding-left:18px;line-height:1.75;font-size:13px;color:var(--text)">
            ${list.map((w) => `<li>${esc(w)}</li>`).join('')}
          </ul>
          <p style="margin:12px 0 0;font-size:12px;color:var(--text-3)">
            附图已导入。若确有缺失，回到原 CAD 把块炸开（EXPLODE）后另存为 DXF 再导入，可完整保留。
          </p>
        </div>
        <div style="padding:10px 14px 14px;text-align:right">
          <button class="btn" id="impWarnOk">我知道了</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.querySelector('#impWarnOk').onclick = close;
    mask.onclick = (e) => { if (e.target === mask) close(); };
  }

  $('#figImport', root).onclick = importImages;
  $('#figDraw', root).onclick = () => { S.figMode = 'draw'; PAGES.specfigs(root.parentElement); };

  $('#figSample', root).onclick = async () => {
    const labels = unwrap(await window.api.sample.load('labels')).labels;
    S.labels = labels;
    // 名称与类型在第 1 页，本页不再重复放输入框，直接写状态
    if (!S.title) S.title = '一种用于服务器机箱的通风散热型板卡承载件';
    if (!S.field) S.field = '服务器硬件结构设计';
    // 用矢量引擎生成4张样例附图
    const mk = (kind, cap, vt) => {
      const svg = FIG.draw(kind, { labels: Object.fromEntries(labels.map((l) => [l.no, l.no])) });
      return { id: uid(), name: cap + '.svg', svg, caption: cap, viewType: vt, isSvg: true };
    };
    const figs = [
      mk('main', '图1', '主视图'),
      mk('top', '图2', '俯视图'),
      mk('detail', '图3', '局部放大图'),
      mk('iso', '图4', '立体图')
    ];
    for (const f of figs) {
      f.dataUrl = await FIG.svgToPng(f.svg, 2);
    }
    S.figures = figs;
    renderFigs(); renderLabels(); refreshMetrics();
    toast('已载入样例：4 张附图 + 10 项标记', 'ok');
    logLine('载入内置样例', 'ok');
  };

  /* ---- 标记表 ---- */
  function renderLabels() {
    const t = $('#labelTable', root);
    const rows = S.labels.map((l, i) => {
      const pending = !l.name || l.name === '待确认';
      return `
      <div class="label-row${pending ? ' pending' : ''}" data-i="${i}">
        <input class="no" value="${esc(l.no)}" data-k="no" maxlength="3">
        <input value="${esc(l.name === '待确认' ? '' : l.name)}" data-k="name"
               placeholder="${pending ? '⚠ 请填写名称' : '部件名称'}">
        <div style="text-align:center"><span class="label-src ${l.src === 'ai' ? 'ai' : 'man'}">${l.src === 'ai' ? '识别' : '手填'}</span></div>
        <button class="del" title="删除">×</button>
      </div>`;
    }).join('');
    const pend = S.labels.filter((l) => !l.name || l.name === '待确认').length;
    t.innerHTML = `<div class="label-row head"><div>标号</div><div>部件名称</div><div style="text-align:center">来源</div><div></div></div>` + rows
      + (S.labels.length ? '' : '<div style="padding:14px;text-align:center;color:var(--text-3);font-size:12px">还没有标记。点"填充样例"或"从图中识别"</div>')
      + (pend ? `<div class="label-warn">还有 <b>${pend}</b> 个标号缺名称。图中未标注文字的标号需要你手动补全——模型看不清名称时不会瞎猜。</div>` : '');

    $$('.label-row[data-i]', t).forEach((row) => {
      const i = +row.dataset.i;
      $$('input', row).forEach((inp) => {
        inp.onchange = () => {
          S.labels[i][inp.dataset.k] = inp.value.trim();
          if (inp.dataset.k === 'no') renderLabels();
          else if (inp.dataset.k === 'name') { renderLabels(); }
          refreshMetrics();
        };
      });
      row.querySelector('.del').onclick = () => {
        S.labels.splice(i, 1);
        renderLabels(); refreshMetrics();
      };
    });
  }

  $('#lblAdd', root).onclick = () => {
    const next = S.labels.length ? Math.max(...S.labels.map((l) => parseInt(l.no) || 0)) + 1 : 1;
    S.labels.push({ no: String(next), name: '', src: 'man' });
    renderLabels(); refreshMetrics();
  };

  $('#lblSample', root).onclick = async () => {
    S.labels = unwrap(await window.api.sample.load('labels')).labels;
    renderLabels(); refreshMetrics();
    toast('已填充 10 项样例标记', 'ok');
  };

  $('#lblAI', root).onclick = async () => {
    if (!S.figures.length) { toast('请先导入附图', 'er'); return; }
    if (!S.visionModel) { toast('未检测到视觉模型。请在 LMStudio 中加载 qwen3-vl 类模型', 'er', 5000); return; }
    const btn = $('#lblAI', root);
    btn.disabled = true;
    btn.textContent = '识别中…';
    setBusy(true);
    try {
      const all = [];
      for (let i = 0; i < S.figures.length; i++) {
        const f = S.figures[i];
        setStatus(`识别第 ${i + 1}/${S.figures.length} 张…`, 'wait');
        const r = unwrap(await window.api.patent.recognizeFigure({
          image: f.dataUrl,
          title: S.title,
          knownLabels: S.labels,
          model: S.visionModel
        }));
        if (r && r.result) {
          if (r.result.viewType) f.viewType = r.result.viewType;
          (r.result.labels || []).forEach((l) => {
            const no = String(l.no).replace(/\D/g, '');
            if (!no) return;
            const ex = all.find((x) => x.no === no);
            const nm = (l.name || '').trim();
            const unknown = !nm || nm === '待确认';
            if (ex) {
              if (ex.name === nm) ex.votes = (ex.votes || 1) + 1;
              // 任一图读到了真名称，就覆盖"待确认"
              if (unknown === false && (!ex.name || ex.name === '待确认')) {
                ex.name = nm; ex.src = 'ai';
              }
            } else {
              all.push({
                no,
                name: unknown ? '待确认' : nm,
                src: unknown ? 'man' : 'ai',
                votes: 1,
                confidence: l.confidence
              });
            }
          });
        }
        logLine(`图${i + 1}: ${r && r.result ? (r.result.labels || []).length : 0} 个标号`, 'ok');
      }
      // 合并去重，保留已有手填的
      const exist = new Map(S.labels.map((l) => [l.no, l]));
      all.sort((a, b) => parseInt(a.no) - parseInt(b.no)).forEach((a) => {
        if (exist.has(a.no)) {
          const cur = exist.get(a.no);
          if ((!cur.name || cur.name === '待确认') && a.name && a.name !== '待确认') {
            cur.name = a.name; cur.src = a.src;
          }
        } else {
          S.labels.push({ no: a.no, name: a.name, src: a.src });
        }
      });
      S.labels.sort((a, b) => parseInt(a.no) - parseInt(b.no));
      renderLabels(); renderFigs(); refreshMetrics();

      const pend = S.labels.filter((l) => !l.name || l.name === '待确认').length;
      if (pend) {
        toast(`读到 ${all.length} 个标号，其中 ${pend} 个图中没有文字名称，请手动补全后再生成`, 'wn', 7000);
        logLine(`识别完成：${all.length} 个标号，${pend} 个待补名称`, 'wn');
      } else {
        toast(`识别到 ${all.length} 个标号，名称已全部匹配`, 'ok', 4500);
        logLine(`识别完成：${all.length} 个标号全部匹配`, 'ok');
      }
      setStatus('识别完成', 'ok');
    } catch (e) {
      toast('识别失败：' + e.message, 'er', 6000);
      logLine('识别失败: ' + e.message, 'er');
      setStatus('失败', 'er');
    } finally {
      btn.disabled = false; btn.textContent = '从图中识别';
      S.busy = false;
    }
  };

  /* ---- 生成 ---- */
  /* 名称 / 保护类型 / 技术领域在第 1 页统一维护，本页只消费 S 里的值 */
  bindGenBtn($('#btnGenFig', root), async () => {
    if (!S.title) throw new Error('还没有专利名称。请先到「1. 专利名称」填一个，或直接点上方「一键生成全文」');
    if (!S.labels.length) throw new Error('请先填写附图标记表');
    if (!S.figures.length) throw new Error('请先添加附图');
    const pend = S.labels.filter((l) => !l.name || l.name === '待确认');
    if (pend.length) {
      throw new Error(`还有 ${pend.length} 个标号没有名称（${pend.map((l) => l.no).join('、')}）。名称写错会污染整篇说明书，请先补全`);
    }
    logLine('开始生成附图说明与具体实施方式…');

    const discText = String(S.disclosure || '').trim();
    const discChars = countChars(discText);
    if (discChars) logLine(`已结合交底书（${discChars} 字）撰写，结构描述以其为准`, 'ok');
    else logLine('未填交底书：实施方式将依据标记表与附图推断', 'wn');

    let r;
    if (hasModel()) {
      r = unwrap(await window.api.patent.fromFigures({
        title: S.title,
        field: S.field,
        kind: S.kind,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        labels: S.labels,
        extra: $('#inpExtra', root).value.trim(),
        disclosure: discText,
        model: S.chatModel,
        temperature: S.opts.temperature
      }));
    } else {
      r = await offlineRun('figures', {
        title: S.title,
        field: S.field,
        kind: S.kind,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        labels: S.labels,
        extra: $('#inpExtra', root).value.trim(),
        disclosure: discText
      });
      r.split = r.split || { figureDesc: '', embodiment: r.text };
    }

    const card = $('#outCard', root);
    card.style.display = '';
    $('#outFigDesc', root).value = r.split.figureDesc || '';
    $('#outEmbod', root).value = r.split.embodiment || r.text;
    /* 顺手把这两段合并进说明书并落盘。
     * 这一页的产出本来就是说明书的两个章节，以前要用户再点一次「采纳到说明书」，
     * 中途切页就白生成了。 */
    mergeIntoSpec();
    autoSave();
    if (r.usage) logLine(`tokens: 输入 ${r.usage.prompt_tokens} / 输出 ${r.usage.completion_tokens}`);
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  /* 把「附图说明 + 具体实施方式」粘回说明书，替换已有的同名章节 */
  function mergeIntoSpec() {
    const fd = $('#outFigDesc', root).value.trim();
    const em = $('#outEmbod', root).value.trim();
    if (!fd && !em) return;
    let base = S.specText || '';
    if (fd) {
      if (!/附图说明/.test(base)) base = base ? base + '\n\n附图说明\n' + fd : '附图说明\n' + fd;
      else base = base.replace(/附图说明[\s\S]*?(?=具体实施方式|$)/, '附图说明\n' + fd + '\n\n');
    }
    if (em) {
      if (!/具体实施方式/.test(base)) base = base + '\n\n具体实施方式\n' + em;
      else base = base.replace(/具体实施方式[\s\S]*$/, '具体实施方式\n' + em);
    }
    S.specText = base;
    S.stepDone.figures = true;
    refreshMetrics();
  }

  $('#btnCopyFig', root).onclick = () => {
    const t = `附图说明\n${$('#outFigDesc', root).value}\n\n具体实施方式\n${$('#outEmbod', root).value}`;
    navigator.clipboard.writeText(t);
    toast('已复制', 'ok');
  };

  $('#btnAdoptFig', root).onclick = () => {
    mergeIntoSpec();
    autoSave();
    toast('已写入说明书', 'ok');
    logLine('附图内容已采纳进说明书', 'ok');
  };

  renderFigs();
  renderLabels();
};

/* ============ 页面：交底书 → 说明书 ============ */
PAGES.disclosure = function (root) {
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">技术交底书</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnLoadSample">载入样例</button>
      <button class="btn sm" id="btnImportDoc">导入 Word/txt</button>
      <button class="btn sm" id="btnPaste">清空</button>    </div>
    <textarea class="ta" id="taDisclosure" style="min-height:300px;font-size:13px;line-height:1.8" placeholder="把交底书原文贴到这里，或者点右上角导入 docx。&#10;&#10;交底书写得越具体，改出来的说明书越不像模板套话。至少要有：现有技术、存在的问题、你的方案、有益效果。">${esc(S.disclosure)}</textarea>
    <div class="out-stats"><span>字数 <b id="dwCount">0</b></span><span>段落 <b id="dwPara">0</b></span></div>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-title">改写设置</span></div>
    <div class="row">
      <div class="field">
        <label class="field-label">专利名称</label>
        <input class="inp" id="dTitle" value="${esc(S.title)}" placeholder="一种……">
      </div>
      <div class="field">
        <label class="field-label">保护类型</label>
        <select class="sel" id="dKind">
          <option value="utility"${S.kind === 'utility' ? ' selected' : ''}>实用新型</option>
          <option value="invention"${S.kind === 'invention' ? ' selected' : ''}>发明专利</option>
        </select>
      </div>
    </div>
    <div class="field">
      <label class="field-label">参考模板（可选）<span style="font-weight:400;color:var(--text-3);font-size:11px">只学行文节奏，不抄内容</span></label>
      <select class="sel" id="dTpl">
        <option value="">不使用模板</option>
        ${S.templates.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}
      </select>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnGenDisc"><span class="sp"></span><span>改写为规范说明书</span></button>
      <span class="spacer"></span>
      <button class="btn" id="btnDiscDownstream" title="以交底书为依据，把摘要/权利要求/说明书/附图一次生成">一键生成下游四项</button>
      <button class="btn" id="btnPolishDisc" title="降低 AI 味">润色降 AI 味</button>
    </div>
  </div>

  <div class="card" id="discParseCard" style="display:none;padding:0;overflow:hidden">
    <div class="card-head" style="padding:11px 14px">
      <span class="card-title">交底书解析<span class="hint">读到了什么、缺什么</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnDiscParse">重新解析</button>
    </div>
    <div id="discParseBody" style="padding:0 14px 14px"></div>
  </div>

  <div class="card" id="discOut" style="display:none">
    <div class="card-head">
      <span class="card-title">生成结果</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnCopyDisc">复制</button>
      <button class="btn sm primary" id="btnAdoptDisc">采纳到说明书</button>
    </div>
    <textarea class="out-ta" id="taDiscOut" style="min-height:400px"></textarea>
  </div>`;

  const ta = $('#taDisclosure', root);
  function upd() {
    $('#dwCount', root).textContent = countChars(ta.value);
    $('#dwPara', root).textContent = ta.value.split(/\n+/).filter((s) => s.trim()).length;
    S.disclosure = ta.value;
    GEN.invalidate();
    autoSave();
  }
  ta.oninput = upd;
  upd();

  $('#btnLoadSample', root).onclick = async () => {
    const r = unwrap(await window.api.sample.load('disclosure'));
    ta.value = r.text;
    upd();
    if (!S.title) { S.title = '一种用于服务器机箱的通风散热型板卡承载件'; $('#dTitle', root).value = S.title; }
    toast('已载入样例交底书（约 ' + countChars(r.text) + ' 字）', 'ok');
    logLine('载入样例交底书', 'ok');
  };

  /* 清空不是小事：交底书是用户一个字一个字敲进去的，误点就没了 */
  $('#btnPaste', root).onclick = () => {
    if (String(ta.value).trim() && !confirm('确定清空交底书？\n\n清空后这段文字就没了，下游已生成的内容不会自动回退。')) return;
    ta.value = '';
    upd();
    $('#discParseCard', root).style.display = 'none';
    toast('交底书已清空', 'ok');
  };

  $('#btnImportDoc', root).onclick = async () => {
    try {
      const r = unwrap(await window.api.docx.pickDoc());
      if (r.canceled) return;
      ta.value = r.text;
      upd();
      // 从文件名猜名称
      if (!S.title) {
        const nm = r.name
          .replace(/\.(docx|txt|md)$/i, '')
          .replace(/交底书|技术交底|专利/g, '')
          .replace(/^[\s\-_—、.．]+|[\s\-_—、.．]+$/g, '')
          .trim();
        if (nm.length > 2) { S.title = nm; $('#dTitle', root).value = nm; }
      }
      toast('已导入 ' + r.name + '（' + countChars(r.text) + ' 字）', 'ok');
      logLine('导入交底书: ' + r.name, 'ok');
      // 顺手解析一次，让用户马上看到读到了哪几类信息
      parseDisc();
    } catch (e) { toast('导入失败：' + e.message, 'er'); }
  };

  /* 交底书解析：读到什么、缺什么、里面有哪些编号 —— 摆在明面上，别让用户猜 */
  async function parseDisc() {
    const txt = ta.value.trim();
    if (countChars(txt) < 40) { $('#discParseCard', root).style.display = 'none'; return; }
    try {
      const p = unwrap(await window.api.offline.parseDisclosure({ text: txt }));
      const body = $('#discParseBody', root);
      const buckets = p.buckets.filter((b) => b.count > 0)
        .map((b) => `<span class="dp-ok">${esc(b.label)} ${b.count}</span>`).join('');
      const zeros = p.buckets.filter((b) => b.count === 0)
        .map((b) => `<span class="dp-no">${esc(b.label)} 0</span>`).join('');
      const idx = p.labelsFound.length
        ? `<div class="dp-row"><b>文中编号</b>${p.labelsFound.slice(0, 16).map((x) => `<span class="dp-idx">${esc(x.no)} ${esc(x.name)}</span>`).join('')}${p.labelsFound.length > 16 ? ' …' : ''}</div>`
        : '';
      body.innerHTML = `
        <div class="dp-row" style="padding-top:4px"><b>概况</b><span class="dp-meta">${p.chars} 字 · ${p.paragraphs} 段${p.field ? ' · ' + esc(p.field) : ''}</span></div>
        <div class="dp-row"><b>读到</b>${buckets || '<span class="dp-no">无</span>'}${zeros}</div>
        ${idx}
        <div class="dp-tip${p.missing.length ? ' warn' : ''}">${esc(p.tip)}</div>
        ${p.labelsFound.length ? `<div class="dp-act"><button class="btn sm" id="dpUseIdx">把文中编号补进附图标记表</button></div>` : ''}`;
      $('#discParseCard', root).style.display = '';

      const useBtn = body.querySelector('#dpUseIdx');
      if (useBtn) {
        useBtn.onclick = () => {
          let add = 0;
          const exist = new Set(S.labels.map((l) => String(l.no)));
          p.labelsFound.forEach((x) => {
            if (exist.has(x.no)) {
              const cur = S.labels.find((l) => String(l.no) === x.no);
              if (cur && (!cur.name || cur.name === '待确认')) { cur.name = x.name; add++; }
            } else {
              S.labels.push({ no: x.no, name: x.name, src: 'man' });
              exist.add(x.no);
              add++;
            }
          });
          if (add) {
            S.labels.sort((a, b) => parseInt(a.no) - parseInt(b.no));
            GEN.invalidate();
            refreshMetrics();
            toast(`已从交底书补入 ${add} 项标记，请核对名称是否与图中一致`, 'ok', 6000);
            logLine(`从交底书补入 ${add} 项附图标记`, 'ok');
          } else {
            toast('标记表已有这些编号，未做改动', '', 4000);
          }
        };
      }
    } catch (e) {
      // 解析失败不影响主流程
      $('#discParseCard', root).style.display = 'none';
    }
  }

  $('#btnDiscParse', root).onclick = () => parseDisc();
  ta.onblur = () => { if (countChars(ta.value) > 40) parseDisc(); };

  ['#dTitle', '#dKind'].forEach((s) => {
    $(s, root).onchange = () => {
      if (s === '#dTitle') S.title = $('#dTitle', root).value.trim();
      else S.kind = $('#dKind', root).value;
      refreshMetrics();
    };
  });

  bindGenBtn($('#btnGenDisc', root), async () => {
    S.disclosure = ta.value;
    S.title = $('#dTitle', root).value.trim();
    if (!S.disclosure || countChars(S.disclosure) < 60) throw new Error('交底书内容太短');
    if (!S.title) throw new Error('请填写专利名称');

    /* 这会覆盖已有说明书。写之前先问一声 —— 用户辛苦改过的正文
     * 不能因为点错一个按钮就没了。 */
    if (S.specText && countChars(S.specText) > 200) {
      const ok = confirm('当前已有说明书正文（约 ' + countChars(S.specText) + ' 字）。\n'
        + '按交底书重新生成会覆盖它，且无法撤回。\n\n继续吗？');
      if (!ok) return;
    }

    const tplId = $('#dTpl', root).value;
    const tpl = S.templates.find((t) => t.id === tplId);

    logLine('开始改写交底书…');
    let r;
    if (hasModel()) {
      logLine('使用本地模型改写…（长文本需要 1-3 分钟）');
      r = unwrap(await window.api.patent.fromDisclosure({
        title: S.title,
        disclosure: S.disclosure,
        labels: S.labels,
        style: S.kind,
        templateSample: tpl ? (tpl.samples || []).map((s) => s.text).join('\n\n') : '',
        model: S.chatModel,
        temperature: S.opts.temperature
      }));
    } else {
      // 没有模型：走规则引擎，用交底书原文做底，按五段结构重组
      const o = await offlineRun('write', {
        title: S.title,
        disclosure: S.disclosure,
        labels: S.labels,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        kind: S.kind,
        claimsCount: 8
      });
      r = { text: o.specText, postprocess: o.postprocess };
    }

    $('#discOut', root).style.display = '';
    $('#taDiscOut', root).value = r.text;
    /* 生成即写入说明书 —— 这一页的产出就是说明书正文，
     * 以前要用户再点「采纳为说明书正文」，中途切页就前功尽弃。 */
    S.specText = String(r.text || '').trim();
    S.stepDone.disclosure = true;
    refreshMetrics();
    autoSave();
    showPostprocess(r.postprocess);
    if (r.usage) logLine(`tokens: 输入 ${r.usage.prompt_tokens} / 输出 ${r.usage.completion_tokens}`);
    $('#discOut', root).scrollIntoView({ behavior: 'smooth' });
  });

  bindGenBtn($('#btnPolishDisc', root), async () => {
    const src = $('#taDiscOut', root).value.trim() || ta.value.trim();
    if (countChars(src) < 100) throw new Error('没有可润色的文本，先生成一次');
    if (!hasModel()) {
      toast('润色依赖语言模型。当前未连接模型，文本未改动。', 'wn', 6000);
      throw new Error('润色需要本地文本模型');
    }
    const r = unwrap(await window.api.patent.polish({
      text: src, mode: 'deai', model: S.chatModel, temperature: 0.45
    }));
    $('#discOut', root).style.display = '';
    $('#taDiscOut', root).value = r.text;
    S.specText = String(r.text || '').trim();
    autoSave();
    toast(`已润色（分 ${r.chunkCount} 段处理）`, 'ok');
  });

  $('#btnCopyDisc', root).onclick = () => {
    navigator.clipboard.writeText($('#taDiscOut', root).value);
    toast('已复制', 'ok');
  };

  /* 手改也留住 */
  const taDiscOut = $('#taDiscOut', root);
  taDiscOut.oninput = () => { S.specText = taDiscOut.value.trim(); autoSave(); };
  taDiscOut.onchange = () => { S.specText = taDiscOut.value.trim(); refreshMetrics(); autoSave(); };

  $('#btnAdoptDisc', root).onclick = () => {
    S.specText = $('#taDiscOut', root).value.trim();
    S.stepDone.disclosure = true;
    GEN.invalidate();
    refreshMetrics();
    autoSave();
    toast('已采纳为说明书正文', 'ok');
  };

  /* 交底书在手，向下游一次长出四项 */
  bindGenBtn($('#btnDiscDownstream', root), async () => {
    S.disclosure = ta.value.trim();
    S.title = $('#dTitle', root).value.trim();
    if (!S.disclosure || countChars(S.disclosure) < 60) throw new Error('交底书内容太短，至少要有现有技术、存在的问题、你的方案');
    if (!S.title) throw new Error('请填写专利名称');
    GEN.invalidate();
    const log = await GEN.all({ force: false });
    const ok = log.filter((x) => x.ok);
    if (ok.length) toast(`已依据交底书生成 ${ok.map((x) => x.name).join('、')}`, 'ok', 7000);
  });
};

/* ============ 页面：说明书摘要 ============ */
PAGES.abstract = function (root) {
  const m = GEN.mat();
  const src = GEN.sourceFor('abstract');
  const opts = [
    { k: 'auto', label: '自动挑选（推荐）' },
    { k: 'spec', label: '说明书' },
    { k: 'disclosure', label: '交底书' },
    { k: 'claims', label: '权利要求书' },
    { k: 'title', label: '只有名称' }
  ].map((x) => {
    const has = { spec: !!m.spec, disclosure: !!m.disclosure, claims: !!m.claims, title: !!m.title }[x.k];
    const dis = x.k !== 'auto' && !has ? ' disabled' : '';
    const cur = (S.genSrc && S.genSrc.abstract === x.k) || (!S.genSrc && x.k === 'auto') ? ' selected' : '';
    return `<option value="${x.k}"${cur}${dis}>${x.label}${x.k !== 'auto' && !has ? '（暂无）' : ''}</option>`;
  }).join('');

  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">说明书摘要<span class="hint">三百字以内，一段话，讲清技术方案与效果</span></span>
      <span class="card-head-spacer"></span>
      <span class="chip ${m.abstract ? 'green' : 'amber'}">${m.abstract ? countChars(m.abstract) + ' 字' : '还没有'}</span>
    </div>

    <div class="field">
      <label class="field-label">撰写依据</label>
      <select class="sel" id="absSrc">${opts}</select>
      <div class="field-hint">${src
      ? `现在会依据「${esc(src.label)}」来写${src.kind === 'spec' ? '，这是最准的来源' : ''}`
      : '还没有任何素材。先填名称，或导入交底书 / 说明书'}</div>
    </div>

    <div class="btn-row">
      <button class="btn-generate" id="btnGenAbs"><span class="sp"></span><span>${m.abstract ? '重新生成摘要' : '生成摘要'}</span></button>
      <span class="spacer"></span>
      <button class="btn" id="btnAbsFromTemplate" title="按国知局格式从说明书规则提取，不走模型">规则提取</button>
    </div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">摘要正文<span class="hint">可直接修改，改完自动保存</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnAbsCopy">复制</button>
      <button class="btn sm" id="btnAbsToClaims" title="以摘要为依据生成权利要求书">→ 去写权利要求</button>
    </div>
    <textarea class="out-ta" id="taAbs" style="min-height:260px" placeholder="点上面按钮生成，或在这里直接写。摘要要点：所属技术领域、要解决的技术问题、主要技术方案特征、主要用途。">${esc(S.abstractText)}</textarea>
    <div class="out-stats">
      <span>字数 <b id="absCount">${countChars(S.abstractText)}</b> / 300</span>
      <span style="color:var(--text-3)">超过 300 字会被要求补正</span>
    </div>
  </div>`;

  const ta = $('#taAbs', root);
  const upd = () => {
    S.abstractText = ta.value;
    $('#absCount', root).textContent = countChars(ta.value);
    autoSave();
  };
  ta.oninput = upd;
  ta.onchange = () => { upd(); refreshMetrics(); };

  $('#absSrc', root).onchange = () => {
    S.genSrc = S.genSrc || {};
    S.genSrc.abstract = $('#absSrc', root).value;
  };

  bindGenBtn($('#btnGenAbs', root), async () => {
    const pick = $('#absSrc', root).value;
    const force = !!GEN.mat().abstract;
    const r = await GEN.abstract({ force, src: pick === 'auto' ? null : GEN.sourceFor('abstract', pick) });
    if (r.skipped) { toast(r.reason, ''); return; }
    ta.value = r.text;
    upd(); refreshMetrics();
    toast(`摘要已生成（依据${r.from}）`, 'ok');
  });

  bindGenBtn($('#btnAbsFromTemplate', root), async () => {
    const src = GEN.sourceFor('abstract');
    if (!src) throw new Error('没有素材可用');
    const off = await GEN.offline();
    ta.value = off.abstractText;
    S.abstractText = ta.value;
    upd(); refreshMetrics();
    toast('已按规则从素材提取摘要骨架，建议再改一遍措辞', 'ok');
  });

  $('#btnAbsCopy', root).onclick = () => {
    navigator.clipboard.writeText(ta.value);
    toast('已复制', 'ok');
  };

  $('#btnAbsToClaims', root).onclick = () => {
    upd();
    go('claims');
  };
};

/* ============ 页面：说明书 ============ */
PAGES.spec = function (root) {
  const m = GEN.mat();
  const parts = GEN.specParts(m.spec);
  const missing = parts.filter((p) => !p.has);
  const src = GEN.sourceFor('spec');

  const srcOpts = [
    { k: 'auto', label: '自动挑选（推荐）' },
    { k: 'disclosure', label: '交底书' },
    { k: 'title', label: '只有名称' }
  ].map((x) => {
    const has = { disclosure: !!m.disclosure, title: !!m.title }[x.k];
    const dis = x.k !== 'auto' && !has ? ' disabled' : '';
    return `<option value="${x.k}"${dis}>${x.label}${x.k !== 'auto' && !has ? '（暂无）' : ''}</option>`;
  }).join('');

  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">说明书<span class="hint">技术领域 / 背景技术 / 发明内容 / 附图说明 / 具体实施方式</span></span>
      <span class="card-head-spacer"></span>
      <span class="chip ${m.spec ? (missing.length ? 'amber' : 'green') : 'amber'}">${
        m.spec ? (missing.length ? '缺 ' + missing.length + ' 段' : '五段齐全') : '还没有'}</span>
    </div>

    <div class="sec-chips" id="specChips">
      ${parts.map((p) => `<span class="sec-chip ${p.has ? 'on' : ''}"><span class="sec-dot"></span>${p.label}</span>`).join('')}
    </div>

    <div class="field">
      <label class="field-label">撰写依据</label>
      <select class="sel" id="specSrc">${srcOpts}</select>
      <div class="field-hint">${src
      ? `现在会依据「${esc(src.label)}」来写${src.kind === 'disclosure' ? '，交底书里的结构描述会被优先采用' : '，内容会偏通用，建议补一份交底书'}`
      : '还没有任何素材。至少需要交底书或专利名称'}</div>
    </div>

    <div class="btn-row">
      <button class="btn-generate" id="btnGenSpec"><span class="sp"></span><span>${m.spec ? '重新生成说明书' : '生成说明书'}</span></button>
      <span class="spacer"></span>
      <button class="btn" id="btnSpecFixSec" title="只补缺失的段落，不动已有内容">补齐缺段</button>
      <button class="btn" id="btnSpecPolish" title="降低 AI 味">润色降 AI 味</button>
    </div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">正文<span class="hint">可直接修改，改完自动保存</span></span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnSpecCopy">复制</button>
      <button class="btn sm" id="btnSpecToCheck" title="带全文去文稿检查">→ 去检查</button>
    </div>
    <textarea class="out-ta" id="taSpec" style="min-height:520px;font-family:var(--serif);line-height:1.9">${esc(S.specText)}</textarea>
    <div class="out-stats">
      <span>字数 <b id="specCount">${countChars(S.specText)}</b></span>
      <span>段落 <b id="specPara">${S.specText.split(/\n+/).filter((s) => s.trim()).length}</b></span>
    </div>
  </div>`;

  const ta = $('#taSpec', root);
  const upd = () => {
    S.specText = ta.value;
    $('#specCount', root).textContent = countChars(ta.value);
    $('#specPara', root).textContent = ta.value.split(/\n+/).filter((s) => s.trim()).length;
    // 段落指示灯跟着实时变
    const ps = GEN.specParts(ta.value);
    $$('.sec-chip', $('#specChips', root)).forEach((el, i) => {
      el.classList.toggle('on', ps[i].has);
    });
    autoSave();
  };
  ta.oninput = upd;
  ta.onchange = () => { upd(); refreshMetrics(); };

  $('#specSrc', root).onchange = () => {
    S.genSrc = S.genSrc || {};
    S.genSrc.spec = $('#specSrc', root).value;
  };

  bindGenBtn($('#btnGenSpec', root), async () => {
    const pick = $('#specSrc', root).value;
    const force = !!GEN.mat().spec;
    const r = await GEN.spec({ force, src: pick === 'auto' ? null : GEN.sourceFor('spec', pick) });
    if (r.skipped) { toast(r.reason, ''); return; }
    ta.value = r.text;
    upd(); refreshMetrics();
    toast(`说明书已生成（${r.chars} 字，依据${r.from}）`, 'ok');
  });

  /* 补齐缺段：把现有说明书当素材，只补空的那几段 */
  bindGenBtn($('#btnSpecFixSec', root), async () => {
    const cur = ta.value;
    const ps = GEN.specParts(cur);
    const miss = ps.filter((p) => !p.has);
    if (!miss.length) { toast('五段都齐了，不需要补', 'ok'); return; }

    // 用当前说明书当素材重新生成，再把缺的段落贴回去
    GEN._offlineCache = null;
    const off = await GEN.offline();
    let out = cur;
    miss.forEach((p) => {
      const re = new RegExp(p.label + '\\s*\\n([\\s\\S]*?)(?=\\n*(?:' +
        GEN.SPEC_PARTS.map((x) => x.label).join('|') + ')\\s*\\n|$)');
      const m2 = off.specText.match(re);
      if (m2 && m2[1]) {
        out = out ? out + '\n\n' + p.label + '\n' + m2[1].trim() : p.label + '\n' + m2[1].trim();
      }
    });
    ta.value = out;
    upd(); refreshMetrics();
    toast(`已补 ${miss.length} 段（${miss.map((x) => x.label).join('、')}），请核对内容是否贴合`, 'wn', 7000);
  });

  bindGenBtn($('#btnSpecPolish', root), async () => {
    const src2 = ta.value.trim();
    if (countChars(src2) < 100) throw new Error('正文太短，先写或先生成');
    if (!hasModel()) {
      toast('润色依赖语言模型。当前未连接模型，文本未改动。', 'wn', 6000);
      throw new Error('润色需要本地文本模型');
    }
    const r = unwrap(await window.api.patent.polish({
      text: src2, mode: 'deai', model: S.chatModel, temperature: 0.45
    }));
    ta.value = r.text;
    upd(); refreshMetrics();
    toast(`已润色（分 ${r.chunkCount} 段处理）`, 'ok');
  });

  $('#btnSpecCopy', root).onclick = () => {
    navigator.clipboard.writeText(ta.value);
    toast('已复制', 'ok');
  };

  $('#btnSpecToCheck', root).onclick = () => { upd(); go('check'); };
};

/* ============ 页面：权利要求书 ============ */
PAGES.claims = function (root) {
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">依据说明书生成权利要求</span>
      <span class="card-head-spacer"></span>
      <span class="chip ${S.specText ? 'green' : 'amber'}">${S.specText ? '说明书 ' + countChars(S.specText) + ' 字' : '尚无说明书'}</span>
    </div>
    <div class="row">
      <div class="field">
        <label class="field-label">权利要求项数</label>
        <input class="inp" type="number" id="cCount" value="8" min="2" max="20">
      </div>
      <div class="field">
        <label class="field-label">专利名称</label>
        <input class="inp" id="cTitle" value="${esc(S.title)}">
      </div>
    </div>
    <div class="field">
      <label class="field-label">技术方案来源</label>
      <select class="sel" id="cSource">
        <option value="spec"${S.specText ? '' : ' disabled'}>当前说明书${S.specText ? '（推荐）' : '（暂无）'}</option>
        <option value="disclosure"${S.disclosure ? '' : ' disabled'}>技术交底书${S.disclosure ? '' : '（暂无）'}</option>
        <option value="abstract"${S.abstractText ? '' : ' disabled'}>说明书摘要${S.abstractText ? '' : '（暂无）'}</option>
        <option value="manual">手动粘贴</option>
      </select>
    </div>
    <div class="field" id="cManualBox" style="display:none">
      <textarea class="ta mono" id="cManual" style="min-height:140px" placeholder="粘贴技术方案…"></textarea>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnGenClaim"><span class="sp"></span><span>生成权利要求书</span></button>
      <button class="btn" id="btnClaimFromScratch" title="没有说明书，凭空生成一套">无说明书直接生成</button>
    </div>
  </div>

  <div class="card" id="claimOut" style="display:none">
    <div class="card-head">
      <span class="card-title">权利要求书</span>
      <span class="card-head-spacer"></span>
      <span class="chip" id="claimCnt">0 项</span>
      <button class="btn sm" id="btnCopyClaim">复制</button>
      <button class="btn sm primary" id="btnAdoptClaim">采纳</button>
    </div>
    <textarea class="out-ta" id="taClaimOut" style="min-height:380px"></textarea>
    <div id="claimWarn" style="margin-top:8px"></div>
  </div>`;

  const $claimOut = $('#claimOut', root);
  const $taClaimOut = $('#taClaimOut', root);
  const claimCnt = countClaims(S.claimsText || '');

  /* 已有内容就直接展开，不要等用户再点一次生成。
   * 这是"切页丢内容"的另一半原因：数据其实还在 S 里，
   * 但卡片默认 display:none，切回来看着就是空的。 */
  if (S.claimsText) {
    $claimOut.style.display = '';
    $taClaimOut.value = S.claimsText;
    $('#claimCnt', root).textContent = claimCnt + ' 项';
  }

  $('#cSource', root).onchange = () => {
    $('#cManualBox', root).style.display = $('#cSource', root).value === 'manual' ? '' : 'none';
  };

  async function gen(fromScratch = false) {
    S.title = $('#cTitle', root).value.trim();
    const count = parseInt($('#cCount', root).value) || 8;
    let spec = '', disc = '';
    const src = $('#cSource', root).value;
    if (!fromScratch) {
      if (src === 'spec') spec = S.specText;
      else if (src === 'disclosure') disc = S.disclosure;
      else if (src === 'abstract') spec = S.abstractText;
      else spec = $('#cManual', root).value;
      if (!spec && !disc) throw new Error('没有可用的技术方案，请先写说明书或交换底书，或点"无说明书直接生成"');
    }

    logLine('开始生成权利要求书…');
    let r;
    if (hasModel()) {
      r = unwrap(await window.api.patent.claims({
        title: S.title || '一种结构件',
        specText: spec,
        disclosure: disc,
        count,
        kind: S.kind,
        model: S.chatModel,
        labels: S.labels,
        temperature: S.opts.temperature * 0.9
      }));
    } else {
      // 离线：从标记表按独权+梯度从属的规则构造
      const o = await offlineRun('write', {
        title: S.title || '一种结构件',
        disclosure: disc || spec,
        labels: S.labels,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        kind: S.kind,
        claimsCount: count
      });
      const text = o.claimsText;
      const items = text.split(/\n/).filter((s) => /^\s*\d+[.．、]/.test(s)).map((s) => {
        const m = s.match(/^\s*(\d+)[.．、]\s*(.*)$/);
        return { no: parseInt(m[1], 10), type: m[1] === '1' ? '独立' : '从属', text: m[2] };
      });
      r = { text, items, problems: [] };
      if (!S.labels.length) r.problems = ['离线模式建议先填附图标记表，否则权利要求只能用通用表述'];
    }

    $claimOut.style.display = '';
    $taClaimOut.value = r.text;
    /* 生成即保存。早期版本只写进界面、要用户再点「采纳」才落地，
     * 用户切到别的流程再回来，内容就没了 —— 这不符合任何人的预期。 */
    S.claimsText = String(r.text || '').trim();
    S.stepDone.claims = !!S.claimsText;
    $('#claimCnt', root).textContent = (r.items || []).length + ' 项';
    const w = $('#claimWarn', root);
    if (r.problems && r.problems.length) {
      w.innerHTML = `<div class="issue warn"><span class="lv">注意</span><div class="body"><div class="rule">结构校验</div><div class="detail">${r.problems.map(esc).join('；')}</div></div></div>`;
    } else w.innerHTML = '';
    if (r.usage) logLine(`tokens: 输入 ${r.usage.prompt_tokens} / 输出 ${r.usage.completion_tokens}`);
    refreshMetrics();
    autoSave();
    $claimOut.scrollIntoView({ behavior: 'smooth' });
  }

  bindGenBtn($('#btnGenClaim', root), () => gen(false));
  bindGenBtn($('#btnClaimFromScratch', root), () => gen(true));

  /* 手改也要留住 */
  const taClaim = $taClaimOut;
  const syncClaim = () => {
    S.claimsText = taClaim.value.trim();
    S.stepDone.claims = !!S.claimsText;
    $('#claimCnt', root).textContent = countClaims(taClaim.value) + ' 项';
    autoSave();
  };
  taClaim.oninput = syncClaim;
  taClaim.onchange = () => { syncClaim(); refreshMetrics(); };

  $('#btnCopyClaim', root).onclick = () => {
    navigator.clipboard.writeText($('#taClaimOut', root).value);
    toast('已复制', 'ok');
  };
  $('#btnAdoptClaim', root).onclick = () => {
    syncClaim();
    S.stepDone.claims = true;
    GEN.invalidate();
    refreshMetrics();
    autoSave();
    toast('已采纳权利要求书', 'ok');
  };
};

/* ============ 页面：专利名称（起点 / 素材入口） ============ */
PAGES.title = function (root) {
  const m = GEN.mat();
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">你手里现在有什么？<span class="hint">任意一样就能开工，不必从名称开始</span></span>
    </div>
    <div class="entry-grid">
      <div class="entry ${m.title ? 'has' : ''}" data-go="title">
        <div class="entry-ic">名</div>
        <div class="entry-body">
          <div class="entry-t">我只有专利名称</div>
          <div class="entry-d">${m.title ? esc(m.title) : '填一个「一种……的……」就够，其余靠规则与模型补'}</div>
        </div>
      </div>
      <div class="entry ${m.disclosure ? 'has' : ''}" data-go="disclosure">
        <div class="entry-ic">底</div>
        <div class="entry-body">
          <div class="entry-t">我有技术交底书</div>
          <div class="entry-d">${m.disclosure ? countChars(m.disclosure) + ' 字，可直接长成摘要/权利要求/说明书' : '导入 docx 或粘贴原文，结构描述最可信的来源'}</div>
        </div>
      </div>
      <div class="entry ${m.spec ? 'has' : ''}" data-go="spec">
        <div class="entry-ic">说</div>
        <div class="entry-body">
          <div class="entry-t">我已经有说明书</div>
          <div class="entry-d">${m.spec ? countChars(m.spec) + ' 字，可反推摘要与权利要求' : '把已有说明书贴进来，剩下的部分由它派生'}</div>
        </div>
      </div>
    </div>
    <div class="field-hint">选定一样之后，页面顶部始终能看到「现在手里有什么」，也能一键生成全文。</div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">专利名称<span class="hint">一切的起点；改名后下游内容需要重新生成</span></span>
    </div>
    <div class="field">
      <label class="field-label">专利名称<span class="req">*</span></label>
      <input class="inp" id="tTitle" value="${esc(S.title)}" placeholder="一种用于服务器机箱的通风散热型板卡承载件">
      <div class="field-hint">建议用"一种……的……"格式，把应用场景和技术手段都写进去，便于模型定位部件。</div>
    </div>
    <div class="row">
      <div class="field">
        <label class="field-label">技术领域</label>
        <input class="inp" id="tField" value="${esc(S.field)}" placeholder="留空则自动判断">
      </div>
      <div class="field">
        <label class="field-label">保护类型</label>
        <select class="sel" id="tKind">
          <option value="utility"${S.kind === 'utility' ? ' selected' : ''}>实用新型</option>
          <option value="invention"${S.kind === 'invention' ? ' selected' : ''}>发明专利</option>
        </select>
      </div>
      <div class="field">
        <label class="field-label">权利要求项数</label>
        <input class="inp" type="number" id="tCount" value="8" min="2" max="20">
      </div>
    </div>
    <div class="field">
      <label class="field-label">核心构思（可留空）</label>
      <textarea class="ta" id="tIdea" style="min-height:80px" placeholder="留空的话，模型会依据名称自行构造一套合理的机械方案。如果你心里已经有想法，写在这里更准。">${esc(S.coreIdea)}</textarea>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnGenTitle"><span class="sp"></span><span>从名称生成全文</span></button>
      <button class="btn" id="btnGenAllHere" title="按现有素材把摘要/权利要求/说明书/附图一次生成">一键生成全文</button>
    </div>
  </div>

  <div class="card" id="titleOut" style="display:none">
    <div class="card-head">
      <span class="card-title">生成结果</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnTitleAdopt">全部采纳</button>
      <button class="btn sm" id="btnTitleExport">导出 Word</button>
    </div>
    <div class="two-pane">
      <div>
        <label class="field-label">说明书</label>
        <textarea class="out-ta" id="taTitleSpec" style="min-height:360px"></textarea>
      </div>
      <div>
        <label class="field-label">权利要求书</label>
        <textarea class="out-ta" id="taTitleClaim" style="min-height:360px"></textarea>
      </div>
    </div>
  </div>`;

  /* 入口卡片：跳到对应页填素材 */
  $$('.entry', root).forEach((el) => {
    el.onclick = () => go(el.dataset.go);
  });

  /* 已有内容就直接展开。
   * 卡片默认 display:none，用户切走再切回来看到的是空白框，
   * 会以为"内容没了" —— 其实数据一直在 S 里，只是没往界面填。 */
  if (S.specText || S.claimsText) {
    $('#titleOut', root).style.display = '';
    $('#taTitleSpec', root).value = S.specText || '';
    $('#taTitleClaim', root).value = S.claimsText || '';
  }

  bindGenBtn($('#btnGenTitle', root), async () => {
    S.title = $('#tTitle', root).value.trim();
    S.field = $('#tField', root).value.trim();
    S.coreIdea = $('#tIdea', root).value.trim();
    S.kind = $('#tKind', root).value;
    if (!S.title) throw new Error('请填写专利名称');

    // 覆盖已有说明书前先问一声
    if (S.specText && countChars(S.specText) > 200) {
      const ok = confirm('当前已有说明书正文（约 ' + countChars(S.specText) + ' 字）。\n'
        + '重新生成会覆盖它，且无法撤回。\n\n继续吗？');
      if (!ok) return;
    }

    logLine('开始按名称生成全文…');
    let r;
    if (hasModel()) {
      logLine('使用本地模型生成（约 1-3 分钟）');
      r = unwrap(await window.api.patent.fromTitle({
        title: S.title, field: S.field, coreIdea: S.coreIdea,
        labels: S.labels, kind: S.kind,
        count: parseInt($('#tCount', root).value) || 8,
        model: S.chatModel, temperature: S.opts.temperature + 0.05
      }));
    } else {
      // 离线：没有模型也能按规范出全文，但要提示用户这是结构草稿
      const o = await offlineRun('write', {
        title: S.title,
        field: S.field,
        extra: S.coreIdea,
        disclosure: S.disclosure,
        labels: S.labels,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note })),
        kind: S.kind,
        claimsCount: parseInt($('#tCount', root).value) || 8
      });
      r = { specText: o.specText, claimsText: o.claimsText, abstractText: o.abstractText };
      if (o.abstractText) S.abstractText = o.abstractText;
      if (!S.labels.length) {
        toast('离线模式未读到附图标记表，建议先在第1步填好，正文与权利要求会更贴合你的方案', 'wn', 7000);
      }
    }

    $('#titleOut', root).style.display = '';
    $('#taTitleSpec', root).value = r.specText || '';
    $('#taTitleClaim', root).value = r.claimsText || '';
    /* 生成即落地，不等用户点采纳 —— 否则切页就丢 */
    if (r.specText) S.specText = String(r.specText).trim();
    if (r.claimsText) S.claimsText = String(r.claimsText).trim();
    if (r.abstractText) S.abstractText = String(r.abstractText).trim();
    S.stepDone.title = true;
    refreshMetrics();
    autoSave();
    if (r.usage) logLine(`tokens: 输入 ${r.usage.prompt_tokens} / 输出 ${r.usage.completion_tokens}`);
    $('#titleOut', root).scrollIntoView({ behavior: 'smooth' });
  });

  /* 输出框手改也留住 */
  [['#taTitleSpec', 'specText'], ['#taTitleClaim', 'claimsText'], ['#taTitleAbs', 'abstractText']]
    .forEach(([sel, key]) => {
      const el = $(sel, root);
      if (!el) return;
      el.oninput = () => { S[key] = el.value; autoSave(); };
      el.onchange = () => { S[key] = el.value; refreshMetrics(); autoSave(); };
    });

  $('#btnTitleAdopt', root).onclick = () => {
    S.specText = $('#taTitleSpec', root).value.trim();
    S.claimsText = $('#taTitleClaim', root).value.trim();
    S.stepDone.title = true;
    GEN.invalidate();
    refreshMetrics();
    toast('已采纳全部内容', 'ok');
  };

  $('#btnTitleExport', root).onclick = async () => {
    try {
      const r = unwrap(await window.api.docx.export({
        fileName: S.title || '专利文稿',
        title: S.title,
        specText: $('#taTitleSpec', root).value,
        claimsText: $('#taTitleClaim', root).value,
        abstractText: $('#taTitleAbs', root) ? $('#taTitleAbs', root).value : S.abstractText,
        figures: (S.figures || []).filter((f) => f && (f.dataUrl || f.svg)).map((f) => ({
          name: f.name || '', caption: f.caption || '',
          dataUrl: f.dataUrl || '', svg: f.svg || '', w: f.w || 0, h: f.h || 0
        })),
        wantsFigures: (S.figures || []).length > 0
      }));
      if (r.canceled) return;
      toast('已导出：' + r.path, 'ok', 6000);
      logLine('导出 Word: ' + r.path, 'ok');
    } catch (e) { toast('导出失败：' + e.message, 'er'); }
  };

  /* 一键生成全文：交给引擎，按现有素材决定生成哪几项 */
  bindGenBtn($('#btnGenAllHere', root), async () => {
    S.title = $('#tTitle', root).value.trim();
    S.field = $('#tField', root).value.trim();
    S.coreIdea = $('#tIdea', root).value.trim();
    S.kind = $('#tKind', root).value;
    if (!S.title && !S.disclosure && !S.specText) {
      throw new Error('先填一个名称，或去导入交底书 / 说明书');
    }
    await GEN.all();
    go(S.page);
  });
};

/* ============ 页面：文稿检查 ============ */
PAGES.check = function (root) {
  const figN = (S.figures || []).filter((f) => f && (f.dataUrl || f.svg)).length;

  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">检查范围 · 四块一起查</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm primary" id="btnRunCheck">开始检查</button>
    </div>

    <div class="chk-scope">
      <div class="scope-item ${S.abstractText ? 'has' : 'none'}">
        <div class="scope-t">说明书摘要</div>
        <div class="scope-v">${S.abstractText ? countChars(S.abstractText) + ' 字' : '空'}</div>
      </div>
      <div class="scope-item ${S.claimsText ? 'has' : 'none'}">
        <div class="scope-t">权利要求书</div>
        <div class="scope-v">${S.claimsText ? countClaims(S.claimsText) + ' 项' : '空'}</div>
      </div>
      <div class="scope-item ${S.specText ? 'has' : 'none'}">
        <div class="scope-t">说明书</div>
        <div class="scope-v">${S.specText ? countChars(S.specText) + ' 字' : '空'}</div>
      </div>
      <div class="scope-item ${figN ? 'has' : 'none'}">
        <div class="scope-t">说明书附图</div>
        <div class="scope-v">${figN ? figN + ' 张' : '空'}</div>
      </div>
    </div>

    <div class="field">
      <label class="field-label">说明书摘要 <span class="field-sub">（法定上限 300 字）</span></label>
      <textarea class="ta" id="ckAbs" style="min-height:76px;font-size:12px" placeholder="还没有摘要。可以留空，检查会提示缺这一块。">${esc(S.abstractText)}</textarea>
    </div>
    <div class="field">
      <label class="field-label">说明书正文</label>
      <textarea class="ta" id="ckSpec" style="min-height:150px;font-size:12px" placeholder="粘贴说明书全文。会自动核对五个必要部分（技术领域/背景技术/发明内容/附图说明/具体实施方式）、标点全半角、标记与正文一致性。">${esc(S.specText)}</textarea>
    </div>
    <div class="field">
      <label class="field-label">权利要求书</label>
      <textarea class="ta" id="ckClaim" style="min-height:110px;font-size:12px" placeholder="粘贴权利要求书。会自动核对编号连续性、引用是否指向在前权项、独立权利要求是否含&quot;其特征在于&quot;。">${esc(S.claimsText)}</textarea>
    </div>
    <div class="field-hint">
      附图这一块不进文本框，直接读「说明书附图」页里的 ${figN} 张图 —— 手工复制图片没有意义。<br>
      检查是纯规则跑的，不消耗模型、不联网，毫秒出结果。改完再点一次即可。
    </div>
  </div>
  <div class="card" style="padding:0;overflow:hidden">
    <div class="fold open" id="ruleFold">
      <div class="fold-head"><span class="arw">▶</span><span>内置 ${window.__PS__ && window.__PS__.RULE_COUNT ? window.__PS__.RULE_COUNT : 24} 条规则（点开看全部）</span></div>
      <div class="fold-body" style="font-size:11.5px;line-height:1.9;color:var(--text-2)">
        <b style="color:var(--text)">结构</b>　五个必要部分齐全 / 段落编号统一 / 图号与附图说明对应 / 附图数量与说明相符<br>
        <b style="color:var(--text)">标点</b>　中文里的半角标点 / 全角字母数字 / 连续空格 / 重复段落<br>
        <b style="color:var(--text)">标记</b>　正文标记未在表中定义 / 表中标记正文未引用 / 同一标记重复出现 / 方括号包标记<br>
        <b style="color:var(--text)">权利要求</b>　独立权项缺"其特征在于" / 引用指向后项或不存在项 / 多项引多项 / 出现商标词<br>
        <b style="color:var(--text)">摘要</b>　超 300 字上限 / 缺摘要 / 出现商标或广告性用语<br>
        <b style="color:var(--text)">文风</b>　禁用词（"最好""可以""非常"等不确定表述）/ AI 腔套话 / 单句过长
      </div>
    </div>
  </div>
  <div id="checkResult"></div>`;

  async function runCheck() {
    const spec = $('#ckSpec', root).value;
    const claim = $('#ckClaim', root).value;
    const abs = $('#ckAbs', root).value;
    S.specText = spec; S.claimsText = claim; S.abstractText = abs;
    autoSave();
    GEN.invalidate();
    const r = unwrap(await window.api.check.run({
      title: S.title, specText: spec, claimsText: claim, abstractText: abs,
      figureCount: (S.figures || []).filter((f) => f && (f.dataUrl || f.svg)).length,
      // 完整附图清单给检查器：光有张数判断不了「这张图 Word 到底能不能显示」
      figures: (S.figures || []).map((f) => ({
        caption: f.caption || '', name: f.name || '', dataUrl: f.dataUrl || '', svg: f.svg || ''
      })),
      labels: S.labels, kind: S.kind
    }));
    S.issues = r.issues;
    S.checkStat = r.stat;
    S.stepDone.check = r.pass;
    renderResult($('#checkResult', root), r);
    refreshMetrics();
    logLine(`检查完成：${r.stat.error} 错误 / ${r.stat.warn} 警示 / ${r.stat.info} 提示`, r.stat.error ? 'wn' : 'ok');
  }

  $('#btnRunCheck', root).onclick = async () => {
    const btn = $('#btnRunCheck', root);
    btn.disabled = true;
    try { await runCheck(); }
    catch (e) { toast('检查失败：' + e.message, 'er'); }
    finally { btn.disabled = false; }
  };

  /* 在检查页改的字要回流到状态里 —— 不然用户在这儿修好标点、切回说明书页
     看到的还是旧文本，等于白改。失焦时同步，不打断输入。 */
  [['#ckAbs', 'abstractText'], ['#ckSpec', 'specText'], ['#ckClaim', 'claimsText']].forEach(([sel, key]) => {
    const el = $(sel, root);
    if (!el) return;
    el.onblur = () => {
      const v = el.value;
      if (S[key] === v) return;
      S[key] = v;
      GEN.invalidate();     // 素材变了，离线缓存得作废
      refreshMetrics();
      autoSave();
    };
  });

  if (S.issues.length && S.checkStat) {
    renderResult($('#checkResult', root), { issues: S.issues, stat: S.checkStat, stats: null, pass: !S.checkStat.error });
  }
};

let checkFilter = 'all';
function renderResult(box, r) {
  const { issues, stat } = r;
  const filtered = checkFilter === 'all' ? issues : issues.filter((i) => i.level === checkFilter);

  const head = `
    <div class="card">
      <div class="chk-summary">
        <div class="chk-metric ${stat.error ? 'err' : 'pass'}"><div class="lab">硬伤（必须改）</div><div class="val">${stat.error}</div></div>
        <div class="chk-metric wrn"><div class="lab">警示</div><div class="val">${stat.warn}</div></div>
        <div class="chk-metric inf"><div class="lab">提示</div><div class="val">${stat.info}</div></div>
        <div class="chk-metric"><div class="lab">合计</div><div class="val">${stat.total}</div></div>
      </div>
      <div class="chk-filter">
        <button class="chk-tab ${checkFilter === 'all' ? 'on' : ''}" data-f="all">全部 ${issues.length}</button>
        <button class="chk-tab ${checkFilter === 'error' ? 'on' : ''}" data-f="error">硬伤 ${stat.error}</button>
        <button class="chk-tab ${checkFilter === 'warn' ? 'on' : ''}" data-f="warn">警示 ${stat.warn}</button>
        <button class="chk-tab ${checkFilter === 'info' ? 'on' : ''}" data-f="info">提示 ${stat.info}</button>
      </div>
      ${stat.error === 0 && issues.length === 0 ? '<div class="pass-banner"><span>✓</span><span>全部检查通过，没有发现问题。</span></div>' : ''}
      ${stat.error === 0 && issues.length > 0 ? '<div class="pass-banner" style="background:var(--amber-bg);border-color:#f0d4a8;color:var(--amber)"><span>!</span><span>没有硬伤，但有 ' + (stat.warn + stat.info) + ' 项建议修改。</span></div>' : ''}
    </div>`;

  const list = filtered.map((it) => `
    <div class="issue ${it.level}">
      <span class="lv">${it.level === 'error' ? '硬伤' : it.level === 'warn' ? '警示' : '提示'}</span>
      <div class="body">
        <div class="rule">${esc(it.rule)}</div>
        <div class="detail">${esc(it.detail)}</div>
        ${it.context ? `<div class="ctx">${esc(it.context)}</div>` : ''}
      </div>
    </div>`).join('');

  box.innerHTML = head + (filtered.length ? list : `<div class="card"><div class="empty"><div class="ic">✓</div><p>这个分类下没有问题</p></div></div>`);

  $$('.chk-tab', box).forEach((b) => {
    b.onclick = () => { checkFilter = b.dataset.f; renderResult(box, r); };
  });
}

/* ============ 页面：模板与导出 ============ */
PAGES.template = function (root) {
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">专利文案模板</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnTplImport">导入 docx 模板</button>
    </div>
    <div id="tplList"></div>
    <div class="field-hint">导入后，软件会解析模板的章节结构和行文样例。生成说明书时会参考它的节奏，导出时套用它的格式。</div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">导出 · 一份 Word 装全套</span>
      <span class="card-head-spacer"></span>
      <span class="chip">按国知局装订顺序</span>
    </div>
    <div class="export-manifest">
      <div class="em-item ${S.abstractText ? 'has' : 'none'}">
        <span class="em-no">一</span>
        <span class="em-t">说明书摘要</span>
        <span class="em-v">${S.abstractText ? countChars(S.abstractText) + ' 字' : '缺'}</span>
      </div>
      <div class="em-item ${S.claimsText ? 'has' : 'none'}">
        <span class="em-no">二</span>
        <span class="em-t">权利要求书</span>
        <span class="em-v">${S.claimsText ? countClaims(S.claimsText) + ' 项' : '缺'}</span>
      </div>
      <div class="em-item ${S.specText ? 'has' : 'none'}">
        <span class="em-no">三</span>
        <span class="em-t">说明书</span>
        <span class="em-v">${S.specText ? countChars(S.specText) + ' 字' : '缺'}</span>
      </div>
      <div class="em-item ${figExportCount() ? 'has' : 'none'}">
        <span class="em-no">四</span>
        <span class="em-t">说明书附图</span>
        <span class="em-v">${figExportCount() ? figExportCount() + ' 张' : '缺'}</span>
      </div>
    </div>
    <div class="row">
      <div class="field">
        <label class="field-label">摘要正文 <span class="field-sub">（导出用，可直接改）</span></label>
        <textarea class="ta" id="taAbstract" style="min-height:100px" placeholder="点下面按钮自动生成，或手动填写">${esc(S.abstractText)}</textarea>
      </div>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnExportDocx"><span class="sp"></span><span>导出 Word（四块齐全）</span></button>
      <button class="btn" id="btnGenAbstract">生成摘要</button>
      <button class="btn" id="btnCopyAll">复制全文</button>
    </div>
    <div class="field-hint" id="hintExport">导出格式：A4，上下左右 25mm 页边距，宋体小四，1.5 倍行距，首行缩进 2 字符，页脚居中页码，字体全黑。附图按版心宽度铺满、比例不变、图下标注「图N」。</div>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-title">全文预览</span></div>
    <div class="out-wrap">
      <div class="out-ta" style="min-height:300px;white-space:pre-wrap;overflow-y:auto;max-height:520px;font-family:var(--serif);line-height:1.85" id="previewAll"></div>
    </div>
  </div>`;

  /** 导出提示跟着"是否套模板"变，别让用户以为格式是固定的 */
  function syncExportHint() {
    const el = $('#hintExport', root);
    if (!el) return;
    const t = S.templates.find((x) => x.id === S.activeTemplate);
    const st = t && t.style;
    if (st && st.font) {
      el.innerHTML = `将套用模板《${esc(t.name)}》的格式：<b>${esc(st.font.eastAsia)} ${st.sizePt}pt / ${st.lineDesc}行距 / 首行缩进 ${st.firstLineChars} 字符</b>；页边距 A4 25mm，字体统一黑色。`;
      el.style.color = 'var(--accent)';
    } else {
      el.innerHTML = '当前未套用模板，使用国知局常规格式：A4，页边距 25mm，宋体小四，1.5 倍行距，首行缩进 2 字符，页脚居中页码，字体全黑。';
      el.style.color = '';
    }
  }

  function renderTpl() {
    syncExportHint();
    const box = $('#tplList', root);
    if (!S.templates.length) {
      box.innerHTML = `<div class="empty" style="padding:26px"><div class="ic">模</div><p>还没有导入模板。<br>导入一份你常用的专利文稿 docx，软件会学会它的结构<b>和排版</b>。</p></div>`;
      return;
    }
    box.innerHTML = S.templates.map((t) => {
      const st = t.style || {};
      const fmt = st.font
        ? `${esc(st.font.eastAsia)} ${st.sizePt}pt · ${st.lineDesc}行距 · 缩进${st.firstLineChars}字`
        : '未读到排版信息';
      return `
      <div class="tpl-card ${S.activeTemplate === t.id ? 'on' : ''}" data-id="${t.id}">
        <div class="tpl-ic">DOC</div>
        <div class="tpl-info">
          <div class="tpl-name">${esc(t.name)}</div>
          <div class="tpl-meta">${t.charCount} 字 · ${t.sections.length} 个章节 · ${t.outline.length} 段</div>
          <div class="tpl-fmt">${fmt}</div>
          <div class="tpl-secs">${(t.sections || []).slice(0, 8).map((s) => `<span class="tpl-sec">${esc(s)}</span>`).join('')}</div>
        </div>
        <button class="btn sm ${S.activeTemplate === t.id ? 'primary' : ''}" data-act="use">${S.activeTemplate === t.id ? '使用中' : '设为默认'}</button>
        <button class="btn sm danger" data-act="del">删除</button>
      </div>`;
    }).join('');

    $$('.tpl-card', box).forEach((el) => {
      const id = el.dataset.id;
      el.querySelector('[data-act=use]').onclick = () => {
        S.activeTemplate = S.activeTemplate === id ? null : id;
        renderTpl(); refreshMetrics();
        persistTemplates(true);
      };
      el.querySelector('[data-act=del]').onclick = () => {
        const t = S.templates.find((x) => x.id === id);
        if (t && !confirm(`确定删除模板《${t.name}》？\n\n删除后不影响已经生成的文稿，但下次要重新导入。`)) return;
        S.templates = S.templates.filter((t) => t.id !== id);
        if (S.activeTemplate === id) S.activeTemplate = null;
        renderTpl(); refreshMetrics();
        persistTemplates(true);
        toast('模板已删除', 'ok');
      };
    });
  }

  $('#btnTplImport', root).onclick = async () => {
    try {
      const r = unwrap(await window.api.docx.parseTemplate());
      if (r.canceled) return;
      S.templates.push({
        id: uid(), name: r.name, path: r.path,
        sections: r.sections, samples: r.samples, outline: r.outline,
        raw: r.raw.slice(0, 20000), style: r.style, charCount: r.charCount
      });
      if (!S.activeTemplate) S.activeTemplate = S.templates[S.templates.length - 1].id;
      renderTpl(); refreshMetrics();
      persistTemplates(true);
      const st = r.style || {};
      const desc = st.font
        ? `格式：${st.font.eastAsia} ${st.sizePt}pt / ${st.lineDesc}行距 / 缩进${st.firstLineChars}字符`
        : `已解析 ${r.sections.length} 个章节`;
      toast(desc, 'ok', 6000);
      logLine(`导入模板 ${r.name}｜${r.sections.join('/')}｜${desc}`, 'ok');
      if (st.foreignColors && st.foreignColors.length) {
        toast(`模板里有 ${st.foreignColors.length} 种彩色文字（如 #${st.foreignColors[0]}），导出时会统一改黑`, 'wn', 7000);
        logLine(`模板含彩色文字: ${st.foreignColors.slice(0, 6).map((c) => '#' + c).join(' ')}`, 'wn');
      }
    } catch (e) { toast('导入失败：' + e.message, 'er'); }
  };

  function updatePreview() {
    const parts = [];
    parts.push('说明书');
    parts.push('');
    parts.push(S.title || '（未填写名称）');
    parts.push('');
    if (S.specText) parts.push(S.specText);
    else parts.push('（说明书尚未生成）');
    if (S.claimsText) {
      parts.push('');
      parts.push('权利要求书');
      parts.push('');
      parts.push(S.claimsText);
    }
    if (S.abstractText) {
      parts.push('');
      parts.push('说明书摘要');
      parts.push('');
      parts.push(S.abstractText);
    }
    $('#previewAll', root).textContent = parts.join('\n');
  }

  $('#taAbstract', root).oninput = () => { S.abstractText = $('#taAbstract', root).value; };

  bindGenBtn($('#btnGenAbstract', root), async () => {
    if (!S.specText) throw new Error('请先生成说明书');
    let text;
    if (hasModel()) {
      const r = unwrap(await window.api.patent.makeAbstract({
        title: S.title, specText: S.specText, model: S.chatModel
      }));
      text = r.text;
    } else {
      const o = await offlineRun('write', {
        title: S.title, disclosure: S.disclosure || S.specText,
        labels: S.labels, kind: S.kind,
        figures: S.figures.map((f) => ({ caption: f.caption, viewType: f.viewType, note: f.note }))
      });
      text = o.abstractText;
    }
    S.abstractText = text;
    $('#taAbstract', root).value = text;
    updatePreview();
  });

  bindGenBtn($('#btnExportDocx', root), async () => {
    if (!S.specText && !S.claimsText && !S.abstractText) {
      throw new Error('四块内容都还是空的，没有可导出的东西');
    }
    const abstractText = ($('#taAbstract', root).value || '').trim() || S.abstractText || '';
    const r = unwrap(await window.api.docx.export({
      fileName: (S.title || '专利文稿') + '-全套',
      title: S.title,
      specText: S.specText,
      claimsText: S.claimsText,
      abstractText,
      // 附图必须一起走：国知局提交的「说明书附图」是独立一份，缺了还得手工补
      figures: exportFigures(),
      wantsFigures: true,
      labels: S.labels,
      kind: S.kind,
      tplStyle: (S.templates.find((t) => t.id === S.activeTemplate) || {}).style || null
    }));
    if (r.canceled) return;
    toast('已导出：' + r.path, 'ok', 7000);
    logLine('导出: ' + r.path, 'ok');
    S.stepDone.template = true;
    refreshMetrics();
  });

  /** 导出用的附图快照：只带能真正画出来的数据，别把空壳塞进通道 */
  function exportFigures() {
    return (S.figures || [])
      .filter((f) => f && (f.dataUrl || f.svg))
      .map((f) => ({
        name: f.name || '',
        caption: f.caption || '',
        dataUrl: f.dataUrl || '',
        svg: f.svg || '',
        w: f.w || 0,
        h: f.h || 0
      }));
  }

  /* 模板字符串里同步调用，所以得在 renderTpl 之前就定义好 */
  function figExportCount() {
    return (S.figures || []).filter((f) => f && (f.dataUrl || f.svg)).length;
  }

  $('#btnCopyAll', root).onclick = () => {
    const t = $('#previewAll', root).textContent;
    navigator.clipboard.writeText(t);
    toast('全文已复制到剪贴板', 'ok');
  };

  renderTpl();
  updatePreview();
};

/* ============ 页面：说明书附图 → 附图绘制（矢量绘制 / ComfyUI 概念草图）============ */
function renderDraw(root) {
  root.innerHTML = `
  <div class="card">
    <div class="card-head">
      <span class="card-title">矢量附图（可作正式附图提交）</span>
      <span class="card-head-spacer"></span>
      <button class="btn sm" id="btnVectorAdd">全部加入附图</button>
    </div>
    <div class="field-hint" style="margin-bottom:10px">线条封闭、标号引线自动避让、黑白线稿，符合专利附图形式要求。生成后可 2 倍分辨率导出。</div>
    <div class="fig-grid" id="vecGrid"></div>
  </div>

  <div class="card">
    <div class="card-head">
      <span class="card-title">ComfyUI 概念草图</span>
      <span class="card-head-spacer"></span>
      <span class="chip amber" id="comfyState">未连接</span>
    </div>
    <div class="field-hint" style="margin-bottom:10px">用本地 SDXL 出结构灵感草图。<b>不能直接当专利附图</b>——生成的图线条不封闭、标号不可控，提交会被要求补正。用来找结构思路。</div>
    <div class="field">
      <label class="field-label">描述想要的结构</label>
      <textarea class="ta" id="drawPrompt" style="min-height:70px" placeholder="服务器机箱内部的板卡承载架，两块钣金立柱，中间排布多个插槽，顶部有导风罩">服务器机箱内部的板卡承载架，左右两块钣金立柱，中间横向排布多组板卡插槽，顶部覆盖渐缩导风罩，底部有散热齿片，黑白线稿，剖开可见内部</textarea>
    </div>
    <div class="row-3">
      <div class="field">
        <label class="field-label">尺寸</label>
        <select class="sel" id="drawSize">
          <option value="1024x1024">1024 × 1024</option>
          <option value="1152x896" selected>1152 × 896（横向）</option>
          <option value="896x1152">896 × 1152（纵向）</option>
        </select>
      </div>
      <div class="field">
        <label class="field-label">步数</label>
        <input class="inp" type="number" id="drawSteps" value="28" min="8" max="60">
      </div>
      <div class="field">
        <label class="field-label">CFG</label>
        <input class="inp" type="number" id="drawCfg" value="6.5" min="1" max="20" step="0.5">
      </div>
    </div>
    <div class="btn-row">
      <button class="btn-generate" id="btnComfyGen"><span class="sp"></span><span>生成草图</span></button>
    </div>
    <div class="fig-grid" id="comfyOut" style="margin-top:12px"></div>
  </div>`;

  /* 矢量附图 */
  const VECS = [
    { kind: 'main', name: '主视图', desc: '整体结构、部件位置与连接' },
    { kind: 'top', name: '俯视图', desc: '风道走向与板卡排列' },
    { kind: 'detail', name: '局部放大图', desc: '插槽与卡扣细节' },
    { kind: 'iso', name: '立体示意图', desc: '轴测投影，直观展示' }
  ];

  function renderVec() {
    const g = $('#vecGrid', root);
    const labels = Object.fromEntries(S.labels.map((l) => [l.no, l.no]));
    g.innerHTML = VECS.map((v, i) => {
      const svg = FIG.draw(v.kind, { labels });
      return `<div class="fig-card" data-k="${v.kind}">
        <div style="height:150px;display:flex;align-items:center;justify-content:center;background:#fff;border-bottom:1px solid var(--line-2)">
          <div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding:6px">${svg.replace(/<svg /, '<svg style="max-width:100%;max-height:100%;height:auto" ')}</div>
        </div>
        <div class="fig-meta" style="flex-direction:column;align-items:stretch;gap:4px">
          <div style="font-size:11px;font-weight:500">${v.name}</div>
          <div style="font-size:10px;color:var(--text-3);line-height:1.4">${v.desc}</div>
          <div style="display:flex;gap:4px">
            <button class="btn sm" style="flex:1;padding:3px 0;font-size:10px" data-act="add">加入附图</button>
            <button class="btn sm" style="padding:3px 7px;font-size:10px" data-act="view">看</button>
          </div>
        </div>
      </div>`;
    }).join('');

    $$('.fig-card', g).forEach((card) => {
      const kind = card.dataset.k;
      const item = VECS.find((v) => v.kind === kind);
      const svg = FIG.draw(kind, { labels });
      card.querySelector('[data-act=view]').onclick = async () => {
        const png = await FIG.svgToPng(svg, 3);
        openImage(png, item.name, item.name + '.png');
      };
      card.querySelector('[data-act=add]').onclick = async (e) => {
        e.stopPropagation();
        const png = await FIG.svgToPng(svg, 2);
        S.figures.push({
          id: uid(), name: item.name + '.png', dataUrl: png,
          caption: '图' + (S.figures.length + 1), viewType: item.name, note: '矢量绘制'
        });
        refreshMetrics();
        toast(`${item.name} 已加入附图清单`, 'ok');
      };
    });
  }

  $('#btnVectorAdd', root).onclick = async () => {
    const labels = Object.fromEntries(S.labels.map((l) => [l.no, l.no]));
    for (const v of VECS) {
      const svg = FIG.draw(v.kind, { labels });
      const png = await FIG.svgToPng(svg, 2);
      S.figures.push({
        id: uid(), name: v.name + '.png', dataUrl: png,
        caption: '图' + (S.figures.length + 1), viewType: v.name, note: '矢量绘制'
      });
    }
    refreshMetrics();
    toast('4 张矢量附图已全部加入', 'ok');
  };

  /* ComfyUI */
  if (S.comfyProbe) {
    $('#comfyState', root).className = 'chip green';
    $('#comfyState', root).textContent = 'v' + S.comfyProbe.version;
  }

  bindGenBtn($('#btnComfyGen', root), async () => {
    if (!S.comfyProbe) throw new Error('ComfyUI 未连接，请先启动 ComfyUI 并刷新探测');
    const prompt = $('#drawPrompt', root).value.trim();
    if (!prompt) throw new Error('请描述想要的结构');
    const [w, h] = ($('#drawSize', root).value || '1152x896').split('x').map(Number);

    logLine('提交 ComfyUI 生成任务…');
    setStatus('ComfyUI 生成中…', 'wait');
    const r = unwrap(await window.api.comfy.generate({
      host: S.opts.comfyHost,
      prompt,
      ckpt: S.ckpt,
      width: w, height: h,
      steps: parseInt($('#drawSteps', root).value) || 28,
      cfg: parseFloat($('#drawCfg', root).value) || 6.5,
      styleKey: 'line'
    }));

    $('#comfyOut', root).innerHTML = r.images.map((im, i) => `
      <div class="fig-card">
        <img class="fig-thumb" src="${im.dataUrl}" style="height:130px">
        <div class="fig-meta" style="flex-direction:column;align-items:stretch;gap:4px">
          <div style="font-size:10px;color:var(--text-3)">seed ${r.seed} · ${(r.elapsed / 1000).toFixed(1)}s</div>
          <button class="btn sm" style="font-size:10px;padding:3px 0" data-i="${i}">参考用，存下来</button>
        </div>
      </div>`).join('');

    $$('#comfyOut [data-i]', root).forEach((b) => {
      b.onclick = async () => {
        const im = r.images[+b.dataset.i];
        try {
          const saved = unwrap(await window.api.app.saveImage({
            dataUrl: im.dataUrl, fileName: 'comfy-' + r.seed + '.png'
          }));
          if (!saved.canceled) toast('已保存：' + saved.path, 'ok');
        } catch (e) { toast('保存失败：' + e.message, 'er'); }
      };
    });
    $$('#comfyOut .fig-thumb', root).forEach((img, i) => {
      img.onclick = () => openImage(r.images[i].dataUrl, 'ComfyUI 生成', 'comfy.png');
    });
    logLine(`ComfyUI 出图 ${r.images.length} 张，${(r.elapsed / 1000).toFixed(1)}s`, 'ok');
  });

  renderVec();
};
