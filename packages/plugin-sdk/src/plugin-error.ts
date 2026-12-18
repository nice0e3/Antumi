import type { SourceFailure } from '../../protocol/src/source.js'
import { SourceError } from './source-error.js'

// An error whose message the user is shown as written. It is a SourceError, so it travels the way
// that one does (every handler kind keeps its message, and the source methods keep it too); only the
// name says what a command or event handler means by throwing it.
export class PluginError extends SourceError {
  constructor(message: string, code: SourceFailure = 'request-failed') {
    super(code, message)
    this.name = 'PluginError'
  }
}
