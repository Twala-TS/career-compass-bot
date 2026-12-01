// Server-only: scans enabled sources, then recalculates every user's matches
// against the current course qualification. Keywords are secondary signals only.

const LOCK_MINUTES = 5;
const MAX_POSTINGS_TO_RECHECK = 5_000;

export async function runScan(force: boolean) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { scanSource, evaluateCourseMatch, isWithinWorkingHours } = await import(
    "@/lib/scanner.server"
  );

  const now = new Date();
  if (!force && !isWithinWorkingHours(now)) {
    return { skipped: "outside-working-hours" as const };
  }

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
    const [{ data: sources, error: sourcesError }, { data: profiles, error: profilesError }] =
      await Promise.all([
        supabaseAdmin.from("sources").select("id, name, url").eq("enabled", true).limit(25),
        supabaseAdmin.from("profiles").select("id, course, keywords").limit(500),
      ]);

    if (sourcesError) throw sourcesError;
    if (profilesError) throw profilesError;

    // Rescan every enabled source. Upsert also refreshes the saved description/context
    // for postings already known to the database.
    for (const source of sources ?? []) {
      sourcesScanned += 1;
      try {
        const found = await scanSource(source.url);
        for (const posting of found) {
          const { data: existing } = await supabaseAdmin
            .from("postings")
            .select("id")
            .eq("url", posting.url)
            .maybeSingle();

          const { data: saved, error } = await supabaseAdmin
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
              { onConflict: "url" },
            )
            .select("id")
            .single();

          if (error) throw error;
          if (!existing) newPostings += 1;
          if (!saved) continue;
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

    // Re-evaluate existing as well as newly discovered postings. This removes
    // old false-positive matches after a user changes their course or keywords.
    const { data: postings, error: postingsError } = await supabaseAdmin
      .from("postings")
      .select("id, title, snippet, category")
      .order("found_at", { ascending: false })
      .limit(MAX_POSTINGS_TO_RECHECK);
    if (postingsError) throw postingsError;

    for (const profile of profiles ?? []) {
      const { data: currentMatches, error: currentError } = await supabaseAdmin
        .from("matches")
        .select("id, posting_id")
        .eq("user_id", profile.id);
      if (currentError) throw currentError;

      const currentByPosting = new Map(
        (currentMatches ?? []).map((match) => [match.posting_id, match.id]),
      );
      const validPostingIds = new Set<string>();

      for (const posting of postings ?? []) {
        const decision = evaluateCourseMatch(
          {
            title: posting.title,
            snippet: posting.snippet ?? "",
            category: posting.category,
          },
          profile.course,
          profile.keywords ?? [],
        );

        if (!decision.courseMatched) continue;
        validPostingIds.add(posting.id);
        if (!currentByPosting.has(posting.id)) newMatches += 1;

        const { error } = await supabaseAdmin.from("matches").upsert(
          {
            user_id: profile.id,
            posting_id: posting.id,
            matched_terms: decision.matchedTerms,
          },
          { onConflict: "user_id,posting_id" },
        );
        if (error) errors.push(`Match update failed for profile ${profile.id}: ${error.message}`);
      }

      const checkedPostingIds = new Set((postings ?? []).map((posting) => posting.id));
      const staleIds = [...currentByPosting.entries()]
        .filter(([postingId]) => checkedPostingIds.has(postingId) && !validPostingIds.has(postingId))
        .map(([, matchId]) => matchId);

      if (staleIds.length) {
        const { error } = await supabaseAdmin
          .from("matches")
          .delete()
          .eq("user_id", profile.id)
          .in("id", staleIds);
        if (error) errors.push(`Profile ${profile.id}: unable to remove stale matches: ${error.message}`);
      }
    }

    return {
      sourcesScanned,
      newPostings,
      newMatches,
      errors,
    };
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
