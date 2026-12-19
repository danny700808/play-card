'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'teacher-course-portal.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'teacher-course-portal-v8.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'teacher-course-portal-v8.css'), 'utf8');

new vm.Script(source, { filename: 'teacher-course-portal-v8.js' });

assert(!html.includes('id="teacherPortalNav"'), '老師頁首不應再有多餘操作列');
assert(!html.includes('id="logoutBtn"'), '老師其他選單不再提供登出按鈕');
assert(!html.includes('teacherWelcomeTitle'), '老師登入後不應再顯示重複的歡迎姓名標題');
assert(!source.includes('老師課務｜歡迎'), '老師程式不應再動態加入歡迎姓名');

assert(!html.includes('id="weekPicker"'), '手機課表不應顯示日期／星期選擇器');
assert(!source.includes("getElementById('weekPicker')"), '老師課表仍保留日期跳轉邏輯');
assert(html.includes('id="prevWeek"') && html.includes('id="nextWeek"'), '老師課表需保留上一週／下一週');
assert(source.includes('addDays(weekStart, direction)') && source.includes('navigateTeacherWeek(-1)') && source.includes('navigateTeacherWeek(1)'), '前後週按鈕未以整週切換');

assert(html.includes('data-two-day-viewport'), '手機課表缺少兩日檢視容器');
assert(source.includes('scroll.clientWidth - stickyWidth'), '手機課表未依可視寬度配置兩日欄');
assert(source.includes("dayIndex % 2 === 0 ? ' week-day-group-start'"), '課表未標示兩日群組起點');
assert(source.includes('[0, width*2, width*4, max]'), '課表滑動未限制於兩日群組邊界');
assert(source.includes("addEventListener('scrollend', snapWeekScrollToGroup)"), '課表滑動結束後未校正至兩日群組');
assert(source.includes('Math.floor(todayIndex / 2)'), '第一次載入未聚焦今天所在的兩日群組');
assert(source.includes('if (!priorWeek && todayIndex >= 0)'), '只有第一次載入才能自動聚焦今天');
assert(source.includes('scroll.scrollLeft = 0;'), '切換其他週後未回到週一／週二');
assert(css.includes('scroll-snap-type:x mandatory'), '手機課表未強制群組吸附');
assert(css.includes('.week-cell.head.week-day-group-start{scroll-snap-align:start;scroll-snap-stop:always}'), '兩日群組起點缺少強制吸附');
assert(css.includes('repeat(7,var(--teacher-day-width'), '手機課表未使用動態兩日欄寬');
assert(css.includes('.teacher-course-app .week-cell.time{position:sticky;left:0'), '時間欄未固定在左側');
assert(source.includes('minute += 30'), '課表不再使用 30 分鐘網格');
assert(css.includes('grid-auto-rows:30px'), '手機版 30 分鐘網格高度遺失');
assert(source.includes('continuousTeacherGapMinutes'), '手機課表未計算可連續使用的完整空檔');
assert(source.includes('data-unavailable-target'), '手機課表未阻擋只有半小時但課程需要一小時的位置');
assert(source.includes('可調入</span><small>${requiredMinutes} 分鐘'), '可調入位置未直接標示本堂所需分鐘數');
assert(css.includes('.empty-slot.unavailable-target'), '時段不足位置缺少紅色提示樣式');

assert(html.includes('id="rosterSearch"'), '學生頁缺少搜尋欄');
assert(html.includes('placeholder="搜尋學生姓名"'), '學生搜尋提示不清楚');
assert(source.includes('function teacherRawName()'), '老師原始姓名未與頁首稱謂格式分離');
assert(source.includes('studentName.includes(query)') && html.includes('搜尋學生姓名'), '學生姓名搜尋提示不一致');
assert(source.includes('找不到符合「${escapeHtml(rosterQuery)}」的學生。'), '搜尋無結果時缺少清楚提示');
assert(html.includes('id="studentEditModal"'), '學生頁缺少姓名電話修改視窗');
assert(source.includes('coursePortalTeacherUpdateStudent'), '學生姓名電話修改沒有送到後端');
assert(html.includes('id="studentStopModal"') && html.includes('再次確認停課'), '學生停課缺少二次確認視窗');
assert(source.includes('coursePortalTeacherStopStudent') && source.includes('confirmed: true'), '學生停課沒有送出明確確認');
assert(html.includes('id="payrollMonth" type="month" min="2026-07"'), '薪資查詢未限制民國 115 年 7 月起');
assert(source.includes("PAYROLL_MIN_MONTH = '2026-07'"), '薪資月份前端沒有再次驗證最早月份');

