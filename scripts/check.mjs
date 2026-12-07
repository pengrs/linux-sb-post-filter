import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = new URL('../', import.meta.url);
const sourceFiles = ['popup.js', 'options.js', ...(await readdir(new URL('src/', root))).filter(name => name.endsWith('.js')).map(name => `src/${name}`)];
for (const name of sourceFiles) {
  const result = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(name, root))], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `语法检查失败：${name}\n`);
    process.exit(1);
  }
}
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ['alarms']);
assert.deepEqual(manifest.host_permissions, ['https://linux.sb/*']);
console.log(`语法检查通过：${sourceFiles.length} 个 JavaScript 文件；Manifest V3 权限检查通过。`);
