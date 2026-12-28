import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { withStudioHarness } from './studio-harness.mjs';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const readPublic = (rel) => readFileSync(join(PUBLIC_DIR, rel), 'utf8');
const cloneJson = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function evalScript(win, code, filename) {
  win.eval(`${code}\n//# sourceURL=${filename}`);
}

test('createViewStateCache: normalizes Windows/UNC keys, keeps POSIX case-sensitive, deep-clones, and evicts LRU', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
  try {
    const { window } = dom;
    evalScript(window, readPublic('shared.js'), 'shared.js');
    evalScript(window, readPublic('view-state-cache.js'), 'view-state-cache.js');

    const cache = window.WSModules.createViewStateCache({ maxEntries: 3 });
    assert.equal(cache.size(), 0);
    assert.equal(cache.get('C:\\ws\\a.pdf'), null);

    // Ignore null / non-object snapshots
    cache.set('C:\\ws\\a.pdf', null);
    cache.set('C:\\ws\\a.pdf', 'bad');
    assert.equal(cache.size(), 0);

    // Nested snapshot cloning protects cached state from mutation
    const original = { page: 5, pdfState: { zoomMode: 'custom', customScale: 1.5, scrollTop: 320 } };
    cache.set('C:\\ws\\a.pdf', original);
    original.pdfState.scrollTop = 9999;

    const readA = cache.get('c:/ws/a.pdf');
    assert.equal(readA.page, 5);
    assert.equal(readA.pdfState.scrollTop, 320);
    readA.pdfState.customScale = 0.5;
    assert.equal(cache.get('C:/ws/a.pdf').pdfState.customScale, 1.5);

    // Equivalent UNC paths (backslash vs forward slash & case) share one entry
    cache.set('\\\\SERVER\\Share\\Report.pdf', { page: 4 });
    assert.equal(cache.get('//server/share/report.pdf').page, 4);
    assert.equal(cache.get('//SERVER/Share/Report.pdf').page, 4);

    // POSIX single-slash paths remain case-sensitive
    cache.set('/ws/File.md', { scrollTop: 100 });
    assert.equal(cache.get('/ws/file.md'), null);
    assert.equal(cache.size(), 3);

    // Touching Windows a.pdf promotes it to MRU; inserting new item evicts oldest (UNC)
    assert.equal(cache.get('c:/ws/a.pdf').page, 5);
    cache.set('/ws/extra.md', { scrollTop: 20 });
    assert.equal(cache.size(), 3);
    assert.equal(cache.has('//SERVER/Share/Report.pdf'), false);
    assert.equal(cache.get('/ws/File.md').scrollTop, 100);
    assert.equal(cache.get('/ws/extra.md').scrollTop, 20);
    assert.equal(cache.get('c:/ws/a.pdf').page, 5);

    assert.equal(cache.delete('c:/ws/a.pdf'), true);
    assert.equal(cache.size(), 2);
    cache.clear();
    assert.equal(cache.size(), 0);
  } finally {
    dom.window.close();
  }
});

