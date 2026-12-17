/**
 * Full-page dynamic DOM translator powered by Google's pre-trained neural
 * translation engine (/api/translate batch hook -> Google Cloud Translation v2
 * / translate.googleapis.com client=gtx fallback).
 *
 * Works alongside i18next locale bundles: i18next translates static UI chrome
 * synchronously at boot, and PageTranslator translates all remaining visible
 * text across the entire page (live news feeds, dynamic panels, map popups,
 * tooltips, placeholders, hardcoded copy) into the user's selected target
 * language and watches for dynamic DOM updates via MutationObserver.
 */

export interface PageTranslationStatus {
  active: boolean;
  lang: string;
  translating: boolean;
  translatedCount: number;
}

interface PendingTextTarget {
  kind: 'text';
  node: Text;
  originalRaw: string;
  lead: string;
  trail: string;
  trimmed: string;
}

interface PendingAttrTarget {
  kind: 'attr';
  element: Element;
  attr: 'placeholder' | 'title';
  originalRaw: string;
  trimmed: string;
}

interface PendingDocTitleTarget {
  kind: 'docTitle';
  originalRaw: string;
  trimmed: string;
}

type PendingTarget = PendingTextTarget | PendingAttrTarget | PendingDocTitleTarget;

const EXCLUDED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'MATH',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'IFRAME',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'SELECT',
  'OPTION',
  'OPTGROUP',
  'TEXTAREA',
  'INPUT',
]);

const EXCLUDED_SELECTOR =
  '[translate="no"], .notranslate, [data-no-translate], #headerClock, #headerLanguageSelect, #headerLanguageCodeHint, .maplibregl-ctrl-attrib';

const TARGET_SCRIPT_REGEX: Record<string, RegExp> = {
  ar: /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g,
  zh: /[\u4E00-\u9FFF\u3400-\u4DBF]/g,
  ja: /[\u3040-\u30FF\u4E00-\u9FFF]/g,
  ru: /[\u0400-\u04FF]/g,
  el: /[\u0370-\u03FF\u1F00-\u1FFF]/g,
  th: /[\u0E00-\u0E7F]/g,
};

const CACHE_PREFIX = 'c4-page-translate-v1:';
const MAX_CACHE_ENTRIES = 1500;
const BATCH_SIZE = 25;
const MAX_CONCURRENT_BATCHES = 2;
const GTX_CONCURRENCY = 6;
const FLUSH_DEBOUNCE_MS = 120;
const API_BACKOFF_MS = 60_000;

const originalTextMap = new WeakMap<Text, string>();
const lastAppliedTextMap = new WeakMap<Text, string>();
const originalAttrMap = new WeakMap<Element, Map<string, string>>();
const lastAppliedAttrMap = new WeakMap<Element, Map<string, string>>();

const translationCache = new Map<string, string>();
const loadedCacheLangs = new Set<string>();

let activeLang = 'en';
let activeGoogleLang = 'en';
let generation = 0;
let observer: MutationObserver | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let saveCacheTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTargets: PendingTarget[] = [];
let inFlightBatches = 0;
let translatedCount = 0;
let apiBatchFailedUntil = 0;
let originalDocumentTitle: string | null = null;
let lastAppliedDocumentTitle: string | null = null;
let domReadyListenerAttached = false;

export function toGoogleTranslateLang(lang: string): string {
  const base = (lang || 'en').split('-')[0]?.toLowerCase() || 'en';
  if (base === 'zh') return 'zh-CN';
  return base;
}

