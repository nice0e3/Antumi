// A link in a reply opens as a web page (a dev server's http:// too) or an Obsidian note, as on
// desktop; any other scheme could dial, open a local file or start an app, so it stays plain text.
export function safeMarkdownLink(raw: string): string | null {
  const link = raw.trim()
  if (/[\u0000-\u001f\u007f-\u009f]/.test(link)) return null
  if (!/^https?:\/\/[^/?#\s\\]/i.test(link) && !/^obsidian:/i.test(link)) return null
  // Android matches an intent's scheme case-sensitively, and apps register theirs in lowercase.
  return link.replace(/^[a-z]+/i, (scheme: string) => scheme.toLowerCase())
}
