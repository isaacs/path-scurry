import * as fs from 'fs'
import { lstatSync, readdirSync, writeFileSync, type Stats } from 'fs'
import type * as fsp from 'fs/promises'
import { lstat } from 'fs/promises'
import { basename, relative, resolve, win32 } from 'path'
import { rimrafSync } from 'rimraf'
import {
  assert,
  beforeAll,
  cleanup,
  describe,
  mockImport,
  test,
} from 'ubqtest'
import { pathToFileURL } from 'url'
import { normalizePaths } from './fixtures/normalize-paths.js'
import { symlink, testdir } from './fixtures/testdir.js'

import {
  DirEntries,
  type FSOption,
  Path,
  type PathBase,
  PathPosix,
  PathScurry,
  PathScurryDarwin,
  PathScurryPosix,
  PathScurryWin32,
  PathWin32,
  type WalkOptions,
} from '../src/index.js'

// Snapshots must not have the path of the project in them.
const norm = (o: unknown) =>
  normalizePaths(o, { [process.cwd()]: '{CWD}' })

test('win32 drive-relative paths resolve from the current directory', () => {
  const scurry = new PathScurryWin32('C:\\foo\\bar')
  const cases: [string, string][] = [
    ['C:x', 'C:\\foo\\bar\\x'],
    ['c:x', 'C:\\foo\\bar\\x'],
    ['C:', 'C:\\foo\\bar'],
    ['C:..', 'C:\\foo'],
    ['C:x\\y', 'C:\\foo\\bar\\x\\y'],
    ['C:x/y', 'C:\\foo\\bar\\x\\y'],
    ['C:d:x', 'C:\\foo\\bar\\d:x'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(scurry.cwd.resolve(input).fullpath(), expected, input)
    assert.equal(scurry.cwd.resolve(input).root, scurry.root, 'same root')
    assert.equal(scurry.resolve(input), expected, input)
    assert.equal(
      scurry.resolvePosix(input),
      '//?/' + expected.replaceAll('\\', '/'),
    )
  }
  assert.equal(
    scurry.cwd.resolve('C:'),
    scurry.cwd,
    'same cached directory',
  )
  assert.equal(
    scurry.cwd.resolve('C:x'),
    scurry.cwd.child('x'),
    'same cached child',
  )
  const child = scurry.cwd.child('child')
  assert.equal(
    child.resolve('c:x'),
    child.child('x'),
    'relative to this Path',
  )
  const otherDrive = win32.resolve(scurry.cwd.fullpath(), 'D:x')
  assert.equal(scurry.cwd.resolve('D:x').fullpath(), otherDrive)
})

test('win32 device roots keep the separator before children', () => {
  const scurry = new PathScurryWin32('C:\\foo\\bar')
  const cases: [string, string][] = [
    ['\\\\.\\pipe\\x', '\\\\.\\PIPE\\x'],
    ['//./pipe/x', '\\\\.\\PIPE\\x'],
    ['\\\\.\\pipe\\a\\b', '\\\\.\\PIPE\\a\\b'],
    ['\\\\.\\C:\\x', '\\\\.\\C:\\x'],
    ['\\\\?\\Volume{1234}\\x', '\\\\?\\VOLUME{1234}\\x'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(scurry.cwd.resolve(input).fullpath(), expected, input)
    assert.equal(scurry.resolve(input), expected, input)
  }
  // the root itself is the same entry with or without a trailing separator
  const pipe = scurry.cwd.resolve('\\\\.\\pipe\\x')
  assert.equal(scurry.cwd.resolve('\\\\.\\pipe'), pipe.root)
  assert.equal(scurry.cwd.resolve('\\\\.\\pipe\\'), pipe.root)
  assert.equal(pipe.root.fullpath(), '\\\\.\\PIPE\\')
  assert.equal(scurry.dirname('\\\\.\\pipe\\x'), '\\\\.\\PIPE\\')
  // and as a cwd
  const inPipe = new PathScurryWin32('\\\\.\\pipe\\x')
  assert.equal(inPipe.cwd.fullpath(), '\\\\.\\PIPE\\x')
  assert.equal(inPipe.cwd.resolve('\\\\.\\pipe\\x'), inPipe.cwd)
})

test('drive-relative paths retain cwd after ancestor cache eviction', () => {
  const scurry = new PathScurryWin32('C:\\foo\\bar', {
    childrenCacheSize: 3,
  })
  for (let i = 0; i < 10; i++) scurry.root.child(`s${i}`).child('x')
  assert.equal(scurry.cwd.resolve('C:'), scurry.cwd)
  assert.equal(scurry.relative('C:'), '')
  assert.equal(scurry.relative('C:x'), 'x')
})

test('win32 drive-relative arguments use path.resolve semantics', () => {
  const cwd = 'C:\\foo\\bar'
  const scurry = new PathScurryWin32(cwd)
  const cases = [
    ['sub', 'C:x'],
    ['C:sub', 'child'],
    ['C:sub', 'C:x'],
    ['C:sub', 'c:x', '..', 'leaf'],
    ['C:sub', '/absolute', 'leaf'],
    ['C:sub', 'D:\\other', 'child'],
    ['D:\\other', 'C:x'],
    ['C:sub', 'D:x'],
    ['C:', '', '.'],
    ['C:..', 'leaf'],
  ]
  for (const paths of cases) {
    const expected = win32
      .resolve(cwd, ...paths)
      .replace(/^[a-z]:/i, drive => drive.toUpperCase())
    // Exercise repeated calls too: cache keys must keep distinct inputs apart.
    for (let run = 0; run < 2; run++) {
      assert.equal(
        scurry.resolve(...paths),
        expected,
        JSON.stringify(paths),
      )
      assert.equal(
        scurry.resolvePosix(...paths),
        '//?/' + expected.replaceAll('\\', '/'),
        'posix ' + JSON.stringify(paths),
      )
    }
  }
  scurry.chdir('nested')
  assert.equal(
    scurry.resolve('C:x'),
    'C:\\foo\\bar\\nested\\x',
    'after chdir',
  )
})

describe('platform-specific', () => {
  const { platform, cwd } = process
  const patchCwd = {
    win32: () => {
      return 'c:\\some\\path'
    },
    posix: () => {
      return '/some/path'
    },
  }

  const setPlatform = (value: string = platform) => {
    Object.defineProperty(process, 'platform', {
      value,
      configurable: true,
      enumerable: true,
    })
  }

  const setCWD = (value?: string) => {
    if (value === undefined) {
      Object.defineProperty(process, 'cwd', {
        value: cwd,
        configurable: true,
        enumerable: true,
      })
    } else {
      Object.defineProperty(process, 'cwd', {
        value: value === 'win32' ? patchCwd.win32 : patchCwd.posix,
        configurable: true,
        enumerable: true,
      })
    }
  }

  test('default (no override)', () => {
    if (platform === 'win32') {
      assert.equal(PathScurry, PathScurryWin32, 'expect windows Scurry')
      assert.equal(Path, PathWin32, 'expect windows path')
    } else if (platform === 'darwin') {
      assert.equal(PathScurry, PathScurryDarwin, 'expect darwin Scurry')
      assert.equal(Path, PathPosix, 'expect posix path')
    } else {
      assert.equal(PathScurry, PathScurryPosix, 'expect posix')
      assert.equal(Path, PathPosix, 'expect posix path')
    }
  })

  test('force windows', async () => {
    cleanup(() => setPlatform())
    setPlatform('win32')
    const { PathScurry, PathScurryWin32, Path, PathWin32 } =
      await mockImport(() => import('../src/index.js'), [], {
        fresh: true,
      })
    cleanup(() => setCWD())
    setCWD('win32')
    assert.equal(PathScurry, PathScurryWin32, 'expect windows Scurry')
    assert.equal(Path, PathWin32, 'expect windows path')
    const pw = new PathScurry()
    assert.equal(pw.nocase, true, 'nocase on PathScurry')
    assert.equal(pw.cwd.nocase, true, 'nocase on Path')
    assert.equal(pw.resolve(), 'C:\\some\\path')
    assert.equal(pw.resolvePosix(), '//?/C:/some/path')
    assert.equal(pw.relative('c:/some/path/a/b'), 'a\\b')
    assert.equal(pw.relative('c:/some/a/b'), '..\\a\\b')
    assert.equal(pw.relative('/a/b'), 'C:\\a\\b')
    assert.equal(pw.relativePosix('c:/some/path/a/b'), 'a/b')
    assert.equal(pw.relativePosix('c:/some/a/b'), '../a/b')
    assert.equal(pw.relativePosix('/a/b'), '//?/C:/a/b')
    assert.equal(pw.cwd.fullpath(), 'C:\\some\\path')
    assert.equal<string | undefined>(
      pw.cwd.parentPath,
      pw.cwd.parent?.fullpath(),
    )
    assert.equal(pw.cwd.root.parentPath, pw.cwd.root.fullpath())
    assert.equal(pw.cwd.fullpathPosix(), '//?/C:/some/path')
    assert.equal(pw.cwd.getRoot('\\\\?\\c:\\'), pw.root)
    assert.equal(pw.cwd.getRoot('C:\\'), pw.root)
    assert.equal(pw.resolve('/'), 'C:\\')
    assert.equal(pw.cwd.resolve('/'), pw.root)
    // long UNC paths are the same as short ones
    const unc = pw.cwd.resolve('//host/share/x')
    assert.equal(unc.fullpath(), '\\\\HOST\\SHARE\\x')
    assert.equal(pw.cwd.resolve('\\\\?\\UNC\\host\\share\\x'), unc)
    assert.equal(pw.cwd.resolve('//?/unc/Host/SHARE/x'), unc)
    assert.equal<PathBase | undefined>(
      pw.cwd.resolve('//?/UNC/host/share/a/../../x'),
      unc.parent?.child('x'),
    )
    assert.equal(pw.cwd.resolve('\\\\host\\share'), unc.root)
    assert.equal(pw.cwd.resolve('//?/UNC/host/share'), unc.root)
    assert.equal(pw.cwd.resolve('//?/c:/x'), pw.root.child('x'))
    for (const cwd of [
      '\\\\?\\UNC\\host\\share\\a',
      '//?/unc/host/share/a',
    ]) {
      const pl = new PathScurry(cwd)
      assert.equal(pl.cwd.fullpath(), '\\\\HOST\\SHARE\\a')
      assert.equal(pl.cwd.resolve('//host/share/a'), pl.cwd)
    }
    const pd = new PathScurry('\\\\?\\C:\\a')
    assert.equal(pd.cwd.fullpath(), 'C:\\a')
    assert.equal(pd.cwd.resolve('C:/a'), pd.cwd)
    assert.equal(pw.cwd.resolve('\\a'), pw.root.child('a'))
    const d = pw.cwd.resolve('d:/x')
    assert.equal(d.resolve('/y').fullpath(), 'D:\\y')
    assert.equal(pw.resolvePosix('/'), '//?/C:/')
    assert.equal(pw.resolve('foo'), 'C:\\some\\path\\foo')
    assert.equal(pw.resolvePosix('foo'), '//?/C:/some/path/foo')
    assert.equal(
      pw.resolve('foo', '//x/y/some/absolute/path'),
      '\\\\X\\Y\\some\\absolute\\path',
    )
    assert.equal(
      pw.resolvePosix('foo', '//x/y/some/absolute/path'),
      '//X/Y/some/absolute/path',
    )
    assert.equal(pw.dirname(pw.root), 'C:\\')
    assert.equal(
      pw.resolve('foo', '//?/y:/some/absolute/path'),
      'Y:\\some\\absolute\\path',
    )
    assert.equal(
      pw.resolvePosix('foo', '//?/y:/some/absolute/path'),
      '//?/Y:/some/absolute/path',
    )
    assert.equal(
      pw.resolve('d:\\x/y\\z\\a/../', '', '.', './/b'),
      'D:\\x\\y\\z\\b',
    )
    assert.equal(
      pw.resolvePosix('d:\\x/y\\z\\a/../', '', '.', './/b'),
      '//?/D:/x/y/z/b',
    )
    assert.equal(pw.cwd.resolve('//?/C:/some/PATH'), pw.cwd)
    assert.equal(pw.resolve('//?/D:/X/y\\z\\a/../B'), 'D:\\x\\y\\z\\b')
    assert.equal(
      pw.resolvePosix('//?/D:/X/y\\z\\a/../B'),
      '//?/D:/x/y/z/b',
    )
    assert.equal(pw.resolve('//prp1/'), 'C:\\prp1')
    assert.equal(pw.resolvePosix('//prp1/'), '//?/C:/prp1')
    assert.equal(pw.cwd.resolve('../../../../../../../'), pw.root)
    pw.chdir(pw.root)
    assert.equal(pw.relativePosix('C:/some'), 'some')
    assert.equal(pw.relative('C:/some/PATH'), 'some\\path')
    assert.equal(pw.relativePosix('C:/some/PATH'), 'some/path')
    assert.equal(new PathScurry('/prp2').cwd.fullpath(), 'C:\\prp2')
    assert.equal(new PathScurry('\\prp3').resolve(), 'C:\\prp3')
    assert.equal(new PathScurry('\\prp3').resolvePosix(), '//?/C:/prp3')
  })

  test('force darwin', async () => {
    cleanup(() => setPlatform())
    setPlatform('darwin')
    const { PathScurry, PathScurryDarwin, Path, PathPosix } =
      await mockImport(() => import('../src/index.js'), [], {
        fresh: true,
      })
    cleanup(() => setCWD())
    setCWD('posix')
    assert.equal(PathScurry, PathScurryDarwin, 'expect darwin Scurry')
    assert.equal(Path, PathPosix, 'expect posix path')
    const pw = new PathScurry()
    assert.equal(pw.nocase, true, 'nocase on PathScurry')
    assert.equal(pw.cwd.nocase, true, 'nocase on Path')
    assert.equal(pw.cwd.fullpath(), '/some/path')
    assert.equal(pw.cwd.fullpathPosix(), '/some/path')
    assert.equal(pw.relative('/some/path/a/b'), 'a/b')
    assert.equal(pw.relative('/some/a/b'), '../a/b')
    assert.equal(pw.relative('/a/b'), '/a/b')
    assert.equal(pw.relativePosix('/some/path/a/b'), 'a/b')
    assert.equal(pw.relativePosix('/some/a/b'), '../a/b')
    assert.equal(pw.relativePosix('/a/b'), '/a/b')
    assert.equal(pw.dirname(pw.root), '/')
    assert.equal(pw.resolve('foo'), '/some/path/foo')
    assert.equal(pw.resolvePosix('foo'), '/some/path/foo')
    assert.equal(pw.cwd.resolve('../../../../../../../'), pw.root)
    assert.equal(
      pw.resolve('foo', '//x/y/some/absolute/path'),
      '/x/y/some/absolute/path',
    )
    assert.equal(
      pw.resolvePosix('foo', '//x/y/some/absolute/path'),
      '/x/y/some/absolute/path',
    )
    assert.equal(pw.cwd.resolve('foo'), pw.cwd.resolve('x/../FOO'))
    pw.chdir(pw.root)
    assert.equal(pw.relativePosix('/some'), 'some')
    assert.equal(pw.relative('/some/PATH'), 'some/path')
    assert.equal(pw.relativePosix('/some/PATH'), 'some/path')
  })

  test('force posix', async () => {
    cleanup(() => setPlatform())
    setPlatform('posix')
    const { PathScurry, PathScurryPosix, Path, PathPosix } =
      await mockImport(() => import('../src/index.js'), [], {
        fresh: true,
      })
    cleanup(() => setCWD())
    setCWD('posix')
    assert.equal(PathScurry, PathScurryPosix, 'expect posix Scurry')
    assert.equal(Path, PathPosix, 'expect posix path')
    const pw = new PathScurry()
    assert.equal(pw.cwd.fullpath(), '/some/path')
    assert.equal(pw.resolve('foo'), '/some/path/foo')
    assert.equal(pw.resolvePosix('foo'), '/some/path/foo')
    assert.equal(pw.nocase, false, 'nocase on PathScurry')
    assert.equal(pw.cwd.nocase, false, 'nocase on Path')
    assert.equal(pw.cwd.fullpath(), '/some/path')
    assert.equal(pw.resolve('foo'), '/some/path/foo')
    assert.equal(pw.resolvePosix('foo'), '/some/path/foo')
    assert.equal(pw.cwd.resolve('../../../../../../../'), pw.root)
    assert.equal(pw.cwd.resolve('foo'), pw.cwd.resolve('x/../foo'))
    assert.notEqual(pw.cwd.resolve('foo'), pw.cwd.resolve('x/../FOO'))
    pw.chdir(pw.root)
    assert.equal(pw.relativePosix('/some'), 'some')
    assert.equal(pw.relative('/some/PATH'), 'some/PATH')
    assert.equal(pw.relativePosix('/some/PATH'), 'some/PATH')
  })
})

test('readlink', async () => {
  const dir = testdir({
    hello: 'world',
    link: symlink('./hello'),
    dirlink: symlink('dir'),
    dir: {
      link: symlink('../hello'),
    },
    another: {
      file: 'f',
    },
  })
  const pw = new PathScurry(dir)
  const wft = { withFileTypes: true }
  assert.equal(await pw.readlink('link', wft), pw.cwd.resolve('hello'))
  assert.equal(pw.readlinkSync('link', wft), pw.cwd.resolve('hello'))
  assert.equal(pw.readlinkSync('dir/link'), resolve(dir, 'hello'))
  assert.equal(await pw.readlink('dir/link'), resolve(dir, 'hello'))

  assert.equal(pw.readlinkSync('dirlink/link'), resolve(dir, 'hello'))
  assert.equal(await pw.readlink('dirlink/link'), resolve(dir, 'hello'))

  // root is never a symlink
  assert.equal(await pw.readlink('/'), undefined)
  assert.equal(pw.readlinkSync('/'), undefined)

  // calling without a path reads cwd
  const onLink = new PathScurry(dir + '/dir/link')
  const withFileTypes = true
  assert.equal(await onLink.readlink(), resolve(dir, 'hello'))
  assert.equal(
    onLink.readlinkSync({ withFileTypes })?.fullpath(),
    resolve(dir, 'hello'),
  )
  assert.equal(
    (await onLink.readlink({ withFileTypes }))?.fullpath(),
    resolve(dir, 'hello'),
  )

  assert.equal(
    await pw.cwd.resolve('link').readlink(),
    pw.cwd.resolve('hello'),
  )
  assert.equal(
    await pw.cwd.resolve('dir/link').readlink(),
    pw.cwd.resolve('hello'),
  )
  assert.equal(
    pw.cwd.resolve('link').readlinkSync(),
    pw.cwd.resolve('hello'),
  )
  assert.equal(
    pw.cwd.resolve('dir/link').readlinkSync(),
    pw.cwd.resolve('hello'),
  )

  assert.equal(await pw.readlink('hello'), undefined)
  assert.equal(pw.readlinkSync('dir'), undefined)
  assert.equal(await pw.readlink('e/no/ent'), undefined)
  assert.equal(pw.readlinkSync('no/ent/e'), undefined)

  assert.equal(await pw.readlink('hello/e/not/dir'), undefined)
  assert.equal(pw.readlinkSync('hello/also/not/dir'), undefined)

  // a thing we know is not a symlink
  pw.lstatSync('another/file')
  assert.equal(pw.readlinkSync('another/file'), undefined)

  // a nested thing, and then we have to mark its parent as enoent
  assert.equal(pw.lstatSync('nope/a/b/c/d/e/f'), undefined)
  assert.equal(pw.cwd.resolve('nope/a/b/c/d/e/f').isENOENT(), true)
  assert.equal(pw.cwd.resolve('nope').isUnknown(), true)
  assert.equal(pw.lstatSync('nope'), undefined)
})

test('lstat', async () => {
  const td = testdir({
    exists: 'yep',
    notadir: 'ok',
    alsonotdir: 'also ok',
    dir: {},
    link: symlink('exists'),
  })
  const pw = new PathScurry(td)
  assert.equal(pw.dirname('exists'), resolve(td))
  assert.equal(pw.basename(resolve(td) + '/exists'), 'exists')
  assert.equal(pw.cwd.resolve('exists').isUnknown(), true)
  assert.equal(await pw.lstat('exists'), pw.cwd.resolve('exists'))
  assert.equal(pw.lstatSync('exists'), pw.cwd.resolve('exists'))

  assert.equal(pw.lstatSync('notadir/notdir'), undefined)
  assert.equal(await pw.lstat('alsonotdir/alsonotdir'), undefined)

  assert.equal(await pw.lstat('not/existing'), undefined)
  assert.equal(pw.lstatSync('not/existing'), undefined)
  assert.equal(pw.lstatSync('also/not/existing'), undefined)
  assert.equal(await pw.lstat('also/not/existing'), undefined)
  assert.equal(pw.cwd.resolve('not/existing')?.isUnknown(), true)
  assert.equal(pw.cwd.resolve('not/existing')?.getType(), 'Unknown')

  const file = pw.lstatSync('exists')
  if (file == undefined) throw new Error('expect file')
  assert(file instanceof Path)
  assert.equal(file.isFile(), true)
  assert.equal(file.getType(), 'File')
  assert.equal(file.isType('File'), true)
  assert.equal(file.isType('Directory'), false)
  assert.equal(file.isType('Socket'), false)
  assert.equal(file.isDirectory(), false)
  assert.equal(file.isSymbolicLink(), false)
  assert.equal(file.isCharacterDevice(), false)
  assert.equal(file.isBlockDevice(), false)
  assert.equal(file.isFIFO(), false)
  assert.equal(file.isSocket(), false)
  assert.equal(file.isType('Unknown'), false)

  const dir = pw.lstatSync('dir')
  if (!dir) throw new Error('expect dir to exist')
  assert(dir instanceof Path)
  assert.equal(pw.dirname(dir), resolve(td))
  assert.equal(pw.basename(dir), 'dir')
  assert.equal(dir.isFile(), false)
  assert.equal(dir.isDirectory(), true)
  assert.equal(dir.getType(), 'Directory')
  assert.equal(dir.isSymbolicLink(), false)
  assert.equal(dir.isCharacterDevice(), false)
  assert.equal(dir.isBlockDevice(), false)
  assert.equal(dir.isFIFO(), false)
  assert.equal(dir.isSocket(), false)
  assert.equal(dir.isUnknown(), false)

  const link = pw.lstatSync('link')
  if (!link) throw new Error('expect dir to exist')
  assert(link instanceof Path)
  assert.equal(link.isFile(), false)
  assert.equal(link.isDirectory(), false)
  assert.equal(link.isSymbolicLink(), true)
  assert.equal(link.getType(), 'SymbolicLink')
  assert.equal(link.isCharacterDevice(), false)
  assert.equal(link.isBlockDevice(), false)
  assert.equal(link.isFIFO(), false)
  assert.equal(link.isSocket(), false)
  assert.equal(link.isUnknown(), false)
})

describe('readdir, simple basic', () => {
  const td = testdir({
    dir: {
      some: '',
      entries: '',
    },
    link: symlink('dir/some'),
    file1: '1',
    file2: '2',
  })
  const pw = new PathScurry(td)
  test('readdir', async () => {
    assert.deepEqual(
      new Set((await pw.readdir('dir')).map(e => e.name)),
      new Set(['some', 'entries']),
    )
    // gut check
    assert.deepEqual(
      [
        pw.cwd.resolve('dir/some').isFile(),
        pw.cwd.resolve('dir/entries').isFile(),
      ],
      [true, true],
    )

    assert.match(
      new Set(await pw.readdir('dir', { withFileTypes: false })),
      new Set(['some', 'entries']),
    )
    assert.match(
      new Set(pw.readdirSync('dir', { withFileTypes: false })),
      new Set(['some', 'entries']),
    )
    assert.deepEqual(
      new Set(pw.readdirSync('.', { withFileTypes: false })),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(
      new Set(await pw.readdir('', { withFileTypes: false })),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(
      new Set(pw.readdirSync({ withFileTypes: false })),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(
      new Set(await pw.readdir({ withFileTypes: false })),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(
      new Set(pw.readdirSync().map(e => e.name)),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(
      new Set((await pw.readdir()).map(e => e.name)),
      new Set(['dir', 'link', 'file1', 'file2']),
    )
    assert.deepEqual(pw.cwd.resolve('link').readdirSync(), [])
    assert.deepEqual(pw.cwd.resolve('file1').readdirSync(), [])
    assert.deepEqual(await pw.cwd.resolve('file2').readdir(), [])

    for (const e of pw.readdirSync('dir')) {
      assert.equal(e.isFile(), true)
      assert.equal(e.isSymbolicLink(), false)
      assert.deepEqual(pw.readdirSync(e), [])
      assert.deepEqual(await pw.readdir(e), [])
    }

    assert.deepEqual(await pw.readdir('enoent'), [])
    assert.deepEqual(pw.readdirSync('also/enoent'), [])
  })
  describe('readdirCB', () => {
    // These tests need the entries of dir in the cache.
    beforeAll(() => {
      pw.readdirSync('dir')
    })
    test('cached, basic', () =>
      new Promise<void>(end => {
        const dir = pw.cwd.resolve('dir')
        let sync = true
        dir.readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.deepEqual(
            new Set(entries.map(e => e.name)),
            new Set(['some', 'entries']),
          )
          assert.equal(sync, false, 'did not call cb synchronously')
          end()
        })
        sync = false
      }))
    test('cached, zalgo', () =>
      new Promise<void>(end => {
        const dir = pw.cwd.resolve('dir')
        let sync = true
        dir.readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.deepEqual(
            new Set(entries.map(e => e.name)),
            new Set(['some', 'entries']),
          )
          assert.equal(sync, true, 'called cb synchronously')
          end()
        }, true)
        sync = false
      }))
    test('file', () =>
      new Promise<void>(end => {
        let sync = true
        pw.cwd.resolve('dir/some').readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.deepEqual(entries, [])
          assert.equal(sync, false)
          end()
        })
        sync = false
      }))
    test('file, zalgo', () =>
      new Promise<void>(end => {
        let sync = true
        pw.cwd.resolve('dir/some').readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.deepEqual(entries, [])
          assert.equal(sync, true)
          end()
        }, true)
        sync = false
      }))
    test('noent', () =>
      new Promise<void>(end => {
        let sync = true
        pw.cwd.resolve('noent').readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.equal(sync, false)
          assert.deepEqual(entries, [])
          end()
        })
        sync = false
      }))
    test('noent again (cached failure)', () =>
      new Promise<void>(end => {
        // put the failure in the cache
        pw.readdirSync('noent')
        let sync = true
        pw.cwd.resolve('noent').readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.equal(sync, false)
          assert.deepEqual(entries, [])
          end()
        })
        sync = false
      }))
    test('noent again, zalgo (cached failure)', () =>
      new Promise<void>(end => {
        // put the failure in the cache
        pw.readdirSync('noent')
        let sync = true
        pw.cwd.resolve('noent').readdirCB((er, entries) => {
          assert.equal(er, null)
          assert.equal(sync, true)
          assert.deepEqual(entries, [])
          end()
        }, true)
        sync = false
      }))
  })
})

