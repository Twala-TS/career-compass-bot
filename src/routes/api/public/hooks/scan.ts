import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export const Route = createFileRoute("/api/public/hooks/scan")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Accept the platform cron secret, or the scheduler token stored in the database.
        const platformDenied = await authenticateCronRequest(request);
        if (platformDenied) {
          const token = /^Bearer ([a-f0-9]{64})$/i.exec(
            request.headers.get("authorization") ?? "",
          )?.[1];
          if (!token) return new Response("Unauthorized", { status: 401 });
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data } = await supabaseAdmin
            .from("scan_tokens")
            .select("token")
            .eq("id", 1)
            .maybeSingle();
          if (!data || data.token !== token) {
            return new Response("Unauthorized", { status: 401 });
          }
        }

        let force = false;
        try {
          const body = (await request.json()) as { force?: boolean };
          force = body?.force === true;
        } catch {
          force = false;
        }

        try {
          const { runScan } = await import("@/lib/run-scan.server");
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
