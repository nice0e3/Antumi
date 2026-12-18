// Where a Linux node-pty binding may run. A remote backend is built on Ubuntu 20.04, or on CentOS 7
// when built for servers older than that (build-linux-pty.mjs); the desktop package keeps its
// Ubuntu 22.04 baseline.
const BASELINES = {
  desktop: { name: 'Ubuntu 22.04', limits: { GLIBC: [2, 35] } },
  remote: { name: 'Ubuntu 20.04', limits: { GLIBC: [2, 31], GLIBCXX: [3, 4, 28], CXXABI: [1, 3, 12] } },
  'remote-legacy': { name: 'CentOS 7', limits: { GLIBC: [2, 17], GLIBCXX: [3, 4, 19], CXXABI: [1, 3, 7] } }
}

export function assertLinuxBindingCompatible(bytes, baseline = 'desktop') {
  if (!Object.hasOwn(BASELINES, baseline)) throw new Error(`[linux-binding] unknown Linux baseline ${baseline}`)
  const { name, limits } = BASELINES[baseline]
  const symbols = bytes.toString('latin1')
  for (const [family, limit] of Object.entries(limits)) {
    const versions = [...symbols.matchAll(new RegExp(`\\b${family}_(\\d+(?:\\.\\d+)+)\\b`, 'g'))]
      .map((match) => match[1].split('.').map(Number))
    const newest = versions.reduce((a, b) => compareVersions(a, b) < 0 ? b : a, [0])
    if (compareVersions(newest, limit) > 0) {
      throw new Error(`[linux-binding] node-pty needs ${family}_${newest.join('.')}, newer than ${name}'s ${family}_${limit.join('.')}: rebuild node-pty on ${name}`)
    }
  }
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0)
    if (difference) return difference
  }
  return 0
}
