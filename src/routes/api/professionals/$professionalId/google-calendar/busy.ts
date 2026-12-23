/**
 * Contrato GOOGLE_CALENDAR:
 *   GET /api/professionals/:professionalId/google-calendar/busy?from=&to=
 * PRIVACIDADE (§5): retorna apenas start/end — nunca título, descrição,
 * local ou participantes.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  apiError,
  apiOk,
  assertPodeConectarGoogleDoProfissional,
  badRequest,
  requireApiAuth,
  withApiError,
} from "@/lib/conta/auth-api.server";

const MAX_WINDOW_MS = 62 * 24 * 60 * 60 * 1000; // ~2 meses

export const Route = createFileRoute("/api/professionals/$professionalId/google-calendar/busy")({
  server: {
    handlers: {
      GET: withApiError(async ({ request, params }) => {
        const ctx = await requireApiAuth(request);
        await assertPodeConectarGoogleDoProfissional(ctx, params.professionalId);

        const url = new URL(request.url);
        const parsed = z
          .object({ from: z.string().datetime(), to: z.string().datetime() })
          .safeParse({ from: url.searchParams.get("from"), to: url.searchParams.get("to") });
        if (!parsed.success) throw badRequest("from_to_required");
        const fromMs = new Date(parsed.data.from).getTime();
        const toMs = new Date(parsed.data.to).getTime();
        if (toMs <= fromMs || toMs - fromMs > MAX_WINDOW_MS) throw badRequest("invalid_window");

        const { fetchGoogleBusy } = await import("@/lib/quest/google-calendar-api.server");
        try {
          return apiOk(
            await fetchGoogleBusy(params.professionalId, parsed.data.from, parsed.data.to),
          );
        } catch (e) {
          const msg = e instanceof Error ? e.message : "ERROR";
          if (msg === "TOKEN_EXPIRED") return apiError(409, "TOKEN_EXPIRED");
          return apiError(500, "ERROR");
        }
      }),
    },
  },
});
