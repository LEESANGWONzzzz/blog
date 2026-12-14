// 발행 가드를 실제 브라우저(로컬 HTML)로 검증한다. 네이버에 접속하지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright');
const { installGuard, assertGuard, safeClick } = require('../scripts/lib/publish_guard');

const HTML = `
<button data-testid="seOnePublishBtn" onclick="window.published='testid'">확인</button>
<button id="text-publish" onclick="window.published='text'">발행</button>
<button id="save" onclick="window.saved=true">저장</button>
<iframe srcdoc="<button onclick=&quot;parent.framePublished=true&quot;>발행</button>"></iframe>`;

let browser;
let context;
let page;

test.before(async () => {
  // 브라우저 버전이 안 맞는 환경에서는 PW_CHROMIUM_PATH로 실행 파일을 지정할 수 있다.
  browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
  context = await browser.newContext();
  await installGuard(context);
  page = await context.newPage();
  // setContent()는 document.open()을 써서 리스너를 지우므로, 실제 탐색(goto)으로 연다.
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);
});

test.after(async () => {
  await browser.close();
});

test('가드가 페이지와 iframe에 설치된다', async () => {
  await assertGuard(page, 'page');
  await assertGuard(page.frames()[1], 'iframe');
});

test('사람이 발행 버튼을 눌러도 막힌다 (셀렉터·글자·iframe)', async () => {
  await page.click('button[data-testid="seOnePublishBtn"]');
  await page.click('#text-publish');
  await page.frames()[1].click('button');
  await page.focus('#text-publish');
  await page.keyboard.press('Enter');
  assert.strictEqual(await page.evaluate(() => window.published), undefined);
  assert.strictEqual(await page.evaluate(() => window.framePublished), undefined);
});

test('safeClick은 발행 버튼에서 예외, 저장 버튼은 통과', async () => {
  await assert.rejects(safeClick(page.locator('#text-publish')), /발행 버튼 클릭 시도/);
  await assert.rejects(safeClick(page.locator('[data-testid="seOnePublishBtn"]')), /발행 버튼 클릭 시도/);
  await safeClick(page.locator('#save'));
  assert.strictEqual(await page.evaluate(() => window.saved), true);
});

test('리스너가 지워지면(document.open) assertGuard가 잡아낸다', async () => {
  const p2 = await context.newPage();
  await p2.goto('data:text/html,<p>x</p>');
  await assertGuard(p2, 'before');
  await p2.setContent('<button>발행</button>');
  await assert.rejects(assertGuard(p2, 'after-document-open'), /bypassed/);
  await p2.close();
});

test('가드가 없는 컨텍스트는 assertGuard가 실패한다', async () => {
  const bare = await browser.newPage();
  await assert.rejects(assertGuard(bare, 'bare'), /가드 설치 실패/);
  await bare.close();
});

test('예약 통로: 허용 모드·증거가 있을 때만 발행 계열 클릭이 통과하고, 한 번 뒤에는 다시 막힌다', async () => {
  const { guardedPublishClick, assertScheduleProof } = require('../scripts/lib/publish_guard');
  const p3 = await context.newPage();
  await p3.goto(`data:text/html;charset=utf-8,${encodeURIComponent('<button id="go" onclick="window.n=(window.n||0)+1">발행</button>')}`);
  const now = new Date(2026, 11, 14, 10, 0);
  const good = { mode: 'scheduled', expectedLocal: '2026-12-15 07:00', actualLocal: '2026-12-15 07:00' };
  // 허용 모드가 아니면 예외
  delete process.env.NAVER_SCHEDULE_ALLOWED;
  await assert.rejects(guardedPublishClick(context, p3.locator('#go'), { purpose: 'confirm', proof: good, now }), /예약 허용 모드/);
  process.env.NAVER_SCHEDULE_ALLOWED = '1';
  try {
    // 증거 불량: 즉시 발행·시각 불일치·임박·과거는 모두 막힌다
    for (const bad of [
      { mode: 'now', expectedLocal: good.expectedLocal, actualLocal: good.actualLocal },
      { mode: 'scheduled', expectedLocal: good.expectedLocal, actualLocal: '2026-12-15 08:00' },
      { mode: 'scheduled', expectedLocal: '2026-12-14 10:05', actualLocal: '2026-12-14 10:05' },
      { mode: 'scheduled', expectedLocal: '2026-12-13 07:00', actualLocal: '2026-12-13 07:00' },
      { mode: 'scheduled', expectedLocal: good.expectedLocal, actualLocal: null },
      null,
    ]) {
      await assert.rejects(guardedPublishClick(context, p3.locator('#go'), { purpose: 'confirm', proof: bad, now }), /publish-guard/);
    }
    assert.strictEqual(await p3.evaluate(() => window.n), undefined);
    // 정상: 한 번 통과
    await guardedPublishClick(context, p3.locator('#go'), { purpose: 'confirm', proof: good, now });
    assert.strictEqual(await p3.evaluate(() => window.n), 1);
    // 통로가 닫힌 뒤 일반 클릭은 다시 막힌다
    await p3.click('#go');
    assert.strictEqual(await p3.evaluate(() => window.n), 1);
    // 페이지 스크립트가 토큰 없이 통로를 열려 해도 안 열린다
    await p3.evaluate(() => window.__pgAllow('guess', 3000));
    await p3.click('#go');
    assert.strictEqual(await p3.evaluate(() => window.n), 1);
    // open 목적은 증거 없이 통과 (창만 연다)
    await guardedPublishClick(context, p3.locator('#go'), { purpose: 'open' });
    assert.strictEqual(await p3.evaluate(() => window.n), 2);
    assert.doesNotThrow(() => assertScheduleProof(good, now));
  } finally {
    delete process.env.NAVER_SCHEDULE_ALLOWED;
    await p3.close();
  }
});
