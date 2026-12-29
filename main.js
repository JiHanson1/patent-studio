const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const llm = require('./src/llm');
const comfy = require('./src/comfy');
const patent = require('./src/patent');
const docs = require('./src/docxio');
const project = require('./src/project');
const checker = require('./src/checker');
const cad = require('./src/cad');
const offline = require('./src/offline');
const raster = require('./src/raster');

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#f6f7f9',
    title: '专利工坊',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ---------- 统一错误包装 ---------- */
function ok(data) { return { ok: true, data }; }
function fail(e) {
  const msg = (e && e.message) ? e.message : String(e);
  return { ok: false, error: msg, code: e && e.code ? e.code : null };
}
/**
 * 统一错误包装。
 * 注意：ipcMain.handle 的回调签名是 (event, ...args)，
 * 必须把 event 摘掉再透传，否则业务函数收到的第一个参数会是 event 对象。
 * 之前这里写的是 (...args)，导致 title/labels 等参数全部拿不到（静默丢参）。
 */
function wrap(fn) {
  return async (event, ...args) => {
    try { return ok(await fn(...args)); }
    catch (e) { console.error('[IPC ERROR]', e); return fail(e); }
  };
}

/* ================= 模型层 ================= */
ipcMain.handle('llm:listModels', wrap((opts) => llm.listModels(opts)));
ipcMain.handle('llm:probe', wrap((opts) => llm.probe(opts)));
ipcMain.handle('llm:chat', wrap((req) => llm.chat(req)));
ipcMain.handle('llm:chatStream', async (event, req) => {
  try {
    const id = req.streamId;
    await llm.chatStream({
      ...req,
      onDelta: (t) => { if (!event.sender.isDestroyed()) event.sender.send('llm:delta', { streamId: id, text: t }); }
    });
    return ok(true);
  } catch (e) {
    console.error('[STREAM ERROR]', e);
    if (!event.sender.isDestroyed()) event.sender.send('llm:delta', { streamId: req.streamId, error: String(e.message || e) });
    return fail(e);
  }
});

ipcMain.handle('comfy:probe', wrap(() => comfy.probe()));
ipcMain.handle('comfy:checkpoints', wrap(() => comfy.listCheckpoints()));
ipcMain.handle('comfy:generate', wrap((req) => comfy.generate(req)));

/* ================= 专利撰写 ================= */
ipcMain.handle('patent:fromFigures', wrap((req) => patent.fromFigures(req)));
ipcMain.handle('patent:fromDisclosure', wrap((req) => patent.fromDisclosure(req)));
ipcMain.handle('patent:claims', wrap((req) => patent.claims(req)));
ipcMain.handle('patent:fromTitle', wrap((req) => patent.fromTitle(req)));
ipcMain.handle('patent:polish', wrap((req) => patent.polish(req)));
ipcMain.handle('patent:recognizeFigure', wrap((req) => patent.recognizeFigure(req)));
ipcMain.handle('patent:makeAbstract', wrap((req) => patent.makeAbstract(req)));

/* ---------- 离线模板生成（不调用模型） ---------- */
ipcMain.handle('offline:write', wrap((req) => {
  const raw = offline.write(req);
  // 复用在线模式的后处理：补附图标记、软化编造数据
  const inj = patent.injectLabels(raw.specText, req.labels || []);
  const soft = patent.softenFabricatedNumbers(inj.text);
  const specText = soft.text;
  /* 权利要求书引用附图标记要带括号（专利法实施细则第二十二条第四款），
   * 说明书正文不带。两条路共用 injectLabels，用 bracket 分开。 */
  const claimsText = patent.injectLabels(raw.claimsText, req.labels || [], { repeat: true, bracket: true }).text;
  // 后处理可能引入新问题，成品出口再统一查一遍（不是查 raw，是查最终交付的文本）
  const defects = offline.lintOutput({ specText, claimsText, labels: req.labels || [] });
  return {
    ...raw,
    specText,
    claimsText,
    abstractText: raw.abstractText,
    defects,
    postprocess: {
      labelsAdded: inj.added,
      labelsMissed: inj.missed,
      numbersSoftened: soft.changes,
      audit: patent.auditLabels(specText, req.labels || [])
    }
  };
}));

ipcMain.handle('offline:fromFigures', wrap((req) => {
  const raw = offline.fromFigures(req);
  const inj = patent.injectLabels(raw.split.embodiment, req.labels || []);
  const text = `附图说明\n${raw.split.figureDesc}\n\n具体实施方式\n${inj.text}`;
  const defects = offline.lintOutput({ specText: text, claimsText: '', labels: req.labels || [] });
  return {
    ...raw,
    split: { figureDesc: raw.split.figureDesc, embodiment: inj.text },
    text,
    defects,
    postprocess: { labelsAdded: inj.added, labelsMissed: inj.missed }
  };
}));

/* 交底书解析预览：导入后先告诉用户读到了什么，别让它静默失败 */
ipcMain.handle('offline:parseDisclosure', wrap((req) => offline.parseDisclosure(req && req.text)));

/* ================= 检查 ================= */
ipcMain.handle('check:run', wrap((req) => checker.run(req)));

