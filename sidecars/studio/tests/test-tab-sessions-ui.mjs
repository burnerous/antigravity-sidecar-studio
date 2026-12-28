import assert from 'node:assert/strict';
import test from 'node:test';
import { withStudioHarness } from './studio-harness.mjs';

test('Issue #10 regression: produced docs never auto-fill tabs or auto-open, and closed tabs never resurrect on file edits', async () => {
  const doc1 = { path: '/workspace-a/spec.md', name: 'spec.md', relPath: 'spec.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 1000 };
  const doc2 = { path: '/workspace-a/app.js', name: 'app.js', relPath: 'app.js', ext: '.js', category: 'code', isDoc: false, mtimeMs: 1000 };

  await withStudioHarness(
    {
      treeByRoot: { '/workspace-a': [doc1, doc2] },
      producedDocs: [doc1, doc2],
    },
    async ({ get, bridge, setProducedDocs, triggerRefresh, savedTabPosts, flush }) => {
      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      assert.ok(get('previewStage').querySelector('#previewEmptyState'));
      assert.ok(get('welcomeRecentDocs').textContent.includes('spec.md'));
      assert.equal(get('producedDocsCountText').textContent, '2');
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), true);

      await bridge.openFile(doc1);
      await flush(30);
      assert.equal(bridge.getOpenTabs().length, 1);
      assert.equal(bridge.getState().activeFile.path, doc1.path);

      get('producedList').querySelector('.ws-tab-close').click();
      await flush(320);
      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      const lastPost = savedTabPosts[savedTabPosts.length - 1];
      assert.deepEqual(lastPost.tabs, []);
      assert.equal(lastPost.activePath, '');

      const doc3 = { path: '/workspace-a/report.md', name: 'report.md', relPath: 'report.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 5000 };
      setProducedDocs([{ ...doc1, mtimeMs: 4000 }, doc2, doc3]);
      await triggerRefresh();

      assert.deepEqual(Array.from(bridge.getOpenTabs()), []);
      assert.equal(bridge.getState().activeFile, null);
      assert.equal(get('producedDocsCountText').textContent, '3');
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), false);

      get('producedDrawerBtn').click();
      await flush(20);
      assert.equal(get('producedDocsPopover').classList.contains('is-hidden'), false);
      assert.equal(get('producedDocsDot').classList.contains('is-hidden'), true);

      const docOnlyNames = Array.from(
        get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-name'),
        (el) => el.textContent
      );
      assert.deepEqual(docOnlyNames, ['spec.md', 'report.md']);

      get('producedFilterBtn').click();
      const allNames = Array.from(
        get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-name'),
        (el) => el.textContent
      );
      assert.deepEqual(allNames, ['spec.md', 'app.js', 'report.md']);

      get('producedDocsPopoverList').querySelectorAll('.ws-tabs-popover-item')[2].click();
      await flush(30);
      assert.equal(get('producedDocsPopover').classList.contains('is-hidden'), true);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['report.md']
      );
      assert.equal(bridge.getState().activeFile.path, doc3.path);
    }
  );
});

test('Deep-link ?file= preserves restored workspace tabs and activates the deep-link target', async () => {
  const a = { path: '/workspace-a/a.md', name: 'a.md', relPath: 'a.md', ext: '.md', category: 'markdown', isDoc: true };
  const b = { path: '/workspace-a/b.md', name: 'b.md', relPath: 'b.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      deepLink: '/workspace-a/c.md',
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [a, b], activePath: a.path, found: true },
      },
    },
    async ({ bridge, previewOpens }) => {
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['a.md', 'b.md', 'c.md']
      );
      assert.equal(bridge.getState().activeFile.path, '/workspace-a/c.md');
      assert.deepEqual(previewOpens, ['/workspace-a/c.md']);
    }
  );
});

