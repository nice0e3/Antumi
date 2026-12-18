import { launchFile, nodeLaunchHost, type LaunchHost } from '@antumi/protocol/node'
import { Rejection } from '../rejection'

// Whether an agent may start, given the version its CLI printed. No version is not an old one: a
// Windows shim Antumi cannot start without cmd, a crash and a timeout all print nothing, and
// asking for an upgrade then sends the user the wrong way.
export function checkCliVersion(command: string, version: string | null, compatible: boolean, upgrade: Rejection, env: NodeJS.ProcessEnv = process.env, host: LaunchHost = nodeLaunchHost): void {
  if (compatible) return
  if (version !== null) throw upgrade
  try {
    launchFile(command, [], env, host)
  } catch {
    throw new Rejection('command-needs-shell', `Windows 上 ${command} 只能经由 cmd 运行，Antumi 不经过 shell 启动 Agent`)
  }
  throw new Rejection('cli-version-unreadable', `运行 ${command} --version 没有读到版本号，请在终端里确认它能正常运行`)
}
