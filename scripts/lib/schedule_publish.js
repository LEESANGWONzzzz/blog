// 임시저장 직후 같은 에디터에서 발행 설정 창을 열어 카테고리·주제·태그·예약 시각을 채우고,
// live 모드에서는 "예약 발행"까지 누른다 (2026-12-14 운영자 결정).
//
// 안전 장치 (scripts/lib/publish_guard.js와 함께):
//  - 발행 계열 버튼은 guardedPublishClick()으로만 누른다. 즉시 발행·시각 불일치·10분 이내·과거는 확정이 막힌다.
//  - 확정 직전에 창에서 읽은 값(예약 모드, 날짜·시·분)이 기대한 publish_at과 정확히 같아야 한다.
//  - dry-run/probe는 확정을 누르지 않는다.
// 발행 설정 창 구조는 2026-12-14 실측(debug/…-publish-panel.html)으로 맞췄다: 카테고리(선택 상자 버튼)·주제(<a>)·
// 태그(#tag-input, 본문 해시태그가 칩으로 이미 들어 있음)·발행 시간 라디오(현재/예약)·확정 버튼(.layer_btn_area).
// ⚠️ "예약"을 고른 뒤의 날짜·시·분 요소는 미실측이다 → probe가 예약을 골라 두 번째 덤프를 저장하니, 그 파일로 selectors.js schedule.*를 확인한 뒤 dry-run → live로 올린다.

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