test('Hydration race protection: early manual open before GET /api/workspace/tabs resolves merges safely without clobbering', async () => {
  const savedA = { path: '/workspace-a/saved.md', name: 'saved.md', relPath: 'saved.md', ext: '.md', category: 'markdown', isDoc: true };
  const earlyB = { path: '/workspace-a/early.md', name: 'early.md', relPath: 'early.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      deferFirstTabsGet: true,
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [savedA], activePath: savedA.path, found: true },
      },
    },
    async ({ bridge, releaseFirstTabsGet, savedTabPosts, flush }) => {
      await bridge.openFile(earlyB);
      await flush(300);
      assert.equal(savedTabPosts.length, 0);

      releaseFirstTabsGet();
      await flush(320);

      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['saved.md', 'early.md']
      );
      assert.equal(bridge.getState().activeFile.path, earlyB.path);
      assert.equal(savedTabPosts.length, 1);
      assert.deepEqual(savedTabPosts[0].tabs, [savedA.path, earlyB.path]);
      assert.equal(savedTabPosts[0].activePath, earlyB.path);
    }
  );
});

test('Workspace switch loads target workspace tabs cleanly and protects unsaved dirty edits', async () => {
  const a1 = { path: '/workspace-a/a1.md', name: 'a1.md', relPath: 'a1.md', ext: '.md', category: 'markdown', isDoc: true };
  const b1 = { path: '/workspace-b/b1.md', name: 'b1.md', relPath: 'b1.md', ext: '.md', category: 'markdown', isDoc: true };

  await withStudioHarness(
    {
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: [a1], activePath: a1.path, found: true },
        '/workspace-b': { tabs: [b1], activePath: b1.path, found: true },
      },
    },
    async ({ bridge, triggerWorkspaceChange, setDirty }) => {
      assert.equal(bridge.getState().activeFile.path, a1.path);

      await triggerWorkspaceChange(['file:///workspace-b']);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['b1.md']
      );
      assert.equal(bridge.getState().activeFile.path, b1.path);

      setDirty(true);
      await triggerWorkspaceChange(['file:///workspace-a']);
      assert.equal(bridge.getState().activeFile.path, b1.path);
      assert.deepEqual(
        Array.from(bridge.getOpenTabs(), (t) => t.name),
        ['b1.md', 'a1.md']
      );
    }
  );
});

function installOverflowTabStripGeometry(window, { initialViewportWidth = 240, pillWidth = 100, gap = 6 } = {}) {
  const listEl = window.document.getElementById('producedList');
  let viewportWidth = initialViewportWidth;
  let scrollLeft = 0;
  const resizeCallbacks = [];

  window.ResizeObserver = class {
    constructor(cb) {
      this._cb = cb;
    }
    observe(target) {
      if (target === listEl) resizeCallbacks.push(this._cb);
    }
    disconnect() {
      const idx = resizeCallbacks.indexOf(this._cb);
      if (idx >= 0) resizeCallbacks.splice(idx, 1);
    }
  };

  const getPills = () => Array.from(listEl.querySelectorAll('.ws-doc-pill'));
  const totalWidth = () => {
    const n = getPills().length;
    return n > 0 ? n * pillWidth + (n - 1) * gap : 0;
  };
  const clampScroll = (val) => Math.max(0, Math.min(Math.max(0, totalWidth() - viewportWidth), Number(val) || 0));

  Object.defineProperties(listEl, {
    clientWidth: { get: () => viewportWidth, configurable: true },
    scrollWidth: { get: () => Math.max(viewportWidth, totalWidth()), configurable: true },
    scrollLeft: {
      get: () => scrollLeft,
      set: (val) => {
        scrollLeft = clampScroll(val);
      },
      configurable: true,
    },
  });
  listEl.getBoundingClientRect = () => ({ left: 0, right: viewportWidth, top: 0, bottom: 30, width: viewportWidth, height: 30 });

  const origAppend = listEl.appendChild.bind(listEl);
  listEl.appendChild = (node) => {
    const res = origAppend(node);
    if (node?.classList?.contains('ws-doc-pill')) {
      Object.defineProperty(node, 'offsetWidth', { get: () => (viewportWidth > 0 ? pillWidth : 0), configurable: true });
      node.getBoundingClientRect = () => {
        const idx = getPills().indexOf(node);
        const left = idx * (pillWidth + gap) - scrollLeft;
        const w = viewportWidth > 0 ? pillWidth : 0;
        return { left, right: left + w, top: 0, bottom: 26, width: w, height: 26 };
      };
    }
    return res;
  };

  return {
    listEl,
    setViewportWidth(nextWidth) {
      viewportWidth = nextWidth;
      for (const cb of [...resizeCallbacks]) cb();
    },
  };
}

