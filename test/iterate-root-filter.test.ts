import { assert, test } from 'ubqtest'
import { type Path, PathScurry } from '../src/index.js'
import { testdir } from './fixtures/testdir.js'

test('iterator filters its root only when consumed', async () => {
  const pw = new PathScurry(testdir({ child: '' }))
  let calls = 0
  const filter = (entry: Path) => {
    if (entry === pw.cwd) calls++
    return true
  }

  const unused = pw.iterate({ filter })
  await unused.return?.()
  assert.deepEqual(await unused.next(), { value: undefined, done: true })
  assert.equal(calls, 0)

  const batches = pw.iterateBatches({ filter })
  assert.equal(calls, 0)
  assert.deepEqual(await batches.next(), { value: [pw.cwd], done: false })
  assert.deepEqual(await batches.next(), {
    value: [pw.cwd.resolve('child')],
    done: false,
  })
  assert.deepEqual(await batches.next(), { value: undefined, done: true })
  assert.equal(calls, 1)
})

test('root filter failure rejects the first next() call', async () => {
  const pw = new PathScurry()
  const error = new Error('root filter failed')
  const options = {
    filter: (entry: Path) => {
      assert.equal(entry, pw.cwd)
      throw error
    },
  }

  for (const iterate of ['iterate', 'iterateBatches'] as const) {
    const it = pw[iterate](options)
    await assert.rejects(it.next(), { message: error.message })
    assert.deepEqual(await it.next(), { value: undefined, done: true })
  }
})
