import { createFileRoute } from "@tanstack/react-router";

import { PaginaDoHorario } from "@/components/horario/pagina-do-horario";

export const Route = createFileRoute("/horario")({
  head: () => ({
    meta: [
      { title: "Seu horário — Brizu" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: PaginaDoHorario,
});
