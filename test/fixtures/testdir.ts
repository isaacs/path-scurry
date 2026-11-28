import { statSync, symlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { testdir as plainTestdir, type Files } from 'ubqtest'

const target = Symbol('symlink target')
type Symlink = { [target]: string }

/** File names with their content. A value of `symlink()` is a link. */
export interface FilesWithLinks {
  [name: string]: string | Uint8Array | Symlink | FilesWithLinks
}

/** An entry of `testdir()` that is a symbolic link to `to`. */
export const symlink = (to: string): Symlink => ({ [target]: to })

// Windows needs the type of a link when it makes the link.
const isDir = (abs: string, to: string) => {
  try {
    return statSync(resolve(dirname(abs), to)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The `testdir()` of ubqtest, with symbolic links. It makes the links
 * after the files and folders, in the order of the object.
 */
export const testdir = (files: FilesWithLinks = {}): string => {
  const links: [path: string, to: string][] = []
  const withoutLinks = (files: FilesWithLinks, path: string): Files => {
    const plain: Files = {}
    for (const [name, value] of Object.entries(files)) {
      if (typeof value === 'string' || value instanceof Uint8Array) {
        plain[name] = value
      } else if (target in value) {
        links.push([`${path}/${name}`, value[target]])
      } else {
        plain[name] = withoutLinks(value, `${path}/${name}`)
      }
    }
    return plain
  }
  const dir = plainTestdir(withoutLinks(files, ''))
  for (const [path, to] of links) {
    const abs = dir + path
    symlinkSync(to, abs, isDir(abs, to) ? 'junction' : 'file')
  }
  return dir
}
