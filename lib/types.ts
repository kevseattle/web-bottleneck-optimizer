// Shared types for the Web Bottleneck Optimizer analysis engine.

export type Severity = "high" | "medium" | "low";

export type IssueCategory = "Performance" | "Frontend Efficiency" | "Network";

export type FileType = "HTML" | "CSS" | "JS";

/** A single detected bottleneck for one page. */
export interface Issue {
  id: string;
  pageUrl: string;
  category: IssueCategory;
  /** Short issue type, e.g. "Render-blocking JavaScript". */
  type: string;
  problem: string;
  fix: string;
  /** Modeled time saved in milliseconds (see MODEL assumptions). */
  estimatedTimeSavedMs: number;
  severity: Severity;
  /** True when the value is inferred/modeled rather than directly measured. */
  modeled: boolean;
}

/** Directly measured + modeled signals for one page. */
export interface PageMetrics {
  /** Real measured size of the HTML document in bytes. */
  htmlBytes: number;
  /** Measured count of DOM elements parsed from the HTML. */
  domNodes: number;
  scripts: number;
  renderBlockingScripts: number;
  inlineScripts: number;
  stylesheets: number;
  renderBlockingStyles: number;
  inlineStyleBlocks: number;
  images: number;
  imagesMissingDimensions: number;
  imagesMissingLazy: number;
  /** Modeled count of resource requests the page makes. */
  totalRequests: number;
  duplicateRequests: number;
  /** Measured Content-Encoding header (gzip/br) or null. */
  compression: string | null;
  /** Measured Cache-Control header or null. */
  cacheControl: string | null;
  /** True if any asset host or the server matches a known CDN. */
  usesCdn: boolean;
  /** Modeled estimate of total transferred bytes for the whole page. */
  modeledTransferBytes: number;
  /** Measured Time To First Byte for the document fetch, in ms. */
  ttfbMs: number;
}

export interface PageReport {
  url: string;
  status: number | null;
  reachable: boolean;
  error?: string;
  metrics: PageMetrics;
  issues: Issue[];
}

export interface CodeFix {
  title: string;
  category: IssueCategory;
  fileType: FileType;
  before: string;
  after: string;
  explanation: string;
}

/** A site-wide, ranked, human-readable summary of one issue type. */
export interface ReportItem {
  type: string;
  category: IssueCategory;
  severity: Severity;
  affectedPages: number;
  totalTimeSavedMs: number;
  explanation: string;
}

export interface Summary {
  totalIssues: number;
  highSeverity: number;
  mediumSeverity: number;
  lowSeverity: number;
  /** Modeled total load-time improvement across the site, in seconds. */
  estimatedLoadTimeImprovementSec: number;
  /** Modeled current performance score (0-100). */
  currentScoreModeled: number;
  /** Modeled projected performance score after fixes (0-100). */
  projectedScoreModeled: number;
  /** projected - current. */
  scoreImprovement: number;
}

export interface AnalysisResult {
  inputUrl: string;
  normalizedUrl: string;
  generatedAt: string;
  pagesAnalyzed: number;
  pagesUnreachable: number;
  summary: Summary;
  pages: PageReport[];
  report: ReportItem[];
  codeFixes: CodeFix[];
  /** Assumptions + disclaimers (e.g. which values are modeled). */
  notes: string[];
}

export interface AnalysisError {
  ok: false;
  error: string;
}