const tabsStart = html.indexOf('<nav class="tabs teacher-bottom-tabs"');
const tabs = html.slice(tabsStart, html.indexOf('</nav>', tabsStart));
const tabTags=tabs.match(/<(?:button|a)\b[^>]*>/g)||[];
assert.strictEqual(tabTags.filter(tag=>!tag.includes(' hidden')).length,5,'一般老師維持五個可見頁籤');
assert.strictEqual(tabTags.filter(tag=>tag.includes('id="teacherEmployeeEntry"')&&tag.includes(' hidden')&&tag.includes('display:none')).length,1,'員工出勤預設隱藏，等待伺服器驗證已啟用身分');
assert(!html.includes('id="teacherProfileAlert"'), '老師首頁不應常駐顯示未完成資料明細');
assert.strictEqual((html.match(/id="teacherDailyReminderBackdrop"/g) || []).length, 1, '老師首頁必須只有一個每日合併提醒視窗');
assert(html.includes('id="teacherDailyReminderList"'), '每日提醒缺少合併待辦清單');
assert(html.includes('id="teacherDailyReminderConfirm"'), '每日提醒缺少單一確認按鈕');
const reminderStart = html.indexOf('id="teacherDailyReminderBackdrop"');
const reminderEnd = html.indexOf('</section>', reminderStart);
const reminderDialog = html.slice(reminderStart, reminderEnd);
assert.strictEqual((reminderDialog.match(/<button\b/g) || []).length, 1, '每日提醒只應有一個「我知道了」按鈕');
assert(/(?:我知道了|確認)/.test(reminderDialog), '每日提醒確認按鈕文案不清楚');
assert(html.includes('id="teacherMoreBadge"'), '「其他」頁籤缺少待辦驚嘆號');
[
  'teacherProfileBadge',
  'teacherContractBadge',
  'teacherAnnouncementBadge',
  'teacherTaskBadge',
  'teacherGoodsBadge'
].forEach((id) => assert(html.includes(`id="${id}"`), `其他功能缺少 ${id} 待辦徽章`));
assert(source.includes('YZTeacherDailyReminder'), '老師首頁尚未使用每日提醒狀態工具');
assert(source.includes('shouldShowDaily') && source.includes('markDailyShown'), '老師首頁未落實每日只提醒一次');
assert(source.includes('summary.available !== false'), '待辦資料未完整讀取時不應消耗當日合併提醒');
assert(source.includes('if (!state.available || !state.items.length'), '待辦資料未完整讀取時仍可能彈出合併提醒');
assert(source.includes('TEACHER_UTILITY_STATUS_TTL = 2 * 60 * 1000'), '其他功能待辦狀態缺少合理的重新整理期限');
assert(source.includes('refreshTeacherUtilityStatus(false);'), '每次開啟其他功能不應強制全量讀取');
assert(source.includes('teacherUtilityStatusLoaded = pendingSummaryAvailable;') && source.includes('pendingSummaryAvailable ? Date.now() : 0'), '待辦只讀到部分資料後，下一次開啟其他功能必須能立即重試');
assert(source.includes("'goods-attention'") && source.includes('summary.goodsAttentionRevision'), '商品更新與詢價回覆尚未分開記錄已讀版本');
assert(source.includes("['teacherDailyReminderBackdrop','teacherMoreBackdrop','teacherQuickBackdrop','teacherAnnouncementBackdrop']"), '關閉單一視窗時未保留其他視窗需要的捲動鎖定');
assert(html.includes('teacher-daily-reminder.js?v=20260806-daily-reminder-v1'), '每日提醒工具 cache key 過期');
assert(html.includes('teacher-course-portal-v8.css?v=20261217-clear'), '老師首頁樣式 cache key 過期');
assert(!/src="(?:teacher-roster-bindings|teacher-pass-review|student-class-pass|course-history-view)\.js/.test(html), '暫停期間不載入查詢、核對或綁定邀請功能');
assert(!/\.teacher-roster-actions\s*\{[^}]*grid-row:\s*2\b/.test(css), '我的學生操作按鈕不應另起第二排');
assert(html.includes('teacher-course-portal-v8.js?v=20261217-applications'), '老師首頁程式 cache key 過期');

const lineLoginIndex = html.indexOf('data-line-login');
const emailLoginIndex = html.indexOf('data-regular-auth-form');
assert(lineLoginIndex >= 0 && emailLoginIndex > lineLoginIndex, '老師登入必須保留 LINE 優先及 Email 備用入口');
assert(html.includes('Email 驗證登入') && /data-regular-auth-form[\s\S]*name="email"/.test(html), '沒有 LINE 的老師必須能使用 Email 驗證登入');
assert(html.includes('id="teacherFlowBanner"'), '原地課務操作狀態遺失');
assert(html.includes('id="teacherQuickBackdrop"'), '原地快速操作選單遺失');
assert(source.includes('data-quick-action="extra_lesson"'), '外層課表新增課程入口遺失');

const lessonQuickStart = source.indexOf('function openQuickForLesson(row)');
const lessonQuickEnd = source.indexOf('function openContactBook(row)', lessonQuickStart);
const lessonQuickSource = source.slice(lessonQuickStart, lessonQuickEnd);
assert(lessonQuickSource.includes("const canNormalAttendance = sameDay && status === 'scheduled'"), '老師不能在當天任何時間簽到當天課程');
assert(lessonQuickSource.includes('data-quick-attendance>老師簽到</button>'), '當日簽到按鈕名稱不是老師簽到');
assert(!lessonQuickSource.includes('提早簽到'), '老師端不應另外顯示提早簽到名稱');
assert(lessonQuickSource.includes('quickActionRow(attendanceAction, attended ? cancelAttendanceAction : leaveAction)'), '第一排不是老師簽到與學生請假／取消簽到');
assert(lessonQuickSource.includes('quickActionRow(singleMoveAction, permanentMoveAction)'), '第二排不是單次調課與永久固定調課');
assert(lessonQuickSource.includes('quickActionRow(extraLessonAction, giftLessonAction)'), '第三排不是增加一堂與免費贈送一堂');
assert(lessonQuickSource.includes('quickActionRow(contactBookAction, absentAction)'), '第四排不是聯絡簿與曠課');
assert(lessonQuickSource.lastIndexOf('quickActionRow(contactBookAction, absentAction)') > lessonQuickSource.indexOf('quickActionRow(extraLessonAction, giftLessonAction)'), '曠課所在列必須排在最後');
assert(!/<button class="(?:primary|danger)"[^>]*(?:data-quick-attendance|data-quick-state="(?:leave|absent|cancel_change)"|data-quick-action="single_move")/.test(lessonQuickSource), '課堂快速操作不應使用特殊顏色');
assert(source.includes("timeZone: 'Asia/Taipei'"), '簽到日期未固定使用台北時區');
assert(!source.includes('這是「提早簽到」'), '簽到確認仍顯示提早簽到說明');
assert(!source.includes('scheduleAttendanceAvailability'), '當天簽到已全天開放，不應再等待上課時間重畫');
assert(css.includes('button[data-quick-attendance-wait]:disabled'), '未開放簽到按鈕缺少專用停用樣式');
assert(css.includes('.teacher-quick-actions .teacher-quick-row'), '課堂快速操作缺少固定兩欄列樣式');
assert(lessonQuickSource.includes("unavailableQuickAction('只調這一次')"), '課程開始後單次調課按鈕會整個消失');
assert(lessonQuickSource.includes("unavailableQuickAction('之後固定改到新時段')"), '課程開始後永久調課按鈕會整個消失');
assert(lessonQuickSource.includes("unavailableQuickAction('寫課堂聯絡簿')"), '聯絡簿尚未開放時按鈕會整個消失');
assert(lessonQuickSource.includes("unavailableQuickAction('標示曠課')"), '曠課尚未開放時按鈕會整個消失');
assert(css.includes('button[data-quick-unavailable]:disabled'), '固定四排的停用按鈕缺少中性樣式');

console.log('teacher course portal mobile tests passed');

// Login notices must render without the removed navigation, for both login paths.
{
 const start = source.indexOf("  let shownLoginNotice = '';");
 const end = source.indexOf('  let dataRequestVersion', start);
 for (const previousLoginAtText of ['', '2026/09/08 09:05']) {
  let notice, rendered = 0, bound = false, inserted=0; const timers=[];
  const ctx = {activeTab:'schedule',global:{setTimeout:(fn,ms)=>timers.push({fn,ms})},data:{loginNotice:{loginAtText:'2026/09/08 10:00',previousLoginAtText}},document:{body:{appendChild:node=>{notice=node;inserted++;}},getElementById:()=>notice,createElement:()=>({setAttribute(){},classList:{add(){}},remove(){}})},renderWeek:()=>rendered++,renderRoster:()=>rendered++,renderIrregularCourses:()=>rendered++,renderPayroll:()=>rendered++,showBound:value=>bound=value};
  vm.createContext(ctx);vm.runInContext(source.slice(start,end)+';renderAll();renderAll();',ctx);
  assert(notice.textContent.includes(previousLoginAtText || '首次'));
  assert.equal(rendered,2);assert.equal(bound,true);assert.equal(inserted,1);assert.deepEqual(timers.map(t=>t.ms),[3000,3400]);
 }
}

{
 const start=source.indexOf('  let weekGesture = null;'),end=source.indexOf('  function uniqueEvents',start);
 const viewport={scrollWidth:1100,clientWidth:350,scrollHeight:850,clientHeight:400};
 const grid={parentElement:viewport,style:{getPropertyValue:()=>150},querySelector:()=>({offsetHeight:40})};
 const ctx={document:{getElementById:()=>grid},getComputedStyle:()=>({gridAutoRows:'30px'})};
 vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
 assert.deepEqual(Array.from(ctx.weekPageTargets('x')),[0,300,600,750]);
 const y=Array.from(ctx.weekPageTargets('y'));assert.deepEqual(y,[0,300,450]);
 assert.equal(ctx.nextWeekPage(y,0,-90),300);
 assert.equal(ctx.nextWeekPage(y,300,90),0);
 assert.equal(ctx.nextWeekPage(y,0,-3),0);
 assert.equal(ctx.nextWeekPage(y,450,-100),450);
 assert.equal(ctx.nextWeekPage([0,300,600,750],750,-100),750);
}

{
 const handlers={},viewport={scrollLeft:0,scrollTop:0,addEventListener:(name,fn)=>handlers[name]=fn,scrollTo:()=>{}};
 const ctx={weekViewport:viewport,changingWeek:false,weekMotionId:0,weekAnimating:false,animateWeekPosition(){},nearestWeekPage:()=>0,swipeWeekDirection:()=>0,weekGesture:null,weekSnapTimer:0,suppressWeekClickUntil:0,Date,global:{matchMedia:()=>({matches:true}),clearTimeout(){}},weekPageTargets:()=>[0,300],nextWeekPage:()=>300};
 vm.createContext(ctx);
 vm.runInContext(source.slice(source.indexOf("  weekViewport.addEventListener('touchstart'"),source.indexOf("  weekViewport.addEventListener('scroll',")),ctx);
 handlers.touchstart({touches:[{clientX:200,clientY:200}]});
 let prevented=0;
 handlers.touchmove({touches:[{clientX:120,clientY:205}],preventDefault:()=>prevented++});
 assert.equal(viewport.scrollLeft,80);assert.equal(viewport.scrollTop,0);
 handlers.touchend({cancelable:true,preventDefault:()=>prevented++});
 let stopped=0;handlers.click({preventDefault:()=>prevented++,stopImmediatePropagation:()=>stopped++});
 assert.equal(prevented,3);assert.equal(stopped,1);
}

{
 const ctx={};vm.createContext(ctx);const begin=source.indexOf('  function balancedDayWidths'),end=source.indexOf('  function updateWeekViewport',begin);vm.runInContext(source.slice(begin,end),ctx);
 const widths=Array.from(ctx.balancedDayWidths([1,2,2,1,1,2,1],300));
 assert.deepEqual(widths,[100,200,200,100,100,200,100]);
 assert.equal(widths[5]+widths[6],300);
 assert.deepEqual(Array.from(ctx.balancedDayWidths([1,1,1,1,1,1,1],300)),[150,150,150,150,150,150,150]);
}
