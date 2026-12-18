/**
 * DEPRECATED endpoint.
 *
 * Replaced by the authenticated server function `getGoogleAuthUrl` in
 * `src/lib/google/google-calendar.functions.ts`. The previous public GET allowed any
 * unauthenticated caller to initiate an OAuth flow under an arbitrary
 * `professional_id`, enabling token hijacking once the attacker completed
 * consent with their own Google account.
 *
 * Returns 410 Gone so any cached client redirect surfaces an explicit
 * deprecation rather than silently re-enabling the vulnerability.
 */
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/google-calendar/start")({
  server: {
    handlers: {
      GET: () =>
        new Response("Endpoint removido. Use o botão Conectar no app.", {
          status: 410,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    },
  },
});
