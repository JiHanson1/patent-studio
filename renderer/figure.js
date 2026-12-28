/**
 * 矢量专利附图绘制引擎
 * 生成规范的黑白线稿：外框、部件、引线、标号
 * 输出 SVG 字符串，可转 PNG
 */

const Defs = {
  stroke: '#000',
  fill: 'none',
  thin: 1,
  normal: 1.4,
  thick: 2
};

/* 图元构造器 */
function svgOpen(w, h) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
}
function svgClose() { return '</svg>'; }

function rect(x, y, w, h, opt = {}) {
  const stroke = opt.stroke || Defs.stroke;
  const sw = opt.sw != null ? opt.sw : Defs.normal;
  const fill = opt.fill || 'none';
  const dash = opt.dash ? ` stroke-dasharray="${opt.dash}"` : '';
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
}

function line(x1, y1, x2, y2, opt = {}) {
  const sw = opt.sw != null ? opt.sw : Defs.normal;
  const dash = opt.dash ? ` stroke-dasharray="${opt.dash}"` : '';
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${opt.stroke || Defs.stroke}" stroke-width="${sw}"${dash}/>`;
}

function circle(cx, cy, r, opt = {}) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${opt.fill || 'none'}" stroke="${opt.stroke || Defs.stroke}" stroke-width="${opt.sw != null ? opt.sw : Defs.normal}"/>`;
}

function path(d, opt = {}) {
  const dash = opt.dash ? ` stroke-dasharray="${opt.dash}"` : '';
  return `<path d="${d}" fill="${opt.fill || 'none'}" stroke="${opt.stroke || Defs.stroke}" stroke-width="${opt.sw != null ? opt.sw : Defs.normal}"${dash}/>`;
}

