// 예약 발행 흐름을 가짜 발행 설정 창(로컬 HTML)으로 검증한다. 네이버에 접속하지 않는다.
// 실제 창 구조는 다를 수 있다 — 이 테스트는 코드 경로(채우기·읽기·확정 조건)만 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright');
const { installGuard } = require('../scripts/lib/publish_guard');
const { schedulePublish } = require('../scripts/lib/schedule_publish');

// 2026-12-14 실측 구조(debug/…-publish-panel.html)를 줄인 모양: 클래스 해시, 같은 testid를 쓰는 상단 버튼·확정 버튼,
// 카테고리=선택 상자 버튼, 주제=<a>, 태그=칩+#tag-input, 발행 시간=radio_time 라디오.
// "예약" 뒤의 날짜·시·분은 미실측이라 select 기반 추정 구조를 쓴다.
const HTML = `
<button data-testid="seOnePublishBtn" class="publish_btn__top" onclick="window.topClicks=(window.topClicks||0)+1;document.getElementById('panel').hidden=false">발행</button>
<script>
  var cy = 2030, cm = 1, sel = { y: 2030, m: 1, d: 1 };
  function cal(dm) { cm += dm; if (cm > 12) { cm = 1; cy += 1; } if (cm < 1) { cm = 12; cy -= 1; } draw(); }
  function pick(d) { sel = { y: cy, m: cm, d: d }; document.getElementById('date').value = cy + '. ' + String(cm).padStart(2, '0') + '. ' + String(d).padStart(2, '0'); document.getElementById('cal').hidden = true; }
  function draw() {
    document.querySelector('.ui-datepicker-year').textContent = cy; document.querySelector('.ui-datepicker-month').textContent = cm + '월';
    var n = new Date(cy, cm, 0).getDate(), h = '<tr>';
    for (var d = 1; d <= n; d++) { h += '<td><button class="ui-state-default' + (sel.y === cy && sel.m === cm && sel.d === d ? ' ui-state-active' : '') + '" onclick="pick(' + d + ')">' + d + '</button></td>'; if (d % 7 === 0) h += '</tr><tr>'; }
    h += '<td class="ui-state-disabled"><button class="ui-state-default">99</button></td></tr>'; document.getElementById('days').innerHTML = h;
  }
</script>
<div id="panel" class="layer_publish__Jv1Pu" hidden>
  <div class="option_category__mNwDi"><strong>카테고리</strong>
    <button type="button" aria-label="카테고리 목록 버튼" onclick="document.getElementById('cats').hidden=false"><span class="text__xq3ge" id="catText">게시판</span></button>
    <ul id="cats" hidden>
      <li><span><input class="radio_item__XkMuW" id="6_월급 관리 (가계부·고정비)" type="radio" name="radio"><label for="6_월급 관리 (가계부·고정비)" class="radio_label__zTXH0" onclick="window.cat='월급 관리 (가계부·고정비)';document.getElementById('catText').textContent='월급 관리 (가계부·고정비)';document.getElementById('cats').hidden=true"><span class="text__xq3ge"><i class="depth__x2KUc"><span class="blind">하위 카테고리</span></i>월급 관리 (가계부·고정비)</span></label></span></li>
      <li><span><input class="radio_item__XkMuW" id="7_세금·연말정산" type="radio" name="radio"><label for="7_세금·연말정산" class="radio_label__zTXH0" onclick="window.cat='세금·연말정산';document.getElementById('catText').textContent='세금·연말정산';document.getElementById('cats').hidden=true"><span class="text__xq3ge"><i class="depth__x2KUc"><span class="blind">하위 카테고리</span></i>세금·연말정산</span></label></span></li>
      <li><span><input class="radio_item__XkMuW" id="16_여행 경비" type="radio" name="radio"><label for="16_여행 경비" class="radio_label__zTXH0" onclick="window.cat='여행\u00a0경비';document.getElementById('catText').textContent='여행\u00a0경비';document.getElementById('cats').hidden=true"><span class="text__xq3ge"><i class="depth__x2KUc"><span class="blind">하위 카테고리</span></i>여행&nbsp;경비</span></label></span></li>
    </ul></div>
  <div class="option_theme__cVoag"><strong>주제</strong>
    <a aria-label="주제 목록 버튼" onclick="document.getElementById('tops').hidden=false"><span id="topText">주제 선택 안 함</span> &gt;</a>
    <div id="tops" hidden><ul>
      <li><span><input class="radio_item__XkMuW" id="사회·정치_31" type="radio" name="publishPublic"><label for="사회·정치_31" class="radio_label__zTXH0" role="button">사회·정치</label></span></li>
      <li><span><input class="radio_item__XkMuW" id="비즈니스·경제_33" type="radio" name="publishPublic"><label for="비즈니스·경제_33" class="radio_label__zTXH0" role="button">비즈니스·경제</label></span></li>
    </ul>
    <button type="button" class="cancel_btn__kKI3U" data-click-area="tpb*i.subjectcel"><span class="text__xq3ge">취소</span></button>
    <button type="button" class="ok_btn__c1HyQ" data-click-area="tpb*i.subjectok" onclick="var v=document.querySelector('input[name=publishPublic]:checked');window.topic=v.id.replace(/_\\d+$/,'');document.getElementById('topText').textContent=window.topic;document.getElementById('tops').hidden=true"><span class="text__xq3ge">확인</span></button></div></div>
  <div class="option_tag__C2RvZ"><div class="tag_textarea__XtIK2" id="chips">
    <span class="tag__ME42L" aria-label="연말정산"><span class="text__xq3ge">#연말정산</span></span>
    <input id="tag-input" placeholder="태그 입력 (최대 30개)" onkeydown="if(event.key==='Enter'){(window.tags=window.tags||[]).push(this.value);var c=document.createElement('span');c.className='tag__ME42L';c.setAttribute('aria-label',this.value);c.innerHTML='<span class=&quot;text__xq3ge&quot;>#'+this.value+'</span>';this.parentNode.insertBefore(c,this);this.value=''}">
  </div></div>
  <div class="option_time__E2Z5Z"><strong>발행 시간</strong>
    <span><input type="radio" id="radio_time1" name="radio_time" value="now" data-testid="nowTimeRadioBtn" checked><label for="radio_time1">현재</label></span>
    <span><input type="radio" id="radio_time2" name="radio_time" value="pre" data-testid="preTimeRadioBtn" onclick="document.getElementById('when').hidden=false"><label for="radio_time2">예약</label></span>
    <div id="when" hidden>
      <input id="date" class="input_date__UwKAB" value="2030. 01. 01" onclick="draw();document.getElementById('cal').hidden=false" readonly>
      <div class="ui-datepicker" id="cal" hidden>
        <button class="ui-datepicker-prev" title="이전달" onclick="cal(-1)"></button><button class="ui-datepicker-next" title="다음달" onclick="cal(1)"></button>
        <div class="ui-datepicker-title"><span class="ui-datepicker-year"></span>년 <span class="ui-datepicker-month"></span></div>
        <table><tbody id="days"></tbody></table></div>
      <select id="hh" class="hour_option__Vk2eR">${Array.from({ length: 24 }, (_, i) => `<option>${String(i).padStart(2, '0')}</option>`).join('')}</select>
      <select id="mm" class="minute_option__ETsdF">${['00', '10', '20', '30', '40', '50'].map((m) => `<option>${m}</option>`).join('')}</select>
    </div></div>
  <div class="layer_btn_area__PtHlW"><label><input type="checkbox" id="set-notice">공지사항으로 등록</label>
    <div class="btn_area__koq5u"><button type="button" class="confirm_btn__byZZW" data-testid="seOnePublishBtn" onclick="window.confirmed=(window.confirmed||0)+1"><span class="text__xq3ge">발행</span></button></div></div>
</div>`;

