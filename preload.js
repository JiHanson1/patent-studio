const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, payload) => ipcRenderer.invoke(ch, payload);

contextBridge.exposeInMainWorld('api', {
  llm: {
    listModels: (opts) => invoke('llm:listModels', opts),
    probe: (opts) => invoke('llm:probe', opts),
    chat: (req) => invoke('llm:chat', req),
    chatStream: (req) => invoke('llm:chatStream', req),
    onDelta: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('llm:delta', h);
      return () => ipcRenderer.removeListener('llm:delta', h);
    }
  },
  comfy: {
    probe: () => invoke('comfy:probe'),
    checkpoints: () => invoke('comfy:checkpoints'),
    generate: (req) => invoke('comfy:generate', req)
  },
  patent: {
    fromFigures: (req) => invoke('patent:fromFigures', req),
    fromDisclosure: (req) => invoke('patent:fromDisclosure', req),
    claims: (req) => invoke('patent:claims', req),
    fromTitle: (req) => invoke('patent:fromTitle', req),
    polish: (req) => invoke('patent:polish', req),
    recognizeFigure: (req) => invoke('patent:recognizeFigure', req),
    makeAbstract: (req) => invoke('patent:makeAbstract', req)
  },
  check: {
    run: (req) => invoke('check:run', req)
  },
  offline: {
    write: (req) => invoke('offline:write', req),
    fromFigures: (req) => invoke('offline:fromFigures', req),
    parseDisclosure: (req) => invoke('offline:parseDisclosure', req)
  },
  store: {
    loadTemplates: () => invoke('store:loadTemplates'),
    saveTemplates: (req) => invoke('store:saveTemplates', req),
    saveDraft: (req) => invoke('store:saveDraft', req),
    loadDraft: () => invoke('store:loadDraft'),
    clearDraft: () => invoke('store:clearDraft')
  },
  docx: {
    pickImage: () => invoke('docx:pickImage'),
    pickDoc: () => invoke('docx:pickDoc'),
    export: (req) => invoke('docx:export', req),
    parseTemplate: (req) => invoke('docx:parseTemplate', req)
  },
  app: {
    saveImage: (req) => invoke('app:saveImage', req),
    reveal: (p) => invoke('shell:reveal', p),
    info: () => invoke('app:info')
  },
  project: {
    save: (req) => invoke('project:save', req),
    load: () => invoke('project:load')
  },
  sample: {
    load: (which) => invoke('sample:load', which)
  }
});