export function shouldTranslateText(raw: string, targetLang: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 1500) return false;

  // Must contain at least 2 Unicode letters (skips pure numbers, symbols, punctuation, emojis)
  const letters = trimmed.match(/\p{L}/gu);
  if (!letters || letters.length < 2) return false;

  // Skip URLs, emails, version strings, pure clock timestamps, unit numbers, and technical IDs
  if (/^(https?:\/\/|www\.|mailto:)/i.test(trimmed)) return false;
  if (/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(trimmed)) return false;
  if (/^v?\d+(?:\.\d+)+(?:-[\w.]+)?$/i.test(trimmed)) return false;
  if (/^(?:UTC|GMT)\s*\d{1,2}:\d{2}|^\d{1,2}:\d{2}(?::\d{2})?\s*(?:UTC|GMT|AM|PM)?$/i.test(trimmed)) return false;
  if (/^[+-]?\d+(?:[.,]\d+)?\s*(?:ms|s|m|h|d|w|mo|y|km|mi|ft|kt|kts|mw|gw|mb|gb|kb|hz|mhz|ghz|utc|gmt|cpm|aqi|usd|eur|gbp|btc|eth|%)$/i.test(trimmed)) {
    return false;
  }
  if (/^(?:AS\d+|M\d+(?:\.\d+)?|[A-Z]{2,5}\d{1,5})$/.test(trimmed)) return false;

  // For non-Latin target languages, skip text already predominantly in the target script
  const base = (targetLang || 'en').split('-')[0]?.toLowerCase() || 'en';
  const scriptRegex = TARGET_SCRIPT_REGEX[base];
  if (scriptRegex) {
    const matches = trimmed.match(scriptRegex);
    if (matches && matches.length / letters.length >= 0.65) {
      return false;
    }
  }

  return true;
}

function makeCacheKey(googleLang: string, text: string): string {
  return `${googleLang}::${text}`;
}

function hydrateCache(googleLang: string): void {
  if (loadedCacheLangs.has(googleLang)) return;
  loadedCacheLangs.add(googleLang);
  if (typeof sessionStorage === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(`${CACHE_PREFIX}${googleLang}`);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [src, dst] of Object.entries(parsed)) {
      if (typeof src === 'string' && typeof dst === 'string' && dst.trim()) {
        translationCache.set(makeCacheKey(googleLang, src), dst);
      }
    }
  } catch {
    // Ignore malformed or unavailable sessionStorage
  }
}

function schedulePersistCache(googleLang: string): void {
  if (typeof sessionStorage === 'undefined') return;
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => {
    saveCacheTimer = null;
    try {
      const prefix = `${googleLang}::`;
      const entries: [string, string][] = [];
      for (const [k, v] of translationCache.entries()) {
        if (k.startsWith(prefix)) {
          entries.push([k.slice(prefix.length), v]);
        }
      }
      const trimmed = entries.length > MAX_CACHE_ENTRIES
        ? entries.slice(entries.length - MAX_CACHE_ENTRIES)
        : entries;
      const obj: Record<string, string> = {};
      for (const [k, v] of trimmed) {
        obj[k] = v;
      }
      sessionStorage.setItem(`${CACHE_PREFIX}${googleLang}`, JSON.stringify(obj));
    } catch {
      // Quota exceeded or private browsing — keep in-memory cache
    }
  }, 800);
}

function emitStatus(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<PageTranslationStatus>('page-translation-status', {
      detail: getPageTranslationStatus(),
    }),
  );
}

export function getPageTranslationStatus(): PageTranslationStatus {
  return {
    active: activeLang !== 'en',
    lang: activeLang,
    translating: activeLang !== 'en' && (inFlightBatches > 0 || pendingTargets.length > 0),
    translatedCount,
  };
}

function isExcludedElement(el: Element | null): boolean {
  if (!el) return true;
  if (EXCLUDED_TAGS.has(el.tagName)) return true;
  if (el.closest(EXCLUDED_SELECTOR)) return true;
  // Skip the hidden legacy .header element so we don't translate hidden DOM
  const legacyHeader = el.closest('.header');
  if (legacyHeader && !legacyHeader.classList.contains('panel-header')) return true;
  return false;
}

function applyTextNodeTranslation(node: Text, translatedFull: string): void {
  if (!node.isConnected) return;
  lastAppliedTextMap.set(node, translatedFull);
  if (node.nodeValue !== translatedFull) {
    node.nodeValue = translatedFull;
    translatedCount++;
  }
}

