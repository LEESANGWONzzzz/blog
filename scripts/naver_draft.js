#!/usr/bin/env node
// 초안 JSON을 네이버 블로그 에디터에 입력하고 "임시저장"까지만 한다. 발행은 하지 않는다.
//
// 사용:
//   node scripts/naver_draft.js drafts/<글폴더>/draft.json            # 임시저장
//   node scripts/naver_draft.js drafts/<글폴더>/draft.json --dry-run  # 검사·입력 계획만 출력
//   node scripts/naver_draft.js drafts/<글폴더>/draft.json --resave   # 이미 저장한 초안을 한 번 더 저장 (중복 초안 생김)
//   node scripts/naver_draft.js drafts/<글폴더>/draft.json --keep-open # 끝난 뒤 Enter 칠 때까지 창 유지
//
// 단계별 진행 상황은 같은 폴더의 status.json에 남는다 (draft_status.js가 읽음).
// 어떤 실패도 초안 재작성 사유가 아니다 — 실패한 단계(대개 selectors.js)만 고쳐 다시 돌린다.

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { chromium } = require('playwright');
const { ROOT, PROFILE_DIR, DEBUG_DIR, loadConfig, resolveFromRoot } = require('./lib/config');
const { installGuard, assertGuard, safeClick } = require('./lib/publish_guard');
const { schedulePublish } = require('./lib/schedule_publish');
const { lintDraft, printReport } = require('./lint_draft');
const SEL = require('./lib/selectors');
const { sessionStatus } = require('./lib/session');
const { localDate, countSavesOn, countScheduledOn, readAllStatus, saveLimitFor } = require('./lib/schedule');

const STEPS = ['lint', 'open_editor', 'title', 'body', 'save', 'verify'];

// ---------- status.json ----------
function statusPath(draftFile) {
  return path.join(path.dirname(draftFile), 'status.json');
}
function readStatus(draftFile) {
  const p = statusPath(draftFile);
  if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  return { steps: {}, saved: false };
}
function writeStatus(draftFile, status) {
  status.updatedAt = new Date().toISOString();
  fs.writeFileSync(statusPath(draftFile), `${JSON.stringify(status, null, 2)}\n`);
}
function mark(draftFile, status, step, ok, detail) {
  status.steps[step] = { ok, at: new Date().toISOString(), ...(detail ? { detail } : {}) };
  if (!ok) status.lastError = { step, detail };
  writeStatus(draftFile, status);
}

// ---------- 텍스트 정규화·대조 ----------
function normalizeLine(line) {
  return line.trim();
}
function normalizeBlockText(content) {
  return content.split('\n').map(normalizeLine).join('\n');
}
function squash(s) {
  return s.replace(/[\s​‌‍﻿]/g, '');
}
// 기대 조각들이 실제 텍스트 안에 순서대로 들어 있는지 확인한다.
function compareInOrder(expectedPieces, actualText) {
  const actual = squash(actualText);
  const missing = [];
  let pos = 0;
  for (const piece of expectedPieces) {
    const p = squash(piece);
    if (!p) continue;
    const idx = actual.indexOf(p, pos);
    if (idx === -1) missing.push(piece);
    else pos = idx + p.length;
  }
  return missing;
}
// 글 맨 끝에 붙이는 태그 문단 ("#태그1 #태그2 …"). 해시태그는 띄어쓰기를 못 쓰므로 공백을 지운다.
// data/config.json의 "tagsInBody": false 이면 붙이지 않는다.
function tagLine(tags) {
  const list = (tags || []).map((t) => String(t).replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean);
  return list.length ? list.map((t) => `#${t}`).join(' ') : '';
}
function editorBlocks(draft, { tagsInBody = true } = {}) {
  const line = tagsInBody && !draft.test ? tagLine(draft.tags) : '';
  return line ? [...draft.blocks, { type: 'text', content: line }] : draft.blocks;
}

