import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/passo-do-site")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { registrarPassoDoSite } = await import("@/lib/medicao/passos-do-site.server");
        await registrarPassoDoSite(request);
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      },
    },
  },
});