function applyAttrTranslation(el: Element, attr: 'placeholder' | 'title', translatedVal: string): void {
  if (!el.isConnected) return;
  let lastMap = lastAppliedAttrMap.get(el);
  if (!lastMap) {
    lastMap = new Map();
    lastAppliedAttrMap.set(el, lastMap);
  }
  lastMap.set(attr, translatedVal);
  if (el.getAttribute(attr) !== translatedVal) {
    el.setAttribute(attr, translatedVal);
    translatedCount++;
  }
}

function processTextNode(node: Text): void {
  if (activeLang === 'en') return;
  const parent = node.parentElement;
  if (!parent || isExcludedElement(parent)) return;

  const raw = node.nodeValue || '';
  if (!raw.trim()) return;

  // Skip if this exact value was just written by us
  if (lastAppliedTextMap.get(node) === raw) return;

  // Record/update original source string when app writes new text into the node
  originalTextMap.set(node, raw);

  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
  const lead = match?.[1] ?? '';
  const trimmed = match?.[2] ?? raw.trim();
  const trail = match?.[3] ?? '';

  if (!shouldTranslateText(trimmed, activeLang)) return;

  const cached = translationCache.get(makeCacheKey(activeGoogleLang, trimmed));
  if (cached !== undefined) {
    applyTextNodeTranslation(node, `${lead}${cached}${trail}`);
    return;
  }

  pendingTargets.push({
    kind: 'text',
    node,
    originalRaw: raw,
    lead,
    trail,
    trimmed,
  });
}

function processElementAttributes(el: Element): void {
  if (activeLang === 'en') return;
  if (el.closest(EXCLUDED_SELECTOR)) return;
  const legacyHeader = el.closest('.header');
  if (legacyHeader && !legacyHeader.classList.contains('panel-header')) return;

  const attrs: ('placeholder' | 'title')[] = [];
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    attrs.push('placeholder');
  }
  if (!EXCLUDED_TAGS.has(el.tagName) || el.tagName === 'INPUT') {
    attrs.push('title');
  }

  for (const attr of attrs) {
    const raw = el.getAttribute(attr);
    if (!raw || !raw.trim()) continue;

    const lastVal = lastAppliedAttrMap.get(el)?.get(attr);
    if (lastVal === raw) continue;

    let origMap = originalAttrMap.get(el);
    if (!origMap) {
      origMap = new Map();
      originalAttrMap.set(el, origMap);
    }
    origMap.set(attr, raw);

    const trimmed = raw.trim();
    if (!shouldTranslateText(trimmed, activeLang)) continue;

    const cached = translationCache.get(makeCacheKey(activeGoogleLang, trimmed));
    if (cached !== undefined) {
      applyAttrTranslation(el, attr, cached);
      continue;
    }

    pendingTargets.push({
      kind: 'attr',
      element: el,
      attr,
      originalRaw: raw,
      trimmed,
    });
  }
}

function processDocumentTitle(): void {
  if (activeLang === 'en' || typeof document === 'undefined') return;
  const raw = document.title;
  if (!raw || !raw.trim()) return;
  if (lastAppliedDocumentTitle === raw) return;

  originalDocumentTitle = raw;
  const trimmed = raw.trim();
  if (!shouldTranslateText(trimmed, activeLang)) return;

  const cached = translationCache.get(makeCacheKey(activeGoogleLang, trimmed));
  if (cached !== undefined) {
    lastAppliedDocumentTitle = cached;
    document.title = cached;
    return;
  }

  pendingTargets.push({
    kind: 'docTitle',
    originalRaw: raw,
    trimmed,
  });
}

function scanSubtree(root: Node): void {
  if (activeLang === 'en' || typeof document === 'undefined') return;

  if (root.nodeType === Node.TEXT_NODE) {
    processTextNode(root as Text);
    scheduleFlush();
    return;
  }

  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return;
  }

  if (root.nodeType === Node.ELEMENT_NODE) {
    processElementAttributes(root as Element);
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      processTextNode(current as Text);
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      processElementAttributes(current as Element);
    }
    current = walker.nextNode();
  }

  scheduleFlush();
}

function scheduleFlush(): void {
  if (pendingTargets.length === 0 || activeLang === 'en') return;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushQueue();
  }, FLUSH_DEBOUNCE_MS);
}

