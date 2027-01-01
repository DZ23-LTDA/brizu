import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/horario")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { responderPeloLink } = await import("@/lib/link-do-horario-rota.server");
        return responderPeloLink(request);
      },
    },
  },
});