test('Tab switching preserves/restores state, closing keeps cache for reopen, and stale async opens do not clobber', async () => {
  const docA = { path: '/workspace-a/a.pdf', name: 'a.pdf', relPath: 'a.pdf', ext: '.pdf', category: 'pdf', isDoc: true, mtimeMs: 100 };
  const docB = { path: '/workspace-a/b.md', name: 'b.md', relPath: 'b.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 100 };
  const docSlow = { path: '/workspace-a/slow.pdf', name: 'slow.pdf', relPath: 'slow.pdf', ext: '.pdf', category: 'pdf', isDoc: true, mtimeMs: 100 };
  const liveStates = {
    [docA.path]: { page: 7, scrollTop: 420, zoomMode: 'custom', customScale: 1.25 },
    [docB.path]: { mdMode: 'split', scrollTop: 180, editorScrollTop: 95, splitPreviewScrollTop: 110 },
  };
  const receivedPrevStates = [];
  let releaseSlow = null;

  await withStudioHarness(
    {
      treeByRoot: { '/workspace-a': [docA, docB, docSlow] },
      beforeApp(window) {
        const makeCtrl = (ctx) => {
          receivedPrevStates.push({ path: ctx.file.path, prevState: cloneJson(ctx.prevState) });
          return {
            tag: ctx.file.path,
            getState: () => ({ ...(liveStates[ctx.file.path] || { page: 1 }) }),
            isDirty: () => false,
            destroy() {},
          };
        };
        window.WSModules = {
          ...(window.WSModules || {}),
          renderPdfPreview: async (ctx) => {
            if (ctx.file.path === docSlow.path) {
              await new Promise((resolve) => {
                releaseSlow = resolve;
              });
            }
            return makeCtrl(ctx);
          },
          renderTextOrImagePreview: async (ctx) => makeCtrl(ctx),
        };
      },
    },
    async ({ get, bridge, flush }) => {
      await bridge.openFile(docA);
      await flush(20);
      assert.equal(receivedPrevStates[0].prevState, null);

      liveStates[docA.path] = { page: 12, scrollTop: 880, zoomMode: 'fit', customScale: 1.0 };
      await bridge.openFile(docB);
      await flush(20);
      assert.equal(receivedPrevStates[1].path, docB.path);
      assert.equal(receivedPrevStates[1].prevState, null);

      await bridge.openFile(docA);
      await flush(20);
      assert.deepEqual(receivedPrevStates[2].prevState, { page: 12, scrollTop: 880, zoomMode: 'fit', customScale: 1.0 });

      // Close B then A (last tab -> closePreviewToEmpty), reopen A -> still restored
      liveStates[docA.path] = { page: 19, scrollTop: 1500, zoomMode: 'custom', customScale: 1.4 };
      const closeButtons = get('producedList').querySelectorAll('.ws-tab-close');
      closeButtons[1].click();
      await flush(20);
      get('producedList').querySelector('.ws-tab-close').click();
      await flush(20);
      assert.equal(bridge.getState().activeFile, null);

      await bridge.openFile(docA);
      await flush(20);
      assert.deepEqual(receivedPrevStates[3].prevState, { page: 19, scrollTop: 1500, zoomMode: 'custom', customScale: 1.4 });

      // Delayed open of slow.pdf superseded by B -> B stays active when slow.pdf resolves
      const slowPromise = bridge.openFile(docSlow);
      await flush(10);
      await bridge.openFile(docB);
      await flush(20);
      releaseSlow?.();
      await slowPromise;
      await flush(20);
      assert.equal(bridge.getState().activeFile.path, docB.path);
      assert.equal(bridge.getState().activeController.tag, docB.path);
    }
  );
});

test('Same-file healthy/dirty click is no-op, direct error retry works, and controller isError blocks no-op', async () => {
  const docA = { path: '/workspace-a/a.md', name: 'a.md', relPath: 'a.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 100 };
  const events = [];
  let shouldThrow = false;
  let dirtyFlag = false;
  let errorFlag = false;
  let stateA = { mdMode: 'rendered', scrollTop: 300 };

  await withStudioHarness(
    {
      treeByRoot: { '/workspace-a': [docA] },
      beforeApp(window) {
        window.WSModules = {
          ...(window.WSModules || {}),
          renderTextOrImagePreview: async (ctx) => {
            events.push({ path: ctx.file.path, prevState: cloneJson(ctx.prevState) });
            if (shouldThrow) throw new Error('transient read error');
            return {
              getState: () => ({ ...stateA }),
              isDirty: () => dirtyFlag,
              isError: () => errorFlag,
              destroy() {},
            };
          },
        };
      },
    },
    async ({ get, bridge, flush }) => {
      await bridge.openFile(docA);
      await flush(20);
      assert.equal(events.length, 1);

      // Healthy same-file click (even when dirty) -> no-op, no confirm dialog or reload
      dirtyFlag = true;
      get('producedList').querySelector('.ws-doc-pill').click();
      await bridge.openFile(docA);
      await flush(20);
      assert.equal(events.length, 1);
      dirtyFlag = false;

      // Explicit refresh reloads with latest state
      stateA = { mdMode: 'split', scrollTop: 555 };
      get('previewRefreshBtn').click();
      await flush(20);
      assert.equal(events.length, 2);
      assert.deepEqual(events[1].prevState, { mdMode: 'split', scrollTop: 555 });

      // Error on A -> direct retry (without switching to another file) works and restores prior good state
      shouldThrow = true;
      await bridge.openFile(docA, { forceReload: true });
      await flush(20);
      assert.equal(events.length, 3);
      assert.equal(bridge.getState().activePreviewError, true);

      shouldThrow = false;
      await bridge.openFile(docA);
      await flush(20);
      assert.equal(events.length, 4);
      assert.deepEqual(events[3].prevState, { mdMode: 'split', scrollTop: 555 });

      // Controller reporting isError() => true blocks healthy no-op and allows retry
      errorFlag = true;
      await bridge.openFile(docA);
      await flush(20);
      assert.equal(events.length, 5);
    }
  );
});

test('Workspace switch clears cache immediately and does not re-capture old file even if tabs hydration fails', async () => {
  const docA = { path: '/workspace-a/a.md', name: 'a.md', relPath: 'a.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 100 };
  const docA2 = { path: '/workspace-a/a2.md', name: 'a2.md', relPath: 'a2.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 100 };
  const docC = { path: '/workspace-b/c.md', name: 'c.md', relPath: 'c.md', ext: '.md', category: 'markdown', isDoc: true, mtimeMs: 100 };
  const events = [];
  let failTabsGet = false;

  await withStudioHarness(
    {
      treeByRoot: { '/workspace-a': [docA, docA2], '/workspace-b': [docC] },
      persistedTabsByWorkspace: {
        '/workspace-b': { tabs: [docC], activePath: docC.path, found: true },
      },
      beforeApp(window) {
        const origFetch = window.fetch;
        window.fetch = async (url, init) => {
          if (failTabsGet && String(url).includes('/api/workspace/tabs') && (!init?.method || init.method === 'GET')) {
            return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
          }
          return origFetch(url, init);
        };
        window.WSModules = {
          ...(window.WSModules || {}),
          renderTextOrImagePreview: async (ctx) => {
            events.push({ path: ctx.file.path, prevState: cloneJson(ctx.prevState) });
            return {
              getState: () =>
                ctx.file.path === docA.path
                  ? { mdMode: 'split', scrollTop: 777 }
                  : ctx.file.path === docA2.path
                    ? { mdMode: 'edit', scrollTop: 333 }
                    : { mdMode: 'rendered', scrollTop: 42 },
              isDirty: () => false,
              destroy() {},
            };
          },
        };
      },
    },
    async ({ bridge, triggerWorkspaceChange, flush }) => {
      // Seed docA into the cache before switching workspaces (via opening docA2)
      await bridge.openFile(docA);
      await flush(20);
      await bridge.openFile(docA2);
      await flush(20);
      assert.equal(events.length, 2);

      // Switch to workspace-b while tabs hydration fails with HTTP 500
      failTabsGet = true;
      await triggerWorkspaceChange(['file:///workspace-b']);
      await flush(40);

      // Directly reopen seeded docA inside workspace-b -> cache must already be cleared
      await bridge.openFile(docA, { forceReload: true });
      await flush(20);
      const reopenedA = events.filter((e) => e.path === docA.path).at(-1);
      assert.equal(reopenedA.prevState, null);

      // Reopen outgoing docA2 inside workspace-b -> must NOT have been re-captured during switch
      await bridge.openFile(docA2, { forceReload: true });
      await flush(20);
      const reopenedA2 = events.filter((e) => e.path === docA2.path).at(-1);
      assert.equal(reopenedA2.prevState, null);
    }
  );
});
