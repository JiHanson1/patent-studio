/**
 * CAD 图纸解析与矢量渲染
 * 支持 DXF（MIT 许可，dxf-parser）与 DWG（GPL-3.0，libredwg-web WASM）
 *
 * 设计要点：
 *  1. 一律输出 SVG 字符串，由渲染进程用 canvas 转 PNG —— 与 figure.js 的 svgToPng 复用同一条链路。
 *  2. 块（INSERT）必须递归展开并套用变换矩阵，否则图会缺东西。展开不了要如实上报，不许静默。
 *  3. 包围盒用鲁棒分位数裁剪，防止个别离群点把整张图压成针尖。
 */

const path = require('path');
const fs = require('fs');

/* ============ 通用工具 ============ */

// MTEXT / TEXT 的格式码清洗：\fSimSun|b0; \P 换行 %%d 度
function cleanText(s) {
  if (!s) return '';
  return String(s)
    .replace(/\\P/g, '\n')
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
    .replace(/\\[A-Za-z]/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%d/gi, '°')
    .replace(/%%p/gi, '±')
    .replace(/%%c/gi, 'Ø')
    .replace(/%%%/g, '%')
    .trim();
}

// 2D 仿射矩阵 [a,b,c,d,e,f]： x' = a*x + c*y + e ; y' = b*x + d*y + f
const M_ID = [1, 0, 0, 1, 0, 0];
function mMul(m, n) {
  // 先 n 后 m（m∘n）
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}
function mApply(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}
// INSERT 的变换：平移 → 旋转 → 缩放（CAD 的 OCS 顺序）
function insertMatrix(ins, base) {
  const ip = ins.insertionPoint || { x: 0, y: 0 };
  const bp = base || { x: 0, y: 0 };
  const sx = numOr(ins.xScale, 1), sy = numOr(ins.yScale, 1);
  const rot = numOr(ins.rotation, 0);
  const cos = Math.cos(rot), sin = Math.sin(rot);
  // 先把块基点移到原点，再缩放、旋转，最后平移到插入点
  let m = [sx * cos, sx * sin, -sy * sin, sy * cos, 0, 0];
  const off = mApply(m, -bp.x, -bp.y);
  m = [m[0], m[1], m[2], m[3], off.x + ip.x, off.y + ip.y];
  return m;
}
function numOr(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

/* ============ 图元收集（统一中间格式） ============ */
// 中间格式： {t:'l'|'c'|'a'|'p'|'s'|'e'|'t', ...}，坐标已应用变换

function pushLine(out, m, x1, y1, x2, y2) {
  const a = mApply(m, x1, y1), b = mApply(m, x2, y2);
  out.push({ t: 'l', x1: a.x, y1: a.y, x2: b.x, y2: b.y });
}
function pushPoly(out, m, pts, closed, bulges) {
  const q = pts.map((p) => {
    const w = mApply(m, p.x, p.y);
    return { x: w.x, y: w.y, b: 0 };
  });
  if (bulges) q.forEach((p, i) => { p.b = bulges[i] || 0; });
  out.push({ t: 'p', pts: q, closed: !!closed });
}
function pushCircle(out, m, cx, cy, r) {
  // 只考虑均匀缩放；非均匀时退化为椭圆近似
  const c = mApply(m, cx, cy);
  const ex = mApply(m, cx + r, cy), ey = mApply(m, cx, cy + r);
  const rx = Math.hypot(ex.x - c.x, ex.y - c.y);
  const ry = Math.hypot(ey.x - c.x, ey.y - c.y);
  out.push({ t: 'c', x: c.x, y: c.y, r: (rx + ry) / 2, rx, ry });
}
function pushArc(out, m, cx, cy, r, a1, a2) {
  const c = mApply(m, cx, cy);
  const ex = mApply(m, cx + r, cy);
  const sc = Math.hypot(ex.x - c.x, ex.y - c.y) / (r || 1);
  // 变换带来的额外旋转
  const rot = Math.atan2(ex.y - c.y, ex.x - c.x);
  out.push({ t: 'a', x: c.x, y: c.y, r: r * sc, a1: a1 + rot, a2: a2 + rot });
}
function pushText(out, m, x, y, s, h, rot) {
  const p = mApply(m, x, y);
  const scale = Math.hypot(m[0], m[1]) || 1;
  const mrot = Math.atan2(m[1], m[0]);
  out.push({ t: 't', x: p.x, y: p.y, s: cleanText(s), h: h * scale, rot: rot + mrot });
}

/* ============ DWG（libredwg-web） ============ */

let _libredwg = null;
function wasmDir() {
  // 打包后与本模块的相对位置不变：app/src/cad.js → app/node_modules/...
  const p = path.join(__dirname, '..', 'node_modules', '@mlightcad', 'libredwg-web', 'wasm') + path.sep;
  return p;
}
async function getLibredwg() {
  if (_libredwg) return _libredwg;
  const dir = wasmDir();
  const entry = path.join(__dirname, '..', 'node_modules', '@mlightcad', 'libredwg-web', 'dist', 'libredwg-web.js');
  if (!fs.existsSync(entry)) throw new Error('DWG 解析组件缺失（libredwg-web 未随包安装）');
  if (!fs.existsSync(path.join(dir, 'libredwg-web.wasm'))) throw new Error('DWG 解析组件缺失（libredwg-web.wasm 未找到）');
  // 该包是 ESM，主进程是 CommonJS，只能用动态 import；file:// URL 保证 Windows 路径可用
  const url = 'file:///' + entry.replace(/\\/g, '/');
  const mod = await import(url);
  _libredwg = await mod.LibreDwg.create(dir);
  _libredwg.__Dwg_File_Type = mod.Dwg_File_Type;
  return _libredwg;
}

function dwgBlocks(lib, db) {
  const BR = db.tables && db.tables.BLOCK_RECORD;
  const list = Array.isArray(BR) ? BR : Object.values(BR || {});
  const map = new Map();
  for (const b of list) {
    if (b && b.name) map.set(b.name, b);
  }
  return map;
}

/**
 * 递归展开实体。返回 {geoms, stats}
 * stats.unresolvedBlocks: [{name, count}] 未能解析的块
 */
function walkDwgEntities(lib, ents, blocks, m, out, stats, depth, visiting) {
  if (depth > 8) return;
  for (const e of ents) {
    if (!e || e.isVisible === false) continue;
    // 图层关闭的跳过
    try {
      switch (e.type) {
        case 'LINE':
          if (e.startPoint && e.endPoint) pushLine(out, m, e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y);
          break;
        case 'CIRCLE':
          if (e.center) pushCircle(out, m, e.center.x, e.center.y, e.radius);
          break;
        case 'ARC':
          if (e.center) pushArc(out, m, e.center.x, e.center.y, e.radius, e.startAngle || 0, e.endAngle || Math.PI * 2);
          break;
        case 'LWPOLYLINE':
        case 'POLYLINE2D':
        case 'POLYLINE':
          if (e.vertices && e.vertices.length) {
            const verts = normPolyVerts(e.vertices);
            pushPoly(out, m, verts, isClosedFlag(e.flag), verts.map((v) => v.bulge || 0));
          }
          break;
        case 'SPLINE': {
          const pts = (e.controlPoints && e.controlPoints.length >= 2)
            ? e.controlPoints
            : ((e.fitPoints && e.fitPoints.length >= 2) ? e.fitPoints : null);
          if (pts) {
            const q = pts.map((p) => { const w = mApply(m, p.x, p.y); return { x: w.x, y: w.y }; });
            out.push({ t: 's', pts: q });
          }
          break;
        }
        case 'ELLIPSE': {
          const c = e.center, ax = e.majorAxisEndPoint;
          if (c && ax) {
            const r = Math.hypot(ax.x, ax.y);
            const ratio = numOr(e.axisRatio, 1);
            const p = mApply(m, c.x, c.y);
            const eb = mApply(m, c.x + ax.x, c.y + ax.y);
            const rot = Math.atan2(eb.y - p.y, eb.x - p.x);
            out.push({ t: 'e', x: p.x, y: p.y, r, rx: r, ry: r * ratio, rot });
          }
          break;
        }
        case 'TEXT':
          if (e.startPoint) pushText(out, m, e.startPoint.x, e.startPoint.y, e.text, numOr(e.textHeight, 2), numOr(e.rotation, 0));
          break;
        case 'MTEXT':
          if (e.insertionPoint) pushText(out, m, e.insertionPoint.x, e.insertionPoint.y, e.text, numOr(e.textHeight, 2), numOr(e.rotation, 0));
          break;
        case 'SOLID':
        case 'TRACE': {
          const pts = [e.firstCorner, e.secondCorner, e.thirdCorner, e.fourthCorner].filter(Boolean);
          if (pts.length >= 3) pushPoly(out, m, pts, true);
          break;
        }
        case 'POINT': {
          const p = e.position || e.startPoint;
          if (p) {
            const c = mApply(m, p.x, p.y);
            const s = 1;
            pushLine(out, m, c.x - s, c.y, c.x + s, c.y);
            pushLine(out, m, c.x, c.y - s, c.x, c.y + s);
          }
          break;
        }
        case 'INSERT': {
          const name = e.name;
          const blk = blocks.get(name);
          if (!blk || !blk.entities || !blk.entities.length) {
            stats.unresolved.set(name, (stats.unresolved.get(name) || 0) + 1);
            break;
          }
          if (visiting.has(name)) break;   // 防循环引用
          const nm = mMul(m, insertMatrix(e, blk.basePoint));
          visiting.add(name);
          walkDwgEntities(lib, blk.entities, blocks, nm, out, stats, depth + 1, visiting);
          visiting.delete(name);
          break;
        }
        case 'DIMENSION':
          // 标注不参与专利附图，跳过（其几何由块展开或匿名块承载）
          break;
        default:
          stats.otherTypes.add(e.type);
          break;
      }
    } catch (_) { /* 单个实体异常不影响整图 */ }
  }
}

function normPolyVerts(vertices) {
  // libredwg 的 POLYLINE 可能是 {vertices:[{x,y}]} 或带 bulge
  return vertices.map((v) => ({ x: numOr(v.x, 0), y: numOr(v.y, 0), bulge: numOr(v.bulge, 0) }));
}
function isClosedFlag(flag) { return !!(numOr(flag, 0) & 1); }

/* ============ DXF（dxf-parser） ============ */

function dxfToGeoms(entities, blocks, m, out, stats, depth, visiting) {
  if (depth > 8) return;
  for (const e of entities || []) {
    if (!e) continue;
    try {
      switch (e.type) {
        case 'LINE':
          pushLine(out, m, e.vertices[0].x, e.vertices[0].y, e.vertices[1].x, e.vertices[1].y);
          break;
        case 'CIRCLE':
          pushCircle(out, m, e.center.x, e.center.y, e.radius);
          break;
        case 'ARC':
          pushArc(out, m, e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle);
          break;
        case 'LWPOLYLINE':
        case 'POLYLINE': {
          // dxf-parser: vertices 里 bulge 可能是 [{bulge}] 或顶点属性
          const verts = (e.vertices || []).map((v) => ({
            x: v.x, y: v.y,
            bulge: typeof v.bulge === 'number' ? v.bulge : (Array.isArray(v.bulge) && v.bulge[0] ? v.bulge[0].value : 0)
          }));
          if (verts.length) pushPoly(out, m, verts, e.shape === true || (numOr(e.flags, 0) & 1), verts.map((v) => v.bulge));
          break;
        }
        case 'ELLIPSE': {
          const c = e.center || { x: 0, y: 0 };
          const ax = e.majorAxisEndPoint || { x: 1, y: 0 };
          const r = Math.hypot(ax.x, ax.y);
          const p = mApply(m, c.x, c.y);
          const eb = mApply(m, c.x + ax.x, c.y + ax.y);
          out.push({
            t: 'e', x: p.x, y: p.y, r, rx: r, ry: r * numOr(e.axisRatio, 1),
            rot: Math.atan2(eb.y - p.y, eb.x - p.x),
            a1: numOr(e.startAngle, 0), a2: numOr(e.endAngle, Math.PI * 2)
          });
          break;
        }
        case 'SPLINE': {
          const pts = (e.controlPoints && e.controlPoints.length >= 2)
            ? e.controlPoints
            : ((e.fitPoints && e.fitPoints.length >= 2) ? e.fitPoints : null);
          if (pts) {
            const q = pts.map((p) => { const w = mApply(m, p.x, p.y); return { x: w.x, y: w.y }; });
            out.push({ t: 's', pts: q });
          }
          break;
        }
        case 'TEXT': {
          const p = e.startPoint || e.position || { x: 0, y: 0 };
          pushText(out, m, p.x, p.y, e.text, numOr(e.textHeight, 2), numOr(e.rotation, 0));
          break;
        }
        case 'MTEXT': {
          const p = e.position || e.startPoint || { x: 0, y: 0 };
          pushText(out, m, p.x, p.y, e.text, numOr(e.textHeight, 2), numOr(e.rotation, 0));
          break;
        }
        case 'SOLID':
        case 'TRACE': {
          const pts = (e.vertices || []).filter(Boolean);
          if (pts.length >= 3) pushPoly(out, m, pts, true);
          break;
        }
        case 'INSERT': {
          const blk = blocks[e.name] || (e.name ? blocks[String(e.name).toUpperCase()] : null);
          if (!blk || !blk.entities || !blk.entities.length) {
            stats.unresolved.set(e.name, (stats.unresolved.get(e.name) || 0) + 1);
            break;
          }
          if (visiting.has(e.name)) break;
          const nm = mMul(m, insertMatrix({
            insertionPoint: e.position || { x: 0, y: 0 },
            xScale: numOr(e.xScale, 1),
            yScale: numOr(e.yScale, 1),
            rotation: numOr(e.rotation, 0)
          }, blk.position || { x: 0, y: 0 }));
          visiting.add(e.name);
          dxfToGeoms(blk.entities, blocks, nm, out, stats, depth + 1, visiting);
          visiting.delete(e.name);
          break;
        }
        case 'DIMENSION':
          break;
        default:
          stats.otherTypes.add(e.type);
          break;
      }
    } catch (_) { /* 忽略个别坏实体 */ }
  }
}

/* ============ 包围盒（鲁棒） ============ */

function computeBBox(geoms) {
  const xs = [], ys = [];
  const acc = (x, y) => { if (isFinite(x) && isFinite(y)) { xs.push(x); ys.push(y); } };
  for (const g of geoms) {
    if (g.t === 'l') { acc(g.x1, g.y1); acc(g.x2, g.y2); }
    else if (g.t === 'c') { acc(g.x - g.rx, g.y - g.ry); acc(g.x + g.rx, g.y + g.ry); }
    else if (g.t === 'a') { acc(g.x - g.r, g.y - g.r); acc(g.x + g.r, g.y + g.r); }
    else if (g.t === 'p' || g.t === 's') for (const p of g.pts) acc(p.x, p.y);
    else if (g.t === 'e') { acc(g.x - g.rx, g.y - g.ry); acc(g.x + g.rx, g.y + g.ry); }
    else if (g.t === 't') acc(g.x, g.y);
  }
  if (!xs.length) return null;
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const q = (a, f) => a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * f)))];
  // 显著离群（比如只剩 1-2 个点跑到极远）时用 0.5%~99.5% 分位裁剪
  const spanX = xs[xs.length - 1] - xs[0], spanY = ys[ys.length - 1] - ys[0];
  const cx1 = q(xs, 0.005), cx2 = q(xs, 0.995);
  const cy1 = q(ys, 0.005), cy2 = q(ys, 0.995);
  const trimX = (cx2 - cx1) * 1.6 < spanX;
  const trimY = (cy2 - cy1) * 1.6 < spanY;
  return {
    xmin: trimX ? cx1 : xs[0], xmax: trimX ? cx2 : xs[xs.length - 1],
    ymin: trimY ? cy1 : ys[0], ymax: trimY ? cy2 : ys[ys.length - 1],
    trimmed: trimX || trimY
  };
}

