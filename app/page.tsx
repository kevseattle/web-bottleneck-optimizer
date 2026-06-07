"use client";

import { useState } from "react";
import type {
  AnalysisResult,
  CodeFix,
  Issue,
  PageReport,
  ReportItem,
  Severity,
} from "@/lib/types";

const EXAMPLES = ["https://example.com", "https://wikipedia.org"];

export default function Home() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);

  async function analyze(target: string) {
    const trimmed = target.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await res.json();
      if (!data.ok) {
        setError(data.error || "Analysis failed.");
      } else {
        setResult(data.result as AnalysisResult);
      }
    } catch {
      setError("Could not reach the analysis service. Is the server running?");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="app">
      <header className="hero">
        <span className="badge">⚡ Performance Engineering, automated</span>
        <h1>Web Bottleneck Optimizer</h1>
        <p>
          Submit a public URL. We crawl the homepage plus internal pages, detect
          performance bottlenecks, and generate ranked, implementable fixes.
        </p>
      </header>

      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          analyze(url);
        }}
      >
        <input
          type="text"
          inputMode="url"
          placeholder="https://your-website.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={loading}
          aria-label="Website URL"
        />
        <button type="submit" disabled={loading || !url.trim()}>
          {loading ? "Analyzing…" : "Analyze"}
        </button>
      </form>

      <div className="examples">
        Try:{" "}
        {EXAMPLES.map((ex, i) => (
          <span key={ex}>
            {i > 0 && " · "}
            <button
              type="button"
              onClick={() => {
                setUrl(ex);
                analyze(ex);
              }}
              disabled={loading}
            >
              {ex}
            </button>
          </span>
        ))}
      </div>

      {error && <div className="alert">⚠️ {error}</div>}

      {loading && (
        <div className="loading">
          <div className="spinner" />
          Crawling pages and running performance audits…
        </div>
      )}

      {result && <Results result={result} />}

      <div className="footer">
        Deterministic analysis · Real measurements + clearly-labeled modeled
        estimates · No JavaScript execution
      </div>
    </main>
  );
}

