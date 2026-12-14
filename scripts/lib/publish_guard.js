// 발행 차단 가드 — 이 파일을 제거하거나 우회하지 말 것.
//
// 두 겹으로 막는다.
//  1) 브라우저 안: 모든 프레임에 init script를 심어, 발행 버튼을 향한 클릭·키 입력을
//     캡처 단계에서 가로채 없앤다. 사람이 직접 눌러도 이 자동화 창에서는 발행되지 않는다.
//     (발행은 평소 쓰는 브라우저에서 임시저장함을 열어 사람이 한다.)
//  2) 스크립트 안: safeClick()이 클릭 직전에 대상이 발행 버튼인지 검사하고, 맞으면 예외를 던진다.
//
// 가드가 설치됐는지 assertGuard()로 확인하고, 실패하면 호출 측이 즉시 중단해야 한다.
//
// [2026-12-14 운영자 결정] 예약 발행 자동화를 허용한다. 단, 가드는 그대로 두고 **좁은 통로 하나**만 연다:
//  - guardedPublishClick()만이 발행 계열 버튼을 누를 수 있다 (safeClick은 여전히 전부 막는다).
//  - 환경변수 NAVER_SCHEDULE_ALLOWED=1 (schedule_publish.js가 예약 모드에서만 켠다)가 있어야 한다.
//  - 'open'(발행 설정 창 열기)은 창만 열고, 'confirm'(최종 확정)은 증거(proof)가 있어야 한다:
//    예약 모드이고, 창에 읽힌 예약 시각이 기대 시각과 같고, 지금부터 10분 이상 뒤일 것. 즉시 발행은 통과하지 못한다.
//  - 브라우저 안의 차단은 컨텍스트마다 무작위 토큰을 아는 호출만 1.5~3초 동안 풀린다 (페이지 스크립트는 토큰을 모른다).

const crypto = require('crypto');

const PUBLISH_SELECTOR = 'button[data-testid="seOnePublishBtn"]';
// 셀렉터가 바뀌어도 막히도록, 버튼 글자에 "발행"이 들어가면 모두 발행 버튼으로 취급한다
// (예약발행 포함). 임시저장 버튼("저장")은 해당하지 않는다.
const PUBLISH_TEXT = /발행/;

function guardSource({ selector, textPattern, token }) {
  /* eslint-disable no-undef */
  let allowUntil = 0; // guardedPublishClick이 토큰과 함께 호출할 때만 잠깐 열린다
  const isPublishTarget = (node) => {
    if (!node || typeof node.closest !== 'function') return false;
    const el = node.closest(`${selector}, button, [role="button"], a`);
    if (!el) return false;
    if (el.matches(selector)) return true;
    const label = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-testid') || ''}`;
    return new RegExp(textPattern).test(label) || /publish/i.test(el.getAttribute('data-testid') || '');
  };
  const block = (event) => {
    if (Date.now() < allowUntil) return;
    const target = event.composedPath ? event.composedPath()[0] : event.target;
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
    if (isPublishTarget(target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.__NAVER_PUBLISH_GUARD_BLOCKED__ = (window.__NAVER_PUBLISH_GUARD_BLOCKED__ || 0) + 1;
      console.warn('[publish-guard] 발행 버튼 입력을 차단했습니다.');
    }
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'keydown', 'submit']) {
    window.addEventListener(type, block, true);
  }
  window.__pgAllow = (t, ms) => {
    if (t === token) allowUntil = Date.now() + Math.max(0, Math.min(Number(ms) || 0, 3000));
  };
  window.__NAVER_PUBLISH_GUARD__ = 'installed';
  /* eslint-enable no-undef */
}

const TOKENS = new WeakMap();

async function installGuard(context) {
  const token = crypto.randomBytes(16).toString('hex');
  TOKENS.set(context, token);
  await context.addInitScript(guardSource, { selector: PUBLISH_SELECTOR, textPattern: PUBLISH_TEXT.source, token });
}

