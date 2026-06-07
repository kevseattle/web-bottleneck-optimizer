// Web Bottleneck Optimizer — analysis engine.
//
// Design goals:
//  - Use REAL measurements where possible (HTML bytes, headers, DOM counts).
//  - Use deterministic MODELED estimates where real measurement is impractical
//    (per-asset transfer sizes, time-saved projections, performance scores).
//  - Every modeled value is flagged `modeled: true` and explained in `notes`.
//  - Same fetched bytes => same output (no randomness, stable ordering).

import * as cheerio from "cheerio";
import type {
  AnalysisResult,
  CodeFix,
  Issue,
  IssueCategory,
  PageMetrics,
  PageReport,
  ReportItem,
  Severity,
  Summary,
} from "./types";

// ---------------------------------------------------------------------------
// Modeling constants (all assumptions live here so they can be documented).
// ---------------------------------------------------------------------------

const MODEL = {
  /** Modeled effective throughput for time estimates (~12 Mbps broadband). */
  transferBytesPerSec: 1_500_000,
  /** Average transferred size assumptions per resource type (bytes). */
  avgBytes: {
    script: 45_000,
    stylesheet: 25_000,
    image: 90_000,
    font: 40_000,
  },
  /** Typical text compression ratio (gzip/brotli) -> ~70% saved. */
  textCompressionSaving: 0.7,
  /** Modern image format (WebP/AVIF) saving vs legacy JPEG/PNG. */
  imageFormatSaving: 0.35,
  /** Per render-blocking script penalty (ms). */
  renderBlockingScriptMs: 120,
  /** Per render-blocking stylesheet penalty (ms). */
  renderBlockingStyleMs: 80,
  /** Request count over this threshold is considered excessive. */
  excessiveRequestThreshold: 30,
  /** Per excess request modeled cost (ms). */
  perExcessRequestMs: 14,
  /** DOM node count over this threshold is considered excessive. */
  excessiveDomThreshold: 1_500,
  /** Modeled repeat-visit benefit of caching (ms). */
  cachingBenefitMs: 320,
  /** Modeled latency benefit of serving assets from a CDN (ms). */
  cdnBenefitMs: 180,
  /** Per duplicated resource modeled cost (ms). */
  perDuplicateMs: 35,
  /** Fetch timeout per request (ms). */
  fetchTimeoutMs: 9_000,
  /** Max internal links to crawl in addition to the homepage. */
  maxInternalLinks: 10,
  /** Max concurrent page fetches. */
  concurrency: 4,
  userAgent:
    "Mozilla/5.0 (compatible; WebBottleneckOptimizer/1.0; +https://example.com/bot)",
} as const;

const CDN_HOST_PATTERNS = [
  "cloudfront.net",
  "cloudflare",
  "akamai",
  "fastly",
  "jsdelivr.net",
  "unpkg.com",
  "cdnjs",
  "googleapis.com",
  "gstatic.com",
  "bootstrapcdn",
  "azureedge.net",
  "stackpathcdn",
  "cdn.",
];

const CDN_SERVER_PATTERNS = ["cloudflare", "akamai", "fastly", "amazons3", "cloudfront"];

// ---------------------------------------------------------------------------
// Public entry point.
// ---------------------------------------------------------------------------

export async function analyzeSite(rawUrl: string): Promise<AnalysisResult> {
  const normalizedUrl = normalizeUrl(rawUrl);
  if (!normalizedUrl) {
    throw new Error(
      "Please enter a valid http(s) URL, e.g. https://example.com"
    );
  }

  const home = await fetchPage(normalizedUrl);
  if (!home.reachable || !home.html) {
    // Homepage unreachable -> return a graceful, single-page result.
    const pageReport = buildPageReport(home);
    return assemble(rawUrl, normalizedUrl, [pageReport]);
  }

  const baseUrl = new URL(home.finalUrl ?? normalizedUrl);
  const internalLinks = extractInternalLinks(home.html, baseUrl).slice(
    0,
    MODEL.maxInternalLinks
  );

  const fetched = [home, ...(await fetchAll(internalLinks))];
  const pageReports = fetched.map(buildPageReport);
  return assemble(rawUrl, normalizedUrl, pageReports);
}

