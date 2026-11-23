import { createFileRoute } from "@tanstack/react-router";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  createSupabaseSofiaDispatchOutboxStore,
  processSofiaDispatchOutbox,
} from "@/lib/sofia-dispatch-outbox.server";
import { timingSafeEqualStr } from "@/lib/quest/secrets.server";

export const Route = createFileRoute("/api/public/hooks/sofia-outbox")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env["CRON_SECRET"]?.trim();
        const provided = request.headers.get("x-cron-secret")?.trim() ?? "";
        if (!expected || !provided || !timingSafeEqualStr(provided, expected)) {
          return new Response("Unauthorized", { status: 401 });
        }

        try {
          const stats = await processSofiaDispatchOutbox(
            createSupabaseSofiaDispatchOutboxStore(supabaseAdmin),
          );
          return Response.json({ ok: true, ...stats });
        } catch {
          return Response.json({ ok: false, error: "outbox_processing_failed" }, { status: 500 });
        }
      },
    },
  },
});
