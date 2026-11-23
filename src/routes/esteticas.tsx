import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/esteticas")({
  beforeLoad: () => {
    throw redirect({ to: "/sou-cliente", replace: true });
  },
});
