#!/usr/bin/env bash
set -euo pipefail

# Reproducible SQLite EXPLAIN QUERY PLAN & latency baseline runner for Sip.
# Usage:
#   ./scripts/perf-baseline.sh            # release bench, print report
#   ./scripts/perf-baseline.sh --fast     # debug bench, print report
#   ./scripts/perf-baseline.sh --write    # write report to docs/perf/baseline.md

PROFILE="release"
WRITE_DOC=0
for arg in "$@"; do
  case "$arg" in
    --fast) PROFILE="debug" ;;
    --write) WRITE_DOC=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

CARGO_FLAGS=(--manifest-path ext/sip-native/Cargo.toml)
if [[ "$PROFILE" == "release" ]]; then
  CARGO_FLAGS+=(--release)
fi

OUT="$(cargo test "${CARGO_FLAGS[@]}" perf_baseline -- --nocapture 2>&1)"
echo "$OUT"

if [[ "$WRITE_DOC" -eq 1 ]]; then
  mkdir -p docs/perf
  COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  HOST_OS="$(uname -sm)"
  NOW="$(date -u '+%Y-%m-%dT%H:%MZ')"
  {
    echo "# Sip SQLite 性能基线与查询计划护栏"
    echo
    echo "- **生成时间**：\`$NOW\`"
    echo "- **基准提交**：\`$COMMIT\`"
    echo "- **运行环境**：\`$HOST_OS\` · profile=\`$PROFILE\`"
    echo "- **复现命令**：\`./scripts/perf-baseline.sh --write\`"
    echo
    echo "## 实测输出"
    echo
    printf '%s\n' "$OUT" | awk '/BEGIN_SIP_PERF_BASELINE/{flag=1;next}/END_SIP_PERF_BASELINE/{flag=0}flag'
  } > docs/perf/baseline.md
  echo "Wrote docs/perf/baseline.md"
fi