async function translateSingleDirectGtx(text: string, googleLang: string): Promise<string> {
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(googleLang)}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return text;
  const json = await res.json();
  if (Array.isArray(json) && Array.isArray(json[0])) {
    const parts = json[0]
      .map((entry: unknown) => (Array.isArray(entry) && typeof entry[0] === 'string' ? entry[0] : ''))
      .filter(Boolean);
    const joined = parts.join('').trim();
    if (joined) return joined;
  }
  return text;
}

async function translateBatchWithGoogle(texts: string[], googleLang: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (texts.length === 0) return result;

  // Tier 1: Server-side Google Pre-Trained Translation API hook (/api/translate batch)
  if (Date.now() >= apiBatchFailedUntil) {
    try {
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          texts,
          target: googleLang,
          source: 'auto',
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (res.ok) {
        const data = (await res.json()) as { translations?: unknown };
        if (Array.isArray(data?.translations) && data.translations.length === texts.length) {
          for (let i = 0; i < texts.length; i++) {
            const src = texts[i];
            const dst = data.translations[i];
            if (src !== undefined) {
              result.set(src, typeof dst === 'string' && dst.trim() ? dst.trim() : src);
            }
          }
          return result;
        }
      }
      apiBatchFailedUntil = Date.now() + API_BACKOFF_MS;
    } catch {
      apiBatchFailedUntil = Date.now() + API_BACKOFF_MS;
    }
  }

  // Tier 2: Direct Google Pre-Trained Neural Translation Engine (client=gtx)
  for (let i = 0; i < texts.length; i += GTX_CONCURRENCY) {
    const slice = texts.slice(i, i + GTX_CONCURRENCY);
    const settled = await Promise.allSettled(
      slice.map((text) => translateSingleDirectGtx(text, googleLang)),
    );
    settled.forEach((outcome, idx) => {
      const src = slice[idx];
      if (src === undefined) return;
      if (outcome.status === 'fulfilled' && outcome.value) {
        result.set(src, outcome.value);
      } else {
        result.set(src, src);
      }
    });
  }

  return result;
}

async function flushQueue(): Promise<void> {
  if (activeLang === 'en' || pendingTargets.length === 0) return;
  if (inFlightBatches >= MAX_CONCURRENT_BATCHES) return;

  const batchGen = generation;
  const targetGoogleLang = activeGoogleLang;

  // Gather up to BATCH_SIZE unique uncached strings while grouping their targets
  const grouped = new Map<string, PendingTarget[]>();
  const remaining: PendingTarget[] = [];

  for (const item of pendingTargets) {
    if (item.kind === 'text' && (!item.node.isConnected || item.node.nodeValue !== item.originalRaw)) {
      continue;
    }
    if (item.kind === 'attr' && (!item.element.isConnected || item.element.getAttribute(item.attr) !== item.originalRaw)) {
      continue;
    }

    const cached = translationCache.get(makeCacheKey(targetGoogleLang, item.trimmed));
    if (cached !== undefined) {
      applyPendingTarget(item, cached);
      continue;
    }

    const existing = grouped.get(item.trimmed);
    if (existing) {
      existing.push(item);
    } else if (grouped.size < BATCH_SIZE) {
      grouped.set(item.trimmed, [item]);
    } else {
      remaining.push(item);
    }
  }

  pendingTargets = remaining;
  const uniqueTexts = Array.from(grouped.keys());
  if (uniqueTexts.length === 0) {
    emitStatus();
    if (pendingTargets.length > 0) scheduleFlush();
    return;
  }

  inFlightBatches++;
  emitStatus();

  // Launch a second concurrent batch right away if there is more queued work
  if (pendingTargets.length > 0 && inFlightBatches < MAX_CONCURRENT_BATCHES) {
    void flushQueue();
  }

  try {
    const translatedMap = await translateBatchWithGoogle(uniqueTexts, targetGoogleLang);
    if (batchGen !== generation) return;

    for (const [src, targets] of grouped.entries()) {
      const translated = translatedMap.get(src) || src;
      translationCache.set(makeCacheKey(targetGoogleLang, src), translated);
      for (const target of targets) {
        applyPendingTarget(target, translated);
      }
    }
    schedulePersistCache(targetGoogleLang);
  } finally {
    inFlightBatches = Math.max(0, inFlightBatches - 1);
    if (batchGen === generation) {
      emitStatus();
      if (pendingTargets.length > 0) {
        scheduleFlush();
      }
    }
  }
}

