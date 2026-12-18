import { common, Want } from '@kit.AbilityKit';
import { webSocket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { image } from '@kit.ImageKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { UIContext } from '@kit.ArkUI';
import { BrowserBridgeEndpoint } from '../host/HostClient';
import { externalUrlAllowed } from '../host/ExternalLink';
import { userHome } from '../shell/Home';

// The shell's half of the browser bridge: it holds the tabs, drives them, answers the site gate, and
// carries the agent's automation into each page with a script runJavaScript evaluates there.
//
// A tab's page is given a controller and nothing else. No proxy is registered for it, so a page can
// never call back into native code, and the shell stays on the far side of every address it loads.
//
// The page script installs window.__antumi on first use: a registry of element refs from the last
// snapshot and the operations themselves, each returning a JSON string the host unwraps. The script
// runs ahead of every call, so a page that navigated (and lost the registry) installs it again
// before the call reads it — and a call that lands mid-navigation fails as page-busy, never stale.

const DEFAULT_URL = 'about:blank';
// A check nobody answered is dropped rather than held forever: the tab simply stays where it is,
// which is what a refusal would have done anyway.
const GATE_TIMEOUT_MS = 25000;
// One userInput frame per typing burst, so a held key does not turn into a flood of frames.
const INPUT_QUIET_MS = 500;
// A window raised within this long of the source tab's last user input reads as the user's own
// click, as the desktop's hosted browser reads it.
const OPENED_BY_INPUT_MS = 2000;

// A name that is plainly a local server, the rule the protocol's own address normalisation uses.
// LOCAL_NAME reads a name as it was typed, brackets and all; LOCAL_HOST reads one already stripped of
// them, so the two write the IPv6 loopback differently on purpose.
const LOCAL_NAME = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0.0\.0)(:|\/|$)/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|0\.0.0\.0)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// The pause after an action before its snapshot is taken, and the caps on waiting for a page.
const ACTION_SETTLE_MS = 250;
const WAIT_POLL_MS = 250;
const WAIT_TIMEOUT_MS = 30000;
const MAX_WAIT_SECONDS = 30;
// A navigation waits for the page to settle before it answers, so the snapshot that comes back is of
// the page it went to. The settle covers the gap between loadUrl and the first onPageBegin.
const LOAD_SETTLE_MS = 400;
const LOAD_POLL_MS = 200;
const LOAD_TIMEOUT_MS = 10000;
// How long a held address waits for the page's own first load to end before it is sent anyway.
const ATTACH_SETTLE_MS = 600;
// One page's own console, kept for the agent; no network story exists in ArkWeb, so none is told.
const CONSOLE_LIMIT = 200;
const CONSOLE_TEXT_LIMIT = 4000;
// The page script builds a File from each upload's base64; a whole 20 MiB request in one
// runJavaScript would be a megabyte-sized string each way, so the shell takes less at once.
const MAX_INLINE_UPLOAD_BYTES = 4 * 1024 * 1024;
// Download progress events arrive many times a second; the wire hears of them, not that often.
const DOWNLOAD_EVENT_MS = 200;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
// The size a tab is laid out at when no panel and no viewport has said otherwise.
export const DEFAULT_BROWSER_VIEWPORT: BrowserViewport = { width: 1280, height: 800 };

export interface BrowserViewport {
  width: number;
  height: number;
}

// Where the panel holding the tabs sits on screen, and the size of the page inside it. The renderer
// measures the panel and sends the numbers; the host keeps them, so the page layer draws from them.
export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// What the page layer sees of one tab, and what goes back over the wire in its place.
export interface BrowserTabView {
  id: string;
  conversationId: string | null;
  userOwned?: boolean;
  url: string;
  title: string;
  loading: boolean;
  active: boolean;
  viewport: BrowserViewport | null;
  createdAt: number;
}

// How the renderer's word about the panel reaches the host: the renderer measures the panel and reports
// what it did, and the page layer draws from what the host was told. An id that names no tab is the
// renderer putting the panel away, and an empty rect is the panel having no size.
//
// A class rather than an interface because ArkTS has no object literals to fill one in: the shell builds
// this around the host it already holds, and nothing here reads back.
export class BrowserOverlay {
  private readonly host: BrowserHost;

  constructor(host: BrowserHost) {
    this.host = host;
  }

  show(tabId: string | null): void {
    this.host.show(tabId === null ? '' : tabId);
  }

  bounds(rect: BrowserRect): void {
    this.host.bounds(rect);
  }

  occluded(occluded: boolean): void {
    this.host.occlusion(occluded);
  }
}

// A frame in names the method, its id and its params. The id and the method are what every frame must
// carry; the params are one interface holding every method's, so a key one of them does not read is
// simply absent rather than an error.
interface WireIn {
  id: number;
  method: string;
  params?: WireParams;
}

interface WireParams {
  conversationId?: string;
  url?: string;
  tabId?: string;
  to?: WireNavigateTo;
  viewport?: WireViewport;
  checkId?: string;
  allow?: boolean;
  ref?: string;
  button?: string;
  double?: boolean;
  modifiers?: string[];
  text?: string;
  submit?: boolean;
  replace?: boolean;
  key?: string;
  direction?: string;
  amount?: number;
  values?: string[];
  textGone?: string;
  seconds?: number;
  sinceNavigation?: boolean;
  requestId?: string;
  fullPage?: boolean;
  files?: WireUploadFile[];
  id?: string;
  action?: string;
}

interface WireNavigateTo {
  url?: string;
  history?: string;
}

interface WireViewport {
  width?: number;
  height?: number;
}

interface WireUploadFile {
  name: string;
  mimeType: string;
  data: string;
}

// A frame out names the request it answers, then carries either a result or an error. Each method's
// result is its own shape, so the shapes are declared apart and a method only ever builds its own.
interface WireOut {
  id: number;
  result?: WireResult | WireDownload[];
  error?: WireOutError;
}

interface WireOutError {
  reason: string;
  message: string;
}

type WireResult = WireOk | WireStatus | WireTabs | WireNavigation | BrowserTabView |
  WireAction | WireScreenshot | WireConsoleResult;

interface WireOk {
  ok: boolean;
}

interface WireStatus {
  state: string;
  running: boolean;
}

interface WireTabs {
  tabs: BrowserTabView[];
}

interface WireNavigation {
  tab: BrowserTabView;
  outcome: string;
  snapshot: string | null;
}

// An action's answer: the tab and a fresh snapshot of the page it acted on.
interface WireAction {
  tab: BrowserTabView;
  snapshot: string;
}

interface WireScreenshot {
  tab: BrowserTabView;
  jpeg: string;
}

interface WireConsoleMessage {
  level: string;
  text: string;
  at: number;
}

interface WireFailedRequest {
  method: string;
  url: string;
  failure: string;
}

interface WireConsoleResult {
  messages: WireConsoleMessage[];
  errors: string[];
  failedRequests: WireFailedRequest[];
}

// One download as the wire tells of it, the shape core's own records read.
interface WireDownload {
  id: string;
  tabId: string;
  conversationId: string | null;
  url: string;
  filename: string;
  path: string;
  receivedBytes: number;
  totalBytes: number;
  state: string;
  paused: boolean;
  startedAt: number;
  finishedAt: number | null;
}

// An event out names itself, and carries only the fields its own event needs.
interface WireEvent {
  event: string;
  status?: WireStatus;
  tabs?: BrowserTabView[];
  checkId?: string;
  tabId?: string;
  conversationId?: string | null;
  host?: string;
  url?: string;
  downloads?: WireDownload[];
}

// A navigation the gate is holding while the user decides.
interface GateCheck {
  checkId: string;
  tabId: string;
  conversationId: string | null;
  url: string;
  timer: number;
}

// A navigate request parked until the gate answers it.
interface NavWaiter {
  id: number;
  tabId: string;
}

// An operation the page script ran, as its JSON came back.
interface PageOpResult {
  ok: boolean;
  value?: string | boolean | null;
  error?: string;
  message?: string;
}

interface ClickArgs {
  ref: string;
  button: string;
  double: boolean;
  modifiers: string[];
}

interface TypeArgs {
  ref: string;
  text: string;
  submit: boolean;
  replace: boolean;
}

interface PressArgs {
  key: string;
}

interface HoverArgs {
  ref: string;
}

interface ScrollArgs {
  ref: string;
  direction: string;
  amount: number;
}

interface SelectArgs {
  ref: string;
  values: string[];
}

interface HasTextArgs {
  text: string;
}

interface RectArgs {
  ref: string;
}

interface UploadArgs {
  ref: string;
  files: WireUploadFile[];
}

// An error the shell words for the agent, with the reason core's rejections read.
class PageError extends Error {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

// One tab as the shell holds it: what the page layer sees, the handle that drives it, and the page's
// own console kept for the agent. The address the tab was opened at never changes with the page's own
// navigation, so a rebuild always starts at it.
class TabEntry {
  readonly view: BrowserTabView;
  readonly controller: webview.WebviewController;
  readonly initialUrl: string;
  readonly console: WireConsoleMessage[] = [];
  // Where the current navigation's console starts, so browser_console(sinceNavigation) can slice it.
  consoleMark: number = 0;
  // Whether the page's Web has bound the controller: a load before that is held, not lost.
  attached: boolean = false;
  // Whether the page has finished its own first load: a loadUrl before that is replaced by it.
  ready: boolean = false;
  // A load asked for before the page could take it; it starts the moment the page can.
  pendingUrl: string | null = null;
  // The address and title of the last page that actually committed, so a load that never arrived
  // leaves the tab showing — and saying — the page it was on.
  lastUrl: string = '';
  committedTitle: string = '';
  // Whether the load in flight failed, so the page's own end does not record the failed address.
  failed: boolean = false;
  // The address of the load in flight: the engine reports one navigation through the intercept
  // more than once, and the repeats are the load already started, not new questions.
  flightUrl: string = '';

