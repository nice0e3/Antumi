import phoneHelper from './assets/antumi-phone.mjs?raw'
import phoneWrapper from './assets/antumi-phone.sh?raw'
import type { LinuxBackendPlace } from './linux-backend'
import type { LinuxTarget } from './linux-target'

// The stable entry point a phone runs over SSH. It lives outside the versioned backend folders so
// a later backend update does not change the command, and the desktop refreshes it on every connect.

export const PHONE_HELPER_MJS = phoneHelper
export const PHONE_HELPER_SH = phoneWrapper

// Written to a temporary file and moved into place: a phone may be running the old one.
const WRITE = [
  'umask 077',
  'dir=$1',
  'file=$2',
  'mkdir -p "$dir"',
  'tmp="$file.$$"',
  'cat > "$tmp"',
  'chmod 700 "$tmp"',
  'mv "$tmp" "$file"'
].join('\n')

async function write(target: LinuxTarget, dir: string, name: string, content: string): Promise<boolean> {
  const result = await target.run(['/bin/sh', '-c', WRITE, 'sh', dir, `${dir}/${name}`], {
    input: content,
    timeoutMs: 30_000
  })
  return result.code === 0
}

export async function installPhoneHelper(target: LinuxTarget, place: LinuxBackendPlace): Promise<boolean> {
  const dir = `${place.home}/.antumi/bin`
  return await write(target, dir, 'antumi-phone.mjs', PHONE_HELPER_MJS)
    && await write(target, dir, 'antumi-phone', PHONE_HELPER_SH)
}
