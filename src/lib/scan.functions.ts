import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Signed-in users can trigger an immediate scan outside the bot's working hours. */
export const runScanNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const { runScan } = await import("@/lib/run-scan.server");
    return await runScan(true);
  });
