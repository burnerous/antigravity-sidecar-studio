import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const readPublic = (rel) => readFileSync(join(PUBLIC_DIR, rel), 'utf8');
const cloneJson = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function evalScript(win, code, filename) {
  win.eval(`${code}\n//# sourceURL=${filename}`);
}

test('xlsx-viewer restores scrollTop/scrollLeft even with active searchQuery and consumes them once', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div><div id="tb"></div></body></html>', {
    runScripts: 'outside-only',
  });
  try {
    const { window } = dom;
    window.XLSX = {
      read: () => ({
        SheetNames: ['Sheet1', 'Sheet2'],
        Sheets: { Sheet1: { '!ref': 'A1:B3' }, Sheet2: { '!ref': 'A1:B2' } },
      }),
      utils: {
        sheet_to_json: (ws) =>
          ws['!ref'] === 'A1:B3'
            ? [
                ['H1', 'H2'],
                ['alpha', 'beta'],
                ['alpha2', 'gamma'],
              ]
            : [
                ['H1', 'H2'],
                ['v1', 'v2'],
              ],
        decode_range: (ref) => ({ s: { r: 0, c: 0 }, e: { r: ref === 'A1:B3' ? 2 : 1, c: 1 } }),
        encode_cell: ({ r, c }) => `${String.fromCharCode(65 + c)}${r + 1}`,
        encode_col: (c) => String.fromCharCode(65 + c),
        sheet_to_csv: () => 'H1,H2\nalpha,beta\n',
      },
    };
    window.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
    evalScript(window, readPublic('i18n.js'), 'i18n.js');
    evalScript(window, readPublic('shared.js'), 'shared.js');
    evalScript(window, readPublic('previewers/xlsx-viewer.js'), 'xlsx-viewer.js');

    const stageEl = window.document.getElementById('stage');
    const toolbarEl = window.document.getElementById('tb');
    const ctrl = await window.WSModules.renderXlsxPreview({
      file: { path: '/ws/book.xlsx', name: 'book.xlsx', mtimeMs: 1, canSave: false },
      stageEl,
      toolbarEl,
      prevState: { activeSheet: 'Sheet1', searchQuery: 'alpha', scrollTop: 320, scrollLeft: 140 },
    });

    const scrollEl = stageEl.querySelector('.ws-xlsx-scroll');
    assert.ok(scrollEl);
    assert.equal(scrollEl.scrollTop, 320);
    assert.equal(scrollEl.scrollLeft, 140);
    assert.equal(ctrl.getState().scrollLeft, 140);
    assert.equal(ctrl.getState().searchQuery, 'alpha');

    // Switching sheet after scroll must NOT snap back to old prevState coordinates
    scrollEl.scrollTop = 0;
    scrollEl.scrollLeft = 0;
    const sheetButtons = stageEl.querySelectorAll('.ws-sheet-tab');
    assert.equal(sheetButtons.length, 2);
    sheetButtons[1].click();
    assert.equal(scrollEl.scrollTop, 0);
    assert.equal(scrollEl.scrollLeft, 0);
    ctrl.destroy();
  } finally {
    dom.window.close();
  }
});

