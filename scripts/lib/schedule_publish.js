// 임시저장 직후 같은 에디터에서 발행 설정 창을 열어 카테고리·주제·태그·예약 시각을 채우고,
// live 모드에서는 "예약 발행"까지 누른다 (2026-12-14 운영자 결정).
//
// 안전 장치 (scripts/lib/publish_guard.js와 함께):
//  - 발행 계열 버튼은 guardedPublishClick()으로만 누른다. 즉시 발행·시각 불일치·10분 이내·과거는 확정이 막힌다.
//  - 확정 직전에 창에서 읽은 값(예약 모드, 날짜·시·분)이 기대한 publish_at과 정확히 같아야 한다.
//  - dry-run/probe는 확정을 누르지 않는다.
// ⚠️ 발행 설정 창의 실제 구조는 로그인 화면에서 확인하지 못했다 → probe로 구조를 저장하고 dry-run으로 채워 본 뒤 live로 올린다.

const fs = require('fs');
const path = require('path');
const { DEBUG_DIR, ROOT } = require('./config');
const SEL = require('./selectors');
const { safeClick, guardedPublishClick, parseLocal } = require('./publish_guard');

const pad = (n) => String(n).padStart(2, '0');
const toLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function firstVisible(scope, candidates, timeout = 1500) {
  for (const c of candidates) {
    const loc = scope.locator(c).first();
    try {
      await loc.waitFor({ state: 'visible', timeout });
      return loc;
    } catch { /* 다음 후보 */ }
  }
  return null;
}

