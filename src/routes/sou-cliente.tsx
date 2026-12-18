import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/sou-cliente")({
  component: () => <Outlet />,
});