function text(x, y, s, opt = {}) {
  const size = opt.size || 11;
  const anchor = opt.anchor || 'middle';
  const weight = opt.bold ? ' font-weight="600"' : '';
  return `<text x="${x}" y="${y}" font-size="${size}" font-family="Times New Roman, serif" text-anchor="${anchor}" fill="#000"${weight}>${escapeXml(s)}</text>`;
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 引线 + 标号
 * 从 (x1,y1) 指向部件，末端 (x2,y2) 落在标注位置，数字在末端
 */
function leader(x1, y1, x2, y2, no, opt = {}) {
  const size = opt.size || 11;
  const gap = opt.gap != null ? opt.gap : 8;
  // 引线
  const l = line(x1, y1, x2, y2, { sw: 0.9 });
  // 数字位置：按方向外推
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const tx = x2 + ux * gap;
  const ty = y2 + uy * gap;
  const anchor = ux > 0.25 ? 'start' : ux < -0.25 ? 'end' : 'middle';
  const t = text(tx, ty + size * 0.36, String(no), { size, anchor });
  // 小圆点
  const dot = circle(x1, y1, 1.3, { fill: '#000', sw: 0 });
  return dot + l + t;
}

/**
 * 剖面线填充
 */
function hatch(x, y, w, h, opt = {}) {
  const step = opt.step || 7;
  const sw = opt.sw || 0.6;
  const angle = opt.angle || 45;
  const id = 'h' + Math.random().toString(36).slice(2, 8);
  const p = [];
  if (angle === 45) {
    for (let i = -h; i < w; i += step) {
      const x1 = x + Math.max(0, i);
      const y1 = y + Math.max(0, -i);
      const x2 = x + Math.min(w, i + h);
      const y2 = y + Math.min(h, h - (i + h - w > 0 ? i + h - w : 0));
      p.push(line(x1, y1, x2, y2, { sw }));
    }
  }
  return `<g clip-path="url(#${id})">${p.join('')}</g>
    <defs><clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath></defs>`;
}

/**
 * 服务器机箱板卡承载件 — 主视图
 */
function drawServerChassisMain(opts = {}) {
  const W = 560, H = 440;
  const parts = [];
  const labels = opts.labels || {};

  const X = 90, Y = 70, CW = 380, CH = 290;

  // 1 机箱壳体
  parts.push(rect(X, Y, CW, CH, { sw: 2 }));
  // 内壁虚线（表示剖开）
  parts.push(rect(X + 10, Y + 10, CW - 20, CH - 20, { sw: 0.7, dash: '5 4' }));

  // 2 前面板通风孔
  for (let i = 0; i < 9; i++) {
    parts.push(circle(X + 34 + i * 38, Y + 22, 6, { sw: 0.9 }));
  }

  // 3 板卡承载架（左右两侧立柱）
  parts.push(rect(X + 26, Y + 56, 16, CH - 92, { sw: 1.4 }));
  parts.push(rect(X + CW - 42, Y + 56, 16, CH - 92, { sw: 1.4 }));

  // 4 板卡插槽（横梁，多条）
  for (let i = 0; i < 5; i++) {
    const yy = Y + 78 + i * 42;
    parts.push(rect(X + 42, yy, CW - 84, 9, { sw: 1.1 }));
    // 板卡本体
    parts.push(rect(X + 52, yy + 9, CW - 104, 22, { sw: 1 }));
    // 板上元件（小方块示意的电容）
    for (let k = 0; k < 4; k++) {
      parts.push(rect(X + 70 + k * 56, yy + 14, 12, 10, { sw: 0.7 }));
    }
  }

  // 5 导风罩（上部斜板）
  parts.push(path(`M ${X + 30} ${Y + 40} L ${X + CW - 30} ${Y + 40} L ${X + CW - 60} ${Y + 62} L ${X + 60} ${Y + 62} Z`, { sw: 1.4 }));

  // 6 散热风扇（右侧圆形）
  const fx = X + CW - 62, fy = Y + CH - 60, fr = 30;
  parts.push(circle(fx, fy, fr, { sw: 1.4 }));
  parts.push(circle(fx, fy, 6, { sw: 1 }));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const a2 = a + 0.9;
    parts.push(path(
      `M ${fx + Math.cos(a) * 7} ${fy + Math.sin(a) * 7} Q ${fx + Math.cos(a + 0.45) * 22} ${fy + Math.sin(a + 0.45) * 22} ${fx + Math.cos(a2) * 26} ${fy + Math.sin(a2) * 26}`,
      { sw: 1 }
    ));
  }

  // 7 散热齿片组（底部横向齿）
  for (let i = 0; i < 8; i++) {
    parts.push(line(X + 50 + i * 38, Y + CH - 34, X + 50 + i * 38, Y + CH - 12, { sw: 1.1 }));
  }
  parts.push(line(X + 44, Y + CH - 34, X + CW - 44, Y + CH - 34, { sw: 1.3 }));
  parts.push(line(X + 44, Y + CH - 12, X + CW - 44, Y + CH - 12, { sw: 1.3 }));

  // 引线标注
  const L = [];
  L.push(leader(X + 6, Y + CH / 2, X - 56, Y + CH / 2 - 10, labels[1] || 1));
  L.push(leader(X + 34, Y + 22, X - 56, Y + 6, labels[2] || 2));
  L.push(leader(X + 34, Y + 80, X - 58, Y + 60, labels[3] || 3));
  L.push(leader(X + 120, Y + 100, X + 130, Y - 40, labels[4] || 4));
  L.push(leader(X + 180, Y + 51, X + 240, Y + 14, labels[5] || 5));
  L.push(leader(fx, fy - fr, fx + 16, fy - fr - 40, labels[6] || 6));
  L.push(leader(X + 200, Y + CH - 23, X + 210, Y + CH + 46, labels[7] || 7));

  return svgOpen(W, H)
    + `<rect width="${W}" height="${H}" fill="#fff"/>`
    + parts.join('') + L.join('')
    + svgClose();
}

/**
 * 俯视图
 */
