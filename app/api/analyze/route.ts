import { NextRequest, NextResponse } from "next/server";
import { analyzeSite, normalizeUrl } from "@/lib/analyzer";

// Needs the Node runtime for full fetch + cheerio (not edge).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body must be valid JSON: { url }" },
      { status: 400 }
    );
  }

  const url = (body as { url?: unknown })?.url;
  if (typeof url !== "string" || !url.trim()) {
    return NextResponse.json(
      { ok: false, error: "A 'url' string is required." },
      { status: 400 }
    );
  }

  if (!normalizeUrl(url)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "That doesn't look like a valid public URL. Try something like https://example.com",
      },
      { status: 400 }
    );
  }

  try {
    const result = await analyzeSite(url);
    return NextResponse.json({ ok: true, result });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Analysis failed unexpectedly.";
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}

export async function GET() {
  return NextResponse.json(
    { ok: false, error: "Use POST with a JSON body: { url }" },
    { status: 405 }
  );
}