test('video-viewer guards early switch, flags decode error, and prioritizes jumpToAnchor over pending seek', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div><div id="tb"></div></body></html>', {
    runScripts: 'outside-only',
  });
  try {
    const { window } = dom;
    window.HTMLMediaElement.prototype.pause = () => {};
    window.HTMLMediaElement.prototype.load = () => {};
    evalScript(window, readPublic('i18n.js'), 'i18n.js');
    evalScript(window, readPublic('shared.js'), 'shared.js');
    evalScript(window, readPublic('previewers/video-viewer.js'), 'video-viewer.js');

    const stageEl = window.document.getElementById('stage');
    const toolbarEl = window.document.getElementById('tb');
    const ctrl = await window.WSModules.renderVideoPreview({
      file: { path: '/ws/demo.mp4', name: 'demo.mp4', mtimeMs: 1, size: 1024 },
      stageEl,
      toolbarEl,
      prevState: { currentTime: 45, playbackRate: 1.5, muted: true, loop: true },
    });

    // Before loadedmetadata fires, getState() preserves pendingSeekTime (45s) instead of overwriting with 0
    assert.equal(ctrl.getState().currentTime, 45);
    assert.equal(ctrl.getState().playbackRate, 1.5);
    assert.equal(ctrl.isError(), false);

    const video = stageEl.querySelector('video');
    Object.defineProperty(video, 'duration', { value: 120, configurable: true });
    Object.defineProperty(video, 'readyState', { value: 0, configurable: true });

    // Anchor jump while readyState === 0 updates pendingSeekTime immediately (no reset to 0)
    ctrl.jumpToAnchor({ timeSec: 12 });
    assert.equal(ctrl.getState().currentTime, 12);

    // Non-false-positive anchor precedence: readyState > 0 seeks immediately to 22,
    // then firing loadedmetadata must NOT overwrite currentTime back to 45 or 12.
    Object.defineProperty(video, 'readyState', { value: 1, configurable: true });
    ctrl.jumpToAnchor({ timeSec: 22 });
    assert.equal(video.currentTime, 22);
    video.dispatchEvent(new window.Event('loadedmetadata'));
    assert.equal(video.currentTime, 22);
    assert.equal(ctrl.getState().currentTime, 22);
    assert.equal(ctrl.getState().muted, true);
    assert.equal(ctrl.getState().loop, true);

    // Decode error marks controller unhealthy and returns null state
    video.dispatchEvent(new window.Event('error'));
    assert.equal(ctrl.isError(), true);
    assert.equal(ctrl.getState(), null);
    ctrl.destroy();
  } finally {
    dom.window.close();
  }
});

test('text-viewer getState captures and restores editorScrollTop and splitPreviewScrollTop', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div><div id="tb"></div></body></html>', {
    runScripts: 'outside-only',
  });
  try {
    const { window } = dom;
    window.fetch = async () => ({
      ok: true,
      headers: { get: () => '' },
      text: async () => '# Title\n\nline 2\n',
    });
    window.WSCompactChrome = { mountFontControls: () => () => {} };
    window.marked = { parse: (s) => `<p>${s}</p>` };
    window.DOMPurify = { sanitize: (s) => s };
    evalScript(window, readPublic('i18n.js'), 'i18n.js');
    evalScript(window, readPublic('shared.js'), 'shared.js');
    evalScript(window, readPublic('previewers/text-viewer.js'), 'text-viewer.js');

    const stageEl = window.document.getElementById('stage');
    const toolbarEl = window.document.getElementById('tb');
    const ctrl = await window.WSModules.renderTextOrImagePreview({
      file: { path: '/ws/note.md', name: 'note.md', ext: '.md', category: 'markdown', canSave: true },
      stageEl,
      toolbarEl,
      onSaveFile: async () => ({ success: true }),
      prevState: { mdMode: 'split', scrollTop: 10, editorScrollTop: 77, splitPreviewScrollTop: 88 },
    });

    const ed = stageEl.querySelector('.ws-text-editor');
    const panes = stageEl.querySelectorAll('.ws-editor-pane');
    assert.equal(ed.scrollTop, 77);
    assert.equal(panes[1].scrollTop, 88);

    ed.scrollTop = 123;
    panes[1].scrollTop = 234;
    const saved = ctrl.getState();
    assert.equal(saved.editorScrollTop, 123);
    assert.equal(saved.splitPreviewScrollTop, 234);
    ctrl.destroy();
  } finally {
    dom.window.close();
  }
});

