import { it, expect } from 'vitest'
import { uniqueOpenCodeProjectTools } from '../../../src/runtime/process/opencode-project-permissions.ts'
it('requires a unique native action across the full advertised Host inventory', () => {
  const names = new Map(['todo_write', 'TODO_WRITE', 'ok', 'item__', 'item🚀'].map((name) => [name, {}]))
  const selected = ['todo_write', 'ok', 'item__', 'missing']
  expect([...uniqueOpenCodeProjectTools(selected, names, 'win32')]).toEqual(['ok'])
  expect([...uniqueOpenCodeProjectTools(selected, names, 'darwin')]).toEqual(['todo_write', 'ok'])
})
