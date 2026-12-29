#!/usr/bin/env bash
# Fail closed. A missing rule or a crashed scanner must not count as a clean fixture.
set -uo pipefail
D="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AUDIT="${AUDIT_BIN:-$D/../skills/ui-tells/audit.sh}"
PASS=0; FAIL=0
TMP="$(mktemp -d)" || exit 1
trap 'rm -rf "$TMP"' EXIT
: > "$TMP/empty.conf"
last=""
scan() {
  if [ "$last" != "$1" ]; then
    last="$1"
    out="$(bash "$AUDIT" --config "$TMP/empty.conf" "$1" 2>&1)"; rc=$?
    out="$(printf '%s\n' "$out" | sed $'s/\033\\[[0-9]*m//g')"
  fi
  [[ "$rc" =~ ^[014]$ ]] && grep -Eq '^검사 [1-9][0-9]* /' <<< "$out"
}
success() { PASS=$((PASS+1)); echo "PASS $*"; }
failure() { FAIL=$((FAIL+1)); echo "FAIL $*"; }
expect_line() {
  if scan "$2" && grep -Eq "^[[:space:]]+$3[[:space:]]+$4" <<< "$out"; then
    success "$1 $3 $4"
  else failure "$1 $3 $4 (exit $rc)"; fi
}
expect_hit() { expect_line "$1" "$2" HIT "$3"; }
expect_review() { expect_line "$1" "$2" 확인 "$3"; }
expect_ran() { expect_line "$1" "$2" ok "$3"; }
expect_clean() {
  if scan "$2" && grep -Eq '^검사 .* / HIT 0 /' <<< "$out" &&
    ! grep -Eq '^[[:space:]]+(HIT|확인 .*(기본 폰트|공통 팔레트 후보|hover:scale|기본 커브))' <<< "$out"; then
    success "$1"
  else failure "$1 (exit $rc)"; fi
}
expect_exit() {
  local label="$1" expected="$2"; shift 2
  bash "$AUDIT" "$@" > "$TMP/log" 2>&1; local actual=$?
  if [ "$actual" -eq "$expected" ] && [ -s "$TMP/log" ] &&
    { [[ "$expected" =~ ^[23]$ ]] || grep -Eq '^검사 [1-9][0-9]* /' "$TMP/log"; }; then success "$label exit $expected"
  else failure "$label exit $actual (expected $expected)"; cat "$TMP/log"; fi
}

echo "== 음성 (오탐 회귀 — 여기가 깨지면 예전 오탐이 되살아난 것) =="
expect_clean "tailwind/negative" "$D/fixtures/tailwind/negative.tsx"
expect_clean "css/negative"      "$D/fixtures/css/negative.css"
# CSS base·@theme 로 처리한 프로젝트를 "유틸리티 미사용"으로 오판하지 않는가 (근거 L23)
expect_clean "css-first"         "$D/fixtures/css-first"
expect_ran   "css-first"         "$D/fixtures/css-first" "테마 전략"

echo "== 양성 · Tailwind+React =="
expect_review "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "공통 팔레트 후보"
expect_review "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "기본 폰트"
expect_hit "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "임시 콘텐츠"
expect_review "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "표현·수치"
expect_hit "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "transition-all"
expect_review "tailwind/positive" "$D/fixtures/tailwind/positive.tsx" "hover:scale"

echo "== 양성 · 순수 CSS (Tailwind 없음) =="
expect_review "css/positive" "$D/fixtures/css/positive.css" "공통 팔레트 후보"
expect_review "css/positive" "$D/fixtures/css/positive.css" "토큰에 기본 팔레트색"
expect_hit "css/positive" "$D/fixtures/css/positive.css" "transition: all"
expect_review "css/positive" "$D/fixtures/css/positive.css" "기본 폰트"
expect_review "css/positive" "$D/fixtures/css/positive.css" "기본 커브"
expect_review "css/positive" "$D/fixtures/css/positive.css" "hover scale"

echo "== 양성 · Vue (style 블록) =="
expect_review "vue/positive" "$D/fixtures/vue/positive.vue" "공통 팔레트 후보"
expect_hit "vue/positive" "$D/fixtures/vue/positive.vue" "transition: all"
expect_review "vue/positive" "$D/fixtures/vue/positive.vue" "기본 폰트"

echo "== 양성 · Svelte (style 블록) =="
expect_review "svelte/positive" "$D/fixtures/svelte/positive.svelte" "공통 팔레트 후보"
expect_hit "svelte/positive" "$D/fixtures/svelte/positive.svelte" "transition: all"

echo "== 양성 · 순수 HTML =="
expect_review "plain/positive" "$D/fixtures/plain/positive.html" "기본 폰트"
expect_review "plain/positive" "$D/fixtures/plain/positive.html" "기본 커브"
expect_review "plain/positive" "$D/fixtures/plain/positive.html" "표현·수치.*1줄"


mkdir -p "$TMP/project/.design" "$TMP/empty"
expect_exit "대상 없음" 3 --config "$TMP/empty.conf" "$TMP/empty"
expect_exit "설정 인자 누락" 2 --config
expect_exit "설정 경로 오류" 2 --config "$TMP/absent" "$TMP/project"
conf="$TMP/project/.design/audit.conf"
printf 'body { font-family: Inter; background: #6366f1; }\n' > "$TMP/project/main.css"
printf 'DIALECTS="css"\nTOKEN_BRAND="--primary" # ok\nMIN_CORPUS=1\n' > "$conf"
expect_exit "범위 밖 N/A와 취향 신호" 0 "$TMP/project"
if grep -q 'N/A  jsx' "$TMP/log" && grep -q '확인.*기본 폰트' "$TMP/log"; then success "검토 후보"; else failure "검토 후보"; fi
printf 'button {transition: all 1s;}\n' >> "$TMP/project/main.css"
expect_exit "동일 범위 HIT" 1 "$TMP/project"
expect_exit "설정 없는 부분 검사" 4 --config "$TMP/empty.conf" "$TMP/project"
printf 'DIALECTS="css"\nIGNORE_HEX="ffffff"\n' > "$conf"
expect_exit "사유 없는 예외" 2 "$TMP/project"
printf 'THEME_STRATEGY="typo"\n' > "$conf"
expect_exit "잘못된 테마 설정" 2 "$TMP/project"
printf 'DIALECTS="css"\nTOKEN_BRAND="--brand"\nMIN_CORPUS=1\n' > "$conf"
printf '<div>🎉 99.9%%</div>\n' > "$TMP/project/label.html"
expect_exit "이모지와 수치는 검토 후보" 0 "$TMP/project/label.html"
printf '<div>Lorem ipsum</div>\n' > "$TMP/project/label.html"
expect_exit "임시 콘텐츠" 1 "$TMP/project/label.html"
printf 'echo unintended\n' > "$conf"
expect_exit "설정은 데이터로만 처리" 2 "$TMP/project"
printf 'PASS %d / FAIL %d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