async function dumpPanel(page, panel, label, withPopups = false) {
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const base = path.join(DEBUG_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`);
    await page.screenshot({ path: `${base}.png`, fullPage: true });
    let html = await panel.evaluate((el) => el.outerHTML);
    if (withPopups === 'body') {
      // 목록(카테고리·주제)이 창 밖에 뜰 수 있어 페이지 전체를 저장한다 (script·style 제외).
      html = await panel.evaluate((el) => { const c = el.ownerDocument.body.cloneNode(true); c.querySelectorAll('script,style,svg').forEach((e) => e.remove()); return c.outerHTML; });
    } else if (withPopups) {
      // 달력·목록처럼 창 밖(body)에 뜰 수 있는 팝업도 함께 저장한다.
      const extra = await page.evaluate(() => [...document.querySelectorAll('[class*="calendar"], [class*="datepicker"], [class*="picker"]')].map((e) => e.outerHTML).join('\n'));
      html += `\n<!-- popups outside panel -->\n${extra}`;
    }
    fs.writeFileSync(`${base}.html`, html);
    return path.relative(ROOT, base);
  } catch {
    return null;
  }
}

// 창에서 현재 값을 읽는다. 읽지 못하면 null → live는 확정하지 않는다.
async function readPanelState(panel) {
  const raw = await panel.evaluate((root, sel) => {
    const labelOf = (r) => ((r.labels && r.labels[0] && r.labels[0].innerText) || (r.closest('label') || r.parentElement || {}).innerText || '').trim();
    return {
      checked: [...root.querySelectorAll('input[type=radio]')].filter((r) => r.checked).map(labelOf),
      timeValue: ((root.querySelector('input[name="radio_time"]:checked') || {}).value) || '',
      selects: [...root.querySelectorAll('select')].map((s) => ({ n: s.options.length, label: s.selectedOptions[0] ? s.selectedOptions[0].textContent.trim() : '' })),
      inputs: [...root.querySelectorAll('input')].map((i) => i.value || ''),
      hourValue: ((root.querySelector(sel.hourSelect) || {}).value) || '',
      minuteValue: ((root.querySelector(sel.minuteSelect) || {}).value) || '',
      dateValue: ((root.querySelector(sel.dateInput) || {}).value) || '',
      text: (root.innerText || '').slice(0, 4000),
    };
  }, SEL.publish.schedule);
  // 실측: input[name=radio_time] 값이 now | pre. 값을 못 읽으면 글자 라벨(현재/예약)로 판단한다.
  let mode = 'unknown';
  if (raw.timeValue === 'pre') mode = 'scheduled';
  else if (raw.timeValue === 'now') mode = 'now';
  else if (raw.checked.some((l) => l.includes(SEL.publish.scheduledLabel))) mode = 'scheduled';
  else if (raw.checked.some((l) => l.includes(SEL.publish.nowLabel))) mode = 'now';
  // 실측 셀렉터로 날짜("2026. 12. 14")·시·분 값을 읽는다. 하나라도 못 읽으면 null → live는 확정하지 않는다.
  const dm = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(raw.dateValue);
  let actualLocal = null;
  if (dm && /^\d{1,2}$/.test(raw.hourValue) && /^\d{1,2}$/.test(raw.minuteValue)) {
    actualLocal = `${dm[1]}-${pad(dm[2])}-${pad(dm[3])} ${pad(raw.hourValue)}:${pad(raw.minuteValue)}`;
  }
  return { mode, actualLocal, text: raw.text };
}

async function clickText(scope, text, { last = false } = {}) {
  const all = scope.getByText(text, { exact: true });
  const n = await all.count();
  for (let i = last ? n - 1 : 0; last ? i >= 0 : i < n; i += last ? -1 : 1) {
    const el = all.nth(i);
    if (await el.isVisible().catch(() => false)) {
      await safeClick(el.locator('xpath=ancestor-or-self::*[self::button or self::label or self::li or self::a or @role][1]').first(), { timeout: 5000 });
      return true;
    }
  }
  return false;
}

// kind: 'category' | 'topic'. 2026-12-14 실측: 둘 다 라디오 목록이다.
//  카테고리: 버튼을 누르면 목록이 열리고, 항목(label[for="번호_이름"])을 누르면 값이 바뀐다.
//  주제: 링크를 누르면 "주제 설정" 팝업이 뜨고, 항목(label[for="이름_번호"])을 고른 뒤 "확인"을 눌러야 반영된다.
// 고른 뒤 창에 표시된 현재 값을 다시 읽어 맞는지 확인한다 (틀리면 경고).
async function setCategoryOrTopic(panel, kind, value) {
  const label = kind === 'category' ? '카테고리' : '주제';
  const cfg = SEL.publish[kind];
  if (!value) return { ok: false, note: `${label} 값 없음` };
  const trigger = panel.locator(cfg.trigger).first();
  if (!(await trigger.isVisible().catch(() => false))) return { ok: false, note: `${label} 선택 요소를 못 찾음 (${cfg.trigger})` };
  const norm = (t) => String(t || '').replace(/\u00a0/g, ' ').replace(/하위 카테고리/g, '').trim();
  const readCurrent = async () => norm(await panel.locator(cfg.current).first().innerText().catch(() => ''));
  if ((await readCurrent()) === norm(value)) return { ok: true };
  await safeClick(trigger);
  await panel.page().waitForTimeout(400);
  // 항목 라디오의 id가 "번호_이름"(카테고리) / "이름_번호"(주제)라서 이름으로 label을 찾는다. 글자는 nbsp를 공백으로 보고 비교한다.
  const target = norm(value);
  const handle = await panel.evaluateHandle((root, { kind, target }) => {
    const norm = (t) => String(t || '').replace(/\u00a0/g, ' ').replace(/하위 카테고리/g, '').trim();
    const doc = root.ownerDocument;
    const labels = [...doc.querySelectorAll(`label.radio_label__zTXH0, label[class*="radio_label__"]`)];
    return labels.find((l) => norm(l.textContent) === target && (kind === 'category' ? /^\d+_/.test(l.htmlFor) : /_\d+$/.test(l.htmlFor))) || null;
  }, { kind, target });
  const el = handle.asElement();
  if (!el) return { ok: false, note: `${label} 목록에서 "${value}"를 못 찾음 (실제 이름과 다르면 data/config.json categoryMap에 추가)` };
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await el.click({ timeout: 5000 });
  if (kind === 'topic') {
    const ok = panel.locator(cfg.ok).first();
    if (!(await ok.isVisible().catch(() => false))) return { ok: false, note: `주제 팝업의 확인 버튼을 못 찾음 (${cfg.ok})` };
    await ok.click({ timeout: 5000 });
  }
  await panel.page().waitForTimeout(400);
  const now = await readCurrent();
  return now === target ? { ok: true } : { ok: false, note: `${label}를 "${value}"로 골랐지만 창에는 "${now}"로 보임` };
}

async function setTags(panel, tags) {
  const input = panel.locator(SEL.publish.tagInput).first();
  if (!(await input.isVisible().catch(() => false))) return { ok: false, note: `태그 입력칸을 못 찾음 (${SEL.publish.tagInput})` };
  // 본문 끝 해시태그가 이미 칩으로 들어와 있다 → 없는 것만 추가한다 (중복 방지).
  const have = new Set(await panel.locator(SEL.publish.tagChip).evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || '').replace(/^#/, ''))));
  for (const raw of (tags || []).slice(0, 10)) {
    const tag = String(raw).replace(/^#/, '');
    if (!tag || have.has(tag)) continue;
    await input.fill(tag);
    await input.press('Enter');
    have.add(tag);
  }
  return { ok: true };
}

// 발행 시간 "예약" 라디오를 고른다 (라벨 for=radio_time2 클릭). 고른 뒤 실제로 체크됐는지 확인한다.
async function selectScheduledMode(panel) {
  const { label, input } = SEL.publish.scheduled;
  const lab = panel.locator(label).first();
  if (await lab.isVisible().catch(() => false)) await safeClick(lab);
  else if (!(await clickText(panel, SEL.publish.scheduledLabel))) return false;
  await panel.page().waitForTimeout(500);
  return panel.locator(input).first().isChecked().catch(() => false);
}

// 달력(jQuery UI datepicker)에서 target 날짜를 고른다. 열린 달력의 연·월을 읽어 이전달/다음달 버튼으로 이동한 뒤 일(日) 버튼을 누른다.
// 지난 날짜(비활성)는 누를 수 없으므로 실패로 돌려준다.
async function pickDate(panel, target) {
  const dp = SEL.publish.datepicker;
  const opener = panel.locator(SEL.publish.schedule.dateInput).first();
  if (!(await opener.isVisible().catch(() => false))) return { ok: false, note: '날짜 입력칸을 못 찾음 (selectors.js publish.schedule.dateInput)' };
  await safeClick(opener);
  const cal = panel.locator(dp.root).first();
  if (!(await cal.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false))) return { ok: false, note: '달력이 열리지 않음' };
  const shown = async () => {
    const y = parseInt(await cal.locator(dp.year).first().innerText(), 10);
    const m = parseInt(await cal.locator(dp.month).first().innerText(), 10);
    return Number.isFinite(y) && Number.isFinite(m) ? y * 12 + (m - 1) : null;
  };
  const want = target.getFullYear() * 12 + target.getMonth();
  for (let hop = 0; hop < 24; hop += 1) {
    const cur = await shown();
    if (cur === null) return { ok: false, note: '달력의 연·월을 읽지 못함' };
    if (cur === want) break;
    const btn = cal.locator(cur < want ? dp.next : dp.prev).first();
    if (await btn.evaluate((el) => el.classList.contains('ui-state-disabled') || el.disabled).catch(() => true)) {
      return { ok: false, note: `달력에서 ${target.getFullYear()}년 ${target.getMonth() + 1}월로 더 이동할 수 없음 (지난 달이거나 범위 밖)` };
    }
    await safeClick(btn);
    await panel.page().waitForTimeout(150);
  }
  if ((await shown()) !== want) return { ok: false, note: '달력을 목표 월로 옮기지 못함' };
  const day = cal.locator(dp.day).filter({ hasText: new RegExp(`^${target.getDate()}$`) }).first();
  if (!(await day.count())) return { ok: false, note: `달력에서 ${target.getDate()}일은 선택할 수 없음 (지난 날짜이거나 없는 날)` };
  await safeClick(day);
  await panel.page().waitForTimeout(300);
  return { ok: true };
}

async function setSchedule(panel, publishAt) {
  const target = parseLocal(publishAt);
  if (!target) return { ok: false, note: `publish_at 형식 오류: ${publishAt}` };
  if (!(await selectScheduledMode(panel))) return { ok: false, note: '"예약" 라디오를 못 고름' };
  // 날짜를 먼저 고른다: 날짜를 바꾸면 시·분이 다시 계산될 수 있어(실측: 21:30 → 22:10) 시·분은 맨 마지막에 맞춘다.
  const before = await readPanelState(panel);
  if (!before.actualLocal || before.actualLocal.slice(0, 10) !== publishAt.slice(0, 10)) {
    const r = await pickDate(panel, target);
    if (!r.ok) return r;
  }
  const hourSel = panel.locator(SEL.publish.schedule.hourSelect).first();
  const minSel = panel.locator(SEL.publish.schedule.minuteSelect).first();
  if (!(await hourSel.count()) || !(await minSel.count())) return { ok: false, note: '시·분 선택칸을 못 찾음 (selectors.js publish.schedule)' };
  const mm = pad(target.getMinutes());
  const minuteValues = await minSel.locator('option').evaluateAll((os) => os.map((o) => o.value));
  if (!minuteValues.includes(mm)) return { ok: false, note: `분 선택칸은 ${minuteValues.join('·')}분만 있어 ${mm}분을 고를 수 없음` };
  await hourSel.selectOption(pad(target.getHours()));
  await minSel.selectOption(mm);
  return { ok: true };
}

// live 확정 전 엄격 확인: 창에서 다시 읽은 카테고리·주제·태그가 초안과 하나라도 다르면 불일치 목록을 돌려준다.
const normText = (t) => String(t || '').replace(/\u00a0/g, ' ').replace(/하위 카테고리/g, '').replace(/\s+/g, ' ').trim();
async function verifyPanelMeta(panel, { category, topic, tags }) {
  const read = async (sel) => normText(await panel.locator(sel).first().innerText().catch(() => ''));
  const actual = {
    category: await read(SEL.publish.category.current),
    topic: await read(SEL.publish.topic.current),
    tags: (await panel.locator(SEL.publish.tagChip).evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') || '').replace(/^#/, '').trim()))),
  };
  const bad = [];
  if (!category || actual.category !== normText(category)) bad.push(`카테고리: 기대 "${category || '(없음)'}" · 창 "${actual.category || '읽지 못함'}"`);
  if (!topic || actual.topic !== normText(topic)) bad.push(`주제: 기대 "${topic || '(없음)'}" · 창 "${actual.topic || '읽지 못함'}"`);
  const want = (tags || []).slice(0, 10).map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean);
  const missing = want.filter((t) => !actual.tags.includes(t));
  if (!want.length) bad.push('태그: 초안에 태그 없음');
  else if (missing.length) bad.push(`태그: 창에 없는 태그 ${missing.join(', ')}`);
  return bad;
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
      // 카테고리·주제 목록을 연 상태를 저장한다 (항목 이름·DOM을 보고 selectors.js를 고치기 위함. 항목은 고르지 않고 다시 닫는다).
      for (const kind of ['category', 'topic']) {
        try {
          const trg = panel.locator(SEL.publish[kind].trigger).first();
          await safeClick(trg, { timeout: 5000 });
          await page.waitForTimeout(600);
          report[`dump_${kind}`] = await dumpPanel(page, panel, `publish-panel-${kind}-open`, 'body');
          log(`  · ${kind} 목록 열린 구조 저장: ${report[`dump_${kind}`]}.png / .html`);
          await safeClick(trg, { timeout: 5000 }); // 같은 버튼을 다시 눌러 닫는다
          await page.waitForTimeout(300);
        } catch (e) {
          report.warnings.push(`probe: ${kind} 목록 덤프 실패 — ${e.message.split('\n')[0]}`);
        }
      }
      // "예약"을 골라야 날짜·시·분 요소가 나타난다 → 고른 상태를 한 번 더 저장한다 (라디오만 바꾸고 확정은 안 누름).
      if (await selectScheduledMode(panel).catch(() => false)) {
        report.dumpScheduled = await dumpPanel(page, panel, 'publish-panel-scheduled');
        log(`  · 예약 선택 후 구조 저장: ${report.dumpScheduled}.png / .html`);
        // 날짜 칸은 readonly라 달력으로만 바꾼다 → 달력을 열어 구조를 저장한다 (날짜는 고르지 않음).
        const dateBtn = panel.locator(SEL.publish.schedule.dateInput).first();
        if (await dateBtn.isVisible().catch(() => false)) {
          await safeClick(dateBtn);
          await page.waitForTimeout(500);
          report.dumpDatepicker = await dumpPanel(page, panel, 'publish-panel-datepicker', true);
          log(`  · 달력 열린 구조 저장: ${report.dumpDatepicker}.png / .html`);
        }
      } else {
        report.warnings.push('probe: "예약" 라디오를 못 골라 예약 상태 구조는 저장하지 못함');
      }
      await page.keyboard.press('Escape');
      return report;
    }

    const cfgAll = require('./config').loadConfig();
    const category = (cfgAll.categoryMap || {})[draft.category] || draft.category;
    const topic = draft.naver_topic || (cfgAll.naverTopics || {})[draft.category];
    const steps = [
      ['카테고리', () => setCategoryOrTopic(panel, 'category', category)],
      ['주제', () => setCategoryOrTopic(panel, 'topic', topic)],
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

    // live: 카테고리·주제·태그를 창에서 다시 읽어 초안과 하나라도 다르면 확정하지 않는다 (시각은 가드가 따로 검사).
    const metaBad = await verifyPanelMeta(panel, { category, topic, tags: draft.tags });
    if (metaBad.length) {
      await page.keyboard.press('Escape');
      throw new Error(`예약 확정 안 함 — 창 값이 초안과 다름: ${metaBad.join(' / ')}`);
    }
    log('  · 카테고리·주제·태그 엄격 확인 통과');

    // live: 확정 버튼은 창 아래쪽 .layer_btn_area 안의 버튼이다. 상단 열기 버튼과 testid가 같아서 반드시 창 범위 안에서만 찾는다.
    let confirm = found ? await firstVisible(panel, SEL.publish.confirmButton, 1500) : null;
    if (!confirm && found) {
      // 대체: 창 안에서 마지막으로 보이는 "발행"/"예약발행" 글자 버튼
      const buttons = panel.locator('button');
      const n = await buttons.count();
      for (let i = n - 1; i >= 0; i -= 1) {
        const b = buttons.nth(i);
        const text = ((await b.innerText().catch(() => '')) || '').trim();
        if (SEL.publish.confirmText.test(text) && (await b.isVisible().catch(() => false))) { confirm = b; break; }
      }
    }
    if (!confirm) throw new Error('예약 확정 버튼을 못 찾았습니다 — selectors.js publish.confirmButton 확인');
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
