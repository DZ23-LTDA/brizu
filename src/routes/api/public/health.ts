import { createFileRoute } from "@tanstack/react-router";

import { createReadinessResponse } from "@/lib/infra/health.server";

export const Route = createFileRoute("/api/public/health")({
  server: {
    handlers: {
      GET: () => createReadinessResponse(),
    },
  },
});