/* ============ SVG 渲染 ============ */

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function arcPath(cx, cy, r, a1, a2, box, TX, TY, sc) {
  // 已在屏幕坐标系里算，注意 Y 翻转导致角度取反
  let d = a2 - a1;
  while (d <= 0) d += Math.PI * 2;
  const p1x = TX(cx + r * Math.cos(a1)), p1y = TY(cy + r * Math.sin(a1));
  const p2x = TX(cx + r * Math.cos(a2)), p2y = TY(cy + r * Math.sin(a2));
  const rr = (r * sc).toFixed(3);
  if (d >= Math.PI * 2 - 1e-9) {
    // 整圆用两条弧拼，避免 A 命令退化
    return `M${(p1x - r * sc).toFixed(2)},${p1y.toFixed(2)}a${rr},${rr} 0 1,0 ${(2 * r * sc).toFixed(2)},0a${rr},${rr} 0 1,0 ${(-2 * r * sc).toFixed(2)},0`;
  }
  const large = d > Math.PI ? 1 : 0;
  return `M${p1x.toFixed(2)},${p1y.toFixed(2)}A${rr},${rr} 0 ${large},0 ${p2x.toFixed(2)},${p2y.toFixed(2)}`;
}

/**
 * geoms → SVG
 * @param {object} opts { headless, strokeWidth, targetWidth }
 */
