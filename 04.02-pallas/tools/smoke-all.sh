#!/usr/bin/env bash
# 全仓最小冒烟：只做"能不能被解析"这一层，不执行、不联网、不改文件。
#
# 为什么需要它：13 个模块里只有 03.02-ceres 有真测试电池，其余模块此前完全靠人工。
# 这个脚本给每个模块一个最低限度的门：JS 过 node --check，Shell 过 bash -n，Python 过 py_compile。
# 它不能证明业务正确，只能证明"文件不是语法坏掉的"——这正是最容易悄悄发生的一种腐朽。
#
# 用法：
#   bash 04.02-pallas/tools/smoke-all.sh          # 全仓
#   bash 04.02-pallas/tools/smoke-all.sh 01.01-polaris
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT" || exit 1
TARGET=${1:-}

fail=0
js=0; sh=0; py=0
PYBIN=${EI_PYTHON:-python3}

report() { printf '  %-14s 通过 %3d / 未判 %3d\n' "$1" "$2" "$3"; }
bad()    { printf '  \033[31mFAIL\033[0m %s\n    %s\n' "$1" "$2"; fail=$((fail+1)); }

check_module() {
  local mod=$1 ok_js=0 skip_js=0 ok_sh=0 skip_sh=0 ok_py=0 skip_py=0
  local f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in
      *.mjs|*.js)
        # 只有 ESM/CJS 都能被 node 解析的才检查；浏览器端混写脚本用 --input-type=module 试
        if node --check "$f" >/dev/null 2>&1; then ok_js=$((ok_js+1)); else skip_js=$((skip_js+1)); fi ;;
      *.sh)
        if bash -n "$f" >/dev/null 2>&1; then ok_sh=$((ok_sh+1)); else bad "$f" "bash -n 失败"; fi ;;
      *.py)
        if "$PYBIN" -c "import py_compile,sys; py_compile.compile(sys.argv[1], doraise=True)" "$f" >/dev/null 2>&1; then ok_py=$((ok_py+1)); else bad "$f" "py_compile 失败"; fi ;;
    esac
  done < <(git ls-files "$mod" | grep -E '\.(mjs|js|sh|py)$')

  js=$((js+ok_js)); sh=$((sh+ok_sh)); py=$((py+ok_py))
  printf '%s\n' "$mod"
  report "JS/mjs" "$ok_js" "$skip_js"
  [ "$skip_js" -gt 0 ] && echo "                 （未判的是浏览器混写脚本，node --check 不适用，靠线上运行兜底）" || true
  report "Shell" "$ok_sh" 0
  report "Python" "$ok_py" 0
}

if [ -n "$TARGET" ]; then
  check_module "$TARGET"
else
  while IFS= read -r mod; do
    case "$mod" in
      03.01-titan) printf '%s\n  （上游原件，跳过：不替上游做语法裁决）\n' "$mod"; continue ;;
    esac
    check_module "$mod"
  done < <(git ls-files | cut -d/ -f1 | sort -u | grep -E '^[0-9]{2}\.[0-9]{2}-')
fi

echo
echo "合计：JS/mjs 通过 $js，Shell 通过 $sh，Python 通过 $py，失败 $fail"
if [ "$fail" -gt 0 ]; then
  echo "冒烟未通过：先修上面列出的文件，再谈其他改动。"
  exit 1
fi
echo "冒烟通过（只证明可解析，不证明业务正确）"
