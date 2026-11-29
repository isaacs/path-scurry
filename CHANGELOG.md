# churnge loog

## 4.1

- Add `path.readdirLazySync()` and `path.readdirLazyCB()`. They
  return a `DirEntries` object, which has the name and type of
  each entry, and makes a `Path` object for an entry only on
  request.
- Fix: two reads of one directory that overlap no longer add each
  entry two times.

## 4.0

- Remove `stream()` and `streamSync()`, and the `minipass`
  dependency. Use `iterate()` and `iterateSync()` instead, or
  `Readable.from(pw.iterate())` to get a stream.
- `iterate()` returns an `AsyncIterableIterator` instead of an
  `AsyncGenerator`. The walk starts on the first call to `next()`.
- Add `iterateBatches()`, an async iterator that gives an array
  of all the entries that are ready at each step.
- `iterateSync()` returns an `IterableIterator` instead of a
  `Generator`, and is about 3 times as fast on a warm cache.
- Remove the `lru-cache` dependency. `ChildrenCache` is no longer
  an `LRUCache`, and `ResolveCache` is removed.
- `childrenCacheSize` is the number of directories that always
  keep their child entries. Up to twice this number can keep them.
- `readdir()` and the walk methods return entries in the order
  that the file system gives them, instead of the reverse order.
- Reading a directory of `n` entries takes `O(n)` time instead of
  `O(n^2)`.
- A directory with 16 or more entries finds a child by name with
  an index, so `resolve()` of many paths in one large directory
  takes linear time.
- `Path` objects are smaller. `path.root`, `path.roots`,
  `path.nocase`, `path.sep`, and `path.splitSep` are read-only
  getters. The `Path` constructor is `(name, type, parent,
  fullpath)`, and `path.newChild()` takes `(name, type, fullpath)`.
  `PathOpts` only has `relative` and `relativePosix`.
  `path.childrenCache()` is removed.
- The `dirs` argument of `path.shouldWalk()` is optional. Walks
  only track the directories that they found when `follow` is set.
- Unicode normalization results are no longer cached. Names that
  are all ASCII skip normalization.

## 3.0

- Make `cwd.resolve('/')` return the drive root of the cwd on
  Windows, instead of new root named `/`.
- On Windows, long paths like `//?/UNC/host/share/x` are the same
  Path as `//host/share/x`, and `//?/c:/x` is the same as `c:/x`,
  for `resolve()` and for the `cwd`. So `fullpath()` returns the
  short form. `//host/share` is the same root as `//host/share/`.
- On Windows, a new root for another drive or UNC share uses the
  same `fs` methods as the rest of the PathScurry, instead of the
  default `fs`.

## 2.0

- Require node `20` or `>=22`

## 1.11

- Add `path.isCWD`, correctly report relative paths of entries
  when the root is the cwd.

## 1.10

- fixes for the `Dirent` type changes in node 20
- correctly readlink() when in multiply-nested symlink dirs
- update Minipass to v7
- add getType(), isType() methods

## 1.9

- Add `path` for compatibility with Node v20 Dirent
- Correctly readlink() in multiply nested symlink directories

## 1.8

- add `PathScurry.chdir` method

## 1.7

- Add `Path.fullpathPosix()`, `Path.relativePosix()`,
  `PathScurry.resolvePosix()`, `PathScurry.relativePosix()`, for
  getting posix style paths on Windows.

## 1.6

- Allow overriding the default fs with custom methods
- make Stats fields available after lstat()
- add depth() method
- add declarationMap to tsconfig

## 1.5

- support file:// url as cwd
- handle in-flight readdirCB, readdir

## 1.4

- add isNamed() for case and unicode normalization

## 1.3

- expose calledReaddir, isENOENT, and canReadlink methods

## 1.2.0

- Add Path.relative(), PathScurry.relative()

## 1.1

- Properly limit return value types based on withFileTypes
- Benchmarks take too long for GHA, sadly
- correct benchmark link, provide output while generating
- run benchmarks as part of docs build
- Support calling blah({opts}) to operate on cwd

## 1.0.0

- Initial version