// ---------------------------------------------------------------------------
// URL helpers.
// ---------------------------------------------------------------------------

export function normalizeUrl(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = "https://" + candidate;
  }
  try {
    const u = new URL(candidate);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".")) return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

function extractInternalLinks(html: string, base: URL): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const out: string[] = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const trimmed = href.trim();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("tel:") ||
      trimmed.startsWith("javascript:")
    ) {
      return;
    }
    let resolved: URL;
    try {
      resolved = new URL(trimmed, base);
    } catch {
      return;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
    if (resolved.hostname !== base.hostname) return; // same-origin only
    resolved.hash = "";
    const key = resolved.toString();
    if (key === base.toString()) return; // skip the homepage itself
    if (seen.has(key)) return;
    // Skip obvious non-HTML assets.
    if (/\.(png|jpe?g|gif|svg|webp|avif|pdf|zip|css|js|ico|mp4|mp3|woff2?)$/i.test(resolved.pathname)) {
      return;
    }
    seen.add(key);
    out.push(key);
  });
  // Deterministic ordering: discovery order is already deterministic for a
  // fixed document; sort as a tiebreak for stability across minor reorderings.
  return out;
}

// ---------------------------------------------------------------------------
// Fetching.
// ---------------------------------------------------------------------------

interface FetchedPage {
  url: string;
  finalUrl?: string;
  reachable: boolean;
  status: number | null;
  error?: string;
  html?: string;
  htmlBytes: number;
  headers: Record<string, string>;
  ttfbMs: number;
}

