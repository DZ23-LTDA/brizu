import { createFileRoute } from "@tanstack/react-router";

import { createReadinessResponse } from "@/lib/infra/health.server";

export const Route = createFileRoute("/api/public/ready")({
  server: {
    handlers: {
      GET: () => createReadinessResponse(),
    },
  },
});
