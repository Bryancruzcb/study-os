import { memoryStore } from './store'

test('nothing saved reads as undefined, and a saved null as null', async () => {
  const store = memoryStore()
  expect(await store.get('k')).toBeUndefined()
  await store.set('k', null)
  expect(await store.get('k')).toBeNull()
})

test('a copy goes in and a copy comes out, so a caller\'s later change never reaches what is saved', async () => {
  const store = memoryStore()
  const run = { answers: [1] }
  await store.set('k', run)
  run.answers.push(2)
  const read = await store.get<typeof run>('k')
  read!.answers.push(3)
  expect(await store.get('k')).toEqual({ answers: [1] })
})

test('update reads, changes and writes in one step and hands back what it wrote', async () => {
  const store = memoryStore()
  expect(await store.update<number[]>('k', old => [...(old ?? []), 1])).toEqual([1])
  expect(await store.update<number[]>('k', old => [...(old ?? []), 2])).toEqual([1, 2])
  expect(await store.get('k')).toEqual([1, 2])
})

test('keys are listed by prefix, and a deleted key is gone', async () => {
  const store = memoryStore()
  await store.set('u:ana:read:/a', 1)
  await store.set('u:bryan:read:/a', 2)
  await store.set('u:bryan:outbox', [])
  expect((await store.keys('u:bryan:')).sort()).toEqual(['u:bryan:outbox', 'u:bryan:read:/a'])
  expect(await store.keys()).toHaveLength(3)
  await store.delete('u:bryan:outbox')
  expect(await store.keys('u:bryan:')).toEqual(['u:bryan:read:/a'])
})