function drawServerChassisTop(opts = {}) {
  const W = 560, H = 400;
  const parts = [];
  const L = [];
  const labels = opts.labels || {};

  const X = 70, Y = 80, CW = 420, CH = 210;

  parts.push(rect(X, Y, CW, CH, { sw: 2 }));
  // 前部通风区
  parts.push(rect(X + 8, Y + 8, 54, CH - 16, { sw: 1, dash: '4 3' }));
  for (let i = 0; i < 7; i++) {
    parts.push(line(X + 20, Y + 22 + i * 27, X + 50, Y + 22 + i * 27, { sw: 0.9 }));
  }
  // 板卡插槽阵列（竖直）
  for (let i = 0; i < 6; i++) {
    const xx = X + 80 + i * 54;
    parts.push(rect(xx, Y + 16, 30, CH - 32, { sw: 1.1 }));
    // 板卡
    parts.push(rect(xx + 5, Y + 24, 20, CH - 48, { sw: 0.9 }));
  }
  // 风扇组（后部两个圆）
  [[X + CW - 70, Y + 55], [X + CW - 70, Y + 155]].forEach(([cx, cy]) => {
    parts.push(circle(cx, cy, 34, { sw: 1.3 }));
    parts.push(circle(cx, cy, 6, { sw: 1 }));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(line(cx + Math.cos(a) * 7, cy + Math.sin(a) * 7, cx + Math.cos(a) * 30, cy + Math.sin(a) * 30, { sw: 0.9 }));
    }
  });

  L.push(leader(X + CW / 2, Y + 2, X + CW / 2, Y - 46, labels[1] || 1));
  L.push(leader(X + 36, Y + 22, X - 40, Y + 8, labels[2] || 2));
  L.push(leader(X + 95, Y + 40, X + 100, Y - 44, labels[3] || 3));
  L.push(leader(X + 160, Y + 100, X + 190, Y + CH + 44, labels[4] || 4));
  L.push(leader(X + CW - 70, Y + 55, X + CW + 40, Y + 30, labels[6] || 6));
  L.push(leader(X + 60, Y + CH - 10, X + 60, Y + CH + 40, labels[7] || 7));

  return svgOpen(W, H) + `<rect width="${W}" height="${H}" fill="#fff"/>` + parts.join('') + L.join('') + svgClose();
}

/**
 * 局部放大图 — 板卡插槽与导风结构
 */
function drawSlotDetail(opts = {}) {
  const W = 460, H = 400;
  const parts = [];
  const L = [];
  const labels = opts.labels || {};

  // 插槽本体
  parts.push(path('M 60 300 L 60 150 L 90 120 L 390 120 L 420 150 L 420 300 Z', { sw: 2 }));
  // 卡扣
  parts.push(path('M 90 150 L 130 150 L 130 190 L 90 190 Z', { sw: 1.3 }));
  parts.push(path('M 350 150 L 390 150 L 390 190 L 350 190 Z', { sw: 1.3 }));
  // 板卡插脚
  for (let i = 0; i < 8; i++) {
    parts.push(rect(140 + i * 26, 175, 16, 55, { sw: 0.9 }));
  }
  // 弹片
  parts.push(path('M 130 205 Q 155 185 175 205', { sw: 1.2 }));
  parts.push(path('M 305 205 Q 325 185 350 205', { sw: 1.2 }));
  // 导风斜板
  parts.push(path('M 100 120 L 130 60 L 350 60 L 380 120', { sw: 1.4 }));
  // 齿片
  for (let i = 0; i < 6; i++) {
    parts.push(line(150 + i * 32, 70, 150 + i * 32, 110, { sw: 0.9 }));
  }
  // 底座
  parts.push(rect(60, 300, 360, 30, { sw: 1.6 }));

  L.push(leader(105, 165, 30, 140, labels[8] || 8));
  L.push(leader(215, 200, 215, 340, labels[9] || 9));
  L.push(leader(105, 88, 34, 60, labels[5] || 5));
  L.push(leader(215, 88, 300, 34, labels[7] || 7));
  L.push(leader(320, 185, 400, 220, labels[10] || 10));

  return svgOpen(W, H) + `<rect width="${W}" height="${H}" fill="#fff"/>` + parts.join('') + L.join('') + svgClose();
}

/**
 * 立体示意图（轴测）
 */
