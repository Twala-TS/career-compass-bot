import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

const LOCK_MINUTES = 5;

async function runScan(force: boolean) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { scanSource, matchTerms, isWithinWorkingHours } = await import(
    "@/lib/scanner.server"
  );

  const now = new Date();

  if (!force && !isWithinWorkingHours(now)) {
    return { skipped: "outside-working-hours" as const };
  }

  // Single-flight lock: only one run at a time.
  const { data: locked } = await supabaseAdmin
    .from("scan_state")
    .update({
      lock_until: new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString(),
      last_run_at: now.toISOString(),
      status: "running",
      last_error: null,
    })
    .eq("id", 1)
    .or(`lock_until.is.null,lock_until.lt.${now.toISOString()}`)
    .select("id")
    .maybeSingle();

  if (!locked) return { skipped: "already-running" as const };

  let sourcesScanned = 0;
  let newPostings = 0;
  let newMatches = 0;
  const errors: string[] = [];

  try {
    const { data: sources } = await supabaseAdmin
      .from("sources")
      .select("id, name, url")
      .eq("enabled", true)
      .limit(25);

    const { data: profiles } = await supabaseAdmin
      .from("profiles")
      .select("id, course, keywords")
      .limit(500);

    for (const source of sources ?? []) {
      sourcesScanned += 1;
      try {
        const found = await scanSource(source.url);

        for (const posting of found) {
          const { data: inserted } = await supabaseAdmin
            .from("postings")
            .upsert(
              {
                source_id: source.id,
                source_name: source.name,
                title: posting.title,
                url: posting.url,
                snippet: posting.snippet,
                category: posting.category,
              },
              { onConflict: "url", ignoreDuplicates: true },
            )
            .select("id, title, snippet, category")
            .maybeSingle();

          if (!inserted) continue; // already known
          newPostings += 1;

          for (const profile of profiles ?? []) {
            const terms = [
              ...(profile.course ? [profile.course] : []),
              ...(profile.keywords ?? []),
            ];
            if (terms.length === 0) continue;
            const hits = matchTerms(
              {
                title: inserted.title,
                snippet: inserted.snippet ?? "",
                category: inserted.category,
              },
              terms,
            );
            if (hits.length === 0) continue;

            const { error } = await supabaseAdmin.from("matches").upsert(
              {
                user_id: profile.id,
                posting_id: inserted.id,
                matched_terms: hits,
              },
              { onConflict: "user_id,posting_id", ignoreDuplicates: true },
            );
            if (!error) newMatches += 1;
          }
        }

        await supabaseAdmin
          .from("sources")
          .update({ last_checked_at: new Date().toISOString(), last_status: "ok" })
          .eq("id", source.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${source.name}: ${message}`);
        await supabaseAdmin
          .from("sources")
          .update({
            last_checked_at: new Date().toISOString(),
            last_status: `error: ${message}`.slice(0, 200),
          })
          .eq("id", source.id);
      }
    }

    return { sourcesScanned, newPostings, newMatches, errors };
  } finally {
    await supabaseAdmin
      .from("scan_state")
      .update({
        lock_until: null,
        status: "idle",
        last_finished_at: new Date().toISOString(),
        sources_scanned: sourcesScanned,
        postings_found: newPostings,
        last_error: errors.length ? errors.join(" | ").slice(0, 500) : null,
      })
      .eq("id", 1);
  }
}

export const Route = createFileRoute("/api/public/hooks/scan")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const unauthorized = await authenticateCronRequest(request);
        if (unauthorized) return unauthorized;

        let force = false;
        try {
          const body = (await request.json()) as { force?: boolean };
          force = body?.force === true;
        } catch {
          force = false;
        }

        try {
          const result = await runScan(force);
          return Response.json({ ok: true, ...result });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("scan failed", message);
          return Response.json({ ok: false, error: message }, { status: 500 });
        }
      },
    },
  },
});
