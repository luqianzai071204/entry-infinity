#!/usr/bin/env bash
# 把本目录的模板树铺到目标位置，并把 @HOME@ 换成真实家目录。
# 用法： bash deploy.sh [目标目录]       默认 $HOME/02-polaris
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${1:-$HOME/02-polaris}
mkdir -p "$target"
cp -r "$here"/gate "$here"/tools "$here"/index "$here"/service "$here"/paths.py "$target"/
find "$target" -type f \( -name '*.py' -o -name '*.json' \) -print0 \
  | xargs -0 sed -i "s|@HOME@|$HOME|g"
echo "已铺到 $target（@HOME@ 已替换为 $HOME）"
echo "下一步："
echo "  1) 改 $target/gate/rules.json 的 root，指向你的内容库"
echo "  2) python3 $target/tools/scan_linux.py     # 生成文件名全量索引"
echo "  3) python3 $target/service/bin/heartbeat.py --full   # 体检一次"
