// What window.open from a reply may hand to another app: a web page, or the user's own Obsidian
// vault. This is exactly the desktop app's window-open policy; nothing else may start an app.
export function externalUrlAllowed(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^obsidian:/i.test(url);
}
