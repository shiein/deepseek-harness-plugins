import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createModuleMapScanner } from '../host/module-map-scanner.js';

async function discover(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'bf-static-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const scanner = createModuleMapScanner({
    execReadonly: async () => {
      throw Error('no cli');
    },
  });
  const discovery = await scanner.discover(root);
  return Object.fromEntries(discovery.entries.map((entry) => [entry.file, entry]));
}

test('separate mounted React pages share a file without losing siblings or counting imports twice', async (t) => {
  const files = await discover(t, {
    'src/App.jsx': [
      "import {OverviewPage, CabinetPage, AuditPage} from './pages/Overview.jsx';",
      "const ServerWorkspacePage = React.lazy(() => import('./designer/Workspace.jsx').then(m => ({default:m.ServerWorkspacePage})));",
      'function App() {return <>{id === 1 && <OverviewPage/>}{id === 2 ? <CabinetPage/> : null}',
      '{id === 3 ? <AuditPage/> : null}{active ? <ServerWorkspacePage/> : <OverviewPage/>}</>}',
    ].join('\n'),
    'src/pages/Overview.jsx': [
      'function OverviewPage(){return <main/>}',
      'function CabinetPage(){return <main/>}',
      'function AuditPage(){return <main/>}',
      'export { OverviewPage, CabinetPage, AuditPage };',
    ].join('\n'),
    'src/designer/Workspace.jsx': 'export function ServerWorkspacePage(){return <main/>}',
    'src/components/DownloadCard.tsx': 'export function DownloadCard(){return <a>Download</a>}',
    'src/components/ReviewPanel.tsx': 'export function ReviewPanel(){return <div/>}',
    'src/electron/main.ts': "import { app } from 'electron'; app.whenReady().then(boot)",
  });
  const pages = Object.values(files).flatMap((e) =>
    (e.uiEntries ?? []).filter((u) => u.kind === 'page').map((u) => [e.file, u.name]),
  );
  assert.deepEqual(
    pages.sort(),
    [
      ['src/pages/Overview.jsx', 'OverviewPage'],
      ['src/pages/Overview.jsx', 'CabinetPage'],
      ['src/pages/Overview.jsx', 'AuditPage'],
      ['src/designer/Workspace.jsx', 'ServerWorkspacePage'],
    ].sort(),
  );
  assert.ok(files['src/components/ReviewPanel.tsx'].uiEntries.some((x) => x.kind === 'panel'));
});

test('Go net/http method routes and embedded HTML have concrete evidence and skip unrelated bundles', async (t) => {
  const files = await discover(t, {
    'main.go':
      'package app\nfunc setup(){mux.HandleFunc("GET /api/pay", a.pay); mux.HandleFunc("POST /api/save", a.save)}',
    'admin/embed.go': 'package admin\nimport "embed"\n//go:embed dist\nvar Assets embed.FS',
    'admin/dist/index.html': '<!doctype html><title>管理</title><main></main>',
    'admin/dist/assets/asset.js': 'console.log("generated")',
    'worker/embed.go': 'package worker\nimport "embed"\n//go:embed dist\nvar Templates embed.FS',
    'worker/dist/template.txt': 'plain text',
  });
  assert.deepEqual(
    files['main.go'].apiEndpoints.map(({ method, path }) => [method, path]),
    [
      ['GET', '/api/pay'],
      ['POST', '/api/save'],
    ],
  );
  assert.ok(files['admin/dist/index.html']?.uiEntries.some((x) => x.kind === 'page'));
  assert.equal(files['admin/dist/assets/asset.js'], undefined);
  assert.ok(!files['worker/embed.go'].uiEntries?.some((x) => x.kind === 'embedded_ui'));
});

test('router records belong to the actual Vue view and carry dynamic parameters', async (t) => {
  const files = await discover(t, {
    'src/router.ts':
      "export const routes=[{path:'/orders/:id',component:()=>import('./views/Orders.vue')},{path:'/home',component:()=>import('./views/Home.vue')}]",
    'src/views/Home.vue': '<template><main>Home</main></template>',
    'src/views/Orders.vue': '<template><main>Orders</main></template>',
  });
  const orders = files['src/views/Orders.vue'].uiEntries.filter((x) => x.kind === 'page');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].route, '/orders/:id');
  assert.deepEqual(orders[0].dynamicParams, ['id']);
  assert.ok(!files['src/router.ts'].uiEntries?.some((x) => x.kind === 'page' && x.realEntry));
});

test('Vue @ imports bind to the local src tree and keep route parameters across apps', async (t) => {
  const files = await discover(t, {
    'admin/src/router/index.ts':
      "export const routes = [{path:'/order/:id',component:()=>import('@/views/Order.vue')}]",
    'admin/src/views/Order.vue': '<template><main>Admin</main></template>',
    'shop/src/views/Order.vue': '<template><main>Shop</main></template>',
  });
  const admin = files['admin/src/views/Order.vue'].uiEntries[0];
  assert.deepEqual(admin.dynamicParams, ['id']);
  assert.equal(files['shop/src/views/Order.vue'].uiEntries[0].route, undefined);
});