function expectedPieces(draft, blocks = draft.blocks) {
  const pieces = [];
  for (const b of blocks) {
    if (b.type === 'text' || b.type === 'subtitle') pieces.push(normalizeBlockText(b.content));
    if (b.type === 'image' && b.caption) pieces.push(b.caption.trim());
  }
  return pieces;
}

// ---------- 에디터 조작 ----------
async function first(scope, candidates, { timeout = 15000, state = 'visible' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const sel of candidates) {
      const loc = scope.locator(sel).first();
      if ((await loc.count()) > 0 && (state !== 'visible' || (await loc.isVisible()))) return loc;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`요소를 찾지 못했습니다 (selectors.js 실측 필요): ${candidates.join(' | ')}`);
}

async function tryFirst(scope, candidates, timeout = 1500) {
  try {
    return await first(scope, candidates, { timeout });
  } catch {
    return null;
  }
}

// "작성 중인 글이 있습니다" 팝업과 도움말 패널이 보이면 취소/닫기
async function dismissPopups(frame, waitMs = 0) {
  const popup = frame.getByText(SEL.draftPopupText);
  // 에디터를 막 연 직후에는 팝업이 늦게 뜬다 (2026-11-16 제목 클릭이 팝업에 막힘) — 잠깐 기다려 본다
  if (waitMs > 0) await popup.first().waitFor({ state: 'visible', timeout: waitMs }).catch(() => {});
  if ((await popup.count()) > 0 && (await popup.first().isVisible())) {
    const cancel = await tryFirst(frame, SEL.draftPopupCancel);
    if (cancel) {
      await safeClick(cancel);
      console.log('  · "작성 중인 글이 있습니다" 팝업 → 취소');
    }
  }
  const help = await tryFirst(frame, SEL.helpClose, 500);
  if (help) await safeClick(help);
}

async function getEditorFrame(page) {
  for (const sel of SEL.editorFrame) {
    const handle = await page.$(sel);
    if (handle) {
      const frame = await handle.contentFrame();
      if (frame) return frame;
    }
  }
  return page.mainFrame();
}

async function countIn(frame, candidates) {
  let max = 0;
  for (const sel of candidates) max = Math.max(max, await frame.locator(sel).count());
  return max;
}

// 커서가 어디 있는지: 본문 문단(se-text)인지, 맨 마지막 컴포넌트인지, 인용구(출처 칸 포함) 안인지.
// 에디터 입력은 숨은 iframe으로 들어가 window.getSelection()이 갱신되지 않으므로,
// 에디터가 커서 위치 섹션에 붙이는 포커스 클래스로 판정한다. 포커스가 0개거나 2개 이상이면 found:false.
async function cursorPosition(frame) {
  return frame.evaluate(({ titleSel, focusedSel, citeSel }) => {
    const focused = [...document.querySelectorAll(focusedSel)].filter((el) => !el.closest(titleSel));
    if (focused.length !== 1) return { found: false, focusedCount: focused.length };
    const el = focused[0];
    const comp = el.closest('.se-component');
    if (!comp) return { found: false, focusedCount: 1 };
    const comps = [...document.querySelectorAll('.se-component')].filter((c) => !c.matches(titleSel));
    return {
      found: true,
      inText: comp.classList.contains('se-text'),
      isLast: comp === comps[comps.length - 1],
      inQuote: !!el.closest('.se-quotation'),
      inCite: !!el.closest(citeSel),
    };
  }, { titleSel: SEL.titleComponent, focusedSel: SEL.focusedSection, citeSel: SEL.quoteCite });
}

const cursorReady = (pos) => pos.found && pos.inText && pos.isLast && !pos.inQuote && !pos.inCite;

// 포커스 클래스는 클릭 직후 조금 늦게 바뀔 수 있어 잠깐 기다리며 확인한다.
async function waitCursorReady(frame, timeout = 1500) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (cursorReady(await cursorPosition(frame))) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
}

