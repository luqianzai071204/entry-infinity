#!/bin/bash
set -u
echo '=== DSH version ==='
/usr/bin/dsh --version 2>&1 | head -4
echo '=== DSH headless help ==='
timeout 8 /usr/bin/dsh headless --help 2>&1 | head -60 || true
echo '=== DSH profiles ==='
ls -la "<home>"/.dsh/profiles 2>/dev/null || true
find "<home>"/.dsh/profiles -maxdepth 2 -type f -printf '%p\n' 2>/dev/null | head -20 || true
echo '=== CLI files ==='
find "<user-home>"/.local/share/doubao_cli -maxdepth 5 -name doubao -printf '%p -> %l\n' 2>/dev/null | head -10 || true
ls -la "<user-home>"/.local/share/doubao_cli/app 2>/dev/null || true
echo '=== CLI version/help (as "<user>") ==='
CLI_BIN=$(find "<user-home>"/.local/share/doubao_cli -maxdepth 5 -type f -name doubao 2>/dev/null | head -1)
echo "CLI_BIN=$CLI_BIN"
if [ -n "$CLI_BIN" ]; then
  sudo -u "<user>" env HOME="<user-home>" TERM=dumb "$CLI_BIN" --version 2>&1 | head -5 || true
  sudo -u "<user>" env HOME="<user-home>" TERM=dumb "$CLI_BIN" --help 2>&1 | head -80 || true
fi
echo '=== CLI package ==='
find "<user-home>"/.local/share/doubao_cli -maxdepth 3 -name package.json -print 2>/dev/null | head -5 | while read f; do echo "--- $f"; head -20 "$f"; done
