// The low byte is the primary SQLite result code, even for extended SQLITE_BUSY codes.
export function isSqliteBusy(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ERR_SQLITE_ERROR'
    && 'errcode' in error && typeof error.errcode === 'number' && (error.errcode & 0xff) === 5
}