// 컴포넌트(인용구·구분선·사진) 삽입 뒤 커서를 그 아래 새 본문 문단으로 옮긴다.
// 옮기지 못하면 예외 — 엉뚱한 칸(인용구 출처 등)에 글을 넣지 않는다.
async function moveCursorBelowLastComponent(page, frame) {
  const tried = [];
  const lastComp = () => frame.locator(`.se-component:not(${SEL.titleComponent})`).last();
  const lastIsText = () => lastComp().evaluate((el, textSel) => el.matches(textSel), SEL.componentTypes.text).catch(() => false);

  // 인용구를 넣으면 에디터가 바로 아래에 빈 본문 컴포넌트를 자동으로 만든다 — 생길 때까지 잠깐 기다린다.
  const deadline = Date.now() + 2000;
  while (!(await lastIsText()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150));

  // 이미 제자리(마지막 본문 문단)면 클릭하지 않는다. 사진을 넣으면 에디터가 그 아래 빈 문단에 커서를 둔다.
  if (await waitCursorReady(frame, 1000)) return;

  // 빈 문단이 가운데 정렬이면 정중앙에 깜빡이는 커서 그림(svg.se-caret)이 있어 클릭을 가로챈다
  // (debug/2026-10-11T15-28-02 실측). 정중앙 대신 문단 왼쪽 끝을 누른다.
  // 클릭이 막히면 30초씩 기다리지 않고 다음 방법으로 넘어간다.
  const clickLastParagraph = async () => {
    await lastComp().locator('.se-text-paragraph').last().click({ position: { x: 5, y: 5 }, timeout: 5000 });
    await page.keyboard.press('End');
  };

  // A. 마지막이 본문 컴포넌트면 그 마지막 문단을 클릭하고 끝으로
  if (await lastIsText()) {
    try {
      await clickLastParagraph();
      if (await waitCursorReady(frame)) return;
      tried.push('마지막 본문 문단 클릭');
    } catch (e) {
      tried.push(`마지막 본문 문단 클릭 실패(${e.message.split('\n')[0].slice(0, 80)})`);
    }
  }

  // B. 본문 맨 아래 "본문 추가" 버튼 (마지막 컴포넌트 아래에 새 본문 문단을 만든다)
  const addBottom = await tryFirst(frame, SEL.canvasBottom);
  if (addBottom) {
    try {
      await safeClick(addBottom, { timeout: 5000 });
      if (await lastIsText()) await clickLastParagraph();
      if (await waitCursorReady(frame)) return;
      tried.push('본문 추가 버튼');
    } catch (e) {
      if (/publish-guard/.test(e.message)) throw e;
      tried.push(`본문 추가 버튼 실패(${e.message.split('\n')[0].slice(0, 80)})`);
    }
  }

  // 방향키는 쓰지 않는다 — 인용구 본문에서 ↓를 누르면 출처 칸으로 들어간다 (첫 실행 때 그 칸에 글이 들어감).
  const pos = await cursorPosition(frame);
  throw new Error(`컴포넌트 아래로 커서를 옮기지 못했습니다 (${tried.join(' → ') || '시도할 대상 없음'}; 현재 위치 ${JSON.stringify(pos)}). selectors.js 실측 필요`);
}

// 초안 블록 → 기대하는 컴포넌트 종류 순서. 연속된 text는 에디터에서 한 컴포넌트로 묶일 수 있어 하나로 합친다.
function expectedStructure(blocks) {
  const map = { text: 'text', subtitle: 'quotation', divider: 'horizontalLine', image: 'image' };
  return collapseText(blocks.map((b) => map[b.type]));
}

function collapseText(types) {
  return types.filter((t, i) => !(t === 'text' && types[i - 1] === 'text'));
}

// 같으면 [], 다르면 사람이 읽을 수 있는 차이 목록
function compareStructure(expected, actual) {
  if (expected.length === actual.length && expected.every((t, i) => t === actual[i])) return [];
  const n = Math.max(expected.length, actual.length);
  for (let i = 0; i < n; i += 1) {
    if (expected[i] !== actual[i]) {
      return [`${i + 1}번째 컴포넌트: 기대 ${expected[i] || '(없음)'} / 실제 ${actual[i] || '(없음)'} — 기대 [${expected.join(', ')}] / 실제 [${actual.join(', ')}]`];
    }
  }
  return [];
}