describe('readdir with provisionals', () => {
  const td = testdir({
    a: '',
    b: '',
    c: '',
    d: '',
  })

  test('one provisional', async () => {
    // play with nocase to show that promotion sets the known name.
    const pw = new PathScurry(td, { nocase: true })
    assert.equal(pw.resolve('A'), resolve(td, 'A'))
    assert.equal(pw.resolve('a'), resolve(td, 'A'))
    assert.equal(pw.cwd.resolve('A').isUnknown(), true)
    assert.equal(pw.cwd.resolve('A').isFile(), false)
    assert.equal(pw.cwd.resolve('A').name, 'A')
    assert.deepEqual(
      new Set(pw.readdirSync('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.equal(pw.cwd.resolve('A').isUnknown(), false)
    assert.equal(pw.cwd.resolve('A').isFile(), true)
    assert.equal(pw.cwd.resolve('A').name, 'a')

    const pw2 = new PathScurry(td, { nocase: false })
    assert.equal(pw2.resolve('A'), resolve(td, 'A'))
    assert.notEqual(pw2.resolve('A'), pw2.resolve('a'))
    assert.equal(pw2.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('a').isFile(), false)
    assert.deepEqual(
      new Set(await pw2.readdir('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.equal(pw2.cwd.resolve('a').isUnknown(), false)
    assert.equal(pw2.cwd.resolve('a').isFile(), true)
  })

  test('two provisional', async () => {
    const pw = new PathScurry(td)
    assert.equal(pw.resolve('a'), resolve(td, 'a'))
    assert.equal(pw.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw.cwd.resolve('a').isFile(), false)
    assert.equal(pw.resolve('b'), resolve(td, 'b'))
    assert.equal(pw.cwd.resolve('b').isUnknown(), true)
    assert.equal(pw.cwd.resolve('b').isFile(), false)
    assert.deepEqual(
      new Set(pw.readdirSync('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.equal(pw.cwd.resolve('b').isUnknown(), false)
    assert.equal(pw.cwd.resolve('b').isFile(), true)
    const pw2 = new PathScurry(td)
    assert.equal(pw2.resolve('a'), resolve(td, 'a'))
    assert.equal(pw2.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('a').isFile(), false)
    assert.equal(pw2.resolve('b'), resolve(td, 'b'))
    assert.equal(pw2.cwd.resolve('b').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('b').isFile(), false)
    assert.match<unknown>(pw2.cwd.children(), {
      length: 2,
      provisional: 0,
    })
    assert.deepEqual(
      new Set(await pw2.readdir('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.equal(pw2.cwd.resolve('b').isUnknown(), false)
    assert.equal(pw2.cwd.resolve('b').isFile(), true)
    assert.match<unknown>(pw2.cwd.children(), {
      length: 4,
      provisional: 4,
    })
  })

  test('four provisional', async () => {
    const pw = new PathScurry(td)
    // do this one in a different order, since some filesystems return sorted
    // readdir() results.
    assert.equal(pw.resolve('d'), resolve(td, 'd'))
    assert.equal(pw.cwd.resolve('d').isUnknown(), true)
    assert.equal(pw.cwd.resolve('d').isFile(), false)
    assert.equal(pw.resolve('a'), resolve(td, 'a'))
    assert.equal(pw.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw.cwd.resolve('a').isFile(), false)
    assert.equal(pw.resolve('c'), resolve(td, 'c'))
    assert.equal(pw.cwd.resolve('c').isUnknown(), true)
    assert.equal(pw.cwd.resolve('c').isFile(), false)
    assert.equal(pw.resolve('b'), resolve(td, 'b'))
    assert.equal(pw.cwd.resolve('b').isUnknown(), true)
    assert.equal(pw.cwd.resolve('b').isFile(), false)
    assert.match<unknown>(pw.cwd.children(), {
      length: 4,
      provisional: 0,
    })
    assert.deepEqual(
      new Set(pw.readdirSync('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.match<unknown>(pw.cwd.children(), {
      length: 4,
      provisional: 4,
    })

    const pw2 = new PathScurry(td)
    assert.equal(pw2.resolve('d'), resolve(td, 'd'))
    assert.equal(pw2.cwd.resolve('d').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('d').isFile(), false)
    assert.equal(pw2.resolve('a'), resolve(td, 'a'))
    assert.equal(pw2.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('a').isFile(), false)
    assert.equal(pw2.resolve('c'), resolve(td, 'c'))
    assert.equal(pw2.cwd.resolve('c').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('c').isFile(), false)
    assert.equal(pw2.resolve('b'), resolve(td, 'b'))
    assert.equal(pw2.cwd.resolve('b').isUnknown(), true)
    assert.equal(pw2.cwd.resolve('b').isFile(), false)
    assert.match<unknown>(pw2.cwd.children(), {
      length: 4,
      provisional: 0,
    })
    assert.deepEqual(
      new Set(await pw2.readdir('', { withFileTypes: false })),
      new Set(['a', 'b', 'c', 'd']),
    )
    assert.equal(pw2.cwd.resolve('b').isUnknown(), false)
    assert.equal(pw2.cwd.resolve('b').isFile(), true)
    assert.match<unknown>(pw2.cwd.children(), {
      length: 4,
      provisional: 4,
    })
  })

  describe('get children, then fail readdir', () => {
    test('sync', async () => {
      // give this one not nocase to test the promotion comparison branch
      const pw = new PathScurry(testdir({ dir: { a: '', b: '' } }), {
        nocase: false,
      })
      pw.resolve('dir', 'a/b')
      pw.resolve('dir', 'a/c')
      const children = pw.cwd.resolve('dir/a').children()
      if (!children) throw new Error('no children')
      assert.match<unknown>(children, { length: 2, provisional: 0 })
      // just pretend we learned one was real
      //@ts-ignore
      children.provisional++
      assert.match<unknown>(children, { length: 2, provisional: 1 })
      assert.deepEqual(pw.readdirSync('dir/a'), [])
      // nope, now they're all provisional again
      assert.match<unknown>(children, { length: 2, provisional: 0 })
    })
    test('async', async () => {
      // give this one nocase to test the promotion comparison branch
      const pw = new PathScurry(testdir({ dir: { a: '', b: '' } }), {
        nocase: true,
      })
      pw.resolve('dir', 'a/B')
      pw.resolve('dir', 'a/C')
      const children = pw.cwd.resolve('dir/a').children()
      if (!children) throw new Error('no children')
      assert.match<unknown>(children, { length: 2, provisional: 0 })
      // just pretend we learned one was real
      //@ts-ignore
      children.provisional++
      assert.match<unknown>(children, { length: 2, provisional: 1 })
      assert.deepEqual(await pw.readdir('dir/a'), [])
      // nope, now they're all provisional again
      assert.match<unknown>(children, { length: 2, provisional: 0 })
    })
  })

  test('provisional, known existing, then not', async () => {
    const td = testdir({
      a: '',
      b: { c: '' },
      d: { e: '' },
    })
    const pw = new PathScurry(td)
    assert.equal(pw.lstatSync('b/c')?.isFile(), true)
    rimrafSync(td + '/b')
    assert.deepEqual(
      new Set(pw.readdirSync('', { withFileTypes: false })),
      new Set(['a', 'd']),
    )
    assert.match<unknown>(pw.cwd.children(), {
      length: 3,
      provisional: 2,
    })
    assert.equal(pw.lstatSync('b/c'), undefined)
    assert.equal(pw.lstatSync('b'), undefined)
    assert.equal(pw.cwd.resolve('b/c').isUnknown(), true)
    const d = pw.cwd.resolve('b/c/d/e')
    assert.equal(d.isUnknown(), true)
    assert.equal(d.lstatSync(), undefined)
  })

  test('known dir, then delete it, then read it', async () => {
    const td = testdir({ a: { b: '' } })
    const pw = new PathScurry(td)
    assert.equal(pw.lstatSync('a')?.isDirectory(), true)
    assert.equal(pw.lstatSync('a/b')?.isFile(), true)
    assert.equal(pw.cwd.resolve('a').isDirectory(), true)
    assert.equal(pw.cwd.resolve('a/b').isFile(), true)
    rimrafSync(td + '/a')
    writeFileSync(td + '/a', '')
    assert.deepEqual(pw.readdirSync('a'), [])
    assert.equal(pw.cwd.resolve('a').isDirectory(), false)
    assert.equal(pw.cwd.resolve('a/b').isFile(), false)
    assert.equal(pw.cwd.resolve('a').isUnknown(), true)
    assert.equal(pw.cwd.resolve('a/b').isUnknown(), true)
    // re-trigger a ENOTDIR for coverage
    assert.equal(pw.lstatSync('a/c'), undefined)
  })

  test('readdir finds an entry that was ENOENT', () => {
    const td = testdir({ a: '' })
    const pw = new PathScurry(td)
    const x = pw.cwd.resolve('x')
    const y = pw.cwd.resolve('x/y')
    const z = pw.cwd.resolve('x/y/z')
    const plain = pw.cwd.resolve('plain')
    const plainChild = pw.cwd.resolve('plain/child')
    const link = pw.cwd.resolve('link')
    assert.equal(x.lstatSync(), undefined)
    assert.equal(plain.lstatSync(), undefined)
    // a failed readlink also sets ENOREADLINK
    assert.equal(link.readlinkSync(), undefined)
    for (const p of [x, y, z, plain, plainChild, link]) {
      assert.equal(p.isENOENT(), true, p.relativePosix())
    }

    fs.mkdirSync(td + '/x/y', { recursive: true })
    writeFileSync(td + '/x/y/z', '')
    writeFileSync(td + '/plain', '')
    fs.symlinkSync('x', td + '/link')

    assert.deepEqual(
      new Set(pw.readdirSync('', { withFileTypes: false })),
      new Set(['a', 'link', 'plain', 'x']),
    )
    for (const p of [x, y, z, plain, link]) {
      assert.equal(p.isENOENT(), false, p.relativePosix())
    }
    assert.equal(x.isDirectory(), true)
    assert.deepEqual(
      x.readdirSync().map(e => e.name),
      ['y'],
    )
    assert.equal(y.isDirectory(), true)
    assert.equal(z.lstatSync()?.isFile(), true)
    assert.equal(plain.isFile(), true)
    assert.equal(plain.lstatSync(), plain)
    // a file has no children
    assert.equal(plainChild.isENOENT(), true)
    assert.equal(link.isSymbolicLink(), true)
    assert.equal(link.readlinkSync(), x)
  })

  test('nocase readdir finds an entry that was ENOENT', () => {
    // a case-sensitive file system, where a path with the name in
    // the wrong case does not exist
    let failed = false
    const td = testdir({ x: { y: '' } })
    const check = (path: string) => {
      if (relative(td, path).split(/[\\/]/).includes('X')) {
        failed = true
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    }
    const pw = new PathScurry(td, {
      nocase: true,
      fs: {
        lstatSync: (path: string) => {
          check(path)
          return lstatSync(path)
        },
        readdirSync: (path: string, options: { withFileTypes: true }) => {
          check(path)
          return readdirSync(path, options)
        },
      },
    })
    const x = pw.cwd.resolve('X')
    const y = pw.cwd.resolve('X/y')
    assert.equal(x.lstatSync(), undefined)
    assert.equal(failed, true)
    assert.equal(x.isENOENT(), true)
    assert.equal(y.isENOENT(), true)
    assert.deepEqual(pw.readdirSync('', { withFileTypes: false }), ['x'])
    assert.equal(x.name, 'x')
    assert.equal(x.isDirectory(), true)
    assert.equal(x.isENOENT(), false)
    assert.equal(y.isENOENT(), false)
    assert.deepEqual(
      x.readdirSync().map(e => e.name),
      ['y'],
    )
    assert.equal(x.lstatSync(), x)
    assert.equal(y.isFile(), true)
  })

  test('resolve uses the name a readdir corrected', () => {
    const td = testdir({ x: { y: '' } })
    const pw = new PathScurry(td, { nocase: true })
    // cache the wrong-case strings before the true name is known
    assert.equal(relative(td, pw.resolve('X/y')), `X${pw.cwd.sep}y`)
    assert.equal(relative(td, pw.resolvePosix('X/y')), 'X/y')
    pw.readdirSync('')
    assert.equal(pw.cwd.resolve('X').name, 'x')
    assert.equal(relative(td, pw.resolve('X/y')), `x${pw.cwd.sep}y`)
    assert.equal(relative(td, pw.resolvePosix('X/y')), 'x/y')
    assert.equal(pw.resolve('X/y'), pw.resolve('x/y'))
  })

  test('lstat finds a directory where a file was', () => {
    const td = testdir({ a: '' })
    const pw = new PathScurry(td)
    const a = pw.cwd.resolve('a')
    assert.equal(a.lstatSync()?.isFile(), true)
    assert.equal(a.canReaddir(), false)
    const b = pw.cwd.resolve('a/b')
    const c = pw.cwd.resolve('a/b/c')
    assert.equal(b.isENOENT(), true)
    assert.equal(c.isENOENT(), true)
    rimrafSync(td + '/a')
    fs.mkdirSync(td + '/a/b', { recursive: true })
    writeFileSync(td + '/a/b/c', '')
    assert.equal(a.lstatSync()?.isDirectory(), true)
    assert.equal(a.canReaddir(), true)
    assert.equal(b.isENOENT(), false)
    assert.equal(c.isENOENT(), false)
    assert.deepEqual(
      a.readdirSync().map(e => e.name),
      ['b'],
    )
    assert.equal(c.lstatSync()?.isFile(), true)
  })

  test('lstat finds a file where a directory was', () => {
    const td = testdir({ a: { b: '' } })
    const pw = new PathScurry(td)
    const a = pw.cwd.resolve('a')
    assert.equal(a.lstatSync()?.isDirectory(), true)
    assert.equal(a.readdirSync().length, 1)
    const b = pw.cwd.resolve('a/b')
    assert.equal(b.isFile(), true)
    rimrafSync(td + '/a')
    writeFileSync(td + '/a', '')
    assert.equal(a.lstatSync()?.isFile(), true)
    assert.equal(a.calledReaddir(), false)
    assert.deepEqual(a.readdirSync(), [])
    assert.equal(b.isENOENT(), true)
    assert.equal(b.isFile(), false)
  })

  test('parent readdir finds a directory where a file was', () => {
    const td = testdir({ a: '' })
    const pw = new PathScurry(td)
    const a = pw.cwd.resolve('a')
    assert.equal(a.lstatSync()?.isFile(), true)
    const b = pw.cwd.resolve('a/b')
    assert.equal(b.isENOENT(), true)
    rimrafSync(td + '/a')
    fs.mkdirSync(td + '/a')
    writeFileSync(td + '/a/b', '')
    pw.readdirSync('')
    assert.equal(a.isDirectory(), true)
    assert.equal(a.canReaddir(), true)
    assert.equal(b.isENOENT(), false)
    assert.deepEqual(
      a.readdirSync().map(e => e.name),
      ['b'],
    )
  })

  test('lstat finds a file where a symlink was', () => {
    const td = testdir({ target: {} })
    fs.symlinkSync('target', td + '/link')
    const pw = new PathScurry(td)
    const link = pw.cwd.resolve('link')
    assert.equal(link.readlinkSync()?.name, 'target')
    assert.equal(link.realpathSync()?.name, 'target')
    rimrafSync(td + '/link')
    writeFileSync(td + '/link', 'hello')
    assert.equal(link.lstatSync()?.isFile(), true)
    assert.equal(link.readlinkSync(), undefined)
    assert.equal(link.realpathSync(), link)
  })

  test('lstat finds a directory where a broken symlink was', () => {
    const td = testdir({})
    fs.symlinkSync('missing', td + '/x')
    const pw = new PathScurry(td)
    const x = pw.cwd.resolve('x')
    assert.equal(x.realpathSync(), undefined)
    rimrafSync(td + '/x')
    fs.mkdirSync(td + '/x')
    writeFileSync(td + '/x/y', '')
    assert.equal(x.lstatSync()?.isDirectory(), true)
    assert.equal(x.canReaddir(), true)
    assert.deepEqual(
      x.readdirSync().map(e => e.name),
      ['y'],
    )
    assert.equal(x.realpathSync(), x)
  })

  test('a deleted symlink does not keep its target or stat', () => {
    const td = testdir({ a: {}, b: {} })
    fs.symlinkSync('a', td + '/link')
    const pw = new PathScurry(td)
    const link = pw.cwd.resolve('link')
    assert.equal(link.lstatSync()?.isSymbolicLink(), true)
    assert.equal(link.readlinkSync()?.name, 'a')
    assert.equal(link.realpathSync()?.name, 'a')
    rimrafSync(td + '/link')
    assert.equal(link.lstatSync(), undefined)
    assert.equal(link.isENOENT(), true)
    assert.equal(link.readlinkSync(), undefined)
    assert.equal(link.ino, undefined)
    fs.symlinkSync('b', td + '/link')
    pw.readdirSync('')
    assert.equal(link.isSymbolicLink(), true)
    assert.equal(link.readlinkSync()?.name, 'b')
    assert.equal(link.realpathSync()?.name, 'b')
    assert.equal(link.lstatCached(), undefined)
  })

  test('lstat finds a symlink where a file was', () => {
    const td = testdir({ a: '', target: {} })
    const pw = new PathScurry(td)
    const a = pw.cwd.resolve('a')
    // a failed readlink marks the entry as not a symlink
    assert.equal(a.readlinkSync(), undefined)
    rimrafSync(td + '/a')
    fs.symlinkSync('target', td + '/a')
    assert.equal(a.lstatSync()?.isSymbolicLink(), true)
    assert.equal(a.readlinkSync()?.name, 'target')
  })

  describe('readdir and lstat keep the cache of an unchanged tree', () => {
    // count the calls that read a directory
    const counted = () => {
      const count = { readdir: 0 }
      const readdirSync = ((...args: Parameters<typeof readdirSync>) => {
        count.readdir++
        return readdirSync_(...args)
      }) as typeof fs.readdirSync
      return { count, fs: { readdirSync } }
    }
    const readdirSync_ = fs.readdirSync

    test('a parent readdir keeps the lstat cache of a file', () => {
      const pw = new PathScurry(testdir({ f: '' }))
      const f = pw.cwd.resolve('f')
      assert.equal(f.lstatSync(), f)
      assert.equal(f.lstatCached(), f)
      pw.readdirSync('')
      assert.equal(f.lstatCached(), f)
    })

    test('a file gets no children array from readdir or lstat', () => {
      const pw = new PathScurry(testdir({ a: '', b: '' }))
      // the readdir promotes this provisional child
      pw.cwd.resolve('a')
      const cache = pw.childrenCache()
      const n = cache.young.length
      for (const e of pw.readdirSync('')) assert.equal(e.lstatSync(), e)
      assert.equal(cache.young.length, n)
    })

    test('readlink then lstat on a directory keeps its subtree', () => {
      const { count, fs } = counted()
      const td = testdir({ d: { f: '' } })
      const pw = new PathScurry(td, { fs })
      const d = pw.cwd.resolve('d')
      assert.equal(d.readdirSync().length, 1)
      const f = pw.cwd.resolve('d/f')
      assert.equal(f.isFile(), true)
      assert.equal(d.readlinkSync(), undefined)
      assert.equal(d.lstatSync(), d)
      assert.equal(f.isFile(), true)
      assert.equal(d.calledReaddir(), true)
      // the directory is not read again
      assert.equal(count.readdir, 1)
      writeFileSync(td + '/d/g', '')
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(
          d.readdirSync().map(e => e.name),
          ['f'],
        )
      }
      assert.equal(count.readdir, 1)
    })

    test('a failed readdir does not run again after an lstat', () => {
      const count = { readdir: 0 }
      const pw = new PathScurry(testdir({ d: {} }), {
        fs: {
          readdirSync: () => {
            count.readdir++
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
          },
        },
      })
      const d = pw.cwd.resolve('d')
      for (let i = 0; i < 3; i++) {
        assert.equal(d.lstatSync(), d)
        assert.deepEqual(d.readdirSync(), [])
      }
      assert.equal(count.readdir, 1)
    })
  })
})

test('all the IFMTs!', async () => {
  const no = () => false
  const yes = () => true

  const base = {
    isFile: no,
    isDirectory: no,
    isSymbolicLink: no,
    isCharacterDevice: no,
    isBlockDevice: no,
    isSocket: no,
    isFIFO: no,
    isUnknown: no,
  }

  const onlyOne = (
    e: Path & { [k in keyof typeof base]: () => boolean },
    pass: string = '',
  ) => {
    for (const k of Object.keys(base) as (keyof typeof base)[]) {
      assert.equal(e[k](), k === pass, `${e.name} ${k} ${k === pass}`)
    }
    assert.equal<string>(
      e.getType(),
      pass.replace(/^is/, ''),
      `${e.name} getType()`,
    )
  }

  const fakeStat = (f: string) => {
    const b = basename(f)
    switch (b) {
      case 'file':
        return { ...base, name: b, isFile: yes }
      case 'dir':
        return { ...base, name: b, isDirectory: yes }
      case 'link':
        return { ...base, name: b, isSymbolicLink: yes }
      case 'chr':
        return { ...base, name: b, isCharacterDevice: yes }
      case 'blk':
        return { ...base, name: b, isBlockDevice: yes }
      case 'sock':
        return { ...base, name: b, isSocket: yes }
      case 'fifo':
        return { ...base, name: b, isFIFO: yes }
      case 'nope':
        return { ...base, name: b }
      default:
        return { ...lstatSync(f), name: b }
    }
  }

  const fakeReaddir = (p: string) => {
    const entries = readdirSync(p)
    return entries.map(e => fakeStat(resolve(p, e)))
  }

  const td = testdir({
    file: 'file',
    dir: 'dir',
    link: 'link',
    chr: 'chr',
    blk: 'blk',
    sock: 'sock',
    fifo: 'fifo',
    nope: 'nope',
  })
  const canReaddir = {
    // of course dirs are worth a shot
    dir: true,
    // might be a symlink to a directory
    link: true,
    // unknown, worth trying to read it
    nope: true,

    file: false,
    chr: false,
    blk: false,
    sock: false,
    fifo: false,
  }

  // The fake stats have only the methods that PathScurry reads.
  const { PathScurry } = await mockImport(
    () => import('../src/index.js'),
    [
      [
        () => import('node:fs'),
        {
          lstatSync: fakeStat as unknown as typeof fs.lstatSync,
          readdirSync: fakeReaddir as unknown as typeof fs.readdirSync,
        },
      ],
      [
        () => import('node:fs/promises'),
        {
          lstat: (async (f: string) =>
            fakeStat(f)) as unknown as typeof fsp.lstat,
          readdir: (async (p: string) =>
            fakeReaddir(p)) as unknown as typeof fsp.readdir,
        },
      ],
    ],
  )

  const pw = new PathScurry(td)
  assert.equal(pw.cwd.resolve('noent').canReaddir(), true)
  assert.equal(pw.cwd.resolve('file').lstatSync()?.canReaddir(), false)
  const entries = pw.readdirSync()
  for (const e of entries) {
    const b = e.name as keyof typeof canReaddir
    assert.equal(e.canReaddir(), canReaddir[b], `${b}.canReaddir`)
    switch (b) {
      case 'file':
        onlyOne(e, 'isFile')
        continue
      case 'dir':
        onlyOne(e, 'isDirectory')
        continue
      case 'link':
        onlyOne(e, 'isSymbolicLink')
        continue
      case 'chr':
        onlyOne(e, 'isCharacterDevice')
        continue
      case 'blk':
        onlyOne(e, 'isBlockDevice')
        continue
      case 'sock':
        onlyOne(e, 'isSocket')
        continue
      case 'fifo':
        onlyOne(e, 'isFIFO')
        continue
      case 'nope':
        onlyOne(e, 'isUnknown')
        continue
      default:
        onlyOne(e, 'should not be here')
        continue
    }
  }
})

test('weird readdir failure', async () => {
  // this test is just here for coverage, we return [] for
  // ALL errors, even those we don't know about.
  const { PathScurry } = await mockImport(
    () => import('../src/index.js'),
    [
      [
        () => import('node:fs'),
        {
          readdirSync: () => {
            throw Object.assign(new Error('wat'), { code: 'wat' })
          },
        },
      ],
    ],
  )
  const pw = new PathScurry(testdir({ a: '' }))
  const a = pw.cwd.resolve('a').lstatSync()
  assert.equal(a?.isFile(), true)
  assert.deepEqual(pw.readdirSync(), [])
  assert.equal(a?.isFile(), true)
  assert.deepEqual<unknown>([...pw.cwd.children()], [a])
  assert.match<unknown>(pw.cwd.children(), { provisional: 0 })
})

describe('eloop', () => {
  const td = testdir({
    // ELOOP spin in place
    pivot: symlink('./pivot'),
    // what it says on the tin
    enoent: symlink('no thing here'),
    // a/b/c/d/e/f/g/dest
    dest: symlink('./a/travel/dest'),
    // a/b/c/d/e/f/g/round -> ... -> home
    roundtrip: symlink('./a/travel/round'),
    home: 'welcome back',
    // ELOOPs through all the dirs
    bigloop: symlink('a/down'),
    aa: symlink('a'),
    a: {
      up: symlink('peak'),
      peak: symlink('down'),
      down: symlink('b/down'),
      travel: symlink('./b/travel'),
      round: symlink('../home'),
      bb: symlink('b'),
      b: {
        down: symlink('c/down'),
        up: symlink('../up'),
        travel: symlink('./c/travel'),
        round: symlink('../round'),
        cc: symlink('c'),
        c: {
          down: symlink('d/down'),
          up: symlink('../up'),
          travel: symlink('./d/travel'),
          round: symlink('../round'),
          dd: symlink('d'),
          d: {
            down: symlink('e/down'),
            up: symlink('../up'),
            travel: symlink('./e/travel'),
            round: symlink('../round'),
            ee: symlink('e'),
            e: {
              down: symlink('f/down'),
              up: symlink('../up'),
              travel: symlink('./f/travel'),
              round: symlink('../round'),
              ff: symlink('f'),
              f: {
                down: symlink('g/down'),
                up: symlink('../up'),
                travel: symlink('./g'),
                round: symlink('../round'),
                gg: symlink('g'),
                g: {
                  down: symlink('bounce'),
                  bounce: symlink('up'),
                  up: symlink('../up'),
                  round: symlink('../round'),
                  dest: 'you have arrived',
                },
              },
            },
          },
        },
      },
    },
  })

  const paths = [
    'pivot',
    'enoent',
    'dest',
    'roundtrip',
    'bigloop',
    'aa/b/cc/d/ee/f/gg',
    'a/bb/c/dd/e/ff/g',
  ]
  test('sync', () => {
    const syncResults: { [k: string]: string | undefined } = {}
    const pw = new PathScurry(td)
    // readlink on a noent is
    for (const p of paths) {
      syncResults[p] = pw.realpathSync(p)
      assert.equal(
        pw.cwd.resolve(p).realpathSync()?.fullpath(),
        syncResults[p],
      )
      const onPath = new PathScurry(pw.resolve(p))
      assert.equal(
        onPath.realpathSync({ withFileTypes: true })?.fullpath(),
        syncResults[p],
      )
    }
    assert.snapshot(norm(syncResults))
    const sr2: typeof syncResults = {}
    for (const p of paths) {
      const entry = pw.realpathSync(p, { withFileTypes: true })
      if (entry) assert(entry instanceof Path)
      sr2[p] = entry?.fullpath()
    }
    assert.deepEqual(sr2, syncResults)
  })
  test('async', async () => {
    const asyncResults: { [k: string]: string | undefined } = {}
    const pw = new PathScurry(td)
    for (const p of paths) {
      asyncResults[p] = await pw.realpath(p)
    }
    assert.snapshot(norm(asyncResults))
    const ar2: typeof asyncResults = {}
    for (const p of paths) {
      const entry = await pw.realpath(p, { withFileTypes: true })
      if (entry) assert(entry instanceof Path)
      ar2[p] = entry?.fullpath()
      const onPath = new PathScurry(pw.resolve(p))
      assert.equal(
        (await onPath.realpath({ withFileTypes: true }))?.fullpath(),
        ar2[p],
      )
      assert.equal(await onPath.realpath(), ar2[p])
    }
    assert.deepEqual(ar2, asyncResults)
  })

  test('walk this beast', async () => {
    const entries: string[] = []
    for await (const entry of new PathScurry(td)) {
      entries.push(entry.fullpath())
    }
    assert.snapshot(norm(entries.sort((a, b) => a.localeCompare(b, 'en'))))
  })
})

describe('walking', () => {
  const td =
    testdir({
      y: symlink('x'),
      x: {
        outside: '',
      },
      a: {
        x: symlink('../y'),
        deeplink: symlink('b/c/d'),
        empty: {},
        b: {
          c: {
            d: {
              e: '',
              f: '',
              g: '',
              cycle: symlink('../../..'),
            },
          },
          d: {
            e: '',
            f: '',
            g: '',
            cycle: symlink('../..'),
          },
        },
      },
    }) + '/a'
  for (const optFirst of [false, true]) {
    for (const filter of [undefined, (e: Path) => e.name !== 'd']) {
      for (const walkFilter of [undefined, (e: Path) => e.name !== 'd']) {
        for (const follow of [false, undefined, true]) {
          for (const reuse of [false, true]) {
            const opts: WalkOptions | undefined =
              !follow && !walkFilter && !filter && !optFirst
                ? undefined
                : {
                    follow,
                    filter,
                    walkFilter,
                  }
            const name = [
              `follow=${follow}`,
              `filter=${!!filter}`,
              `walkFilter=${!!walkFilter}`,
              `optFirst=${optFirst}`,
              `reuse=${reuse}`,
            ].join(', ')
            describe(name, () => {
              let pw = new PathScurry(td)
              const entries = new Set<PathBase>()
              const paths = new Set<string>()

              // Each test compares with this walk, so it must not be in
              // a test: a test can run without the tests before it.
              beforeAll(() => {
                // if not following, then just take the default args when we
                // walk to get the entries, to cover that code path.
                const syncWalk = opts
                  ? optFirst
                    ? pw.walkSync({ ...opts, withFileTypes: true })
                    : pw.walkSync('', { ...opts, withFileTypes: true })
                  : pw.walkSync()
                for (const e of syncWalk) {
                  assert(e instanceof Path)
                  entries.add(e)
                  paths.add(e.fullpath())
                }
              })

              test('initial walk, sync', async () => {
                assert.snapshot(norm(paths))
              })

              const withFileTypes = false
              test('second walkSync, strings', async () => {
                if (!reuse) pw = new PathScurry(td)
                const found = new Set<string>()
                for (const path of pw.walkSync('', {
                  ...opts,
                  withFileTypes,
                })) {
                  found.add(path)
                }
                assert.deepEqual(found, paths)
              })

              test('async walk, objects', async () => {
                if (!reuse) pw = new PathScurry(td)
                const w = opts
                  ? optFirst
                    ? pw.walk({ ...opts, withFileTypes: true })
                    : pw.walk('', { ...opts, withFileTypes: true })
                  : pw.walk()
                const found = new Set<Path>()
                for (const path of await w) {
                  found.add(path)
                  if (reuse && !entries.has(path)) {
                    assert.fail('not found in set: ' + path.fullpath())
                  }
                }
                assert.match(found, entries)
              })

              test('async walk, strings', async () => {
                const found = new Set<string>()
                if (!reuse) pw = new PathScurry(td)
                for (const path of await pw.walk('', {
                  ...opts,
                  withFileTypes,
                })) {
                  found.add(path)
                  if (!paths.has(path)) {
                    assert.fail('not found in set: ' + path)
                  }
                }
                assert.deepEqual(found, paths)
              })

              if (!opts) {
                // default iterators never follow, filter, etc.
                test('for [await] of', async () => {
                  if (!reuse) pw = new PathScurry(td)
                  const found = new Set<Path>()
                  for (const path of pw) {
                    found.add(path)
                    if (reuse && !entries.has(path)) {
                      assert.fail('not found in set: ' + path.fullpath())
                    }
                  }
                  assert.deepEqual(found, entries)

                  if (!reuse) pw = new PathScurry(td)
                  const found2 = new Set<Path>()
                  for await (const path of pw) {
                    found2.add(path)
                    if (reuse && !entries.has(path)) {
                      assert.fail('not found in set: ' + path.fullpath())
                    }
                  }
                  assert.deepEqual(found2, entries)
                })
              }

              test('iterateSync', async () => {
                if (!reuse) pw = new PathScurry(td)
                const f = opts
                  ? optFirst
                    ? pw.iterateSync({ ...opts, withFileTypes: true })
                    : pw.iterateSync('', { ...opts, withFileTypes: true })
                  : pw.iterateSync()
                const found = new Set<Path>()
                for (const path of f) {
                  found.add(path)
                  if (reuse && !entries.has(path)) {
                    assert.fail('not found in set: ' + path.fullpath())
                  }
                }
                assert.deepEqual(found, entries)
              })
              test('iterateSync strings', async () => {
                if (!reuse) pw = new PathScurry(td)
                const found = new Set<string>()
                for (const path of pw.iterateSync('', {
                  ...opts,
                  withFileTypes,
                })) {
                  found.add(path)
                  if (!paths.has(path)) {
                    assert.fail('not found: ' + path)
                  }
                }
                assert.deepEqual(found, paths)
              })

              test('async iterate', async () => {
                if (!reuse) pw = new PathScurry(td)
                const f = opts
                  ? optFirst
                    ? pw.iterate({ ...opts, withFileTypes: true })
                    : pw.iterate('', { ...opts, withFileTypes: true })
                  : pw.iterate()
                let found = new Set<Path>()
                for await (const path of f) {
                  found.add(path)
                  if (reuse && !entries.has(path)) {
                    assert.fail('not found in set: ' + path.fullpath())
                  }
                }
                assert.deepEqual(found, entries)
              })

              test('async iterate strings', async () => {
                if (!reuse) pw = new PathScurry(td)
                const found = new Set<string>()
                for await (const path of pw.iterate('', {
                  ...opts,
                  withFileTypes,
                })) {
                  if (!paths.has(path)) {
                    assert.fail('not found in set: ' + path)
                  }
                  found.add(path)
                  if (!paths.has(path)) {
                    assert.fail('not found: ' + path)
                  }
                }
                assert.deepEqual(found, paths)
              })

              test('async iterate batches', async () => {
                if (!reuse) pw = new PathScurry(td)
                const f = opts
                  ? optFirst
                    ? pw.iterateBatches({ ...opts, withFileTypes: true })
                    : pw.iterateBatches('', {
                        ...opts,
                        withFileTypes: true,
                      })
                  : pw.iterateBatches()
                let found = new Set<Path>()
                for await (const batch of f) {
                  assert.notEqual(batch.length, 0)
                  for (const path of batch) {
                    assert.equal(found.has(path), false)
                    found.add(path)
                  }
                }
                assert.deepEqual(found, entries)
              })

              test('async iterate batches strings', async () => {
                if (!reuse) pw = new PathScurry(td)
                const found = new Set<string>()
                for await (const batch of pw.iterateBatches('', {
                  ...opts,
                  withFileTypes,
                })) {
                  assert.notEqual(batch.length, 0)
                  for (const path of batch) found.add(path)
                }
                assert.deepEqual(found, paths)
              })
            })
          }
        }
      }
    }
  }
})

test('cached methods', () => {
  const td = testdir({
    dir: {
      file: '',
    },
    link: symlink('dir/file'),
  })
  const pw = new PathScurry(td)
  const dir = pw.cwd.resolve('dir')
  const file = pw.cwd.resolve('dir/file')
  const noent = pw.cwd.resolve('dir/nope')
  const link = pw.cwd.resolve('link')
  assert.deepEqual(dir.readdirCached(), [], 'has not called readdir')
  assert.equal(dir.readdirSync().length, 1)
  assert.equal(dir.readdirSync()[0], file)
  assert.equal(dir.readdirCached().length, 1)
  assert.equal(dir.readdirCached()[0], file)
  assert.equal(link.readlinkCached(), undefined)
  assert.equal(link.canReadlink(), true)
  assert.equal(link.readlinkSync(), file)
  assert.equal(link.readlinkCached(), file)
  assert.equal(link.canReadlink(), true)
  assert.equal(link.realpathCached(), undefined)
  assert.equal(link.realpathSync(), file)
  assert.equal(link.realpathCached(), file)
  assert.equal(link.lstatCached(), undefined)
  assert.equal(link.lstatSync(), link)
  assert.equal(link.lstatCached(), link)
  assert.equal(noent.lstatCached(), undefined)
  assert.equal(noent.lstatSync(), undefined)
  assert.equal(noent.lstatCached(), undefined)
})

describe('normalizing unicode pathnames', () => {
  // café
  const cafe1 = Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9]).toString()
  // cafe with a `
  const cafe2 = Buffer.from([
    0x63, 0x61, 0x66, 0x65, 0xcc, 0x81,
  ]).toString()
  // CAFÉ
  const cafe1u = Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9])
    .toString()
    .toUpperCase()
  // CAFE with a `
  const cafe2u = Buffer.from([0x63, 0x61, 0x66, 0x65, 0xcc, 0x81])
    .toString()
    .toUpperCase()

  test('nocase: true', () => {
    const nc = new PathScurry('', { nocase: true })
    const cafe1c = nc.cwd.child(cafe1)
    const cafe2c = nc.cwd.child(cafe2)
    const cafe1uc = nc.cwd.child(cafe1u)
    const cafe2uc = nc.cwd.child(cafe2u)

    assert.equal(cafe1c, cafe2c)
    assert.equal(cafe1c, cafe1uc)
    assert.equal(cafe1c, cafe2uc)

    assert.equal(cafe1c.isNamed(cafe1), true)
    assert.equal(cafe1c.isNamed(cafe2), true)
    assert.equal(cafe1c.isNamed(cafe1u), true)
    assert.equal(cafe1c.isNamed(cafe2u), true)
    assert.equal(cafe2c.isNamed(cafe1), true)
    assert.equal(cafe2c.isNamed(cafe2), true)
    assert.equal(cafe2c.isNamed(cafe1u), true)
    assert.equal(cafe2c.isNamed(cafe2u), true)
    assert.equal(cafe1uc.isNamed(cafe1), true)
    assert.equal(cafe1uc.isNamed(cafe2), true)
    assert.equal(cafe1uc.isNamed(cafe1u), true)
    assert.equal(cafe1uc.isNamed(cafe2u), true)
    assert.equal(cafe2uc.isNamed(cafe1), true)
    assert.equal(cafe2uc.isNamed(cafe2), true)
    assert.equal(cafe2uc.isNamed(cafe1u), true)
    assert.equal(cafe2uc.isNamed(cafe2u), true)

    assert.equal(nc.cwd.children().length, 1)
  })

  test('nocase: false', () => {
    const nc = new PathScurry('', { nocase: false })
    const cafe1c = nc.cwd.child(cafe1)
    const cafe2c = nc.cwd.child(cafe2)
    const cafe1uc = nc.cwd.child(cafe1u)
    const cafe2uc = nc.cwd.child(cafe2u)

    assert.equal(cafe1c, cafe2c)
    assert.equal(cafe1uc, cafe2uc)
    assert.notEqual(cafe1c, cafe1uc)
    assert.notEqual(cafe2c, cafe2uc)

    assert.equal(cafe1c.isNamed(cafe1), true)
    assert.equal(cafe1c.isNamed(cafe2), true)
    assert.equal(cafe1c.isNamed(cafe1u), false)
    assert.equal(cafe1c.isNamed(cafe2u), false)
    assert.equal(cafe2c.isNamed(cafe1), true)
    assert.equal(cafe2c.isNamed(cafe2), true)
    assert.equal(cafe2c.isNamed(cafe1u), false)
    assert.equal(cafe2c.isNamed(cafe2u), false)
    assert.equal(cafe1uc.isNamed(cafe1), false)
    assert.equal(cafe1uc.isNamed(cafe2), false)
    assert.equal(cafe1uc.isNamed(cafe1u), true)
    assert.equal(cafe1uc.isNamed(cafe2u), true)
    assert.equal(cafe2uc.isNamed(cafe1), false)
    assert.equal(cafe2uc.isNamed(cafe2), false)
    assert.equal(cafe2uc.isNamed(cafe1u), true)
    assert.equal(cafe2uc.isNamed(cafe2u), true)

    assert.equal(nc.cwd.children().length, 2)
  })
})

test('inflight readdirCB calls', () =>
  new Promise<void>(end => {
    const td: { [k: string]: {} } = {}
    for (let i = 0; i < 100; i++) {
      td[String(i)] = {}
    }
    const results: Set<string>[] = []
    const ps = new PathScurry(testdir(td))
    for (let i = 0; i < 100; i++) {
      ps.cwd.readdirCB((er, res) => {
        if (er) throw er
        results.push(new Set(res.map(r => r.name)))
        if (results.length === 100) next()
      })
    }
    const next = () => {
      assert.equal(results[0]?.size, 100)
      for (let i = 1; i < 100; i++) {
        assert.deepEqual(results[i], results[0])
      }
      end()
    }
  }))

test('reads of a directory that overlap add each entry one time', async () => {
  const td = testdir({ a: '', b: '', c: {} })
  const names = ['a', 'b', 'c']
  const sorted = (entries: PathBase[]) => entries.map(e => e.name).sort()

  const pw = new PathScurry(td)
  const async = pw.cwd.readdir()
  const sync = pw.cwd.readdirSync()
  assert.deepEqual(sorted(sync), names)
  assert.deepEqual(await async, sync)
  assert.deepEqual(pw.cwd.readdirCached(), sync)

  const pw2 = new PathScurry(td)
  const cb = new Promise<PathBase[]>(res =>
    pw2.cwd.readdirCB((_, entries) => res(entries)),
  )
  const sync2 = pw2.cwd.readdirSync()
  assert.deepEqual(sorted(sync2), names)
  assert.deepEqual(await cb, sync2)
  // a lookup of a missing name adds a provisional child
  pw2.cwd.resolve('missing')
  assert.deepEqual(pw2.cwd.readdirCached(), sync2)
})

test('inflight async readdir calls', () =>
  new Promise<void>(end => {
    const td: { [k: string]: {} } = {}
    for (let i = 0; i < 100; i++) {
      td[String(i)] = {}
    }
    const results: Set<string>[] = []
    const ps = new PathScurry(testdir(td))
    for (let i = 0; i < 100; i++) {
      ps.cwd.readdir().then(res => {
        results.push(new Set(res.map(r => r.name)))
        if (results.length === 100) next()
      })
    }
    const next = () => {
      assert.equal(results[0]?.size, 100)
      for (let i = 1; i < 100; i++) {
        assert.deepEqual(results[i], results[0])
      }
      end()
    }
  }))

test('can use file url as cwd option', () => {
  const fileURL = pathToFileURL(process.cwd())
  const fileURLString = String(fileURL)
  const ps = new PathScurry(process.cwd())
  const pu = new PathScurry(fileURL)
  const pus = new PathScurry(fileURLString)
  assert.equal(ps.cwd.fullpath(), process.cwd())
  assert.equal(pu.cwd.fullpath(), process.cwd())
  assert.equal(pus.cwd.fullpath(), process.cwd())
})

test('depth', () => {
  const ps = new PathScurry('/a/b/c/d')
  assert.equal(ps.depth(), 4)
  assert.equal(ps.depth('e/../g'), 5)
  assert.equal(ps.root.depth(), 0)
  assert.equal(ps.cwd.depth(), 4)
  assert.equal(ps.cwd.parent?.depth(), 3)
})

test('lstat() fills out stat fields', async () => {
  const cwd = testdir({
    sync: '',
    async: '',
  })
  const ps = new PathScurry(cwd)
  const a = await ps.lstat('async')
  if (!a) throw new Error('failed async lstat')
  const ast = lstatSync(cwd + '/async')
  // some of these became non-iterable in node 24
  const fields = new Set<keyof Stats>(
    (Object.keys(ast) as (keyof Stats)[]).concat([
      'atime',
      'mtime',
      'ctime',
      'birthtime',
    ] as (keyof Stats)[]),
  )
  for (const field of fields) {
    const value = ast[field]
    const found = a[field as keyof Path]
    if (value instanceof Date) {
      assert.equal(
        (found as Date).toISOString(),
        value.toISOString(),
        field,
      )
    } else {
      assert.equal<unknown>(found, value, field)
    }
  }
  const s = ps.lstatSync('sync')
  if (!s) throw new Error('failed sync lstat')
  const sst = lstatSync(cwd + '/sync')
  for (const field of fields) {
    const value = sst[field]
    const found = s[field as keyof Path]
    if (value instanceof Date) {
      assert.equal(
        (found as Date).toISOString(),
        value.toISOString(),
        field,
      )
    } else {
      assert.equal<unknown>(found, value, field)
    }
  }
})

test('custom FS override option', async () => {
  let calledLstatSync = 0
  let calledLstat = 0
  const myfs: FSOption = {
    lstatSync: (path: string) => {
      calledLstatSync++
      return lstatSync(path)
    },
    promises: {
      lstat: async (path: string) => {
        calledLstat++
        return lstat(path)
      },
    },
  }
  const cwd = testdir({})

  const psNoOption = new PathScurry(cwd)
  psNoOption.lstatSync()
  await psNoOption.lstat()
  assert.equal(calledLstat, 0)
  assert.equal(calledLstatSync, 0)

  const psDefaultOption = new PathScurry(cwd, { fs })
  psDefaultOption.lstatSync()
  await psDefaultOption.lstat()
  assert.equal(calledLstat, 0)
  assert.equal(calledLstatSync, 0)

  const psCustomFS = new PathScurry(cwd, { fs: myfs })
  psCustomFS.lstatSync()
  await psCustomFS.lstat()
  assert.equal(calledLstat, 1)
  assert.equal(calledLstatSync, 1)

  const psCustomSync = new PathScurry(cwd, {
    fs: {
      ...myfs,
      promises: undefined,
    },
  })
  psCustomSync.lstatSync()
  await psCustomSync.lstat()
  assert.equal(calledLstat, 1)
  assert.equal(calledLstatSync, 2)
})

test('new windows roots use the same fs', async () => {
  const seen: string[] = []
  const lstatSync = (p: string) => {
    seen.push(p)
    return lstatSync_(process.cwd())
  }
  const lstatSync_ = fs.lstatSync
  const pw = new PathScurryWin32('C:\\a', { fs: { lstatSync } })
  for (const p of ['D:\\x', '\\\\host\\share\\y']) {
    const r = pw.cwd.resolve(p)
    assert.notEqual(r.root, pw.root)
    r.lstatSync()
  }
  assert.deepEqual(seen, ['D:\\x', '\\\\HOST\\SHARE\\y'])
  assert.equal(pw.cwd.resolve('D:\\x').root.nocase, true)
  const pc = new PathScurryWin32('C:\\a', { nocase: false })
  assert.equal(pc.cwd.resolve('D:\\x').root.nocase, false)
})

test('relative paths when constructed at the root', () => {
  const ps = new PathScurryPosix('/')
  assert.equal(ps.cwd.relative(), '')
  assert.equal(ps.cwd.relativePosix(), '')
  assert.equal(ps.relative('/a'), 'a')
  assert.equal(ps.relativePosix('/a/b'), 'a/b')

  const pw = new PathScurryWin32('C:\\')
  assert.equal(pw.cwd.relative(), '')
  assert.equal(pw.cwd.relativePosix(), '')
  assert.equal(pw.relative('C:\\a'), 'a')
  assert.equal(pw.relativePosix('C:\\a\\b'), 'a/b')
})

test('paths on other windows roots are not relative to the cwd', () => {
  for (const cwd of ['C:\\', 'C:\\x']) {
    const pw = new PathScurryWin32(cwd)
    assert.equal(pw.cwd.isCWD, true)
    assert.equal(pw.cwd.resolve('D:\\a').root.isCWD, false)
    assert.equal(pw.relative('D:\\'), 'D:\\')
    assert.equal(pw.relative('D:\\a'), 'D:\\a')
    assert.equal(pw.relativePosix('D:\\a'), '//?/D:/a')
    assert.equal(pw.relative('//host/share/a'), '\\\\HOST\\SHARE\\a')
    assert.equal(pw.relativePosix('//host/share/a'), '//HOST/SHARE/a')
    // the cwd moves to another root, and then back
    pw.chdir('D:\\')
    assert.equal(pw.cwd.isCWD, true)
    assert.equal(pw.root.isCWD, false)
    assert.equal(pw.relative('D:\\a'), 'a')
    assert.equal(pw.relative('C:\\a'), 'C:\\a')
    pw.chdir(cwd)
    assert.equal(pw.cwd.resolve('D:\\').isCWD, false)
    assert.equal(pw.relative('D:\\a'), 'D:\\a')
  }
})

test('chdir', async () => {
  const ps = new PathScurry()
  const oldCwd = ps.cwd
  const a = ps.cwd.resolve('a')

  const oldRoot = ps.root
  const rfp = oldRoot.fullpath()
  const rfpp = oldRoot.fullpathPosix()
  assert.equal(oldRoot.relative(), rfp)
  assert.equal(oldRoot.relativePosix(), rfpp)

  assert.equal(a.relative(), 'a')
  assert.equal(a.relativePosix(), 'a')
  const bc = a.resolve('b/c')
  assert.equal(bc.relativePosix(), 'a/b/c')
  const p = ps.cwd.resolve('..')
  assert.equal(p.relative(), '..')

  ps.chdir('x')
  assert.equal(a.relativePosix(), '../a')
  assert.equal(a.relative(), `..${ps.sep}a`)
  assert.equal(bc.relativePosix(), '../a/b/c')
  assert.equal(p.relative(), `..${ps.sep}..`)
  assert.equal(p.relativePosix(), `../..`)
  assert.equal(ps.cwd.resolve('..'), oldCwd)
  assert.equal(oldCwd.relative(), '..')
  assert.equal(oldCwd.relativePosix(), '..')

  assert.equal(ps.root, oldRoot, 'root unchanged')
  assert.equal(ps.root.fullpath(), rfp, 'root fullpath unchanged')
  assert.equal(
    ps.root.fullpathPosix(),
    rfpp,
    'root fullpathPosix unchanged',
  )
  assert.equal(ps.root.relative(), rfp, 'root relative unchanged')
  assert.equal(
    ps.root.relativePosix(),
    rfpp,
    'root relativePosix unchanged',
  )

  // now change to somewhere a bit more different
  ps.chdir(ps.cwd.resolve('../../i/j/k/l'))
  assert.equal(
    oldCwd.relative(),
    relative(ps.cwd.fullpath(), oldCwd.fullpath()),
  )
  assert.equal(a.relative(), relative(ps.cwd.fullpath(), a.fullpath()))
  assert.equal(bc.relative(), relative(ps.cwd.fullpath(), bc.fullpath()))

  // verify no-op changes nothing
  const expect = {
    newCwd: ps.cwd.fullpath(),
    oldcwdf: oldCwd.fullpath(),
    oldcwdr: oldCwd.relative(),
    oldcwdrp: oldCwd.relativePosix(),
    ar: a.relative(),
    arp: a.relativePosix(),
    rr: oldRoot.relative(),
    rrp: oldRoot.relativePosix(),
  }
  ps.chdir(ps.cwd.fullpath())
  assert.deepEqual(
    {
      newCwd: ps.cwd.fullpath(),
      oldcwdf: oldCwd.fullpath(),
      oldcwdr: oldCwd.relative(),
      oldcwdrp: oldCwd.relativePosix(),
      ar: a.relative(),
      arp: a.relativePosix(),
      rr: oldRoot.relative(),
      rrp: oldRoot.relativePosix(),
    },
    expect,
  )
})

test('chdir invalidates resolve() and resolvePosix() caches', () => {
  const ps = new PathScurry('/some/cwd/a')
  const before = ps.resolve('file.txt')
  const beforePosix = ps.resolvePosix('file.txt')
  assert.equal(before, ps.cwd.resolve('file.txt').fullpath())
  assert.equal(beforePosix, ps.cwd.resolve('file.txt').fullpathPosix())
  ps.chdir('../b')
  const expect = ps.cwd.resolve('file.txt')
  assert.notEqual(ps.resolve('file.txt'), before)
  assert.equal(ps.resolve('file.txt'), expect.fullpath())
  assert.notEqual(ps.resolvePosix('file.txt'), beforePosix)
  assert.equal(ps.resolvePosix('file.txt'), expect.fullpathPosix())
})

describe('link targets in multiply nested symlinks', () => {
  const cwd = testdir({
    dir_baz: {
      bar: symlink('../dir_bar'),
    },
    dir_bar: {
      foo: symlink('../dir_foo'),
    },
    dir_foo: {
      'foo.txt': 'hello',
    },
  })
  test('async', async () => {
    const p = new PathScurry(cwd)
    const link = p.cwd.resolve('./dir_baz/bar/foo')
    assert(await (await link.readlink())?.lstat(), 'found the link target')
  })
  test('sync', () => {
    const p = new PathScurry(cwd)
    const link = p.cwd.resolve('./dir_baz/bar/foo')
    assert(link.readlinkSync()?.lstatSync(), 'found the link target')
  })
})

test('walk rejects predicate errors', async () => {
  const td = testdir({
    direct: '',
    nested: { file: '' },
    links: { linked: symlink('../nested') },
  })
  for (const name of ['direct', 'nested', 'file']) {
    const error = new Error(`filter failed at ${name}`)
    await assert.rejects(
      new PathScurry(td).walk({
        filter: entry => {
          if (entry.name === name) throw error
          return true
        },
      }),
      { message: error.message },
    )
  }
  for (const follow of [false, true]) {
    const error = new Error('walkFilter failed')
    await assert.rejects(
      new PathScurry(td).walk({
        follow,
        walkFilter: () => {
          throw error
        },
      }),
      { message: error.message },
    )
  }
  const linkError = new Error('walkFilter failed on link target')
  await assert.rejects(
    new PathScurry(td + '/links').walk({
      follow: true,
      walkFilter: () => {
        throw linkError
      },
    }),
    { message: linkError.message },
  )
})

test('iterate does not follow cached symlinks without follow:true', async () => {
  const td = testdir({
    root: {
      real: { f: '' },
      link1: symlink('real'),
      escape: symlink('../outside'),
    },
    outside: { secret: '' },
  })
  const root = resolve(td, 'root')
  const rel = (e: PathBase) => e.relativePosix()
  const expect = ['', 'escape', 'link1', 'real', 'real/f']

  const collect = (s: AsyncIterable<PathBase> | Iterable<PathBase>) =>
    (async () => {
      const r: string[] = []
      for await (const e of s) r.push(rel(e))
      return r.sort()
    })()

  // warm the cache with a follow:true walk
  const p = new PathScurry(root)
  assert.deepEqual(await collect(p.iterate({ follow: false })), expect)
  await collect(p.iterate({ follow: true }))
  assert.deepEqual(await collect(p.iterate({ follow: false })), expect)
  assert.deepEqual(await collect(p.iterate()), expect)
  assert.deepEqual(await collect(p.iterateSync({ follow: false })), expect)
  assert.deepEqual(
    (await p.walk({ follow: false })).map(rel).sort(),
    expect,
  )

  // warm the cache with realpath() + lstat() of a link target
  const q = new PathScurry(root)
  const target = await q.realpath(q.cwd.resolve('escape'))
  assert(target)
  await q.lstat(target)
  assert.deepEqual(await collect(q.iterate({ follow: false })), expect)
})

test('resolve cache drops its entries when it is full', () => {
  const pw = new PathScurry(testdir())
  for (let run = 0; run < 2; run++) {
    for (let i = 0; i < 300; i++) {
      assert.equal(
        pw.resolve(`x${i}`),
        resolve(pw.cwd.fullpath(), `x${i}`),
      )
      assert.equal(
        pw.resolvePosix(`x${i}`),
        pw.cwd.resolve(`x${i}`).fullpathPosix(),
      )
    }
  }
})

describe('iterate', () => {
  test('consumer slower than the walk', async () => {
    const files: { [name: string]: string } = {}
    for (let i = 0; i < 100; i++) files[`f${i}`] = ''
    const dirs: { [name: string]: typeof files } = {}
    for (let i = 0; i < 40; i++) dirs[`d${i}`] = files
    const pw = new PathScurry(testdir(dirs))
    // the walk finds entries only as fast as a directory read
    const fresh = new Set<Path>()
    for await (const p of pw.iterate()) fresh.add(p)
    assert.equal(fresh.size, 1 + 40 + 40 * 100)
    // all entries are cached now, so the walk fills the buffer in full
    // each time that the consumer takes an entry
    const cached = new Set<Path>()
    for await (const p of pw) cached.add(p)
    assert.deepEqual(cached, fresh)
  })

  test('batches of a cached tree hold many directories', async () => {
    const files: { [name: string]: string } = {}
    for (let i = 0; i < 10; i++) files[`f${i}`] = ''
    const dirs: { [name: string]: typeof files } = {}
    for (let i = 0; i < 10; i++) dirs[`d${i}`] = files
    const pw = new PathScurry(testdir(dirs))
    const all = new Set(pw.walkSync())
    const batches: Path[][] = []
    for await (const batch of pw.iterateBatches()) batches.push(batch)
    // the start entry, and then all the rest, because the walk reads
    // cached directories until the buffer is full
    assert.deepEqual(
      batches.map(b => b.length),
      [1, 110],
    )
    assert.deepEqual(new Set(batches.flat()), all)
  })

  test('filter throws while next() waits', async () => {
    const pw = new PathScurry(testdir({ a: '' }))
    const er = new Error('filter failed')
    const it = pw.iterate({
      filter: e => {
        if (e.name === 'a') throw er
        return true
      },
    })
    assert.equal((await it.next()).value, pw.cwd)
    const second = it.next()
    const third = it.next()
    await assert.rejects(second, { message: er.message })
    assert.deepEqual(await third, { value: undefined, done: true })
    assert.deepEqual(await it.next(), { value: undefined, done: true })
  })

  test('filter throws when no next() waits', async () => {
    const pw = new PathScurry(testdir({ a: '' }))
    pw.readdirSync()
    const er = new Error('filter failed')
    const it = pw.iterate({
      filter: e => {
        if (e.name === 'a') throw er
        return true
      },
    })
    // the cached readdir runs the filter before this next() returns
    assert.equal((await it.next()).value, pw.cwd)
    await assert.rejects(it.next(), { message: er.message })
    assert.deepEqual(await it.next(), { value: undefined, done: true })
  })

  test('return() while a readdir is in flight', async () => {
    const pw = new PathScurry(testdir({ a: '' }))
    const it = pw.iterate()
    const first = it.next()
    const second = it.next()
    assert.equal((await first).value, pw.cwd)
    assert.deepEqual(await it.return?.(), { value: undefined, done: true })
    assert.deepEqual(await second, { value: undefined, done: true })
    // this callback runs after the one that the walk added
    await new Promise<void>(res => pw.cwd.readdirCB(() => res()))
    assert.deepEqual(await it.next(), { value: undefined, done: true })
  })
})

describe('directory with enough entries for a name index', () => {
  const files: { [name: string]: string } = {}
  for (let i = 0; i < 40; i++) files[`f${i}`] = ''
  const names = Object.keys(files)

  test('resolve, then readdir', () => {
    const pw = new PathScurry(testdir(files), { nocase: true })
    // some of these exist, some do not, and case does not matter
    const real = names
      .slice(0, 20)
      .map(n => pw.cwd.resolve(n.toUpperCase()))
    const missing = names.map(n => pw.cwd.resolve(`no-${n}`))
    const entries = pw.readdirSync()
    assert.deepEqual(new Set(entries.map(e => e.name)), new Set(names))
    for (const p of real) {
      assert.equal(entries.includes(p), true, p.name)
      assert.equal(p.isFile(), true)
      assert.equal(pw.cwd.resolve(p.name), p)
    }
    for (const p of missing) {
      assert.equal(entries.includes(p), false, p.name)
      assert.equal(p.isENOENT(), true)
      assert.equal(pw.cwd.resolve(p.name), p)
    }
    const children = pw.cwd.children()
    assert.equal(children.length, 80)
    assert.equal(children.provisional, 40)
  })

  test('readdir, then resolve', async () => {
    const pw = new PathScurry(testdir(files))
    const entries = await pw.readdir()
    for (const e of entries) assert.equal(pw.cwd.resolve(e.name), e)
    const missing = pw.cwd.resolve('missing')
    assert.equal(missing.isUnknown(), true)
    assert.equal(pw.cwd.resolve('missing'), missing)
    assert.deepEqual(await pw.readdir(), entries)
  })
})

describe('lazy directory entries', () => {
  const files = {
    file: '',
    dir: { x: '' },
    link: symlink('dir'),
    'caf\u00e9': '',
  }
  const names = Object.keys(files).sort()
  const namesOf = (entries: DirEntries) => {
    const list: string[] = []
    for (let i = 0; i < entries.length; i++) list.push(entries.name(i))
    return list.sort()
  }
  const find = (entries: DirEntries, name: string) => {
    for (let i = 0; i < entries.length; i++) {
      if (entries.name(i) === name) return i
    }
    throw new Error(`no entry named ${name}`)
  }
  const lazyCB = (p: PathBase, allowZalgo?: boolean) =>
    new Promise<DirEntries>(res => p.readdirLazyCB(res, allowZalgo))

  test('names and types, with no Path objects', () => {
    const pw = new PathScurry(testdir(files))
    const entries = pw.cwd.readdirLazySync()
    assert.equal(entries instanceof DirEntries, true)
    assert.equal(entries.dir, pw.cwd)
    assert.equal(entries.length, 4)
    assert.deepEqual(namesOf(entries), names)
    assert.equal(pw.cwd.calledReaddir(), true)
    const types = ['file', 'dir', 'link'].map(name => {
      const i = find(entries, name)
      return [
        entries.isUnknown(i),
        entries.isDirectory(i),
        entries.isSymbolicLink(i),
        entries.canReaddir(i),
        entries.cached(i),
      ]
    })
    assert.deepEqual(types, [
      [false, false, false, false, undefined],
      [false, true, false, true, undefined],
      [false, false, true, true, undefined],
    ])
  })

  test('isNamed', () => {
    const pw = new PathScurry(testdir(files), { nocase: false })
    const entries = pw.cwd.readdirLazySync()
    const file = find(entries, 'file')
    const cafe = find(entries, 'caf\u00e9')
    assert.equal(entries.isNamed(file, 'file'), true)
    assert.equal(entries.isNamed(file, 'FILE'), false)
    assert.equal(entries.isNamed(cafe, 'FILE'), false)
    assert.equal(entries.isNamed(cafe, 'cafe\u0301'), true)
    assert.equal(entries.isNamed(file, 'cafe\u0301'), false)
    assert.equal(entries.cached(file), undefined)
    assert.equal(entries.cached(cafe), undefined)

    const nocase = new PathScurry(pw.cwd.fullpath(), { nocase: true })
    const folded = nocase.cwd.readdirLazySync()
    assert.equal(folded.isNamed(find(folded, 'file'), 'FILE'), true)
    assert.equal(folded.isNamed(find(folded, 'file'), 'DIR'), false)
    assert.equal(
      folded.isNamed(find(folded, 'caf\u00e9'), 'CAFE\u0301'),
      true,
    )
  })

  test('path() makes the Path object one time', () => {
    const pw = new PathScurry(testdir(files))
    const entries = pw.cwd.readdirLazySync()
    for (const name of names) {
      const i = find(entries, name)
      const before = [
        entries.isUnknown(i),
        entries.isDirectory(i),
        entries.isSymbolicLink(i),
        entries.canReaddir(i),
        entries.isNamed(i, name),
        entries.isNamed(i, 'other'),
      ]
      const p = entries.path(i)
      assert.equal(p.name, name)
      assert.equal(p.parent, pw.cwd)
      assert.equal(entries.path(i), p)
      assert.equal(entries.cached(i), p)
      assert.equal(pw.cwd.resolve(name), p)
      assert.deepEqual(
        [
          p.isUnknown(),
          p.isDirectory(),
          p.isSymbolicLink(),
          p.canReaddir(),
          p.isNamed(name),
          p.isNamed('other'),
        ],
        before,
        name,
      )
      // the answers now come from the Path object
      assert.deepEqual(
        [
          entries.isUnknown(i),
          entries.isDirectory(i),
          entries.isSymbolicLink(i),
          entries.canReaddir(i),
          entries.isNamed(i, name),
          entries.isNamed(i, 'other'),
        ],
        before,
        name,
      )
    }
    assert.equal(
      entries.path(find(entries, 'dir')).readdirLazySync().name(0),
      'x',
    )
  })

  test('a lookup or a readdir makes all of the Path objects', () => {
    for (const read of [
      (p: PathBase) => p.readdirSync(),
      (p: PathBase) => p.readdirCached(),
      (p: PathBase) => p.children().slice(),
      (p: PathBase) => (p.resolve('file'), p.readdirCached()),
    ]) {
      const pw = new PathScurry(testdir(files))
      const entries = pw.cwd.readdirLazySync()
      const first = entries.path(0)
      const paths = read(pw.cwd)
      assert.deepEqual(paths.map(p => p.name).sort(), names)
      assert.equal(paths[0], first)
      for (let i = 0; i < entries.length; i++) {
        assert.equal(entries.cached(i), paths[i])
      }
      assert.equal(pw.cwd.resolve('file').isFile(), true)
      assert.equal(pw.cwd.resolve('file').canReaddir(), false)
      // another lazy read gives the same entries
      const again = pw.cwd.readdirLazySync()
      assert.deepEqual(namesOf(again), names)
      assert.equal(again.cached(0), first)
    }
  })

  test('a lazy read after a readdir has all of the Path objects', () => {
    const pw = new PathScurry(testdir(files))
    const paths = pw.cwd.readdirSync()
    const entries = pw.cwd.readdirLazySync()
    assert.equal(entries.length, paths.length)
    for (let i = 0; i < entries.length; i++) {
      assert.equal(entries.cached(i), paths[i])
      assert.equal(entries.name(i), entries.path(i).name)
    }
  })

  test('a lazy read of a directory with provisional children', () => {
    const pw = new PathScurry(testdir(files))
    const file = pw.cwd.resolve('file')
    const missing = pw.cwd.resolve('missing')
    const entries = pw.cwd.readdirLazySync()
    assert.deepEqual(namesOf(entries), names)
    assert.equal(entries.cached(find(entries, 'file')), file)
    assert.equal(file.isFile(), true)
    assert.equal(missing.isENOENT(), true)
    for (let i = 0; i < entries.length; i++) {
      assert.equal(entries.cached(i) instanceof Path, true)
    }
  })

  test('a lazy re-read with the same count gives the new names', () => {
    const td = testdir({ d: { a: '' } })
    const pw = new PathScurry(td)
    const d = pw.cwd.resolve('d')
    assert.equal(d.readdirLazySync().name(0), 'a')
    rimrafSync(td + '/d')
    writeFileSync(td + '/d', '')
    assert.equal(d.lstatSync()?.isFile(), true)
    rimrafSync(td + '/d')
    fs.mkdirSync(td + '/d/z', { recursive: true })
    assert.equal(d.lstatSync()?.isDirectory(), true)
    const entries = d.readdirLazySync()
    assert.equal(entries.length, 1)
    assert.equal(entries.name(0), 'z')
    assert.equal(entries.path(0).name, 'z')
    assert.equal(entries.isDirectory(0), true)
  })

  test('a path that is not a directory, or does not exist', async () => {
    const pw = new PathScurry(testdir(files))
    const file = pw.cwd.resolve('file')
    const missing = pw.cwd.resolve('missing')
    // not known to be a file yet, so this reads it, and fails
    assert.equal(file.readdirLazySync().length, 0)
    assert.equal(missing.readdirLazySync().length, 0)
    assert.equal(missing.isENOENT(), true)
    pw.cwd.readdirLazySync()
    // now it is known that they can not be read
    assert.equal(file.canReaddir(), false)
    assert.equal(file.readdirLazySync().length, 0)
    assert.equal((await lazyCB(file)).length, 0)
    assert.equal((await lazyCB(file, true)).length, 0)
    assert.equal((await lazyCB(missing)).length, 0)
    assert.equal((await lazyCB(pw.cwd.resolve('dir/nope'))).length, 0)
  })

  test('entries that become missing', () => {
    const pw = new PathScurry(testdir(files))
    const dir = pw.cwd.resolve('dir')
    const entries = dir.readdirLazySync()
    assert.equal(entries.length, 1)
    rimrafSync(dir.fullpath())
    // the lstat marks the directory and its entries as missing
    assert.equal(dir.lstatSync(), undefined)
    assert.equal(dir.readdirLazySync().length, 0)
    assert.equal(entries.cached(0)?.isENOENT(), true)
    assert.equal(entries.canReaddir(0), false)
  })

  test('readdirLazyCB', async () => {
    const pw = new PathScurry(testdir(files))
    let sync = true
    const inFlight = [
      lazyCB(pw.cwd, true).then(entries => {
        assert.equal(sync, false)
        return entries
      }),
      lazyCB(pw.cwd),
      new Promise<PathBase[]>(res =>
        pw.cwd.readdirCB((_, paths) => res(paths)),
      ),
    ] as const
    sync = false
    const [a, b, paths] = await Promise.all(inFlight)
    assert.deepEqual(namesOf(a), names)
    assert.deepEqual(namesOf(b), names)
    assert.deepEqual(paths.map(p => p.name).sort(), names)
    assert.equal(a.cached(0), paths[0])

    // cached, so the callback can run before the method returns
    let called = false
    pw.cwd.readdirLazyCB(entries => {
      called = true
      assert.deepEqual(namesOf(entries), names)
    }, true)
    assert.equal(called, true)
    called = false
    const deferred = lazyCB(pw.cwd).then(() => (called = true))
    assert.equal(called, false)
    await deferred

    // Path objects are only made on request
    const other = new PathScurry(pw.cwd.fullpath())
    const lazy = await lazyCB(other.cwd)
    assert.deepEqual(namesOf(lazy), names)
    assert.equal(lazy.cached(0), undefined)
  })

  test('a lazy read that finishes after another read', async () => {
    const pw = new PathScurry(testdir(files))
    const lazy = lazyCB(pw.cwd)
    const paths = pw.cwd.readdirSync()
    const entries = await lazy
    assert.equal(entries.length, 4)
    assert.deepEqual(pw.cwd.readdirCached(), paths)
    for (let i = 0; i < 4; i++) assert.equal(entries.cached(i), paths[i])
  })

  test('readdir() while a lazy read is in flight', async () => {
    const pw = new PathScurry(testdir(files))
    const lazy = lazyCB(pw.cwd)
    const paths = await pw.cwd.readdir()
    const entries = await lazy
    assert.deepEqual(paths.map(p => p.name).sort(), names)
    assert.equal(entries.length, 4)
    for (let i = 0; i < 4; i++) assert.equal(entries.cached(i), paths[i])
  })

  test('readdir errors, and entries of an unknown type', async () => {
    const dirent = (name: string) =>
      ({
        name,
        isFile: () => false,
        isDirectory: () => false,
        isSymbolicLink: () => false,
        isCharacterDevice: () => false,
        isBlockDevice: () => false,
        isSocket: () => false,
        isFIFO: () => false,
      }) as fs.Dirent
    const er = Object.assign(new Error('no'), { code: 'EACCES' })
    const td = testdir(files)
    const pw = new PathScurry(td, {
      fs: {
        readdirSync: (path: string) => {
          if (basename(path) === 'bad') throw er
          return [dirent('what')]
        },
        readdir: (
          path: string,
          _: unknown,
          cb: (er: Error | null, entries?: fs.Dirent[]) => void,
        ) => {
          if (basename(path) === 'bad') cb(er)
          else cb(null, [dirent('what')])
        },
      } as unknown as FSOption,
    })
    const entries = pw.cwd.readdirLazySync()
    assert.equal(entries.length, 1)
    assert.equal(entries.isUnknown(0), true)
    assert.equal(entries.canReaddir(0), true)
    assert.equal(entries.isDirectory(0), false)
    assert.equal(entries.isSymbolicLink(0), false)
    assert.equal(entries.path(0).isUnknown(), true)
    assert.equal(entries.path(0).canReaddir(), true)
    assert.equal(pw.cwd.resolve('bad').readdirLazySync().length, 0)
    assert.equal((await lazyCB(pw.cwd.resolve('x/bad'))).length, 0)
    assert.equal((await lazyCB(pw.cwd.resolve('what'))).length, 1)
  })
})
