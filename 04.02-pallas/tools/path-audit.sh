#!/usr/bin/env bash
# 路径引用审计：把 Markdown 里反引号包住的路径分成几类，指出哪些是"仓内应有却没有"。
#
# 背景：文档里 `/opt/...`、`/var/lib/...`、`server/x.mjs` 混在一起，读者分不清
# 哪个能在克隆下来的仓里点开。本脚本只做判定与计数，不改任何文件。
#
# 分类规则（按顺序判定）：
#   仓内   —— 在本仓存在（相对仓根，或在任一模块目录下存在，如 app/build.gradle.kts）
#   机器   —— /opt /var /etc /srv /usr /home /root 开头，属于服务器，仓里本来没有
#   本机   —— ~/…、${HOME}/…、01-polaris/ 这类"作者本机目录"，与读者无关
#   接口   —— /api/…、/share/… 这类 HTTP 路由，不是文件系统路径
#   占位   —— <srv-dir> <data-dir> <home> <repo> 之类，故意脱敏的写法
#   其它   —— 既不是服务器/本机/接口/占位，也不带扩展名（`app/`、`/chat`、`build/`
#             这类目录名或路由前缀），不构成"仓内应有"的承诺
#   未知   —— 看起来该是仓内文件（带扩展名或 NN.NN- 模块前缀）却找不到：这一类才要人工看
#
# 用法：
#   bash 04.02-pallas/tools/path-audit.sh                  # 汇总
#   bash 04.02-pallas/tools/path-audit.sh --list-unknown   # 附未知明细
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT" || exit 1

LIST_UNKNOWN=0
[ "${1:-}" = "--list-unknown" ] && LIST_UNKNOWN=1

FILES=$(mktemp); UNKNOWN_FILE=$(mktemp); REFS=$(mktemp)
trap 'rm -f "$FILES" "$UNKNOWN_FILE" "$REFS"' EXIT
git -c core.quotepath=false ls-files > "$FILES"  # 关掉八进制转义，否则中文名文件会被 grep 静默漏掉

declare -A COUNTS=([仓内]=0 [机器]=0 [本机]=0 [接口]=0 [占位]=0 [其它]=0 [未知]=0)

in_repo() { # 仓根或任一模块下存在同名路径即算仓内
  local ref=${1#./}
  [ -e "$ref" ] && return 0
  [ -e "$1" ] && return 0
  grep -qE "(^|/)$ref/?$" "$FILES"
}

git -c core.quotepath=false ls-files -z '*.md' | xargs -0 -r grep -ohE '`[^`]*/[^`]*`' 2>/dev/null \
  | sed 's/^`//; s/`$//' | sort -u > "$REFS"

while IFS= read -r ref; do
  case "$ref" in
    '') continue ;;
    http://*|https://*|'//'*) continue ;;
    *'<'*'>'*) COUNTS[占位]=$(( ${COUNTS[占位]} + 1 )); continue ;;
    [0-9]*/[0-9]*) continue ;;          # 13/13 这类比例
    *' '*|*'='*|*'*'*) continue ;;      # 命令行、env 赋值、通配
    *[一-龥]*) continue ;;              # 反引号里夹中文的行内片段
  esac

  if in_repo "$ref"; then COUNTS[仓内]=$(( ${COUNTS[仓内]} + 1 )); continue; fi
  case "$ref" in *:[0-9]*)   # 带行号锚点：script.py:171
      if in_repo "${ref%:*}"; then COUNTS[仓内]=$(( ${COUNTS[仓内]} + 1 )); continue; fi ;;
  esac
  case "$ref" in
    /opt/*|/var/*|/etc/*|/srv/*|/usr/*|/home/*|/root/*|/proc/*|/sys/*)
      COUNTS[机器]=$(( ${COUNTS[机器]} + 1 )) ;;
    '~/'*|'${HOME}'*|'$HOME'*|[0-9][0-9]-[a-z]*|[0-9][0-9].[0-9][0-9]-*)
      COUNTS[本机]=$(( ${COUNTS[本机]} + 1 )) ;;
    /api/*|/share/*|/harness/*|/monitor/*|/pdlm/*|/calibre/*|/books/*|/login*|/operations*|/reading/*|/files/*|/.well-known/*)
      COUNTS[接口]=$(( ${COUNTS[接口]} + 1 )) ;;
    *)
      case "$ref" in
        *.*|[0-9][0-9].[0-9][0-9]-*)
          COUNTS[未知]=$(( ${COUNTS[未知]} + 1 )); printf '%s\n' "$ref" >> "$UNKNOWN_FILE" ;;
        *) COUNTS[其它]=$(( ${COUNTS[其它]} + 1 )) ;;
      esac ;;
  esac
done < "$REFS"

echo "路径引用审计（按唯一引用计）"
echo "  仓内存在    ${COUNTS[仓内]}"
echo "  服务器路径  ${COUNTS[机器]}   （/opt /var /etc /srv /usr /home /root，仓里本来没有）"
echo "  本机路径    ${COUNTS[本机]}   （~/、\${HOME}、01-polaris/ 这类作者本机目录）"
echo "  HTTP 路由   ${COUNTS[接口]}   （/api/… 这类接口，不是文件）"
echo "  脱敏占位    ${COUNTS[占位]}   （<srv-dir> <data-dir> <home> 等）"
echo "  目录/前缀   ${COUNTS[其它]}   （app/、/chat、build/ 这类，不是具体文件）"
echo "  未知文件    ${COUNTS[未知]}   （带扩展名却找不到，需人工确认）"

if [ "${COUNTS[未知]}" -gt 0 ]; then
  if [ "$LIST_UNKNOWN" -eq 1 ]; then
    echo
    echo "未知文件（带扩展名/模块前缀，但仓内找不到）："
    sort -u "$UNKNOWN_FILE" | sed 's/^/  - /'
  else
    echo "  加 --list-unknown 看明细"
  fi
fi
