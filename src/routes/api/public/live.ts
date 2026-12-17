import { createFileRoute } from "@tanstack/react-router";

import { createLivenessResponse } from "@/lib/infra/health.server";

export const Route = createFileRoute("/api/public/live")({
  server: {
    handlers: {
      GET: () => createLivenessResponse(),
    },
  },
});
