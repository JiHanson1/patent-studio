/**
 * SVG → PNG 光栅化（主进程侧，离屏渲染）
 *
 * 为什么必须在主进程有这条路：
 * 渲染进程里 FIG.svgToPng 靠 canvas 转，窗口不可见/被遮挡时 img.onload 可能永远不来，
 * 超时后附图就只剩 svg 字段。而 Word 2013（本机 15.0）根本不认 SVG ——
 * docx 库给 svg 图配的 fallback 是 1×1 透明 PNG，Word 拿到就是一块珊瑚粉占位块。
 * 也就是说：渲染进程一旦漏转，用户手里的正式文档里四张图全变成粉块，而且没有任何报错。
 *
 * 实现上踩过三个坑，都记在这里免得再踩：
 *
 * ① 不能每张图开一个窗口 —— 连续 destroy/load 会 ERR_FAILED，第三张直接卡死。
 *    所以复用一个常驻离屏窗口。
 * ② 不能用 capturePage 出图 —— 它抓的是窗口可见区域，而 BrowserWindow 会被
 *    限制在屏幕工作区内（1920×1080 屏最多开 1920×1032）；传 rect 也照样被裁。
 *    想要 2400px 的图根本拿不到，实测四张图全被压成 1920×1032、比例还全乱。
 *    改为：在离屏页面里用 canvas 画，toDataURL 取 base64 —— 这条路径不碰窗口尺寸，
 *    想要多大就多大，比例由代码保证。
 * ③ 不能改旧 <img> 的 src 换图 —— 那个元素的 complete / naturalWidth 还留着
 *    上一张的完成状态，同一个 tick 里查会立刻判定「已完成」，抓到的还是上一张。
 *    四张附图全变成第一张，且不报错。所以每次新建元素。
 */

const { BrowserWindow, app } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

/* 离屏画布尺寸。只为给 canvas 一个足够大的落点，跟屏幕分辨率无关 ——
   真正的输出尺寸由 canvas.width/height 决定。 */
const CANVAS = 1200;

let _win = null;
let _page = '';
let _busy = Promise.resolve(); // 串行闸门：共用同一个窗口，必须排队

function ensureWin() {
  if (_win && !_win.isDestroyed()) return Promise.resolve(_win);

  _win = new BrowserWindow({
    show: false,
    width: CANVAS,
    height: CANVAS,
    useContentSize: true,
    webPreferences: { offscreen: true, sandbox: false, contextIsolation: true, nodeIntegration: false }
  });

  _page = path.join(os.tmpdir(), `ps-raster-host-${process.pid}.html`);
  fs.writeFileSync(_page, `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;padding:0;background:#fff;overflow:hidden}</style>
<body></body>`, 'utf8');

  return _win.loadFile(_page).then(() => _win);
}

/**
 * 把一份 SVG 文本渲染成 PNG buffer。
 * @param {string} svg  SVG 源码
 * @param {object} opt  { width, height, scale }
 * @returns {Promise<Buffer>}
 */
function svgToPngBuffer(svg, opt = {}) {
  const run = () => _rasterOne(svg, opt);
  const p = _busy.then(run, run);
  _busy = p.catch(() => {});
  return p;
}