async function actualStructure(frame) {
  const raw = await frame.evaluate(({ titleSel, autoSel, types, citeSel, placeholderSel }) => {
    const comps = [...document.querySelectorAll('.se-component')].filter((c) => !c.matches(titleSel) && !c.matches(autoSel));
    return comps.map((c) => {
      const type = Object.keys(types).find((k) => c.matches(types[k])) || `unknown(${c.className})`;
      let cite = '';
      const citeEl = type === 'quotation' && c.querySelector(citeSel);
      if (citeEl) {
        // "출처 입력" 안내문은 글이 아니므로 빼고 센다
        const clone = citeEl.cloneNode(true);
        clone.querySelectorAll(placeholderSel).forEach((p) => p.remove());
        cite = (clone.textContent || '').trim();
      }
      return { type, empty: type === 'text' && !(c.innerText || '').trim(), cite };
    });
  }, { titleSel: SEL.titleComponent, autoSel: SEL.autoComponents, types: SEL.componentTypes, citeSel: SEL.quoteCite, placeholderSel: SEL.placeholder });
  const problems = raw.filter((c) => c.cite).map((c) => `인용구 출처 칸에 글이 들어갔습니다: "${c.cite.slice(0, 30)}"`);
  return { types: collapseText(raw.filter((c) => !c.empty).map((c) => c.type)), problems };
}

async function typeText(page, content) {
  const lines = normalizeBlockText(content).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    await page.keyboard.insertText(lines[i]);
    if (i < lines.length - 1) await page.keyboard.press('Shift+Enter');
  }
}

async function insertBlock(page, frame, block, index) {
  await dismissPopups(frame);
  switch (block.type) {
    case 'text':
      await typeText(page, block.content);
      // 문단 끝 → 새 문단 + 빈 줄 하나 (문단 사이 빈 줄 자동 삽입)
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      break;
    case 'subtitle': {
      const before = await countIn(frame, ['.se-component.se-quotation']);
      await safeClick(await first(frame, SEL.toolbar.quotation));
      await frame.waitForFunction((n) => document.querySelectorAll('.se-component.se-quotation').length > n, before);
      const quote = frame.locator(`.se-component${SEL.componentTypes.quotation}`).last();
      await (await first(quote, SEL.lastQuoteParagraph)).click();
      await typeText(page, block.content);
      await moveCursorBelowLastComponent(page, frame);
      break;
    }
    case 'divider': {
      await safeClick(await first(frame, SEL.toolbar.horizontalLine));
      await moveCursorBelowLastComponent(page, frame);
      break;
    }
    case 'image': {
      const abs = resolveFromRoot(block.path);
      const before = await countIn(frame, ['.se-component.se-image']);
      const button = await first(frame, SEL.toolbar.image);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15000 }), safeClick(button)]);
      await chooser.setFiles(abs);
      await frame.waitForFunction(
        (n) => document.querySelectorAll('.se-component.se-image').length > n,
        before,
        { timeout: 60000 },
      );
      if (block.caption && block.caption.trim()) {
        // 캡션 칸은 사진을 선택해야 보인다 (selectors.js lastImageCaption 주석 참고) — 사진을 먼저 클릭한다.
        const img = frame.locator(`.se-component${SEL.componentTypes.image}`).last();
        // 업로드가 늦으면 한동안 "전송중..."(.se-is-progress)이라 사진 요소가 없다 (2026-12-08 실측) — 업로드 완료까지 넉넉히 기다린다.
        await (await first(img, SEL.lastImageResource, { timeout: 60000 })).click();
        await (await first(img, SEL.lastImageCaption, { timeout: 5000 })).click();
        await page.keyboard.insertText(block.caption.trim());
      }
      // 사진을 넣으면 에디터가 그 아래에 빈 본문 컴포넌트를 자동으로 만들고 포커스를 둔다 (실측) — 그 문단으로 커서를 옮긴다.
      await moveCursorBelowLastComponent(page, frame);
      break;
    }
    default:
      throw new Error(`blocks[${index}]: 알 수 없는 타입 ${block.type}`);
  }
}