  constructor(view: BrowserTabView, controller: webview.WebviewController) {
    this.view = view;
    this.controller = controller;
    this.initialUrl = view.url === '' ? DEFAULT_URL : view.url;
  }
}

// One download: the record the wire hears of, and the live handle while it runs.
class DownloadEntry {
  readonly record: WireDownload;
  item: webview.WebDownloadItem | null;
  lastEvent: number = 0;
  // A cancel the user asked for reads as cancelled, whatever the delegate says next about it.
  cancelled: boolean = false;

  constructor(record: WireDownload, item: webview.WebDownloadItem) {
    this.record = record;
    this.item = item;
  }
}

function schemeOf(url: string): string {
  const trimmed = url.trim();
  const at = trimmed.indexOf(':');
  if (at <= 0) return '';
  return trimmed.substring(0, at).toLowerCase();
}

// An address the user typed without a scheme of its own goes where every address bar sends it: a name
// that is plainly a local server is http, and everything else is https.
function withScheme(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return DEFAULT_URL;
  if (SCHEME.test(trimmed)) return trimmed;
  return LOCAL_NAME.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
}

// The address a gate decides on, without credentials, path or port, and always lower-cased: the same
// hostname core's own normalisation would read out of the address, brackets and all around an IPv6 host.
// The userinfo is stripped only inside the authority, so an @ in a path cannot cut the host short.
function hostOf(url: string): string {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const authority = withoutScheme.split(/[/?#]/)[0];
  const at = authority.lastIndexOf('@');
  const host = (at === -1 ? authority : authority.substring(at + 1)).toLowerCase();
  const colon = host.indexOf(':');
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    return close === -1 ? host : host.substring(0, close + 1);
  }
  return colon === -1 ? host : host.substring(0, colon);
}

// The same rule the desktop's site gate uses: an address from one of these is the shell's own, and
// never a site the user has to allow.
function isLocalHost(url: string): boolean {
  const name = hostOf(url).replace(/^\[|\]$/g, '');
  return LOCAL_HOST.test(name) || name.endsWith('.localhost') || name.endsWith('.test');
}

// What the page layer reports as the panel's size. Only a size a page can be drawn in at all is kept:
// a zero, a fraction or a number off the panel's ends is no report of a panel at all.
const MIN_VIEWPORT_WIDTH = 320;
const MAX_VIEWPORT_WIDTH = 3840;
const MIN_VIEWPORT_HEIGHT = 240;
const MAX_VIEWPORT_HEIGHT = 2160;

// No size sent is no size to keep, so an absent report and a rejected one answer the same: nothing.
function checkedViewport(raw: WireViewport | null | undefined): BrowserViewport | null {
  if (raw === null || raw === undefined) return null;
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < MIN_VIEWPORT_WIDTH || width > MAX_VIEWPORT_WIDTH) return null;
  if (height < MIN_VIEWPORT_HEIGHT || height > MAX_VIEWPORT_HEIGHT) return null;
  return { width, height };
}

// A frame in is an error or a payload, and the payload arrives as bytes; a page can ask for an address
// by hand, and the shell must not become a way into a site the user has not allowed.
function decodeText(bytes: ArrayBuffer): string {
  return new util.TextDecoder().decodeToString(new Uint8Array(bytes));
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve: (value: void) => void) => {
    setTimeout(resolve, ms);
  });
}

