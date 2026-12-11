# They exit 0. The result is still wrong.

10 ways a shell command lies to you — each one reproduces in seconds, each one has a check you can paste.

This is a list of commands that **report success while doing the wrong thing**. Not theory: every entry below was hit in real work, and every "verify" line was run.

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

## The rule behind all ten

> **Assert on the artifact, not on the exit code.**

A command that exits 0 has told you it ran. It has not told you it did the job. Read the output, stat the file, hash the result — then declare success.

## Contributions welcome

If you have a command that exits 0 while producing the wrong result, open an issue with a reproducible snippet. One entry per issue, please.
