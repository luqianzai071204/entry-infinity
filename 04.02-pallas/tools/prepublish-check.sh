#!/usr/bin/env bash
# prepublish-check.sh — 公开仓库推送前门禁（离线、只读、不改任何文件）
#
# 用法：
#   bash 04.02-pallas/tools/prepublish-check.sh      # 体检当前仓库已跟踪文件
#   EI_GATE_STRICT=1 bash ...                         # README 结构缺失也计为阻断
#
# 退出码：0 = 可推送；1 = 有阻断项
# 判据分两档：阻断（凭据/地址/体积/垃圾文件）、提醒（README 结构不全）

set -uo pipefail

repo_root=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "不在 git 仓库内"; exit 1; }
cd "$repo_root" || exit 1
STRICT=${EI_GATE_STRICT:-0}

shopt -s globasciiranges 2>/dev/null || true

if [ -t 1 ]; then R=$'\033[31m'; Y=$'\033[33m'; G=$'\033[32m'; N=$'\033[0m'; else R=; Y=; G=; N=; fi
block=0
warn=0
sec() { printf '\n== %s ==\n' "$1"; }
hit() { printf '  %s%s%s\n' "$R" "$1" "$N"; }

files=()
while IFS= read -r -d '' f; do files+=("$f"); done < <(git ls-files -z)
total=${#files[@]}
echo "仓库：$repo_root"
echo "已跟踪文件：$total"

# ---------- A 文件名黑名单 ----------
sec "A 凭据类文件名"
name_pat='(^|/)(creds[^/]*\.json|config\.json\.secret|.*\.(pem|key|p12|pfx|keystore|jks|kdbx)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|\.env(\..+)?|keystore\.properties|google-services\.json)$'
a=0
for f in "${files[@]}"; do
  if [[ "$f" =~ $name_pat ]]; then hit "$f"; a=$((a+1)); fi
done
[ "$a" -eq 0 ] && echo "  通过" || block=$((block+a))

# ---------- B 密钥内容 ----------
sec "B 密钥与令牌内容"
key_pat='(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)'
b=0
for f in "${files[@]}"; do
  m=$(grep -nE -m1 --binary-files=without-match "$key_pat" "$f" 2>/dev/null) || continue
  hit "$f:$m"; b=$((b+1))
done
[ "$b" -eq 0 ] && echo "  通过" || block=$((block+b))

# ---------- C 地址与个人路径 ----------
sec "C 内网地址与个人路径（应改为占位符）"
addr_pat='(192\.168\.[0-9]{1,3}\.[0-9]{1,3}|112\.124\.[0-9]{1,3}\.[0-9]{1,3}|(^|[^0-9.])10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|(^|[^0-9.])172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}|/home/[a-z][a-z0-9_-]*(/|\b)|C:\\\\Users\\\\|/Users/[A-Za-z0-9._-]+/)'
c=0
for f in "${files[@]}"; do
  # 允许：已写成 ${EI_LAN_HOST} / ${EI_CLOUD_HOST} / ${HOME} 占位符的行
  # 放行：占位符、示例域名、RFC1918 基址与 CIDR 规则板件（10.0.0.0/8、172.16.0.0/12 这类
  # 网段声明不是真实主机；判据是地址带 /掩码，或本身就是 xx.0.0.0 基址）
  m=$(grep -nE -m1 --binary-files=without-match "$addr_pat" "$f" 2>/dev/null \
      | grep -Ev '\$\{EI_(LAN|CLOUD|DSH)_HOST\}|\$\{HOME\}|example\.com|[0-9]/[0-9]{1,2}|[0-9]\.0\.0\.0' ) || continue
  hit "$f:$m"; c=$((c+1))
done
[ "$c" -eq 0 ] && echo "  通过" || block=$((block+c))

# ---------- D 体积 ----------
sec "D 体积上限"
d=0
while IFS= read -r -d '' f; do
  sz=$(stat -c %s "$f" 2>/dev/null || echo 0)
  if [ "$sz" -gt 5242880 ]; then hit "$f ($((sz/1048576))MB > 5MB)"; d=$((d+1)); fi
done < <(git ls-files -z)
tot=$(git ls-files -z | xargs -0 -r du -cb 2>/dev/null | tail -1 | cut -f1)
tot=${tot:-0}
echo "  合计 $((tot/1048576))MB / 上限 50MB"
[ "$tot" -gt 52428800 ] && { hit "仓库超 50MB"; d=$((d+1)); }
# 单目录分档：任何一个模块（01.01-polaris 这类顶层目录）超过 3MB 就提醒，
# 防止某一模块靠"总量还没到 50MB"偷偷长成巨石。
while IFS= read -r dir; do
  dsz=$(git ls-files -z "$dir" | xargs -0 -r du -cb 2>/dev/null | tail -1 | cut -f1)
  dsz=${dsz:-0}
  if [ "$dsz" -gt 3145728 ]; then hit "$dir 单目录 $((dsz/1048576))MB > 3MB"; d=$((d+1)); fi
done < <(git ls-files | cut -d/ -f1 | sort -u | grep -E '^[0-9]{2}\.[0-9]{2}-')
[ "$d" -eq 0 ] && echo "  通过（单文件 5MB / 单目录 3MB / 合计 50MB）" || block=$((block+d))

# ---------- E 运行态与垃圾文件 ----------
sec "E 运行态与临时文件（不应入库）"
junk_pat='(^|/)(node_modules|__pycache__|\.venv|venv|\.pytest_cache|\.DS_Store)(/|$)|\.(log|bak[^/]*|pyc|tmp|swp)$|(^|/)data/(traces|sessions|cache)/|(^|/)state/[^/]+\.(json|jsonl)$'
e=0
for f in "${files[@]}"; do
  if [[ "$f" =~ $junk_pat ]]; then hit "$f"; e=$((e+1)); fi
done
[ "$e" -eq 0 ] && echo "  通过" || block=$((block+e))

# ---------- F 模块 README 结构（提醒） ----------
sec "F 模块说明件结构（六段）"
f6=0
for dir in */; do
  [[ "$dir" =~ ^[0-9]{2}\.[0-9]{2}- ]] || continue
  r="${dir}README.md"
  if [ ! -f "$r" ]; then printf '  %s缺 README%s\n' "$Y" "$N"; f6=$((f6+1)); continue; fi
  missing=""
  for sec_name in "这是什么" "结构" "怎么跑" "数据与凭据" "实测" "相关"; do
    grep -qE "^#{2,3} *${sec_name}" "$r" || missing="$missing $sec_name"
  done
  [ -n "$missing" ] && { printf '  %s%s → 缺:%s%s\n' "$Y" "${dir%/}" "$missing" "$N"; f6=$((f6+1)); }
done
[ "$f6" -eq 0 ] && echo "  通过" || { if [ "$STRICT" = "1" ]; then block=$((block+f6)); else warn=$((warn+f6)); fi; }

# ---------- G 文件名只用 ASCII ----------
sec "G 文件名只用可打印 ASCII（禁中文、全角、空格）"
g=0
for f in "${files[@]}"; do
  case "$f" in
    *[!\ -~]*|*" "*) hit "$f"; g=$((g+1));;
  esac
done
[ "$g" -eq 0 ] && echo "  通过" || block=$((block+g))

# ---------- 结论 ----------
echo
if [ "$block" -gt 0 ]; then
  printf '%s阻断 %d 项%s，%s提醒 %d 项%s\n' "$R" "$block" "$N" "$Y" "$warn" "$N"
  echo "修复后重试；确需强推可用 git push --no-verify"
  exit 1
fi
printf '%s通过%s（提醒 %d 项）\n' "$G" "$N" "$warn"
exit 0
