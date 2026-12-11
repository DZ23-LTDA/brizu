import { createFileRoute } from "@tanstack/react-router";

import { createReadinessResponse } from "@/lib/health.server";

export const Route = createFileRoute("/api/public/ready")({
  server: {
    handlers: {
      GET: () => createReadinessResponse(),
    },
  },
});