function geomsToSvg(geoms, opts = {}) {
  if (!geoms.length) return null;
  const bbox = computeBBox(geoms);
  if (!bbox) return null;
  const w = Math.max(1e-6, bbox.xmax - bbox.xmin);
  const h = Math.max(1e-6, bbox.ymax - bbox.ymin);
  const targetW = numOr(opts.targetWidth, 1600);
  const padRatio = 0.02;
  const sc = (targetW * (1 - padRatio * 2)) / w;
  const pad = targetW * padRatio;
  const W = Math.round(w * sc + pad * 2);
  const H = Math.round(h * sc + pad * 2);
  const ox = pad - bbox.xmin * sc;
  const oy = pad - bbox.ymin * sc;
  const TX = (x) => x * sc + ox;
  const TY = (y) => (H - (y * sc + oy));   // CAD 的 Y 向上，SVG 的 Y 向下

  const paths = [];   // 统一进一条 path，线宽一致、渲染快
  const ellipses = [];
  const texts = [];

  for (const g of geoms) {
    if (g.t === 'l') {
      paths.push(`M${TX(g.x1).toFixed(2)},${TY(g.y1).toFixed(2)}L${TX(g.x2).toFixed(2)},${TY(g.y2).toFixed(2)}`);
    } else if (g.t === 'c') {
      const rx = (g.rx || g.r) * sc, ry = (g.ry || g.r) * sc;
      const cx = TX(g.x), cy = TY(g.y);
      ellipses.push(`<ellipse cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" rx="${rx.toFixed(2)}" ry="${ry.toFixed(2)}"/>`);
    } else if (g.t === 'a') {
      paths.push(arcPath(g.x, g.y, g.r, g.a1, g.a2, bbox, TX, TY, sc));
    } else if (g.t === 'p') {
      if (!g.pts.length) continue;
      let d = `M${TX(g.pts[0].x).toFixed(2)},${TY(g.pts[0].y).toFixed(2)}`;
      let prev = g.pts[0];
      for (let i = 1; i < g.pts.length; i++) {
        const p = g.pts[i];
        if (prev.b) {
          // bulge → 圆弧（简化：按弦长与圆心角近似）
          const dx = p.x - prev.x, dy = p.y - prev.y;
          const chord = Math.hypot(dx, dy);
          const th = Math.atan(prev.b) * 2;
          const rad = Math.abs(th) < 1e-9 ? 0 : chord / (2 * Math.sin(Math.abs(th) / 2));
          if (rad > 0) {
            const sweep = prev.b > 0 ? 1 : 0;   // Y 翻转后 sweep 方向相反
            d += `A${(rad * sc).toFixed(2)},${(rad * sc).toFixed(2)} 0 0,${sweep === 1 ? 0 : 1} ${TX(p.x).toFixed(2)},${TY(p.y).toFixed(2)}`;
          } else {
            d += `L${TX(p.x).toFixed(2)},${TY(p.y).toFixed(2)}`;
          }
        } else {
          d += `L${TX(p.x).toFixed(2)},${TY(p.y).toFixed(2)}`;
        }
        prev = p;
      }
      if (g.closed) d += 'Z';
      paths.push(d);
    } else if (g.t === 's') {
      const pts = g.pts.map((p) => [TX(p.x), TY(p.y)]);
      if (pts.length < 2) continue;
      // Catmull-Rom 转三次贝塞尔，让样条平滑（否则折线感很重）
      let d = `M${pts[0][0].toFixed(2)},${pts[0][1].toFixed(2)}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i - 1] || pts[i];
        const p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
        const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
        const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        d += `C${c1[0].toFixed(2)},${c1[1].toFixed(2)} ${c2[0].toFixed(2)},${c2[1].toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
      }
      paths.push(d);
    } else if (g.t === 'e') {
      const rx = g.rx * sc, ry = g.ry * sc;
      const cx = TX(g.x), cy = TY(g.y);
      const deg = -(g.rot || 0) * 180 / Math.PI;
      ellipses.push(`<ellipse cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" rx="${rx.toFixed(2)}" ry="${ry.toFixed(2)}" transform="rotate(${deg.toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})"/>`);
    } else if (g.t === 't') {
      const fs2 = Math.max(3, Math.min(200, (g.h || 2) * sc));
      const lines = String(g.s).split('\n');
      const cx = TX(g.x), cy = TY(g.y);
      // CAD 文字以基线左下为插入点；SVG 的 y 是基线
      lines.forEach((ln, i) => {
        const dy = -i * fs2 * 1.2;
        texts.push(`<text x="${cx.toFixed(2)}" y="${(cy + dy).toFixed(2)}" font-size="${fs2.toFixed(1)}" font-family="SimSun,宋体,serif" fill="#000">${esc(ln)}</text>`);
      });
    }
  }

  const sw = numOr(opts.strokeWidth, 1);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
    `<g fill="none" stroke="#000000" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">`
  ];
  if (paths.length) parts.push(`<path d="${paths.join(' ')}"/>`);
  if (ellipses.length) parts.push(ellipses.join(''));
  parts.push('</g>');
  if (texts.length) parts.push(texts.join(''));
  parts.push('</svg>');
  return { svg: parts.join(''), width: W, height: H, bbox, geoms: geoms.length };
}