async function extractEditorText(frame) {
  const root = await first(frame, SEL.contentRoot, { timeout: 5000 });
  return root.evaluate((el) => el.innerText);
}

async function saveDebug(page, label) {
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = path.join(DEBUG_DIR, `${stamp}-${label}`);
    await page.screenshot({ path: `${base}.png`, fullPage: true });
    const frame = await getEditorFrame(page);
    fs.writeFileSync(`${base}.html`, await frame.content());
    return path.relative(ROOT, base);
  } catch {
    return null;
  }
}

function waitForEnter(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, () => {
    rl.close();
    resolve();
  }));
}

// ---------- 메인 ----------
async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  const resave = args.includes('--resave');
  const keepOpen = args.includes('--keep-open');
  if (!file) {
    console.error('사용법: node scripts/naver_draft.js drafts/<글폴더>/draft.json [--dry-run] [--resave] [--keep-open]');
    process.exit(2);
  }

  const draftFile = resolveFromRoot(file);
  const draft = JSON.parse(fs.readFileSync(draftFile, 'utf8'));
  const status = readStatus(draftFile);

  // 1. 형식 검사 — 오류(확인필요 마커 포함)가 있으면 저장하지 않는다.
  const result = lintDraft(draft, { baseDir: ROOT, homeSlots: loadConfig().homeSlots });
  printReport(result);
  mark(draftFile, status, 'lint', result.errors.length === 0, result.errors.length ? result.errors : undefined);
  if (result.errors.length) {
    console.error('\n✖ 형식 오류가 있어 임시저장하지 않습니다. 초안을 고친 뒤 다시 실행하세요.');
    process.exit(1);
  }

  if (status.saved && !resave) {
    console.log('\n이 초안은 이미 임시저장됐습니다 (중복 저장 방지).');
    console.log('네이버 블로그 → 글쓰기 → 임시저장함에서 확인하세요. 꼭 다시 저장하려면 --resave');
    return;
  }

  // 하루 자동 임시저장 상한 (data/config.json의 dailySaveLimit, 0이면 제한 없음)
  if (!dryRun && !draft.test) {
    const today = localDate(new Date());
    const dailySaveLimit = saveLimitFor(today, loadConfig());
    const used = countSavesOn(today, readAllStatus());
    if (dailySaveLimit > 0 && used >= dailySaveLimit) {
      console.error(`\n✖ 오늘(${today}) 자동 임시저장 ${used}건 — 하루 상한 ${dailySaveLimit}건에 도달했습니다. 내일 다시 실행하세요.`);
      console.error('  상한은 data/config.json의 dailySaveLimit(그날만: dailySaveLimitOverrides)에서 바꿀 수 있습니다 (올릴수록 계정 위험도 커짐).');
      process.exit(1);
    }
  }

  const blocks = editorBlocks(draft, { tagsInBody: loadConfig().tagsInBody });

  if (dryRun) {
    console.log('\n[dry-run] 입력 순서:');
    console.log(`  제목: ${draft.title}`);
    blocks.forEach((b, i) => {
      const preview = b.type === 'image' ? `${b.path}${b.caption ? ` (캡션: ${b.caption})` : ''}` : (b.content || '').replace(/\n/g, ' ⏎ ').slice(0, 40);
      console.log(`  ${String(i).padStart(2)} ${b.type.padEnd(8)} ${preview}`);
    });
    console.log(`  태그(본문 끝 문단 + 발행 설정 확인): ${tagLine(draft.tags)}`);
    return;
  }

  const config = loadConfig();
  if (!config.blogId) {
    console.error('✖ blogId가 없습니다. data/config.json에 {"blogId": "블로그아이디"}를 넣으세요.');
    process.exit(1);
  }

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: config.headless,
    slowMo: config.slowMo,
    viewport: { width: 1280, height: 900 },
    locale: 'ko-KR',
  });
  await installGuard(context);
  const page = context.pages()[0] || (await context.newPage());
  page.on('dialog', (d) => d.dismiss().catch(() => {}));

  let current = 'open_editor';
  try {
    const session = await sessionStatus(context);
    if (!session.ok) {
      throw new Error('로그인 세션이 없습니다. node scripts/naver_login.js 를 다시 실행하고, 네이버 로그인 화면에서 "로그인 상태 유지"를 체크하세요.');
    }

    // 2. 에디터 열기 + 가드 확인
    await page.goto(SEL.writeUrl(config.blogId), { waitUntil: 'domcontentloaded' });
    if (page.url().includes('nidlogin')) throw new Error('로그인 페이지로 이동됐습니다 — 세션 만료. naver_login.js로 다시 로그인하세요.');
    await assertGuard(page, 'page');
    const frame = await getEditorFrame(page);
    await first(frame, SEL.title, { timeout: 30000 });
    await assertGuard(frame, 'editor');
    await dismissPopups(frame, 4000);
    mark(draftFile, status, 'open_editor', true);

    // 3. 제목
    current = 'title';
    await (await first(frame, SEL.title)).click();
    await page.keyboard.insertText(draft.title);
    mark(draftFile, status, 'title', true);

    // 4. 본문
    current = 'body';
    await (await first(frame, SEL.bodyParagraph)).click();
    for (let i = 0; i < blocks.length; i += 1) {
      try {
        await insertBlock(page, frame, blocks[i], i);
      } catch (e) {
        const label = i < draft.blocks.length ? `blocks[${i}]` : '태그 문단';
        throw new Error(`${label} (${blocks[i].type}) 입력 실패: ${e.message}`);
      }
    }
    // 구조 검사 — 틀리면 저장하지 않는다 (글자만 맞고 위치가 틀린 경우를 잡기 위해)
    const structure = await actualStructure(frame);
    const structureIssues = [...structure.problems, ...compareStructure(expectedStructure(blocks), structure.types)];
    const dumped = await saveDebug(page, structureIssues.length ? 'body-structure-mismatch' : 'body-ok');
    if (structureIssues.length) {
      throw new Error(`본문 구조가 초안과 다릅니다 — 저장하지 않았습니다.\n  ${structureIssues.join('\n  ')}`);
    }
    mark(draftFile, status, 'body', true, dumped ? `에디터 HTML: ${dumped}.html` : undefined);

    // 5. 임시저장 (발행 아님)
    current = 'save';
    await dismissPopups(frame);
    await assertGuard(frame, 'editor');
    const saveBtn = (await tryFirst(frame, SEL.saveButton, 5000)) || (await first(page, SEL.saveButton));
    await page.waitForTimeout(3000); // 출처 URL 링크 미리보기 카드가 늦게 붙는 동안 누른 저장이 무시되는 경우가 있음
    await safeClick(saveBtn);
    let toast = (await tryFirst(frame, SEL.saveToast, 8000)) || (await tryFirst(page, SEL.saveToast, 2000));
    if (!toast) {
      // 같은 에디터 문서의 임시저장 버튼을 한 번 더 누른다 (새 글이 아니라 같은 임시저장 글 갱신)
      await dismissPopups(frame);
      await assertGuard(frame, 'editor');
      await page.waitForTimeout(3000);
      await safeClick((await tryFirst(frame, SEL.saveButton, 5000)) || (await first(page, SEL.saveButton)));
      toast = (await tryFirst(frame, SEL.saveToast, 8000)) || (await tryFirst(page, SEL.saveToast, 2000));
      await saveDebug(page, toast ? 'save-retry-ok' : 'save-no-toast');
    }
    status.saved = true;
    mark(draftFile, status, 'save', true, toast ? undefined : '저장 알림을 확인하지 못함 — 임시저장함에서 직접 확인 필요');

    // 6. 텍스트 전문 대조 (1회)
    current = 'verify';
    const actual = await extractEditorText(frame);
    const titleText = await (await first(frame, SEL.titleRoot, { timeout: 5000 })).innerText();
    const missing = compareInOrder(expectedPieces(draft, blocks), actual);
    if (squash(titleText) !== squash(draft.title)) missing.unshift(`[제목 불일치] 에디터: "${titleText.trim()}"`);
    if (missing.length) {
      mark(draftFile, status, 'verify', false, missing);
      console.error(`\n⚠ 임시저장은 됐지만 대조 결과 ${missing.length}곳이 다릅니다:`);
      for (const m of missing) console.error(`  - ${m.slice(0, 60)}`);
      process.exitCode = 1;
    } else {
      mark(draftFile, status, 'verify', true);
      console.log('\n✓ 임시저장 완료 · 텍스트 전문 대조 일치');
    }

    // 7. 예약 발행 (2026-12-14 운영자 결정: data/config.json autoSchedule 또는 --schedule=probe|dry-run|live)
    //    임시저장·대조가 모두 끝난 글만. 실패해도 임시저장은 유효하므로 종료 코드는 바꾸지 않는다.
    const scheduleArg = args.find((a) => a.startsWith('--schedule='));
    const scheduleMode = scheduleArg ? scheduleArg.split('=')[1] : (config.autoSchedule || 'off');
    if (!missing.length && ['probe', 'dry-run', 'live'].includes(scheduleMode)) {
      try {
        const cap = Number(config.autoScheduleDailyCap) || 0;
        const scheduledToday = scheduleMode === 'live' && cap > 0 ? countScheduledOn(localDate(new Date()), readAllStatus()) : 0;
        if (status.scheduled && scheduleMode === 'live') {
          console.log('  · 이미 예약된 글입니다 — 예약 단계를 건너뜁니다.');
        } else if (scheduleMode === 'live' && cap > 0 && scheduledToday >= cap) {
          console.log(`  · 오늘 자동 예약 상한 도달(${scheduledToday}/${cap}) — 이 글은 임시저장 상태이니 직접 예약`);
          mark(draftFile, status, 'schedule', false, `예약: 상한으로 건너뜀 (오늘 ${scheduledToday}/${cap})`);
        } else if (scheduleMode !== 'probe' && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(draft.publish_at || ''))) {
          throw new Error('draft.json에 publish_at("YYYY-MM-DD HH:MM")이 없어 예약하지 않았습니다.');
        } else if (scheduleMode === 'probe' && !scheduleArg && fs.existsSync(path.join(DEBUG_DIR, `publish-probe-${localDate(new Date())}.done`))) {
          console.log('  · 오늘은 이미 발행 설정 창 구조를 저장했습니다 — probe를 건너뜁니다.');
        } else {
          current = 'schedule';
          console.log(`\n예약 발행 단계 (${scheduleMode})`);
          const rep = await schedulePublish({ context, page, frame, draft, mode: scheduleMode });
          if (scheduleMode === 'probe') {
            fs.mkdirSync(DEBUG_DIR, { recursive: true });
            fs.writeFileSync(path.join(DEBUG_DIR, `publish-probe-${localDate(new Date())}.done`), `${new Date().toISOString()}\n`);
          }
          const okLive = scheduleMode === 'live' && rep.confirmed;
          if (okLive) {
            status.scheduled = { at: new Date().toISOString(), publishAt: draft.publish_at, afterUrl: rep.afterUrl };
            status.published = true;
            status.publishedMarkedAt = status.scheduled.at;
            status.publishedNote = '예약 자동 (naver_draft.js live)';
            console.log(`✓ 예약 발행 확정: ${draft.publish_at} — 블로그 관리의 예약 글 목록에서 한 번 확인하세요.`);
          }
          mark(draftFile, status, 'schedule', scheduleMode === 'live' ? okLive : true, [`mode=${scheduleMode}`, ...(rep.warnings || [])].join(' / '));
        }
      } catch (e) {
        const dbg = await saveDebug(page, 'schedule');
        mark(draftFile, status, 'schedule', false, `${e.message}${dbg ? ` (debug: ${dbg}.png/.html)` : ''}`);
        console.error(`\n⚠ 예약 단계 실패 (임시저장은 유효): ${e.message}`);
        if (dbg) console.error(`  화면·HTML 저장: ${dbg}.png / .html`);
        console.error('  임시저장함에서 직접 예약하세요. 이 글을 다시 저장하지 마세요.');
      }
    }

    const checklist = path.join(path.dirname(draftFile), 'publish_checklist.txt');
    fs.writeFileSync(checklist, [
      '발행 전 사람이 할 일 (자동화는 여기까지 하지 않음)',
      '1. 평소 쓰는 브라우저에서 네이버 블로그 → 글쓰기 → 임시저장함 열기',
      '2. 사진 모자이크·수치·기준일·출처 최종 확인',
      // AI가 대신 쓸 수 없는 부분 — 운영자의 실제 경험·생각 한 줄 (writing-rules 5-12 "운영자 한 줄")
      `2-1. 내 경험·생각 한 줄 직접 쓰기: ${draft.owner_note_prompt || '본문 중간에 이 주제에 대한 내 실제 경험이나 생각을 한 줄 넣기'}`,
      '     (겪은 일이 없으면 "저는 ○○가 제일 의외였어요"처럼 솔직한 생각만. 지어낸 경험은 쓰지 않기)',
      '2-2. 처음부터 한 번 읽고, 내 말투와 다른 문장 1~2개를 직접 고치기 (네이버 공식 가이드: AI 글도 최종 검토·편집을 거치면 불이익 없음)',
      `3. 카테고리: ${draft.category || '(초안에 없음 — 직접 고르기)'} · 주제: ${draft.naver_topic || loadConfig().naverTopics[draft.category] || '(직접 고르기)'}`,
      `   태그: ${tagLine(draft.tags)}`,
      '   (본문 맨 끝에도 같은 태그 문단을 넣어 둠 — 발행 설정의 태그 칸에 자동으로 들어갔는지 보고, 비어 있으면 이 줄을 붙여넣기)',
      '4. 발행 버튼은 직접 누르기',
      '5. 발행 다음 날(선택): 내 글에 달린 댓글에 시간 날 때 답글. 서로이웃 신청·답방 댓글·공감 품앗이는 하지 않음 (방문자는 검색·홈판에서 온다 — 규칙 5-11)',
      '',
    ].join('\n'));
    console.log(`발행 체크리스트: ${path.relative(ROOT, checklist)}`);
  } catch (e) {
    const dbg = await saveDebug(page, current);
    mark(draftFile, status, current, false, `${e.message}${dbg ? ` (debug: ${dbg}.png/.html)` : ''}`);
    console.error(`\n✖ [${current}] ${e.message}`);
    if (dbg) console.error(`  화면·HTML 저장: ${dbg}.png / .html`);
    console.error('  초안은 다시 쓰지 마세요. node scripts/draft_status.js 로 재개 지점을 확인하세요.');
    if (current === 'body' || current === 'save') {
      console.error('  ⚠ 네이버 에디터가 입력 중인 글을 자동저장했을 수 있습니다. 임시저장함에 중간까지만 쓴 글이 있으면 발행하지 말고 지우세요.');
    }
    process.exitCode = 1;
  } finally {
    if (keepOpen) await waitForEnter('창을 닫으려면 Enter > ');
    await context.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { compareInOrder, expectedPieces, tagLine, editorBlocks, squash, STEPS, readStatus, statusPath, expectedStructure, compareStructure, collapseText };