let browser;
let context;
let page;

test.before(async () => {
  browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
  context = await browser.newContext();
  await installGuard(context);
  page = await context.newPage();
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);
});
test.after(async () => { await browser.close(); });

const draft = { category: '세금·연말정산', naver_topic: '비즈니스·경제', tags: ['연말정산', '월급'], publish_at: '2030-01-02 07:00' };
const reload = () => page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);

test('probe: 창을 열어 구조만 저장하고 확정은 누르지 않는다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft, mode: 'probe', log: () => {} });
  assert.ok(rep.dump);
  assert.ok(rep.dumpScheduled, '예약을 고른 상태의 구조도 저장해야 한다');
  assert.ok(rep.dumpDatepicker, '달력을 연 상태의 구조도 저장해야 한다');
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('dry-run: 카테고리·주제·태그·예약 시각을 채우고 읽되 확정은 누르지 않는다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft, mode: 'dry-run', log: () => {} });
  assert.deepStrictEqual(rep.proof, { mode: 'scheduled', expectedLocal: '2030-01-02 07:00', actualLocal: '2030-01-02 07:00' });
  assert.strictEqual(await page.evaluate(() => window.cat), '세금·연말정산');
  assert.strictEqual(await page.evaluate(() => window.topic), '비즈니스·경제');
  assert.deepStrictEqual(await page.evaluate(() => window.tags), ['월급'], '이미 칩으로 있는 태그(연말정산)는 다시 넣지 않는다');
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 읽은 예약 시각이 기대와 같을 때만 확정을 한 번 누른다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft, mode: 'live', log: () => {} });
  assert.strictEqual(rep.confirmed, true);
  assert.strictEqual(await page.evaluate(() => window.confirmed), 1);
  assert.strictEqual(await page.evaluate(() => window.topClicks), 1, '상단 버튼은 창을 여는 한 번만, 확정은 창 안 버튼으로');
  assert.strictEqual(process.env.NAVER_SCHEDULE_ALLOWED, undefined);
});

