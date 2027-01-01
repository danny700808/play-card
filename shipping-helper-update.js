'use strict';
(() => {
  const names = ['order.js', 'packing.js', 'manifest.json'];
  const original = '1.2.10', target = '1.2.11';
  const extensionName = '柚子樂器－蝦皮貨運單列印';
  const encode = text => new TextEncoder().encode(text);
  const decode = bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes);

  class UpdateError extends Error {}
  function check(ok, message) {
    if (!ok) throw new UpdateError(message);
  }
  async function hash(text) {
    const bytes = await crypto.subtle.digest('SHA-256', encode(text.replace(/\r\n/g, '\n')));
    return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
  }
  function manifest(text, version) {
    let data;
    try { data = JSON.parse(text); } catch {}
    check(data?.name === extensionName && data.version === version && data.manifest_version === 3,
      '沒有找到相符的蝦皮取單助手。請確認選的是原本載入的 1.2.10 資料夾。');
    return data;
  }
  async function read(handle) {
    const file = await handle.getFile();
    check(file.size > 0 && file.size <= 128 * 1024, '檔案大小不符，已停止更新。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = decode(bytes);
    return {bytes, text, digest: await hash(text)};
  }
  async function write(handle, bytes) {
    const stream = await handle.createWritable();
    try {
      await stream.write(bytes);
      await stream.close();
    } catch (err) {
      await stream.abort().catch(() => {});
      throw err;
    }
  }
  async function backup(dir, entry) {
    const name = entry.name + '.' + original + '.bak';
    let file;
    try { file = await dir.getFileHandle(name); }
    catch (err) {
      if (err.name !== 'NotFoundError') throw err;
      file = await dir.getFileHandle(name, {create: true});
      check((await file.getFile()).size === 0, '備份已變更，已停止更新。');
      await write(file, entry.local.bytes);
    }
    check((await read(file)).digest === entry.before, '原資料夾內有不同的備份檔，已停止更新。');
  }
  async function update(dir, pkg) {
    const badRelease = '更新檔不完整，請重新整理後再試。';
    check(Array.isArray(pkg?.files) && pkg.files.length === names.length, badRelease);
    // Hard-coded paths and order. The manifest is the last file committed.
    const files = [];
    for (const name of names) {
      const item = pkg.files.find(f => f?.name === name);
      check(typeof item?.text === 'string' && /^[0-9a-f]{64}$/.test(item.before) &&
        item.before !== item.after && await hash(item.text) === item.after, badRelease);
      const handle = await dir.getFileHandle(name);
      const local = await read(handle);
      const current = local.digest === item.after;
      check(current || local.digest === item.before, name + ' 與原版不符，已停止更新。請確認原助手版本。');
      if (name === 'manifest.json') {
        const previous = manifest(local.text, current ? target : original);
        const next = manifest(item.text, target);
        check(JSON.stringify({...previous, version: target, description: next.description}) === JSON.stringify(next),
          '更新檔的擴充功能設定不符，已停止更新。');
      }
      files.push({name, handle, local, current, before: item.before, after: item.after, bytes: encode(item.text)});
    }
    const changes = files.filter(f => !f.current);
    if (!changes.length) return false;
    // Complete all backups before modifying any installed file.
    for (const entry of changes) await backup(dir, entry);
    const attempted = [];
    try {
      for (const entry of changes) {
        check((await read(entry.handle)).digest === entry.before, '檔案已變更。');
        attempted.push(entry);
        await write(entry.handle, entry.bytes);
        check((await read(entry.handle)).digest === entry.after, '寫入核對失敗。');
      }
      for (const entry of files) check((await read(entry.handle)).digest === entry.after, '版本核對失敗。');
      return true;
    } catch {
      // Do not overwrite concurrent changes when rolling back a failed update.
      let restored = true;
      for (const entry of attempted.reverse()) {
        try {
          const digest = (await read(entry.handle)).digest;
          if (digest === entry.before) continue;
          if (digest !== entry.after) { restored = false; continue; }
          await write(entry.handle, entry.local.bytes);
          if ((await read(entry.handle)).digest !== entry.before) restored = false;
        } catch { restored = false; }
      }
      throw new UpdateError(restored
        ? '更新未完成，本次寫入已撤回。請確認檔案權限。'
        : '更新未完成，無法確認已全部還原。請先不要重新載入助手，保留資料夾中的 .bak 備份檔。');
    }
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = {update}; return; }
  const button = document.getElementById('update'), status = document.getElementById('status');
  function show(message, state = '') {
    status.textContent = message;
    status.dataset.state = state;
  }
  if (!window.showDirectoryPicker || !window.isSecureContext || window.top !== window) {
    button.disabled = true;
    show('請用平常按列印的 Chrome，在獨立分頁開啟此頁，或使用下方的手動更新方式。', 'error');
    return;
  }
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    let selected = false;
    try {
      const dir = await window.showDirectoryPicker({mode: 'readwrite'});
      selected = true;
      show('正在核對、備份並更新助手，請保留此頁面…');
      const response = await fetch('./shipping-helper-1.2.11.json', {cache: 'no-store', credentials: 'omit', redirect: 'error'});
      check(response.ok, '無法取得更新檔，請稍後再試。');
      const source = await response.text();
      check(await hash(source) === '48c6007a4169fde543127f444091fad4fb7aabe8ffcd7b715051c31fd5f030fd', '更新檔與版本不符，已停止更新。');
      const changed = await update(dir, JSON.parse(source));
      show((changed ? '助手檔案已更新並核對完成。' : '資料夾已是 1.2.11。') + '請依下方步驟重新載入助手，再重新整理包貨頁。', 'success');
    } catch (err) {
      if (err.name === 'AbortError' && !selected) show('已取消，未變更檔案。');
      else if (err instanceof UpdateError) show(err.message, 'error');
      else if (err.name === 'NotFoundError') show('找不到助手檔案。請選取原本含有 manifest.json 的資料夾。', 'error');
      else show('無法讀取或更新助手。請確認下載連線及資料夾權限，或查看下方說明。', 'error');
    } finally { button.disabled = false; }
  });
})();