/* ============ 对外接口 ============ */

async function parseDwg(buf) {
  const lib = await getLibredwg();
  const FT = lib.__Dwg_File_Type || { DWG: 0, DXF: 1 };
  const dwg = lib.dwg_read_data(new Uint8Array(buf), FT.DWG);
  const db = lib.convert(dwg);
  const errCode = (dwg && typeof dwg.error === 'number') ? dwg.error : 0;
  const blocks = dwgBlocks(lib, db);
  const stats = { unresolved: new Map(), otherTypes: new Set() };
  const out = [];
  walkDwgEntities(lib, db.entities || [], blocks, M_ID, out, stats, 0, new Set());
  // 释放 WASM 内存
  try { if (lib.dwg_free) lib.dwg_free(db); } catch (_) {}
  return { geoms: out, blocks: blocks.size, stats, errCode };
}

function parseDxf(buf) {
  const DxfParser = require('dxf-parser');
  const parser = new DxfParser();
  const text = buf.toString('utf8');
  const dxf = parser.parseSync(text);
  if (!dxf) throw new Error('DXF 解析失败，文件可能已损坏或版本过旧');
  const blocks = {};
  for (const [k, v] of Object.entries(dxf.blocks || {})) {
    blocks[k] = v;
    blocks[String(k).toUpperCase()] = v;
  }
  const stats = { unresolved: new Map(), otherTypes: new Set() };
  const out = [];
  dxfToGeoms(dxf.entities || [], blocks, M_ID, out, stats, 0, new Set());
  const namedBlocks = Object.keys(dxf.blocks || {}).length;
  return { geoms: out, blocks: namedBlocks, stats, errCode: 0 };
}