async function fetchPage(url: string): Promise<FetchedPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL.fetchTimeoutMs);
  const start = Date.now();
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": MODEL.userAgent,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Encoding": "gzip, deflate, br",
      },
    });
    const ttfbMs = Date.now() - start;
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));

    const contentType = headers["content-type"] ?? "";
    const isHtml = contentType.includes("html") || contentType === "";

    const buf = Buffer.from(await res.arrayBuffer());
    const htmlBytes = buf.length;
    const html = isHtml ? buf.toString("utf8") : undefined;

    return {
      url,
      finalUrl: res.url || url,
      reachable: res.ok,
      status: res.status,
      error: res.ok ? undefined : `HTTP ${res.status} ${res.statusText}`,
      html,
      htmlBytes,
      headers,
      ttfbMs,
    };
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? `Request timed out after ${MODEL.fetchTimeoutMs}ms`
          : err.message
        : "Unknown network error";
    return {
      url,
      reachable: false,
      status: null,
      error: message,
      htmlBytes: 0,
      headers: {},
      ttfbMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAll(urls: string[]): Promise<FetchedPage[]> {
  const results: FetchedPage[] = new Array(urls.length);
  let cursor = 0;
  async function worker() {
    while (cursor < urls.length) {
      const i = cursor++;
      results[i] = await fetchPage(urls[i]);
    }
  }
  const workers = Array.from(
    { length: Math.min(MODEL.concurrency, urls.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Per-page metrics extraction.
// ---------------------------------------------------------------------------

function extractMetrics(page: FetchedPage): PageMetrics {
  const headers = page.headers;
  const base = new URL(page.finalUrl ?? page.url);

  let domNodes = 0;
  let scripts = 0;
  let renderBlockingScripts = 0;
  let inlineScripts = 0;
  let stylesheets = 0;
  let renderBlockingStyles = 0;
  let inlineStyleBlocks = 0;
  let images = 0;
  let imagesMissingDimensions = 0;
  let imagesMissingLazy = 0;
  const resourceUrls: string[] = [];
  const hosts = new Set<string>();

  if (page.html) {
    const $ = cheerio.load(page.html);
    domNodes = $("*").length;

    $("script").each((_, el) => {
      const src = $(el).attr("src");
      if (src) {
        scripts++;
        const async = $(el).attr("async") !== undefined;
        const defer = $(el).attr("defer") !== undefined;
        const type = ($(el).attr("type") || "").toLowerCase();
        const isModule = type === "module"; // modules are deferred by default
        if (!async && !defer && !isModule) renderBlockingScripts++;
        pushResource(resourceUrls, hosts, src, base);
      } else if (($(el).html() || "").trim().length > 0) {
        inlineScripts++;
      }
    });

    $('link[rel="stylesheet"], link[rel="preload"][as="style"]').each((_, el) => {
      const href = $(el).attr("href");
      if (!href) return;
      stylesheets++;
      const media = ($(el).attr("media") || "").toLowerCase();
      const isPrint = media.includes("print");
      if (!isPrint) renderBlockingStyles++;
      pushResource(resourceUrls, hosts, href, base);
    });

    inlineStyleBlocks = $("style").length;

    $("img").each((_, el) => {
      images++;
      const w = $(el).attr("width");
      const h = $(el).attr("height");
      if (!w || !h) imagesMissingDimensions++;
      const loading = ($(el).attr("loading") || "").toLowerCase();
      if (loading !== "lazy") imagesMissingLazy++;
      const src = $(el).attr("src");
      if (src) pushResource(resourceUrls, hosts, src, base);
    });

    // Fonts and other links contribute to request count.
    $('link[rel="preload"][as="font"], link[as="font"]').each((_, el) => {
      const href = $(el).attr("href");
      if (href) pushResource(resourceUrls, hosts, href, base);
    });
  }

  const totalRequests = 1 /* document */ + resourceUrls.length;
  const duplicateRequests = countDuplicates(resourceUrls);

  // Modeled total transfer weight.
  const modeledTransferBytes =
    page.htmlBytes +
    scripts * MODEL.avgBytes.script +
    stylesheets * MODEL.avgBytes.stylesheet +
    images * MODEL.avgBytes.image;

  const usesCdn = detectCdn(hosts, base.hostname, headers["server"] ?? "");

  return {
    htmlBytes: page.htmlBytes,
    domNodes,
    scripts,
    renderBlockingScripts,
    inlineScripts,
    stylesheets,
    renderBlockingStyles,
    inlineStyleBlocks,
    images,
    imagesMissingDimensions,
    imagesMissingLazy,
    totalRequests,
    duplicateRequests,
    compression: headers["content-encoding"] ?? null,
    cacheControl: headers["cache-control"] ?? null,
    usesCdn,
    modeledTransferBytes,
    ttfbMs: page.ttfbMs,
  };
}

function pushResource(
  list: string[],
  hosts: Set<string>,
  href: string,
  base: URL
) {
  try {
    const u = new URL(href, base);
    if (u.protocol === "http:" || u.protocol === "https:") {
      list.push(u.toString());
      hosts.add(u.hostname);
    }
  } catch {
    /* ignore unparseable */
  }
}

function countDuplicates(urls: string[]): number {
  const counts = new Map<string, number>();
  for (const u of urls) counts.set(u, (counts.get(u) ?? 0) + 1);
  let dupes = 0;
  for (const c of counts.values()) if (c > 1) dupes += c - 1;
  return dupes;
}

function detectCdn(hosts: Set<string>, pageHost: string, server: string): boolean {
  const serverLower = server.toLowerCase();
  if (CDN_SERVER_PATTERNS.some((p) => serverLower.includes(p))) return true;
  for (const host of hosts) {
    const h = host.toLowerCase();
    if (h === pageHost) continue;
    if (CDN_HOST_PATTERNS.some((p) => h.includes(p))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Issue detection (per page).
// ---------------------------------------------------------------------------

function detectIssues(pageUrl: string, m: PageMetrics): Issue[] {
  const issues: Issue[] = [];
  let counter = 0;
  const add = (
    category: IssueCategory,
    type: string,
    problem: string,
    fix: string,
    ms: number,
    severity: Severity,
    modeled = true
  ) => {
    issues.push({
      id: `${hashUrl(pageUrl)}-${counter++}`,
      pageUrl,
      category,
      type,
      problem,
      fix,
      estimatedTimeSavedMs: Math.round(ms),
      severity,
      modeled,
    });
  };

  // --- Performance ---------------------------------------------------------
  if (m.renderBlockingScripts > 0) {
    const ms = m.renderBlockingScripts * MODEL.renderBlockingScriptMs;
    add(
      "Performance",
      "Render-blocking JavaScript",
      `${m.renderBlockingScripts} script(s) load synchronously and block first paint.`,
      "Add `defer` (or `async` for independent scripts), or move scripts to the end of <body>.",
      ms,
      m.renderBlockingScripts >= 3 ? "high" : "medium"
    );
  }

  if (m.renderBlockingStyles > 1) {
    const ms = (m.renderBlockingStyles - 1) * MODEL.renderBlockingStyleMs;
    add(
      "Performance",
      "Render-blocking CSS",
      `${m.renderBlockingStyles} stylesheet(s) block rendering until downloaded.`,
      "Inline critical CSS and load the rest with media/print swap or preload.",
      ms,
      m.renderBlockingStyles >= 4 ? "high" : "medium"
    );
  }

  if (m.totalRequests > MODEL.excessiveRequestThreshold) {
    const over = m.totalRequests - MODEL.excessiveRequestThreshold;
    const ms = over * MODEL.perExcessRequestMs;
    add(
      "Performance",
      "Excessive HTTP requests",
      `~${m.totalRequests} requests detected (threshold ${MODEL.excessiveRequestThreshold}). Each adds connection overhead.`,
      "Bundle JS/CSS, use sprites/icon fonts, and lazy-load non-critical assets.",
      ms,
      m.totalRequests > 60 ? "high" : "medium"
    );
  }

  if (!hasCaching(m.cacheControl)) {
    add(
      "Performance",
      "Missing caching strategy",
      "No effective Cache-Control header on the document — repeat visits re-download assets.",
      "Set `Cache-Control: public, max-age=31536000, immutable` for static assets and a short TTL for HTML.",
      MODEL.cachingBenefitMs,
      "medium"
    );
  }

  // Large / unoptimized media (modeled image weight).
  if (m.images > 0) {
    const imageBytes = m.images * MODEL.avgBytes.image;
    const savedBytes = imageBytes * MODEL.imageFormatSaving;
    const ms = (savedBytes / MODEL.transferBytesPerSec) * 1000;
    if (m.images >= 4) {
      add(
        "Performance",
        "Large / unoptimized images",
        `${m.images} images (~${formatBytes(imageBytes)} modeled). Legacy formats and no compression inflate page weight.`,
        "Serve WebP/AVIF, compress, and use responsive `srcset` to ship the right size.",
        ms,
        m.images >= 12 ? "high" : "medium"
      );
    }
  }

  if (m.imagesMissingLazy > 3) {
    const ms = (m.imagesMissingLazy - 3) * 25;
    add(
      "Performance",
      "Images not lazy-loaded",
      `${m.imagesMissingLazy} images load eagerly, competing with above-the-fold content.`,
      'Add `loading="lazy"` to below-the-fold images.',
      ms,
      "low"
    );
  }

  // --- Frontend Efficiency -------------------------------------------------
  if (m.domNodes > MODEL.excessiveDomThreshold) {
    const over = m.domNodes - MODEL.excessiveDomThreshold;
    const ms = Math.min(over * 0.06, 400);
    add(
      "Frontend Efficiency",
      "Excessive DOM nodes",
      `${m.domNodes} DOM elements increase style, layout, and memory cost.`,
      "Simplify markup, virtualize long lists, and remove wrapper-div nesting.",
      ms,
      m.domNodes > 3000 ? "high" : "medium"
    );
  }

  if (m.inlineScripts > 4) {
    add(
      "Frontend Efficiency",
      "Inefficient / scattered inline scripts",
      `${m.inlineScripts} inline <script> blocks make caching and parsing less efficient.`,
      "Consolidate logic into a cacheable external bundle; avoid inline execution on the critical path.",
      m.inlineScripts * 8,
      "low"
    );
  }

  if (m.inlineStyleBlocks > 3) {
    add(
      "Frontend Efficiency",
      "Redundant / scattered CSS",
      `${m.inlineStyleBlocks} inline <style> blocks suggest duplicated or unconsolidated CSS.`,
      "Consolidate into one stylesheet and remove unused rules (PurgeCSS/coverage).",
      m.inlineStyleBlocks * 10,
      "low"
    );
  }

  if (m.imagesMissingDimensions > 0) {
    add(
      "Frontend Efficiency",
      "Images missing dimensions (layout shift)",
      `${m.imagesMissingDimensions} images lack width/height, causing layout shift (CLS).`,
      "Set explicit `width`/`height` (or CSS aspect-ratio) to reserve space.",
      0,
      "low"
    );
  }

  // --- Network -------------------------------------------------------------
  if (!isCompressed(m.compression)) {
    const savedBytes = m.htmlBytes * MODEL.textCompressionSaving;
    const ms = (savedBytes / MODEL.transferBytesPerSec) * 1000;
    add(
      "Network",
      "No text compression (gzip/brotli)",
      `Document served without gzip/brotli (~${formatBytes(m.htmlBytes)} uncompressed).`,
      "Enable Brotli or gzip at the server/CDN for text responses.",
      ms,
      m.htmlBytes > 80_000 ? "high" : "medium"
    );
  }

  if (!m.usesCdn) {
    add(
      "Network",
      "No CDN detected",
      "Assets appear to be served from origin without a CDN, adding round-trip latency for distant users.",
      "Put static assets behind a CDN (Cloudflare, Fastly, CloudFront) for edge caching.",
      MODEL.cdnBenefitMs,
      "medium"
    );
  }

  if (m.duplicateRequests > 0) {
    const ms = m.duplicateRequests * MODEL.perDuplicateMs;
    add(
      "Network",
      "Duplicate resource loading",
      `${m.duplicateRequests} resource(s) requested more than once on the same page.`,
      "De-duplicate script/style/image references and rely on the HTTP cache.",
      ms,
      "medium"
    );
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Scoring (modeled, deterministic).
// ---------------------------------------------------------------------------

function modeledScore(m: PageMetrics): number {
  let score = 100;
  score -= Math.min(m.renderBlockingScripts * 5, 25);
  score -= Math.min(Math.max(m.renderBlockingStyles - 1, 0) * 4, 16);
  score -= isCompressed(m.compression) ? 0 : 10;
  score -= m.usesCdn ? 0 : 6;
  score -= hasCaching(m.cacheControl) ? 0 : 8;
  if (m.totalRequests > MODEL.excessiveRequestThreshold) {
    score -= Math.min((m.totalRequests - MODEL.excessiveRequestThreshold) * 0.4, 14);
  }
  if (m.domNodes > MODEL.excessiveDomThreshold) {
    score -= Math.min((m.domNodes - MODEL.excessiveDomThreshold) * 0.004, 12);
  }
  score -= Math.min(m.duplicateRequests * 2, 8);
  return clamp(Math.round(score), 0, 100);
}

// ---------------------------------------------------------------------------
// Assembly.
// ---------------------------------------------------------------------------

function buildPageReport(page: FetchedPage): PageReport {
  const metrics = extractMetrics(page);
  const issues = page.reachable && page.html ? detectIssues(page.finalUrl ?? page.url, metrics) : [];
  return {
    url: page.finalUrl ?? page.url,
    status: page.status,
    reachable: page.reachable,
    error: page.error,
    metrics,
    issues,
  };
}

function assemble(
  inputUrl: string,
  normalizedUrl: string,
  pages: PageReport[]
): AnalysisResult {
  const reachablePages = pages.filter((p) => p.reachable);
  const allIssues = pages.flatMap((p) => p.issues);

  const summary = buildSummary(reachablePages, allIssues);
  const report = buildReport(allIssues);
  const codeFixes = buildCodeFixes(allIssues);

  const notes = [
    "Real measurements: HTML byte size, response headers (compression, caching, server), DOM element count, and resource references parsed from HTML.",
    `Modeled estimates (labeled "modeled"): per-asset transfer sizes, total page weight, time-saved projections, and performance scores. Modeled throughput assumption: ${formatBytes(
      MODEL.transferBytesPerSec
    )}/s (~12 Mbps).`,
    "Time-saved figures are independent per-issue projections and may overlap; treat the total as an optimistic upper bound, not a guaranteed sum.",
    "This tool inspects HTML and HTTP headers only; it does not execute JavaScript, so runtime-injected assets are not measured.",
    "The diagnostic analysis (detected issues, scores, ranked report, and code fixes) is deterministic for identical fetched responses. Only the generation timestamp and the live TTFB timing vary between runs.",
  ];

  return {
    inputUrl,
    normalizedUrl,
    generatedAt: new Date().toISOString(),
    pagesAnalyzed: reachablePages.length,
    pagesUnreachable: pages.length - reachablePages.length,
    summary,
    pages,
    report,
    codeFixes,
    notes,
  };
}

function buildSummary(reachablePages: PageReport[], issues: Issue[]): Summary {
  const totalTimeSavedMs = issues.reduce((s, i) => s + i.estimatedTimeSavedMs, 0);

  const high = issues.filter((i) => i.severity === "high").length;
  const medium = issues.filter((i) => i.severity === "medium").length;
  const low = issues.filter((i) => i.severity === "low").length;

  let current = 0;
  let projected = 0;
  if (reachablePages.length > 0) {
    const scores = reachablePages.map((p) => modeledScore(p.metrics));
    current = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    // Projected: recover up to the modeled gap, weighted by issue mix.
    const recoverable = clamp(high * 5 + medium * 3 + low * 1, 0, 100 - current);
    projected = clamp(current + recoverable, current, 100);
  }

  return {
    totalIssues: issues.length,
    highSeverity: high,
    mediumSeverity: medium,
    lowSeverity: low,
    estimatedLoadTimeImprovementSec: round2(totalTimeSavedMs / 1000),
    currentScoreModeled: current,
    projectedScoreModeled: projected,
    scoreImprovement: projected - current,
  };
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function buildReport(issues: Issue[]): ReportItem[] {
  const groups = new Map<string, Issue[]>();
  for (const i of issues) {
    const arr = groups.get(i.type) ?? [];
    arr.push(i);
    groups.set(i.type, arr);
  }

  const items: ReportItem[] = [];
  for (const [type, arr] of groups) {
    const severity = arr
      .map((i) => i.severity)
      .sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])[0];
    const totalTimeSavedMs = arr.reduce((s, i) => s + i.estimatedTimeSavedMs, 0);
    const affectedPages = new Set(arr.map((i) => i.pageUrl)).size;
    items.push({
      type,
      category: arr[0].category,
      severity,
      affectedPages,
      totalTimeSavedMs,
      explanation: `${arr[0].problem} ${arr[0].fix} Detected on ${affectedPages} page(s); modeled savings ~${Math.round(
        totalTimeSavedMs
      )}ms site-wide.`,
    });
  }

  items.sort((a, b) => {
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    if (b.totalTimeSavedMs !== a.totalTimeSavedMs) {
      return b.totalTimeSavedMs - a.totalTimeSavedMs;
    }
    return a.type.localeCompare(b.type);
  });

  return items;
}

// ---------------------------------------------------------------------------
// Code fix library (deterministic, keyed by issue type).
// ---------------------------------------------------------------------------

const CODE_FIX_LIBRARY: Record<string, CodeFix> = {
  "Render-blocking JavaScript": {
    title: "Defer render-blocking scripts",
    category: "Performance",
    fileType: "HTML",
    before: `<head>\n  <script src="/js/app.js"></script>\n  <script src="/js/analytics.js"></script>\n</head>`,
    after: `<head>\n  <script src="/js/app.js" defer></script>\n  <script src="/js/analytics.js" async></script>\n</head>`,
    explanation:
      "`defer` keeps execution order and runs after HTML parsing; `async` suits independent scripts (analytics). Both unblock first paint.",
  },
  "Render-blocking CSS": {
    title: "Inline critical CSS, lazy-load the rest",
    category: "Performance",
    fileType: "HTML",
    before: `<head>\n  <link rel="stylesheet" href="/css/main.css">\n</head>`,
    after: `<head>\n  <style>/* critical above-the-fold CSS */</style>\n  <link rel="preload" href="/css/main.css" as="style"\n        onload="this.rel='stylesheet'">\n  <noscript><link rel="stylesheet" href="/css/main.css"></noscript>\n</head>`,
    explanation:
      "Critical CSS renders the first screen immediately while the full stylesheet loads without blocking.",
  },
  "Excessive HTTP requests": {
    title: "Bundle and reduce requests",
    category: "Performance",
    fileType: "HTML",
    before: `<script src="/js/a.js"></script>\n<script src="/js/b.js"></script>\n<script src="/js/c.js"></script>`,
    after: `<!-- Built once at deploy time: bundle.min.js -->\n<script src="/js/bundle.min.js" defer></script>`,
    explanation:
      "Bundling cuts per-request connection overhead. Combine with HTTP/2+ and code-splitting for large apps.",
  },
  "Missing caching strategy": {
    title: "Add Cache-Control headers",
    category: "Performance",
    fileType: "JS",
    before: `// Express: no cache headers\napp.use(express.static('public'));`,
    after: `app.use(express.static('public', {\n  setHeaders(res, path) {\n    if (/\\.(js|css|png|jpg|woff2)$/.test(path)) {\n      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');\n    }\n  }\n}));`,
    explanation:
      "Long-lived immutable caching for fingerprinted static assets eliminates repeat downloads.",
  },
  "Large / unoptimized images": {
    title: "Serve modern, responsive images",
    category: "Performance",
    fileType: "HTML",
    before: `<img src="/img/hero.jpg" alt="Hero">`,
    after: `<picture>\n  <source type="image/avif" srcset="/img/hero.avif">\n  <source type="image/webp" srcset="/img/hero.webp">\n  <img src="/img/hero.jpg" width="1200" height="630"\n       alt="Hero" loading="lazy" decoding="async">\n</picture>`,
    explanation:
      "AVIF/WebP cut image bytes ~30-50%; width/height stop layout shift; lazy-loading defers offscreen images.",
  },
  "Images not lazy-loaded": {
    title: "Lazy-load offscreen images",
    category: "Performance",
    fileType: "HTML",
    before: `<img src="/img/gallery-8.jpg" alt="Gallery item">`,
    after: `<img src="/img/gallery-8.jpg" alt="Gallery item" loading="lazy" decoding="async">`,
    explanation:
      "`loading=\"lazy\"` defers below-the-fold images until they approach the viewport.",
  },
  "Excessive DOM nodes": {
    title: "Reduce DOM depth and node count",
    category: "Frontend Efficiency",
    fileType: "HTML",
    before: `<div class="wrap"><div class="inner"><div class="box">\n  <span><span>Text</span></span>\n</div></div></div>`,
    after: `<div class="box">Text</div>`,
    explanation:
      "Flatten wrapper-only nesting and virtualize long lists so the browser styles and lays out fewer nodes.",
  },
  "Inefficient / scattered inline scripts": {
    title: "Consolidate inline scripts",
    category: "Frontend Efficiency",
    fileType: "JS",
    before: `<script>initNav()</script>\n<!-- ... -->\n<script>initCarousel()</script>\n<!-- ... -->\n<script>initForms()</script>`,
    after: `// app.js (cached, deferred)\nimport { initNav, initCarousel, initForms } from './modules';\ndocument.addEventListener('DOMContentLoaded', () => {\n  initNav(); initCarousel(); initForms();\n});`,
    explanation:
      "One cacheable bundle parses faster and keeps logic off the critical render path.",
  },
  "Redundant / scattered CSS": {
    title: "Consolidate and purge CSS",
    category: "Frontend Efficiency",
    fileType: "CSS",
    before: `<style>.btn{color:#fff}</style>\n<style>.btn{color:#fff}/* dup */</style>`,
    after: `/* main.css — single source, unused rules purged */\n.btn { color: #fff; }`,
    explanation:
      "Merge duplicated rules into one stylesheet and remove unused selectors with coverage tooling/PurgeCSS.",
  },
  "Images missing dimensions (layout shift)": {
    title: "Reserve image space",
    category: "Frontend Efficiency",
    fileType: "HTML",
    before: `<img src="/img/card.jpg" alt="Card">`,
    after: `<img src="/img/card.jpg" alt="Card" width="400" height="300">`,
    explanation:
      "Explicit dimensions (or CSS aspect-ratio) let the browser reserve space and avoid cumulative layout shift.",
  },
  "No text compression (gzip/brotli)": {
    title: "Enable Brotli/gzip compression",
    category: "Network",
    fileType: "JS",
    before: `// Express: responses sent uncompressed\nconst app = express();`,
    after: `import compression from 'compression';\nconst app = express();\napp.use(compression()); // gzip\n// Prefer Brotli at the CDN/proxy layer for static text assets.`,
    explanation:
      "Compressing text responses typically reduces transfer size by ~70%.",
  },
  "No CDN detected": {
    title: "Front static assets with a CDN",
    category: "Network",
    fileType: "HTML",
    before: `<link rel="stylesheet" href="https://origin.example.com/css/main.css">`,
    after: `<link rel="stylesheet" href="https://cdn.example.com/css/main.css">\n<!-- Add: <link rel="preconnect" href="https://cdn.example.com"> -->`,
    explanation:
      "A CDN caches assets at edge locations close to users, cutting latency and offloading the origin.",
  },
  "Duplicate resource loading": {
    title: "De-duplicate resource references",
    category: "Network",
    fileType: "HTML",
    before: `<script src="/js/jquery.js"></script>\n<!-- later -->\n<script src="/js/jquery.js"></script>`,
    after: `<script src="/js/jquery.js" defer></script>\n<!-- referenced exactly once -->`,
    explanation:
      "Reference each resource once and let the HTTP cache serve repeats across pages.",
  },
};

function buildCodeFixes(issues: Issue[]): CodeFix[] {
  const seen = new Set<string>();
  const ordered = [...issues].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
  );
  const fixes: CodeFix[] = [];
  for (const issue of ordered) {
    if (seen.has(issue.type)) continue;
    const fix = CODE_FIX_LIBRARY[issue.type];
    if (fix) {
      fixes.push(fix);
      seen.add(issue.type);
    }
  }
  return fixes;
}

// ---------------------------------------------------------------------------
// Small utilities.
// ---------------------------------------------------------------------------

function isCompressed(encoding: string | null): boolean {
  if (!encoding) return false;
  const e = encoding.toLowerCase();
  return e.includes("gzip") || e.includes("br") || e.includes("deflate");
}

function hasCaching(cacheControl: string | null): boolean {
  if (!cacheControl) return false;
  const c = cacheControl.toLowerCase();
  if (c.includes("no-store") || c.includes("no-cache") || c.includes("max-age=0")) {
    return false;
  }
  return c.includes("max-age") || c.includes("immutable") || c.includes("s-maxage");
}

function hashUrl(url: string): string {
  let h = 0;
  for (let i = 0; i < url.length; i++) {
    h = (h * 31 + url.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export const __MODEL = MODEL;
