(function (global) {
  'use strict';

  const config = global.APP_CONFIG && global.APP_CONFIG.FIREBASE_CONFIG;
  if (!global.firebase || !config) throw new Error('Firebase 尚未載入。');
  if (!global.firebase.apps.length) global.firebase.initializeApp(config);
  const PortalAuth = global.CoursePortal;
  const TeacherDailyReminder = global.YZTeacherDailyReminder;

  const SESSION_KEY = 'youzi.coursePortal.teacher.session.v1';
  const TEACHER_MORE_AUTH_CACHE_KEY = 'youzi.teacherMore.authorization.v4';
  const CACHE_PREFIX = 'youzi.teacherCourseApp.v8.scopedCache5.';
  const CACHE_TTL = 15 * 60 * 1000;
  const TEACHER_UTILITY_STATUS_TTL = 2 * 60 * 1000;
  const PAYROLL_MIN_MONTH = '2026-07';
  const TAIPEI_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const bindView = document.getElementById('bindView');
  const appView = document.getElementById('appView');
  const teacherLoginHeader = document.getElementById('teacherLoginHeader');

  let token = '';
  let weekStart = todayKey();
  let payrollQueryVersion = 0;
  let payrollStatus = 'idle';
  let payrollMonth = monthKey() < PAYROLL_MIN_MONTH ? PAYROLL_MIN_MONTH : monthKey();
  let activeTab = 'schedule';
  let data = emptyData();
  let rosterQuery = '';
  let quickContext = null;
  let planner = null;
  let availabilityRequestId = 0;
  let weekSnapTimer = 0;
  let teacherUtilityStatusLoaded = false;
  let teacherUtilityStatusLoadedAt = 0;
  let teacherUtilityStatusLoading = false;
  let teacherUtilityResult = null;
  let teacherUtilityRequestId = 0;

  function emptyData() {
    return {
      teacher: {},
      week: {},
      hours: { start: 10, end: 21 },
      rooms: [],
      subjects: [],
      events: [],
      roster: [],
      payroll: [],
      adjustments: []
    };
  }

  function clean(value) {
    return String(value == null ? '' : value).trim();
  }

  function inferredEquipmentLabel(name) {
    name = clean(name);
    if (/展演|團練/.test(name)) return '電鋼琴';
    if (/yamaha.*平台|平台.*yamaha|5號鋼琴|五號鋼琴/i.test(name)) return '平台鋼琴';
    if (/kawai|卡哇伊|yamaha.*直立|直立.*yamaha/i.test(name)) return '直立鋼琴';
    return '';
  }

  function roomOptionLabel(room) {
    const equipment = clean(room && room.equipmentLabel) || inferredEquipmentLabel(room && room.name);
    return equipment ? `${clean(room.name)}（${equipment}）` : clean(room && room.name);
  }

  function roomChoiceNote(course) {
    const subject = course.subjectName || subjectNameById(course.subjectId);
    return clean(course.subjectId).toLowerCase() === 'guzheng' || /古箏/.test(subject)
      ? '古箏固定放在 KAWAI 直立鋼琴教室，可直接使用。'
      : '這間教室目前可使用';
  }

  function escapeHtml(value) {
    return clean(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(value) {
    return new Intl.NumberFormat('zh-TW', {
      style: 'currency',
      currency: 'TWD',
      maximumFractionDigits: 0
    }).format(Number(value || 0));
  }

  function monthKey() {
    return todayKey().slice(0, 7);
  }

  function todayKey() {
    const parts = TAIPEI_DATE_FORMATTER.formatToParts(new Date()).reduce((result, part) => {
      if (part.type !== 'literal') result[part.type] = part.value;
      return result;
    }, {});
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function monday(value) {
    const date = new Date(`${value || todayKey()}T12:00:00`);
    const day = date.getDay();
    date.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }

  function addDays(value, amount) {
    const date = new Date(`${value}T12:00:00`);
    date.setDate(date.getDate() + Number(amount || 0));
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }

  function dayLabel(key) {
    const date = new Date(`${key}T12:00:00`);
    return `${date.getMonth() + 1}/${date.getDate()}（${'日一二三四五六'[date.getDay()]}）`;
  }

  function timeMinutes(value) {
    const parts = clean(value || '00:00').split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }

  function timeText(value) {
    value = ((Number(value) % 1440) + 1440) % 1440;
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  }

  function courseSlotIsPast(date, startTime) {
    return !/^\d{4}-\d{2}-\d{2}$/.test(clean(date)) || clean(date) < todayKey();
  }

  function isPastSlot(date, startTime) {
    const value = Date.parse(`${clean(date)}T${clean(startTime).slice(0, 5)}:00+08:00`);
    return !Number.isFinite(value) || value <= Date.now();
  }

  function operationId() {
    const bytes = new Uint32Array(2);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(bytes);
    else {
      bytes[0] = Math.floor(Math.random() * 0xffffffff);
      bytes[1] = Math.floor(Math.random() * 0xffffffff);
    }
    return `${Date.now().toString(36)}-${bytes[0].toString(36)}${bytes[1].toString(36)}`;
  }

  function eventKey(event) {
    return `${clean(event && event.date)}|${clean(event && event.startTime).slice(0, 5)}`;
  }

  function allowedSubjects() {
    const ids = new Set((data.teacher && data.teacher.subjectIds || []).map(clean).filter(Boolean));
    return ids.size ? data.subjects.filter((row) => ids.has(clean(row.id))) : data.subjects.slice();
  }

  function tokenFingerprint(value) {
    const text = clean(value || 'public');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  const viewCache = global.YouziTeacherViewCache.create({
    storage: () => global.localStorage, prefix: CACHE_PREFIX, ttl: CACHE_TTL,
    owner: () => tokenFingerprint(token), maxEntries: 16
  });
  function clearCache() { viewCache.invalidate(); }
  function readCache(week) { return viewCache.get('fiveDays:' + week); }
  function writeCache(week, month, value) {
    const snapshot = Object.assign({}, value); delete snapshot.payroll; delete snapshot.adjustments;
    viewCache.put('fiveDays:' + week, snapshot);
  }
  function invalidateCourseCache(dates, fromDate) {
    const changed = dates.filter(Boolean);
    viewCache.invalidate((scope, value) => {
      if (scope.startsWith('payroll:')) return !changed.length || changed.some(day => scope.endsWith(day.slice(0, 7)));
      const start = value && value.week && value.week.start;
      if (!start) return true;
      const end = addDays(start, 4);
      return fromDate ? end >= fromDate : changed.some(day => start <= day && day <= end);
    });
  }
  const verifiedWeeks = new Map();
  function isRecentlyVerifiedWeek(week) {
    const row = verifiedWeeks.get(week);
    return Boolean(row && row.account === token && row.revision === viewCache.revision() && Date.now() - row.at < 30000);
  }
  function requestTeacherWeek(week) {
    const sessionToken = token;
    const revision = viewCache.revision();
    return viewCache.load('fiveDays:' + week, () => invoke('coursePortalTeacherData', {
      sessionToken, weekStart: week, scheduleDays: 5, includePayroll: false, includeIntroTrialLabels:true
    })).then(result => {
      if (sessionToken === token && revision === viewCache.revision()) {
        verifiedWeeks.set(week, {account: sessionToken, revision, at: Date.now()});
        if (verifiedWeeks.size > 16) verifiedWeeks.delete(verifiedWeeks.keys().next().value);
      }
      return result;
    });
  }
  function setSession(value) {
    const prior = clean(localStorage.getItem(SESSION_KEY));
    const next = clean(value);
    if (next) localStorage.setItem(SESSION_KEY, next);
    else {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(TEACHER_MORE_AUTH_CACHE_KEY);
      try {
        const user = JSON.parse(localStorage.getItem('employeeUser') || 'null');
        if (user && user.portalSessionBridge === true) {
          localStorage.removeItem('employeeUser');
          localStorage.removeItem('employeeUserId');
        }
      } catch (_) {}
      teacherUtilityStatusLoaded = false;
      teacherUtilityStatusLoadedAt = 0;
      teacherUtilityStatusLoading = false;
      teacherUtilityResult = null;
      teacherUtilityRequestId += 1;
    }
    if (prior !== next) {clearCache();updatePassAccess(null);}
  }

  function getSession() {
    return PortalAuth && typeof PortalAuth.getSession === 'function'
      ? PortalAuth.getSession('teacher') : clean(localStorage.getItem(SESSION_KEY));
  }

  async function invoke(name, payload) {
    const safeRead = ['coursePortalTeacherData', 'coursePortalTeacherAvailability', 'coursePortalTeacherSlotOptions', 'coursePortalTeacherAttendanceCorrectionOptions'].includes(name)
      && !(payload && (payload.save === true || payload.action));
    const weeklyRead = safeRead && name === 'coursePortalTeacherData' && payload.weekStart && payload.includePayroll === false;
    const deadline = weeklyRead ? Date.now() + 30000 : 0;
    const account = token;
    for (let attempt = 0; ; attempt++) {
      try {
        const callable = PortalAuth.callableFor(name, { timeout: weeklyRead ? Math.max(1, deadline - Date.now()) : safeRead ? 20000 : 180000 });
        const result = await callable(payload || {});
        return result && result.data || {};
      } catch (error) {
        const code = clean(error && error.code).toLowerCase();
        const temporary = /(?:^|\/)(internal|unavailable|deadline-exceeded|network-request-failed)$/.test(code);
        if ((!weeklyRead || (!code.endsWith('deadline-exceeded') && deadline - Date.now() > 5000)) && safeRead && temporary && attempt < 2 && account === token && !(global.navigator && global.navigator.onLine === false)) {
          await new Promise(resolve => global.setTimeout(resolve, [700, 1500][attempt] + Math.floor(Math.random() * 250)));
          if (account === token) continue;
        }
        const detail = error && typeof error.details === 'string' ? error.details : '';
        const message = clean(detail || error && error.message || '連線失敗，請稍後再試。').replace(/^FirebaseError:\s*/i, '');
        const wrapped = new Error(message);
        wrapped.code = code;
        wrapped.details = error && error.details;
        throw wrapped;
      }
    }
  }

  function toast(message, type) {
    let node = document.getElementById('portalToast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'portalToast';
      node.className = 'portal-toast';
      document.body.appendChild(node);
    }
    node.className = `portal-toast show ${type || ''}`;
    node.textContent = clean(message);
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove('show'), 4200);
  }

  function loading(button, active, label) {
    if (!button) return;
    if (active) {
      if (!button.dataset.originalText) button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.classList.add('is-loading');
      button.textContent = label || '處理中…';
    } else {
      button.disabled = false;
      button.classList.remove('is-loading');
      button.textContent = button.dataset.originalText || button.textContent;
      delete button.dataset.originalText;
    }
  }

  function showBound(active) {
    bindView.classList.toggle('hidden', active);
    appView.classList.toggle('hidden', !active);
    document.getElementById('sessionLoading').classList.add('hidden');
    teacherLoginHeader.classList.toggle('hidden', active);
  }

  function mergeData(next, freshWeek = false) {
    data = Object.assign({}, data, next || {});
    // Only a live, scoped week response can grant access. A saved week or a
    // partial payroll response does not carry authority, even for the same ID.
    if (freshWeek) updatePassAccess(next);
    data.passReviewEnabled = teacherPassToolsEnabled;
    data.passReviewReadOnly = !teacherPassToolsEnabled || passReadOnly;
    ['rooms','subjects','events','roster','payroll','adjustments'].forEach((key) => {
      if (!Array.isArray(data[key])) data[key] = [];
    });
    if (!data.teacher) data.teacher = {};
    if (!data.hours) data.hours = { start: 10, end: 21 };
  }

  function teacherRawName() {
    return clean(data.teacher && (data.teacher.name || data.teacher.teacherName));
  }

  function saveTeacherUtilityAuthorization(result) {
    const user = Object.assign({}, result && result.user || {}, {
      portalSessionBridge: true,
      portalSessionValidatedAt: Date.now()
    });
    const employeeId = clean(user.employeeId || user.id);
    if (!employeeId) return;
    localStorage.setItem('employeeUser', JSON.stringify(user));
    localStorage.setItem('employeeUserId', employeeId);
    localStorage.setItem(TEACHER_MORE_AUTH_CACHE_KEY, JSON.stringify({
      employeeId,
      tokenFingerprint: tokenFingerprint(token),
      validatedAt: Date.now(),
      profileComplete: result.profileComplete === true,
      missingProfileFields: Array.isArray(result.missingProfileFields) ? result.missingProfileFields : []
    }));
  }

  function count(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
  }

  function setPendingBadge(id, value, bangOnly) {
    const badge = document.getElementById(id);
    if (!badge) return;
    const amount = count(value);
    badge.classList.toggle('hidden', amount <= 0);
    badge.setAttribute('aria-hidden', amount > 0 ? 'false' : 'true');
    badge.textContent = bangOnly ? '!' : (amount > 99 ? '99+' : String(amount || '!'));
  }

  function pendingState(result) {
    const summary = result && result.pendingSummary || {};
    const user = result && result.user || {};
    const employeeId = clean(result && result.employeeId || user.employeeId || user.id);
    const missing = Array.isArray(result && result.missingProfileFields) ? result.missingProfileFields : [];
    const profileCount = result && result.profileChangePending === true ? 0 : summary.profileCount == null
      ? (result && result.profileComplete === true ? 0 : (missing.length ? 1 : 0))
      : count(summary.profileCount);
    const contractCount = 0; // Temporarily closed.
    const taskCount = count(summary.taskCount);
    const announcementCount = count(summary.announcementCount);
    const goodsCount = 0;
    const goodsAttentionCount = 0;
    const announcementsUnseen = Boolean(TeacherDailyReminder && TeacherDailyReminder.isRevisionUnseen(
      global.localStorage,
      employeeId,
      'announcements',
      summary.announcementRevision,
      announcementCount
    ));
    const goodsUnseen = Boolean(TeacherDailyReminder && TeacherDailyReminder.isRevisionUnseen(
      global.localStorage,
      employeeId,
      'goods',
      summary.goodsRevision,
      goodsCount
    ));
    const goodsAttentionUnseen = Boolean(TeacherDailyReminder && TeacherDailyReminder.isRevisionUnseen(
      global.localStorage,
      employeeId,
      'goods-attention',
      summary.goodsAttentionRevision,
      goodsAttentionCount
    ));
    const items = [];
    if (profileCount) items.push({ kind: 'profile', text: '基本資料尚未完成' });
    if (contractCount) items.push({ kind: 'contracts', text: `有 ${contractCount} 份合約待查看或簽署` });
    if (announcementCount) items.push({
      kind: 'announcements',
      text: announcementsUnseen
        ? `有 ${announcementCount} 則新公告或待回覆公告`
        : `仍有 ${announcementCount} 則公告待查看或回覆`
    });
    if (taskCount) items.push({ kind: 'tasks', text: `有 ${taskCount} 項協助事項待處理` });
    if (goodsAttentionUnseen) items.push({ kind: 'goods-attention', text: `有 ${goodsAttentionCount} 筆詢價更新可以查看` });
    if (goodsUnseen) items.push({ kind: 'goods', text: '有商品更新可以查看' });
    return {
      employeeId,
      summary,
      available: summary.available !== false,
      profileCount,
      contractCount,
      taskCount,
      announcementCount,
      goodsBadgeCount: goodsAttentionUnseen ? goodsAttentionCount : (goodsUnseen ? 1 : 0),
      items
    };
  }

  function overlayIsOpen(id) {
    const node = document.getElementById(id);
    return Boolean(node && !node.classList.contains('hidden'));
  }

  function syncTeacherOverlayScrollLock() {
    const locked = ['teacherDailyReminderBackdrop','teacherMoreBackdrop','teacherQuickBackdrop','teacherAnnouncementBackdrop']
      .some(overlayIsOpen);
    document.body.classList.toggle('teacher-more-open', locked);
    if (!locked && data.passReviewEnabled) queuePassCheck();
  }

  function closeDailyReminder() {
    const dialog = document.getElementById('teacherDailyReminderBackdrop');
    if (!dialog) return;
    dialog.classList.add('hidden');
    dialog.setAttribute('aria-hidden', 'true');
    syncTeacherOverlayScrollLock();
    if(data.inactivityEnabled===true)checkInactivity();
  }

  function showDailyReminder(state) {
    if (!state.available || !state.items.length || !TeacherDailyReminder || !TeacherDailyReminder.shouldShowDaily(
      global.localStorage,
      state.employeeId,
      state.items.length,
      undefined,
      state.available
    )) return;
    const list = document.getElementById('teacherDailyReminderList');
    const dialog = document.getElementById('teacherDailyReminderBackdrop');
    if (!list || !dialog) return;
    TeacherDailyReminder.markDailyShown(global.localStorage, state.employeeId);
    list.replaceChildren(...state.items.map((item) => {
      const row = document.createElement('li');
      row.textContent = item.text;
      row.dataset.pendingKind = item.kind;
      return row;
    }));
    dialog.classList.remove('hidden');
    dialog.setAttribute('aria-hidden', 'false');
    syncTeacherOverlayScrollLock();
    requestAnimationFrame(() => document.getElementById('teacherDailyReminderConfirm').focus());
  }

  function renderTeacherUtilityStatus(result, error, options) {
    const hint = document.getElementById('teacherProfileLinkHint');
    ['teacherProfileBadge','teacherContractBadge','teacherAnnouncementBadge','teacherTaskBadge','teacherGoodsBadge','teacherMoreBadge']
      .forEach((id) => setPendingBadge(id, 0, true));
    if (error) {
      teacherUtilityResult = null;
      // A read failure is not an outstanding teacher task. Show the explanation below.
      if (hint) hint.textContent = '資料狀態暫時無法確認';
      return;
    }
    teacherUtilityResult = result || null;
    const state = pendingState(result || {});
    setPendingBadge('teacherProfileBadge', state.profileCount, true);
    setPendingBadge('teacherContractBadge', state.contractCount, false);
    setPendingBadge('teacherAnnouncementBadge', state.announcementCount, false);
    setPendingBadge('teacherTaskBadge', state.taskCount, false);
    setPendingBadge('teacherGoodsBadge', state.goodsBadgeCount, state.goodsBadgeCount === 1);
    setPendingBadge('teacherMoreBadge', state.items.length, true);
    if (hint) hint.textContent = state.profileCount
      ? '尚缺：' + ((result.missingProfileFields || []).map((row) => row.label).join('、') || '請開啟我的資料查看')
      : result.profileChangePending ? '已送出，等待管理者確認' : '資料已完成；有修改時再送出';
    if (!(options && options.suppressDaily)) showDailyReminder(state);
  }

  function markTeacherRevisionSeen(kind) {
    if (!teacherUtilityResult || !TeacherDailyReminder) return;
    const state = pendingState(teacherUtilityResult);
    const summary = state.summary || {};
    if (kind === 'goods') {
      TeacherDailyReminder.markRevisionSeen(
        global.localStorage,
        state.employeeId,
        'goods',
        summary.goodsRevision,
        summary.goodsCount
      );
      TeacherDailyReminder.markRevisionSeen(
        global.localStorage,
        state.employeeId,
        'goods-attention',
        summary.goodsAttentionRevision,
        summary.goodsAttentionCount
      );
    } else {
      TeacherDailyReminder.markRevisionSeen(
        global.localStorage,
        state.employeeId,
        'announcements',
        summary.announcementRevision,
        summary.announcementCount
      );
    }
    renderTeacherUtilityStatus(teacherUtilityResult, null, { suppressDaily: true });
  }

  let teacherUtilityRefreshQueued = false;
  async function refreshTeacherUtilityStatus(force) {
    const fresh = teacherUtilityStatusLoaded && Date.now() - teacherUtilityStatusLoadedAt < TEACHER_UTILITY_STATUS_TTL;
    if (!token) return;
    if (teacherUtilityStatusLoading) { if (force) teacherUtilityRefreshQueued = true; return; }
    if (fresh && !force) return;
    teacherUtilityStatusLoading = true;
    const requestId = ++teacherUtilityRequestId;
    try {
      const result = await invoke('coursePortalTeacherUtilitySession', { sessionToken: token });
      if (requestId !== teacherUtilityRequestId) return;
      const pendingSummaryAvailable = !(result && result.pendingSummary && result.pendingSummary.available === false);
      teacherUtilityStatusLoaded = pendingSummaryAvailable;
      teacherUtilityStatusLoadedAt = pendingSummaryAvailable ? Date.now() : 0;
      saveTeacherUtilityAuthorization(result);
      renderTeacherUtilityStatus(result, null);
    } catch (error) {
      if (requestId !== teacherUtilityRequestId) return;
      teacherUtilityStatusLoaded = false;
      teacherUtilityStatusLoadedAt = 0;
      renderTeacherUtilityStatus(null, error);
    } finally {
      if (requestId === teacherUtilityRequestId) {
        teacherUtilityStatusLoading = false;
        if (teacherUtilityRefreshQueued) { teacherUtilityRefreshQueued = false; refreshTeacherUtilityStatus(true); }
      }
    }
  }

  function balancedDayWidths(weights, pairWidth) {
    const scores = weights.map(n=>Math.max(1,Number(n)||1));
    // Friday/Sunday share the same width so both Fri/Sat and Sat/Sun fit a full screen.
    scores[4]=scores[6]=Math.max(scores[4],scores[6]);
    const widths=[];
    for(let i=0;i<6;i+=2){const sum=scores[i]+scores[i+1];widths.push(pairWidth*scores[i]/sum,pairWidth*scores[i+1]/sum);}
    widths.push(widths[4]);return widths;
  }
  function fitLessonNames(grid) {
    if (!grid) return;
    const lines = [...grid.querySelectorAll('.lesson-student-subject, .lesson-room-status')];
    // Allow mobile cards to wrap instead of shrinking names to fit a single line.
    if (global.matchMedia?.('(max-width: 760px)').matches) {
      lines.forEach(line => line.style.removeProperty('font-size'));
      return;
    }
    const baseSize = line => line.classList.contains('lesson-student-subject') ? 12 : 10;
    const textWidth = line => [...line.children].reduce((sum, text) => sum + Math.max(text.scrollWidth, text.getBoundingClientRect().width), 0);
    lines.forEach(line => { line.style.fontSize = `${baseSize(line)}px`; });
    const sizes = lines.map(line => {
      const width = textWidth(line);
      return width > 0 && line.clientWidth > 0
        ? Math.max(1, Math.min(baseSize(line), Math.floor(baseSize(line) * Math.max(1, line.clientWidth - 1) / width)))
        : baseSize(line);
    });
    lines.forEach((line, index) => { line.style.fontSize = `${sizes[index]}px`; });
    // Some fonts round glyph advances; verify the rendered width after shrinking.
    lines.forEach((line, index) => {
      while (sizes[index] > 1 && line.clientWidth > 0 && textWidth(line) > line.clientWidth) {
        line.style.fontSize = `${--sizes[index]}px`;
      }
    });
  }

  function updateWeekViewport() {
    const grid = document.getElementById('weekGrid');
    const scroll = grid && grid.parentElement;
    const mobile = global.matchMedia && global.matchMedia('(max-width: 760px)').matches;
    if (!grid || !scroll || !mobile) {
      if (grid) {
        grid.style.removeProperty('--teacher-day-width');
        grid.style.removeProperty('--teacher-time-column');
        grid.style.gridTemplateColumns = '58px repeat(5,minmax(0,1fr))';
        fitLessonNames(grid);
      }
      return;
    }
    const stickyWidth = global.matchMedia('(max-width: 520px)').matches ? 48 : 58;
    const dayWidth = Math.max(1, scroll.clientWidth - stickyWidth) / 2;
    const nav = document.querySelector('.teacher-bottom-tabs');
    const navTop = nav ? nav.getBoundingClientRect().top : global.innerHeight;
    scroll.style.maxHeight = `${Math.max(160, navTop - scroll.getBoundingClientRect().top - 12)}px`;
    grid.style.setProperty('--teacher-time-column', `${stickyWidth}px`);
    grid.style.setProperty('--teacher-day-width', `${dayWidth}px`);
    grid.style.gridTemplateColumns = `${stickyWidth}px repeat(5, ${dayWidth}px)`;
    fitLessonNames(grid);
  }

  let weekGesture = null;
  let weekMotionId = 0;
  let weekAnimating = false;
  function animateWeekPosition(left, top) {
    const scroll=document.getElementById('weekGrid').parentElement;
    const id=++weekMotionId,fromLeft=scroll.scrollLeft,fromTop=scroll.scrollTop;
    global.clearTimeout(weekSnapTimer);
    if(global.matchMedia('(prefers-reduced-motion: reduce)').matches){scroll.scrollTo({left,top,behavior:'instant'});weekAnimating=false;return;}
    weekAnimating=true;
    let started;
    function frame(now){
      if(id!==weekMotionId)return;
      if(started===undefined)started=now;
      const progress=Math.min(1,(now-started)/140),ease=1-Math.pow(1-progress,3);
      scroll.scrollLeft=fromLeft+(left-fromLeft)*ease;
      scroll.scrollTop=fromTop+(top-fromTop)*ease;
      if(progress<1)requestAnimationFrame(frame);else weekAnimating=false;
    }
    requestAnimationFrame(frame);
  }
  function swipeWeekDirection(targets, position, delta) {
    if(delta<=-35 && Math.abs(position-targets[targets.length-1])<2)return 1;
    if(delta>=35 && position<2)return -1;
    return 0;
  }
  async function continueWeekSwipe(direction) {
    await selectScheduleDay(addDays(weekStart, direction * 5));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const scroll=document.getElementById('weekGrid').parentElement;
    const target=direction>0?0:Math.max(0,scroll.scrollWidth-scroll.clientWidth);
    scroll.scrollLeft=Math.max(0,Math.min(scroll.scrollWidth-scroll.clientWidth,target+direction*40));
    animateWeekPosition(target,scroll.scrollTop);
  }

  let suppressWeekClickUntil = 0;
  function weekPageTargets(axis) {
    const grid = document.getElementById('weekGrid'), scroll = grid.parentElement;
    const max = Math.max(0, axis === 'x' ? scroll.scrollWidth-scroll.clientWidth : scroll.scrollHeight-scroll.clientHeight);
    if (axis === 'x') {
      const width = parseFloat(grid.style.getPropertyValue('--teacher-day-width')) || 0;
      return [...new Set([0, width*2, width*4, max].map(n=>Math.min(max,Math.max(0,n))))];
    }
    const row = parseFloat(getComputedStyle(grid).gridAutoRows) || 30;
    const header = grid.querySelector('.week-day-head')?.offsetHeight || row;
    const step = Math.max(row*2, Math.floor((scroll.clientHeight-header-row*2)/(row*2))*row*2);
    const targets = [0];
    for(let n=step;n<max;n+=step) targets.push(n);
    if(max) targets.push(max);
    return targets;
  }
  function nearestWeekPage(targets, position) {
    return targets.reduce((best,n)=>Math.abs(n-position)<Math.abs(best-position)?n:best,0);
  }
  function nextWeekPage(targets, position, delta) {
    const current = nearestWeekPage(targets,position), index = targets.indexOf(current);
    if(Math.abs(delta)<6) return current;
    return targets[Math.max(0,Math.min(targets.length-1,index+(delta<0?1:-1)))];
  }
  function snapWeekScrollToGroup() {
    if (weekGesture || weekAnimating || !global.matchMedia('(max-width: 760px)').matches) return;
    const scroll = document.getElementById('weekGrid').parentElement;
    const left = nearestWeekPage(weekPageTargets('x'),scroll.scrollLeft);
    const top = nearestWeekPage(weekPageTargets('y'),scroll.scrollTop);
    if(Math.abs(left-scroll.scrollLeft)>1 || Math.abs(top-scroll.scrollTop)>1) scroll.scrollTo({left,top,behavior:'instant'});
  }
  function scheduleWeekGroupSnap() {
    global.clearTimeout(weekSnapTimer);
    if(!weekGesture && !weekAnimating) weekSnapTimer = global.setTimeout(snapWeekScrollToGroup, 180);
  }

  function uniqueEvents(rows) {
    const found = new Map();
    (rows || []).forEach((event) => {
      const key = [event.id, event.startTime, event.endTime, event.roomId, (event.studentIds || []).slice().sort().join(',')].join('|');
      if (!found.has(key)) found.set(key, event);
    });
    return [...found.values()];
  }

  function lessonCard(event, conflict, paired = false) {
    const studentNames = event.studentNames || [];
    const status = clean(event.status).toLowerCase();
    const solo = ['attended', 'checked_in', 'present'].includes(status) && event.soloLesson;
    const names = clean(solo?.memberName) || studentNames.join('、') || '未指定學生';
    const groupLabel = solo ? '本堂單人' : (studentNames.length > 2 ? '團體課' : (studentNames.length === 2 ? '雙人課' : ''));
    const stateLabel = teacherOperations.busy(operationKey(event)) ? '處理中…' : status === 'leave'
      ? '請假'
      : (status === 'absent'
        ? '曠課'
        : (['attended', 'checked_in', 'present'].includes(status)
          ? '已簽到'
          : (status === 'cancelled'
            ? '已取消'
            : (status === 'pending_conflict' ? '待補排' : ''))));
    const details = [
      event.roomName,
      event.lessonPlanLabel,
      stateLabel,
      status === 'pending_conflict' ? event.pendingReason : ''
    ].filter(Boolean).join('・');
    const roomCharacters = Array.from(clean(event.roomName));
    const shortRoom = roomCharacters.slice(0, 5).join('') + (roomCharacters.length > 5 ? '…' : '');
    const fullRoom = roomCharacters.length > 5
      ? `<span class="lesson-room-full">${escapeHtml(clean(event.roomName))}</span>` : '';
    const pendingNote = status === 'pending_conflict' && clean(event.pendingReason)
      ? `<span class="lesson-pending-note">${escapeHtml(event.pendingReason)}</span>` : '';
    const portalAction = clean(event.portalAction);
    const eventType = clean(event.type).toLowerCase();
    const visualType = (
      ['rental', 'room_rental'].includes(eventType) || ['rental', 'room_booking'].includes(portalAction)
        ? 'rental'
        : (event.specialLesson || portalAction === 'teacher_gift' || eventType === 'teacher_gift'
        ? 'gift'
        : (portalAction === 'extra_lesson' || eventType === 'temporary' || eventType === 'extra'
          ? 'extra'
          : (portalAction === 'single_move' || eventType === 'single'
            ? 'single'
            : (eventType === 'trial' || eventType === 'trial_lesson' ? 'trial' : 'fixed'))))
    );
    const classes = [
      'lesson',
      visualType,
      status === 'leave' ? 'leave' : '',
      status === 'absent' ? 'absent' : '',
      ['attended', 'checked_in', 'present'].includes(status) ? 'attended' : '',
      status === 'cancelled' ? 'cancelled' : '',
      status === 'pending_conflict' ? 'pending-conflict' : '',
      groupLabel ? 'group-lesson' : '',
      solo ? 'solo-lesson' : '',
      conflict ? 'conflict-lesson' : ''
    ].filter(Boolean).join(' ');
    const subject = escapeHtml(event.subjectName || '');
    const subjectLabel = !subject ? '' : paired
      ? `<span class="lesson-separator">・</span><span class="lesson-subject">${subject}</span>`
      : '・' + subject;
    const trialTag = event.lessonPlanLabel === '體驗・有給薪'
      ? '<span class="intro-trial-label paid-trial-label">體驗・有給薪</span>'
      : event.lessonPlanLabel?.includes('免費試上')
        ? `<span class="intro-trial-label">${escapeHtml(event.lessonPlanLabel)}</span>` : '';
    return `<button class="${classes}" type="button" data-event="${escapeHtml(event.id)}"><span class="lesson-time">${escapeHtml(event.startTime)}～${escapeHtml(event.endTime)}${trialTag}${groupLabel ? `<em>${groupLabel}</em>` : ''}</span><strong class="lesson-student-subject"><span>${escapeHtml(names)}${subjectLabel}</span></strong><small class="lesson-room-status" title="${escapeHtml(details)}">${fullRoom}<span class="lesson-room-name">${escapeHtml(shortRoom)}</span>${stateLabel ? `<span class="lesson-state">${shortRoom ? '・' : ''}${escapeHtml(stateLabel)}</span>` : ''}${pendingNote}</small></button>`;
  }

  function overlapGroups(rows) {
    const sorted = uniqueEvents(rows).slice().sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)) || String(a.endTime).localeCompare(String(b.endTime)));
    const groups = [];
    sorted.forEach((event) => {
      const last = groups[groups.length - 1];
      if (!last || event.startTime >= last.endTime) groups.push({ events: [event], startTime: event.startTime, endTime: event.endTime });
      else {
        last.events.push(event);
        if (event.endTime > last.endTime) last.endTime = event.endTime;
      }
    });
    return groups;
  }

  function courseDisplayRank(event) {
    const status = clean(event.status).toLowerCase();
    if (['attended', 'checked_in', 'present'].includes(status)) return 0;
    if (status === 'leave' || status === 'cancelled') return 3;
    return 1;
  }

  function futureOverlapCount(rows, now) {
    const active = rows.filter(event => eventBlocksPlannerGap(event) &&
      new Date(`${event.date}T${event.endTime}:00+08:00`).getTime() > now);
    let maximum = 0;
    active.forEach(event => {
      maximum = Math.max(maximum, active.filter(other => other.startTime <= event.startTime && other.endTime > event.startTime).length);
    });
    return maximum;
  }

  function lessonDurationMinutes(row, fallback) {
    const duration = timeMinutes(row && row.endTime) - timeMinutes(row && row.startTime);
    return duration >= 30 && duration <= 300 && duration % 30 === 0
      ? duration
      : (Number(fallback) || 60);
  }

  function plannerDurationMinutes() {
    const duration = Number(planner && planner.durationMinutes);
    return duration >= 30 && duration <= 300 && duration % 30 === 0
      ? duration
      : lessonDurationMinutes(planner && planner.source, 60);
  }

  function plannerSourceMatches(event) {
    const source = planner && planner.mode === 'move' && planner.source;
    if (!source || clean(event && event.date) !== clean(source.date)) return false;
    const sourceIds = [source.id, source.sourceId, source.fixedCourseId, source.seriesId].map(clean).filter(Boolean);
    const eventIds = [event.id, event.sourceId, event.fixedCourseId, event.seriesId].map(clean).filter(Boolean);
    return sourceIds.some((id) => eventIds.includes(id));
  }

  function eventBlocksPlannerGap(event) {
    const status = clean(event && event.status).toLowerCase();
    return !['leave', 'cancelled', 'pending_conflict'].includes(status);
  }

  function continuousTeacherGapMinutes(events, date, startTime, scheduleEndMinute) {
    const startMinute = timeMinutes(startTime);
    let nextBlockMinute = scheduleEndMinute;
    (events || []).forEach((event) => {
      if (
        clean(event.date) !== clean(date) ||
        !eventBlocksPlannerGap(event) ||
        plannerSourceMatches(event) ||
        timeMinutes(event.endTime) <= startMinute
      ) return;
      const eventStartMinute = timeMinutes(event.startTime);
      nextBlockMinute = Math.min(nextBlockMinute, eventStartMinute <= startMinute ? startMinute : eventStartMinute);
    });
    return Math.max(0, Math.floor((nextBlockMinute - startMinute) / 30) * 30);
  }

  function preferredAddDuration(context) {
    return context && context.durationChosen && Number(context.durationMinutes) === 30 ? 30 : 60;
  }

  function renderWeek() {
    if (activeTab !== 'schedule') return;
    const grid = document.getElementById('weekGrid');
    const scroll = grid.parentElement;
    const priorWeek = grid.dataset.week || '';
    const priorScrollLeft = scroll.scrollLeft;
    document.getElementById('scheduleDate').value = weekStart;
    const days = Array.from({length:5}, (_, i) => addDays(weekStart, i));
    if(global.YouziClassClosureBanner)global.YouziClassClosureBanner.show(scroll.parentElement,days[0],days[4],token);
    const events = uniqueEvents((data.events || []).filter((event) => event.own));
    grid.dataset.dayWeights = JSON.stringify(days.map(day=>Math.max(1,...overlapGroups(events.filter(event=>event.date===day)).map(group=>group.events.length))));
    const startHour = Number(data.hours.start || 10);
    const endHour = Number(data.hours.end || 21);
    const scheduleStart = startHour * 60;
    const scheduleEnd = endHour * 60;
    const requiredMinutes = planner ? plannerDurationMinutes() : 0;
    const plannerSlots = new Map((planner && planner.slots || []).map((slot) => [
      `${slot.date}|${slot.startTime}`,
      slot
    ]));
    let html = '<div class="week-cell head week-corner" style="grid-column:1;grid-row:1"></div>';

    days.forEach((day, dayIndex) => {
      const groupStart = dayIndex % 2 === 0 ? ' week-day-group-start' : '';
      html += `<div class="week-cell head week-day-head${groupStart}" data-today="${day === todayKey()}" data-day-head="${escapeHtml(day)}" data-day-group="${Math.floor(dayIndex / 2)}" style="grid-column:${dayIndex + 2};grid-row:1">${escapeHtml(dayLabel(day))}</div>`;
    });

    for (let minute = startHour * 60, slotIndex = 0; minute < endHour * 60; minute += 30, slotIndex += 1) {
      const slotStart = timeText(minute);
      const slotEnd = timeText(minute + 30);
      const gridRow = slotIndex + 2;
      html += `<div class="week-cell time" style="grid-column:1;grid-row:${gridRow}">${minute % 60 === 0 ? slotStart : ''}</div>`;
      days.forEach((day, dayIndex) => {
        const rows = uniqueEvents(events.filter((event) => event.date === day && event.startTime < slotEnd && slotStart < event.endTime));
        const blockingRows = rows.filter(eventBlocksPlannerGap);
        const released = rows.length > 0 && blockingRows.length === 0;
        const fullWidthLeave = released && !planner && rows.every(event => clean(event.status).toLowerCase() === 'leave');
        const available = plannerSlots.get(`${day}|${slotStart}`);
        const past = courseSlotIsPast(day, slotStart);
        html += `<div class="week-cell${released ? ' released-slot-cell' : ''}${fullWidthLeave ? ' leave-card-cell' : ''}" style="grid-column:${dayIndex + 2};grid-row:${gridRow}">`;
        const closure=global.YouziClassClosureBanner?.get?.(day,token);
        if(closure){
          html += `<span class="closed-slot" title="${escapeHtml(closure.reason)}">停課</span>`;
        } else if (!blockingRows.length && new Date(`${day}T12:00:00`).getDay() !== 1 && !past) {
          if (available) {
            html += `<button class="empty-slot available-target" type="button" data-flow-target="${day}|${slotStart}" aria-label="${escapeHtml(`${day} ${slotStart} 可排入連續 ${requiredMinutes} 分鐘`)}"><span>可調入</span><small>${requiredMinutes} 分鐘</small></button>`;
          } else if (planner && !planner.exactTarget && !(planner.queriedDates||[]).includes(day)) {
            html += '<button class="empty-slot" type="button" data-retry-planner><span>'+ (planner.inFlight?'查詢中…':'查詢可用時段') +'</span></button>';
          } else if (planner) {
            const gapMinutes = continuousTeacherGapMinutes(events, day, slotStart, scheduleEnd);
            const shortGap = gapMinutes >= 30 && gapMinutes < requiredMinutes;
            const label = shortGap ? '時段不足' : '不可排入';
            const detail = shortGap ? `僅 ${gapMinutes} 分鐘` : '已有衝突';
            const message = shortGap
              ? `這裡只有 ${gapMinutes} 分鐘空檔，這堂課需要連續 ${requiredMinutes} 分鐘，不能排入。`
              : `這個位置無法連續保留 ${requiredMinutes} 分鐘，請選擇綠色的「可調入」時段。`;
            html += `<button class="empty-slot unavailable-target" type="button" data-unavailable-target="${day}|${slotStart}" data-unavailable-message="${escapeHtml(message)}" aria-disabled="true"><span>${label}</span><small>${detail}</small></button>`;
          } else {
            html += `<button class="empty-slot" type="button" data-empty="${day}|${slotStart}|${slotEnd}" aria-label="${escapeHtml(`${day} ${slotStart} 選擇學生調入`)}"></button>`;
          }
        } else if (!blockingRows.length && new Date(`${day}T12:00:00`).getDay() === 1) {
          html += '<span class="closed-slot">公休</span>';
        }
        html += '</div>';
      });
    }

    days.forEach((day, dayIndex) => {
      overlapGroups(events.filter((event) => event.date === day)).forEach((group) => {
        const startMinute = timeMinutes(group.startTime);
        const endMinute = timeMinutes(group.endTime);
        const rowStart = 2 + Math.max(0, Math.floor((startMinute - scheduleStart) / 30));
        const rowSpan = Math.max(1, Math.ceil((endMinute - Math.max(startMinute, scheduleStart)) / 30));
        const placement = `grid-column:${dayIndex + 2};grid-row:${rowStart}/span ${rowSpan}${group.events.every(event => !eventBlocksPlannerGap(event)) && (planner || group.events.some(event => clean(event.status).toLowerCase() !== 'leave')) ? ';margin-right:46%' : ''}`;
        if (group.events.length === 1) html += `<div class="lesson-placement" style="${placement}">${lessonCard(group.events[0], false)}</div>`;
        else {
          const count = futureOverlapCount(group.events, Date.now());
          const conflict = count > 1;
          html += `<div class="lesson-placement lesson-overlap-placement${conflict ? ' has-conflict' : ''}" style="${placement}">${conflict ? `<div class="overlap-note">⚠ 同時${count}堂</div>` : ''}<div class="lesson-cluster${conflict ? ' conflict' : ''}">`;
          group.events.slice().sort((a, b) => courseDisplayRank(a) - courseDisplayRank(b)).forEach((event) => { html += lessonCard(event, conflict && eventBlocksPlannerGap(event), true); });
          html += '</div></div>';
        }
      });
    });

    if (grid.innerHTML !== html) grid.innerHTML = html;
    grid.dataset.week = weekStart;
    requestAnimationFrame(() => {
      updateWeekViewport();
      if (priorWeek === weekStart) {
        scroll.scrollLeft = priorScrollLeft;
        return;
      }
      const todayIndex = days.indexOf(todayKey());
      if (!priorWeek && todayIndex >= 0) {
        const groupIndex = Math.floor(todayIndex / 2);
        const groupHead = grid.querySelector(`.week-day-head[data-day-group="${groupIndex}"]`);
        const timeColumn = grid.querySelector('.week-corner');
        const target = groupHead
          ? groupHead.offsetLeft - (timeColumn ? timeColumn.offsetWidth : 0)
          : 0;
        const maxScroll = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
        scroll.scrollLeft = Math.min(maxScroll, Math.max(0, target));
        return;
      }
      scroll.scrollLeft = 0;
    });
  }

  let reviewPanel, reviewAccount, reviewTeacher, lastReviewRead = 0, reviewTimer, reviewListPending, reviewShown = '';
  let reviewPoll,openHistoryStudent;
  const reviewVersions=new Map();
  const reviewNotices=document.querySelectorAll('.pr-results');
  function clearPassPanel() {
    global.clearTimeout(reviewPoll);
    reviewVersions.clear();
    const old=reviewPanel;
    reviewPanel=null;
    old?.close();
    reviewNotices.forEach(box=>{box.hidden=true;box.replaceChildren();});
  }
  function updateReviewResults(panel,rows) {
    if(!passLive || panel!==reviewPanel || !Array.isArray(rows))return;
    for(const row of rows){
      // A course history that was already open may predate the approval.
      const changed=reviewVersions.get(row.studentId)!==row.version;
      reviewVersions.set(row.studentId,row.version);
      if(changed && row.status==='done' && openHistoryStudent?.id===row.studentId &&
        !document.getElementById('teacherHistoryPanel').hidden)mountTeacherHistory(openHistoryStudent);
    }
    const decisions=rows.filter(row=>row.status==='done'||row.status==='returned');
    for(const box of reviewNotices) {
      const expanded=box.querySelector('details')?.open;
      box.replaceChildren();
      const bound=decisions.filter(row=>row.status==='done' && row.bound);
      const archive=document.createElement('details');
      if(bound.length){
        const summary=document.createElement('summary');
        summary.textContent='核對已通過並已綁定（'+bound.length+' 位）';
        archive.open=!!expanded;
        archive.append(summary);
      }
      for(const row of decisions) {
        const returned=row.status==='returned',invite=!returned&&row.canInvite&&!row.bound;
        const article=document.createElement('article'),heading=document.createElement('strong');
        if(returned)article.className='pr-returned';
        heading.textContent=row.studentName+' · '+(returned?'教室已退回':'核對已通過');
        const actions=document.createElement('div');
        actions.className='pr-result-actions';
        const student={id:row.studentId,name:row.studentName};
        function addAction(title,handler,primary=false){
          const button=document.createElement('button');
          button.type='button';
          button.className=primary?'btn primary':'btn';
          button.textContent=title;
          button.onclick=()=>{
            if(passLive && panel===passReview() && !data.passReviewReadOnly)handler();
          };
          actions.append(button);
        }
        addAction(returned?'查看退回原因':'查看上課證',()=>panel.open(student));
        if(invite)addAction('邀請家長綁定',()=>studentBindings()?.open(student),true);
        article.append(heading,actions);
        (bound.includes(row)?archive:box).append(article);
      }
      if(bound.length)box.append(archive);
      box.hidden=!decisions.length;
    }
  }
  function waitForReview(panel) {
    global.clearTimeout(reviewPoll);
    reviewPoll=global.setTimeout(()=>{
      if(panel===reviewPanel && passLive && !document.hidden && activeTab!=='payroll'){
        waitForReview(panel);
        queuePassCheck();
      }
    },60000);
  }
  function passReview() {
    if (!teacherPassToolsEnabled || !token || data.passReviewEnabled !== true || !global.TeacherPassReview) return null;
    if (!reviewPanel || reviewAccount !== token || reviewTeacher !== data.teacher?.id) {
      clearPassPanel();
      const activeAccount = token, activeTeacher = data.teacher.id;
      reviewAccount = activeAccount;
      reviewTeacher = activeTeacher;
      lastReviewRead = 0;
      // The server grants live review only on a verified week read.
      const live=passLive;
      const active = () => reviewPanel === panel && teacherPassToolsEnabled && data.passReviewEnabled === true &&
        activeAccount === token && activeTeacher === data.teacher?.id;
      const panel = global.TeacherPassReview.create({
        live,rehearsal:!live,
        onChange:row=>{
          if(!active())return;
          if(row.status==='pending')waitForReview(panel);
          queuePassCheck();
        },
        api:async payload => {
          const write=live&&passLive&&!passReadOnly&&!data.passReviewReadOnly&&['report','forgot'].includes(payload.action);
          if (!active() || (!write&&!['list','detail'].includes(payload.action))) throw Error('唯讀預覽，無法儲存。');
          const result = await invoke('coursePortalTeacherData',{sessionToken:activeAccount,passReview:true,...payload});
          if (!active() || (result?.row && result.row.teacherId !== activeTeacher) ||
              result?.rows?.some(row => row.teacherId !== activeTeacher)) throw Error('請重新登入。');
          return result;
        },
        readOnly:()=>data.passReviewReadOnly===true,
        account:()=>active()?token:'',today:todayKey,openBinding:student=>{
          if(active()&&live&&passLive&&!data.passReviewReadOnly)studentBindings()?.open(student);
        }
      });
      reviewPanel = panel;
    }
    return reviewPanel;
  }
  function queuePassCheck() {
    if (!data.passReviewEnabled || document.hidden) return;
    global.clearTimeout(reviewTimer);
    // Let the existing profile / announcement reminder finish first.
    reviewTimer=global.setTimeout(() => {
      if (activeTab==='schedule' && teacherUtilityStatusLoading) queuePassCheck();
      else checkPassTasks();
    }, 250);
  }
  function paintPassRoster(force=false) {
    const review=passReview();
    if (!review) return;
    review.paint();
    if (force || Date.now()-lastReviewRead>30000) queuePassCheck();
  }
  async function checkPassTasks() {
    const panel=passReview(), account=token, teacher=data.teacher?.id;
    if (!panel || !teacher || document.hidden || reviewListPending || activeTab==='payroll') return;
    const day=todayKey(), storageKey='youzi.teacherPortal.passReview.v1.'+encodeURIComponent(teacher);
    const shown=()=>{
      if (reviewShown===storageKey+'|'+day) return true;
      try {return global.localStorage.getItem(storageKey)===day;} catch (_) {return false;}
    };
    const ready=()=>panel===reviewPanel && data.teacher?.id===teacher && token===account && token!=='readonly-preview' && !data.passReviewReadOnly &&
      data.passReviewEnabled===true && !document.hidden && activeTab==='schedule' &&
      !planner && !teacherUtilityStatusLoading && !trackingOverlayOpen() && !document.querySelector('dialog[open]') &&
      !teacherOperations.hasPending() && !feedbackTarget && !shown();
    if (activeTab==='schedule' && !ready() && !passLive) return;
    reviewListPending=true;
    try {
      const result=await panel.refresh();
      if (!result || panel!==reviewPanel || token!==account || data.teacher?.id!==teacher) return;
      if (!result.enabled && !result.readOnly) {
        updatePassAccess(null);
        data.passReviewEnabled=false;
        if (activeTab==='students')renderRoster();
        return;
      }
      lastReviewRead=Date.now();
      if(passLive && result.enabled && !result.readOnly && Array.isArray(result.rows)){
        updateReviewResults(panel,result.rows);
        if(result.rows.some(r=>r.status==='pending'))waitForReview(panel);
        else global.clearTimeout(reviewPoll);
      }
      if (result.readOnly || !result.reminders || result.today!==day || !ready()) return;
      // A cached week can contain cancelled lessons. Use a verified schedule and
      // check the official closure before ever marking a reminder as delivered.
      const current=data.week?.start<=day && day<=data.week?.end && isRecentlyVerifiedWeek(data.week.start);
      const snapshot=current ? data : await invoke('coursePortalTeacherData',{
        sessionToken:account,weekStart:day,scheduleDays:1,includePayroll:false
      });
      if (!ready() || snapshot.passReviewEnabled!==true || snapshot.teacher?.id!==teacher) return;
      const candidates=global.TeacherPassReview.scheduled(result.rows,snapshot.events,day,
        global.YouziClassClosureBanner?.get?.(day,account));
      if (!candidates.length) return;
      const check=await invoke('coursePortalClassClosures',{sessionToken:account,startDate:day,endDate:day});
      if (!Array.isArray(check.closures) || check.closures.length || day!==todayKey() || !ready()) return;
      if (panel.remind(candidates)) {
        reviewShown=storageKey+'|'+day;
        try {global.localStorage.setItem(storageKey,day);} catch (_) {}
      }
    } catch (_) {
      // Failed reads are not an empty list. The roster can still retry a detail directly.
      if (token===account && activeTab==='students') toast('核對進度暫時無法更新，可點「核對課表」重新查詢。','error');
    } finally { reviewListPending=false; }
  }

  let rosterBindings;
  function studentBindings() {
    if (!teacherPassToolsEnabled) return null;
    if (!rosterBindings && typeof global.createRosterBindings === 'function') {
      rosterBindings = global.createRosterBindings({invoke,session:()=>token,week:()=>weekStart,
        roster:()=>data.roster,current:()=>quickContext,showQuick,escapeHtml,toast,
        reviewEnabled:()=>data.passReviewEnabled===true,
        openReview:student=>{
          const panel=passReview();
          if (!panel) return toast('請重新整理後再核對。','error');
          closeQuick();
          panel.open(student);
        }});
    }
    return rosterBindings;
  }
  global.addEventListener('focus', () => {feedbackClient?.ui?.refresh();if(passLive && data.passReviewEnabled)queuePassCheck();});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) feedbackClient?.ui?.refresh();
    if (!document.hidden && activeTab === 'students') studentBindings()?.load(true);
    if (!document.hidden && data.passReviewEnabled) queuePassCheck();
  });

  function currentIrregularStudents(courses, day) {
    const ids = new Set();
    for (const course of courses || []) {
      if (course.enabled === false) continue;
      const active = [...(course.intervals || []),course].some(range =>
        (!range.effectiveDate || range.effectiveDate <= day) && (!range.resumedFrom || day < range.resumedFrom));
      if (active) for (const id of course.studentIds || []) ids.add(clean(id));
    }
    return ids;
  }

  function rosterName(student, irregular) {
    const name = clean(student.name);
    // A shared course has a single roster ID. Split only its display name.
    const label = /^\p{Script=Han}{2,4}-\p{Script=Han}{2,4}$/u.test(name) ? name.replace('-', '－') : name;
    const names = label.split(/\s*[－、／]\s*|\s+-\s+/u).filter(Boolean);
    const lines = names.map(part => '<span class="roster-person">'+escapeHtml(part)+'</span>').join('');
    const note = irregular.has(clean(student.id)) ? '<small class="roster-irregular">（不定時）</small>' : '';
    return '<strong title="'+escapeHtml(name)+'">'+lines+note+'</strong>';
  }

  let teacherPassToolsEnabled = false, passReadOnly = true, passLive = false, passAssets, passGrant = 0;
  const passPreview = document.getElementById('passMessagePreview');
  passPreview?.addEventListener('click', () => passReview()?.previewMessages());

  function loadPassAssets() {
    if (!passAssets) {
      const files = ['student-class-pass.css','course-history-view.css','teacher-pass-review.css','pass-review-bottom.css',
        'student-class-pass.js','course-history-view.js','teacher-roster-bindings.js',
        'pass-review-card.js','pass-review-bottom.js','pass-review-plan.js','pass-review-trial.js','teacher-pass-review.js'];
      passAssets = Promise.all(files.map(file => new Promise((resolve,reject) => {
        const style = file.endsWith('.css');
        const node = document.createElement(style ? 'link' : 'script');
        const url = file + '?v=20261223-card3';
        if (style) { node.rel = 'stylesheet'; node.href = url; }
        else { node.async = false; node.src = url; }
        node.onload = resolve;
        node.onerror = () => { node.remove(); reject(Error(file)); };
        document.head.append(node);
      }))).catch(error => { passAssets = null; throw error; });
    }
    return passAssets;
  }
  // The common login page returns to the base URL. Keep only the opaque
  // report id in this tab until the teacher receives a fresh server grant.
  const feedbackKey='youzi.teacher.feedback.target.v1';
  const feedbackTarget=(()=>{
    const id=new URLSearchParams(location.search).get('feedback')||'';
    const valid=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
    if(valid(id)){
      try{sessionStorage.setItem(feedbackKey,JSON.stringify({id,expires:Date.now()+900000}));}catch(_){}
      return id;
    }
    try{
      const value=JSON.parse(sessionStorage.getItem(feedbackKey));
      if(value?.expires>Date.now()&&valid(value.id))return value.id;
    }catch(_){}
    return '';
  })();
  const feedbackHost=document.getElementById('teacherAttendanceFeedback');
  let feedbackClient=null,feedbackAssets=null;
  function stopAttendanceFeedback(){
    feedbackClient?.ui?.destroy();
    feedbackClient=null;
    if(feedbackHost){feedbackHost.hidden=true;feedbackHost.replaceChildren();}
  }
  function setupAttendanceFeedback(account,teacher){
    if(!feedbackHost||feedbackClient?.active())return;
    stopAttendanceFeedback();
    const scope={active:()=>feedbackClient===scope&&token===account&&data.teacher?.id===teacher&&passLive&&!passReadOnly&&teacherPassToolsEnabled};
    feedbackClient=scope;
    if(!feedbackAssets){
      feedbackAssets=Promise.all(['css','js'].map(ext=>new Promise((resolve,reject)=>{
        const style=ext==='css',el=document.createElement(style?'link':'script');
        const url='teacher-attendance-feedback.'+ext+'?v=20261223-family2';
        if(style){el.rel='stylesheet';el.href=url;}else el.src=url;
        el.onload=resolve;
        el.onerror=()=>{el.remove();reject(Error(ext));};
        document.head.append(el);
      }))).catch(error=>{feedbackAssets=null;throw error;});
    }
    feedbackAssets.then(()=>{
      if(!scope.active())return;
      try{sessionStorage.removeItem(feedbackKey);}catch(_){}
      scope.ui=global.TeacherAttendanceFeedback.mount(feedbackHost,{
        active:scope.active,visible:()=>activeTab==='schedule'&&!document.hidden,target:feedbackTarget,
        resize:()=>requestAnimationFrame(updateWeekViewport),
        locate:row=>locateFeedback(row,scope.active),
        api:async payload=>{
          if(!scope.active())throw Error();
          const result=await invoke('coursePortalTeacherData',{sessionToken:account,attendanceFeedback:true,...payload});
          if(!scope.active())throw Error();
          return result;
        }
      });
    }).catch(()=>{
      if(!scope.active())return;
      const retry=document.createElement('button');
      retry.type='button';retry.className='btn';retry.textContent='家長簽到回報載入失敗，點此重試';
      retry.onclick=()=>{if(scope.active()){stopAttendanceFeedback();setupAttendanceFeedback(account,teacher);}};
      feedbackHost.hidden=false;
      feedbackHost.replaceChildren(retry);
    });
  }
  async function locateFeedback(row,active){
    const busy=()=>!active()||activeTab!=='schedule'||teacherOperations.hasPending()||planner||quickContext;
    if(busy())throw Error('請先完成目前的課表操作。');
    const ready=await selectScheduleDay(row.date,true);
    if(!ready||busy()||weekStart!==row.date)throw Error('課表尚未更新，請重新整理。');
    const lessons=data.events.filter(e=>e.own&&e.date===row.date&&
      (!row.startTime||row.startTime===e.startTime)&&(!row.endTime||row.endTime===e.endTime));
    let matches=lessons.filter(e=>row.eventId&&[e.id,e.sourceId,e.portalChangeId].includes(row.eventId));
    if(!matches.length&&row.courseId)matches=lessons.filter(e=>[e.fixedCourseId,e.sourceId,e.courseId].includes(row.courseId));
    const lesson=matches.length===1&&matches[0];
    const el=lesson&&[...document.querySelectorAll('#weekGrid [data-event]')].find(button=>button.dataset.event===lesson.id);
    if(!el)throw Error('無法對應到唯一課程，請核對當日課表或聯絡教室。');
    el.classList.add('tf-highlight');
    el.scrollIntoView({block:'center',inline:'nearest'});
    openQuickForLesson(lesson);
  }
  function updatePassAccess(week) {
    const grant = ++passGrant, account = token, teacher = week?.teacher?.id;
    if (!account || !teacher || week.teacherPassToolsVersion !== 1 || week.passReviewEnabled !== true) {
      teacherPassToolsEnabled = false;
      if (passPreview) passPreview.hidden = true;
      passReadOnly = true;
      passLive = false;
      stopAttendanceFeedback();
      global.clearTimeout(reviewTimer);
      clearPassPanel();
      document.getElementById('bindingInbox').hidden = true;
      if (!document.getElementById('teacherHistoryPanel').hidden) closeHistory();
      return;
    }
    passReadOnly = week.passReviewReadOnly !== false || account === 'readonly-preview';
    const live=week.passReviewLive===true && !passReadOnly;
    if (reviewPanel && (reviewAccount !== account || reviewTeacher !== teacher || passLive!==live))clearPassPanel();
    passLive=live;
    if (!live) stopAttendanceFeedback();
    if (teacherPassToolsEnabled) {
      if(live) setupAttendanceFeedback(account,teacher);
      return;
    }
    loadPassAssets().then(() => {
      if (grant !== passGrant || token !== account || data.teacher?.id !== teacher) return;
      teacherPassToolsEnabled = data.passReviewEnabled = true;
      data.passReviewReadOnly = passReadOnly;
      if(live) setupAttendanceFeedback(account,teacher);
      if (passPreview) passPreview.hidden = false;
      if (activeTab === 'students') renderRoster();
      queuePassCheck();
    }).catch(() => {
      if (grant === passGrant && token === account) toast('上課證功能載入失敗，請重新整理。','error');
    });
  }

  function renderRoster() {
    const query = clean(rosterQuery).toLocaleLowerCase('zh-Hant');
    const rows = data.roster.filter((student) => {
      if (!query) return true;
      const studentName = clean(student && student.name).toLocaleLowerCase('zh-Hant');
      return studentName.includes(query);
    });
    document.getElementById('rosterBadge').textContent = query
      ? `${rows.length}/${data.roster.length} 位`
      : `${data.roster.length} 位`;
    if (!rows.length) {
      document.getElementById('rosterList').innerHTML = query
        ? `<p class="muted teacher-roster-empty">找不到符合「${escapeHtml(rosterQuery)}」的學生。</p>`
        : '<p class="muted teacher-roster-empty">目前沒有可顯示的學生。</p>';
      return;
    }
    const irregular = currentIrregularStudents(data.irregularCourses, todayKey());
    document.getElementById('rosterList').innerHTML = rows.map((student) => {
      return `<article class="list-row teacher-roster-row">${rosterName(student, irregular)}${teacherPassToolsEnabled ? `<button class="btn teacher-roster-binding" type="button" data-student-action="${escapeHtml(student.id)}" aria-label="管理${escapeHtml(student.name)}的綁定權限"><span>綁定權限</span><span>查看帳號 ›</span></button>` : ''}<span class="teacher-roster-actions">${teacherPassToolsEnabled ? `<button class="btn primary" type="button" data-view-history="${escapeHtml(student.id)}">課程紀錄</button>` : ''}<button class="btn" type="button" data-edit-student="${escapeHtml(student.id)}">編輯資料</button><button class="btn" type="button" data-bonus-student="${escapeHtml(student.id)}" data-bonus-name="${escapeHtml(student.name)}" aria-label="教務申請"><span>教務</span><span>申請</span></button></span></article>`;
    }).join('');
    studentBindings()?.load();
    if (data.passReviewEnabled) paintPassRoster();
  }

  function rosterStudent(studentId) {
    return data.roster.find((row) => clean(row.id) === clean(studentId)) || null;
  }

  function openStudentEdit(studentId) {
    const student = rosterStudent(studentId);
    if (!student) return;
    const form = document.getElementById('studentEditForm');
    form.elements.studentId.value = student.id;
    form.elements.name.value = student.name || '';
    form.elements.phone.value = student.phone || '';
    document.getElementById('studentEditModal').classList.remove('hidden');
    requestAnimationFrame(() => form.elements.name.focus());
  }

  function closeStudentEdit() {
    document.getElementById('studentEditModal').classList.add('hidden');
  }

  function openStudentStop(studentId, effectiveDate, subjectId) {
    const student = rosterStudent(studentId);
    if (!student) return;
    const button = document.getElementById('confirmStudentStop');
    if (!effectiveDate || effectiveDate < todayKey()) {toast('請從今天或未來的課堂選擇停課起點。','error');return;}
    button.dataset.studentId = student.id;
    button.dataset.subjectId = subjectId || "";
    button.dataset.effectiveDate = effectiveDate;
    document.getElementById('stopEffectiveDate').textContent = effectiveDate;
    document.getElementById('stopStudentName').textContent = (student.name || '這位學生') + '・' + subjectNameById(subjectId);
    document.getElementById('studentStopModal').classList.remove('hidden');
  }

  function closeStudentStop() {
    const button = document.getElementById('confirmStudentStop');
    delete button.dataset.studentId;
    delete button.dataset.effectiveDate;
    document.getElementById('studentStopModal').classList.add('hidden');
  }

  function payrollShareLabel(row) {
    if (row.splitType === 'fixed' || Number(row.hourlyFee) > 0) return `${money(row.hourlyFee || row.splitValue || 0)}/堂`;
    const raw = [row.rate, row.shareRate, row.allotRate, row.percentage, row.splitType === 'ratio' ? row.splitValue : null].find(value => value !== undefined && value !== null && value !== '');
    if (raw === undefined) return '—';
    const number = Number(raw);
    return Number.isFinite(number) ? `${Math.round((Math.abs(number) <= 1 ? number * 100 : number) * 100) / 100}%` : clean(raw);
  }

  function renderPayroll() {
    const list = document.getElementById('payrollList');
    const waiting = payrollStatus === 'idle' || payrollStatus === 'loading';
    list.setAttribute('aria-busy', String(waiting));
    if (waiting) {list.innerHTML = '<div class="teacher-payroll-loading" role="status"><span class="teacher-payroll-spinner" aria-hidden="true"></span><div><strong>請稍等，正在查詢薪資…</strong><p>資料讀取完成後會顯示在這裡。</p></div></div>';return;}
    if (payrollStatus === 'error') {list.innerHTML = '<div class="teacher-payroll-loading" role="alert">薪資讀取失敗，請按「查詢」重試。</div>';return;}

    const rows = data.payroll || [];
    const adjustments = data.adjustments || [];
    const valueOf = (row, keys, fallback = '') => {
      for (const key of keys) if (row[key] !== undefined && row[key] !== null && row[key] !== '') return row[key];
      return fallback;
    };
    const items = rows.map((row) => ({
      payoutLabel: window.YouziPayrollPayout.label(row, {teacherMobile:true}),
      kind: 'lesson',
      date: valueOf(row, ['date','courseDate','lessonDate'], payrollMonth),
      name: valueOf(row, ['studentName','subjectName'], '課堂'),
      timeLabel: [
        row.soloLesson ? `僅${row.soloLesson.memberName}上課` : '',
        row.durationMinutes ? `${row.startTime || ''}–${row.endTime || ''}・${row.durationMinutes}分鐘` : ''
      ].filter(Boolean).join('｜'),
      subject: valueOf(row, ['subjectName','courseName']),
      collected: valueOf(row, ['lessonPrice','tuitionAmount','courseAmount','feeAmount'], null),
      rate: payrollShareLabel(row),
      amount: Number(valueOf(row, ['teacherAmount','amount','payAmount'], 0))
    })).concat(adjustments.map((row) => {
      const type = clean(valueOf(row, ['type'], 'adjustment')).toLowerCase();
      const rawAmount = Number(valueOf(row, ['amount'], 0));
      const deduction = ['deduction', 'penalty', 'late_attendance_fee', 'attendance_cancellation_fee']
        .includes(type);
      return {
        kind: 'adjustment',
        date: valueOf(row, ['date','month'], payrollMonth),
        name: valueOf(row, ['note','reason'], '獎勵／扣款'),
        subject: deduction || rawAmount < 0 ? '扣款' : '額外獎金',
        collected: 0,
        rate: '—',
        amount: deduction ? -Math.abs(rawAmount) : rawAmount
      };
    })).sort((a, b) => `${a.date}|${a.name}`.localeCompare(`${b.date}|${b.name}`, 'zh-Hant'));
    const lessonItems = items.filter(row => row.kind === 'lesson');
    const bonusItems = items.filter(row => row.kind === 'adjustment' && row.amount >= 0);
    const deductionItems = items.filter(row => row.kind === 'adjustment' && row.amount < 0);
    const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
    const lessonTotal = sum(lessonItems), bonusTotal = sum(bonusItems), deductionTotal = -sum(deductionItems);
    const summary = `<div class="payroll-summary" aria-label="本月薪資合計"><div><span>課堂收入</span><strong>${money(lessonTotal)}</strong></div><button type="button" data-payroll-jump="payrollBonusDetails" aria-label="查看額外獎金明細"><span>額外獎金</span><strong>${money(bonusTotal)}</strong><small>查看明細 ↓</small></button><button type="button" data-payroll-jump="payrollDeductionDetails" aria-label="查看扣款明細"><span>扣款</span><strong>${money(deductionTotal)}</strong><small>查看明細 ↓</small></button><div class="payroll-summary-total"><span>合計</span><strong>${money(lessonTotal + bonusTotal - deductionTotal)}</strong></div></div>`;
    const groups = new Map();
    lessonItems.forEach((item) => {
      const key = item.date || '日期未提供';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    const lessons = [...groups.entries()].map(([date, dayRows]) => `<section class="payroll-day"><h3>${escapeHtml(date)}</h3><table class="payroll-lines"><thead><tr><th scope="col">姓名</th><th scope="col">收費</th><th scope="col">分成</th><th scope="col">所得</th></tr></thead><tbody>${dayRows.map((row) => `<tr><th scope="row">${escapeHtml(row.name)}${row.timeLabel ? `<small style="display:block">${escapeHtml(row.timeLabel)}</small>` : ''}</th><td>${row.collected !== null ? money(row.collected) : '—'}</td><td>${escapeHtml(row.rate)}</td><td class="payroll-income">${money(row.amount)}</td></tr>${row.payoutLabel ? `<tr><td colspan="4" style="text-align:left;font-size:13px;padding-top:0;color:#346b58">${escapeHtml(row.payoutLabel)}</td></tr>` : ''}`).join('')}</tbody></table></section>`).join('');
    const adjustmentSection = (title, rows, id) => rows.length ? `<section class="payroll-extra" id="${id}" tabindex="-1"><h3>${title}</h3><table><thead><tr><th>日期</th><th>項目／原因</th><th>金額</th></tr></thead><tbody>${rows.map(row => `<tr><td>${escapeHtml(row.date)}</td><td>${escapeHtml(row.name)}</td><td>${money(row.amount)}</td></tr>${row.payoutLabel ? `<tr><td colspan="4" style="text-align:left;font-size:13px;padding-top:0;color:#346b58">${escapeHtml(row.payoutLabel)}</td></tr>` : ''}`).join('')}</tbody></table></section>` : '';
    document.getElementById('payrollList').innerHTML = summary + window.YouziPayrollPayout.render(data, data.teacher && data.teacher.id, {teacherMobile:true,month:payrollMonth}) + (items.length ? lessons + adjustmentSection('額外獎金', bonusItems, 'payrollBonusDetails') + adjustmentSection('扣款', deductionItems, 'payrollDeductionDetails') : '<p class="muted">這個月份目前沒有薪資資料。</p>');
  }

  let followupTab = 'irregular';
  function renderIrregularCourses() {
    const irregular = data.irregularCourses || [], stopped = data.stoppedCourses || [];
    document.getElementById('irregularToggle').disabled = false;
    document.getElementById('irregularCount').textContent = `（${irregular.length}）`;
    document.getElementById('irregularActiveTab').setAttribute('aria-pressed', String(followupTab === 'irregular'));
    document.getElementById('stoppedStudentsTab').setAttribute('aria-pressed', String(followupTab === 'stopped'));
    document.getElementById('irregularActiveTab').classList.toggle('active', followupTab === 'irregular');
    document.getElementById('stoppedStudentsTab').classList.toggle('active', followupTab === 'stopped');
    const rows = followupTab === 'stopped' ? stopped : irregular;
    document.getElementById('irregularList').innerHTML = rows.map(row => `<button type="button" class="btn teacher-irregular-row" style="width:100%;text-align:left" data-followup-id="${escapeHtml(row.id)}"><span>${escapeHtml(row.studentName || studentNamesByIds(row.studentIds).join('－'))} · ${escapeHtml(subjectNameById(row.subjectId))}</span></button>`).join('') || `<p class="muted">目前沒有${followupTab === 'stopped' ? '停課' : '不定時'}學生。</p>`;
  }
  function chooseFixedFrequency(row) {
    showQuick('固定調課', (row.studentNames || studentNamesByIds(row.studentIds)).join('、'),
      '<button type="button" data-fixed-frequency="1">每週上課</button><button type="button" data-fixed-frequency="2">隔週上課</button>', {type:'fixed-frequency',row});
  }

  let shownLoginNotice = '';
let inactivityChecked='';
  function trackingOverlayOpen(){
    return ['teacherDailyReminderBackdrop','teacherMoreBackdrop','teacherQuickBackdrop','teacherAnnouncementBackdrop'].some(overlayIsOpen) ||
      Boolean(document.querySelector('[role="dialog"]:not(.hidden):not([hidden]):not([aria-hidden="true"])')?.getClientRects().length);
  }
  async function checkInactivity(){
    if(data.inactivityEnabled!==true||!token||activeTab!=='schedule'||document.hidden||
       teacherOperations.hasPending()||trackingOverlayOpen())return;
    const account=token,key=account+'|'+todayKey();
    if(inactivityChecked===key)return;
    inactivityChecked=key;
    try{
      const result=await invoke('coursePortalTeacherData',{sessionToken:account,inactivity:true,action:'review'});
      if(token!==account||result.enabled!==true)return;
      if(result.changed){clearCache();await load(true);}
      if(token!==account||activeTab!=='schedule'||document.hidden||trackingOverlayOpen()){
        inactivityChecked='';return;
      }
      if(result.rows?.length)showTrackingList(result.rows);
    }catch(error){inactivityChecked='';}
  }
  function showTrackingList(rows){
    showQuick('學生上課追蹤','已滿三週沒有上課，請逐一確認。',rows.map((row,i)=>
      '<button type="button" data-tracking-index="'+i+'">'+escapeHtml(row.name||'學生')+' · '+escapeHtml(row.subject)+
      '｜'+row.days+' 天 · '+(row.stage==='autoStopped'?'已自動停課':row.stopped?'已停課':'不定時')+'</button>'
    ).join('')+'<button type="button" data-cancel-flow>稍後處理</button>',{type:'tracking-list',rows});
  }
  function showTrackingCourse(rows,index){
    const item=rows[index],stopped=item.stopped;
    const original=(stopped?data.stoppedCourses:data.irregularCourses||[])?.find(row=>row.id===item.id);
    const row={...original,id:item.id,studentName:item.name,studentIds:[item.studentId],subjectId:item.subjectId};
    const account=item.fee>0?'已上課尚欠 NT$'+Number(item.fee).toLocaleString('zh-TW')+'。請提醒學生或家長繳清已上課的差額。':
      item.fee===0?'已上課費用已結清。':'學費由櫃檯核對，請勿依整期金額催繳。';
    const guidance=stopped?(item.stage==='autoStopped'?'已滿六週，系統已轉為停課。':'目前已停課。')+account:
      (item.canAutoStop?'維持不定時後，每週提醒。若滿六週仍未上課且沒有預約，系統將轉為停課。':'請確認是否維持不定時，或安排上課。');
    showQuick(item.name+' · '+item.subject,'最後上課日 '+item.last+'｜已 '+item.days+' 天未上課',
      '<p class="teacher-quick-description">'+escapeHtml(guidance)+'</p>'+
      (original?'<button type="button" data-followup-action="single">安排一堂課</button>':'')+
      (stopped?'<button type="button" data-followup-action="irregular">改回不定時</button><button type="button" data-tracking-decision>已查看，維持停課</button>':
      '<button type="button" data-tracking-decision>繼續維持不定時</button><button type="button" data-followup-action="stop">辦理停課</button>')+
      '<button type="button" data-tracking-back>返回追蹤名單</button>',
      {type:'followup-choice',row,stopped,tracking:{rows,item}});
  }
  async function trackingDecision(context,button){
    const {rows,item}=context.tracking,account=token;
    button.disabled=true;
    try{
      const result=await invoke('coursePortalTeacherData',{sessionToken:account,inactivity:true,key:item.key,
        action:item.stopped?'acknowledge':'keep'});
      if(account!==token||context!==quickContext)return;
      if(!result.ok){toast('課程已變更，請重新整理後確認。','error');return;}
      const next=rows.filter(r=>r.key!==item.key);
      if(next.length)showTrackingList(next);else closeQuick();
    }catch(e){toast('未能儲存，請再試一次。','error');}
    finally{button.disabled=false;}
  }

  function renderAll() {
    if (data.loginNotice && data.loginNotice.loginAtText && shownLoginNotice !== data.loginNotice.loginAtText) {
      shownLoginNotice = data.loginNotice.loginAtText;
      const prior = document.getElementById('teacherLoginNotice');
      if (prior) prior.remove();
      const notice = document.createElement('p');
      notice.id='teacherLoginNotice';notice.className='teacher-login-notice teacher-login-toast';
      notice.setAttribute('role','status');
      notice.textContent = data.loginNotice.previousLoginAtText ? '上次登入：' + data.loginNotice.previousLoginAtText + '。若不是本人操作，請聯絡管理者。' : '這是首次記錄的登入。';
      document.body.appendChild(notice);
      global.setTimeout(()=>notice.classList.add('is-leaving'),3000);
      global.setTimeout(()=>notice.remove(),3400);
    }
    renderWeek();
    if (activeTab === 'students') { renderRoster(); renderIrregularCourses(); }
    if (activeTab === 'payroll') renderPayroll();
    showBound(true);
    if(data.inactivityEnabled===true)checkInactivity();
    if(data.passReviewEnabled===true)queuePassCheck();
  }

  function showDataFreshness(text, canRetry) {
    const node = document.getElementById('teacherDataFreshness');
    if (node) { node.textContent = text || ''; node.hidden = !text; }
    const retry = document.getElementById('retryTeacherData');
    if (retry) retry.hidden = !canRetry;
  }

  let dataRequestVersion = 0;
  async function fetchData(force) {
    const requestVersion = ++dataRequestVersion;
    const operationVersion = teacherOperations.version();
    const cacheRevision = viewCache.revision(), account = token;
    if (activeTab === 'payroll') {
      const queryVersion = ++payrollQueryVersion, month = payrollMonth;
      const cachedPayroll = !force && viewCache.get('payroll:' + month);
      if (cachedPayroll) { mergeData(cachedPayroll); payrollStatus = 'ready'; renderPayroll(); return; }
      payrollStatus = 'loading'; renderPayroll();
      try {
        const sessionToken = token;
        const result = await viewCache.load('payroll:' + month, () => invoke('coursePortalTeacherData', {
          sessionToken, weekStart, month, includePayroll: true, payrollOnly: true
        }), 60 * 1000);
        if (queryVersion !== payrollQueryVersion || month !== payrollMonth || operationVersion !== teacherOperations.version() || cacheRevision !== viewCache.revision() || account !== token) return;
        mergeData(result); payrollStatus = 'ready'; renderPayroll();
      } catch (error) {
        if (queryVersion !== payrollQueryVersion) return;
        payrollStatus = 'error'; renderPayroll(); throw error;
      }
      return;
    }
    const requestedWeek = weekStart;
    const cached = !force ? readCache(weekStart, payrollMonth) : null;
    if (cached) {
      mergeData(cached);
      renderAll();
      if (isRecentlyVerifiedWeek(requestedWeek)) {
        showDataFreshness('');
        return;
      }
      showDataFreshness('正在更新課表，目前顯示上次讀取的資料。');
      requestTeacherWeek(requestedWeek).then((fresh) => {
        if (requestVersion !== dataRequestVersion || operationVersion !== teacherOperations.version() || teacherOperations.hasPending() || cacheRevision !== viewCache.revision() || account !== token) return;
        mergeData(fresh, true);
        writeCache(weekStart, payrollMonth, data);
        renderAll();
        showDataFreshness('');
      }).catch((error) => {
        if (requestVersion !== dataRequestVersion || operationVersion !== teacherOperations.version() || teacherOperations.hasPending() || cacheRevision !== viewCache.revision() || account !== token) return;
        showDataFreshness('課表更新未完成，目前顯示上次資料。', true);
        if (PortalAuth && typeof PortalAuth.isSessionAuthError === 'function' && PortalAuth.isSessionAuthError(error)) {
          PortalAuth.invalidateSession('teacher', error);
        }
      });
      return;
    }
    showDataFreshness('正在讀取課表…');
    const result = await requestTeacherWeek(requestedWeek);
    if (requestVersion !== dataRequestVersion || operationVersion !== teacherOperations.version() || teacherOperations.hasPending() || cacheRevision !== viewCache.revision() || account !== token) return;
    mergeData(result, true);
    writeCache(weekStart, payrollMonth, data);
    renderAll();
    showDataFreshness('');
  }

  async function load(force) {
    const account = token, requestedDate = weekStart;
    try {
      await fetchData(Boolean(force));
      if (account !== token || requestedDate !== weekStart) return false;
      if (activeTab === 'payroll') showDataFreshness('');
      refreshTeacherUtilityStatus(false);
      return true;
    } catch (error) {
      if (account !== token || requestedDate !== weekStart) return false;
      if (PortalAuth && typeof PortalAuth.isSessionAuthError === 'function' && PortalAuth.isSessionAuthError(error)) {
        if (PortalAuth && typeof PortalAuth.invalidateSession === 'function') {
          PortalAuth.invalidateSession('teacher', error);
          return false;
        }
        setSession(''); token = ''; showBound(false); return false;
      }
      if (appView.classList.contains('hidden') && global.YouziTeacherSession) {
        global.YouziTeacherSession.fail(error, startTeacherPortal);
      } else {
        showDataFreshness('資料更新未完成，請重新載入。', true);
        toast(error.message || '讀取失敗', 'error');
      }
      return false;
    }
  }

  function activateTab(tab) {
    activeTab = ['schedule','students','payroll'].includes(tab) ? tab : 'schedule';
    if (!document.getElementById('teacherHistoryPanel').hidden) closeHistory();
    document.querySelectorAll('[data-tab]').forEach((node) => node.classList.toggle('active', node.dataset.tab === activeTab));
    document.querySelectorAll('[data-panel]').forEach((node) => node.classList.toggle('hidden', node.dataset.panel !== activeTab));
    const panel = document.querySelector(`[data-panel="${activeTab}"]`);
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (activeTab === 'schedule') { renderWeek(); requestAnimationFrame(updateWeekViewport); feedbackClient?.ui?.refresh(); if(data.inactivityEnabled===true)checkInactivity(); }
    if (activeTab === 'students') { renderRoster(); renderIrregularCourses(); }
    if (activeTab === 'payroll') load(true);
    if(data.passReviewEnabled===true)queuePassCheck();
  }

  function openMore() {
    refreshTeacherUtilityStatus(false);
    const node = document.getElementById('teacherMoreBackdrop');
    node.classList.remove('hidden');
    node.setAttribute('aria-hidden', 'false');
    syncTeacherOverlayScrollLock();
  }

  ['teacherGoodsLink','teacherContractLink'].forEach(id=>document.getElementById(id).addEventListener('click',event=>{
    event.preventDefault(); event.stopImmediatePropagation(); closeMore();
    showQuick('暫未開放','','<p style="grid-column:1/-1">此功能暫未開放，開放後將另行通知。</p>',{type:'unavailable'});
  },true));
  let reminderLoading = false;
  document.getElementById('teacherReminderLink').addEventListener('click',async event=>{
    event.preventDefault();
    if(reminderLoading)return;
    reminderLoading=true; closeMore();
    const context={type:'reminder-settings'};
    showQuick('提醒設定','','<p>讀取中…</p>',context);
    try {
      const value=await invoke('coursePortalTeacherData',{sessionToken:token,reminderSettings:true});
      if(quickContext!==context)return;
      document.getElementById('teacherQuickActions').innerHTML=`<div class="teacher-reminder-form"><label><input id="reminderToday" type="checkbox" ${value.todayCourses?'checked':''}> 接收今日課程提醒（每日 09:00）</label><label><input id="reminderEvening" type="checkbox" ${value.eveningAttendance?'checked':''}> 接收當天未簽到提醒（每日 22:00）</label><p class="muted">星期一不發送。早上仍會提醒前一天的漏簽；星期二提醒星期日。</p><button type="button" class="btn primary" id="saveTeacherReminders">儲存設定</button></div>`;
      document.getElementById('saveTeacherReminders').onclick=async function(){
        if(this.disabled)return;
        this.disabled=true; this.textContent='儲存中…';
        try {await invoke('coursePortalTeacherData',{sessionToken:token,reminderSettings:true,save:true,todayCourses:document.getElementById('reminderToday').checked,eveningAttendance:document.getElementById('reminderEvening').checked});toast('提醒設定已儲存');if(quickContext===context)closeQuick();}
        catch(error){toast(error.message,'error');}
        finally{this.disabled=false;this.textContent='儲存設定';}
      };
    }catch(error){if(quickContext===context)document.getElementById('teacherQuickActions').textContent='暫時無法讀取，請關閉後重試。';toast(error.message,'error');}
    finally{reminderLoading=false;}
  });

  function closeAnnouncements() {
    document.getElementById('teacherAnnouncementBackdrop').classList.add('hidden');
    document.getElementById('teacherAnnouncementFrame').src = 'about:blank';
    syncTeacherOverlayScrollLock();
    refreshTeacherUtilityStatus(true);
  }
  document.getElementById('teacherAnnouncementClose').addEventListener('click', closeAnnouncements);
  document.getElementById('teacherAnnouncementLink').addEventListener('click', event => {
    event.preventDefault();
    closeMore();
    document.getElementById('teacherAnnouncementBackdrop').classList.remove('hidden');
    document.getElementById('teacherAnnouncementFrame').src = 'announcements.html?embedded=teacher&v=20260908-pending-fixes-v1';
    document.getElementById('teacherAnnouncementClose').focus();
    syncTeacherOverlayScrollLock();
  });
  global.addEventListener('message', event => {
    const frame = document.getElementById('teacherAnnouncementFrame');
    if (event.origin === global.location.origin && event.source === frame.contentWindow && event.data && event.data.type === 'teacher-announcements-read') refreshTeacherUtilityStatus(true);
  });

  function closeMore() {
    const node = document.getElementById('teacherMoreBackdrop');
    node.classList.add('hidden');
    node.setAttribute('aria-hidden', 'true');
    syncTeacherOverlayScrollLock();
  }

  function closeQuick() {
    if (quickContext && quickContext.type === 'target-search') availabilityRequestId += 1;
    const node = document.getElementById('teacherQuickBackdrop');
    node.classList.add('hidden');
    node.setAttribute('aria-hidden', 'true');
    syncTeacherOverlayScrollLock();
    quickContext = null;
  }

  function showQuick(title, subtitle, html, context) {
    quickContext = context || null;
    document.getElementById('teacherQuickTitle').textContent = clean(title) || '選擇操作';
    document.getElementById('teacherQuickSubtitle').textContent = clean(subtitle);
    document.getElementById('teacherQuickActions').innerHTML = html;
    const node = document.getElementById('teacherQuickBackdrop');
    node.classList.remove('hidden');
    node.setAttribute('aria-hidden', 'false');
    syncTeacherOverlayScrollLock();
    syncOperationButtons();
  }

  function setFlowBanner(title, detail) {
    const banner = document.getElementById('teacherFlowBanner');
    banner.classList.remove('hidden');
    document.getElementById('teacherFlowTitle').textContent = clean(title);
    document.getElementById('teacherFlowDetail').textContent = clean(detail);
  }

  function setProgress(active, title, detail) {
    if (active) setFlowBanner(title || '正在確認課表', detail || '最後檢查老師、學生、教室與租用衝突…');
    document.getElementById('teacherOperationProgress').classList.toggle('hidden', !active);
  }

  function cancelPlanner(closeSheet) {
    global.clearTimeout(plannerViewportTimer);
    availabilityRequestId += 1;
    planner = null;
    setProgress(false);
    document.getElementById('teacherFlowBanner').classList.add('hidden');
    if (closeSheet) closeQuick();
    renderWeek();
  }

  function lessonActionDefaults(row, action) {
    return {
      action,
      irregularId: row.irregularId || '',
      suspensionId: row.suspensionId || '',
      frequencyWeeks: row.frequencyWeeks,
      sourceEventId: row.sourceId || row.id,
      sourceCourseId: row.fixedCourseId || row.sourceId || row.id,
      sourceDate: row.date,
      studentId: (row.studentIds || [])[0] || '',
      subjectId: row.subjectId,
      roomId: row.roomId,
      date: row.date,
      startTime: row.startTime,
      endTime: row.endTime,
      portalAction: row.portalAction,
      portalChangeId: row.portalChangeId
    };
  }

  function lessonSummary(row) {
    return `${dayLabel(row.date)} ${row.startTime}～${row.endTime}・${(row.studentNames || []).join('、') || '未指定學生'}・${row.subjectName || '未指定科目'}`;
  }

  function choiceSummary(title, details, note) {
    return `<div class="teacher-choice-summary"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(details)}</span>${note ? `<small>${escapeHtml(note)}</small>` : ''}</div>`;
  }

  function quickActionRow(left, right) {
    if (!left && !right) return '';
    return `<div class="teacher-quick-row">${left || '<span class="teacher-quick-placeholder" aria-hidden="true"></span>'}${right || '<span class="teacher-quick-placeholder" aria-hidden="true"></span>'}</div>`;
  }

  function unavailableQuickAction(label) {
    return `<button type="button" disabled data-quick-unavailable>${escapeHtml(label)}</button>`;
  }

  function supportsSoloAttendance(row) {
    const members = row.soloMembers;
    return Array.isArray(members) && members.length === 2 &&
      members.every(member => member && clean(member.id) && clean(member.name)) &&
      clean(members[0].id) !== clean(members[1].id) &&
      !row.soloLesson && row.own !== false && !row.halfHourPlan &&
      Number(row.attendanceUnitMinutes) !== 30 && Number(row.lessonUnitMinutes) !== 30 &&
      !['trial', 'trial_lesson'].includes(clean(row.type).toLowerCase()) &&
      !/試上|免費|體驗・有給薪/.test(clean(row.lessonPlanLabel));
  }

  function openQuickForLesson(row) {
    const eventType = clean(row && row.type).toLowerCase();
    const portalAction = clean(row && row.portalAction).toLowerCase();
    const isRental = ['rental', 'room_rental'].includes(eventType) ||
      ['rental', 'room_booking'].includes(portalAction);
    if (isRental) {
      showQuick(
        '教室租用',
        `${dayLabel(row.date)} ${row.startTime}～${row.endTime}`,
        `${choiceSummary(
          row.roomName || '已租用教室',
          '這是租用紀錄，不會列入學生課程。',
          '若要更換時間或教室，請先到租用入口取消，再重新預約。'
        )}<a href="room-booking.html?from=teacher">前往教室租用入口</a>`,
        { type: 'rental', row }
      );
      return;
    }
    const status = clean(row.status || 'scheduled').toLowerCase();
    const today = todayKey();
    const pastDate = row.date < today;
    const sameDay = row.date === today;
    const started = sameDay && isPastSlot(row.date, row.startTime);
    const futureOrToday = row.date >= today;
    const singleStudent = (row.studentIds || []).length <= 1;
    const movable = !courseSlotIsPast(row.date, row.startTime) && status === 'scheduled';
    const attended = ['attended', 'checked_in', 'present'].includes(status);
    const canNormalAttendance = sameDay && status === 'scheduled';
    const canLateAttendance = pastDate && ['scheduled', 'absent'].includes(status);
    const cancellationPending = clean(row.attendanceCancellationStatus) === 'pending';
    const canLeave = futureOrToday && singleStudent && status === 'scheduled';
    const canAbsent = started && singleStudent && status === 'scheduled';
    const canAddFromLesson = !pastDate;
    const giftLesson = row.specialLesson === true ||
      clean(row.portalAction) === 'teacher_gift' ||
      clean(row.type) === 'teacher_gift';
    const canSolo = (canNormalAttendance || canLateAttendance) && !giftLesson && !cancellationPending && supportsSoloAttendance(row);
    const canContactBook = attended || started;
    const waitingForFuture = row.date > today && status === 'scheduled';
    const attendanceAction = attended
      ? '<div class="teacher-quick-status">✓ 已完成簽到</div>'
      : (canNormalAttendance
        ? '<button type="button" data-quick-attendance>老師簽到</button>'
        : (canLateAttendance
          ? `<button type="button" data-quick-late>${giftLesson ? '補簽到（贈送課程不收行政費）' : '補簽到'}</button>`
          : (waitingForFuture
            ? '<button type="button" disabled data-quick-attendance-wait>老師簽到</button>'
            : unavailableQuickAction('老師簽到'))));
    const leaveAction = canLeave
      ? '<button type="button" data-quick-state="leave">學生請假</button>'
      : unavailableQuickAction('學生請假');
    const cancelAttendanceAction = attended && !cancellationPending
      ? `<button type="button" data-quick-cancel-attendance>${sameDay ? '取消簽到' : '申請取消簽到'}</button>`
      : (cancellationPending ? '<div class="teacher-quick-status">等待主管確認</div>' : '');
    const singleMoveAction = movable
      ? '<button type="button" data-quick-action="single_move">只調這一次</button>'
      : unavailableQuickAction('只調這一次');
    const cancelAddedAction = !pastDate && row.portalChangeId && ['extra_lesson', 'teacher_gift'].includes(clean(row.portalAction))
      ? '<button type="button" data-quick-state="cancel_change">取消此次新增</button>'
      : '';
    const permanentMoveAction = cancelAddedAction || (movable
      ? '<button type="button" data-quick-action="permanent_move">之後固定改到新時段</button>'
      : unavailableQuickAction('之後固定改到新時段'));
    const extraLessonAction = canAddFromLesson
      ? '<button type="button" data-quick-action="extra_lesson">增加一堂課</button>'
      : unavailableQuickAction('增加一堂課');
    const giftLessonAction = canAddFromLesson
      ? '<button type="button" data-quick-action="teacher_gift">免費贈送一堂</button>'
      : unavailableQuickAction('免費贈送一堂');
    const contactBookAction = canContactBook
      ? '<button type="button" data-quick-contact-book>寫課堂聯絡簿</button>'
      : unavailableQuickAction('寫課堂聯絡簿');
    const absentAction = canAbsent
      ? '<button type="button" data-quick-state="absent">標示曠課</button>'
      : unavailableQuickAction('標示曠課');
    const attendanceRow = canSolo
      ? quickActionRow(
        canLateAttendance ? '<button type="button" data-quick-late>雙人補簽到</button>' : '<button type="button" data-quick-attendance>雙人簽到</button>',
        `<button type="button" data-quick-solo>${canLateAttendance ? '本堂單人補簽到' : '本堂單人簽到'}</button>`
      )
      : quickActionRow(attendanceAction, attended ? cancelAttendanceAction : leaveAction);
    const solo = attended && row.soloLesson;
    showQuick(
      (row.studentNames || []).join('、') || '這堂課',
      `${dayLabel(row.date)} ${row.startTime}～${row.endTime}`,
      `
      ${row.lessonPlanLabel ? `<div class="teacher-quick-status">${escapeHtml(row.lessonPlanLabel)}</div>` : ''}
      ${solo ? `<div class="teacher-solo-status">僅${escapeHtml(solo.memberName)}上課・${money(solo.amount)}</div>` : ''}
      ${attendanceRow}
      ${canSolo && canLeave ? `<div class="teacher-solo-leave">${leaveAction}</div>` : ''}
      ${cancellationPending ? '<div class="notice">取消簽到已送出，正在等待主管確認；目前紀錄仍維持已簽到。</div>' : ''}
      ${quickActionRow(singleMoveAction, permanentMoveAction)}
      ${quickActionRow(extraLessonAction, giftLessonAction)}
      ${quickActionRow(contactBookAction, absentAction)}
      <button type="button" data-set-irregular>設為不定時</button>
      <button type="button" data-quick-stop>停課</button>
    `,
      { type: 'lesson', row, canSolo, late: canLateAttendance }
    );
  }

  function openContactBook(row) {
    const students = (row.studentIds || []).map((id, index) => ({ id: clean(id), name: clean((row.studentNames || [])[index]) || '學生' }));
    const audience = students.length > 1
      ? `<div class="field"><label>發送對象</label><select id="contactBookStudent"><option value="">本堂全部學生家長</option>${students.map((student) => `<option value="${escapeHtml(student.id)}">只給 ${escapeHtml(student.name)} 的家長</option>`).join('')}</select></div>`
      : '<p class="muted">此內容只會給這位學生已綁定的家長查看。</p>';
    showQuick('課堂聯絡簿', `${dayLabel(row.date)} ${row.startTime}～${row.endTime}`, `
      <div class="stack contact-book-composer">
        ${audience}
        <div class="field"><label>內容</label><textarea id="contactBookText" rows="5" placeholder="例如：今天練習內容、回家練習提醒…"></textarea></div>
        <div class="field"><label>照片／圖片（可多選）</label><input id="contactBookImages" type="file" accept="image/jpeg,image/png,image/webp" multiple><small class="muted">最多 ${8} 張，每張 3 MB；只會讓對應家長在聯絡簿中查看。</small></div>
        <button class="primary" type="button" data-submit-contact-book>送出給家長</button>
      </div>`, { type: 'contact-book', row });
    if(contactBookPending.has(operationKey(row)))loading(document.querySelector('[data-submit-contact-book]'),true,'送出中…');
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('照片讀取失敗，請重新選擇。'));
      reader.readAsDataURL(file);
    });
  }

  const contactBookPending = new Set();
  async function submitContactBook(row, button) {
    const key = operationKey(row);
    if (contactBookPending.has(key)) return;
    contactBookPending.add(key);
    const context = quickContext;
    loading(button, true, '送出中…');
    try {
    const input = document.getElementById('contactBookImages');
    const files = [...((input && input.files) || [])];
    const selected = document.getElementById('contactBookStudent');
    const studentId = selected ? selected.value : clean((row.studentIds || [])[0]);
    const text = clean(document.getElementById('contactBookText').value);
    if (files.length > 8) throw new Error('一次最多可附 8 張照片。');
    const images = await Promise.all(files.map(async (file) => {
      if (!/^image\/(jpeg|png|webp)$/i.test(clean(file.type)) || file.size > 3 * 1024 * 1024) {
        throw new Error('請使用 JPEG、PNG 或 WEBP，且每張照片需小於 3 MB。');
      }
      return { name: clean(file.name), dataUrl: await readFileAsDataUrl(file) };
    }));
      const result = await invoke('coursePortalTeacherSubmitContactBookPost', {
        sessionToken: token, sourceDate: row.date, sourceEventId: row.sourceId || row.id,
        sourceCourseId: row.fixedCourseId || row.courseId, portalChangeId: row.portalChangeId || '',
        studentId, text, images
      });
      toast(result.message || '課堂聯絡簿已送出。');
      if (quickContext === context) closeQuick();
    } finally {
      contactBookPending.delete(key);loading(button,false);
      if(quickContext&&quickContext.type==='contact-book'&&operationKey(quickContext.row)===key)loading(document.querySelector('[data-submit-contact-book]'),false);
    }
  }

  async function openQuickForEmpty(date, startTime) {
    if (courseSlotIsPast(date, startTime)) { toast('不可選擇今天以前的日期。', 'error'); return; }
    ++availabilityRequestId;
    renderTargetStudents({date,startTime});
  }

  function renderTargetStudents(context) {
    const rows = data.roster.map(student => '<button type="button" data-target-student="'+escapeHtml(student.id)+'"><b>'+escapeHtml(student.name)+'</b></button>').join('');
    showQuick('選擇學生',dayLabel(context.date)+' '+context.startTime,
      '<div class="teacher-choice-list">'+(rows||'<p>目前沒有學生。</p>')+'</div><button type="button" data-target-room-lookup>查詢空教室</button>',
      Object.assign({},context,{type:'target-students'}));
  }

  async function openTargetStudent(context, studentId) {
    const requestId = ++availabilityRequestId;
    showQuick('選擇課程',studentNamesByIds([studentId]).join('、'),'<p>正在確認可調入的課程…</p>',Object.assign({},context,{type:'target-search',studentId}));
    try {
      const result = context.result || await invoke('coursePortalTeacherSlotOptions',{sessionToken:token,date:context.date,startTime:context.startTime});
      if(requestId !== availabilityRequestId) return;
      const candidates = (result.candidateLessons||[]).filter(lesson=>(lesson.studentIds||[]).includes(studentId));
      const rows = candidates.map((lesson,index)=>'<button type="button" data-target-candidate="'+index+'"><b>'+escapeHtml(lesson.subjectName||'課程')+'</b><span>原課程：'+escapeHtml(dayLabel(lesson.date))+' '+escapeHtml(lesson.startTime)+'～'+escapeHtml(lesson.endTime)+'</span></button>').join('');
      showQuick('選擇課程',studentNamesByIds([studentId]).join('、')+'・調入 '+dayLabel(context.date)+' '+context.startTime,
        '<div class="teacher-choice-list">'+(rows||'<p>目前沒有可調入的課程。</p>')+'</div><button type="button" data-target-add="extra_lesson">在這裡增加一堂課</button><button type="button" data-target-back>返回選擇學生</button>',
        Object.assign({},context,{type:'target-candidates',studentId,result,candidates}));
    } catch(error) {
      if(requestId !== availabilityRequestId) return;
      showQuick('查詢未完成',dayLabel(context.date)+' '+context.startTime,choiceSummary('暫時無法查詢',error.message||'請稍後再試。')+'<button type="button" data-retry-target-student>重新查詢</button><button type="button" data-target-back>返回選擇學生</button>',Object.assign({},context,{type:'target-error',studentId}));
    }
  }

  function renderTargetCandidateRooms(context, candidate) {
    const rows=(candidate.rooms||[]).map(room=>'<button type="button" data-target-selected-room="'+escapeHtml(room.id)+'"><b>'+escapeHtml(roomOptionLabel(room))+'</b><span>'+escapeHtml(roomChoiceNote(candidate))+'</span></button>').join('');
    showQuick('選擇教室',dayLabel(context.date)+' '+context.startTime+'～'+candidate.targetEndTime,
      choiceSummary((candidate.studentNames||[]).join('、'),lessonSummary(candidate))+'<div class="teacher-choice-list">'+rows+'</div>',
      Object.assign({},context,{type:'target-candidate-rooms',candidate}));
  }

  async function openRoomLookup(date, startTime, durationMinutes = 60, weekly = false) {
    if (courseSlotIsPast(date, startTime)) { toast('不可選擇今天以前的日期。', 'error'); return; }
    const requestId = ++availabilityRequestId;
    const context = {type:'target-search',date,startTime,durationMinutes,weekly};
    showQuick('查詢空教室', `${dayLabel(date)} ${startTime}`, choiceSummary('查詢中…', weekly ? '正在確認每週同時段。' : '正在確認這個時段。'), context);
    try {
      const result = await invoke('coursePortalTeacherSlotOptions', {sessionToken:token,date,startTime,durationMinutes,weekly,roomsOnly:true});
      if (requestId !== availabilityRequestId) return;
      const controls = `<div class="teacher-room-durations">${[30,60,90].map(n=>`<button type="button" data-room-duration="${n}" aria-pressed="${n===durationMinutes}">${n} 分鐘</button>`).join('')}</div>`;
      const rows = result.rooms.filter(room => room.checks.length && room.checks.every(check=>check.available)).map(room => {
        const unavailable = room.checks.filter(check=>!check.available);
        const detail = weekly ? (unavailable.length ? `不可用：${unavailable.map(check=>dayLabel(check.date)).join('、')}` : `連續 ${result.dates.length} 週可使用`) : (room.checks[0].available ? '可使用' : '不可使用');
        return `<div class="teacher-room-result"><strong>${escapeHtml(room.name)}</strong><span>${escapeHtml(detail)}</span></div>`;
      }).join('');
      showQuick('查詢空教室', `${dayLabel(date)} ${startTime}～${result.endTime}`, `${controls}<div class="teacher-choice-list">${rows || '<p>這個時段沒有可使用的教室。</p>'}</div>${weekly ? `<p class="teacher-quick-description">查詢至 ${escapeHtml(result.dates[result.dates.length-1])}</p>` : '<button class="teacher-room-weekly" type="button" data-room-weekly>查每週同時段</button>'}<p class="teacher-quick-description">僅查詢教室空位；實際排課時會再確認科目與人員衝突。</p>`, context);
    } catch(error) {
      if (requestId !== availabilityRequestId) return;
      showQuick('查詢空教室', `${dayLabel(date)} ${startTime}`, `${choiceSummary('查詢未完成',error.message || '請稍後再試。')}<button type="button" data-retry-target>重新查詢</button>`,context);
    }
  }


  function operationKey(row) {return [row.teacherId || data.teacher.id,row.date,row.fixedCourseId || row.sourceId || row.id].join('|');}
  function syncOperationButtons() {
    const row=quickContext&&quickContext.row;
    const busy=row&&teacherOperations.busy(operationKey(row));
    document.querySelectorAll('#teacherQuickActions button').forEach(button=>{
      if(busy&&!button.disabled){button.disabled=true;button.dataset.operationLocked='1';}
      else if(!busy&&button.dataset.operationLocked){button.disabled=false;delete button.dataset.operationLocked;}
    });
  }
  function syncFailure(message) {
    showDataFreshness(message);
    const node=document.getElementById('teacherDataFreshness');
    if(node){const retry=document.createElement('button');retry.textContent='重新更新';retry.onclick=()=>teacherOperations.retry();node.appendChild(retry);}
  }
  let refreshRosterAfterSync=false;
  const teacherOperations=global.YouziTeacherOperations.create({
    read:dates=>invoke('coursePortalTeacherData',{sessionToken:token,refreshDates:dates,includeIntroTrialLabels:true,...(refreshRosterAfterSync?{includeModes:true,modeWeekStart:weekStart}:{})}),
    apply:snapshot=>{
      const dates=new Set(snapshot.refreshDates||[]);
      data.events=data.events.filter(row=>!dates.has(row.date)).concat((snapshot.events||[]).filter(row=>row.date>=weekStart && row.date<=addDays(weekStart,4)));
      if(snapshot.modeState){
        for(const key of ['roster','irregularCourses','stoppedCourses'])if(Array.isArray(snapshot.modeState[key]))data[key]=snapshot.modeState[key];
        if (activeTab === 'students') { renderRoster();renderIrregularCourses(); }
      }
      writeCache(weekStart,payrollMonth,data);renderWeek();syncOperationButtons();
      if(snapshot.modeState)refreshRosterAfterSync=false;
    },
    synced:remaining=>{
      showDataFreshness(remaining?'已儲存，正在更新相關課程。':'');
    },
    error:()=>syncFailure('操作已儲存，課表更新未完成。')
  });
  function beginLessonOperation(row,button,label){
    const key=operationKey(row);if(!teacherOperations.begin(key))return null;
    dataRequestVersion++;loading(button,true,label);syncOperationButtons();renderWeek();
    return {row,key,button,context:quickContext,planner,started:Date.now(),saved:false};
  }
  function completeLessonOperation(job,result,status){
    job.saved=true;dataRequestVersion++;invalidateCourseCache([job.row.date]);
    if(status) data.events=data.events.map(row=>operationKey(row)!==job.key?row:{...row,status,
      soloLesson:status==='attended' ? (result.soloLesson || row.soloLesson || null) : null,
      attendanceDurationMinutes:status==='attended'?Number(result.attendanceDurationMinutes||row.attendanceDurationMinutes||0):0,attendanceLessonUnits:status==='attended'?Number(result.attendanceLessonUnits||row.attendanceLessonUnits||0):0,attendanceUnitMinutes:Number(result.attendanceUnitMinutes||row.attendanceUnitMinutes||60),attendanceCancellationStatus:result.status==='pending'?'pending':''});
    if(status==='cancelled')data.events=data.events.filter(row=>operationKey(row)!==job.key);
    if(quickContext&&quickContext.row&&operationKey(quickContext.row)===job.key)closeQuick();
    renderWeek();toast(result.message||'已儲存。');showDataFreshness('已儲存，正在更新相關課程。');
    teacherOperations.saved([job.row.date]);
    feedbackClient?.ui?.refresh(true);
    console.info('[teacher operation]',{stage:'save',ms:Date.now()-job.started});
  }
  function failLessonOperation(job,error){
    if(job.saved){teacherOperations.saved([job.row.date]);syncFailure('操作已儲存，畫面更新未完成。');}
    else toast(error.message||'無法確認操作結果，請重新讀取課表後確認。','error');
  }
  function finishLessonOperation(job){teacherOperations.finish(job.key);loading(job.button,false);syncOperationButtons();renderWeek();}

  let studentModePending=false;
  async function updateStudentMode(name,payload,button,onSaved){
    if(studentModePending)return;
    studentModePending=true;
    const context=quickContext,dates=Array.from({length:5},(_,i)=>addDays(weekStart,i));
    let saved=false;
    teacherOperations.begin('student-mode');dataRequestVersion++;loading(button,true,'處理中…');
    try{
      const result=await invoke(name,{sessionToken:token,...payload});
      saved=true;dataRequestVersion++;invalidateCourseCache(dates,payload.effectiveDate || todayKey());refreshRosterAfterSync=true;
      if(onSaved)onSaved();else if(quickContext===context)closeQuick();
      toast(result.message||'學生課程狀態已更新。');
      showDataFreshness('已儲存，正在更新課表與學生名單。');
      teacherOperations.saved(dates);
    }catch(error){
      if(saved){teacherOperations.saved(dates);syncFailure('已儲存，課表與學生名單更新未完成。');}
      else toast(error.message||'變更失敗','error');
    }finally{studentModePending=false;teacherOperations.finish('student-mode');loading(button,false);}
  }

  async function updateLessonState(row,state,button,note){
    const messages={leave:'確定標示學生請假？這個教室時段會釋出。',absent:'確定標示曠課？將依課程長度扣堂，不列入老師薪資。',cancel_change:'確定取消這次新增的課程？'};
    if(!row||teacherOperations.busy(operationKey(row))||!confirm(messages[state]))return;
    const job=beginLessonOperation(row,button,'處理中…');if(!job)return;
    try{const result=await invoke('coursePortalTeacherLessonState',{sessionToken:token,state,sourceEventId:row.sourceId||row.id,sourceCourseId:row.fixedCourseId||row.sourceId||row.id,sourceDate:row.date,portalChangeId:row.portalChangeId,note:clean(note)});completeLessonOperation(job,result,state==='cancel_change'?'cancelled':state);}
    catch(error){failLessonOperation(job,error);}finally{finishLessonOperation(job);}
  }
  const SOLO_LATE_FEE = 50;
  function openSoloAttendance(row, late) {
    showQuick(late ? '本堂單人補簽到' : '本堂單人簽到', `${dayLabel(row.date)} ${row.startTime}～${row.endTime}`, `
      <form class="teacher-solo-form" novalidate>
        <fieldset>
          <legend>今天只有誰上課？</legend>
          <div class="teacher-solo-members">
            ${row.soloMembers.map(member => `
              <label><input type="radio" name="memberId" required value="${escapeHtml(member.id)}"><span>${escapeHtml(member.name)}</span></label>
            `).join('')}
          </div>
        </fieldset>
        <label class="teacher-solo-price">本堂應收學費
          <span>NT$<input type="text" inputmode="numeric" autocomplete="off" name="amount" required>元</span>
        </label>
        ${late ? `<div class="notice">補簽到會收取行政處理費 NT$${SOLO_LATE_FEE}。</div>` : ''}
        <button type="submit" class="primary">確認簽到</button>
      </form>`, {type:'solo-attendance', row, late});
    document.querySelector('.teacher-solo-form').addEventListener('submit', confirmSoloAttendance);
  }

  async function confirmSoloAttendance(event) {
    event.preventDefault();
    if (quickContext?.type !== 'solo-attendance') return;
    const {row, late} = quickContext;
    if (teacherOperations.busy(operationKey(row))) return;
    const form = event.currentTarget;
    const memberId = form.elements.memberId.value;
    const amount = clean(form.elements.amount.value);
    if (!memberId || !row.soloMembers.some(member => member.id === memberId)) {
      form.querySelector('input[type="radio"]').focus();
      return;
    }
    if (!/^[1-9][0-9]{0,5}$/.test(amount)) {
      form.elements.amount.focus();
      return;
    }
    const inputs = form.querySelectorAll('input');
    inputs.forEach(input => { input.disabled = true; });
    try {
      await submitAttendance(row, form.querySelector('button'), late, {
        ...attendancePreviewPayload(row, late), soloLesson: {memberId, amount:Number(amount)}
      });
    } finally {
      inputs.forEach(input => { input.disabled = false; });
    }
  }

  function showAttendanceDuration(row, preview, payload, late) {
    const selected = preview.defaultDurationMinutes;
    showQuick('今天實際上了多久？', (row.studentNames || []).join('、') + '｜' + dayLabel(row.date),
      '<p class="teacher-quick-description">每格30分鐘。請選擇實際上課時間，課表保留原預約時段。</p>' +
      '<fieldset class="attendance-duration-options"><legend>實際上課時間</legend>' + [30,60,90].map(minutes =>
        '<label><input type="radio" name="attendance-duration" value="' + minutes + '"' + (minutes === selected ? ' checked' : '') + '><span><strong>' + minutes + ' 分鐘</strong><small>' + (minutes === 30 ? '半小時' : minutes === 60 ? '1小時' : '1小時30分鐘') + '<br>扣 ' + (minutes / 30) + ' 格</small></span></label>'
      ).join('') + '</fieldset>' +
      (preview.lateFee ? '<p class="notice">本次補簽將收取行政處理費 NT$' + preview.lateFee + '。</p>' : '') +
      '<button type="button" data-cancel-flow>取消</button><button type="button" class="primary" data-confirm-attendance-duration>確認簽到</button>',
      {type:'attendance-duration', row, payload, late});
  }
  function attendancePreviewPayload(row, late) {
    return {sessionToken:token, late:late === true, attendancePreview:true, returnCorrectionChoice:true, sourceEventId:row.sourceId||row.id, sourceCourseId:row.fixedCourseId||row.sourceId||row.id, sourceDate:row.date, portalChangeId:row.portalChangeId};
  }
  async function submitAttendance(row, button, late, submission) {
    if (!row || teacherOperations.busy(operationKey(row))) return;
    const job = beginLessonOperation(row, button, submission ? '簽到中…' : '讀取中…'); if (!job) return;
    const method = 'coursePortalTeacherAttendanceV2';
    let payload = submission || attendancePreviewPayload(row, late);
    try {
      let result = await invoke(method, payload);
      if (result.requiresCorrectionChoice) {
        if (quickContext !== job.context) return;
        const correctionIds = {};
        for (const slot of result.corrections || []) {
          if (correctionIds[slot.studentId]) continue;
          if (confirm((slot.studentName || '學生') + '有待補回格位：第 ' + slot.periodNo + ' 期（原 ' + slot.originalDate + '）。今天要補回原格嗎？確認後請同步更正實體上課證；取消則登記目前期別。')) correctionIds[slot.studentId] = slot.id;
        }
        payload = {...payload, correctionIds, correctionChoiceConfirmed:true};
        result = await invoke(method, payload);
      }
      if (payload.soloLesson) {
        if (quickContext !== job.context) return;
        // The form already confirmed this total. Never fall back to an ordinary sign-in on an old server.
        if (!result.attendancePreview || result.halfHourPlan ||
            result.soloLesson?.memberId !== payload.soloLesson.memberId ||
            result.soloLesson?.amount !== payload.soloLesson.amount ||
            Number(result.lateFee || 0) !== (late ? SOLO_LATE_FEE : 0)) {
          throw new Error('無法核對本堂單人簽到資料，請重新讀取課表後再試。');
        }
        result = await invoke(method, {...payload, attendancePreview:false});
      } else if (result.attendancePreview) {
        if (quickContext !== job.context) return;
        if (result.halfHourPlan) { showAttendanceDuration(row, result, payload, late); return; }
        if (!confirm(late ? (result.lateFee ? '補簽到會收取行政處理費 NT$' + result.lateFee + '。確定要補簽到嗎？' : '確定補簽這堂贈送課程？本次不收行政處理費。') : '確定完成這堂課的簽到？當天晚上12點前可直接取消並重新簽到。')) return;
        result = await invoke(method, {...payload, attendancePreview:false});
      }
      completeLessonOperation(job, result, 'attended');
    } catch(error) { failLessonOperation(job, error); } finally { finishLessonOperation(job); }
  }
  async function updateLateAttendance(row,button){return submitAttendance(row,button,true);}
  async function updateAttendance(row,button){return submitAttendance(row,button,false);}
  async function requestAttendanceCancellation(row,button){
    if(!row||teacherOperations.busy(operationKey(row)))return;
    const sameDay = row.date === todayKey();let reason='老師當日誤簽到';
    if(sameDay){if(!confirm('確定取消當日簽到？取消後不計堂數，當天仍可重新簽到。'))return;}
    else{reason=prompt('請填寫取消簽到原因。主管核准後才生效，並扣除行政處理費 NT$50：','老師誤簽到');if(reason===null)return;if(!clean(reason)){toast('請填寫原因。','error');return;}if(!confirm('確定送出申請？主管核准前仍維持已簽到。'))return;}
    const job=beginLessonOperation(row,button,sameDay?'取消中…':'送出中…');if(!job)return;
    try{const result=await invoke('coursePortalTeacherAttendanceCancellationRequest',{sessionToken:token,sourceEventId:row.sourceId||row.id,sourceCourseId:row.fixedCourseId||row.sourceId||row.id,sourceDate:row.date,portalChangeId:row.portalChangeId,reason});completeLessonOperation(job,result,sameDay?'scheduled':'attended');}
    catch(error){failLessonOperation(job,error);}finally{finishLessonOperation(job);}
  }

  function prefillEmployee() {
    let employee = null;
    try { employee = JSON.parse(localStorage.getItem('employeeUser') || 'null'); } catch (_) {}
    if (!employee) return;
    const identity = clean(employee.identityType).toLowerCase();
    if (identity && identity !== 'external') return;
    document.querySelectorAll('[data-regular-auth-form],[data-line-setup-form]').forEach((form) => {
      if (form.elements.name) form.elements.name.value = form.elements.name.value || employee.name || employee.displayName || '';
      if (form.elements.phone) form.elements.phone.value = form.elements.phone.value || employee.phone || employee.mobile || employee.tel || '';
      if (form.elements.email) form.elements.email.value = form.elements.email.value || employee.email || employee.loginEmail || '';
    });
  }

  async function exchangeAccess() {
    const params = new URLSearchParams(location.search);
    const access = clean(params.get('access'));
    if (!access) return getSession();
    const result = await invoke('coursePortalExchangeAccess', { accessToken: access });
    if (result.role !== 'teacher') throw new Error('這個登入連結不屬於老師入口。');
    setSession(result.sessionToken);
    if (result.reminderReady === false) {
      toast('LINE 登入成功；請將柚子樂器官方帳號加入好友，才能收到提醒。', 'error');
    }
    params.delete('access');
    history.replaceState({}, '', `${location.pathname}${params.toString() ? `?${params}` : ''}`);
    return result.sessionToken;
  }

  function studentNamesByIds(ids) {
    const names = new Map([...data.roster, ...(data.stoppedCourses || []).map(row=>({id:row.studentIds[0],name:row.studentName}))].map((row) => [clean(row.id), clean(row.name)]));
    return (ids || []).map((id) => names.get(clean(id))).filter(Boolean);
  }

  function subjectNameById(id) {
    const row = data.subjects.find((subject) => clean(subject.id) === clean(id));
    return clean(row && row.name) || '未指定科目';
  }

  function roomNameById(id, rooms) {
    const row = (rooms || data.rooms).find((room) => clean(room.id) === clean(id));
    return row ? roomOptionLabel(row) : '未指定教室';
  }

  let plannerViewportTimer = 0;
  function visiblePlannerRange() {
    const grid=document.getElementById('weekGrid'), scroll=grid&&grid.parentElement;
    if(!scroll)return null;
    const bounds=scroll.getBoundingClientRect();
    const sticky=parseFloat(grid.style.getPropertyValue('--teacher-time-column'))||0;
    const dates=[...grid.querySelectorAll('[data-day-head]')].filter(el=>{const r=el.getBoundingClientRect();return r.right>bounds.left+sticky+2&&r.left<bounds.right-2;}).map(el=>el.dataset.dayHead).filter(day=>day>=todayKey()).sort();
    if(!dates.length)return null;
    return {start:dates[0],days:Math.min(7,Math.round((Date.parse(dates[dates.length-1])-Date.parse(dates[0]))/86400000)+1),key:dates.join('|')};
  }
  function schedulePlannerViewportSearch() {
    global.clearTimeout(plannerViewportTimer);
    if(!planner||planner.exactTarget)return;
    plannerViewportTimer=global.setTimeout(()=>{if(weekGesture||weekAnimating||changingWeek){schedulePlannerViewportSearch();return;}refreshVisiblePlanner();},320);
  }
  async function refreshVisiblePlanner() {
    const job=planner, range=visiblePlannerRange();
    if(!job||job.exactTarget||!range)return;
    job.wantedRange=range.key;
    job.rangeCache=job.rangeCache||new Map();
    const cached=job.rangeCache.get(range.key);
    if(cached&&Date.now()-cached.at<30000){
      if(job.appliedRange!==range.key){job.slots=cached.slots;job.queriedDates=cached.dates;job.appliedRange=range.key;renderWeek();}
      return;
    }
    if(job.inFlight)return;
    job.inFlight=true;job.appliedRange='';job.slots=[];job.queriedDates=[];
    setFlowBanner(job.mode==='move'?'選擇調課時間':'選擇增加課程時間','正在確認畫面上這幾天的可用時段…');renderWeek();
    const requestId=++availabilityRequestId;
    const payload=Object.assign({},job.mode==='move'?lessonActionDefaults(job.source,job.action):{action:job.action,studentIds:job.studentIds,subjectId:job.subjectId,irregularId:job.irregularId,suspensionId:job.suspensionId}, {sessionToken:token,startDate:range.start,days:range.days,visibleWindow:true,durationMinutes:job.durationMinutes});
    try {
      const result=await invoke('coursePortalTeacherAvailability',payload);
      if(planner!==job||requestId!==availabilityRequestId)return;
      const dates=Array.from({length:range.days},(_,i)=>addDays(range.start,i));
      const slots=(result.slots||[]).filter(slot=>dates.includes(slot.date)&&!courseSlotIsPast(slot.date,slot.startTime)&&Array.isArray(slot.rooms)&&slot.rooms.length);
      job.rangeCache.set(range.key,{at:Date.now(),slots,dates});
      if(job.rangeCache.size>8)job.rangeCache.delete(job.rangeCache.keys().next().value);
      if(visiblePlannerRange()?.key===range.key){job.durationMinutes=Number(result.durationMinutes)||job.durationMinutes;job.slots=slots;job.queriedDates=dates;job.appliedRange=range.key;setFlowBanner(job.mode==='move'?'選擇調課時間':'選擇增加課程時間',slots.length?'請選綠色可用時段，再選教室。':'這幾天沒有合適空位，可以繼續滑到其他日期。');renderWeek();}
    } catch(error) {
      if(planner===job&&requestId===availabilityRequestId){job.failedRange=range.key;setFlowBanner('空位查詢未完成','請點下方重新查詢，或滑到其他日期。');toast(error.message,'error');renderWeek();}
    } finally {
      job.inFlight=false;
      if(planner===job&&visiblePlannerRange()?.key!==range.key)schedulePlannerViewportSearch();
    }
  }

  async function startSourceMove(row, action) {
    if (!row || (!row.irregularId && !row.suspensionId && courseSlotIsPast(row.date, row.startTime))) {
      toast('不可選擇今天以前的日期。', 'error');
      return;
    }
    const requestId = ++availabilityRequestId;
    planner = {
      mode: 'move',
      action,
      source: row,
      slots: [],
      durationMinutes: lessonDurationMinutes(row, 60),
      operationId: operationId(),
      requestId
    };
    closeQuick();
    activateTab('schedule');
    setFlowBanner(
      action === 'permanent_move' ? '選擇新的固定時段' : '選擇這一次的新時段',
      `${lessonSummary(row)}；本堂需要連續 ${planner.durationMinutes} 分鐘，正在找完整空位。`
    );
    setProgress(false);
    renderWeek();
    schedulePlannerViewportSearch();
  }


  function beginAddFlow(action, options) {
    const context = Object.assign({
      type: 'add-setup',
      action,
      studentIds: [],
      subjectId: '',
      target: null,
      operationId: operationId()
    }, options || {});
    context.studentIds = [...new Set((context.studentIds || []).map(clean).filter(Boolean))];
    if (!context.studentIds.length) {
      const rows = data.roster.map((student) => `<button type="button" data-add-student="${escapeHtml(student.id)}"><b>${escapeHtml(student.name)}</b><span>選擇這位學生</span></button>`).join('');
      showQuick(
        action === 'teacher_gift' ? '選擇贈課學生' : '選擇學生',
        context.target ? `${dayLabel(context.target.date)} ${context.target.startTime} 開始` : '先選學生，再找可用位置',
        `<div class="teacher-choice-list">${rows || '<div class="teacher-choice-summary"><strong>目前沒有學生</strong></div>'}</div>`,
        context
      );
      return;
    }
    const studentSubjects = allowedSubjects().filter(subject => context.studentIds.every(id => {
      const student = data.roster.find(row=>clean(row.id)===id);
      return !student || !Array.isArray(student.subjectIds) || !student.subjectIds.length || student.subjectIds.includes(subject.id);
    }));
    if (context.subjectId && !allowedSubjects().some(subject => clean(subject.id) === clean(context.subjectId))) {
      toast('原課程科目與老師目前的授課設定不一致，請聯絡櫃台確認科目對應後重新整理。', 'error');
      return;
    }
    if (!context.subjectId && studentSubjects.length === 1) context.subjectId = studentSubjects[0].id;
    if (!context.subjectId) {
      const rows = studentSubjects.map((subject) => `<button type="button" data-add-subject="${escapeHtml(subject.id)}"><b>${escapeHtml(subject.name)}</b><span>搜尋適合這項樂器的教室</span></button>`).join('');
      showQuick(
        '選擇上課樂器',
        studentNamesByIds(context.studentIds).join('、'),
        `<div class="teacher-choice-list">${rows || '<div class="teacher-choice-summary"><strong>老師沒有可選的授課科目</strong></div>'}</div>`,
        context
      );
      return;
    }
    if (action === 'extra_lesson' && context.durationChosen !== true) {
      showQuick('增加一堂課・上課時長', studentNamesByIds(context.studentIds).join('、'),
        '<div class="teacher-room-durations"><button type="button" data-add-duration="60">60分鐘（預設）</button><button type="button" data-add-duration="30">30分鐘</button></div>', context);
      return;
    }
    searchAddAvailability(context);
  }

  async function searchAddAvailability(context) {
    const requestId = ++availabilityRequestId;
    const target = context.target;
    const durationMinutes = preferredAddDuration(context);
    if (target) target.endTime = timeText(timeMinutes(target.startTime) + durationMinutes);
    context.durationMinutes = durationMinutes;
    planner = {
      mode: 'add',
      exactTarget: Boolean(target),
      halfHourAcknowledged: context.halfHourAcknowledged === true,
      action: context.action,
      irregularId: context.irregularId || '',
      suspensionId: context.suspensionId || '',
      studentIds: context.studentIds,
      subjectId: context.subjectId,
      slots: [],
      durationMinutes,
      operationId: context.operationId,
      requestId
    };
    closeQuick();
    activateTab('schedule');
    if(!target){setProgress(false);renderWeek();schedulePlannerViewportSearch();return;}
    setProgress(
      true,
      context.action === 'teacher_gift' ? '正在搜尋贈課位置' : '正在搜尋加課位置',
      '排除老師、學生、教室、設備、政策與既有租用…'
    );
    try {
      const payload = {
        sessionToken: token,
        startDate: target ? target.date : (weekStart < todayKey() ? todayKey() : weekStart),
        days: target ? 7 : 14,
        exactTarget: Boolean(target),
        date: target && target.date,
        startTime: target && target.startTime,
        durationMinutes,
        studentIds: context.studentIds,
        subjectId: context.subjectId,
        action:context.action,irregularId:context.irregularId||'',suspensionId:context.suspensionId||''
      };
      const result = await invoke('coursePortalTeacherAvailability', payload);
      if (!planner || planner.requestId !== requestId || requestId !== availabilityRequestId) return;
      planner.durationMinutes = Number(result.durationMinutes) || durationMinutes;
      planner.slots = (result.slots || []).filter((slot) =>
        !courseSlotIsPast(slot.date, slot.startTime) && Array.isArray(slot.rooms) && slot.rooms.length
      );
      setProgress(false);
      if (target) {
        const slot = planner.slots.find((row) => row.date === target.date && row.startTime === target.startTime);
        if (!slot) {
          cancelPlanner(false);
          showQuick(
            '這個時段沒有適合教室',
            `${dayLabel(target.date)} ${target.startTime} 開始`,
            `${choiceSummary('無法安排這堂課', '老師、學生、教室、設備或租用其中至少一項有衝突。', '可以返回課表改選其他時間。')}<button type="button" data-cancel-flow>返回課表</button>`,
            { type: 'no-add-target' }
          );
          return;
        }
        showPlannerRoomChoices(slot);
        return;
      }
      setFlowBanner(
        context.action === 'teacher_gift' ? '選擇免費贈課時間' : '選擇增加課程時間',
        planner.slots.length
          ? `${studentNamesByIds(context.studentIds).join('、')}・${subjectNameById(context.subjectId)}需要連續 ${planner.durationMinutes} 分鐘；只有綠色「可調入」能選。`
          : '未來兩週沒有完整可用的位置。'
      );
      renderWeek();
      if (!planner.slots.length) {
        showQuick(
          '目前沒有可用位置',
          `${studentNamesByIds(context.studentIds).join('、')}・${subjectNameById(context.subjectId)}`,
          `${choiceSummary('未來兩週沒有完整空位', '已檢查老師、學生、設備、教室與租用。')}<button type="button" data-cancel-flow>返回課表</button>`,
          { type: 'no-add-slots' }
        );
      }
    } catch (error) {
      if (requestId !== availabilityRequestId) return;
      setProgress(false);
      cancelPlanner(false);
      toast(error.message, 'error');
    }
  }

  function showPlannerRoomChoices(slot) {
    if (!planner) return;
    const rows = (slot.rooms || []).map((room) => `<button type="button" data-planner-room="${escapeHtml(room.id)}"><b>${escapeHtml(roomOptionLabel(room))}</b><span>${escapeHtml(roomChoiceNote(planner.mode === 'move' ? planner.source : planner))}</span></button>`).join('');
    showQuick(
      '選擇教室',
      `${dayLabel(slot.date)} ${slot.startTime}～${slot.endTime}`,
      `${choiceSummary(
        planner.mode === 'move' ? '調到這個位置' : (planner.action === 'teacher_gift' ? '免費贈課' : '增加一堂課'),
        planner.mode === 'move' ? lessonSummary(planner.source) : `${studentNamesByIds(planner.studentIds).join('、')}・${subjectNameById(planner.subjectId)}`,
        '以下教室已通過目前空位與樂器條件檢查。'
      )}<div class="teacher-choice-list">${rows}</div>`,
      { type: 'planner-rooms', slot }
    );
  }

  function renderTargetRoomChoices(context) {
    const result = context.result || {};
    const rows = (result.rooms || []).map((room) => {
      const count = (result.candidateLessons || []).filter((lesson) =>
        (lesson.rooms || []).some((candidateRoom) => clean(candidateRoom.id) === clean(room.id))
      ).length;
      return `<button type="button" data-target-room="${escapeHtml(room.id)}"><b>${escapeHtml(roomOptionLabel(room))}</b><span>${count} 堂課符合這個教室與時段</span></button>`;
    }).join('');
    showQuick(
      '先選教室',
      `${dayLabel(context.date)} ${context.startTime} 開始`,
      `${choiceSummary('把哪一堂課調過來？', '先選這個時間要使用的教室，再選學生課程。')}<div class="teacher-choice-list">${rows || '<div class="teacher-choice-summary"><strong>沒有可用教室</strong></div>'}</div>`,
      Object.assign({}, context, { type: 'target-rooms' })
    );
  }

  function renderTargetCandidates(context, roomId) {
    const candidates = (context.result.candidateLessons || []).filter((lesson) =>
      (lesson.rooms || []).some((room) => clean(room.id) === clean(roomId))
    );
    const rows = candidates.map((lesson, index) => `<button type="button" data-target-candidate="${index}"><b>${escapeHtml((lesson.studentNames || []).join('、') || '未指定學生')}・${escapeHtml(lesson.subjectName || '未指定科目')}</b><span>原課程：${escapeHtml(dayLabel(lesson.date))} ${escapeHtml(lesson.startTime)}～${escapeHtml(lesson.endTime)}</span></button>`).join('');
    showQuick(
      '選擇要調過來的課',
      `${dayLabel(context.date)} ${context.startTime}・${roomNameById(roomId, context.result.rooms)}`,
      `<div class="teacher-choice-list">${rows || '<div class="teacher-choice-summary"><strong>沒有符合的課程</strong></div>'}</div>`,
      Object.assign({}, context, { type: 'target-candidates', roomId, candidates })
    );
  }

  function renderTargetMoveActions(context, candidate) {
    const recurring = candidate.permanentMoveAllowed === true;
    showQuick(
      '選擇調課方式',
      `${dayLabel(context.date)} ${context.startTime}・${roomNameById(context.roomId, context.result.rooms)}`,
      `${choiceSummary(
        (candidate.studentNames || []).join('、') || '這堂課',
        `原課程：${dayLabel(candidate.date)} ${candidate.startTime}～${candidate.endTime}`,
        `新位置將使用 ${roomNameById(context.roomId, context.result.rooms)}。`
      )}
      <button class="primary" type="button" data-target-move-action="single_move">只調這一次</button>
      ${recurring ? '<button type="button" data-target-move-action="permanent_move">之後固定改到這裡</button>' : ''}`,
      Object.assign({}, context, { type: 'target-action', candidate })
    );
  }

  function actionPayloadForRoom(roomId, slot) {
    if (!planner) return null;
    const base = {
      sessionToken: token,
      action: planner.action,
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      roomId,
      durationMinutes: planner.durationMinutes,
      halfHourAcknowledged: planner.halfHourAcknowledged === true,
      operationId: planner.operationId
    };
    return planner.mode === 'move'
      ? Object.assign({}, lessonActionDefaults(planner.source, planner.action), base)
      : Object.assign(base, {
        studentIds: planner.studentIds,
        irregularId:planner.irregularId||'',
        suspensionId:planner.suspensionId||'',
        subjectId: planner.subjectId
      });
  }

  function showActionConfirmation(payload, summary) {
    if(payload.action==='permanent_move' && ![1,2].includes(payload.frequencyWeeks)){showQuick('固定調課','選擇上課頻率','<button type="button" data-confirm-frequency="1">每週上課</button><button type="button" data-confirm-frequency="2">隔週上課</button>',{type:'confirm-frequency',payload,summary});return;}
    if(payload.action==='permanent_move') summary={...summary,details:summary.details+'・'+(payload.frequencyWeeks===2?'隔週上課':'每週上課')};
    showQuick(
      '最後確認',
      '送出前會再檢查一次所有衝突',
      `${choiceSummary(summary.title, summary.details, payload.action === 'permanent_move' ? '自選定日期起，本課程尚未上課的固定排課與單次調課將統一由新時段取代，顯示為藍色固定課。生效日前及已簽到紀錄保留。' : summary.note || '送出前會再檢查時段。')}<button type="button" data-cancel-flow>取消</button><button class="primary" type="button" data-save-action>${payload.action === 'permanent_move' ? '確定永久調課' : '確認並儲存'}</button>`,
      { type: 'confirm-action', payload }
    );
  }

  async function submitTeacherAction(payload, button) {
    const operationRow={teacherId:data.teacher.id,date:payload.sourceDate||payload.date,fixedCourseId:payload.sourceCourseId||payload.sourceEventId||payload.operationId||'new-course'};
    const job=beginLessonOperation(operationRow,button,'正在做最後檢查…');if(!job)return;
    loading(button, true, '正在做最後檢查…');
    setProgress(true, '正在儲存課程', '再次檢查老師、每位學生、教室、設備、政策與租用衝突…');
    try {
      const result = await invoke('coursePortalTeacherAction', payload);
      if (result.requiresConfirmation) {
        setProgress(false);
        payload.operationId = result.operationId || payload.operationId;
        const conflicts = (result.conflicts || []).slice(0, 30);
        const rows = conflicts.map((row) => {
          const alternatives = row.alternativeRooms || [];
          const options = alternatives.map((room) => `<option value="${escapeHtml(room.id)}">${escapeHtml(roomOptionLabel(room))}</option>`).join('');
          return `<div class="teacher-choice-summary"><strong>${escapeHtml(dayLabel(row.date))}</strong><span>${escapeHtml(row.reason || '時段衝突')}</span>${alternatives.length ? `<label><small>這一天可改用：</small><select data-conflict-override="${escapeHtml(row.date)}"><option value="">暫時不指定，之後補排</option>${options}</select></label>` : '<small>老師或學生已有課，換教室也無法解決；這一天會待補排。</small>'}</div>`;
        }).join('');
        showQuick(
          '固定課後續日期有衝突',
          result.message || '請確認如何處理',
          `<div class="teacher-choice-list">${rows}</div><button type="button" data-cancel-flow>取消</button><button class="primary" type="button" data-confirm-permanent>確定永久調課</button>`,
          { type: 'permanent-conflicts', payload }
        );
        return;
      }
      job.saved=true;invalidateCourseCache([payload.sourceDate,payload.date],payload.action==='permanent_move'?payload.sourceDate || payload.date:'');dataRequestVersion++;
      toast(result.message||'課程已儲存。');if(planner===job.planner)cancelPlanner(quickContext===job.context);
      console.info('[teacher operation]',{stage:'save',action:payload.action,ms:Date.now()-job.started});
      showDataFreshness('已儲存，正在更新相關課程。');
      const dates=payload.action==='permanent_move'?Array.from({length:5},(_,i)=>addDays(weekStart,i)):[payload.sourceDate,payload.date];
      if(payload.irregularId||payload.suspensionId)refreshRosterAfterSync=true;
      teacherOperations.saved(dates);
    } catch (error) {
      setProgress(false);
      if(job.saved)syncFailure('課程已儲存，畫面更新未完成。');else toast(error.message, 'error');
      // Keep the planner and its filled values available for correction.
      if(!job.saved)showDataFreshness(error.message || '儲存未完成，已保留填寫內容，請確認後再試。');
      else teacherOperations.saved([payload.sourceDate,payload.date]);
    } finally {
      finishLessonOperation(job);
    }
  }

  if (global.CoursePortal) global.CoursePortal.installAuth({ role: 'teacher', authViewId: 'bindView' });

  document.getElementById('retryTeacherData').addEventListener('click', async event => {
    const button = event.currentTarget;
    if (button.disabled) return;
    loading(button, true, '讀取中…');
    try { await load(true); } finally { loading(button, false); }
  });

  document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => activateTab(button.dataset.tab)));
  document.getElementById('prevWeek').addEventListener('click', () => navigateTeacherWeek(-1));
  document.getElementById('nextWeek').addEventListener('click', () => navigateTeacherWeek(1));
  document.getElementById('todayWeek').addEventListener('click', async () => {
    await selectScheduleDay(todayKey());
  });
  document.getElementById('scheduleDate').addEventListener('change', event => {
    if (event.target.value) selectScheduleDay(event.target.value);
  });
  document.getElementById('rosterSearch').addEventListener('input', (event) => {
    rosterQuery = clean(event.target.value);
    renderRoster();
  });
  const weekViewport = document.querySelector('[data-two-day-viewport]');
  let changingWeek = false;
  async function navigateTeacherWeek(direction) {
    return selectScheduleDay(addDays(weekStart, direction));
  }
  async function selectScheduleDay(day,force=false) {
    if (teacherOperations.hasPending()) { toast('課程正在儲存，請稍候。'); return; }
    weekStart = day;
    document.getElementById('scheduleDate').value = day;
    const top = weekViewport.scrollTop;
    data.events = [];
    const grid = document.getElementById('weekGrid');
    grid.textContent = dayLabel(day) + ' 讀取中…';
    const ready = await load(force);
    if (weekStart !== day) return;
    if (!ready) grid.textContent = dayLabel(day) + ' 課表尚未載入';
    weekViewport.scrollLeft = 0;
    weekViewport.scrollTop = top;
    schedulePlannerViewportSearch();
    return ready;
  }
  weekViewport.addEventListener('touchstart', event => {
    if(changingWeek || !global.matchMedia('(max-width: 760px)').matches || event.touches.length!==1) {weekGesture=null;return;}
    global.clearTimeout(weekSnapTimer);
    suppressWeekClickUntil=0;
    weekMotionId++;weekAnimating=false;
    const point=event.touches[0];
    weekGesture={x:point.clientX,y:point.clientY,left:weekViewport.scrollLeft,top:weekViewport.scrollTop,axis:null,delta:0};
  },{passive:true});
  weekViewport.addEventListener('touchmove', event => {
    if(!weekGesture || event.touches.length!==1) {weekGesture=null;return;}
    const dx=event.touches[0].clientX-weekGesture.x,dy=event.touches[0].clientY-weekGesture.y;
    if(!weekGesture.axis && Math.max(Math.abs(dx),Math.abs(dy))<6) return;
    if(!weekGesture.axis) weekGesture.axis=Math.abs(dx)>Math.abs(dy)?'x':'y';
    event.preventDefault();
    suppressWeekClickUntil=Date.now()+800;
    weekGesture.delta=weekGesture.axis==='x'?dx:dy;
    weekViewport.scrollLeft=weekGesture.left-(weekGesture.axis==='x'?dx:0);
    weekViewport.scrollTop=weekGesture.top-(weekGesture.axis==='y'?dy:0);
  },{passive:false});
  function finishWeekGesture(cancelled) {
    const gesture=weekGesture;weekGesture=null;
    if(!gesture || !gesture.axis) return;
    suppressWeekClickUntil=Date.now()+800;
    const axis=gesture.axis, position=axis==='x'?gesture.left:gesture.top;
    const targets=weekPageTargets(axis);
    const direction=!cancelled && axis==='x'?swipeWeekDirection(targets,nearestWeekPage(targets,position),gesture.delta):0;
    if(direction){continueWeekSwipe(direction).catch(error=>toast(error.message || '切換週次失敗，請再試一次。','error'));return;}
    const target=nextWeekPage(targets,position,cancelled?0:gesture.delta);
    animateWeekPosition(axis==='x'?target:gesture.left,axis==='y'?target:gesture.top);
  }
  weekViewport.addEventListener('touchend',event=>{
    if(weekGesture && weekGesture.axis && event.cancelable) event.preventDefault();
    finishWeekGesture(false);
  },{passive:false});
  weekViewport.addEventListener('touchcancel',()=>finishWeekGesture(true));
  weekViewport.addEventListener('click',event=>{if(Date.now()<suppressWeekClickUntil){event.preventDefault();event.stopImmediatePropagation();}},{capture:true});
  weekViewport.addEventListener('scroll', schedulePlannerViewportSearch, {passive:true});
  weekViewport.addEventListener('scroll', scheduleWeekGroupSnap, { passive: true });
  weekViewport.addEventListener('scrollend', snapWeekScrollToGroup);
  global.addEventListener('resize', () => requestAnimationFrame(updateWeekViewport));
  global.addEventListener('youzi-class-closures-updated', () => renderWeek());
  document.getElementById('irregularToggle').addEventListener('click', () => {
    const panel=document.getElementById('irregularCourses');panel.hidden=!panel.hidden;
    if (!panel.hidden) {followupTab='irregular';renderIrregularCourses();}
    document.getElementById('irregularToggle').setAttribute('aria-expanded',String(!panel.hidden));
    requestAnimationFrame(updateWeekViewport);
  });
  document.getElementById('payrollList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-payroll-jump]');
    if (!button) return;
    const target = document.getElementById(button.dataset.payrollJump);
    if (!target) { toast(button.dataset.payrollJump === 'payrollBonusDetails' ? '本月沒有額外獎金。' : '本月沒有扣款。'); return; }
    target.focus({preventScroll:true});
    target.scrollIntoView({behavior:global.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block:'start'});
  });
  document.getElementById('loadPayroll').addEventListener('click', () => {
    const selected = document.getElementById('payrollMonth').value || monthKey();
    if (selected < PAYROLL_MIN_MONTH) {
      document.getElementById('payrollMonth').value = PAYROLL_MIN_MONTH;
      toast('薪資查詢僅開放民國 115 年 7 月起的資料。', 'error');
      return;
    }
    payrollMonth = selected;
    load(true);
  });
  document.getElementById('teacherMoreBtn').addEventListener('click', openMore);
  document.getElementById('teacherDailyReminderConfirm').addEventListener('click', closeDailyReminder);
  document.querySelectorAll('[data-teacher-seen-kind]').forEach((link) => {
    link.addEventListener('click', () => markTeacherRevisionSeen(link.dataset.teacherSeenKind));
  });
  document.getElementById('closeTeacherMore').addEventListener('click', closeMore);
  document.getElementById('teacherMoreBackdrop').addEventListener('click', (event) => { if (event.target.id === 'teacherMoreBackdrop') closeMore(); });
  document.getElementById('closeTeacherQuick').addEventListener('click', closeQuick);
  document.getElementById('teacherQuickBackdrop').addEventListener('click', (event) => {
    if (event.target.id === 'teacherQuickBackdrop') closeQuick();
  });
  document.getElementById('cancelTeacherFlow').addEventListener('click', () => cancelPlanner(true));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDailyReminder();
      closeMore();
      closeQuick();
      closeStudentEdit();
      closeStudentStop();
    }
  });

  document.getElementById('weekGrid').addEventListener('click', (event) => {
    if ((weekGesture && weekGesture.axis) || Date.now()<suppressWeekClickUntil) {event.preventDefault();return;}
    if(event.target.closest('[data-retry-planner]')&&planner){refreshVisiblePlanner();return;}
    const target = event.target.closest('[data-flow-target]');
    const unavailableTarget = event.target.closest('[data-unavailable-target]');
    const empty = event.target.closest('[data-empty]');
    const lesson = event.target.closest('[data-event]');
    if (unavailableTarget && planner) {
      toast(unavailableTarget.dataset.unavailableMessage || `這個位置無法連續保留 ${plannerDurationMinutes()} 分鐘。`, 'error');
      return;
    }
    if (target && planner) {
      const parts = target.dataset.flowTarget.split('|');
      const slot = (planner.slots || []).find((row) => row.date === parts[0] && row.startTime === parts[1]);
      if (slot) showPlannerRoomChoices(slot);
      return;
    }
    if (empty) {
      const parts = empty.dataset.empty.split('|');
      openQuickForEmpty(parts[0], parts[1]);
      return;
    }
    if (lesson) {
      const row = (data.events || []).find((item) => item.id === lesson.dataset.event);
      if (row) openQuickForLesson(row);
    }
  });

  ['irregularActiveTab','stoppedStudentsTab'].forEach(id=>document.getElementById(id).addEventListener('click',()=>{followupTab=id==='stoppedStudentsTab'?'stopped':'irregular';renderIrregularCourses();requestAnimationFrame(updateWeekViewport);}));
  document.getElementById('irregularList').addEventListener('click', event => {
    const button=event.target.closest('[data-followup-id]');if(!button)return;
    const stopped=followupTab==='stopped', row=(stopped?data.stoppedCourses:data.irregularCourses||[]).find(item=>item.id===button.dataset.followupId);if(!row)return;
    showQuick(row.studentName || studentNamesByIds(row.studentIds).join('、'),subjectNameById(row.subjectId),
      '<button type="button" data-followup-action="single">安排一堂課</button><button type="button" data-followup-action="fixed">固定調課</button>'+ (stopped ? '<button type="button" data-followup-action="irregular">改為不定時上課</button><button type="button" data-cancel-flow>維持停課</button>' : '<button type="button" data-cancel-flow>維持不定時上課</button><button type="button" data-followup-action="stop">停課</button>'), {type:'followup-choice',row,stopped});
  });
  document.getElementById('teacherQuickActions').addEventListener('click', async (event) => {
    const context = quickContext;
    if (context?.type === 'lesson' && context.canSolo && event.target.closest('[data-quick-solo]')) {
      openSoloAttendance(context.row, context.late);
      return;
    }
    const track=event.target.closest('[data-tracking-index]');
    if(track&&context?.type==='tracking-list')return showTrackingCourse(context.rows,Number(track.dataset.trackingIndex));
    if(context?.tracking&&event.target.closest('[data-tracking-back]'))return showTrackingList(context.tracking.rows);
    const decision=event.target.closest('[data-tracking-decision]');
    if(context?.tracking&&decision)return trackingDecision(context,decision);
    if (context?.type === 'roster-bindings') return studentBindings()?.click(event,context);
    const durationConfirm = event.target.closest('[data-confirm-attendance-duration]');
    if (durationConfirm && context && context.type === 'attendance-duration') {
      const minutes = Number(document.querySelector('input[name="attendance-duration"]:checked')?.value);
      if (![30,60,90].includes(minutes)) { toast('請選擇實際上課時間。','error'); return; }
      await submitAttendance(context.row, durationConfirm, context.late, {...context.payload, attendancePreview:false, attendanceDurationMinutes:minutes}); return;
    }
    const confirmFrequency=event.target.closest('[data-confirm-frequency]');
    if(confirmFrequency&&context&&context.type==='confirm-frequency'){showActionConfirmation({...context.payload,frequencyWeeks:Number(confirmFrequency.dataset.confirmFrequency)},context.summary);return;}
    const frequencyButton=event.target.closest('[data-fixed-frequency]');
    if(frequencyButton && context && context.type==='fixed-frequency') {await startSourceMove({...context.row,frequencyWeeks:Number(frequencyButton.dataset.fixedFrequency)},'permanent_move');return;}
    const followupAction=event.target.closest('[data-followup-action]');
    if(followupAction && context && context.type==='followup-choice') {
      const row=context.row, kind=followupAction.dataset.followupAction;
      if(kind==='single'){beginAddFlow('extra_lesson',{studentIds:row.studentIds,subjectId:row.subjectId,irregularId:context.stopped?'':row.id,suspensionId:context.stopped?row.id:''});return;}
      if(kind==='fixed'){chooseFixedFrequency({...row.source,id:row.source?.id||row.id,studentIds:row.studentIds,studentNames:studentNamesByIds(row.studentIds),subjectId:row.subjectId,date:todayKey(),startTime:row.source?.startTime||'23:00',endTime:row.source?.endTime||'23:59',status:'scheduled',irregularId:context.stopped?'':row.id,suspensionId:context.stopped?row.id:''});return;}
      if(kind==='stop'){closeQuick();openStudentStop(row.studentIds[0],todayKey(),row.subjectId);return;}
      if(kind==='irregular') {await updateStudentMode('coursePortalTeacherSetIrregular',{suspensionId:row.id,sourceDate:todayKey()},followupAction);return;}
    }
    if (event.target.closest('[data-quick-stop]') && context && context.row) {
      const ids=context.row.studentIds || [];
      if(ids.length===1){closeQuick();openStudentStop(ids[0],context.row.date,context.row.subjectId);}
      else showQuick('選擇停課學生','請選擇要辦理停課的學生',ids.map(id=>`<button type="button" data-stop-selected="${escapeHtml(id)}">${escapeHtml(studentNamesByIds([id]).join(''))}</button>`).join(''),{type:'stop-student-selection',effectiveDate:context.row.date,subjectId:context.row.subjectId});
      return;
    }
    const stopSelected=event.target.closest('[data-stop-selected]');
    if(stopSelected && context && context.type==='stop-student-selection'){closeQuick();openStudentStop(stopSelected.dataset.stopSelected,context.effectiveDate,context.subjectId);return;}
    if (context && event.target.closest('[data-target-room-lookup]')) { await openRoomLookup(context.date,context.startTime); return; }
    const selectedTargetRoom=event.target.closest('[data-target-selected-room]');
    if (selectedTargetRoom && context && context.candidate) {
      const roomId=selectedTargetRoom.dataset.targetSelectedRoom;
      if ((context.candidate.rooms||[]).some(room=>clean(room.id)===clean(roomId))) renderTargetMoveActions(Object.assign({},context,{roomId}),context.candidate);
      return;
    }
    const durationButton = event.target.closest('[data-room-duration]');
    const weeklyButton = event.target.closest('[data-room-weekly]');
    if (context && (durationButton || weeklyButton)) {
      await openRoomLookup(context.date, context.startTime, durationButton ? Number(durationButton.dataset.roomDuration) : context.durationMinutes, Boolean(weeklyButton) || context.weekly);
      return;
    }
    const addDurationButton = event.target.closest('[data-add-duration]');
    if (addDurationButton) {
      const selected = Number(addDurationButton.dataset.addDuration);
      const current = quickContext;
      if (selected === 30) {
        showQuick('30分鐘增課提醒', '', '<p>新增本次30分鐘課程後，請於接下來四堂課內，再安排一次30分鐘課程，讓兩次半小時合計為一堂，方便實體上課證完整登記。兩次課程需分別新增、分別簽到，系統不會自動安排。</p><label><input type="checkbox" data-half-hour-agree> 我已了解，會在四堂課內安排完成。</label><div class="teacher-room-durations"><button type="button" data-add-duration="60">返回60分鐘</button><button type="button" data-half-hour-confirm>確認新增30分鐘</button></div>', Object.assign({},current,{durationMinutes:30}));
      } else beginAddFlow(current.action, Object.assign({},current,{durationMinutes:60,durationChosen:true,halfHourAcknowledged:false}));
      return;
    }
    if (event.target.closest('[data-half-hour-confirm]')) {
      if (!document.querySelector('[data-half-hour-agree]')?.checked) { toast('請先勾選已了解增課提醒。','error'); return; }
      beginAddFlow(quickContext.action,Object.assign({},quickContext,{durationMinutes:30,durationChosen:true,halfHourAcknowledged:true}));
      return;
    }
    const actionButton = event.target.closest('[data-quick-action]');
    const stateButton = event.target.closest('[data-quick-state]');
    const attendanceButton = event.target.closest('[data-quick-attendance]');
    const lateButton = event.target.closest('[data-quick-late]');
    const cancelAttendanceButton = event.target.closest('[data-quick-cancel-attendance]');
    const contactBookButton = event.target.closest('[data-quick-contact-book]');
    const submitContactBookButton = event.target.closest('[data-submit-contact-book]');
    const targetBrowse = event.target.closest('[data-target-browse]');
    const targetRoom = event.target.closest('[data-target-room]');
    const targetCandidate = event.target.closest('[data-target-candidate]');
    const targetMoveAction = event.target.closest('[data-target-move-action]');
    const targetAdd = event.target.closest('[data-target-add]');
    const retryTarget = event.target.closest('[data-retry-target]');
    const addStudent = event.target.closest('[data-add-student]');
    const addSubject = event.target.closest('[data-add-subject]');
    const plannerRoom = event.target.closest('[data-planner-room]');
    const saveAction = event.target.closest('[data-save-action]');
    const confirmPermanent = event.target.closest('[data-confirm-permanent]');
    const cancelFlow = event.target.closest('[data-cancel-flow]');
    if (!context) return;
    const targetStudent = event.target.closest('[data-target-student]');
    if(targetStudent){await openTargetStudent(context,targetStudent.dataset.targetStudent);return;}
    if(event.target.closest('[data-target-back]')){++availabilityRequestId;renderTargetStudents(context);return;}
    if(event.target.closest('[data-retry-target-student]')){await openTargetStudent(context,context.studentId);return;}
    if (event.target.closest('[data-set-irregular]') && context.type === 'lesson') {
      showQuick('設為不定時', (context.row.studentNames || []).join('－'), '<p class="teacher-quick-description">停止之後自動排固定課。已簽到紀錄、學費與另外約好的單堂課保留。</p><button type="button" data-cancel-flow>取消</button><button type="button" data-confirm-irregular>確定設為不定時</button>', {type:'irregular-confirm',row:context.row});
      return;
    }
    const irregularButton = event.target.closest('[data-confirm-irregular]');
    if (irregularButton && context.type === 'irregular-confirm') {
      await updateStudentMode('coursePortalTeacherSetIrregular',{sourceDate:context.row.date,sourceEventId:context.row.sourceId || context.row.id},irregularButton);
      return;
    }

    if (contactBookButton && context.type === 'lesson') {
      openContactBook(context.row);
      return;
    }
    if (submitContactBookButton && context.type === 'contact-book') {
      try { await submitContactBook(context.row, submitContactBookButton); }
      catch (error) { toast(error.message || '課堂聯絡簿送出失敗。', 'error'); }
      return;
    }
    if (actionButton) {
      const action = actionButton.dataset.quickAction;
      if (context.type !== 'lesson') return;
      if (action === 'single_move' || action === 'permanent_move') {
        if(action==='permanent_move') chooseFixedFrequency(context.row);else await startSourceMove(context.row, action);
      } else {
        beginAddFlow(action, {
          studentIds: context.row.studentIds || [],
          subjectId: context.row.subjectId || ''
        });
      }
      return;
    }
    if (stateButton && context.type === 'lesson') {
      await updateLessonState(context.row, stateButton.dataset.quickState, stateButton, '');
      return;
    }
    if (lateButton && context.type === 'lesson') {
      await updateLateAttendance(context.row, lateButton);
      return;
    }
    if (attendanceButton && context.type === 'lesson') {
      await updateAttendance(context.row, attendanceButton);
      return;
    }
    if (cancelAttendanceButton && context.type === 'lesson') {
      await requestAttendanceCancellation(context.row, cancelAttendanceButton);
      return;
    }
    if (targetBrowse && context.result) {
      renderTargetRoomChoices(context);
      return;
    }
    if (targetRoom && context.result) {
      renderTargetCandidates(context, targetRoom.dataset.targetRoom);
      return;
    }
    if (targetCandidate && Array.isArray(context.candidates)) {
      const candidate = context.candidates[Number(targetCandidate.dataset.targetCandidate)];
      if (candidate) renderTargetCandidateRooms(context, candidate);
      return;
    }
    if (targetMoveAction && context.candidate) {
      const action = targetMoveAction.dataset.targetMoveAction;
      const payload = Object.assign({}, lessonActionDefaults(context.candidate, action), {
        sessionToken: token,
        action,
        date: context.date,
        startTime: context.startTime,
        endTime: context.candidate.targetEndTime,
        roomId: context.roomId,
        durationMinutes: context.candidate.durationMinutes,
        operationId: operationId()
      });
      showActionConfirmation(payload, {
        title: action === 'permanent_move' ? '之後固定調課' : '只調這一次',
        details: `${(context.candidate.studentNames || []).join('、')}・${dayLabel(context.date)} ${context.startTime}～${context.candidate.targetEndTime}・${roomNameById(context.roomId, context.result.rooms)}`
      });
      return;
    }
    if (targetAdd) {
      beginAddFlow(targetAdd.dataset.targetAdd, {
        studentIds: context.studentId ? [context.studentId] : [],
        target: {
          date: context.date,
          startTime: context.startTime,
          endTime: context.endTime
        }
      });
      return;
    }
    if (retryTarget) {
      await openQuickForEmpty(context.date, context.startTime);
      return;
    }
    if (addStudent && context.type === 'add-setup') {
      beginAddFlow(context.action, Object.assign({}, context, {
        studentIds: [addStudent.dataset.addStudent]
      }));
      return;
    }
    if (addSubject && context.type === 'add-setup') {
      beginAddFlow(context.action, Object.assign({}, context, {
        subjectId: addSubject.dataset.addSubject
      }));
      return;
    }
    if (plannerRoom && context.slot && planner) {
      const roomId = plannerRoom.dataset.plannerRoom;
      const payload = actionPayloadForRoom(roomId, context.slot);
      if (!payload) return;
      showActionConfirmation(payload, {
        title: planner.mode === 'move'
          ? (planner.action === 'permanent_move' ? '之後固定調課' : '只調這一次')
          : (planner.action === 'teacher_gift' ? '免費贈送一堂' : '增加一堂課'),
        details: `${planner.mode === 'move' ? (planner.source.studentNames || []).join('、') : studentNamesByIds(planner.studentIds).join('、')}・${dayLabel(context.slot.date)} ${context.slot.startTime}～${context.slot.endTime}・${roomNameById(roomId, context.slot.rooms)}`
      });
      return;
    }
    if (saveAction && context.payload) {
      await submitTeacherAction(context.payload, saveAction);
      return;
    }
    if (confirmPermanent && context.payload) {
      const roomOverrides = {};
      document.querySelectorAll('[data-conflict-override]').forEach((select) => {
        if (select.value) roomOverrides[select.dataset.conflictOverride] = select.value;
      });
      await submitTeacherAction(Object.assign({}, context.payload, {
        roomOverrides,
        confirmPermanentConflicts: true
      }), confirmPermanent);
      return;
    }
    if (cancelFlow) {
      cancelPlanner(true);
    }
  });

  document.getElementById('rosterList').addEventListener('click', (event) => {
    const historyButton = event.target.closest('[data-view-history]');
    if (historyButton && teacherPassToolsEnabled) {
      const student = rosterStudent(historyButton.dataset.viewHistory);
      if (!student) return;
      document.getElementById('rosterList').hidden = true;
      document.getElementById('teacherHistoryPanel').hidden = false;
      mountTeacherHistory(student);
      document.getElementById('teacherHistoryPanel').scrollIntoView({block:'start'});
      return;
    }
    const button = event.target.closest('[data-student-action]');
    if (button && teacherPassToolsEnabled) {
      const student = rosterStudent(button.dataset.studentAction);
      if (studentBindings()) studentBindings().open(student);
      else toast('綁定功能未載入，請重新整理。','error');
      return;
    }
    const edit = event.target.closest('[data-edit-student]');
    if (edit) openStudentEdit(edit.dataset.editStudent);
    const bonus = event.target.closest('[data-bonus-student]');
    if (bonus) applications().open({id:bonus.dataset.bonusStudent, name:bonus.dataset.bonusName});
  });
  document.getElementById('closeStudentEdit').addEventListener('click', closeStudentEdit);
  document.getElementById('studentEditModal').addEventListener('click', (event) => {
    if (event.target.id === 'studentEditModal') closeStudentEdit();
  });
  document.getElementById('studentEditForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    loading(button, true, '同步中…');
    try {
      const form = event.currentTarget;
      const result = await invoke('coursePortalTeacherUpdateStudent', {
        sessionToken: token,
        studentId: form.elements.studentId.value,
        name: form.elements.name.value,
        phone: form.elements.phone.value
      });
      clearCache();
      closeStudentEdit();
      toast(result.message || '學生資料已同步更新。');
      await load(true);
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      loading(button, false);
    }
  });
  document.getElementById('closeStudentStop').addEventListener('click', closeStudentStop);
  document.getElementById('studentStopModal').addEventListener('click', (event) => {
    if (event.target.id === 'studentStopModal') closeStudentStop();
  });
  document.getElementById('confirmStudentStop').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const studentId = clean(button.dataset.studentId);
    if (!studentId) return;
    const effectiveDate=button.dataset.effectiveDate,subjectId=button.dataset.subjectId;
    await updateStudentMode('coursePortalTeacherStopStudent', {
        studentId,
        confirmed: true,
        effectiveDate,subjectId
      },button,()=>{if(button.dataset.studentId===studentId&&button.dataset.effectiveDate===effectiveDate&&button.dataset.subjectId===subjectId)closeStudentStop();});
  });
  let applicationPanel;
  function applications() {
    if (!applicationPanel) applicationPanel = global.TeacherApplications.teacher({invoke,session:()=>token});
    return applicationPanel;
  }
  document.getElementById('eduPayrollHistory').addEventListener('click',()=>{
    applications().open();
    document.getElementById('bonusRequestModal').addEventListener('close',()=>{
      if (activeTab === 'payroll') load(true);
    },{once:true});
  });

  function mountTeacherHistory(student) {
    openHistoryStudent=student;
    global.CourseHistoryView.mount(document.getElementById('teacherHistoryContent'), {studentId:student.id, name:student.name, token, call:invoke,teacherPass:true});
  }
  function closeHistory() {
    openHistoryStudent=null;
    const panel=document.getElementById('teacherHistoryPanel');
    const host=document.getElementById('teacherHistoryContent');
    host.__courseHistoryMount=null;
    host.replaceChildren();
    panel.hidden=true;
    document.getElementById('rosterList').hidden=false;
  }
  document.getElementById('backToRoster').addEventListener('click',()=>{
    closeHistory();
    document.getElementById('rosterList').scrollIntoView({block:'start'});
  });

  document.getElementById('payrollMonth').min = PAYROLL_MIN_MONTH;
  document.getElementById('payrollMonth').value = payrollMonth;

  let initialLoad = null;
  function startTeacherPortal() {
    if (initialLoad) return initialLoad;
    if (global.YouziTeacherSession) global.YouziTeacherSession.begin();
    initialLoad = (async function () {
    try {
      token = await exchangeAccess();
      if (token) {
        if (!await load(false)) return;
        const targetTab = new URLSearchParams(location.search).get('tab');
        if (targetTab === 'students' || targetTab === 'payroll') activateTab(targetTab);
        if (targetTab === 'other') document.getElementById('teacherMoreBtn').click();
      }
      else if (PortalAuth && typeof PortalAuth.invalidateSession === 'function') {
        PortalAuth.invalidateSession('teacher', new Error('請先登入老師入口。'));
      } else showBound(false);
    } catch (error) {
      const invalidAccess = /permission-denied/.test(error.code || '') && /登入連結.*(逾時|失效)/.test(error.message || '');
      if (PortalAuth && typeof PortalAuth.isSessionAuthError === 'function' && (PortalAuth.isSessionAuthError(error) || invalidAccess)) {
        PortalAuth.invalidateSession('teacher', error);
      } else {
        if (global.YouziTeacherSession) global.YouziTeacherSession.fail(error, startTeacherPortal);
        else toast(error.message, 'error');
      }
    }
    })().finally(() => { initialLoad = null; });
    return initialLoad;
  }
  prefillEmployee();
  startTeacherPortal();
})(window);
