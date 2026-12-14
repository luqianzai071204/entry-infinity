#!/usr/bin/env node
// 初始化 Entry Infinity 的本地账户。
//
//   EI_USERNAME=owner EI_UID=owner EI_PASSWORD='...' \
//     node server/init-auth.mjs
//
// 只写入 scrypt 哈希、随机会话密钥和 SHA-256 令牌哈希。
// 明文密码/令牌不会写入 auth.json，也不会被打印。

import { randomBytes, scryptSync, createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const dataDir = process.env.EI_DATA_DIR || path.join(process.cwd(), 'data');
const username = String(process.env.EI_USERNAME || 'owner').trim();
const uid = String(process.env.EI_UID || 'owner').trim();
const password = process.env.EI_PASSWORD || '';

if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) throw new Error('EI_USERNAME 不合法');
if (!/^[0-9]{4,20}$/.test(uid)) throw new Error('EI_UID 必须是 4–20 位数字');
if (password.length < 6) throw new Error('EI_PASSWORD 至少 6 位');

const authFile = path.join(dataDir, 'auth.json');
const tokenFile = path.join(dataDir, `${username}.token`);

if (existsSync(authFile) && process.env.EI_FORCE !== '1') {
  console.error(`已存在 ${authFile}；如需重建请设置 EI_FORCE=1（会作废旧令牌和会话）。`);
  process.exit(1);
}

mkdirSync(dataDir, { recursive: true, mode: 0o700 });

const salt = randomBytes(16);
const N = 16384;
const r = 8;
const p = 1;
const keylen = 64;
const hash = scryptSync(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 });

const token = `ei_${randomBytes(32).toString('base64url')}`;
const tokenHash = createHash('sha256').update(token).digest('hex');
const sessionSecret = randomBytes(32).toString('base64url');

const auth = {
  version: 1,
  sessionSecret,
  users: [{
    username,
    uid,
    role: 'owner',
    password: {
      algo: 'scrypt',
      N, r, p, keylen,
      salt: salt.toString('base64'),
      hash: hash.toString('base64'),
    },
    tokenHash,
    createdAt: new Date().toISOString(),
  }],
};

writeFileSync(authFile, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
chmodSync(authFile, 0o600);
chmodSync(tokenFile, 0o600);

console.log(`账户已创建：${username}（uid ${uid}）`);
console.log(`密码只保存 scrypt 哈希；固定 API 令牌保存在：${tokenFile}`);
console.log('请勿把 auth.json 或令牌文件提交到版本库或发到公开场合。');
