// 공통 경로·설정. 모든 스크립트는 실행 위치와 무관하게 프로젝트 루트 기준으로 동작한다.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
// 블로그 계정 선택 (2026-11-08, 육아 블로그 추가). 비우면 기본 계정(월급날 전에 읽는 경제).
//   BLOG_ACCOUNT=easypapa → 로그인 naver-profile-easypapa/ · 설정 data/config-easypapa.json · 초안 drafts-easypapa/
const ACCOUNT = (process.env.BLOG_ACCOUNT || '').trim();
if (ACCOUNT && !/^[a-z0-9_-]+$/.test(ACCOUNT)) throw new Error(`BLOG_ACCOUNT는 영문 소문자·숫자·-_만: "${ACCOUNT}"`);
const PROFILE_DIR = path.join(ROOT, ACCOUNT ? `naver-profile-${ACCOUNT}` : 'naver-profile');
const DRAFTS_DIR = path.join(ROOT, ACCOUNT ? `drafts-${ACCOUNT}` : 'drafts');
const DEBUG_DIR = path.join(ROOT, 'debug');
const CONFIG_FILE = path.join(ROOT, 'data', ACCOUNT ? `config-${ACCOUNT}.json` : 'config.json');

function loadConfig() {
  let fileConfig = {};
  if (fs.existsSync(CONFIG_FILE)) {
    fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  }
  return {
    account: ACCOUNT,
    // 카드 이미지 아래 브랜드 글자
    brandName: fileConfig.brandName || '월급날 전에 읽는 경제',
    // 표지 카드 작은 장식 그림 (경제 블로그 coin, 육아 블로그 baby)
    coverDeco: fileConfig.coverDeco || 'coin',
    blogId: process.env.NAVER_BLOG_ID || fileConfig.blogId || '',
    // 사람이 화면을 보며 확인할 수 있도록 기본은 브라우저 창을 띄운다.
    headless: process.env.HEADLESS === '1',
    slowMo: Number(process.env.SLOW_MO || fileConfig.slowMo || 60),
    // 하루 자동 임시저장 상한 (네이버 약관상 자동화는 회색지대 — 올릴수록 위험도 커진다)
    // 0이면 제한 없음 (운영자 결정 2026-10-16). 값이 없으면 2.
    dailySaveLimit: Number(fileConfig.dailySaveLimit ?? 2),
    batchSize: Number(fileConfig.batchSize || 4),
    // 특정 날짜만 상한을 바꾼다 ({"2026-10-07": 5}). 그날이 지나면 자동으로 dailySaveLimit로 돌아간다.
    dailySaveLimitOverrides: fileConfig.dailySaveLimitOverrides || {},
    // 블로그 카테고리 이름 (발행 설정에서 고르는 목록과 글자까지 같게)
    categories: Array.isArray(fileConfig.categories) ? fileConfig.categories : [],
    // 홈판형 칸 (lint가 제목 기호·분량 하한을 홈판 기준으로 본다)
    homeSlots: Array.isArray(fileConfig.homeSlots) ? fileConfig.homeSlots : null,
    // 카테고리 → 발행 설정의 네이버 "주제" 추천 (주제별 홈판·검색 분류에 쓰임)
    naverTopics: fileConfig.naverTopics || {},
    // 초안 카테고리 → 블로그 실제 카테고리 이름 (글자가 다른 것만. categories는 lint 기준이라 바꾸지 않는다)
    categoryMap: fileConfig.categoryMap || {},
    // 예약 발행 자동화 (2026-12-14 운영자 결정). 'off' | 'probe'(발행 설정 창을 열어 구조만 저장) |
    // 'dry-run'(창을 모두 채우되 확정은 누르지 않음) | 'live'(예약 시각이 맞는지 확인한 뒤 '예약 발행'까지).
    // 첫 실행은 probe → dry-run → live 순서로 올린다 (docs/auto-schedule.md).
    autoSchedule: ['off', 'probe', 'dry-run', 'live'].includes(fileConfig.autoSchedule) ? fileConfig.autoSchedule : 'off',
    // 하루 자동 예약 확정 상한 (autoSchedule live). 0 = 상한 없음. 넘으면 임시저장만 남기고 운영자가 직접 예약한다.
    autoScheduleDailyCap: Math.max(0, Number(fileConfig.autoScheduleDailyCap ?? 0) || 0),
    // 본문 맨 끝에 "#태그" 문단을 자동으로 붙인다 (false로 끄기)
    tagsInBody: fileConfig.tagsInBody !== false,
    // 예약 발행 계획 기본값 (plan_schedule.js)
    schedule: { start: '07:00', every: 120, end: '21:00', ...(fileConfig.schedule || {}) },
  };
}

// 상대경로는 프로젝트 루트 기준으로 해석한다 (`!` 명령이 다른 위치에서 실행돼도 깨지지 않게).
function resolveFromRoot(p) {
  return path.isAbsolute(p) ? p : path.join(ROOT, p);
}

module.exports = { ROOT, ACCOUNT, PROFILE_DIR, DRAFTS_DIR, DEBUG_DIR, CONFIG_FILE, loadConfig, resolveFromRoot };
