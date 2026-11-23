import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/hooks/use-auth";

/**
 * Hook to ensure a user is authenticated.
 * Used at the component level within protected layouts.
 */
export function useRequireAuth() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && !user) {
      console.log("[useRequireAuth] Redirecting to login");
      const currentPath = window.location.pathname + window.location.search;
      navigate({
        to: "/login",
        search: { redirect: currentPath },
      });
    }
  }, [user, loading, navigate]);

  return { user, loading };
}