// A download's name the page suggested, or the one its address ends in: never a path, never a
// separator, and never empty.
function sanitizeName(name: string): string {
  let base = name;
  const slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
  if (slash >= 0) base = base.substring(slash + 1);
  base = base.replace(/[\\/:*?"<>|]/g, '_').replace(/[\r\n\t]/g, '_').trim();
  if (base.length > 120) base = base.substring(0, 120);
  if (base === '' || base === '.' || base === '..') base = `download-${Date.now()}`;
  return base;
}

function nameFromUrl(url: string): string {
  const clean = url.split(/[?#]/)[0];
  const slash = clean.lastIndexOf('/');
  let seg = slash >= 0 ? clean.substring(slash + 1) : clean;
  try {
    seg = decodeURIComponent(seg);
  } catch (error) {
    // A name the decoder refuses is kept as it came.
  }
  return seg;
}

// The delegate's items can be gone before the callback reads them; an unreadable end is an empty one.
function downloadText(read: () => string): string {
  try {
    return read();
  } catch (error) {
    return '';
  }
}

function downloadNumber(read: () => number): number {
  try {
    return read();
  } catch (error) {
    return 0;
  }
}

// The script every page operation runs ahead of its call. It installs window.__antumi once per
// document: the registry and the operations live in the page, and a navigation that replaced the
// document starts them afresh on the next call, refs and all.
const PAGE_SCRIPT = `
(function () {
  if (window.__antumi) return;
  var MAX_LINES = 600;
  var MAX_NAME = 120;
  var MAX_DEPTH = 10;
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, META: 1, LINK: 1, TITLE: 1 };
  var STRUCT = { banner: 1, main: 1, navigation: 1, contentinfo: 1, complementary: 1, list: 1, listitem: 1, form: 1, dialog: 1, table: 1 };
  var byRef = new Map();
  var byEl = new Map();
  var nextRef = 1;
  function fail(code, message) {
    var e = new Error(message);
    e.code = code;
    throw e;
  }
  function send(fn) {
    try {
      return JSON.stringify({ ok: true, value: fn() });
    } catch (err) {
      return JSON.stringify({ ok: false, error: (err && err.code) || 'browser-page-error', message: String((err && err.message) || err) });
    }
  }
  function elOf(ref) {
    if (typeof ref !== 'string' || !/^(?:f\\d+)?e\\d+$/.test(ref)) fail('browser-ref-not-found', '找不到 ref ' + ref + '：页面可能变了，先重新 browser_snapshot');
    var el = byRef.get(ref.replace(/^f\\d+/, ''));
    if (!el || !el.isConnected) fail('browser-ref-not-found', '找不到 ref ' + ref + '：页面可能变了，先重新 browser_snapshot');
    return el;
  }
  function refOf(el) {
    var r = byEl.get(el);
    if (r) return r;
    r = 'e' + (nextRef++);
    byEl.set(el, r);
    byRef.set(r, el);
    return r;
  }
  function visible(el) {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    var s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function ownText(el) {
    var t = '';
    var nodes = el.childNodes;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].nodeType === 3) t += nodes[i].nodeValue || '';
    }
    return t.replace(/\\s+/g, ' ').trim();
  }
  function nameOf(el) {
    var t = '';
    var labelled = el.getAttribute('aria-labelledby');
    if (labelled) {
      var ids = labelled.split(/\\s+/);
      for (var i = 0; i < ids.length; i++) {
        var le = document.getElementById(ids[i]);
        if (le) t += (t ? ' ' : '') + (le.textContent || '');
      }
    }
    if (!t) t = el.getAttribute('aria-label') || '';
    if (!t && el.labels && el.labels.length) t = el.labels[0].textContent || '';
    if (!t) t = el.getAttribute('alt') || '';
    if (!t) t = el.getAttribute('title') || '';
    if (!t) t = el.getAttribute('placeholder') || '';
    if (!t) t = ownText(el);
    if (!t) t = el.value || '';
    t = t.replace(/\\s+/g, ' ').trim();
    return t.length > MAX_NAME ? t.slice(0, MAX_NAME) : t;
  }
  function roleOf(el) {
    var explicit = el.getAttribute('role');
    if (explicit) {
      var r = explicit.toLowerCase();
      return (r === 'none' || r === 'presentation') ? '' : r;
    }
    var t = el.tagName.toLowerCase();
    if (t === 'a' && el.hasAttribute('href')) return 'link';
    if (t === 'button' || t === 'summary') return 'button';
    if (t === 'input') {
      var ty = (el.getAttribute('type') || 'text').toLowerCase();
      if (ty === 'button' || ty === 'submit' || ty === 'reset') return 'button';
      if (ty === 'checkbox') return 'checkbox';
      if (ty === 'radio') return 'radio';
      return 'textbox';
    }
    if (t === 'textarea') return 'textbox';
    if (t === 'select') return 'combobox';
    if (/^h[1-6]$/.test(t)) return 'heading';
    if (t === 'img') return 'img';
    if (t === 'nav') return 'navigation';
    if (t === 'ul' || t === 'ol') return 'list';
    if (t === 'li') return 'listitem';
    if (t === 'form') return 'form';
    if (t === 'header') return 'banner';
    if (t === 'main') return 'main';
    if (t === 'footer') return 'contentinfo';
    if (t === 'aside') return 'complementary';
    if (t === 'dialog') return 'dialog';
    if (t === 'table') return 'table';
    if (t === 'option') return 'option';
    return '';
  }
  function q(s) {
    return '"' + String(s).replace(/"/g, '\\\\"') + '"';
  }
  function snapshot() {
    var lines = [];
    var budget = MAX_LINES;
    function walk(el, depth) {
      if (budget <= 0 || depth > MAX_DEPTH) return;
      var kids = el.children;
      for (var i = 0; i < kids.length; i++) {
        if (budget <= 0) return;
        var c = kids[i];
        if (c.nodeType !== 1) continue;
        if (SKIP[c.tagName]) continue;
        if (!visible(c)) continue;
        var role = roleOf(c);
        var name = nameOf(c);
        var pad = '';
        for (var p = 0; p <= depth; p++) pad += '  ';
        if (role === 'heading') {
          lines.push(pad + '- heading ' + q(name) + ' [level=' + c.tagName.charAt(1) + '] [ref=' + refOf(c) + ']');
          budget--;
          walk(c, depth + 1);
        } else if (role === 'textbox' || role === 'combobox') {
          var val = String(c.value || '');
          if (val.length > MAX_NAME) val = val.slice(0, MAX_NAME);
          lines.push(pad + '- ' + role + ' ' + q(name) + ' [ref=' + refOf(c) + ']:');
          lines.push(pad + '  - text: ' + (val === '' ? '（空）' : val));
          budget -= 2;
          walk(c, depth + 1);
        } else if (role === 'checkbox' || role === 'radio') {
          lines.push(pad + '- ' + role + ' ' + q(name) + (c.checked ? ' [checked]' : '') + ' [ref=' + refOf(c) + ']');
          budget--;
          walk(c, depth + 1);
        } else if (STRUCT[role]) {
          lines.push(pad + '- ' + role + (name ? ' ' + q(name) : '') + ' [ref=' + refOf(c) + ']:');
          budget--;
          walk(c, depth + 1);
        } else if (role === '') {
          var t = ownText(c);
          if (t) {
            if (t.length > MAX_NAME) t = t.slice(0, MAX_NAME);
            lines.push(pad + '- text ' + q(t) + ' [ref=' + refOf(c) + ']');
            budget--;
          }
          walk(c, depth + 1);
        } else {
          lines.push(pad + '- ' + role + (name ? ' ' + q(name) : '') + ' [ref=' + refOf(c) + ']');
          budget--;
          walk(c, depth + 1);
        }
      }
    }
    if (document.body) walk(document.body, 0);
    var out = lines.join('\\n');
    if (budget <= 0) out += '\\n- text "（页面内容过长，已截断）"';
    return out;
  }
  function modsOf(list) {
    var o = { alt: false, ctrl: false, meta: false, shift: false };
    if (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] === 'Alt') o.alt = true;
        else if (list[i] === 'Control') o.ctrl = true;
        else if (list[i] === 'Meta') o.meta = true;
        else if (list[i] === 'Shift') o.shift = true;
      }
    }
    return o;
  }
  function clickEl(el, arg) {
    var mods = modsOf(arg.modifiers);
    var btn = arg.button === 'middle' ? 1 : (arg.button === 'right' ? 2 : 0);
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    var r = el.getBoundingClientRect();
    var x = r.left + r.width / 2;
    var y = r.top + r.height / 2;
    var base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, altKey: mods.alt, ctrlKey: mods.ctrl, metaKey: mods.meta, shiftKey: mods.shift };
    el.dispatchEvent(new PointerEvent('pointerover', { ...base, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseover', { ...base, button: 0, buttons: 0 }));
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, button: btn, buttons: 1 << btn, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, button: btn, buttons: 1 << btn }));
    if (typeof el.focus === 'function') el.focus();
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, button: btn, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, button: btn, buttons: 0 }));
    var went = el.dispatchEvent(new MouseEvent('click', { ...base, button: btn, buttons: 0 }));
    if (arg.double) el.dispatchEvent(new MouseEvent('dblclick', { ...base, button: btn, buttons: 0 }));
    if (went && btn === 0 && !arg.double) defaultClick(el, mods);
    return true;
  }
  function defaultClick(el, mods) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'label') {
      var control = el.control;
      if (control) clickEl(control, { ref: '', button: 'left', double: false, modifiers: [] });
      return true;
    }
    if (tag === 'summary') {
      var details = el.parentElement;
      while (details && details.tagName.toLowerCase() !== 'details') details = details.parentElement;
      if (details) {
        if (details.hasAttribute('open')) details.removeAttribute('open');
        else details.setAttribute('open', '');
      }
      return true;
    }
    if (tag === 'a') {
      if (!mods.ctrl && !mods.meta && !mods.shift && !mods.alt) {
        var href = el.getAttribute('href') || '';
        var target = el.getAttribute('target');
        if (href && target === '_blank') window.open(el.href, '_blank');
        else if (href.charAt(0) === '#') {
          var anchor = document.getElementById(href.slice(1));
          if (anchor) anchor.scrollIntoView();
        } else if (href) location.href = el.href;
      }
      return true;
    }
    if (tag === 'input' || tag === 'button') {
      var ty = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && (ty === 'checkbox' || ty === 'radio')) {
        if (ty === 'checkbox') el.checked = !el.checked;
        else el.checked = true;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      var form = el.form;
      if (form && ty !== 'button') {
        if (ty === 'reset') form.reset();
        else if (typeof form.requestSubmit === 'function') form.requestSubmit(el);
        else form.submit();
      }
    }
    return true;
  }
  function type(arg) {
    var el = elOf(arg.ref);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el.disabled || el.readOnly) fail('browser-type-not-editable', '这个输入框现在不能编辑');
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      if (arg.replace || !el.value) {
        setter.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch (e) {
        // A number field takes no caret; the text lands anyway.
      }
      var inserted = document.execCommand('insertText', false, arg.text);
      if (!inserted) {
        setter.call(el, el.value + arg.text);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (arg.submit) {
        var form = el.form;
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.submit();
        }
      }
      return true;
    }
    if (el.isContentEditable) {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      document.execCommand('insertText', false, arg.text);
      return true;
    }
    fail('browser-type-not-editable', '这个元素不能输入文字');
  }
  var KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', backspace: 'Backspace', delete: 'Delete', space: ' ', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' };
  function press(arg) {
    var el = document.activeElement || document.body;
    var parts = String(arg.key).split('+');
    var key = parts[parts.length - 1];
    var mods = { alt: false, ctrl: false, meta: false, shift: false };
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i].toLowerCase();
      if (p === 'alt') mods.alt = true;
      else if (p === 'control' || p === 'ctrl') mods.ctrl = true;
      else if (p === 'meta' || p === 'cmd') mods.meta = true;
      else if (p === 'shift') mods.shift = true;
    }
    var mapped = KEYS[String(key).toLowerCase()] || '';
    var k = mapped || (key.length === 1 ? (mods.shift ? key.toUpperCase() : key) : key);
    var init = { key: k, code: mapped || key, bubbles: true, cancelable: true, composed: true, altKey: mods.alt, ctrlKey: mods.ctrl, metaKey: mods.meta, shiftKey: mods.shift };
    var went = el.dispatchEvent(new KeyboardEvent('keydown', init));
    if (went) defaultKey(el, k, mods);
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    return true;
  }
  function defaultKey(el, k, mods) {
    if (k === 'Enter') {
      if (el instanceof HTMLTextAreaElement || (el && el.isContentEditable)) {
        document.execCommand('insertText', false, '\\n');
        return;
      }
      var form = el.form || (el && el.closest ? el.closest('form') : null);
      if (form) {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.submit();
      }
      return;
    }
    if (k === 'Backspace' || k === 'Delete') {
      document.execCommand('delete');
      return;
    }
    if (k.length === 1 && !mods.ctrl && !mods.meta && !mods.alt) {
      document.execCommand('insertText', false, k);
    }
  }
  function hover(arg) {
    var el = elOf(arg.ref);
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    var r = el.getBoundingClientRect();
    var init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent('pointerover', { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseover', init));
    el.dispatchEvent(new MouseEvent('mousemove', init));
    return true;
  }
  function scrollableFor(el) {
    var node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      if (node.nodeType === 1) {
        var s = window.getComputedStyle(node);
        var axis = (s.overflowY === 'auto' || s.overflowY === 'scroll' || s.overflow === 'auto' || s.overflow === 'scroll');
        if (axis && node.scrollHeight > node.clientHeight + 1) return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }
  function scroll(arg) {
    var el = arg.ref ? elOf(arg.ref) : document.body;
    var target = scrollableFor(el);
    var ticks = arg.amount || 3;
    var dx = arg.direction === 'left' ? -100 * ticks : (arg.direction === 'right' ? 100 * ticks : 0);
    var dy = arg.direction === 'up' ? -100 * ticks : (arg.direction === 'down' ? 100 * ticks : 0);
    if (target) {
      var went = target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, deltaX: dx, deltaY: dy, deltaMode: 0, clientX: 0, clientY: 0 }));
      if (went) target.scrollBy({ left: dx, top: dy });
    }
    return true;
  }
  function select(arg) {
    var el = elOf(arg.ref);
    if (!(el instanceof HTMLSelectElement)) fail('browser-select-no-match', '这个元素不是下拉框');
    var values = arg.values || [];
    var matched = 0;
    for (var i = 0; i < el.options.length; i++) {
      var o = el.options[i];
      var hit = false;
      for (var j = 0; j < values.length; j++) {
        if (o.value === values[j] || (o.textContent || '').trim() === String(values[j]).trim()) {
          hit = true;
          break;
        }
      }
      if (hit) {
        o.selected = true;
        matched++;
        if (!el.multiple) break;
      } else if (el.multiple) {
        o.selected = false;
      }
    }
    if (matched === 0) fail('browser-select-no-match', '没有找到要选择的选项');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  function hasText(arg) {
    var t = document.body ? (document.body.innerText || '') : '';
    return t.indexOf(arg.text) >= 0;
  }
  function rectOf(arg) {
    var el = elOf(arg.ref);
    var r = el.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(',');
  }
  function upload(arg) {
    var el = elOf(arg.ref);
    if (!(el instanceof HTMLInputElement) || (el.getAttribute('type') || '').toLowerCase() !== 'file') fail('browser-upload-not-input', '这个元素不是文件上传框');
    var files = [];
    var list = arg.files || [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var bin = atob(f.data || '');
      var bytes = new Uint8Array(bin.length);
      for (var j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
      files.push(new File([bytes], f.name || 'file', { type: f.mimeType || 'application/octet-stream' }));
    }
    var dt = new DataTransfer();
    for (var k = 0; k < files.length; k++) dt.items.add(files[k]);
    el.files = dt.files;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  window.__antumi = {
    snapshot: function () { return send(snapshot); },
    click: function (a) { return send(function () { return clickEl(elOf(a.ref), a); }); },
    type: function (a) { return send(function () { return type(a); }); },
    press: function (a) { return send(function () { return press(a); }); },
    hover: function (a) { return send(function () { return hover(a); }); },
    scroll: function (a) { return send(function () { return scroll(a); }); },
    select: function (a) { return send(function () { return select(a); }); },
    hasText: function (a) { return send(function () { return hasText(a); }); },
    rectOf: function (a) { return send(function () { return rectOf(a); }); },
    upload: function (a) { return send(function () { return upload(a); }); }
  };
})();
`;

export class BrowserHost {
  private readonly context: common.UIAbilityContext;
  private socket: webSocket.WebSocket | null = null;
  private phase: string = 'app-closed';
  private entries: TabEntry[] = [];
  // Addresses a gate has already let through, so the load that follows is not gated a second time.
  private bypass: string[] = [];
  private checks: GateCheck[] = [];
  private lastInput = 0;
  // The last user input per tab, so a window raised from a tab the user just used reads as theirs.
  private lastInputs = new Map<string, number>();
  // The panel the renderer draws around the tabs, and the one tab of them it shows.
  private shownId: string = '';
  private panel: BrowserRect = { x: 0, y: 0, width: 0, height: 0 };
  private panelOccluded: boolean = false;
  // The tabs and the panel are one thing to the page layer, so one callback says when either moved.
  private onPanel: () => void = () => {};
  // The UI the page layer lives in, for capturing what a tab drew; and the size each tab was laid out
  // at, which the layer reports and the screenshot's crop scales by.
  private ui: UIContext | null = null;
  private readonly laidSizes: Map<string, BrowserViewport> = new Map();
  // A navigate the gate is holding, parked until the gate answers or drops it.
  private readonly navigateWaiters: Map<string, NavWaiter> = new Map();
  // The downloads the pages started, and the delegate that hears of them.
  private readonly downloads: DownloadEntry[] = [];
  private readonly downloadByGuid: Map<string, DownloadEntry> = new Map();
  private downloadDelegateReady: boolean = false;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  // --- what the page layer asks for ----------------------------------------------------------------------------

  setOnChanged(callback: () => void): void {
    this.onPanel = callback;
  }

  setUi(ui: UIContext): void {
    this.ui = ui;
  }

  // The size one tab's page was laid out at, as the page layer measured it, so a screenshot can scale
  // what the page reports in CSS pixels to what the capture actually holds.
  laidAt(tabId: string, width: number, height: number): void {
    if (width <= 0 || height <= 0) {
      this.laidSizes.delete(tabId);
      return;
    }
    const size: BrowserViewport = { width, height };
    this.laidSizes.set(tabId, size);
  }

  tabs(): BrowserTabView[] {
    return this.entries.map((entry: TabEntry): BrowserTabView => entry.view);
  }

  // Whether a connection to core's browser endpoint is held right now, so a poll can tell a live
  // bridge from one whose socket has gone away without asking the socket itself.
  connected(): boolean {
    return this.socket !== null;
  }

  shown(): string {
    return this.shownId;
  }

  rect(): BrowserRect {
    return this.panel;
  }

  occluded(): boolean {
    return this.panelOccluded;
  }

  // The renderer reports what the panel did, and the host remembers it. An id that names no tab is the
  // panel being put away, so the flag goes with it rather than stranding a hidden panel.
  show(id: string): void {
    this.shownId = id;
    if (id === '') this.panelOccluded = false;
    console.error(`[antumi] show id=${id} occluded=${this.panelOccluded} panel=${this.panel.x},${this.panel.y},${this.panel.width},${this.panel.height}`);
    this.announce();
  }

  bounds(rect: BrowserRect): void {
    this.panel = rect;
    console.error(`[antumi] bounds ${rect.x},${rect.y},${rect.width},${rect.height} shown=${this.shownId}`);
    this.announce();
  }

  occlusion(on: boolean): void {
    this.panelOccluded = on;
    console.error(`[antumi] occlusion ${on}`);
    this.announce();
  }

  controllerFor(id: string): webview.WebviewController {
    const entry = this.find(id);
    return entry === null ? new webview.WebviewController() : entry.controller;
  }

  // The address the tab was opened at, never the one a link inside it navigated to: a rebuild starts
  // the tab where the user's address put it, and an in-page navigation does not move that address.
  srcFor(id: string): string {
    const entry = this.find(id);
    return entry === null ? DEFAULT_URL : entry.initialUrl;
  }

  // --- the page's own callbacks --------------------------------------------------------------------------------

  pageBegin(tabId: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.loading = true;
    // A page that begins loading is not the failed one any more.
    entry.failed = false;
    console.error(`[antumi] page begin tab=${tabId}`);
    // The console the new page prints is its own; where the last page's ended is where it starts.
    entry.consoleMark = entry.console.length;
    this.announceTabs();
  }

  pageTitle(tabId: string, title: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.title = title;
    this.announceTabs();
  }

  pageEnd(tabId: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.view.loading = false;
    entry.flightUrl = '';
    const current = entry.controller.getUrl();
    console.error(`[antumi] page end tab=${tabId} url=${current} failed=${entry.failed} last=${entry.lastUrl}`);
    // The page has settled once, so a load from here on is the tab's to keep.
    entry.ready = true;
    // A page that never arrived is not the tab's address: the tab stays on the page it shows.
    if (!entry.failed && current !== '') {
      entry.lastUrl = current;
      entry.committedTitle = entry.view.title;
      entry.view.url = current;
    }
    this.announceTabs();
    this.flushHeld(entry);
  }

  // A load that did not arrive leaves the tab showing the page it was on: the address and title are
  // the last ones that committed, never the page the engine could not reach. An error inside the
  // page is the page's own and leaves the tab alone.
  pageFailed(tabId: string, url: string, isMainFrame: boolean): void {
    console.error(`[antumi] ${url} did not load (main=${isMainFrame})`);
    if (!isMainFrame) return;
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.failed = true;
    entry.view.loading = false;
    entry.flightUrl = '';
    const restore = entry.lastUrl !== '' && entry.lastUrl !== DEFAULT_URL && entry.lastUrl !== url;
    if (entry.lastUrl !== '') entry.view.url = entry.lastUrl;
    if (entry.committedTitle !== '') entry.view.title = entry.committedTitle;
    this.announceTabs();
    // A failed navigation leaves the engine on a blank document: the page the tab was on is put
    // back, so what the tab shows is what its address says. The engine's revert attempt is not
    // enough — it begins a load of the old address that never settles.
    if (restore) {
      this.bypass.push(hostOf(entry.lastUrl));
      this.load(entry, entry.lastUrl);
    }
  }

  // A line the page printed, kept for the agent's browser_console. The level arrives as the web's own
  // MessageLevel number; the wire's names are the ones core's records hold.
  consoleMessage(tabId: string, level: number, text: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    const named = level === 1 ? 'debug' : (level === 3 ? 'warning' : (level === 4 ? 'error' : 'log'));
    const capped = text.length > CONSOLE_TEXT_LIMIT ? text.substring(0, CONSOLE_TEXT_LIMIT) : text;
    const message: WireConsoleMessage = { level: named, text: capped, at: Date.now() };
    entry.console.push(message);
    if (entry.console.length > CONSOLE_LIMIT) {
      const cut = entry.console.length - CONSOLE_LIMIT;
      entry.console.splice(0, cut);
      entry.consoleMark = Math.max(0, entry.consoleMark - cut);
    }
  }

  // A tap or a keystroke in a tab's page is the user's, so the host hears of it once, and the next
  // frame does not go until the user has been quiet for a moment.
  userInput(tabId: string): void {
    const now = Date.now();
    this.lastInputs.set(tabId, now);
    if (now - this.lastInput < INPUT_QUIET_MS) return;
    this.lastInput = now;
    const frame: WireEvent = { event: 'userInput', tabId };
    this.emit(frame);
  }

  // --- the site gate -----------------------------------------------------------------------------------------

  // Whether a load the page asked for may go ahead. A frame the page cannot show itself belongs to the
  // system rather than to a tab, so it is handed outside and the tab stays where it is.
  intercept(tabId: string, url: string, isMainFrame: boolean): boolean {
    if (!isMainFrame) return false;
    const scheme = schemeOf(url);
    if (scheme !== 'http' && scheme !== 'https') {
      this.openOutside(url);
      return true;
    }
    const entry = this.find(tabId);
    if (entry === null) return true;
    // An address the gate has already let through is the load it holds, and it must not be gated
    // a second time. The gate speaks of hosts, as the check did: the address the engine asks for
    // carries a path, or a slash on a bare host, that the one asked about did not.
    const through = this.bypass.indexOf(hostOf(url));
    console.error(`[antumi] intercept tab=${tabId} url=${url} bypass=${JSON.stringify(this.bypass)}`);
    if (through >= 0) {
      this.bypass.splice(through, 1);
      return false;
    }
    // The same navigation reported again is the load already in flight, not a new question.
    if (entry.flightUrl === url) return false;
    // A load the gate holds leaves the tab where it is: the address it was told to go to is not
    // its address until the gate lets it there.
    entry.view.url = entry.controller.getUrl() === '' ? entry.view.url : entry.controller.getUrl();
    entry.view.loading = false;
    // The held load is canceled where it stands, so the tab's own first load is over: an address
    // the gate lets through later must not wait for a page end the cancellation took away.
    entry.ready = true;
    this.announceTabs();
    this.startCheck(entry, url);
    return true;
  }

  // A window the page raised — a target=_blank link, a window.open — becomes a tab of the same
  // owner's, as the desktop's hosted browser does, and the gate asks about its address as it asks
  // about any tab's. A scheme the shell cannot show is the system's to open, not a tab's.
  windowNew(tabId: string, url: string): void {
    const scheme = schemeOf(url);
    if (scheme !== 'http' && scheme !== 'https') {
      this.openOutside(url);
      return;
    }
    const source = this.find(tabId);
    const conversationId = source === null ? null : source.view.conversationId;
    // A window the user's own click raised — the source tab heard from them just now — takes the
    // new tab for them, so core shows it; a window the page raised on its own changes nothing.
    const byUser = source !== null && Date.now() - (this.lastInputs.get(tabId) ?? 0) < OPENED_BY_INPUT_MS;
    const entry = this.make(conversationId, url);
    this.touch(entry);
    this.announceTabs();
    if (byUser) {
      const frame: WireEvent = { event: 'userInput', tabId: entry.view.id };
      this.emit(frame);
    }
  }

  // A frame the page raised that belongs to the user's browser rather than to a tab: an address the
  // shell has no reason to load itself.
  private openOutside(url: string): void {
    if (!externalUrlAllowed(url)) return;
    const want: Want = { action: 'ohos.want.action.viewData', uri: url };
    try {
      this.context.startAbility(want).catch(() => {
        console.error(`[antumi] no app took ${url}`);
      });
    } catch (error) {
      console.error(`[antumi] could not open ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private startCheck(entry: TabEntry, url: string): void {
    // The engine reports one navigation through the intercept more than once; that is one question,
    // and the check already waiting for it holds the answer.
    for (const each of this.checks) {
      if (each.tabId === entry.view.id && each.url === url) return;
    }
    const checkId = util.generateRandomUUID(true);
    const check: GateCheck = {
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      url,
      timer: 0
    };
    this.checks.push(check);
    check.timer = setTimeout(() => {
      this.drop(checkId);
      this.announceTabs();
    }, GATE_TIMEOUT_MS);
    const frame: WireEvent = {
      event: 'hostCheck',
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      host: hostOf(url),
      url
    };
    console.error(`[antumi] check ${checkId} for ${url} tab=${entry.view.id}`);
    this.emit(frame);
  }

  // The gate's answer, once core has relayed the user's decision. A navigate parked on the check is
  // answered with it: loaded and settled on allow, denied on refusal, and the tab's own view either way.
  private answer(checkId: string, allow: boolean): WireResult {
    const check = this.take(checkId);
    console.error(`[antumi] answer ${checkId} allow=${allow} found=${check !== null}`);
    if (check === null) return { ok: true };
    const waiter = this.navigateWaiters.get(checkId);
    this.navigateWaiters.delete(checkId);
    if (!allow) {
      const denied = this.find(check.tabId);
      if (denied !== null) denied.view.loading = false;
      this.announceTabs();
      if (waiter !== undefined) this.replyNavigationNow(waiter.id, check.tabId, 'denied');
      return { ok: true };
    }
    const entry = this.find(check.tabId);
    if (entry === null) {
      if (waiter !== undefined) this.reject(waiter.id, 'browser-tab-not-found', '标签页已经关闭');
      return { ok: true };
    }
    // The load the gate held is the load it lets through, and it must not be gated a second time.
    // It is the host that is let through, as it was the host that was asked about.
    this.bypass.push(hostOf(check.url));
    this.load(entry, check.url);
    this.announceTabs();
    if (waiter !== undefined) void this.finishNavigate(waiter, entry);
    return { ok: true };
  }

  // An answered question leaves the list, and its timer with it: a timer left running would fire on a
  // check that is already gone, on a tab that has moved on.
  private take(checkId: string): GateCheck | null {
    let found: GateCheck | null = null;
    const kept: GateCheck[] = [];
    for (const check of this.checks) {
      if (check.checkId === checkId) found = check;
      else kept.push(check);
    }
    this.checks.length = 0;
    for (const check of kept) this.checks.push(check);
    if (found !== null) clearTimeout(found.timer);
    return found;
  }

  // A tab that goes away takes the gate's question about it with it: no page is left to answer, so a
  // timeout on a tab that is gone would only load an address into nothing.
  private releaseTab(tabId: string): void {
    const kept: GateCheck[] = [];
    for (const check of this.checks) {
      if (check.tabId === tabId) clearTimeout(check.timer);
      else kept.push(check);
    }
    this.checks.length = 0;
    for (const check of kept) this.checks.push(check);
    // A navigation waiting on the gate for this tab has no tab to come back to.
    const stale: string[] = [];
    this.navigateWaiters.forEach((waiter: NavWaiter, checkId: string) => {
      if (waiter.tabId === tabId) stale.push(checkId);
    });
    for (const checkId of stale) {
      const waiter = this.navigateWaiters.get(checkId);
      this.navigateWaiters.delete(checkId);
      if (waiter !== undefined) this.reject(waiter.id, 'browser-tab-not-found', '标签页已经关闭');
    }
  }

  private drop(checkId: string): void {
    const held = this.take(checkId);
    const waiter = this.navigateWaiters.get(checkId);
    this.navigateWaiters.delete(checkId);
    console.error(`[antumi] check ${checkId} timed out held=${held !== null} waiter=${waiter !== undefined}`);
    if (held !== null) {
      const entry = this.find(held.tabId);
      if (entry !== null) entry.view.loading = false;
    }
    // A question nobody answered leaves the parked navigate to say so: the agent is told to try again
    // once the user has decided, rather than left waiting on nothing.
    if (waiter !== undefined) this.replyNavigationNow(waiter.id, waiter.tabId, 'awaiting-host');
    this.announce();
  }

  // --- the wire ------------------------------------------------------------------------------------------------

  // One connection carries every request; the host closes it when it is done with the app.
  connect(endpoint: BrowserBridgeEndpoint): void {
    this.stop();
    const url = `ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`;
    const socket = webSocket.createWebSocket();
    socket.on('open', () => {
      this.phase = 'ready';
      const frame: WireEvent = { event: 'status', status: { state: 'ready', running: true } };
      this.emit(frame);
    });
    // A frame in is an error or a payload; the payload is the second argument, so a failed call reads
    // as an empty frame rather than as a message.
    socket.on('message', (_err: Error, data: string | ArrayBuffer) => {
      const text = typeof data === 'string' ? data : decodeText(data);
      if (text !== '') this.receive(text);
    });
    socket.on('close', () => {
      // A connection that died is over: the next request will say so, if it is a request at all.
      if (this.socket === socket) {
        this.socket = null;
        this.phase = 'app-closed';
        this.forget();
      }
    });
    socket.on('error', () => {
      if (this.socket === socket) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      }
    });
    this.socket = socket;
    socket.connect(url, (err: Error, value: boolean) => {
      if (this.socket !== socket) return;
      if (err !== null && err !== undefined) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      } else if (!value) {
        this.socket = null;
        this.phase = 'error';
        this.forget();
      } else {
        this.phase = 'ready';
      }
    });
  }

  stop(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      this.phase = 'app-closed';
      socket.close();
    }
    this.forget();
  }

  private emit(frame: WireEvent): void {
    const socket = this.socket;
    if (socket === null) return;
    socket.send(JSON.stringify(frame)).catch(() => {
      // A closed socket is the host's to notice; nothing here can put it back.
    });
  }

  private receive(text: string): void {
    let parsed: WireIn;
    try {
      parsed = JSON.parse(text) as WireIn;
    } catch (error) {
      return;
    }
    const id = typeof parsed.id === 'number' ? parsed.id : 0;
    const params: WireParams = parsed.params === undefined ? {} : parsed.params;
    const method = parsed.method;
    const logTab = typeof params.tabId === 'string' ? params.tabId : '';
    const logTo = params.to === undefined || params.to === null ? '' : JSON.stringify(params.to);
    const logUrl = typeof params.url === 'string' ? params.url : '';
    console.error(`[antumi] rpc ${method} tab=${logTab} url=${logUrl} to=${logTo}`);
    if (method === 'status') {
      this.reply(id, this.statusBody());
      return;
    }
    if (method === 'tabs.list') {
      this.reply(id, { tabs: this.tabs() });
      return;
    }
    if (method === 'tabs.open') {
      this.reply(id, this.open(params));
      return;
    }
    if (method === 'tabs.close') {
      this.reply(id, { ok: true });
      this.close(params);
      return;
    }
    if (method === 'tabs.closeAll') {
      this.reply(id, { ok: true });
      this.closeAll(params);
      return;
    }
    if (method === 'tabs.share') {
      const shared = this.share(params);
      if (shared === null) {
        this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
        return;
      }
      this.reply(id, shared);
      return;
    }
    if (method === 'navigate') {
      void this.navigateOp(id, params);
      return;
    }
    if (method === 'viewport') {
      this.reply(id, { ok: true });
      this.viewport(params);
      return;
    }
    if (method === 'snapshot') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.snapshotAction(entry));
      return;
    }
    if (method === 'screenshot') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.screenshotOp(entry, params));
      return;
    }
    if (method === 'click') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.clickAction(entry, params));
      return;
    }
    if (method === 'type') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.typeAction(entry, params));
      return;
    }
    if (method === 'press') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.pressAction(entry, params));
      return;
    }
    if (method === 'hover') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.hoverAction(entry, params));
      return;
    }
    if (method === 'scroll') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.scrollAction(entry, params));
      return;
    }
    if (method === 'select') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.selectAction(entry, params));
      return;
    }
    if (method === 'wait') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.waitAction(entry, params));
      return;
    }
    if (method === 'upload') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.uploadAction(entry, params));
      return;
    }
    if (method === 'console') {
      void this.runOnTab(id, params, (entry: TabEntry): Promise<WireResult> => this.consoleAction(entry, params));
      return;
    }
    if (method === 'downloads.list') {
      this.replyDownloads(id, this.downloadRecords());
      return;
    }
    if (method === 'downloads.action') {
      try {
        this.reply(id, this.downloadsAction(params));
      } catch (error) {
        this.rejectThrown(id, error);
      }
      return;
    }
    if (method === 'host.resolve') {
      this.reply(id, this.resolve(params));
      return;
    }
    if (method === 'shutdown') {
      this.reply(id, { ok: true });
      this.stop();
      return;
    }
    this.reject(id, 'browser-unsupported', '鸿蒙版的浏览器暂不支持这一操作');
  }

  private reply(id: number, result: WireResult): void {
    this.write({ id, result });
  }

  private replyDownloads(id: number, records: WireDownload[]): void {
    this.write({ id, result: records });
  }

  private reject(id: number, reason: string, message: string): void {
    this.write({ id, error: { reason, message } });
  }

  // A request the page could not carry reads as the page's own word for why, so the agent can act on
  // it; anything else is a page it cannot talk to right now.
  private rejectThrown(id: number, error: Error): void {
    if (error instanceof PageError) {
      this.reject(id, error.reason, error.message);
      return;
    }
    this.reject(id, 'browser-page-busy', '页面正在加载或跳转，请稍后重试');
  }

  private write(frame: WireOut): void {
    const socket = this.socket;
    if (socket === null) return;
    socket.send(JSON.stringify(frame)).catch(() => {
      // A closed socket is the host's to notice; nothing here can put it back.
    });
  }

  // --- the methods the host asks for --------------------------------------------------------------------------------

  private statusBody(): WireResult {
    return { state: this.phase, running: this.socket !== null };
  }

  private open(params: WireParams): WireResult {
    // An address the caller left out stays an empty address: a tab opened on nothing, and nothing to
    // wait on. The address the gate then asks about is the one the tab was opened at, and the tab is
    // asked about it when the page raises it, never here: an open holds no question of its own.
    const given = typeof params.url === 'string' ? withScheme(params.url) : '';
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const entry: TabEntry = this.make(conversationId, given);
    if (params.viewport !== undefined) {
      const asked = checkedViewport(params.viewport);
      if (asked !== null) entry.view.viewport = asked;
    }
    this.touch(entry);
    const outcome = given === '' ? 'done' : this.gated(given) ? 'awaiting-host' : 'done';
    this.announceTabs();
    return { tab: entry.view, outcome, snapshot: null };
  }

  // The last one of a group is its default: a tab the user touched, opened, navigated in or shared in
  // is the active one, and the tabs of its group step back behind it.
  private touch(entry: TabEntry): void {
    for (const each of this.entries) {
      if (each.view.conversationId === entry.view.conversationId) {
        each.view.active = each === entry;
      }
    }
  }

  private close(params: WireParams): void {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    if (id === '') return;
    const gone = this.find(id);
    const group = gone === null ? null : gone.view.conversationId;
    const kept = this.entries.filter((entry: TabEntry) => entry.view.id !== id);
    this.entries.length = 0;
    this.entries.push(...kept);
    // A tab's question goes with the tab: no page is left to answer it, and a timeout firing on a tab
    // that is gone would only load an address into a group that has already moved on.
    this.releaseTab(id);
    this.laidSizes.delete(id);
    this.lastInputs.delete(id);
    if (gone !== null) {
      // The tab went away; its group's active tab moves to the last tab it still has.
      this.retake(group);
    }
    if (!this.exists(this.shownId)) {
      this.shownId = '';
    }
    this.announceTabs();
  }

  private closeAll(params: WireParams): void {
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const kept: TabEntry[] = [];
    const closed: string[] = [];
    for (const entry of this.entries) {
      if (entry.view.conversationId === conversationId && entry.view.userOwned === true) {
        // A tab the user opened themselves keeps its page while the conversation's tabs are closed:
        // it goes back to being the user's own, page and all, the way the desktop releases it.
        entry.view.conversationId = null;
        kept.push(entry);
        // The tab is the user's own again, so it is the default of the group it went back to, and the
        // group owes core an answer either way.
        if (conversationId !== null) this.touch(entry);
      } else if (entry.view.conversationId !== conversationId) {
        kept.push(entry);
      } else {
        // A tab of the conversation that is not the user's own is closed, as on the desktop.
        closed.push(entry.view.id);
      }
    }
    this.entries.length = 0;
    this.entries.push(...kept);
    for (const id of closed) {
      this.releaseTab(id);
      this.laidSizes.delete(id);
      this.lastInputs.delete(id);
    }
    if (conversationId === null) {
      // Every tab the user owns is the user's own again; one of them is the group's active tab.
      this.retake(null);
    }
    if (!this.exists(this.shownId)) {
      this.shownId = '';
    }
    this.announceTabs();
  }

  // A group that lost its active tab picks the next one, so the group never sits without one; with no
  // tabs left the group is simply gone, and nothing needs to move to it.
  private retake(group: string | null): void {
    let any = false;
    let last: TabEntry | null = null;
    for (const entry of this.entries) {
      if (entry.view.conversationId !== group) continue;
      if (entry.view.active) any = true;
      last = entry;
    }
    if (!any && last !== null) last.view.active = true;
  }

  private exists(id: string): boolean {
    for (const entry of this.entries) {
      if (entry.view.id === id) return true;
    }
    return false;
  }

  private share(params: WireParams): WireResult | null {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(id);
    if (entry === null) return null;
    const conversationId = typeof params.conversationId === 'string' ? params.conversationId : null;
    const previous = entry.view.conversationId;
    if (previous !== conversationId) {
      // A share hands the tab to a conversation; the tab keeps its page and stays the user's own, the
      // way the desktop's registry moves a tab between conversations.
      entry.view.conversationId = conversationId;
      // The group the tab leaves still owes an active tab, and the next one of it takes the place.
      this.retake(previous);
    }
    this.touch(entry);
    this.announceTabs();
    return entry.view;
  }

  // --- navigation ---------------------------------------------------------------------------------------------

  // A navigation moves the page, then waits for it to settle, so the answer carries the page it went
  // to rather than the one it left. A load the gate holds parks the answer until the gate speaks.
  private async navigateOp(id: number, params: WireParams): Promise<void> {
    const tabId = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(tabId);
    if (entry === null) {
      this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
      return;
    }
    this.touch(entry);
    // A size the caller reports belongs to the tab, so it is applied first, before the call does
    // anything to the page: a step through the history moves the page, and the panel around it does
    // not follow.
    if (params.viewport !== undefined) {
      entry.view.viewport = checkedViewport(params.viewport);
    }
    const to = params.to;
    let url = '';
    let history = '';
    if (to !== undefined && to !== null) {
      if (typeof to.url === 'string' && to.url !== '') url = withScheme(to.url);
      else if (typeof to.history === 'string' && to.history !== '') history = to.history;
    }
    if (history !== '') {
      this.stepNow(entry, history);
      this.announceTabs();
      await this.waitLoadEnd(entry);
      await this.replyNavigationDone(id, entry);
      return;
    }
    if (url === '') {
      this.announceTabs();
      await this.replyNavigationDone(id, entry);
      return;
    }
    const checkId = this.settle(entry, url);
    this.announceTabs();
    if (checkId === '') {
      await this.waitLoadEnd(entry);
      await this.replyNavigationDone(id, entry);
      return;
    }
    const waiter: NavWaiter = { id, tabId: entry.view.id };
    this.navigateWaiters.set(checkId, waiter);
  }

  private stepNow(entry: TabEntry, history: string): void {
    const controller = entry.controller;
    // A failed step, however it failed, is the tab staying where it is: the caller asked for a move,
    // the move did not happen, and the exception must not tear down the connection that asked.
    try {
      if (history === 'back') {
        controller.backward();
      } else if (history === 'forward') {
        controller.forward();
      } else if (history === 'reload') {
        controller.refresh();
      }
    } catch (error) {
      console.error(`[antumi] ${history} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // The load a parked navigate waited for, and its answer once the page settled.
  private async finishNavigate(waiter: NavWaiter, entry: TabEntry): Promise<void> {
    await this.waitLoadEnd(entry);
    await this.replyNavigationDone(waiter.id, entry);
  }

  private async replyNavigationDone(id: number, entry: TabEntry): Promise<void> {
    const navigation: WireNavigation = { tab: entry.view, outcome: 'done', snapshot: await this.snapshotOf(entry) };
    this.reply(id, navigation);
  }

  private replyNavigationNow(id: number, tabId: string, outcome: string): void {
    const entry = this.find(tabId);
    if (entry === null) {
      this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
      return;
    }
    const navigation: WireNavigation = { tab: entry.view, outcome, snapshot: null };
    this.reply(id, navigation);
  }

  // Waits for a load that has started (or is about to) to finish; a page that never settles is given
  // up on rather than held, and the answer says where the tab stands.
  private async waitLoadEnd(entry: TabEntry): Promise<void> {
    await delay(LOAD_SETTLE_MS);
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    while (entry.view.loading && Date.now() < deadline) {
      await delay(LOAD_POLL_MS);
    }
  }

  private viewport(params: WireParams): void {
    const id = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(id);
    if (entry === null) return;
    const viewport = params.viewport;
    if (viewport === undefined || viewport === null) {
      entry.view.viewport = null;
    } else {
      // Only a size a page can be drawn in at all is kept: a rejected report clears the tab's size rather
      // than being written as a zero, which the wire would read as a tab with no panel.
      const asked = checkedViewport(viewport);
      entry.view.viewport = asked;
    }
    this.announceTabs();
  }

  private resolve(params: WireParams): WireResult {
    const checkId = typeof params.checkId === 'string' ? params.checkId : '';
    return this.answer(checkId, params.allow === true);
  }

  // --- the page operations ------------------------------------------------------------------------------------

  // Finds the tab a request names, makes it the group's active one, and runs the request on it; the
  // answer and the failure are both the request's own frame.
  private async runOnTab(id: number, params: WireParams, run: (entry: TabEntry) => Promise<WireResult>): Promise<void> {
    const tabId = typeof params.tabId === 'string' ? params.tabId : '';
    const entry = this.find(tabId);
    if (entry === null) {
      this.reject(id, 'browser-tab-not-found', '标签页已经关闭');
      return;
    }
    this.touch(entry);
    this.announceTabs();
    try {
      const result = await run(entry);
      this.reply(id, result);
    } catch (error) {
      this.rejectThrown(id, error);
    }
  }

  // Runs a script in the page. A page mid-navigation answers nothing, and a call into it fails: both
  // read as page-busy, the one state an agent can simply wait out.
  private async evalIn(entry: TabEntry, script: string): Promise<string> {
    let raw: string;
    try {
      raw = await entry.controller.runJavaScript(script);
    } catch (error) {
      throw new PageError('browser-page-busy', '页面正在加载或跳转，请稍后重试');
    }
    if (raw === null || raw === undefined || raw === '' || raw === 'null' || raw === 'undefined') {
      throw new PageError('browser-page-busy', '页面正在加载或跳转，请稍后重试');
    }
    return raw;
  }

  // The page's answer to an operation: a JSON object the page built, possibly quoted once more by the
  // bridge it came over, so a quoted string is unwrapped before it is read.
  private opResult(raw: string): PageOpResult {
    let text = raw;
    if (text.startsWith('"')) {
      try {
        text = JSON.parse(text) as string;
      } catch (error) {
        throw new PageError('browser-page-busy', '页面正在加载或跳转，请稍后重试');
      }
    }
    try {
      return JSON.parse(text) as PageOpResult;
    } catch (error) {
      throw new PageError('browser-page-busy', '页面正在加载或跳转，请稍后重试');
    }
  }

  // Runs one window.__antumi operation and returns its value; a failure the page worded (a ref the
  // page no longer has, a box that takes no text) reads as the page's own reason.
  private async pageOp(entry: TabEntry, call: string): Promise<string | boolean | null> {
    const raw = await this.evalIn(entry, `${PAGE_SCRIPT}\n${call}`);
    const parsed = this.opResult(raw);
    if (!parsed.ok) {
      throw new PageError(parsed.error ?? 'browser-page-error', parsed.message ?? '页面操作失败');
    }
    return parsed.value ?? null;
  }

  // A fresh snapshot of the page; one taken mid-navigation is empty, the way the desktop's is.
  private async snapshotOf(entry: TabEntry): Promise<string> {
    try {
      const value = await this.pageOp(entry, 'window.__antumi.snapshot()');
      return typeof value === 'string' ? value : '';
    } catch (error) {
      return '';
    }
  }

  // What an action answers with: a moment for the page to settle, then the tab and a fresh snapshot.
  private async actionResult(entry: TabEntry): Promise<WireResult> {
    await delay(ACTION_SETTLE_MS);
    const action: WireAction = { tab: entry.view, snapshot: await this.snapshotOf(entry) };
    return action;
  }

  private async snapshotAction(entry: TabEntry): Promise<WireResult> {
    const action: WireAction = { tab: entry.view, snapshot: await this.snapshotOf(entry) };
    return action;
  }

  private async clickAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: ClickArgs = {
      ref: typeof params.ref === 'string' ? params.ref : '',
      button: typeof params.button === 'string' ? params.button : 'left',
      double: params.double === true,
      modifiers: params.modifiers === undefined ? [] : params.modifiers
    };
    await this.pageOp(entry, `window.__antumi.click(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async typeAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: TypeArgs = {
      ref: typeof params.ref === 'string' ? params.ref : '',
      text: typeof params.text === 'string' ? params.text : '',
      submit: params.submit === true,
      replace: params.replace === true
    };
    await this.pageOp(entry, `window.__antumi.type(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async pressAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: PressArgs = { key: typeof params.key === 'string' ? params.key : '' };
    await this.pageOp(entry, `window.__antumi.press(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async hoverAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: HoverArgs = { ref: typeof params.ref === 'string' ? params.ref : '' };
    await this.pageOp(entry, `window.__antumi.hover(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async scrollAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: ScrollArgs = {
      ref: typeof params.ref === 'string' ? params.ref : '',
      direction: typeof params.direction === 'string' ? params.direction : 'down',
      amount: typeof params.amount === 'number' ? params.amount : 3
    };
    await this.pageOp(entry, `window.__antumi.scroll(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async selectAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const args: SelectArgs = {
      ref: typeof params.ref === 'string' ? params.ref : '',
      values: params.values === undefined ? [] : params.values
    };
    await this.pageOp(entry, `window.__antumi.select(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async waitAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const text = typeof params.text === 'string' ? params.text : '';
    const textGone = typeof params.textGone === 'string' ? params.textGone : '';
    const seconds = typeof params.seconds === 'number' && params.seconds > 0 ? Math.min(params.seconds, MAX_WAIT_SECONDS) : 0;
    if (seconds > 0) await delay(seconds * 1000);
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    // A wait that times out is the page as it stands, not an error: the agent reads what it asked for.
    if (text !== '') {
      while (Date.now() < deadline) {
        if (await this.hasTextOp(entry, text)) break;
        await delay(WAIT_POLL_MS);
      }
    }
    if (textGone !== '') {
      while (Date.now() < deadline) {
        if (!(await this.hasTextOp(entry, textGone))) break;
        await delay(WAIT_POLL_MS);
      }
    }
    return this.actionResult(entry);
  }

  private async hasTextOp(entry: TabEntry, text: string): Promise<boolean> {
    const args: HasTextArgs = { text: text };
    try {
      const value = await this.pageOp(entry, `window.__antumi.hasText(${JSON.stringify(args)})`);
      return value === true;
    } catch (error) {
      // A page still loading has its text on the way; the poll will read it when it lands.
      return false;
    }
  }

  private async uploadAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const files = params.files === undefined ? [] : params.files;
    let total = 0;
    for (const file of files) {
      total += Math.floor(file.data.length * 3 / 4);
    }
    if (total > MAX_INLINE_UPLOAD_BYTES) {
      throw new PageError('browser-upload-too-large', '鸿蒙版浏览器每次上传文件总大小不能超过 4 MiB');
    }
    const args: UploadArgs = {
      ref: typeof params.ref === 'string' ? params.ref : '',
      files: files
    };
    await this.pageOp(entry, `window.__antumi.upload(${JSON.stringify(args)})`);
    return this.actionResult(entry);
  }

  private async consoleAction(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const from = params.sinceNavigation === true ? entry.consoleMark : 0;
    const result: WireConsoleResult = {
      messages: entry.console.slice(from),
      errors: [],
      failedRequests: []
    };
    return result;
  }

  // --- screenshots --------------------------------------------------------------------------------------------

  // A JPEG of what the tab drew, as the page layer captured it; a ref narrows it to the element's own
  // rectangle, scaled from the page's CSS pixels by what the capture actually holds.
  private async screenshotOp(entry: TabEntry, params: WireParams): Promise<WireResult> {
    const ui = this.ui;
    if (ui === null) {
      throw new PageError('browser-screenshot-failed', '截图失败：页面还没有显示出来');
    }
    let pixel: image.PixelMap;
    try {
      pixel = await ui.getComponentSnapshot().get(`antumi-web-${entry.view.id}`, { waitUntilRenderFinished: true });
    } catch (error) {
      throw new PageError('browser-screenshot-failed', '截图失败：页面还没有绘制出来');
    }
    try {
      const ref = typeof params.ref === 'string' && params.ref !== '' ? params.ref : '';
      if (ref !== '') {
        await this.cropTo(entry, pixel, ref);
      }
      const packer = image.createImagePacker();
      try {
        const data = await packer.packToData(pixel, { format: 'image/jpeg', quality: 80 });
        const shot: WireScreenshot = {
          tab: entry.view,
          jpeg: new util.Base64Helper().encodeToStringSync(new Uint8Array(data))
        };
        return shot;
      } finally {
        packer.release().catch(() => {
          // A packer that is already gone needs no letting go of.
        });
      }
    } finally {
      pixel.release().catch(() => {
        // The capture's own bitmap is ours to let go of.
      });
    }
  }

  // Crops the capture to the element ref points at, by the ratio between the capture's pixels and the
  // size the tab's page was laid out at.
  private async cropTo(entry: TabEntry, pixel: image.PixelMap, ref: string): Promise<void> {
    const laid = this.laidSizes.get(entry.view.id);
    if (laid === undefined || laid.width <= 0 || laid.height <= 0) return;
    const info = await pixel.getImageInfo();
    if (info.size.width <= 0 || info.size.height <= 0) return;
    const args: RectArgs = { ref: ref };
    const value = await this.pageOp(entry, `window.__antumi.rectOf(${JSON.stringify(args)})`);
    const text = typeof value === 'string' ? value : '';
    const parts = text.split(',');
    if (parts.length !== 4) return;
    const scaleX = info.size.width / laid.width;
    const scaleY = info.size.height / laid.height;
    let x = Math.round(Number(parts[0]) * scaleX);
    let y = Math.round(Number(parts[1]) * scaleY);
    let w = Math.round(Number(parts[2]) * scaleX);
    let h = Math.round(Number(parts[3]) * scaleY);
    x = Math.max(0, Math.min(x, info.size.width - 1));
    y = Math.max(0, Math.min(y, info.size.height - 1));
    w = Math.max(1, Math.min(w, info.size.width - x));
    h = Math.max(1, Math.min(h, info.size.height - y));
    const region: image.Region = { size: { width: w, height: h }, x, y };
    await pixel.crop(region);
  }

  // --- downloads ----------------------------------------------------------------------------------------------

  // ArkWeb hands downloads to a delegate the app registers once, before the first Web exists; the
  // engine is started by hand for the same reason. Registered lazily, on the first tab, so an app that
  // never opens the browser never starts the engine.
  private ensureDownloadDelegate(): void {
    if (this.downloadDelegateReady) return;
    this.downloadDelegateReady = true;
    try {
      webview.WebviewController.initializeWebEngine();
      const delegate = new webview.WebDownloadDelegate();
      delegate.onBeforeDownload((item: webview.WebDownloadItem) => {
        this.downloadStarted(item);
      });
      delegate.onDownloadUpdated((item: webview.WebDownloadItem) => {
        this.downloadUpdated(item);
      });
      delegate.onDownloadFailed((item: webview.WebDownloadItem) => {
        this.downloadEnded(item, 'interrupted');
      });
      delegate.onDownloadFinish((item: webview.WebDownloadItem) => {
        this.downloadEnded(item, 'completed');
      });
      webview.WebDownloadManager.setDownloadDelegate(delegate);
    } catch (error) {
      this.downloadDelegateReady = false;
      console.error(`[antumi] could not watch downloads: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private downloadByItem(item: webview.WebDownloadItem): DownloadEntry | null {
    const guid = downloadText((): string => item.getGuid());
    if (guid === '') return null;
    const held = this.downloadByGuid.get(guid);
    return held === undefined ? null : held;
  }

  // A download begins: its file is placed in the user's own Downloads, under the name the page
  // suggested or its address ends in, next to nothing else. The tab it came from is the one at that
  // address, and the conversation that tab belongs to is whose download it reads as.
  private downloadStarted(item: webview.WebDownloadItem): void {
    const guid = downloadText((): string => item.getGuid());
    if (guid !== '') {
      const known = this.downloadByGuid.get(guid);
      if (known !== undefined) return;
    }
    const url = downloadText((): string => item.getUrl());
    const suggested = downloadText((): string => item.getSuggestedFileName());
    const filename = sanitizeName(suggested !== '' ? suggested : nameFromUrl(url));
    let dir = '';
    try {
      dir = `${userHome()}/Downloads/Antumi`;
      fs.mkdirSync(dir, true);
    } catch (error) {
      console.error(`[antumi] could not prepare the download folder: ${error instanceof Error ? error.message : String(error)}`);
      dir = '';
    }
    const path = dir === '' ? filename : this.reserveDownloadPath(dir, filename);
    const tab = this.tabByUrl(url);
    const record: WireDownload = {
      id: util.generateRandomUUID(true),
      tabId: tab === null ? ZERO_UUID : tab.view.id,
      conversationId: tab === null ? null : tab.view.conversationId,
      url,
      filename,
      path,
      receivedBytes: Math.max(0, downloadNumber((): number => item.getReceivedBytes())),
      totalBytes: Math.max(0, downloadNumber((): number => item.getTotalBytes())),
      state: 'progressing',
      paused: false,
      startedAt: Date.now(),
      finishedAt: null
    };
    const held = new DownloadEntry(record, item);
    if (guid !== '') this.downloadByGuid.set(guid, held);
    this.downloads.push(held);
    try {
      item.start(path);
    } catch (error) {
      record.state = 'interrupted';
      record.finishedAt = Date.now();
      held.item = null;
      console.error(`[antumi] could not start the download: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.emitDownloads();
  }

  // Progress arrives many times a second; the wire hears of it now and then.
  private downloadUpdated(item: webview.WebDownloadItem): void {
    const held = this.downloadByItem(item);
    if (held === null) return;
    const record = held.record;
    const state = downloadNumber((): number => item.getState());
    record.receivedBytes = Math.max(0, downloadNumber((): number => item.getReceivedBytes()));
    record.totalBytes = Math.max(0, downloadNumber((): number => item.getTotalBytes()));
    record.paused = state === 5;
    const now = Date.now();
    if (now - held.lastEvent < DOWNLOAD_EVENT_MS) return;
    held.lastEvent = now;
    this.emitDownloads();
  }

  private downloadEnded(item: webview.WebDownloadItem, state: string): void {
    const held = this.downloadByItem(item);
    if (held === null) return;
    const record = held.record;
    // A cancel the user asked for reads as cancelled, whatever the delegate says about the end.
    if (!held.cancelled) record.state = state;
    record.receivedBytes = Math.max(0, downloadNumber((): number => item.getReceivedBytes()));
    record.finishedAt = Date.now();
    held.item = null;
    this.emitDownloads();
  }

  private downloadRecords(): WireDownload[] {
    return this.downloads.map((held: DownloadEntry): WireDownload => held.record);
  }

  private downloadById(id: string): DownloadEntry | null {
    for (const held of this.downloads) {
      if (held.record.id === id) return held;
    }
    return null;
  }

  // The tab a download came from: the one at that address, or the first one at its host.
  private tabByUrl(url: string): TabEntry | null {
    if (url === '') return null;
    for (const entry of this.entries) {
      if (entry.view.url === url) return entry;
    }
    const host = hostOf(url);
    if (host === '') return null;
    for (const entry of this.entries) {
      if (hostOf(entry.view.url) === host) return entry;
    }
    return null;
  }

  // The first free name for a download: the name itself, then name (1), name (2)…, each reserved by a
  // file created on the spot so the next download cannot take the same one.
  private reserveDownloadPath(dir: string, name: string): string {
    let base = name;
    let ext = '';
    const dot = name.lastIndexOf('.');
    if (dot > 0) {
      base = name.substring(0, dot);
      ext = name.substring(dot);
    }
    for (let n = 0; n < 100; n++) {
      const candidate = n === 0 ? name : `${base} (${n})${ext}`;
      const path = `${dir}/${candidate}`;
      let taken = false;
      try {
        taken = fs.accessSync(path);
      } catch (error) {
        taken = false;
      }
      if (!taken) {
        try {
          const file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
          fs.closeSync(file);
        } catch (error) {
          // The reservation is best-effort; a download that cannot write will say so itself.
        }
        return path;
      }
    }
    return `${dir}/${Date.now()}${ext}`;
  }

  // What the agent asks of a download: cancel one that runs, open or reveal one that finished. A
  // finished file is handed to whatever opens files; the shell has no folder of its own to show.
  private downloadsAction(params: WireParams): WireResult {
    const id = typeof params.id === 'string' ? params.id : '';
    const action = typeof params.action === 'string' ? params.action : '';
    const held = this.downloadById(id);
    if (held === null) {
      throw new PageError('browser-download-not-found', '找不到此下载记录');
    }
    const record = held.record;
    if (action === 'cancel') {
      if (held.item === null) {
        throw new PageError('browser-download-finished', '下载已经结束');
      }
      held.cancelled = true;
      record.state = 'cancelled';
      record.finishedAt = Date.now();
      try {
        held.item.cancel();
      } catch (error) {
        console.error(`[antumi] could not cancel the download: ${error instanceof Error ? error.message : String(error)}`);
      }
      held.item = null;
      this.emitDownloads();
      return { ok: true };
    }
    if (record.state !== 'completed') {
      throw new PageError('browser-download-incomplete', '文件尚未下载完成');
    }
    const want: Want = { action: 'ohos.want.action.viewData', uri: `file://${record.path}` };
    try {
      this.context.startAbility(want).catch(() => {
        console.error(`[antumi] no app took ${record.path}`);
      });
    } catch (error) {
      console.error(`[antumi] could not open ${record.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  }

  private emitDownloads(): void {
    const frame: WireEvent = { event: 'downloads', downloads: this.downloadRecords() };
    this.emit(frame);
  }

  // --- the tab ------------------------------------------------------------------------------------------------

  private make(conversationId: string | null, url: string): TabEntry {
    // The first tab is also the moment downloads become watchable: the engine the delegate needs is
    // the one the tabs are about to start.
    this.ensureDownloadDelegate();
    const id = util.generateRandomUUID(true);
    const view: BrowserTabView = {
      id,
      conversationId,
      userOwned: conversationId === null,
      url,
      title: '',
      loading: url !== '',
      active: true,
      viewport: null,
      createdAt: Date.now()
    };
    const entry = new TabEntry(view, new webview.WebviewController());
    this.entries.push(entry);
    return entry;
  }

  private find(id: string): TabEntry | null {
    for (const entry of this.entries) {
      if (entry.view.id === id) return entry;
    }
    return null;
  }

  // A load the page layer asked for, or the gate let through: the tab goes to the address, and the
  // address is the one it will be asked about next time.
  private load(entry: TabEntry, url: string): void {
    // A tab whose Web has not mounted cannot be told to move, and a tab whose own first load is
    // still committing would have the load replaced by it: a load that arrives first — an open
    // and its navigation are one breath on the wire — is held for the page rather than lost.
    if (!entry.attached || !entry.ready) {
      entry.pendingUrl = url;
      entry.view.loading = true;
      console.error(`[antumi] load deferred tab=${entry.view.id} url=${url} attached=${entry.attached} ready=${entry.ready}`);
      this.announceTabs();
      return;
    }
    try {
      entry.controller.loadUrl(url);
      // The address is the tab's only once the page has taken it: a load that did not start
      // leaves the tab where it was, not pointing at a page it never went to.
      entry.view.url = url;
      entry.view.loading = true;
      entry.flightUrl = url;
      console.error(`[antumi] load tab=${entry.view.id} url=${url}`);
    } catch (error) {
      entry.view.loading = false;
      entry.flightUrl = '';
      console.error(`[antumi] could not load ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.announceTabs();
  }

  // The page's Web is there and its controller bound. The component starts a load of its own as it
  // attaches, and a loadUrl issued in that same moment is replaced by it: a held address waits for
  // the page to settle once, and the timer covers a page whose own load never ends.
  webAttached(tabId: string): void {
    const entry = this.find(tabId);
    if (entry === null) return;
    entry.attached = true;
    console.error(`[antumi] webAttached tab=${tabId} pending=${entry.pendingUrl}`);
    setTimeout(() => {
      const still = this.find(tabId);
      if (still !== null) this.flushHeld(still);
    }, ATTACH_SETTLE_MS);
  }

  // An address held while the page could not take it starts now.
  private flushHeld(entry: TabEntry): void {
    const held = entry.pendingUrl;
    if (held === null) return;
    entry.pendingUrl = null;
    console.error(`[antumi] flush held tab=${entry.view.id} url=${held}`);
    this.load(entry, held);
  }

  // Whether a load goes ahead now or waits for the user: '' when it went ahead, otherwise the check
  // holding it. Only a top-level frame to a site the user has not already allowed is asked about; a
  // local address or a non-web scheme is the shell's own, and needs no asking.
  private settle(entry: TabEntry, url: string): string {
    if (!this.gated(url)) {
      this.load(entry, url);
      return '';
    }
    const checkId = util.generateRandomUUID(true);
    const check: GateCheck = {
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      url,
      timer: 0
    };
    this.checks.push(check);
    check.timer = setTimeout(() => {
      this.drop(checkId);
      this.announceTabs();
    }, GATE_TIMEOUT_MS);
    const frame: WireEvent = {
      event: 'hostCheck',
      checkId,
      tabId: entry.view.id,
      conversationId: entry.view.conversationId,
      host: hostOf(url),
      url
    };
    this.emit(frame);
    return checkId;
  }

  private gated(url: string): boolean {
    const scheme = schemeOf(url);
    if (scheme !== 'http' && scheme !== 'https') return false;
    return !isLocalHost(url);
  }

  // A tab the gate is holding when the connection goes away is not held forever, and a connection that
  // comes back finds the shell's tabs where the host left them: both empty. The panel's own geometry is
  // the renderer's to report, so it stays; the tab it was showing does not.
  private forget(): void {
    this.entries.length = 0;
    this.bypass.length = 0;
    // A question still open when the connection went away is dropped, so its timer does not fire on a
    // connection that is no longer there to hear the answer.
    for (const check of this.checks) clearTimeout(check.timer);
    this.checks.length = 0;
    this.navigateWaiters.clear();
    this.laidSizes.clear();
    this.shownId = '';
    this.announce();
  }

  private announce(): void {
    this.onPanel();
  }

  // Tab data changed, so the change goes to the wire too: core's tab cache is fed by nothing else, and a
  // tab it was never told about is a tab it cannot navigate, close or share again. The page layer is told
  // as well, so both halves read the same tabs.
  private announceTabs(): void {
    this.onPanel();
    const frame: WireEvent = { event: 'tabs', tabs: this.tabs() };
    this.emit(frame);
  }
}