// frame 또는 page를 받는다. 가드가 없으면 예외.
// 설치 표시만 보지 않고, 숨긴 "발행" 버튼을 실제로 눌러 막히는지 확인한다
// (document.open() 등으로 리스너만 지워지고 표시는 남는 경우를 잡기 위해).
async function assertGuard(frameOrPage, label = 'frame') {
  let state;
  try {
    state = await frameOrPage.evaluate(() => {
      if (window.__NAVER_PUBLISH_GUARD__ !== 'installed') return 'missing';
      const probe = document.createElement('button');
      probe.textContent = '발행';
      probe.style.display = 'none';
      let fired = false;
      probe.addEventListener('click', () => { fired = true; });
      (document.body || document.documentElement).appendChild(probe);
      probe.click();
      probe.remove();
      return fired ? 'bypassed' : 'ok';
    });
  } catch (err) {
    throw new Error(`[publish-guard] 가드 설치 확인 실패 (${label}): ${err.message} — 즉시 중단합니다.`);
  }
  if (state !== 'ok') {
    throw new Error(`[publish-guard] 가드 설치 실패 (${label}, ${state}) — 즉시 중단합니다.`);
  }
}

// 스크립트가 클릭하는 모든 버튼은 이 함수를 거친다.
async function safeClick(locator, options = {}) {
  const info = await locator.evaluate((el) => ({
    text: (el.textContent || '').trim(),
    aria: el.getAttribute('aria-label') || '',
    testid: el.getAttribute('data-testid') || '',
  }));
  const label = `${info.text} ${info.aria} ${info.testid}`;
  if (PUBLISH_TEXT.test(label) || /publish/i.test(info.testid) || info.testid === 'seOnePublishBtn') {
    throw new Error(`[publish-guard] 발행 버튼 클릭 시도를 차단했습니다: "${label.trim()}"`);
  }
  await locator.click(options);
}

// 예약 확정 전 증거 검사. proof: { mode:'scheduled', expectedLocal:'YYYY-MM-DD HH:MM', actualLocal:'YYYY-MM-DD HH:MM' }
const MIN_LEAD_MINUTES = 10;
function parseLocal(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(s || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null;
}
function assertScheduleProof(proof, now = new Date()) {
  if (!proof || proof.mode !== 'scheduled') throw new Error('[publish-guard] 예약 모드가 확인되지 않아 확정을 막았습니다 (즉시 발행 금지).');
  const actual = parseLocal(proof.actualLocal);
  const expected = parseLocal(proof.expectedLocal);
  if (!actual || !expected) throw new Error('[publish-guard] 창에서 읽은 예약 시각을 해석하지 못해 확정을 막았습니다.');
  if (actual.getTime() !== expected.getTime()) {
    throw new Error(`[publish-guard] 예약 시각 불일치 (창 ${proof.actualLocal} ≠ 기대 ${proof.expectedLocal}) — 확정을 막았습니다.`);
  }
  if (actual.getTime() - now.getTime() < MIN_LEAD_MINUTES * 60000) {
    throw new Error(`[publish-guard] 예약 시각이 지금부터 ${MIN_LEAD_MINUTES}분 이내이거나 과거입니다 (${proof.actualLocal}) — 확정을 막았습니다.`);
  }
}

// 발행 계열 버튼을 누르는 유일한 통로. purpose: 'open'(발행 설정 창 열기) | 'confirm'(예약 확정).
async function guardedPublishClick(context, locator, { purpose, proof, now } = {}) {
  if (process.env.NAVER_SCHEDULE_ALLOWED !== '1') {
    throw new Error('[publish-guard] 예약 허용 모드(NAVER_SCHEDULE_ALLOWED=1)가 아니라서 발행 계열 클릭을 막았습니다.');
  }
  if (purpose === 'confirm') assertScheduleProof(proof, now);
  else if (purpose !== 'open') throw new Error(`[publish-guard] 알 수 없는 목적: ${purpose}`);
  const token = TOKENS.get(context);
  if (!token) throw new Error('[publish-guard] 가드 토큰이 없습니다 (installGuard 전) — 중단합니다.');
  const setAllow = (ms) => locator.evaluate((el, a) => el.ownerDocument.defaultView.__pgAllow(a.t, a.ms), { t: token, ms });
  await setAllow(2500);
  try {
    await locator.click({ timeout: 5000 });
  } finally {
    await setAllow(0).catch(() => {});
  }
}

module.exports = { PUBLISH_SELECTOR, PUBLISH_TEXT, MIN_LEAD_MINUTES, installGuard, assertGuard, safeClick, guardedPublishClick, assertScheduleProof, parseLocal };
