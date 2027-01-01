'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {update} = require('../shipping-helper-update.js');
const release = require('../shipping-helper-1.2.11.json');
const hash = s => createHash('sha256').update(s.replace(/\r\n/g, '\n')).digest('hex');
const names = ['order.js', 'packing.js', 'manifest.json'];
const manifest = version => JSON.stringify({manifest_version:3, name:'柚子樂器－蝦皮貨運單列印', version, permissions:['storage']});
const old = {'manifest.json': manifest('1.2.10'), 'order.js':'a\r\nb\r\n', 'packing.js':'old'};
const latest = {'manifest.json': manifest('1.2.11'), 'order.js':'c\nd\n', 'packing.js':'new'};
function bundle() {
  return {files: names.map(name => ({name, text:latest[name], before:hash(old[name]), after:hash(latest[name])})).reverse()};
}
function folder(input = old, fail = () => false) {
  const data = {...input}, writes = [];
  return {
    data, writes,
    async getFileHandle(name, {create = false} = {}) {
      if (!(name in data)) {
        if (!create) throw new DOMException('missing', 'NotFoundError');
        data[name] = '';
      }
      return {
        async getFile() { return new Blob([data[name]]); },
        async createWritable() {
          let staged;
          return {
            async write(bytes) { staged = new TextDecoder().decode(bytes); },
            async abort() {},
            async close() {
              if (fail(name, staged, data)) throw new Error('write failure');
              writes.push(name);
              data[name] = staged;
            }
          };
        }
      };
    }
  };
}

test('backs up all files first, accepts CRLF, writes manifest last and skips repeated updates', async () => {
  const dir = folder();
  assert.equal(await update(dir, bundle()), true);
  assert.deepEqual(dir.writes, [...names.map(n => n + '.1.2.10.bak'), ...names]);
  for (const name of names) {
    assert.equal(dir.data[name], latest[name]);
    assert.equal(dir.data[name + '.1.2.10.bak'], old[name]);
  }
  assert.equal(await update(dir, bundle()), false);
  assert.equal(dir.writes.length, 6);
});

test('checks the actual release manifest and all payload hashes without touching the installed extension', async () => {
  const dir = folder(Object.fromEntries(release.files.map(f => [f.name, f.text])));
  assert.equal(await update(dir, release), false);
  assert.deepEqual(dir.writes, []);
});

test('unknown source, missing file, wrong extension, bad update or arbitrary filename cannot start writes', async () => {
  for (const change of [
    (d) => delete d.data['manifest.json'],
    (d) => d.data['packing.js'] = 'custom',
    (d,p) => { d.data['manifest.json'] = manifest('1.2.9'); p.files[0].before = hash(d.data['manifest.json']); },
    (d,p) => p.files[0].text += ' ',
    (d,p) => p.files[2].name = '../order.js',
    (d,p) => { const f = p.files[0]; f.text = f.text.replace('柚子樂器', 'other'); f.after = hash(f.text); },
    (d,p) => { const f = p.files[0]; f.text = f.text.replace('storage', 'tabs'); f.after = hash(f.text); }
  ]) {
    const dir = folder(), pkg = bundle();
    change(dir, pkg);
    await assert.rejects(update(dir, pkg));
    assert.deepEqual(dir.writes, []);
  }
});

test('preserves a conflicting backup and never writes installed files', async () => {
  const dir = folder({...old,'packing.js.1.2.10.bak':'other'});
  await assert.rejects(update(dir, bundle()), /備份/);
  assert.equal(dir.data['packing.js.1.2.10.bak'], 'other');
  for (const n of names) assert.equal(dir.data[n], old[n]);
});

test('restores originals in reverse order on failed manifest commit', async () => {
  const dir = folder(old, name => name === 'manifest.json');
  await assert.rejects(update(dir, bundle()), /撤回/);
  assert.deepEqual(dir.writes.slice(-4), ['order.js','packing.js','packing.js','order.js']);
  for (const n of names) assert.equal(dir.data[n], old[n]);
});

test('does not overwrite edits made during a failed update', async () => {
  const dir = folder(old, (name, value, data) => {
    if (name !== 'packing.js') return false;
    data['order.js'] = 'outside edit';
    return true;
  });
  await assert.rejects(update(dir, bundle()), /無法確認/);
  assert.equal(dir.data['order.js'], 'outside edit');
  assert.equal(dir.data['manifest.json'], old['manifest.json']);
});