test('Tab strip scrolls completely to newly opened deep-link tab, re-aligns if strip shrinks after load, and respects manual scroll', async () => {
  const persisted = Array.from({ length: 6 }, (_, i) => ({
    path: `/workspace-a/doc-${i + 1}.md`,
    name: `doc-${i + 1}.md`,
    relPath: `doc-${i + 1}.md`,
    ext: '.md',
    category: 'markdown',
    isDoc: true,
  }));
  let strip;

  await withStudioHarness(
    {
      deepLink: '/workspace-a/doc-7.md',
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: persisted, activePath: persisted[0].path, found: true },
      },
      beforeApp: (window) => {
        strip = installOverflowTabStripGeometry(window, { initialViewportWidth: 240, pillWidth: 100.4, gap: 6 });
      },
    },
    async ({ window, get, bridge, flush }) => {
      await flush(30);
      const activePill = () => get('producedList').querySelector('.ws-doc-pill.is-active');
      assert.ok(activePill());
      assert.equal(bridge.getState().activeFile.path, '/workspace-a/doc-7.md');

      const assertActiveFullyVisible = (msg) => {
        const listRect = strip.listEl.getBoundingClientRect();
        const pillRect = activePill().getBoundingClientRect();
        assert.ok(pillRect.left >= listRect.left - 0.01 && pillRect.right <= listRect.right + 0.01, msg);
      };

      assert.ok(strip.listEl.scrollLeft > 0, 'overflowing tab strip should scroll right to reveal new deep-link tab');
      assertActiveFullyVisible('active deep-link tab must be fully visible including right edge');

      // If trailing actions widen shortly after open (shrinking #producedList by 16px), active tab must re-align instead of clipping.
      strip.setViewportWidth(224);
      assertActiveFullyVisible('shrinking tab strip after open must re-align active tab completely');

      // Once user manually scrolls the strip, subsequent resizes must not hijack scrollLeft.
      strip.listEl.dispatchEvent(new window.Event('wheel'));
      strip.listEl.scrollLeft = 0;
      strip.setViewportWidth(210);
      assert.equal(strip.listEl.scrollLeft, 0, 'manual user scroll must stop auto-follow on resize');

      // Explicitly re-opening the active tab must scroll it back into view.
      await bridge.openFile({ path: '/workspace-a/doc-7.md', name: 'doc-7.md', relPath: 'doc-7.md', ext: '.md', category: 'markdown' });
      await flush(30);
      assertActiveFullyVisible('re-activating off-screen tab must scroll it back into view');
    }
  );
});

