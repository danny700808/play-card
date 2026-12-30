'use strict';
const crypto = require('node:crypto');
const webauthn = require('@simplewebauthn/server');

const RP = 'danny700808.github.io';
const ORIGIN = 'https://' + RP;
const expected = { expectedOrigin: ORIGIN, expectedRPID: RP, requireUserVerification: true };
const timeoutMs = 120000;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const validToken = s => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
const fail = message => { throw new Error(message); };
const expired = '驗證已逾時，請重新登入。';
const unavailable = '這把通行密鑰無法使用，請用盤點密碼登入。';
function version(settings) {
  const row = settings.data();
  if (!row || row.enabled === false || !/^[a-f0-9]{64}$/i.test(row.pinHash || '')) fail('盤點入口尚未啟用。');
  return row.pinHash.toLowerCase();
}
function label(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 24 || /[\p{Cc}\p{Cf}<>]/u.test(name)) fail('請填寫 1 至 24 字的辨識名稱。');
  return name;
}
function responseId(response) {
  if (!response || typeof response.id !== 'string' || !/^[A-Za-z0-9_-]{1,1400}$/.test(response.id)
      || response.id !== response.rawId || JSON.stringify(response).length > 65536) fail(unavailable);
  return response.id;
}

// Each credential is an independent grant for the shared inventory PIN, not an employee identity.
function createInventoryPasskeys({db, access, requireManager, rateLimit, now = Date.now, verifier = webauthn}) {
  const config = db.collection('opsSettings').doc('inventoryCount');
  const sessions = db.collection('inventoryCountSessions');
  const keys = db.collection('inventoryCountPasskeys');
  const packingSessions = db.collection('shippingDeskSessions');
  const deskConfig = db.collection('shippingDeskPrivate').doc('config');
  const desk = require('./shippingDeskAccess').createAccess({db, now, requireManager});
  const packing = data => data.scope === 'packing';
  const sessionStore = data => packing(data) ? packingSessions : sessions;
  function deskVersion(doc) {
    const cfg = doc?.data();
    if (cfg?.enabled !== true || cfg.version == null) fail('包貨入口尚未開放。');
    return cfg.version;
  }

  async function enterWithPin(data, req) {
    // The desk still enforces its own enabled flag, rate limit and restricted session.
    const login = packing(data) ? await desk.login(data.pin, req.ip) : await access.login({pin: data.pin});
    // Cached pages used to open a modal whenever they received options.
    // Only give options to the UI that waits for a manual setup click.
    if (data.manualEnrollment !== true) return login;
    try {
      const ref = sessionStore(data).doc(digest(login.token));
      const options = await verifier.generateRegistrationOptions({
        rpID: RP, rpName: '柚子樂器', userName: '柚子樂器員工作業',
        userID: crypto.randomBytes(32), attestationType: 'none', timeout: timeoutMs,
        authenticatorSelection: {residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform'}
      });
      await db.runTransaction(async tx => {
        const row = (await tx.get(ref)).data();
        if (!row || row.revoked || row.expiresAtMs <= now()) fail(expired);
        tx.update(ref, {enrollment: {challenge: options.challenge, handle: options.user.id, until: now() + 300000}});
      });
      return {...login, enrollment: options};
    } catch (_) {
      // The optional ceremony must not prevent ordinary PIN access.
      return {...login, enrollmentUnavailable: true};
    }
  }

  async function register(data) {
    if (!validToken(data.token)) fail(expired);
    const display = label(data.label);
    const id = responseId(data.response);
    const ref = sessionStore(data).doc(digest(data.token));
    const keyRef = keys.doc(digest(id));
    function check(row, settings, deskSettings) {
      const pin = version(settings);
      if (!row || row.revoked || row.expiresAtMs <= now() || !row.enrollment ||
          row.enrollment.until <= now() || row.pinVersion !== (packing(data) ? digest(pin) : pin)) fail(expired);
      if (packing(data) && (row.scope !== 'packing' || row.version !== deskVersion(deskSettings))) fail(expired);
      return row.enrollment;
    }
    const [source, settings, deskSettings] = await Promise.all([ref.get(), config.get(), packing(data) ? deskConfig.get() : null]);
    const first = check(source.data(), settings, deskSettings);
    let result;
    try {
      result = await verifier.verifyRegistrationResponse({
        ...expected, expectedChallenge: first.challenge, response: data.response
      });
    } catch (_) { fail('未能驗證這把通行密鑰，請重新用密碼登入再試。'); }
    const credential = result?.registrationInfo?.credential;
    if (!result?.verified || !credential || credential.id !== id) fail(unavailable);
    await db.runTransaction(async tx => {
      const [session, setting, old, cfg] = await Promise.all([tx.get(ref), tx.get(config), tx.get(keyRef), packing(data) ? tx.get(deskConfig) : null]);
      const row = session.data();
      const enrollment = check(row, setting, cfg);
      if (enrollment.challenge !== first.challenge || enrollment.handle !== first.handle) fail(expired);
      if (old.exists) fail('這把通行密鑰已登記，請直接使用通行密鑰登入。');
      tx.create(keyRef, {
        active: true, label: display, createdAtMs: now(), lastUsedAtMs: 0,
        pinVersion: version(setting), handle: enrollment.handle,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter, sessionIds: []
      });
      tx.update(ref, {enrollment: null});
    });
    return {ok: true, keyCode: keyRef.id.slice(0, 6)};
  }

  async function begin(data) {
    const pinVersion = version(await config.get());
    const deskRev = packing(data) ? deskVersion(await deskConfig.get()) : null;
    const options = await verifier.generateAuthenticationOptions({
      rpID: RP, timeout: timeoutMs, userVerification: 'required'
    });
    const ticket = random(), until = now() + 180000;
    // Distinct document namespace, never a usable inventory session. Same expiry policy.
    await sessions.doc('challenge-' + digest(ticket)).set({
      challenge: options.challenge, pinVersion, deskRev, expiresAt: new Date(until), expiresAtMs: until
    });
    return {options, ticket};
  }

  async function authenticate(data) {
    if (!validToken(data.ticket)) fail(expired);
    const id = responseId(data.response);
    const keyRef = keys.doc(digest(id));
    const ticketRef = sessions.doc('challenge-' + digest(data.ticket));
    const ticket = await db.runTransaction(async tx => {
      const row = (await tx.get(ticketRef)).data();
      if (!row || row.expiresAtMs <= now() || packing(data) !== (row.deskRev != null)) fail(expired);
      tx.delete(ticketRef);
      return row;
    });
    const key = (await keyRef.get()).data();
    if (!key?.active || key.pinVersion !== ticket.pinVersion ||
        (data.response.response?.userHandle && data.response.response.userHandle !== key.handle)) fail(unavailable);
    let result;
    try {
      result = await verifier.verifyAuthenticationResponse({
        ...expected, expectedChallenge: ticket.challenge, response: data.response,
        credential: {id, publicKey: new Uint8Array(Buffer.from(key.publicKey, 'base64url')), counter: key.counter}
      });
    } catch (_) { fail(unavailable); }
    if (!result?.verified) fail(unavailable);
    const token = random(), sessionId = digest(token);
    await db.runTransaction(async tx => {
      const [current, setting, cfg] = await Promise.all([tx.get(keyRef), tx.get(config), packing(data) ? tx.get(deskConfig) : null]);
      if (packing(data) && deskVersion(cfg) !== ticket.deskRev) fail(expired);
      const live = current.data();
      if (!live?.active || live.pinVersion !== version(setting) || live.pinVersion !== ticket.pinVersion ||
          live.counter !== key.counter || live.publicKey !== key.publicKey || ticket.expiresAtMs <= now()) fail(unavailable);
      const expiresAtMs = now() + 8 * 3600000;
      // Bound outstanding sessions per credential and invalidate all of them on revocation.
      const field = packing(data) ? 'packingSessionIds' : 'sessionIds';
      const store = sessionStore(data);
      const ids = [...(live[field] || []), sessionId];
      while (ids.length > 8) tx.delete(store.doc(ids.shift()));
      tx.create(store.doc(sessionId), {
        ...(packing(data) ? {scope: 'packing', pinVersion: digest(live.pinVersion), version: ticket.deskRev}
                          : {pinVersion: live.pinVersion, remember: false}),
        expiresAt: new Date(expiresAtMs), expiresAtMs, passkeyId: keyRef.id
      });
      tx.update(keyRef, {counter: result.authenticationInfo.newCounter, lastUsedAtMs: now(), [field]: ids});
    });
    return {ok: true, token};
  }

  async function manage(data, req) {
    const manager = await requireManager(req);
    if (data.action === 'passkeyList') {
      const [settings, records] = await Promise.all([config.get(), keys.where('active', '==', true).get()]);
      const pin = String(settings.data()?.pinHash || '').toLowerCase();
      const items = records.docs.map(doc => {
        const row = doc.data();
        return {id: doc.id, label: row.label, current: row.pinVersion === pin,
          createdAtMs: row.createdAtMs, lastUsedAtMs: row.lastUsedAtMs};
      }).sort((a,b) => b.createdAtMs - a.createdAtMs);
      return {items};
    }
    if (!/^[a-f0-9]{64}$/.test(data.id || '') || typeof data.id !== 'string') fail('請選擇通行密鑰。');
    const ref = keys.doc(data.id);
    await db.runTransaction(async tx => {
      const key = (await tx.get(ref)).data();
      if (!key?.active) return;
      for (const id of key.sessionIds) tx.delete(sessions.doc(id));
      for (const id of key.packingSessionIds || []) tx.delete(packingSessions.doc(id));
      tx.set(ref, {active: false, revokedAtMs: now(), revokedBy: manager.uid, label: key.label});
    });
    return {ok: true};
  }

  return async function handle(data, req) {
    if (data.action === 'passkeyList' || data.action === 'passkeyRevoke') return manage(data, req);
    if (req?.headers?.origin !== ORIGIN) fail('請使用柚子樂器的手機盤點入口。');
    if (data.scope != null && !packing(data) && data.scope !== 'inventory') fail('無法辨識登入入口。');
    switch (data.action) {
      case 'passkeyPin':
        if (!packing(data)) await rateLimit(req, 'inventory-pin');
        return enterWithPin(data, req);
      case 'passkeyRegister':
        await rateLimit(req, 'inventory-passkey-enroll');
        return register(data);
      case 'passkeyBegin':
        await rateLimit(req, 'inventory-passkey-begin');
        return begin(data);
      case 'passkeyFinish':
        await rateLimit(req, 'inventory-passkey-finish');
        return authenticate(data);
      default: fail('不支援這項操作。');
    }
  };
}
module.exports = {createInventoryPasskeys};
