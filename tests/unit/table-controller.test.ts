import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { parseDelimited } from '@/features/table/delimited-text'
import type { TableWorkerRequest, TableWorkerResponse } from '@/features/table/delimited-worker'
import { tableController } from '@/features/table/table-controller'

test('cancel only publishes a rollback for an actual edit', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  const content = 'Name,Code\nAlice,001'
  class TestWorker {
    onmessage?: (event: Pick<MessageEvent<TableWorkerResponse>, 'data'>) => void
    postMessage({ id, source }: TableWorkerRequest) {
      this.onmessage?.({ data: { id, order: [1], data: parseDelimited(source ?? content) } })
    }
    terminate() {}
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker })
  try {
    for (const readOnly of [false, true]) {
      const changes: string[] = []
      const controller = tableController({
        path: 'table.csv',
        content,
        readOnly,
        onChange: (next) => changes.push(next),
        onBlur: () => {},
        onSave: () => Effect.void,
      })
      try {
        controller.select(1, 0)
        controller.cancel()
        expect(changes).toEqual([])
        controller.select(1, 0)
        controller.edit('Bob')
        controller.cancel()
        expect(changes).toEqual(readOnly ? [] : ['Name,Code\nBob,001', content])
      } finally {
        controller.lifetime.dispose()
      }
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor)
    else Reflect.deleteProperty(globalThis, 'Worker')
  }
})
