import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  createSupabaseSofiaDispatchOutboxStore,
  processSofiaDispatchOutbox,
} from "@/lib/sofia/sofia-dispatch-outbox.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/sofia-outbox")({
  server: {
    handlers: {
      POST: vigiada("brizu-fila-da-sofia", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET"), {
            aparar: true,
          }) !== "ok"
        ) {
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
      }),
    },
  },
});
