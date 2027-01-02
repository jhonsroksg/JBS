import test from 'node:test'
import assert from 'node:assert/strict'
import { scheduleLoad } from '../scheduleLoad.js'

test('una carga cancelada antes del inicio no consulta datos', async () => {
  const calls = []
  const cancel = scheduleLoad(() => calls.push('anterior'))
  cancel()
  scheduleLoad(() => calls.push('actual'))
  assert.deepEqual(calls, [])
  await Promise.resolve()
  assert.deepEqual(calls, ['actual'])
})
