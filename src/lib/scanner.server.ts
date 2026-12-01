// Server-only: opportunity scanner and strict course qualification matcher.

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
const MAX_CONTEXT_CHARS = 1_200;

export type FoundPosting = {
  title: string;
  url: string;
  category: string;
  snippet: string;
};

function stripTags(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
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

function lastOpeningTag(html: string, tag: string, before: number): number {
  const expression = new RegExp(`<${tag}\\\\b`, "gi");
  let start = -1;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(html)) && match.index < before) {
    start = match.index;
  }
  return start;
}

function anchorContext(html: string, match: RegExpMatchArray): string {
  const anchorStart = match.index ?? 0;
  const candidates = [
    { tag: "li", start: lastOpeningTag(html, "li", anchorStart) },
    { tag: "tr", start: lastOpeningTag(html, "tr", anchorStart) },
    { tag: "article", start: lastOpeningTag(html, "article", anchorStart) },
  ].filter((candidate) => candidate.start >= 0);
  const nearest = candidates.sort((a, b) => b.start - a.start)[0];
  if (!nearest) return stripTags(match[2] ?? "");
  const close = html.toLowerCase().indexOf(`</${nearest.tag}>`, anchorStart + match[0].length);
  if (close < 0 || close - nearest.start > 2_500) return stripTags(match[2] ?? "");
  return stripTags(html.slice(nearest.start, close + nearest.tag.length + 3));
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
    const push = (title: string, url: string, category: string, snippet = title) => {
      if (seen.has(url) || found.length >= MAX_NEW_PER_SOURCE) return;
      seen.add(url);
      found.push({
        title: stripTags(title).slice(0, 220),
        url,
        category,
        snippet: stripTags(snippet).slice(0, MAX_CONTEXT_CHARS),
      });
    };

    // Table rows often contain both the vacancy title and its qualification requirements.
    const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].slice(0, 200);
    for (const row of rows) {
      const inner = row[1] ?? "";
      if (/<th\b/i.test(inner)) continue;
      const cells = [...inner.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
        .map((c) => stripTags(c[1] ?? ""))
        .filter(Boolean);
      if (cells.length < 2) continue;
      const rowText = cells.join(" · ");
      if (rowText.length < 10 || /cookie|gdpr|privacy/i.test(rowText)) continue;
      if (/expired|closed/i.test(rowText) && !/open/i.test(rowText)) continue;
      const titleCell =
        cells.find((c) => c.length >= 6 && /[a-z]/i.test(c) && !/^[\d\s:/.-]+$/.test(c) && !/^(open|download|ref)/i.test(c)) ??
        cells[0]!;
      const href = /href=["']([^"'#]+)["']/i.exec(inner)?.[1];
      try {
        const url = href
          ? new URL(href, sourceUrl).toString()
          : `${sourceUrl}#${encodeURIComponent(titleCell.slice(0, 80))}`;
        push(titleCell, url, classify(rowText) ?? "job", rowText);
      } catch {
        // Ignore malformed links.
      }
    }

    // Capture nearby page text around each opportunity link so eligibility details
    // outside the anchor can participate in the course check.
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

      try {
        const absolute = new URL(rawHref, sourceUrl).toString();
        if (!/^https?:/i.test(absolute)) continue;
        push(title, absolute, category, anchorContext(html, match));
      } catch {
        // Ignore malformed links.
      }
    }

    return found;
  } finally {
    clearTimeout(timer);
  }
}

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function containsPhrase(haystack: string, phrase: string): boolean {
  return ` ${haystack} `.includes(` ${phrase} `);
}

// Related qualification names are deliberately explicit. This avoids matching
// broad words such as "technology", "data", "support" or "development" alone.
const COURSE_GROUPS: Array<{ names: string[]; id: string }> = [
  {
    id: "information-technology",
    names: [
      "information technology",
      "information technology diploma",
      "information technology degree",
      "information systems",
      "information systems technology",
      "computer science",
      "computer sciences",
      "computer systems",
      "computer studies",
      "ict",
      "it",
      "software development",
      "software engineering",
      "systems development",
      "systems analysis",
      "network engineering",
      "computer networking",
      "cyber security",
      "cybersecurity",
      "application development",
    ],
  },
  {
    id: "accounting-finance",
    names: ["accounting", "financial management", "finance", "auditing", "bookkeeping"],
  },
  {
    id: "business-management",
    names: ["business management", "business administration", "management studies"],
  },
  {
    id: "human-resources",
    names: ["human resources", "human resource management", "hr management"],
  },
  {
    id: "marketing",
    names: ["marketing", "digital marketing", "marketing management"],
  },
  {
    id: "civil-engineering",
    names: ["civil engineering", "civil technology"],
  },
  {
    id: "electrical-engineering",
    names: ["electrical engineering", "electrical technology"],
  },
  {
    id: "mechanical-engineering",
    names: ["mechanical engineering", "mechanical technology"],
  },
];

function courseTerms(course: string): { id: string; terms: string[] } {
  const normalized = normalize(course);
  const group = COURSE_GROUPS.find(({ names }) =>
    names.some((name) => containsPhrase(normalized, normalize(name))),
  );
  if (group) return { id: group.id, terms: group.names.map(normalize) };
  return { id: normalized, terms: normalized.length >= 4 ? [normalized] : [] };
}

export type MatchDecision = {
  matchedTerms: string[];
  courseMatched: boolean;
  reason: string;
};

/**
 * Strict matching: a posting must mention the user's course or an explicit
 * related qualification name before any extra keyword can count.
 */
export function evaluateCourseMatch(
  posting: { title: string; snippet: string; category: string },
  course: string | null | undefined,
  keywords: string[] = [],
): MatchDecision {
  const normalizedCourse = normalize(course ?? "");
  if (!normalizedCourse) {
    return { matchedTerms: [], courseMatched: false, reason: "Add your course or qualification first." };
  }

  const haystack = normalize(`${posting.title} ${posting.snippet} ${posting.category}`);
  const { terms } = courseTerms(course ?? "");
  const courseHits = terms.filter((term) => containsPhrase(haystack, term));

  if (courseHits.length === 0) {
    return {
      matchedTerms: [],
      courseMatched: false,
      reason: `The posting does not mention ${course} or a recognised related qualification.`,
    };
  }

  const keywordHits = keywords
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length >= 3 && containsPhrase(haystack, normalize(keyword)));

  const matchedTerms = [
    course ?? "",
    ...keywordHits,
  ].filter(Boolean);

  return {
    matchedTerms: [...new Set(matchedTerms)],
    courseMatched: true,
    reason: keywordHits.length
      ? `Course relevance confirmed; also matched: ${keywordHits.join(", ")}.`
      : "Course or related qualification is explicitly mentioned in the posting.",
  };
}

/** Backwards-compatible helper; course is always the required first term. */
export function matchTerms(
  posting: { title: string; snippet: string; category: string },
  course: string,
  keywords: string[] = [],
): string[] {
  return evaluateCourseMatch(posting, course, keywords).matchedTerms;
}

/** Working hours: 08:00-12:00 and 13:00-16:00 South African time (UTC+2). */
export function isWithinWorkingHours(now = new Date()): boolean {
  const sastHour = (now.getUTCHours() + 2) % 24;
  return (sastHour >= 8 && sastHour < 12) || (sastHour >= 13 && sastHour < 16);
}
