// 예약 발행 흐름을 가짜 발행 설정 창(로컬 HTML)으로 검증한다. 네이버에 접속하지 않는다.
// 실제 창 구조는 다를 수 있다 — 이 테스트는 코드 경로(채우기·읽기·확정 조건)만 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright');
const { installGuard } = require('../scripts/lib/publish_guard');
const { schedulePublish } = require('../scripts/lib/schedule_publish');

const HTML = `
<button data-testid="seOnePublishBtn" onclick="document.getElementById('panel').hidden=false">발행</button>
<div id="panel" role="dialog" hidden>
  <div><span>카테고리</span><button onclick="document.getElementById('cats').hidden=false">선택</button>
    <ul id="cats" hidden><li onclick="window.cat='세금·연말정산';document.getElementById('cats').hidden=true">세금·연말정산</li><li>월급 관리</li></ul></div>
  <div><span>주제</span><button onclick="document.getElementById('tops').hidden=false">주제 선택</button>
    <ul id="tops" hidden><li onclick="window.topic='비즈니스·경제';document.getElementById('tops').hidden=true">비즈니스·경제</li></ul></div>
  <div><label><input type="radio" name="t" checked> 현재</label>
       <label><input type="radio" name="t" id="sched" onclick="document.getElementById('when').hidden=false"> 예약</label></div>
  <div id="when" hidden>
    <input id="date" value="2030. 1. 1." onclick="document.getElementById('cal').hidden=false" readonly>
    <div class="datepicker" id="cal" hidden><button onclick="document.getElementById('date').value='2030. 1. 2.';document.getElementById('cal').hidden=true">2</button><button>1</button></div>
    <select id="hh">${Array.from({ length: 24 }, (_, i) => `<option>${String(i).padStart(2, '0')}</option>`).join('')}</select>
    <select id="mm">${['00', '10', '20', '30', '40', '50'].map((m) => `<option>${m}</option>`).join('')}</select>
  </div>
  <input placeholder="#태그 입력 (최대 30개)" onkeydown="if(event.key==='Enter'){(window.tags=window.tags||[]).push(this.value);this.value=''}">
  <button id="confirm" onclick="window.confirmed=(window.confirmed||0)+1">발행</button>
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
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('dry-run: 카테고리·주제·태그·예약 시각을 채우고 읽되 확정은 누르지 않는다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft, mode: 'dry-run', log: () => {} });
  assert.deepStrictEqual(rep.proof, { mode: 'scheduled', expectedLocal: '2030-01-02 07:00', actualLocal: '2030-01-02 07:00' });
  assert.strictEqual(await page.evaluate(() => window.cat), '세금·연말정산');
  assert.strictEqual(await page.evaluate(() => window.topic), '비즈니스·경제');
  assert.deepStrictEqual(await page.evaluate(() => window.tags), ['연말정산', '월급']);
  assert.strictEqual(await page.evaluate(() => window.confirmed), undefined);
});

test('live: 읽은 예약 시각이 기대와 같을 때만 확정을 한 번 누른다', async () => {
  await reload();
  const rep = await schedulePublish({ context, page, frame: page, draft, mode: 'live', log: () => {} });
  assert.strictEqual(rep.confirmed, true);
  assert.strictEqual(await page.evaluate(() => window.confirmed), 1);
  assert.strictEqual(process.env.NAVER_SCHEDULE_ALLOWED, undefined);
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
