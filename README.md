# Web Bottleneck Optimizer

An automated **performance engineer** for any public website. Submit a URL and the
app crawls the homepage plus up to 10 internal pages, inspects each one, diagnoses
performance bottlenecks, and generates ranked, implementable fixes with before/after
code — all in a clean, Lighthouse-inspired dashboard.

> **Honesty by design:** every value is either a **real measurement** (HTML byte size,
> HTTP headers, DOM node count, resource references) or a clearly **`modeled`** estimate
> (per-asset transfer sizes, time-saved projections, performance scores). Modeled values
> are labeled everywhere they appear. The tool never fabricates exact measurements.

## Stack

- **Next.js 14** (App Router) — frontend **and** backend API in one project
- **React 18** dashboard (plain CSS, SaaS-style, no UI framework)
- **cheerio** for server-side HTML parsing
- **Node.js runtime** API route (`/api/analyze`) using native `fetch`

## Getting started

```bash
cd web-bottleneck-optimizer
npm install
npm run dev
```

Open http://localhost:3000 and analyze a URL (e.g. `https://example.com`).

Production build:

```bash
npm run build
npm start
```

## How it works

```
Browser ──POST /api/analyze { url }──▶ Next API route (Node runtime)
                                          │
                                          ├─ normalize + validate URL
                                          ├─ fetch homepage HTML
                                          ├─ extract up to 10 same-origin links
                                          ├─ fetch those pages (concurrency-limited)
                                          ├─ per page: parse DOM + read headers
                                          ├─ detect bottlenecks (rules engine)
                                          ├─ model scores & time-saved estimates
                                          └─ assemble report + code fixes
                                          ▼
Browser ◀──────────── JSON AnalysisResult ─┘  → rendered as dashboard
```

The engine lives in [`lib/analyzer.ts`](lib/analyzer.ts) and is framework-agnostic.

### What is measured vs. modeled

| Signal | Source |
| --- | --- |
| HTML document size (bytes) | **Measured** (response body length) |
| TTFB | **Measured** (request timing) |
| Compression (gzip/brotli) | **Measured** (`Content-Encoding`) |
| Caching | **Measured** (`Cache-Control`) |
| CDN | **Measured** (asset hosts / `Server` header heuristic) |
| DOM node count, scripts, styles, images | **Measured** (parsed HTML) |
| Render-blocking resources | **Measured** (`async`/`defer`/location) |
| Duplicate resources | **Measured** (deduped URL list) |
| Per-asset transfer sizes, total page weight | **Modeled** (type averages) |
| Time saved per issue | **Modeled** (~12 Mbps throughput model) |
| Performance score (0–100) | **Modeled** (deterministic penalty model) |

All modeling assumptions are centralized in the `MODEL` constant in `lib/analyzer.ts`.

## Bottleneck detection

**Performance:** render-blocking JS/CSS · excessive HTTP requests · missing caching ·
large/unoptimized images · images not lazy-loaded.

**Frontend Efficiency:** excessive DOM nodes · scattered inline scripts · redundant CSS ·
images missing dimensions (layout shift).

**Network:** no gzip/brotli compression · no CDN · duplicate resource loading.

## Output

- **Summary dashboard** — modeled score (current → projected), estimated load-time
  improvement, total issues by severity.
- **Optimization report** — issues grouped and ranked by severity and modeled impact,
  with plain-English explanations.
- **Per-page bottleneck table** — `Page URL · Issue Type · Problem · Suggested Fix ·
  Estimated Time Saved`.
- **Per-page metrics** — measured + modeled signals for each crawled page.
- **Code fix suggestions** — realistic before/after snippets tagged HTML/CSS/JS.

## Design constraints honored

- **Invalid / unreachable URLs** are handled gracefully (validation + per-page error
  states; the homepage failing still returns a usable result).
- **No fabricated measurements** — estimates are labeled `modeled` in the UI and API.
- **Deterministic** — no randomness; stable sorting. For identical fetched responses, the
  diagnostic output (issues, scores, ranked report, code fixes) is byte-for-byte identical;
  only the generation timestamp and the live TTFB timing vary between runs. (Live sites can
  of course change their responses between runs.)
- **Clarity over verbosity** — concise problems and fixes, ranked by impact.

## Limitations

- Inspects HTML + HTTP headers only; it does **not** execute JavaScript, so
  client-rendered/runtime-injected assets aren't captured (it labels this in the report).
- Asset byte sizes are modeled from type averages rather than fetched per-asset, to keep
  analysis fast, bounded, and deterministic.