test('Tab strip reveals active tab after deferred 0->visible resize and after late workspace tab hydration merge', async () => {
  const persisted = Array.from({ length: 6 }, (_, i) => ({
    path: `/workspace-a/file-${i + 1}.md`,
    name: `file-${i + 1}.md`,
    relPath: `file-${i + 1}.md`,
    ext: '.md',
    category: 'markdown',
    isDoc: true,
  }));
  let strip;

  await withStudioHarness(
    {
      deferFirstTabsGet: true,
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: persisted, activePath: persisted[0].path, found: true },
      },
      beforeApp: (window) => {
        strip = installOverflowTabStripGeometry(window, { initialViewportWidth: 0, pillWidth: 100, gap: 6 });
      },
    },
    async ({ get, bridge, releaseFirstTabsGet, flush }) => {
      // Open a file while strip width is still 0 and persisted tabs have not resolved yet.
      await bridge.openFile({ path: '/workspace-a/file-7.md', name: 'file-7.md', relPath: 'file-7.md', ext: '.md', category: 'markdown' });
      await flush(20);
      assert.equal(strip.listEl.scrollLeft, 0);

      // Persisted tabs arrive and prepend 6 tabs in front of file-7.md; then pane layout becomes visible.
      releaseFirstTabsGet();
      await flush(40);
      strip.setViewportWidth(240);
      await flush(20);

      const listRect = strip.listEl.getBoundingClientRect();
      const pillRect = get('producedList').querySelector('.ws-doc-pill.is-active').getBoundingClientRect();
      assert.equal(bridge.getState().activeFile.path, '/workspace-a/file-7.md');
      assert.ok(strip.listEl.scrollLeft > 0, 'deferred resize + hydration merge must scroll to active tab');
      assert.ok(pillRect.left >= listRect.left && pillRect.right <= listRect.right);
    }
  );
});

test('Tab strip scrolls horizontally on vertical mouse wheel without interfering with trackpad, zoom, or non-overflow strips', async () => {
  const persisted = Array.from({ length: 6 }, (_, i) => ({
    path: `/workspace-a/wheel-${i + 1}.md`,
    name: `wheel-${i + 1}.md`,
    relPath: `wheel-${i + 1}.md`,
    ext: '.md',
    category: 'markdown',
    isDoc: true,
  }));
  let strip;

  const dispatchWheel = (window, el, init) => {
    const ev = new window.Event('wheel', { bubbles: true, cancelable: true });
    Object.defineProperties(ev, {
      deltaX: { value: init.deltaX ?? 0 },
      deltaY: { value: init.deltaY ?? 0 },
      deltaMode: { value: init.deltaMode ?? 0 },
      ctrlKey: { value: Boolean(init.ctrlKey) },
    });
    el.dispatchEvent(ev);
    return ev;
  };

  await withStudioHarness(
    {
      persistedTabsByWorkspace: {
        '/workspace-a': { tabs: persisted, activePath: persisted[0].path, found: true },
      },
      beforeApp: (window) => {
        strip = installOverflowTabStripGeometry(window, { initialViewportWidth: 240, pillWidth: 100, gap: 6 });
      },
    },
    async ({ window, flush }) => {
      await flush(30);
      assert.equal(strip.listEl.scrollLeft, 0);

      // Vertical wheel in pixel mode scrolls horizontally and prevents default.
      const evPixel = dispatchWheel(window, strip.listEl, { deltaY: 120, deltaMode: 0 });
      assert.equal(evPixel.defaultPrevented, true);
      assert.equal(strip.listEl.scrollLeft, 120);

      // Vertical wheel in line mode scales by line height.
      const evLine = dispatchWheel(window, strip.listEl, { deltaY: 3, deltaMode: 1 });
      assert.equal(evLine.defaultPrevented, true);
      assert.equal(strip.listEl.scrollLeft, 192);

      // Native horizontal trackpad gesture must not be hijacked.
      const evTrackpad = dispatchWheel(window, strip.listEl, { deltaX: 50, deltaY: 10, deltaMode: 0 });
      assert.equal(evTrackpad.defaultPrevented, false);
      assert.equal(strip.listEl.scrollLeft, 192);

      // Ctrl+wheel zoom gesture must not be intercepted.
      const evZoom = dispatchWheel(window, strip.listEl, { deltaY: -100, ctrlKey: true });
      assert.equal(evZoom.defaultPrevented, false);
      assert.equal(strip.listEl.scrollLeft, 192);

      // Non-overflowing strip must not intercept wheel events.
      strip.setViewportWidth(1000);
      strip.listEl.scrollLeft = 0;
      const evNoOverflow = dispatchWheel(window, strip.listEl, { deltaY: 100 });
      assert.equal(evNoOverflow.defaultPrevented, false);
      assert.equal(strip.listEl.scrollLeft, 0);
    }
  );
});
