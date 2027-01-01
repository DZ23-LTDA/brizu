import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/privacidade")({
  beforeLoad: () => {
    // endereço antigo: 301 (permanente) passa a relevância de busca para /politica
    throw redirect({ to: "/politica", statusCode: 301 });
  },
});
