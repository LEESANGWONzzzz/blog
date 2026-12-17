# 예약 발행 자동화 (2026-12-14 운영자 결정 — "검토 없이 /daily 끝에 바로 예약")

임시저장 직후 같은 에디터에서 발행 설정 창을 열어 카테고리·주제·태그·**예약 시각**을 채우고, 설정이 맞으면 "예약 발행"까지 누른다. 켜고 끄는 곳은 `data/config.json`의 `autoSchedule`이다.

| 값 | 하는 일 | 확정 클릭 |
|---|---|---|
| `off` | 지금까지처럼 임시저장까지 | 없음 |
| `probe` | 발행 설정 창을 열어 구조(`debug/*-publish-panel.html·png`)만 저장하고 닫음. 하루에 한 번만 | 없음 |
| `dry-run` | 창을 모두 채우고 읽은 값을 보고, 확정은 누르지 않음 | 없음 |
| `live` | 채운 뒤 **창에서 읽은 예약 시각이 `publish_at`과 같고 10분 이상 뒤일 때만** "예약 발행" 확정 | 있음 |

현재 값: `off` (운영자 결정 2026-12-17 — "임시저장까지만 하고, 내가 직접 확인하고 예약 발행한다"). 이전 값은 `live` + `autoScheduleDailyCap: 1`(2026-12-14). 코드·가드는 그대로 두었고 다시 켜려면 운영자가 `autoSchedule`을 올린다. **단계를 올리는 것은 운영자 결정이다.**
- **하루 상한**: `autoScheduleDailyCap`(기본 0 = 상한 없음). 오늘(로컬 날짜) `status.json`의 `scheduled.at` 기준으로 자동 예약을 확정한 글이 cap 이상이면 "오늘 자동 예약 상한 도달 — 이 글은 임시저장 상태이니 직접 예약"을 출력하고 예약 단계를 건너뛴다. 임시저장은 유효하고 종료 코드는 0이다. 보고에는 `예약: 상한으로 건너뜀`.
- **엄격 확인(live)**: 확정 전에 카테고리(`categoryMap` 적용)·주제·태그를 창에서 다시 읽어 초안(`category`·`naver_topic`·`tags`)과 하나라도 다르면 확정하지 않고 실패로 처리한다(임시저장 유지, 이유 출력). 예약 시각은 기존대로 발행 가드가 검사한다.

## 왜 단계로 올리나
네이버 발행 설정 창의 버튼·입력칸은 로그인한 화면에서만 볼 수 있고 이 저장소는 그 구조를 모른다 (`scripts/lib/selectors.js`의 `publish` 항목은 초기값). 틀린 채로 확정이 눌리면 잘못된 카테고리·시각의 글이 공개된다. 그래서 probe로 구조를 받고 → dry-run으로 채워 본 뒤 → live로 올린다.

## 안전 장치 (지우거나 우회하지 않는다)
- `scripts/lib/publish_guard.js`는 그대로 모든 발행 입력을 막고, **`guardedPublishClick()` 하나만** 좁게 통과시킨다. `safeClick()`은 여전히 발행 계열을 전부 거부한다.
- 통과 조건: `NAVER_SCHEDULE_ALLOWED=1`(schedule_publish.js가 예약 모드에서만 켬) + 확정은 증거(예약 모드·읽은 시각=기대 시각·10분 이상 뒤). **즉시 발행(현재 모드)·과거·시각 불일치는 확정이 막힌다.**
- 브라우저 안의 차단은 컨텍스트마다 무작위 토큰을 아는 호출만 2.5초 동안 풀린다 (페이지 스크립트는 못 연다).
- 임시저장·텍스트 대조가 모두 끝난 글만 예약 단계로 간다. 예약이 실패해도 임시저장은 유효하다 (종료 코드 0, `status.json`에 `schedule` 실패 기록).
- 이미 예약된 글(`status.scheduled`)은 다시 예약하지 않는다.
- 테스트: `test/publish_guard.test.js`, `test/schedule_publish.test.js` (가짜 창으로 채우기·읽기·확정 조건 확인).

## 켜는 순서 (Mac)
1. **probe** (지금): 평소처럼 `/daily 날짜` 실행. 그날 첫 저장 글에서 `debug/…-publish-panel.html·png`가 생긴다.
2. Claude에게: `debug 폴더의 publish-panel html·png를 보고 scripts/lib/selectors.js의 publish 항목과 scripts/lib/schedule_publish.js를 실제 창 구조에 맞게 고쳐줘. 확정 버튼은 누르지 말고, 테스트(npm test)는 통과시켜줘`
3. `data/config.json`의 `autoSchedule`을 `dry-run`으로 바꾸고 `/daily 날짜`. 보고의 `창에서 읽은 값: 모드=scheduled · 예약=… (기대 …)`가 맞고 경고(⚠)가 없을 때까지 2번을 반복.
4. `live`로 바꾸고 첫날은 8편 모두 예약된 뒤 **블로그 관리 → 예약 글 목록**에서 카테고리·태그·시각을 직접 확인.

## 이미 임시저장한 글을 오늘 바로 예약하기 (예: 12/15분)
임시저장을 마친 글은 예약 단계만 따로 돌릴 수 없어서, 글을 에디터에 다시 입력·저장·대조한 뒤 예약 단계로 간다 (`naver_draft.js --resave`). 한 번에 한 편씩 순서대로 처리하는 래퍼가 `scripts/schedule_existing.js`다.
```
node scripts/schedule_existing.js 2026-12-15 --mode=probe --limit=1      # 1편: 발행 설정 창 구조 저장
node scripts/schedule_existing.js 2026-12-15 --mode=dry-run --limit=1    # 1편: 채우되 확정 안 함
node scripts/schedule_existing.js 2026-12-15 --mode=live --limit=1       # 1편: 예약 확정 → 블로그 '예약 글' 목록에서 확인
node scripts/schedule_existing.js 2026-12-15 --mode=live                 # 나머지 전부
```
- 처리하면 임시저장함에 같은 제목의 **원래 임시저장본이 한 부씩 남는다**. 끝나면 임시저장함에서 지운다.
- `autoSchedule`은 새로 쓰는 글에만 적용된다. 위 명령은 설정과 상관없이 `--mode`를 따른다.

## 되돌리기
`data/config.json`의 `autoSchedule`을 `off`로 바꾸면 이전 방식(임시저장 + 운영자 예약)으로 돌아간다. 예약이 잘못 들어간 글은 블로그 관리의 예약 글 목록에서 수정·삭제한다 (Claude는 못 한다).

## 알려진 위험 (확인하지 못한 것)
- 네이버 이용약관이 자동 발행을 어떻게 다루는지 확인하지 못했다. 임시저장 자동화와 같은 회색지대일 수 있고, 발행까지 자동이면 계정 제재 위험이 더 커질 수 있다.
- 검토 없이 예약되므로 공식 출처 확인이 빠진 글·수치 오류가 그대로 공개될 수 있다. 네이버 공식 가이드의 "최종 검토·편집·직접 경험 한 줄" 단계가 사라진다(`docs/writing-rules.md` 5-12).
