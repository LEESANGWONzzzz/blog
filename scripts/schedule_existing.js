#!/usr/bin/env node
// 이미 임시저장된 글(publish_at이 있는 날짜)을 예약 단계로 한 편씩 올린다 (2026-12-14).
//   node scripts/schedule_existing.js 2026-12-15 --mode=probe|dry-run|live [--only <폴더이름일부>] [--limit N]
// 각 글은 `naver_draft.js <draft.json> --resave --schedule=<mode>`로 처리한다: 에디터에 다시 입력·저장·대조한 뒤 예약 단계로 간다.
// 그래서 임시저장함에는 원래 임시저장본이 한 부씩 남는다 → 끝나면 임시저장함에서 지운다 (운영자).
// 한 번에 브라우저는 하나만 쓴다 (순서대로). 이미 예약된 글(status.scheduled)은 건너뛴다.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DRAFTS_DIR, ROOT } = require('./lib/config');

function main() {
  const args = process.argv.slice(2);
  const date = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
  const mode = (args.find((a) => a.startsWith('--mode=')) || '--mode=dry-run').split('=')[1];
  const onlyIdx = args.indexOf('--only');
  const only = onlyIdx >= 0 ? args[onlyIdx + 1] : '';
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity;
  if (!date || !['probe', 'dry-run', 'live'].includes(mode)) {
    console.error('사용법: node scripts/schedule_existing.js YYYY-MM-DD --mode=probe|dry-run|live [--only 폴더일부] [--limit=N]');
    process.exit(2);
  }
  const dirs = fs.existsSync(DRAFTS_DIR) ? fs.readdirSync(DRAFTS_DIR).sort() : [];
  const targets = [];
  for (const d of dirs) {
    const file = path.join(DRAFTS_DIR, d, 'draft.json');
    if (!fs.existsSync(file) || (only && !d.includes(only))) continue;
    const draft = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!String(draft.publish_at || '').startsWith(date)) continue;
    const sp = path.join(DRAFTS_DIR, d, 'status.json');
    const status = fs.existsSync(sp) ? JSON.parse(fs.readFileSync(sp, 'utf8')) : {};
    if (status.scheduled) { console.log(`· 건너뜀(이미 예약): ${d}`); continue; }
    if (!status.saved) { console.log(`· 건너뜀(아직 임시저장 전 — naver_draft.js가 저장+예약을 한 번에 함): ${d}`); continue; }
    targets.push({ d, file, at: draft.publish_at });
  }
  targets.sort((a, b) => a.at.localeCompare(b.at));
  console.log(`\n${date} · 모드 ${mode} · 대상 ${targets.length}편 (시각 순)\n`);
  let done = 0;
  for (const t of targets.slice(0, limit)) {
    console.log(`▶ ${t.at}  ${t.d}`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'naver_draft.js'), t.file, '--resave', `--schedule=${mode}`], { stdio: 'inherit' });
    done += 1;
    if (r.status !== 0) { console.error(`\n✖ ${t.d} 처리 중 오류 — 여기서 멈춥니다. node scripts/draft_status.js ${path.relative(ROOT, t.file)} 로 확인하세요.`); process.exit(1); }
  }
  console.log(`\n끝: ${done}편 처리 (모드 ${mode}). 임시저장함에 같은 제목의 원래 임시저장본이 남아 있으면 직접 지우세요.`);
}

main();
