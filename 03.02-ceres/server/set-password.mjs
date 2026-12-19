#!/usr/bin/env node
// 修改本地账户密码（不打印明文）。
//
//   EI_USERNAME=owner EI_NEW_PASSWORD='...' node server/set-password.mjs
//
// 也可通过 stdin 传入新密码，避免进入 shell 历史：
//   printf '%s' '...' | EI_USERNAME=owner node server/set-password.mjs
//
// 设置 EI_ROTATE_SESSIONS=1 可同时让现有登录会话失效。
//
// 写入走服务端共享的 auth.json 锁（server/auth-lock.mjs），避免与网页端的
// 账户改动互相覆盖。

import { randomBytes, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { updateAuthFile } from './auth-lock.mjs';

const dataDir = process.env.EI_DATA_DIR || path.join(process.cwd(), 'data');
const authFile = path.join(dataDir, 'auth.json');
const username = String(process.env.EI_USERNAME || 'owner').trim();
const password = process.env.EI_NEW_PASSWORD || readFileSync(0, 'utf8').trim();

if (password.length < 6) {
  console.error('新密码至少 6 位。');
  process.exit(1);
}

const rotate = process.env.EI_ROTATE_SESSIONS === '1';

try {
  updateAuthFile(authFile, (auth) => {
    const user = auth.users?.find((item) => item.username === username);
    if (!user) throw new Error(`找不到用户：${username}`);

    const salt = randomBytes(16);
    const N = 16384;
    const r = 8;
    const p = 1;
    const keylen = 64;
    const hash = scryptSync(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 });

    user.password = {
      algo: 'scrypt',
      N, r, p, keylen,
      salt: salt.toString('base64'),
      hash: hash.toString('base64'),
    };
    user.passwordUpdatedAt = new Date().toISOString();

    if (rotate) auth.sessionSecret = randomBytes(32).toString('base64url');
  });
} catch (error) {
  console.error(String(error?.message ?? error));
  process.exit(1);
}

console.log(`密码已更新：${username}`);
if (rotate) console.log('所有现有登录会话已失效。');
console.log('固定 API 令牌未变；如需更换，请重新运行 init-auth.mjs（会重建账户）。');
