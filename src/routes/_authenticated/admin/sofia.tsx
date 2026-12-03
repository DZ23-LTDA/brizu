import { createFileRoute, Navigate, Outlet, useRouterState } from "@tanstack/react-router";

/**
 * Compatibility route for old bookmarks and admin links.
 * The canonical Sofia inbox remains /admin/atendimento.
 */
export const Route = createFileRoute("/_authenticated/admin/sofia")({
  component: SofiaCompatibilityRoute,
});

function SofiaCompatibilityRoute() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  if (pathname === "/admin/sofia") {
    return <Navigate to="/admin/atendimento" replace />;
  }

  return <Outlet />;
}
