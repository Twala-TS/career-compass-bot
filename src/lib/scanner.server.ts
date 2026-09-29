// Server-only: opportunity scanner used by the scheduled scan endpoint.

const OPPORTUNITY_PATTERNS: Array<{ category: string; re: RegExp }> = [
  { category: "learnership", re: /learnership|apprentice/i },
  { category: "internship", re: /internship|intern\b|in-service|work integrated/i },
  { category: "bursary", re: /bursary|bursaries|grant|scholarship/i },
  { category: "graduate", re: /graduate programme|graduate program|in training|trainee|yes programme|youth employment/i },
  { category: "job", re: /vacanc|job opportunit|we are hiring|career opportunit|position:/i },
];

const SCAN_TIMEOUT_MS = 12_000;
const MAX_LINKS_PER_SOURCE = 400;
const MAX_NEW_PER_SOURCE = 40;

export type FoundPosting = {
  title: string;
  url: string;
  category: string;
  snippet: string;
};

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classify(text: string): string | null {
  for (const { category, re } of OPPORTUNITY_PATTERNS) {
    if (re.test(text)) return category;
  }
  return null;
}

export async function scanSource(sourceUrl: string): Promise<FoundPosting[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
  try {
    const res = await fetch(sourceUrl, {
      signal: controller.signal,
      headers: {
        "user-agent":
          "Mozilla/5.0 (compatible; OpportunityWatchBot/1.0; +https://lovable.dev)",
        accept: "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();

    const seen = new Set<string>();
    const found: FoundPosting[] = [];
    const push = (title: string, url: string, category: string) => {
      if (seen.has(url) || found.length >= MAX_NEW_PER_SOURCE) return;
      seen.add(url);
      found.push({ title, url, category, snippet: title });
    };

    // 1) Table rows (SITA, MICT SETA etc. list vacancies in tables).
    const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].slice(0, 200);
    for (const row of rows) {
      const inner = row[1] ?? "";
      if (/<th\b/i.test(inner)) continue;
      const cells = [...inner.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
        .map((c) => stripTags(c[1] ?? ""))
        .filter(Boolean);
      if (cells.length < 2) continue;
      const rowText = cells.join(" · ");
      if (rowText.length < 10) continue;
      if (/cookie|gdpr|privacy/i.test(rowText)) continue;
      if (/expired|closed/i.test(rowText) && !/open/i.test(rowText)) continue;
      const titleCell =
        cells.find((c) => c.length >= 6 && /[a-z]/i.test(c) && !/^[\d\s:/.-]+$/.test(c) && !/^(open|download|ref)/i.test(c)) ??
        cells[0]!;
      const href = /href=["']([^"'#]+)["']/i.exec(inner)?.[1];
      let url: string;
      try {
        url = href
          ? new URL(href, sourceUrl).toString()
          : `${sourceUrl}#${encodeURIComponent(titleCell.slice(0, 80))}`;
      } catch {
        continue;
      }
      push(rowText.slice(0, 220), url, classify(rowText) ?? "job");
    }

    // 2) Links whose text or target looks like an opportunity.
    const anchors = [
      ...html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi),
    ].slice(0, MAX_LINKS_PER_SOURCE);

    for (const match of anchors) {
      const rawHref = match[1] ?? "";
      const title = stripTags(match[2] ?? "");
      if (title.length < 10 || title.length > 220) continue;

      if (/expired|guide|browse|view all|cookie/i.test(title)) continue;
      const looksLikeListing = /listingid=|\/vacanc|\/job\/|\/jobs\/|\/position/i.test(rawHref);
      const wordCount = title.split(/\s+/).length;
      if (!looksLikeListing && wordCount < 4) continue;
      const category = classify(title) ?? (looksLikeListing ? "job" : null);
      if (!category) continue;

      let absolute: string;
      try {
        absolute = new URL(rawHref, sourceUrl).toString();
      } catch {
        continue;
      }
      if (!/^https?:/i.test(absolute)) continue;
      push(title, absolute, category);
    }

    return found;

  } finally {
    clearTimeout(timer);
  }
}

/** Terms from a user's course + keywords that appear in a posting. */
export function matchTerms(
  posting: { title: string; snippet: string; category: string },
  terms: string[],
): string[] {
  const haystack = `${posting.title} ${posting.snippet} ${posting.category}`.toLowerCase();
  const hits = new Set<string>();
  for (const raw of terms) {
    const term = raw.trim().toLowerCase();
    if (term.length < 3) continue;
    if (haystack.includes(term)) hits.add(raw.trim());
  }
  return [...hits];
}

/** Working hours: 08:00-12:00 and 13:00-16:00 South African time (UTC+2). */
export function isWithinWorkingHours(now = new Date()): boolean {
  const sastHour = (now.getUTCHours() + 2) % 24;
  return (sastHour >= 8 && sastHour < 12) || (sastHour >= 13 && sastHour < 16);
}