/**
 * 解析 CAD 文件为 SVG
 * @param {string} filePath
 * @param {object} opts { targetWidth, strokeWidth }
 * @returns {Promise<{svg,width,height,stats}>}
 */
async function cadToSvg(filePath, opts = {}) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const buf = fs.readFileSync(filePath);
  if (!buf.length) throw new Error('文件是空的');

  let res;
  if (ext === 'dwg') {
    res = await parseDwg(buf);
  } else if (ext === 'dxf') {
    res = parseDxf(buf);
  } else {
    throw new Error('不支持的格式：' + ext + '（仅支持 dwg / dxf）');
  }

  if (!res.geoms.length) {
    throw new Error('没解析出任何图形。该文件可能是空图、图纸空间全在布局里、或由不兼容的 CAD 插件（如天正）加密生成。');
  }

  const rendered = geomsToSvg(res.geoms, { targetWidth: opts.targetWidth || 1600, strokeWidth: opts.strokeWidth || 1 });
  if (!rendered) throw new Error('图形无法渲染（坐标异常）');

  const unresolvedBlocks = [...res.stats.unresolved.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return {
    svg: rendered.svg,
    width: rendered.width,
    height: rendered.height,
    entityCount: res.geoms.length,
    blockCount: res.blocks,
    unresolvedBlocks,
    unresolvedTotal: unresolvedBlocks.reduce((s, x) => s + x.count, 0),
    otherTypes: [...res.stats.otherTypes],
    errorCode: res.errCode
  };
}

module.exports = {
  cadToSvg, geomsToSvg, computeBBox,
  parseDwg, parseDxf,
  cleanText,
  SUPPORTED: ['dwg', 'dxf']
};