/* ================= 文档 ================= */
ipcMain.handle('docx:pickImage', wrap(async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择专利附图',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '全部支持的图', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'dwg', 'dxf'] },
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'] },
      { name: 'CAD 图纸', extensions: ['dwg', 'dxf'] }
    ]
  });
  if (r.canceled) return { canceled: true, files: [] };

  const RASTER = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'];
  const files = [];
  for (const p of r.filePaths) {
    const ext = path.extname(p).slice(1).toLowerCase();
    const name = path.basename(p);

    if (RASTER.includes(ext)) {
      const buf = fs.readFileSync(p);
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      files.push({
        kind: 'raster',
        path: p, name,
        dataUrl: `data:image/${mime};base64,${buf.toString('base64')}`,
        size: buf.length,
        warnings: []
      });
      continue;
    }

    if (cad.SUPPORTED.includes(ext)) {
      // CAD 走「解析 → SVG」，PNG 光栅化交给渲染进程 canvas（复用 figure.js 的 svgToPng）
      try {
        const res = await cad.cadToSvg(p, { targetWidth: 1800, strokeWidth: 1 });
        const warnings = [];
        if (res.unresolvedTotal > 0) {
          const names = res.unresolvedBlocks.slice(0, 5).map((b) => `「${b.name}」×${b.count}`).join('、');
          warnings.push(`本图有 ${res.unresolvedBlocks.length} 种块（共 ${res.unresolvedTotal} 处引用）未能解析：${names}${res.unresolvedBlocks.length > 5 ? ' 等' : ''}。图上的这部分内容会缺失，建议在原 CAD 里把块「炸开（EXPLODE）」后另存为 DXF 再导入。`);
        }
        if (res.errorCode && res.errorCode !== 0) {
          warnings.push(`DWG 读取过程中出现警告码 ${res.errorCode}（未处理的 CAD 自定义对象，常见于天正/浩辰等插件图纸），图形可能不完整。`);
        }
        if (!res.entityCount) {
          warnings.push('没解析出有效图元。');
        }
        files.push({
          kind: 'cad',
          path: p, name,
          ext,
          svg: res.svg,
          width: res.width,
          height: res.height,
          entityCount: res.entityCount,
          size: fs.statSync(p).size,
          warnings
        });
      } catch (e) {
        files.push({
          kind: 'cad',
          path: p, name, ext,
          svg: null,
          failed: true,
          size: 0,
          warnings: [`${name} 解析失败：${e.message}`]
        });
      }
      continue;
    }

    files.push({ kind: 'raster', path: p, name, dataUrl: '', size: 0, failed: true, warnings: [`${name}：不支持的格式`] });
  }
  return { canceled: false, files };
}));

ipcMain.handle('docx:pickDoc', wrap(async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择文档',
    properties: ['openFile'],
    filters: [{ name: 'Word 文档', extensions: ['docx'] }, { name: '文本', extensions: ['txt', 'md'] }]
  });
  if (r.canceled) return { canceled: true };
  const p = r.filePaths[0];
  const ext = path.extname(p).slice(1).toLowerCase();
  const content = ext === 'docx' ? await docs.readDocx(p) : fs.readFileSync(p, 'utf8');
  return { canceled: false, path: p, name: path.basename(p), text: content };
}));

ipcMain.handle('docx:export', wrap(async (req) => {
  const defaultName = (req.fileName || '专利文稿') + '.docx';
  const r = await dialog.showSaveDialog(win, {
    title: '导出 Word',
    defaultPath: path.join(app.getPath('documents'), defaultName),
    filters: [{ name: 'Word 文档', extensions: ['docx'] }]
  });
  if (r.canceled) return { canceled: true };

  /* 导出前把「只有 svg 没有位图」的附图补成 PNG。
     渲染进程的 canvas 转码有超时退化：窗口被遮挡时 img.onload 可能不来，
     转不出来就只留 svg。而 Word 2016 及更早版本根本不认 SVG ——
     docx 库配的兜底是 1×1 透明 PNG，Word 里显示成一块珊瑚粉占位块。
     这一步在主进程做，不依赖窗口可见性，才真正兜得住。 */
  const reqFixed = { ...req };
  if (Array.isArray(req.figures) && req.figures.length) {
    try {
      const f = await raster.fillMissingPng(req.figures);
      reqFixed.figures = f.figures;
      if (f.filled) console.log(`[导出] 附图光栅化补齐 ${f.filled} 张`);
      if (f.failed.length) {
        console.warn('[导出] 以下附图光栅化失败，将保留矢量原图：',
          f.failed.map((x) => `${x.caption}(${x.reason})`).join('；'));
      }
    } catch (e) {
      // 光栅化整体崩了也不能让导出失败，退化成原来的 SVG 路径
      console.warn('[导出] 附图光栅化异常，改用矢量原图：' + e.message);
    }
  }

  await docs.writeDocx(r.filePath, reqFixed);
  return { canceled: false, path: r.filePath };
}));