function applyPendingTarget(target: PendingTarget, translated: string): void {
  if (target.kind === 'text') {
    if (!target.node.isConnected || target.node.nodeValue !== target.originalRaw) return;
    applyTextNodeTranslation(target.node, `${target.lead}${translated}${target.trail}`);
  } else if (target.kind === 'attr') {
    if (!target.element.isConnected || target.element.getAttribute(target.attr) !== target.originalRaw) return;
    applyAttrTranslation(target.element, target.attr, translated);
  } else if (target.kind === 'docTitle') {
    if (typeof document === 'undefined' || document.title !== target.originalRaw) return;
    lastAppliedDocumentTitle = translated;
    document.title = translated;
  }
}

function attachObserverAndScan(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (activeLang === 'en') return;

  if (!observer) {
    observer = new MutationObserver((mutations) => {
      if (activeLang === 'en') return;
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
          processTextNode(m.target as Text);
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((added) => {
            scanSubtree(added);
          });
        }
      }
      if (pendingTargets.length > 0) {
        scheduleFlush();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  processDocumentTitle();
  scanSubtree(document.body);
}

function restoreOriginalDom(): void {
  if (typeof document === 'undefined') return;
  if (originalDocumentTitle !== null) {
    document.title = originalDocumentTitle;
    lastAppliedDocumentTitle = null;
  }
  if (!document.body) return;

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      const textNode = current as Text;
      const orig = originalTextMap.get(textNode);
      if (orig !== undefined && lastAppliedTextMap.get(textNode) === textNode.nodeValue) {
        textNode.nodeValue = orig;
        lastAppliedTextMap.delete(textNode);
      }
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      const origAttrs = originalAttrMap.get(el);
      const lastAttrs = lastAppliedAttrMap.get(el);
      if (origAttrs && lastAttrs) {
        for (const [attr, origVal] of origAttrs.entries()) {
          if (lastAttrs.get(attr) === el.getAttribute(attr)) {
            el.setAttribute(attr, origVal);
            lastAttrs.delete(attr);
          }
        }
      }
    }
    current = walker.nextNode();
  }
}

/**
 * Starts full-page translation into `targetLang` using Google's pre-trained
 * neural translation engine. Automatically stops & restores when `targetLang` is `'en'`.
 */
export function startPageTranslation(targetLang: string): void {
  const base = (targetLang || 'en').split('-')[0]?.toLowerCase() || 'en';
  if (base === 'en') {
    stopPageTranslation(true);
    return;
  }

  if (activeLang === base && observer) {
    refreshPageTranslation();
    return;
  }

  generation++;
  pendingTargets = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  activeLang = base;
  activeGoogleLang = toGoogleTranslateLang(base);
  translatedCount = 0;
  hydrateCache(activeGoogleLang);

  if (typeof document === 'undefined') return;

  if (document.body) {
    attachObserverAndScan();
  } else if (!domReadyListenerAttached) {
    domReadyListenerAttached = true;
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        domReadyListenerAttached = false;
        if (activeLang !== 'en') {
          attachObserverAndScan();
        }
      },
      { once: true },
    );
  }

  emitStatus();
}

/**
 * Triggers an immediate rescan of the document body (e.g. right after initial layout mount).
 */
export function refreshPageTranslation(): void {
  if (activeLang === 'en' || typeof document === 'undefined' || !document.body) return;
  attachObserverAndScan();
}

/**
 * Stops observing & translating the page, optionally restoring original DOM text.
 */
export function stopPageTranslation(restoreOriginal = false): void {
  generation++;
  activeLang = 'en';
  activeGoogleLang = 'en';
  pendingTargets = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (restoreOriginal) {
    restoreOriginalDom();
  }
  emitStatus();
}
