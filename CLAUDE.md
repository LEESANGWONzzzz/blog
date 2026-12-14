# 네이버 블로그 초안 자동화 — 프로젝트 지침

사진과 소재 메모를 받아 초안을 쓰고, 네이버 블로그에 **임시저장**한다. **즉시 발행은 하지 않는다.** 예약 발행은 `data/config.json`의 `autoSchedule`이 `live`일 때만 `naver_draft.js`가 가드의 좁은 통로로 한다 (2026-12-14 운영자 결정, `docs/auto-schedule.md`).

## 글쓰기 규칙 (정본)

@docs/writing-rules.md

## 화자 프로필

@data/blogger-profile.md

## 작업 방식

- `/daily`·`/batch`는 메인 세션이 지휘만 하고 주제는 `topic-scout`, 글은 편마다 `post-writer` 에이전트(`.claude/agents/`)가 새 컨텍스트에서 한 편씩 만든다. 진행 상황은 `drafts/daily-plan-<날짜>.md` (2026-11-15, 세션 끊김 방지).
- 글쓰기는 `/write` 명령(`.claude/commands/write.md`) 절차를 따른다. 주제 선정부터 한 번에 할 때는 `/auto`, 여러 편을 미리 준비할 때는 `/batch`. 시간 날 때 다음 빈 칸 6편을 미리 준비하는 루틴은 `/daily`. 운영자가 "오늘 글 작성해줘"라고 하면 `/today`(`.claude/commands/today.md`) 절차로 1편을 원스톱 제작한다.
- 초안은 `drafts/YYYYMMDD-<영문슬러그>/draft.json`, 검수 보고는 같은 폴더의 `review.md`에 쓴다.
- 사진은 `input/photos/_mosaic/`에 있는 모자이크 처리된 파일만 쓴다.
- 육아 블로그(이지파파, `drafts-easypapa/`·`docs/parenting/`)는 2026-11-08부터 Codex가 맡는다 (`AGENTS.md`). Claude는 운영자가 따로 요청하지 않으면 그 파일을 고치지 않는다.
- 프로필 항목이 비어 있어 질문하고 답을 받았다면, `data/blogger-profile.md`에 기록해 다시 묻지 않는다. 사용자가 말하지 않은 내용은 채우지 않는다.

## 스크립트

