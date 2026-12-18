import { constrainedPidsLimit } from '../../host-limits'

// On a host whose pids limit is small, Codex's Tokio runtime and Rayon pool size themselves from
// the machine's CPUs and fill most of it with idle workers per conversation. Two of each keep a
// chat responsive without doing that; other hosts keep Codex's default pools. Commands Codex runs
// inherit these variables on a constrained host (docs/ARCHITECTURE.md, Agent 并发).
export const CODEX_THREAD_ENV = { TOKIO_WORKER_THREADS: '2', RAYON_NUM_THREADS: '2' }

const env = constrainedPidsLimit(process.platform) === null ? undefined : CODEX_THREAD_ENV

export function codexThreadEnv(): Record<string, string> | undefined { return env }
