import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/saloes")({
  beforeLoad: () => {
    throw redirect({ to: "/sou-cliente" });
  },
});