test('pptx-viewer retains pending pdfState during conversion and clears stale scrollTop on slide change', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div><div id="tb"></div></body></html>', {
    runScripts: 'outside-only',
  });
  try {
    const { window } = dom;
    let passedPdfPrevState = null;
    let resolveConvert = null;
    let resolveMount = null;
    const goToPageCalls = [];
    const zipEntries = {
      'ppt/presentation.xml':
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/></Relationships>',
      'ppt/slides/slide1.xml': '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
      'ppt/slides/slide2.xml': '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
      'ppt/slides/slide3.xml': '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
    };
    window.JSZip = {
      loadAsync: async () => ({
        files: Object.fromEntries(Object.entries(zipEntries).map(([k, v]) => [k, { async: async () => v }])),
        file: (path) => (zipEntries[path] ? { async: async () => zipEntries[path] } : null),
      }),
    };
    window.fetch = async (url) => {
      if (String(url).includes('/api/doc/convert')) {
        await new Promise((resolve) => {
          resolveConvert = resolve;
        });
        return {
          ok: true,
          json: async () => ({ mode: 'pdf', pdfUrl: '/api/doc/pdf/mock', engine: 'cache' }),
        };
      }
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
    };
    evalScript(window, readPublic('i18n.js'), 'i18n.js');
    evalScript(window, readPublic('shared.js'), 'shared.js');
    window.WSModules = window.WSModules || {};
    window.WSModules.mountPdfUrl = async (opts) => {
      passedPdfPrevState = cloneJson(opts.prevState);
      await new Promise((resolve) => {
        resolveMount = resolve;
      });
      return {
        goToPage: (p) => goToPageCalls.push(p),
        getState: () => ({ page: opts.prevState.page, zoomMode: 'custom', customScale: 1.5, scrollTop: 90, slideContinuous: true }),
        destroy: () => Promise.resolve(),
      };
    };
    evalScript(window, readPublic('previewers/pptx-viewer.js'), 'pptx-viewer.js');
    window.ResizeObserver = class { observe() {} disconnect() {} };

    const ctrl = await window.WSModules.renderPptxPreview({
      file: { path: '/ws/deck.pptx', name: 'deck.pptx', ext: '.pptx', category: 'pptx', canSave: false },
      stageEl: window.document.getElementById('stage'),
      toolbarEl: window.document.getElementById('tb'),
      prevState: {
        slideIndex: 0,
        userLockedMode: 'auto',
        pdfState: { zoomMode: 'custom', customScale: 1.5, scrollTop: 1800, slideContinuous: true, page: 1 },
      },
    });

    // While background conversion is still pending, getState() retains pending pdfState
    assert.deepEqual(cloneJson(ctrl.getState().pdfState), {
      zoomMode: 'custom',
      customScale: 1.5,
      scrollTop: 1800,
      slideContinuous: true,
      page: 1,
    });

    // User jumps to slide 3 (index 2) before PDF mounts -> stale scrollTop must be cleared
    ctrl.jumpToAnchor({ slideIndex: 2 });
    resolveConvert?.();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.deepEqual(passedPdfPrevState, {
      zoomMode: 'custom',
      customScale: 1.5,
      scrollTop: 0,
      slideContinuous: true,
      page: 3,
    });

    // While mountPdfUrl() is still in flight (pdfCtrl is null), user jumps to slide 2 (index 1).
    // Once mountPdfUrl resolves, goToPage(2) must reconcile the mounted PDF viewer.
    ctrl.jumpToAnchor({ slideIndex: 1 });
    resolveMount?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(goToPageCalls, [2]);
    ctrl.destroy();
  } finally {
    dom.window.close();
  }
});

test('pdf-viewer single-slide mode captures and restores slideStageEl.scrollTop once', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div><div id="tb"></div></body></html>', {
    runScripts: 'outside-only',
  });
  try {
    const { window } = dom;
    window.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
    window.ResizeObserver = class { observe() {} disconnect() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.HTMLCanvasElement.prototype.getContext = () => ({
      setTransform() {},
      clearRect() {},
      drawImage() {},
    });
    window.pdfjsLib = {
      GlobalWorkerOptions: {},
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getOutline: async () => null,
          getPage: async () => ({
            getViewport: ({ scale }) => ({ width: 400 * scale, height: 300 * scale }),
            getTextContent: async () => ({ items: [], styles: {} }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }),
          }),
          destroy: async () => {},
        }),
        destroy: () => Promise.resolve(),
      }),
      renderTextLayer: () => ({ promise: Promise.resolve(), cancel() {} }),
    };
    evalScript(window, readPublic('i18n.js'), 'i18n.js');
    evalScript(window, readPublic('shared.js'), 'shared.js');
    evalScript(window, readPublic('previewers/pdf-viewer.js'), 'pdf-viewer.js');

    const stageEl = window.document.getElementById('stage');
    const toolbarEl = window.document.getElementById('tb');
    const ctrl = await window.WSModules.mountPdfUrl({
      url: '/api/doc/pdf/mock',
      stageEl,
      toolbarEl,
      mode: 'slide',
      prevState: { page: 1, zoomMode: 'custom', customScale: 1.5, scrollTop: 210, slideContinuous: false },
    });

    const slideStage = stageEl.querySelector('.ws-slide-stage');
    assert.ok(slideStage);
    assert.equal(slideStage.scrollTop, 210);
    assert.equal(ctrl.getState().scrollTop, 210);

    slideStage.scrollTop = 345;
    assert.equal(ctrl.getState().scrollTop, 345);
    ctrl.destroy();
  } finally {
    dom.window.close();
  }
});
