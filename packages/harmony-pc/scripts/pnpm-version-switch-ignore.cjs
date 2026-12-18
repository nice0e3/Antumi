// Preloaded into the build tree via NODE_OPTIONS. pnpm's pinned-version switch downloads a pnpm
// binary that does not exist for OpenHarmony arm64, and nested pnpm calls (build-plugins.mjs) are
// spawned without --pm-on-fail=ignore. Appending the flag to every pnpm invocation keeps them all
// on the brew copy, which is all this spike needs.
if (process.argv[1] && /pnpm(\.c?js|\.mjs)$/.test(process.argv[1]) && !process.argv.includes('--pm-on-fail=ignore')) {
  process.argv.push('--pm-on-fail=ignore')
}
