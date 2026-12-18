import { ZodError } from 'zod'

// Why the last attempt to reach core failed, in one line. A result core sent that this app cannot
// read names only where in it the problem is: the whole issue list would fill the tooltip.
export function connectionFailure(error: unknown): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    const at = issue?.path.map(String).join('.')
    return `unexpected result${at ? ` at ${at}` : ''}: ${issue?.message ?? error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}
