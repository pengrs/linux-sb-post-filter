import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const manifest = await readFile(new URL('manifest.json', root), 'utf8').then(JSON.parse).catch(() => null);

test('manifest limits access to linux.sb and only requests scheduled-cleanup permission', () => {
  assert.ok(manifest, 'manifest.json must exist');
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://linux.sb/*']);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://linux.sb/*']);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
  assert.equal(manifest.background.type, 'module');
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
});

test('all manifest entry files exist and extension pages contain no remote or inline JavaScript', async () => {
  assert.ok(manifest);
  const paths = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page,
    ...manifest.content_scripts.flatMap(item => [...item.js, ...item.css])];
  for (const path of paths) await access(new URL(path, root));
  for (const page of [manifest.action.default_popup, manifest.options_ui.page]) {
    const html = await readFile(new URL(page, root), 'utf8');
    assert.doesNotMatch(html, /<script\b[^>]*>\s*[^<\s]/i);
    assert.doesNotMatch(html, /\bon[a-z]+\s*=/i);
    assert.doesNotMatch(html, /(?:src|href)=["']https?:/i);
    for (const match of html.matchAll(/(?:src|href)="([^"#]+\.(?:js|css))"/g)) await access(new URL(match[1], root));
  }
});

test('hidden post rows collapse completely and focus and touch controls are supported', async () => {
  const css = await readFile(new URL('src/content.css', root), 'utf8');
  assert.match(css, /\[data-lsb-filter-hidden="true"\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(css, /focus-visible/);
  assert.match(css, /hover:\s*none/);
});
