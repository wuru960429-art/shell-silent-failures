#!/usr/bin/env node
// check.mjs — probe the current machine for the silent failures listed in README.md.
// Zero dependencies. Read-only: everything happens in a temp dir that is removed at the end.
//
// Exit code: 0 = every probe ran; 1 = at least one trap was found on this machine.
// A "TRAP" line means: on THIS machine, the command exits 0 and the result is wrong.

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ssf-check-'));
let traps = 0, clean = 0, skipped = 0;

function sh(cmd, cwd = T) {
  try {
    const out = execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { rc: 0, out: out ?? '' };
  } catch (e) {
    return { rc: e.status ?? -1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

function trap(id, name, detail) {
  traps++;
  console.log(`[TRAP] #${id} ${name}\n       ${detail}`);
}
function fine(id, name, detail) {
  clean++;
  console.log(`[ OK ] #${id} ${name}${detail ? '\n       ' + detail : ''}`);
}
function skip(id, name, why) {
  skipped++;
  console.log(`[SKIP] #${id} ${name} — ${why}`);
}

// #11 ls -la gives `.` and `..` a fake mtime and size
{
  const d = path.join(T, 'd11');
  fs.mkdirSync(d);
  const { out } = sh(`ls -la "${d}"`);
  const dot = out.split('\n').find(l => /\s\.$/.test(l)) || '';
  if (/Jan\s+1\s+00:00/.test(dot)) trap(11, 'ls -la fakes mtime for . and ..', dot.trim());
  else fine(11, 'ls -la shows real mtime for . and ..');
}

// #12 stat -c echoes unsupported specifiers
{
  const f = path.join(T, 'f12');
  fs.writeFileSync(f, 'x');
  const { rc, out } = sh(`stat -c "%Y" "${f}"`);
  if (rc === 0 && /%Y/.test(out)) trap(12, 'stat -c %Y returns the literal %Y', `rc=${rc} out=${out.trim()}`);
  else if (rc === 0) fine(12, 'stat -c %Y returns a real timestamp');
  else skip(12, 'stat -c %Y', `stat unavailable or failed (rc=${rc})`);
}

// #13 touch -t exits 0 and changes nothing
{
  const f = path.join(T, 'f13');
  fs.writeFileSync(f, 'x');
  const before = fs.statSync(f).mtimeMs;
  const { rc } = sh(`touch -t 202001011200 "${f}"`);
  const after = fs.statSync(f).mtimeMs;
  if (rc === 0 && Math.abs(after - before) < 2000) trap(13, 'touch -t is silently ignored', `rc=${rc}, mtime unchanged`);
  else fine(13, 'touch -t sets mtime');
}

// #14 cp -p preserves mode but drops mtime
{
  const src = path.join(T, 'f14src'), dst = path.join(T, 'f14dst');
  fs.writeFileSync(src, 'x');
  fs.chmodSync(src, 0o600);
  const { rc: t } = sh(`touch -d "2020-01-01 12:00" "${src}"`);
  const srcM = fs.statSync(src).mtimeMs;
  const { rc } = sh(`cp -p "${src}" "${dst}"`);
  const dstM = fs.statSync(dst).mtimeMs;
  if (rc === 0 && t === 0 && Math.abs(dstM - srcM) > 60000) trap(14, 'cp -p drops mtime', `src=${new Date(srcM).toISOString()} dst=${new Date(dstM).toISOString()}`);
  else fine(14, 'cp -p keeps mtime');
}

// #15 date +%N always zeros
{
  const { rc, out } = sh('date +%N');
  const { out: out2 } = sh('date +%s%3N');
  if (rc === 0 && /^0+$/.test(out.trim())) trap(15, 'date +%N has no sub-second precision', `+%N=${out.trim()} +%s%3N=${out2.trim()}`);
  else fine(15, 'date +%N gives real nanoseconds');
}

// #16 ln -s with an absolute target stores a rewritten string
{
  const d = path.join(T, 'd16');
  fs.mkdirSync(d);
  const target = path.join(d, 't.txt');
  fs.writeFileSync(target, 'hi');
  const link = path.join(d, 'absA');
  const { rc } = sh(`ln -s "${target}" "${link}"`);
  const { rc: rrc, out: rl } = sh(`readlink "${link}"`);
  if (rc === 0 && rrc === 0 && rl.trim() !== target) {
    const { out: resolves } = sh(`readlink -f "${link}"`);
    trap(16, 'ln -s rewrites an absolute target', `wanted=${target} stored=${rl.trim()} readlink-f=${resolves.trim()}`);
  } else fine(16, 'ln -s stores the absolute target unchanged');
}

// #17 ls mislabels symlinks
{
  const d = path.join(T, 'd17');
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'target.txt'), 'hi');
  const link = path.join(d, 'l17');
  sh(`ln -s target.txt "${link}"`);
  const lsOut = sh(`ls -l "${link}"`).out;
  const lst = fs.lstatSync(link);
  const typ = lsOut.trim()[0];
  if (lst.isSymbolicLink() && typ !== 'l') trap(17, 'ls -l shows a symlink as a regular file', lsOut.trim());
  else fine(17, 'ls -l labels the symlink as l');
}

// #18 sed -i.bak drops the backup
{
  const f = path.join(T, 'a18.txt');
  fs.writeFileSync(f, 'old\n');
  const { rc } = sh(`sed -i.bak 's/old/new/' "${f}"`);
  if (rc === 0 && !fs.existsSync(f + '.bak')) trap(18, 'sed -i.bak wrote no backup', `rc=${rc}, ${path.basename(f)}.bak missing`);
  else if (rc === 0) fine(18, 'sed -i.bak creates the backup');
  else skip(18, 'sed -i.bak', `sed failed (rc=${rc})`);
}

// #19 /dev/zero is an empty regular file
{
  if (!fs.existsSync('/dev/zero')) {
    skip(19, '/dev/zero', 'path does not exist');
  } else {
    const st = fs.statSync('/dev/zero');
    const z = path.join(T, 'z19.bin');
    const { rc } = sh(`head -c 10 /dev/zero > "${z}"`);
    const got = fs.statSync(z).size;
    if (!st.isCharacterDevice() || got !== 10) trap(19, '/dev/zero is not an infinite zero stream', `isChar=${st.isCharacterDevice()} size=${st.size} head-c-10-got=${got} bytes (rc=${rc})`);
    else fine(19, '/dev/zero behaves as a character device');
  }
}

// #5 /dev/tcp succeeds against a dead address
{
  if (!fs.existsSync('/dev/tcp') && !fs.existsSync('/dev')) {
    skip(5, '/dev/tcp', 'no /dev/tcp here');
  } else {
    const { rc } = sh(`timeout 3 bash -c 'echo > /dev/tcp/10.255.255.1/81' 2>/dev/null`);
    if (rc === 0) trap(5, '/dev/tcp reports open on a dead address', 'connect to 10.255.255.1:81 returned 0');
    else fine(5, '/dev/tcp fails on a dead address as expected');
  }
}

console.log(`\n### CHECK ${traps > 0 ? 'TRAP' : 'CLEAN'} — traps=${traps} ok=${clean} skipped=${skipped}`);
fs.rmSync(T, { recursive: true, force: true });
process.exit(traps > 0 ? 1 : 0);