function Results({ result }: { result: AnalysisResult }) {
  const s = result.summary;
  const reachable = result.pages.filter((p) => p.reachable);

  return (
    <div className="results">
      {/* Summary dashboard */}
      <div className="section">
        <div className="section-head">
          <h2>Summary Dashboard</h2>
          <span className="hint">
            {result.pagesAnalyzed} page(s) analyzed
            {result.pagesUnreachable > 0 &&
              ` · ${result.pagesUnreachable} unreachable`}
          </span>
        </div>
        <div className="cards">
          <div className="card">
            <div className="label">Performance score</div>
            <div className="gauge" style={{ marginTop: 8 }}>
              <ScoreRing value={s.currentScoreModeled} />
              <div className="arrow">
                → projected{" "}
                <b>{s.projectedScoreModeled}</b>
                <br />
                <span style={{ color: "var(--green)" }}>
                  +{s.scoreImprovement} pts
                </span>
              </div>
            </div>
            <div className="sub">
              <span className="tag modeled">modeled</span> 0–100 scale
            </div>
          </div>

          <div className="card">
            <div className="label">Est. load-time improvement</div>
            <div className="value" style={{ color: "var(--green)" }}>
              ~{s.estimatedLoadTimeImprovementSec.toFixed(2)}s
            </div>
            <div className="sub">
              <span className="tag modeled">modeled</span> optimistic upper bound
            </div>
          </div>

          <div className="card">
            <div className="label">Total issues found</div>
            <div className="value">{s.totalIssues}</div>
            <div className="sub">
              {s.highSeverity} high · {s.mediumSeverity} medium · {s.lowSeverity}{" "}
              low
            </div>
          </div>

          <div className="card">
            <div className="label">Target</div>
            <div
              className="value"
              style={{ fontSize: 18, wordBreak: "break-all", marginTop: 10 }}
            >
              {hostOf(result.normalizedUrl)}
            </div>
            <div className="sub">{result.normalizedUrl}</div>
          </div>
        </div>
      </div>

      {/* Optimization report */}
      {result.report.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2>Optimization Report</h2>
            <span className="hint">ranked by severity &amp; modeled impact</span>
          </div>
          {result.report.map((item) => (
            <ReportCard key={item.type} item={item} />
          ))}
        </div>
      )}

      {/* Issues table */}
      {reachable.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2>Detected Bottlenecks</h2>
            <span className="hint">per-page breakdown</span>
          </div>
          <IssuesTable pages={reachable} />
        </div>
      )}

      {/* Per-page metrics */}
      <div className="section">
        <div className="section-head">
          <h2>Per-Page Metrics</h2>
          <span className="hint">click a page to expand</span>
        </div>
        {result.pages.map((p) => (
          <PageBlock key={p.url} page={p} />
        ))}
      </div>

      {/* Code fixes */}
      {result.codeFixes.length > 0 && (
        <div className="section">
          <div className="section-head">
            <h2>Code Fix Suggestions</h2>
            <span className="hint">before / after</span>
          </div>
          {result.codeFixes.map((f) => (
            <FixCard key={f.title} fix={f} />
          ))}
        </div>
      )}

      {/* Notes / disclaimers */}
      <div className="notes">
        <h4>Methodology &amp; disclaimers</h4>
        <ul>
          {result.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ScoreRing({ value }: { value: number }) {
  const color =
    value >= 90 ? "var(--green)" : value >= 50 ? "var(--orange)" : "var(--red)";
  return (
    <div
      className="ring"
      style={
        {
          "--val": value,
          "--col": color,
        } as React.CSSProperties
      }
    >
      <div className="inner" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function ReportCard({ item }: { item: ReportItem }) {
  return (
    <div className={`report-item ${item.severity}`}>
      <div className="ri-head">
        <h3>{item.type}</h3>
        <span className={`tag ${item.severity}`}>{item.severity}</span>
        <span className="tag cat">{item.category}</span>
        {item.totalTimeSavedMs > 0 && (
          <span className="saved">~{Math.round(item.totalTimeSavedMs)}ms saved</span>
        )}
      </div>
      <p>{item.explanation}</p>
    </div>
  );
}

function IssuesTable({ pages }: { pages: PageReport[] }) {
  const rows: Issue[] = pages.flatMap((p) => p.issues);
  if (rows.length === 0) {
    return (
      <div className="table-wrap" style={{ padding: 20, color: "var(--text-muted)" }}>
        No bottlenecks detected on the analyzed pages. 🎉
      </div>
    );
  }
  // Stable ordering: severity, then time saved desc.
  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  const sorted = [...rows].sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      b.estimatedTimeSavedMs - a.estimatedTimeSavedMs
  );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Page URL</th>
            <th>Issue Type</th>
            <th>Problem</th>
            <th>Suggested Fix</th>
            <th>Time Saved</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td className="url-cell">{pathOf(r.pageUrl)}</td>
              <td>
                <span className={`tag ${r.severity}`}>{r.severity}</span>
                <div style={{ marginTop: 6, fontWeight: 600 }}>{r.type}</div>
                <div style={{ marginTop: 2 }}>
                  <span className="tag cat">{r.category}</span>
                </div>
              </td>
              <td className="muted">{r.problem}</td>
              <td className="muted">{r.fix}</td>
              <td>
                <span className="saved">
                  {r.estimatedTimeSavedMs > 0
                    ? `~${r.estimatedTimeSavedMs}ms`
                    : "—"}
                </span>
                {r.modeled && (
                  <div style={{ marginTop: 4 }}>
                    <span className="tag modeled">modeled</span>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PageBlock({ page }: { page: PageReport }) {
  const m = page.metrics;
  return (
    <details className="page-block">
      <summary>
        <div className="pmeta">
          <span className={`tag ${page.reachable ? "low" : "high"}`}>
            {page.reachable ? `HTTP ${page.status}` : "unreachable"}
          </span>
          <span className="purl">{page.url}</span>
        </div>
        <div className="pstats">
          {page.reachable ? (
            <>
              <span>{page.issues.length} issues</span>
              <span>{m.domNodes} DOM nodes</span>
              <span>~{m.totalRequests} requests</span>
            </>
          ) : (
            <span style={{ color: "var(--red)" }}>{page.error}</span>
          )}
        </div>
      </summary>
      {page.reachable && (
        <div className="metrics-grid">
          <Metric label="HTML size" value={formatBytes(m.htmlBytes)} measured />
          <Metric label="TTFB" value={`${m.ttfbMs}ms`} measured />
          <Metric label="DOM nodes" value={String(m.domNodes)} measured />
          <Metric
            label="Modeled page weight"
            value={formatBytes(m.modeledTransferBytes)}
          />
          <Metric
            label="Scripts (blocking)"
            value={`${m.scripts} (${m.renderBlockingScripts})`}
            measured
          />
          <Metric
            label="Stylesheets (blocking)"
            value={`${m.stylesheets} (${m.renderBlockingStyles})`}
            measured
          />
          <Metric
            label="Images (no lazy)"
            value={`${m.images} (${m.imagesMissingLazy})`}
            measured
          />
          <Metric label="Requests (modeled)" value={String(m.totalRequests)} />
          <Metric label="Duplicates" value={String(m.duplicateRequests)} measured />
          <Metric
            label="Compression"
            value={m.compression ?? "none"}
            measured
          />
          <Metric label="CDN" value={m.usesCdn ? "yes" : "not detected"} measured />
          <Metric
            label="Cache-Control"
            value={truncate(m.cacheControl ?? "none", 22)}
            measured
          />
        </div>
      )}
    </details>
  );
}

function Metric({
  label,
  value,
  measured,
}: {
  label: string;
  value: string;
  measured?: boolean;
}) {
  return (
    <div className="metric">
      <div className="m-label">
        {label}{" "}
        {measured ? null : <span className="tag modeled">modeled</span>}
      </div>
      <div className="m-val">{value}</div>
    </div>
  );
}

function FixCard({ fix }: { fix: CodeFix }) {
  return (
    <div className="fix">
      <div className="fix-head">
        <h3>{fix.title}</h3>
        <span className="tag cat">{fix.category}</span>
        <span className="tag modeled">{fix.fileType}</span>
      </div>
      <div className="diff">
        <div className="before">
          <div className="d-label">Before</div>
          <pre>{fix.before}</pre>
        </div>
        <div className="after">
          <div className="d-label">After</div>
          <pre>{fix.after}</pre>
        </div>
      </div>
      <div className="fix-explain">{fix.explanation}</div>
    </div>
  );
}

/* ---------- small client-side helpers ---------- */

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? u.hostname : u.hostname + u.pathname;
  } catch {
    return url;
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