async function _rasterOne(svg, opt) {
  const src = String(svg || '');
  if (!/<svg[\s>]/i.test(src)) throw new Error('不是有效的 SVG');

  const scale = Number(opt.scale) > 0 ? Number(opt.scale) : 2;

  let w = Number(opt.width) || readSize(src, 'width');
  let h = Number(opt.height) || readSize(src, 'height');
  if ((!w || !h) && /viewBox/i.test(src)) {
    const vb = src.match(/\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
    if (vb) { w = w || Number(vb[1]); h = h || Number(vb[2]); }
  }
  if (!w || !h) { w = 800; h = 600; }

  /* 目标像素尺寸。上限 3200 —— 打印 300dpi 的 A4 也就 2480px，
     再大只是徒增文件体积。比例始终跟随原图，不拉不变形。 */
  const MAXPX = 3200;
  let outW = Math.round(w * scale);
  let outH = Math.round(h * scale);
  const over = Math.max(outW / MAXPX, outH / MAXPX);
  if (over > 1) { outW = Math.round(outW / over); outH = Math.round(outH / over); }
  outW = Math.max(1, outW);
  outH = Math.max(1, outH);

  const win = await ensureWin();

  const b64 = Buffer.from(src, 'utf8').toString('base64');
  const dataUrl = 'data:image/svg+xml;base64,' + b64;

  /* 在页面里用 canvas 画：解码 → 绘制 → toDataURL。
     整段跑在一个 Promise 里，失败/超时都返回状态字符串，不在主进程侧瞎等。 */
  const res = await win.webContents.executeJavaScript(
    `new Promise((resolve) => {
       const img = new Image();
       let done = false;
       const fin = (v) => { if (done) return; done = true; resolve(v); };

       img.onload = () => {
         try {
           const c = document.createElement('canvas');
           c.width = ${outW};
           c.height = ${outH};
           const g = c.getContext('2d');
           // 专利附图是黑白线稿，先铺白底，避免透明背景打印出来是灰的
           g.fillStyle = '#fff';
           g.fillRect(0, 0, ${outW}, ${outH});
           g.drawImage(img, 0, 0, ${outW}, ${outH});
           // PNG 无损，线稿必须无损 —— JPEG 会在字符边缘出彩边
           fin(c.toDataURL('image/png'));
         } catch (e) {
           fin('ERR:' + e.message);
         }
       };
       img.onerror = () => fin('ERR:decode');
       img.src = ${JSON.stringify(dataUrl)};
       setTimeout(() => fin('ERR:timeout'), 8000);
     })`
  );

  if (typeof res !== 'string' || !res.startsWith('data:image/png;base64,')) {
    throw new Error(res === 'ERR:timeout' ? 'SVG 渲染超时'
      : res === 'ERR:decode' ? 'SVG 解码失败'
      : String(res || '光栅化失败'));
  }

  const png = Buffer.from(res.replace(/^data:image\/png;base64,/, ''), 'base64');
  if (!png || png.length < 200) throw new Error('光栅化结果为空');
  return png;
}

/** 从 SVG 标签里读某个属性（width="820" / width="820px"） */
function readSize(svg, attr) {
  const m = svg.match(new RegExp('\\b' + attr + '\\s*=\\s*["\']?\\s*([\\d.]+)', 'i'));
  return m ? Number(m[1]) : 0;
}

/** 用完就关，别把离屏窗口留到进程退出时 */
function close() {
  try { if (_win && !_win.isDestroyed()) _win.destroy(); } catch (e) { /* 已销毁 */ }
  _win = null;
  try { if (_page && fs.existsSync(_page)) fs.unlinkSync(_page); } catch (e) { /* 忽略 */ }
}

/**
 * 批量给「只有 svg 没有 dataUrl」的附图补 PNG。
 *
 * 单张失败不抛错，把失败原因记在返回里，让调用方决定是报错还是照旧导出。
 *
 * @param {Array} figures  [{ dataUrl, svg, w, h, ... }]
 * @returns {Promise<{ figures: Array, filled: number, failed: Array }>}
 */
async function fillMissingPng(figures) {
  const list = Array.isArray(figures) ? figures.slice() : [];
  const failed = [];
  let filled = 0;

  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (!f) continue;
    const hasPng = f.dataUrl && /^data:image\/(png|jpe?g|gif|bmp);base64,/i.test(f.dataUrl);
    if (hasPng) continue;
    if (!f.svg || !/<svg[\s>]/i.test(f.svg)) continue;

    try {
      const png = await svgToPngBuffer(f.svg, { scale: 3, width: f.w, height: f.h });
      list[i] = { ...f, dataUrl: 'data:image/png;base64,' + png.toString('base64') };
      filled++;
    } catch (e) {
      failed.push({ index: i, caption: f.caption || f.name || `图${i + 1}`, reason: e.message });
    }
  }

  close();
  return { figures: list, filled, failed };
}

app.on('will-quit', close);

module.exports = { svgToPngBuffer, fillMissingPng, close, CANVAS };
