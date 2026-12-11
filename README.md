# They exit 0. The result is still wrong.

19 ways a shell command lies to you — each one reproduces in seconds, each one has a check you can paste.

This is a list of commands that **report success while doing the wrong thing**. Not theory: every entry below was hit in real work, and every "Check" line was run.

## The list

### 1. A pipe swallows the exit code

```bash
false | cat; echo "rc=$?"          # rc=0
```

`$?` is `cat`'s status, not `false`'s. Your script reports success because the last command in the pipe was fine.

**Check:** `set -o pipefail`, or read `${PIPESTATUS[0]}` immediately after the pipeline.

### 2. `test -w` says writable, the write still fails

```bash
test -w /path && echo writable
```

`test -w` looks at permission bits, not at whether the filesystem lets you write (read-only mounts, sandbox policy, ACLs).

**Check:** actually write a probe file and delete it, or open with `O_WRONLY` and read the errno.

### 3. `grep` exits 1 for "no match" and 2 for "I broke"

```bash
grep -o 'x' file > /dev/null; echo $?   # 1 = no match
grep -Z file 2>/dev/null;     echo $?   # 2 = bad option
```

Treating every non-zero as "no match" hides a broken invocation.

**Check:** branch on 0/1/2 explicitly; anything ≥2 is an error, not an answer.

### 4. Exit code 0 with empty output

```bash
mytool --query x; echo "rc=$? out=$(mytool --query x | wc -c)"
```

Some tools succeed at "running" even when they produced nothing.

**Check:** assert on the output, not only the status.

### 5. `/dev/tcp` succeeds against anything

```bash
timeout 2 bash -c 'echo > /dev/tcp/10.255.255.1/80' && echo open
```

On some builds this "port check" returns success even with no listener.

**Check:** use a real connect + read, or verify with `nc -z`/`curl` and inspect the error.

### 6. Relative paths resolve against the wrong root

```bash
ls knowledge/LOG.md   # No such file — but it exists under $HOME/.dsh/bot/workspace/
```

A remembered path is not a resolved path. This is the most common way documentation goes stale.

**Check:** always print the absolute path (`realpath`, `pwd -P`) before trusting it.

### 7. `git` in an empty repo returns 409 on blob creation

Creating a blob before the first commit fails on some hosts with a 409 that reads like a permission error.

**Check:** create the initial commit first, then blobs.

### 8. Fine-grained tokens 403 on endpoints the classic token allows

A fine-grained PAT can be valid and still lack the scope an endpoint needs. The 403 says "Forbidden", not "missing scope X".

**Check:** call `GET /user` first; if it returns 200 but your target 403s, it is a scope problem, not an auth problem.

### 9. libgit2-backed `git` ignores your credentials helper

Clients that embed libgit2 (not the git CLI) often do not read `~/.git-credentials`.

**Check:** pass credentials explicitly in the URL or via the client's own auth hook.

### 10. Empty directories vanish from archives

```bash
tar -cf a.tar emptydir/          # the directory is not in the archive
```

Most archive formats store files, not empty directories; a "successful" backup silently loses directory structure.

**Check:** after packing, list the archive and compare entry counts to the source tree.

### 11. `ls -la` gives `.` and `..` a fake mtime and size

```bash
T=$(mktemp -d); touch "$T/file.txt"
ls -la "$T"      # the . and .. lines: Jan  1 00:00, size 0
ls -ld "$T"      # same directory: real mtime, real size
```

On an iOS sandbox (Apple-shipped `ls`), the `.` and `..` entries `ls` constructs while listing a directory show a constant `Jan 1 00:00` and size `0`. `ls` exits 0 and looks fine. `stat` on the same directory returns the real values. Named subdirectories in the same listing are shown correctly — the bug is specific to the dot entries.

This matters because `.` is how people answer "did this directory change, and is it empty?". The line always says *untouched and empty*, which reads as an answer rather than an error.

