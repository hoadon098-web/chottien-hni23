#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

WITH_RULES_LIVE=0
for arg in "$@"; do
  case "$arg" in
    --with-rules-live)
      WITH_RULES_LIVE=1
      ;;
    -h|--help)
      cat <<'USAGE'
Cách dùng: ./scripts/bootstrap.sh [--with-rules-live]
Cài đặt npm ci cho 4 thư mục Node (tools/minify, tools/lint, tests/e2e, tests/rules).
Tùy chọn --with-rules-live cài thêm tests/rules-live.
USAGE
      exit 0
      ;;
    *)
      echo "Lỗi: tham số không hợp lệ: ${arg} (chạy --help để xem hướng dẫn)." >&2
      exit 1
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Lỗi: cần cài Node.js (>= 22) và npm trước khi chạy bootstrap." >&2
  exit 1
fi

echo "==> HNI23 Bootstrap | Root: ${ROOT}"
echo "    node: $(node -v) | npm: $(npm -v)"
if command -v python3 >/dev/null 2>&1; then
  echo "    python3: $(python3 --version 2>&1)"
else
  echo "    cảnh báo: chưa thấy python3 (cần Python 3.12 để chạy build.py / pipeline.py / E2E)" >&2
fi
if command -v java >/dev/null 2>&1; then
  echo "    java: $(java -version 2>&1 | head -n 1)"
else
  echo "    cảnh báo: chưa thấy Java 11+ (cần Java 25 để chạy Firebase Emulator trong tests/rules)" >&2
fi
if command -v python3 >/dev/null 2>&1 && python3 -c "import playwright" >/dev/null 2>&1; then
  echo "    playwright: $(python3 -m playwright --version 2>&1)"
else
  echo "    cảnh báo: chưa có Python playwright (chạy: python3 -m pip install playwright && python3 -m playwright install --with-deps chromium)" >&2
fi

NPM_DIRS=(
  "tools/minify"
  "tools/lint"
  "tests/e2e"
  "tests/rules"
)

if [[ "${WITH_RULES_LIVE}" -eq 1 ]]; then
  NPM_DIRS+=("tests/rules-live")
fi

for dir in "${NPM_DIRS[@]}"; do
  echo ""
  echo "==> [npm ci] ${dir}"
  (
    cd "${ROOT}/${dir}"
    npm ci --no-audit --no-fund
  )
done

echo ""
echo "✅ Đã cài xong dependencies cho ${#NPM_DIRS[@]} thư mục Node!"
cat <<'EOF'
Các lệnh kiểm tra chính:
  python3 build.py
  python3 build.py --minify
  python3 scripts/release_tools.py check-version
  python3 -m unittest discover -s tests/scripts -v
  (cd tools/lint && node lint.mjs && node architecture.mjs && node css-guard.mjs && node typecheck.mjs && node coverage.mjs)
  TZ=Asia/Ho_Chi_Minh node --test tests/*.test.js
  (cd tests/rules && npm test)
  python3 tests/e2e/run_e2e.py --tier 9
  python3 scripts/pipeline.py --minify --e2e-smoke --package --out-dir dist
EOF