ipcMain.handle('docx:parseTemplate', wrap(async (req) => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择专利文案模板',
    properties: ['openFile'],
    filters: [{ name: 'Word 文档', extensions: ['docx'] }]
  });
  if (r.canceled) return { canceled: true };
  const p = r.filePaths[0];
  const tpl = await docs.parseTemplate(p);
  return { canceled: false, path: p, name: path.basename(p), ...tpl };
}));

ipcMain.handle('app:saveImage', wrap(async (req) => {
  const r = await dialog.showSaveDialog(win, {
    title: '保存图片',
    defaultPath: path.join(app.getPath('pictures'), req.fileName || 'image.png'),
    filters: [{ name: 'PNG', extensions: ['png'] }]
  });
  if (r.canceled) return { canceled: true };
  const b64 = String(req.dataUrl).replace(/^data:image\/\w+;base64,/, '');
  fs.writeFileSync(r.filePath, Buffer.from(b64, 'base64'));
  return { canceled: false, path: r.filePath };
}));

ipcMain.handle('shell:reveal', wrap(async (p) => {
  shell.showItemInFolder(p);
  return true;
}));

/* ================= 模板持久化 =================
 * 模板只存在内存里，关掉软件就没了——这个坑必须填。
 * 存到 userData/templates.json，与工程文件互不影响。
 */
function tplFile() {
  return path.join(app.getPath('userData'), 'templates.json');
}

function readTplStore() {
  try {
    const p = tplFile();
    if (!fs.existsSync(p)) return { templates: [], activeTemplate: null };
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      templates: Array.isArray(j.templates) ? j.templates : [],
      activeTemplate: j.activeTemplate || null
    };
  } catch (e) {
    console.error('[TPL STORE] 读取失败', e.message);
    return { templates: [], activeTemplate: null };
  }
}

function writeTplStore(data) {
  const p = tplFile();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({
    version: 1,
    savedAt: new Date().toISOString(),
    templates: data.templates || [],
    activeTemplate: data.activeTemplate || null
  }, null, 2), 'utf8');
  return p;
}

ipcMain.handle('store:loadTemplates', wrap(async () => readTplStore()));

ipcMain.handle('store:saveTemplates', wrap(async (req) => {
  const p = writeTplStore(req || {});
  return { path: p, count: (req && req.templates || []).length };
}));

/* ================= 草稿自动保存 =================
 * 用户反馈：切到别的流程再回来，刚生成的内容就没了。
 * 根因是生成结果只写进界面、没落到状态里，切页重建 DOM 自然就空了。
 *
 * 状态同步那一层在渲染进程修，这里再兜一层：把当前快照每 1.5 秒静默写盘一次，
 * 存到 userData/draft.json。这样即使软件被强杀、断电、或者用户忘了点保存，
 * 下次打开还能接上。与「工程另存为 .uwp」互不影响。
 */
function draftFile() {
  return path.join(app.getPath('userData'), 'draft.json');
}

ipcMain.handle('store:saveDraft', wrap(async (req) => {
  const p = draftFile();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(req && req.data ? req.data : {}, null, 2), 'utf8');
  return { path: p };
}));

ipcMain.handle('store:loadDraft', wrap(async () => {
  try {
    const p = draftFile();
    if (!fs.existsSync(p)) return { has: false, data: null };
    const raw = fs.readFileSync(p, 'utf8');
    const j = JSON.parse(raw);
    // 空对象不算草稿，避免每次启动都提示「恢复上次」
    const has = j && typeof j === 'object' && Object.keys(j).length > 0;
    return { has, data: has ? j : null, path: p };
  } catch (e) {
    console.error('[DRAFT] 读取失败', e.message);
    return { has: false, data: null };
  }
}));

ipcMain.handle('store:clearDraft', wrap(async () => {
  try {
    const p = draftFile();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}));

/* ================= 工程 ================= */
ipcMain.handle('project:save', wrap(async (req) => {
  const r = await dialog.showSaveDialog(win, {
    title: '保存工程',
    defaultPath: path.join(app.getPath('documents'), (req.name || '专利工程') + '.uwp'),
    filters: [{ name: '专利工程', extensions: ['uwp'] }]
  });
  if (r.canceled) return { canceled: true };
  fs.writeFileSync(r.filePath, JSON.stringify(req.data, null, 2), 'utf8');
  return { canceled: false, path: r.filePath };
}));

ipcMain.handle('project:load', wrap(async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开工程',
    properties: ['openFile'],
    filters: [{ name: '专利工程', extensions: ['uwp'] }]
  });
  if (r.canceled) return { canceled: true };
  const p = r.filePaths[0];
  return { canceled: false, path: p, data: JSON.parse(fs.readFileSync(p, 'utf8')) };
}));

ipcMain.handle('app:info', wrap(async () => ({
  version: app.getVersion(),
  userData: app.getPath('userData'),
  samples: project.sampleDir()
})));

/* ================= 内置样例 ================= */
ipcMain.handle('sample:load', wrap(async (which) => {
  if (which === 'figure') {
    return project.sampleFigure();
  }
  if (which === 'disclosure') {
    return { text: project.sampleDisclosure() };
  }
  if (which === 'labels') {
    return { labels: project.sampleLabels() };
  }
  throw new Error('未知样例: ' + which);
}));