function drawIsometric(opts = {}) {
  const W = 600, H = 420;
  const parts = [];
  const L = [];
  const labels = opts.labels || {};

  const ox = 300, oy = 300;
  const ux = { x: 0.866, y: -0.5 };
  const uy = { x: -0.866, y: -0.5 };
  const uz = { x: 0, y: -1 };

  function iso(x, y, z) {
    return {
      x: ox + x * ux.x + y * uy.x,
      y: oy + x * ux.y + y * uy.y + z * uz.y
    };
  }
  function box(x, y, z, w, d, h, sw = 1.3) {
    const p = [
      iso(x, y, z), iso(x + w, y, z), iso(x + w, y + d, z), iso(x, y + d, z),
      iso(x, y, z + h), iso(x + w, y, z + h), iso(x + w, y + d, z + h), iso(x, y + d, z + h)
    ];
    const s = [];
    s.push(path(`M ${p[4].x} ${p[4].y} L ${p[5].x} ${p[5].y} L ${p[6].x} ${p[6].y} L ${p[7].x} ${p[7].y} Z`, { sw }));
    s.push(path(`M ${p[0].x} ${p[0].y} L ${p[1].x} ${p[1].y} L ${p[5].x} ${p[5].y} L ${p[4].x} ${p[4].y} Z`, { sw }));
    s.push(path(`M ${p[1].x} ${p[1].y} L ${p[2].x} ${p[2].y} L ${p[6].x} ${p[6].y} L ${p[5].x} ${p[5].y} Z`, { sw }));
    s.push(path(`M ${p[3].x} ${p[3].y} L ${p[2].x} ${p[2].y} L ${p[6].x} ${p[6].y} L ${p[7].x} ${p[7].y} Z`, { sw: 0.7 }));
    return s.join('');
  }

  // 壳体
  parts.push(box(0, 0, 0, 160, 110, 90, 1.8));
  // 内部板卡阵列
  for (let i = 0; i < 4; i++) {
    parts.push(box(20 + i * 30, 16, 10, 6, 78, 62, 1));
  }
  // 底部散热齿
  for (let i = 0; i < 6; i++) {
    parts.push(box(14 + i * 24, 12, -8, 12, 86, 8, 0.9));
  }
  // 顶部导风罩
  parts.push(box(4, 4, 90, 152, 102, 6, 1.2));

  const a1 = iso(80, 0, 45); L.push(leader(a1.x, a1.y, a1.x - 70, a1.y + 30, labels[1] || 1));
  const a2 = iso(50, 60, 40); L.push(leader(a2.x, a2.y, a2.x + 90, a2.y - 40, labels[3] || 3));
  const a3 = iso(78, 101, 10); L.push(leader(a3.x, a3.y, a3.x + 86, a3.y + 60, labels[7] || 7));
  const a4 = iso(80, 50, 96); L.push(leader(a4.x, a4.y, a4.x - 60, a4.y - 50, labels[5] || 5));

  return svgOpen(W, H) + `<rect width="${W}" height="${H}" fill="#fff"/>` + parts.join('') + L.join('') + svgClose();
}

/* 附图类型 → 绘制器 */
const DRAWERS = {
  main: drawServerChassisMain,
  top: drawServerChassisTop,
  detail: drawSlotDetail,
  iso: drawIsometric
};

function draw(kind, opts) {
  const fn = DRAWERS[kind] || DRAWERS.main;
  return fn(opts || {});
}

/**
 * 通用：把一份"图元描述"渲染成 SVG
 * 供手绘/自定义场景使用
 */
function renderFigure(spec) {
  const { width = 560, height = 440, items = [] } = spec || {};
  const out = [];
  items.forEach((it) => {
    switch (it.type) {
      case 'rect': out.push(rect(it.x, it.y, it.w, it.h, it)); break;
      case 'line': out.push(line(it.x1, it.y1, it.x2, it.y2, it)); break;
      case 'circle': out.push(circle(it.cx, it.cy, it.r, it)); break;
      case 'path': out.push(path(it.d, it)); break;
      case 'text': out.push(text(it.x, it.y, it.s, it)); break;
      case 'leader': out.push(leader(it.x1, it.y1, it.x2, it.y2, it.no, it)); break;
      case 'hatch': out.push(hatch(it.x, it.y, it.w, it.h, it)); break;
    }
  });
  return svgOpen(width, height) + `<rect width="${width}" height="${height}" fill="#fff"/>` + out.join('') + svgClose();
}

/**
 * SVG → PNG（通过 canvas，在渲染进程可用）
 */
async function svgToPng(svgText, scale = 2) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width * scale;
      c.height = img.height * scale;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(new Error('SVG 转 PNG 失败')); };
    img.src = url;
  });
}

window.FIG = {
  draw, renderFigure, svgToPng, DRAWERS,
  drawServerChassisMain, drawServerChassisTop, drawSlotDetail, drawIsometric
};