async function dumpPanel(page, panel, label) {
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const base = path.join(DEBUG_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`);
    await page.screenshot({ path: `${base}.png`, fullPage: true });
    fs.writeFileSync(`${base}.html`, await panel.evaluate((el) => el.outerHTML));
    return path.relative(ROOT, base);
  } catch {
    return null;
  }
}

// 창에서 현재 값을 읽는다. 읽지 못하면 null → live는 확정하지 않는다.
async function readPanelState(panel) {
  const raw = await panel.evaluate((root) => {
    const labelOf = (r) => ((r.labels && r.labels[0] && r.labels[0].innerText) || (r.closest('label') || r.parentElement || {}).innerText || '').trim();
    return {
      checked: [...root.querySelectorAll('input[type=radio]')].filter((r) => r.checked).map(labelOf),
      selects: [...root.querySelectorAll('select')].map((s) => ({ n: s.options.length, label: s.selectedOptions[0] ? s.selectedOptions[0].textContent.trim() : '' })),
      inputs: [...root.querySelectorAll('input')].map((i) => i.value || ''),
      text: (root.innerText || '').slice(0, 4000),
    };
  });
  let mode = 'unknown';
  if (raw.checked.some((l) => l.includes(SEL.publish.scheduledLabel))) mode = 'scheduled';
  else if (raw.checked.some((l) => l.includes(SEL.publish.nowLabel))) mode = 'now';
  const dateInput = raw.inputs.map((v) => /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(v)).find(Boolean);
  const hour = raw.selects.find((s) => s.n === 24 && /^\d{1,2}/.test(s.label));
  const minute = raw.selects.find((s) => [6, 12, 60].includes(s.n) && /^\d{1,2}/.test(s.label));
  let actualLocal = null;
  if (dateInput && hour && minute) {
    actualLocal = `${dateInput[1]}-${pad(dateInput[2])}-${pad(dateInput[3])} ${pad(parseInt(hour.label, 10))}:${pad(parseInt(minute.label, 10))}`;
  }
  return { mode, actualLocal, text: raw.text };
}

async function clickText(scope, text, { last = false } = {}) {
  const all = scope.getByText(text, { exact: true });
  const n = await all.count();
  for (let i = last ? n - 1 : 0; last ? i >= 0 : i < n; i += last ? -1 : 1) {
    const el = all.nth(i);
    if (await el.isVisible().catch(() => false)) {
      await safeClick(el.locator('xpath=ancestor-or-self::*[self::button or self::label or self::li or self::a or @role][1]').first());
      return true;
    }
  }
  return false;
}

async function openSection(panel, labelText) {
  // "카테고리"·"주제" 라벨이 있는 줄 안의 첫 버튼을 눌러 목록을 연다.
  const row = panel.getByText(labelText, { exact: true }).first().locator('xpath=ancestor::*[.//button][1]');
  const btn = row.locator('button').first();
  if (!(await btn.isVisible().catch(() => false))) return false;
  await safeClick(btn);
  return true;
}

async function setCategoryOrTopic(panel, labelText, value) {
  if (!value) return { ok: false, note: `${labelText} 값 없음` };
  if (!(await openSection(panel, labelText))) return { ok: false, note: `${labelText} 선택 버튼을 못 찾음` };
  await panel.page().waitForTimeout(400);
  const ok = await clickText(panel, value, { last: true });
  await panel.page().waitForTimeout(300);
  return ok ? { ok: true } : { ok: false, note: `${labelText} 목록에서 "${value}"를 못 찾음` };
}

async function setTags(panel, tags) {
  const input = panel.locator(`input[placeholder*="${SEL.publish.tagPlaceholder}"]`).first();
  if (!(await input.isVisible().catch(() => false))) return { ok: false, note: '태그 입력칸을 못 찾음' };
  for (const tag of (tags || []).slice(0, 10)) {
    await input.fill(String(tag).replace(/^#/, ''));
    await input.press('Enter');
  }
  return { ok: true };
}

async function setSchedule(panel, publishAt) {
  const target = parseLocal(publishAt);
  if (!target) return { ok: false, note: `publish_at 형식 오류: ${publishAt}` };
  if (!(await clickText(panel, SEL.publish.scheduledLabel))) return { ok: false, note: '"예약" 선택을 못 찾음' };
  await panel.page().waitForTimeout(500);
  const selects = panel.locator('select');
  const count = await selects.count();
  let hourSel = null;
  let minSel = null;
  for (let i = 0; i < count; i += 1) {
    const n = await selects.nth(i).locator('option').count();
    if (n === 24) hourSel = selects.nth(i);
    else if ([6, 12, 60].includes(n)) minSel = selects.nth(i);
  }
  if (!hourSel || !minSel) return { ok: false, note: '시·분 선택칸을 못 찾음' };
  await hourSel.selectOption({ label: pad(target.getHours()) }).catch(() => hourSel.selectOption(String(target.getHours())));
  await minSel.selectOption({ label: pad(target.getMinutes()) }).catch(() => minSel.selectOption(pad(target.getMinutes())));
  // 날짜: 날짜 입력칸을 눌러 달력에서 일(日)을 고른다 (이미 같은 날이면 건너뜀).
  const state = await readPanelState(panel);
  if (state.actualLocal && state.actualLocal.slice(0, 10) !== publishAt.slice(0, 10)) {
    const dateInput = panel.locator('input').filter({ hasNot: panel.locator('input[type=radio]') }).first();
    const dateBox = panel.locator('input[value*="."]').first();
    const opener = (await dateBox.isVisible().catch(() => false)) ? dateBox : dateInput;
    await safeClick(opener);
    await panel.page().waitForTimeout(400);
    for (let hop = 0; hop < 3; hop += 1) {
      const day = panel.page().locator(`[class*="datepicker"] >> text="${target.getDate()}"`).first();
      if (await day.isVisible().catch(() => false)) {
        await safeClick(day);
        break;
      }
      const next = panel.page().locator('[aria-label*="다음"], [class*="next"]').first();
      if (!(await next.isVisible().catch(() => false))) break;
      await safeClick(next);
    }
  }
  return { ok: true };
}

// mode: 'probe' | 'dry-run' | 'live'
async function schedulePublish({ context, page, frame, draft, mode, log = console.log }) {
  const report = { mode, warnings: [], proof: null, confirmed: false };
  const prev = process.env.NAVER_SCHEDULE_ALLOWED;
  process.env.NAVER_SCHEDULE_ALLOWED = '1';
  try {
    const openBtn = await firstVisible(frame, SEL.publish.openButton, 5000) || await firstVisible(page, SEL.publish.openButton, 3000);
    if (!openBtn) throw new Error('발행 버튼(발행 설정 창 열기)을 못 찾았습니다 — selectors.js publish.openButton 확인');
    await guardedPublishClick(context, openBtn, { purpose: 'open' });
    await page.waitForTimeout(1500);
    const found = (await firstVisible(frame, SEL.publish.panel, 3000)) || (await firstVisible(page, SEL.publish.panel, 1500));
    const panel = found || frame.locator('body');
    if (!found) report.warnings.push('발행 설정 창 컨테이너를 못 찾아 에디터 전체에서 글자로 찾았습니다.');

    if (mode === 'probe') {
      report.dump = await dumpPanel(page, panel, 'publish-panel');
      log(`  · 발행 설정 창 구조 저장: ${report.dump}.png / .html (확정은 누르지 않음)`);
      await page.keyboard.press('Escape');
      return report;
    }

    const category = draft.category;
    const topic = draft.naver_topic || (require('./config').loadConfig().naverTopics || {})[draft.category];
    const steps = [
      ['카테고리', () => setCategoryOrTopic(panel, SEL.publish.categoryLabel, category)],
      ['주제', () => setCategoryOrTopic(panel, SEL.publish.topicLabel, topic)],
      ['태그', () => setTags(panel, draft.tags)],
      ['예약 시각', () => setSchedule(panel, draft.publish_at)],
    ];
    for (const [name, fn] of steps) {
      try {
        const r = await fn();
        if (!r.ok) report.warnings.push(`${name}: ${r.note}`);
      } catch (e) {
        report.warnings.push(`${name}: ${e.message.split('\n')[0]}`);
      }
    }

    const state = await readPanelState(panel);
    report.proof = { mode: state.mode, expectedLocal: draft.publish_at, actualLocal: state.actualLocal };
    report.dump = await dumpPanel(page, panel, mode === 'live' ? 'publish-panel-before-confirm' : 'publish-panel-dry-run');
    log(`  · 창에서 읽은 값: 모드=${state.mode} · 예약=${state.actualLocal || '읽지 못함'} (기대 ${draft.publish_at})`);
    for (const w of report.warnings) log(`  ⚠ ${w}`);

    if (mode !== 'live') {
      log('  · dry-run: 예약 확정은 누르지 않았습니다.');
      await page.keyboard.press('Escape');
      return report;
    }

    // live: 확정 버튼은 창 안의 마지막 "발행"/"예약발행" 글자 버튼
    const buttons = panel.locator('button');
    const n = await buttons.count();
    let confirm = null;
    for (let i = n - 1; i >= 0; i -= 1) {
      const b = buttons.nth(i);
      const text = ((await b.innerText().catch(() => '')) || '').trim();
      if (SEL.publish.confirmText.test(text) && (await b.isVisible().catch(() => false))) { confirm = b; break; }
    }
    if (!confirm) throw new Error('예약 확정 버튼을 못 찾았습니다 — selectors.js publish.confirmText 확인');
    await guardedPublishClick(context, confirm, { purpose: 'confirm', proof: { ...report.proof, mode: report.proof.mode } });
    report.confirmed = true;
    // 확정 뒤: 창이 닫히거나 주소가 에디터에서 벗어나는 걸 기다린다 (확인 실패는 경고 — 블로그 '예약 글' 목록에서 직접 확인)
    await Promise.race([
      page.waitForURL((u) => !/Redirect=Write|postwrite/i.test(u.toString()), { timeout: 20000 }).catch(() => {}),
      panel.waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {}),
    ]);
    report.afterUrl = page.url();
    return report;
  } finally {
    if (prev === undefined) delete process.env.NAVER_SCHEDULE_ALLOWED;
    else process.env.NAVER_SCHEDULE_ALLOWED = prev;
  }
}

module.exports = { schedulePublish, readPanelState, toLocal };
