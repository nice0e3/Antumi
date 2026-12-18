// Matches UNC / network share prefixes, including Windows mixed separators like /\host or \/host.
// A WSL distro's share is this machine's own, and where a project opened on Windows may live.
export function isNetworkSharePath(path: string): boolean {
  return /^[\\/]{2}/.test(path) && !/^[\\/]{2}(?:wsl\$|wsl\.localhost)(?:[\\/]|$)/i.test(path)
}

function collapsesToNetworkShare(path: string): boolean {
  if (isNetworkSharePath(path)) return true
  const escaped = path.replaceAll('\\', '/').replaceAll('#', '%23').replaceAll('?', '%3F')
  try {
    return isNetworkSharePath(new URL(escaped, 'http://file').pathname)
  } catch {
    return true
  }
}

// Decodes an antumi-preview://file/... URL the same way Electron main consumes it, rejecting any
// path that becomes a UNC / network share after URL dot-segment normalization or percent-decoding.
export function decodePreviewRequestPath(urlString: string, win32 = false): string | null {
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return null
  }
  if (url.host !== 'file') return null
  let named: string
  try {
    named = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (collapsesToNetworkShare(named)) return null
  const spelled = win32 && /^\/[a-zA-Z]:\//.test(named) ? named.slice(1) : named
  if (collapsesToNetworkShare(spelled)) return null
  return spelled
}