test('live: 창의 카테고리가 초안과 다르면 확정하지 않는다', async () => {
  await reload();
  const bad = { ...draft, category: '없는 카테고리' };
  await assert.rejects(schedulePublish({ context, page, frame: page, draft: bad, mode: 'live', log: () => {} }), /예약 확정 안 함.*카테고리/);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 창의 주제가 초안과 다르면 확정하지 않는다', async () => {
  await reload();
  const bad = { ...draft, naver_topic: '없는 주제' };
  await assert.rejects(schedulePublish({ context, page, frame: page, draft: bad, mode: 'live', log: () => {} }), /예약 확정 안 함.*주제/);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 초안 태그가 창에 없으면 확정하지 않는다', async () => {
  await reload();
  await page.evaluate(() => { document.getElementById('tag-input').onkeydown = null; document.getElementById('tag-input').removeAttribute('onkeydown'); });
  const bad = { ...draft, tags: ['연말정산', '월급'] };
  await assert.rejects(schedulePublish({ context, page, frame: page, draft: bad, mode: 'live', log: () => {} }), /예약 확정 안 함.*태그/);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 시각이 맞지 않으면 확정하지 않고 예외', async () => {
  await reload();
  const bad = { ...draft, publish_at: '2030-01-02 07:30' }; // 가짜 창의 분 칸은 10분 단위라 07:30은 만들 수 있다 → 날짜를 어긋나게
  await page.evaluate(() => { document.getElementById('cal')?.remove(); }); // 달력이 없어 날짜를 못 바꿈
  const wrongDay = { ...bad, publish_at: '2030-01-05 07:00' };
  await assert.rejects(schedulePublish({ context, page, frame: page, draft: wrongDay, mode: 'live', log: () => {} }), /publish-guard/);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 과거·10분 이내 시각은 확정하지 않는다', async () => {
  await reload();
  const past = { ...draft, publish_at: '2020-01-02 07:00' };
  await assert.rejects(schedulePublish({ context, page, frame: page, draft: past, mode: 'live', log: () => {} }), /publish-guard/);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('dry-run: 다음 달 날짜는 달력의 다음달 버튼으로 옮겨 고른다', async () => {
  await reload();
  const nextMonth = { ...draft, publish_at: '2030-02-03 08:10' };
  const rep = await schedulePublish({ context, page, frame: page, draft: nextMonth, mode: 'dry-run', log: () => {} });
  assert.deepStrictEqual(rep.proof, { mode: 'scheduled', expectedLocal: '2030-02-03 08:10', actualLocal: '2030-02-03 08:10' });
  assert.deepStrictEqual(rep.warnings, []);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('dry-run: 분 선택칸에 없는 분(15분)은 고르지 않고 경고한다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft: { ...draft, publish_at: '2030-01-02 07:15' }, mode: 'dry-run', log: () => {} });
  assert.ok(rep.warnings.some((w) => /15분/.test(w)));
});