**Check:** never read a directory's own mtime or size from the `.`/`..` lines. Use `ls -ld <dir>` or a runtime stat:

```bash
node -e 'const s=require("fs").statSync("/path");console.log(s.mtime.toISOString(), s.size)'
```

### 12. `stat -c` echoes unsupported specifiers and exits 0

```bash
stat -c "%Y" file; echo "rc=$?"   # %Y
                                  # rc=0
```

On an iOS sandbox (Apple-shipped `stat`), several common format specifiers are not implemented. Instead of erroring, `stat -c` prints the specifier itself and exits 0.

| Specifier | Expected (GNU) | Got |
|---|---|---|
| `%Y` | mtime as epoch seconds | the literal text `%Y` |
| `%f` | hex mode, e.g. `81a4` | the literal text `%f` |
| `%a` | `644` | `100644` (includes file-type bits) |

Of the common ones, `%a %s %n %U %G %F` work; `%f %Y %y %i %h %X %Z` are echoed verbatim.

`mtime=$(stat -c %Y file)` is the standard shell way to read a timestamp. Here it yields the non-empty string `%Y`, so every downstream "is it set?" check passes. `Number("%Y")` is `NaN`, so any age comparison silently becomes "unknown". And `%a` returning `100644` breaks `[ "$(stat -c %a f)" = "644" ]`.

**Check:** probe a specifier before trusting it, and treat a `%` in the output as "unsupported":

```bash
probe=$(stat -c "%Y" / 2>/dev/null)
case "$probe" in *%*) echo "stat -c %Y unsupported here" >&2 ;; esac
```

For `%a`, mask it: `$(( 0$(stat -c %a f) & 0777 ))` → `644`.

### 13. `touch -t` exits 0 and changes nothing

```bash
touch f; touch -t 202001011200 f; echo "rc=$?"   # rc=0
node -e 'console.log(require("fs").statSync("f").mtime.toISOString())'
# 2026-12-11T16:35:26.456Z — not 2020
```

On an iOS sandbox (Apple-shipped `touch`), the `-t` form is accepted and silently ignored. The same machine honours `-d`:

```bash
touch -d "2020-01-01 12:00" f    # sets 2020-01-01T05:00:00Z (+07 local)
```

So "you cannot set mtime here" is the wrong conclusion — specifically `-t` is dropped. Any test fixture that pins dates with `touch -t` is running against the wall clock.

**Check:** read mtime back after setting it, and prefer `-d`. If the value did not move, the call did nothing.

### 14. `cp -p` preserves mode but drops mtime

```bash
touch src; chmod 600 src; touch -d "2020-01-01 12:00" src
cp -p src dst; echo "rc=$?"     # rc=0
# dst mode: 600 (preserved)   dst mtime: now (lost)
```

`mv` in the same directory preserves both, so this is not the filesystem: `cp -p` does half the job. This is the most deceptive one — the permissions look right, so people stop checking the timestamp.

**Check:** after `cp -p`, compare mtime on both sides, not just mode. Or restore it explicitly: `touch -d "$(date -r src)" dst` — and verify, because `date -r` is not universal either.

### 15. `date +%N` always returns zeros

```bash
date +%N          # 000000000
date +%s%3N       # 1797007068%3N   — %3N echoed literally
```

On an iOS sandbox there is no sub-second precision: `%N` is always nine zeros, and a width modifier like `%3N` is not understood, so it comes back verbatim. `date +%s%N` called twice inside the same second returns the identical string, so timestamps built from it collide.

**Check:** test the digit count before trusting it. For unique ids, use `%s` plus random data, or a runtime clock that actually has sub-second resolution.

### 16. `ln -s` with an absolute target stores a string `readlink` cannot resolve

```bash
cd /tmp/lnkA; ln -s /tmp/lnkA/t.txt absA; echo "rc=$?"   # rc=0
readlink absA       # ../tmp/lnkA/t.txt
readlink -f absA    # /tmp/tmp/lnkA/t.txt  — does not exist
```

