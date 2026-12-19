#!/bin/bash
set -euo pipefail
python3 "<home>"/chat-v3/hotcopy.py
chown "<user>":"<user>" "<home>"/chat-v3/test/memory-test.sqlite
chmod 644 "<home>"/chat-v3/test/memory-test.sqlite
ls -l "<home>"/chat-v3/test/memory-test.sqlite