| 명령 | 하는 일 |
|---|---|
| `node scripts/naver_login.js` | 전용 프로필(`naver-profile/`)로 로그인. 사람이 직접 입력한다 |
| `BLOG_ACCOUNT=easypapa <명령>` | **육아 블로그(이지파파, blog.naver.com/sweattogether)** 로 같은 스크립트를 실행. 로그인 `naver-profile-easypapa/` · 설정 `data/config-easypapa.json` · 초안 `drafts-easypapa/` · 말투 `docs/parenting/voice-easypapa.md` |
| `node scripts/lint_draft.js <draft.json>` | 형식 검사. 오류가 있으면 저장 불가 |
| `node scripts/naver_draft.js <draft.json>` | 검사 → 에디터 입력 → 임시저장 → 텍스트 전문 대조 1회 |
| `node scripts/export_manuscript.js <draft.json>` | 복사용 원고 `manuscript.txt` (제목 → 본문 → [이미지 n 삽입] → 태그) |
| `node scripts/insta_daily.js --all [--date YYYY-MM-DD]` | **인스타 기본**: 하루치 발행 글을 신문형 "월급날 브리핑" 카드뉴스 1세트로 (1면 목록 → 이슈별 1장 → 오늘 챙길 것) → `output/insta/daily/<날짜>/`. 본문 문장·글 속 이미지만 씀, 업로드는 운영자 |
| `node scripts/insta_cards.js --all [--theme mint\|night\|purple]` | (글 1편 = 1세트가 필요할 때) 발행한 글을 인스타 카드뉴스(1080×1350)와 캡션으로 (테마는 카테고리별 기본값) → `output/insta/<카테고리>/<글폴더>/`. 본문 문장만 옮김, 업로드는 운영자 |
| `node scripts/draft_status.js [draft.json]` | 단계별 진행 상황과 재개 지점 |
| `node scripts/make_cards.js --plan <cards.json> --draft <draft.json>` | 정보 카드 이미지 (기본, API 키 불필요). 내용에 맞는 그림 자동(`scripts/lib/illust.js`), 종류 9·테마 5 |
| `node scripts/generate_image.js --plan <images.json>` | AI 일러스트 생성 (키 없으면 수동용 프롬프트 파일) |
| `node scripts/plan_schedule.js [--today\|--date …]` | 임시저장된 글을 내일(기본) 예약 시각에 배정 → `drafts/publish_plan.md`. 블로그에 공개된 글은 RSS로 자동 제외 (`/batch`) |
| `node scripts/analyze_performance.js <csv>` | 조회수 상위 글의 교집합 분석 → `data/analysis-latest.md` (`/analyze`) |
| `node scripts/advisor_trends.js` | 내 계정 크리에이터 어드바이저 트렌드(주제별 인기유입검색어·홈판 상위 글 제목) + **우리 글 조회수 순위**(통합 데이터 > 조회수 순위) → `data/trends/<날짜>.md`. 읽기 전용 (`/daily`가 먼저 돌림) |
| `node scripts/trend_summary.js [--days 7]` | 며칠치 트렌드 파일 요약: 유입 많이 받은 주제 순위 + 홈판 상위 제목 패턴 비율 → `data/trends/summary-latest.md` (새로 가져오지 않음) |
| `node scripts/keyword_score.js <힌트…> \| --from-trends` | 네이버 공식 API(검색광고 키워드도구 + 검색 API)로 월간 검색량 대비 블로그 문서 수 → `data/keywords/<날짜>.md`. `.env` 키 필요 |
| `node scripts/gpt_prompt.js [--review\|--money]` | GPT에 보낼 작업 F(빈 칸 6개)·H·G 메시지를 만들어 클립보드에 복사 |
| `npm test` | 형식 검사·발행 가드·성과 분석 테스트 |

## 안전 규칙 (제거·우회 금지)

- `scripts/lib/publish_guard.js`가 발행 버튼 입력을 브라우저 안과 스크립트 양쪽에서 막는다. 이 파일을 지우거나, 가드를 끄거나, `guardedPublishClick()` 밖에서 발행 버튼을 누르는 코드를 추가하지 않는다. 예외는 `guardedPublishClick()` 하나뿐이다 (예약 모드·읽은 예약 시각이 기대와 같음·지금부터 10분 이상 뒤일 때만 확정, 즉시 발행은 불가). 가드 확인이 실패하면 즉시 중단한다.
- 로그인 비밀번호를 받거나 저장하지 않는다. `naver-profile/`과 `.env`(API 키)는 커밋·공유하지 않는다. 키 값을 출력하지 않는다.
- 이미 임시저장된 초안은 다시 저장하지 않는다 (중복 초안). 꼭 필요하면 사용자에게 묻고 `--resave`.
- 실패는 초안을 다시 쓸 이유가 아니다. `draft_status.js`로 실패 단계를 보고, 그 단계만 고쳐 다시 돌린다. 에디터 셀렉터 문제는 `scripts/lib/selectors.js`만 고친다 (`debug/`의 스크린샷·HTML 참고).
- 검증은 텍스트 전문 대조 1회가 기본이다. 반복 실행이나 스크린샷 검증이 필요하면 먼저 사용자에게 묻는다.
- 본인 계정만 쓴다. 자동 임시저장은 `data/config.json`의 `dailySaveLimit`건까지 — `naver_draft.js`가 강제한다 (0이면 제한 없음: 2026-10-16 운영자 결정. 한 번 실행에 `batchSize`=6편). 상한을 바꾸는 것은 운영자 결정이다.
- **예약 발행 자동화는 단계로 올린다**: `probe`(창 구조만 저장) → `dry-run`(채우되 확정 안 함) → `live`(예약 확정). 단계 변경은 운영자 결정이다. live 전에는 예약 버튼을 운영자가 누른다. 여러 편은 시간 날 때 `/daily`(6편)로 임시저장해 두고 `plan_schedule.js` 계획표대로 운영자가 예약한다.