`ln` rewrites the absolute target silently: it drops the leading `/`, prepends `../`, and `readlink -f` adds an extra `tmp/` level. The resulting string is not a usable path.

Worse, whether the link itself works depends on the session. Two sessions on the same machine, same command:

| Check | Session A | Session B |
|---|---|---|
| `test -e link` | NO | YES |
| `cat link` rc | 1 | 0 |
| `node readFileSync(link)` | ENOENT | `"hi\n"` |

In one session the link is fully usable and only the `readlink` string is junk; in the other even `node` cannot open it. `readlink` alone cannot tell you which world you are in, and `ln` returned 0 either way.

**Check:** never feed `readlink` output to `ls`/`cat`/`cd`. Prove the link works by opening it in the runtime that will actually read it:

```bash
node -e 'require("fs").readFileSync(process.argv[1]);console.log("ok")' "$link" \
  || echo "link is not readable from here"
```

### 17. `ls` shows symlinks as regular files or directories

```bash
ln -s sub/inner.txt rlink
ls -l rlink        # -rw-r--r--   3 bytes
node -e '...lstat...'  # isSymbolicLink=true  size=13
```

`ls -l` renders the type letter as `-` and uses the size of the file the link points at. A directory link is shown as `d`. And a link with an absolute target can make `ls -l` deny the entry entirely — `ls: No such file or directory`, rc=2 — while `lstat` proves it exists.

`test -L` and a runtime `lstat` agreed with each other on every case; only `ls` disagreed.

**Check:** do not derive type, size, or existence from `ls -l` here:

```bash
[ -L "$p" ] && echo link
node -e 'const fs=require("fs");const s=fs.lstatSync(process.argv[1]);console.log(s.isSymbolicLink(), s.size)' "$p"
```

### 18. `sed -i.bak` edits the file and silently drops the backup

```bash
printf 'old\n' > a.txt
sed -i.bak 's/old/new/' a.txt; echo "rc=$?"   # rc=0
cat a.txt                                      # new  — edited
ls a.txt.bak                                   # No such file
```

On an iOS sandbox the `-i` suffix is accepted and discarded: the file is edited in place, `sed` exits 0, and no backup is written. A script that relies on `-i.bak` to keep "the before version" has zero backups, and only finds out at rollback time.

**Check:** after editing, `[ -e file.bak ]` before you trust it — or copy the file yourself, explicitly.

### 19. `/dev/zero` is an empty regular file

```bash
ls -l /dev/zero                       # -rw-r--r-- 0   (not `c`)
head -c 10 /dev/zero > z.bin; echo $? # 0
wc -c < z.bin                         # 0
```

On an iOS sandbox, `/dev/zero` is a 0-byte regular file rather than a character device, and `/dev/urandom` does not exist at all. `head -c N /dev/zero` succeeds and writes nothing. The same path through Node's `readSync` returns 10 zero bytes, so two runtimes looking at one file disagree.

Filling test data from `/dev/zero` is the standard idiom; here it silently produces an empty file.

**Check:** verify the byte count after generating test data:

```bash
head -c 10 /dev/zero > z.bin
[ "$(wc -c < z.bin)" -eq 10 ] || echo "got an empty file, not 10 zero bytes"
```

## The rule behind all nineteen

> **Assert on the artifact, not on the exit code.**

A command that exits 0 has told you it ran. It has not told you it did the job. Read the output, stat the file, hash the result — then declare success.

## Run the check

```bash
curl -sO https://raw.githubusercontent.com/wuru960429-art/shell-silent-failures/main/check.mjs
node check.mjs
```

It probes the machine for the environment-specific traps above, prints `[TRAP]` / `[ OK ]` / `[SKIP]` per entry, and exits 1 if any trap is present. Everything happens in a temp dir that is removed at the end.

## Contributions welcome

If you have a command that exits 0 while producing the wrong result, open an issue with a reproducible snippet. One entry per issue, please.
