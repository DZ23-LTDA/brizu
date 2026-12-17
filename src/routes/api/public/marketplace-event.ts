import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/marketplace-event")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { recordMarketplaceEvent } = await import("@/lib/infra/marketplace-analytics.server");
        await recordMarketplaceEvent(request);
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      },
    },
  },
});
