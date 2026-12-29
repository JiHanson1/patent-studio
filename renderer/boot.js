/* ============ 启动 ============ */
(async function boot() {
  // 顶栏按钮
  $('#btnExportAll').onclick = async () => {
    if (!S.specText) { toast('还没有说明书内容', 'er'); return; }
    try {
      const r = unwrap(await window.api.docx.export({
        fileName: (S.title || '专利文稿') + '-完整',
        title: S.title,
        specText: S.specText,
        claimsText: S.claimsText,
        abstractText: S.abstractText,
        labels: S.labels,
        kind: S.kind
      }));
      if (r.canceled) return;
      toast('已导出：' + r.path, 'ok', 7000);
      logLine('导出完整 Word: ' + r.path, 'ok');
    } catch (e) { toast('导出失败：' + e.message, 'er'); }
  };

  $('#btnSaveProj').onclick = async () => {
    try {
      const r = unwrap(await window.api.project.save({ name: S.projName, data: snapshot() }));
      if (r.canceled) return;
      toast('工程已保存：' + r.path, 'ok', 5000);
      logLine('保存工程: ' + r.path, 'ok');
    } catch (e) { toast('保存失败：' + e.message, 'er'); }
  };

  $('#btnOpenProj').onclick = async () => {
    try {
      const r = unwrap(await window.api.project.load());
      if (r.canceled) return;
      restore(r.data);
      S.projName = (r.data.projName || '已加载工程');
      refreshMetrics();
      toast('已打开工程', 'ok');
      logLine('打开工程: ' + r.path, 'ok');
    } catch (e) { toast('打开失败：' + e.message, 'er'); }
  };

  $('#btnNewProj').onclick = () => {
    if (S.specText || S.figures.length) {
      if (!confirm('当前工程有内容，新建会清空。确定？')) return;
    }
    S.title = ''; S.field = ''; S.coreIdea = ''; S.disclosure = '';
    S.specText = ''; S.claimsText = ''; S.abstractText = '';
    S.figures = []; S.labels = []; S.issues = []; S.checkStat = null;
    S.stepDone = {}; S.projName = '未命名工程';
    refreshMetrics();
    go(S.page);
    toast('已新建工程', 'ok');
    logLine('新建工程', 'ok');
  };

  // 温度滑块
  const rng = $('#rngTemp');
  rng.oninput = () => {
    const v = (+rng.value / 100);
    S.opts.temperature = v;
    $('#lblTemp').textContent = v.toFixed(2);
  };

  $('#btnReProbe').onclick = () => probeAll();

  // 使用说明
  $('#btnHelp').onclick = () => window.HELP.open();
  $('#helpClose').onclick = () => window.HELP.close();
  $('#helpMask').onclick = (e) => { if (e.target.id === 'helpMask') window.HELP.close(); };
  // 首次启动自动弹一次，让人知道这有本说明书
  try {
    if (!localStorage.getItem('ps.help.seen')) {
      setTimeout(() => window.HELP.open(), 900);
      localStorage.setItem('ps.help.seen', '1');
    }
  } catch { }
  // 模态
  $('#modalClose').onclick = () => { $('#modalMask').classList.remove('on'); modalData = null; };
  $('#modalMask').onclick = (e) => {
    if (e.target.id === 'modalMask') { $('#modalMask').classList.remove('on'); modalData = null; }
  };
  $('#modalSave').onclick = async () => {
    if (!modalData) return;
    try {
      const r = unwrap(await window.api.app.saveImage({
        dataUrl: modalData.dataUrl,
        fileName: modalData.fileName || 'figure.png'
      }));
      if (!r.canceled) toast('已保存：' + r.path, 'ok');
    } catch (e) { toast('保存失败：' + e.message, 'er'); }
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('#modalMask').classList.remove('on'); modalData = null; }
    // Ctrl+S 保存工程
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      $('#btnSaveProj').click();
    }
  });

  // 版本
  try {
    const info = unwrap(await window.api.app.info());
    $('#sbVer').textContent = 'v' + info.version;
  } catch { }

  // 初始渲染
  await loadTemplates();       // 先读已保存的模板，界面才有东西显示

  /* 恢复上次的草稿。
   *
   * 必须放在 go('title') 之前 —— 页面一旦渲染出来就是空的，
   * 事后再灌数据会残留空状态，用户看着以为没恢复。
   *
   * 注意 IPC 一律返回 {ok, data} 信封，要用 unwrap() 拆开。
   * 直接读 d.has 会永远拿到 undefined，恢复功能静默失效 —— 这个坑踩过。 */
  try {
    const d = unwrap(await window.api.store.loadDraft());
    if (d && d.has && d.data) {
      const hasContent = !!(d.data.title || d.data.specText || d.data.claimsText
        || d.data.abstractText || d.data.disclosure
        || (Array.isArray(d.data.figures) && d.data.figures.length));
      if (hasContent) {
        restore(d.data);
        S.page = 'title';
        logLine('已恢复上次未保存的草稿（' + (d.data.savedAt || '时间未知') + '）', 'ok');
        setTimeout(() => {
          toast('已恢复上次编辑的内容', 'ok', 5000);
        }, 700);
      }
    }
  } catch (e) {
    logLine('草稿恢复失败：' + (e && e.message ? e.message : e), 'wn');
  }

  go('title');
  setStatus('正在探测本地服务…', 'wait');
  await probeAll();
  const llmOk = !!S.llmProbe;
  const comfyOk = !!S.comfyProbe;
  if (llmOk && comfyOk) {
    setStatus('就绪 · 本地模型已连接', 'ok');
    toast('LMStudio 与 ComfyUI 均已连接，可离线使用', 'ok', 4200);
  } else if (llmOk) {
    setStatus('就绪 · 文本模型可用，ComfyUI 未连接', 'ok');
    toast('文本模型已连接。ComfyUI 未启动，仅影响概念草图功能', '', 4500);
  } else {
    // 没有模型不等于不能用——规则引擎可以按规范模板出草稿
    setStatus('就绪 · 离线模式（未连接模型）', 'ok');
    toast('未检测到本地模型，已启用离线模板生成：按国知局规范结构出草稿，不需要模型。质量不如模型润色，但能先用。', '', 9000);
    logLine('离线模式：生成按钮将走规则引擎，不调用模型', 'wn');
  }
})();
