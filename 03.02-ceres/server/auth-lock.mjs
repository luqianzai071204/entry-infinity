// Shared cross-process lock and atomic update for auth.json.
//
// The web server and the standalone helpers (set-password.mjs) both rewrite
// this file. An unlocked read-modify-write cycle lets two writers drop each
// other's changes, which can resurrect a disabled account or silently lose a
// password reset, so every mutation goes through here.

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const LOCK_TIMEOUT_MS = 5000;
// A live holder is never preempted: it may simply be slow, and letting it resume
// after another writer committed would overwrite that writer's change. A lock
// whose recorded pid is gone is reclaimed immediately; one whose pid looks alive
// only after this long, which means the pid was reused.
const PID_REUSE_GRACE_MS = 600000;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleep(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function readLockToken(lockFile) {
  try {
    const [pid, token] = fs.readFileSync(lockFile, 'utf8').trim().split(/\s+/);
    return { pid: Number(pid), token };
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Reclaim a lock only when its owner is provably gone. rename is atomic, so
// exactly one contender wins and a successor's fresh lock is never unlinked by
// a loser.
function reclaimStaleLock(lockFile) {
  let stat;
  try {
    stat = fs.statSync(lockFile);
  } catch {
    return true;
  }
  const holder = readLockToken(lockFile);
  if (holder && Number.isInteger(holder.pid) && holder.pid > 0) {
    if (pidAlive(holder.pid) && Date.now() - stat.mtimeMs <= PID_REUSE_GRACE_MS) return false;
  } else if (Date.now() - stat.mtimeMs <= LOCK_TIMEOUT_MS) {
    // Lock file exists but is not written yet; give the creator a moment.
    return false;
  }
  const tomb = `${lockFile}.stale.${process.pid}.${randomUUID()}`;
  try {
    fs.renameSync(lockFile, tomb);
  } catch {
    return false;
  }
  try {
    fs.unlinkSync(tomb);
  } catch {
    // best effort; the tombstone only wastes an inode
  }
  return true;
}

// Create an exclusive lock file next to auth.json and return its release
// function. Ownership is tracked by pid plus a random token, and release is
// guarded by the inode so a reclaimed holder can never remove its successor.
export function acquireAuthLock(authFile) {
  const lockFile = `${authFile}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    const token = randomUUID();
    let fd;
    try {
      fd = fs.openSync(lockFile, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      fd = undefined;
    }
    if (fd !== undefined) {
      let ino;
      try {
        fs.writeSync(fd, `${process.pid} ${token}\n`);
        fs.fsyncSync(fd);
        ino = fs.fstatSync(fd).ino;
      } catch (error) {
        try {
          fs.closeSync(fd);
        } catch {
          // already closed
        }
        try {
          fs.unlinkSync(lockFile);
        } catch {
          // already gone
        }
        throw error;
      }
      return () => {
        try {
          fs.closeSync(fd);
        } catch {
          // already closed
        }
        let current;
        try {
          current = fs.statSync(lockFile);
        } catch {
          return;
        }
        // Another process may have reclaimed the lock and created its own.
        if (current.ino !== ino) return;
        const holder = readLockToken(lockFile);
        if (holder && holder.token !== token) return;
        try {
          fs.unlinkSync(lockFile);
        } catch {
          // already released
        }
      };
    }
    if (reclaimStaleLock(lockFile)) continue;
    if (Date.now() > deadline) throw new Error('账户文件正被其他进程修改，请稍后重试。');
    sleep(25);
  }
}

// Read, mutate and atomically replace auth.json while holding the lock.
// `mutate` may throw to abort without writing.
export function updateAuthFile(authFile, mutate) {
  const release = acquireAuthLock(authFile);
  try {
    const auth = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    const result = mutate(auth);
    const temporary = `${authFile}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, authFile);
    return result;
  } finally {
    release();
  }
}
