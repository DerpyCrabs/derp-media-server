import { Effect } from 'effect'

export const browserEffect = <A>(run: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => (error instanceof Error ? error : new Error(String(error), { cause: error })),
  })
