import { useCallback, useEffect, useState } from "react";
import { useAuth } from "./use-auth";
import { getMyRoles } from "@/lib/plataforma/rbac.functions";

export type AppRole =
  | "super_admin"
  | "owner"
  | "admin"
  | "manager"
  | "reception"
  | "professional"
  | "customer"
  | "user";

const PRIORITY: Record<AppRole, number> = {
  super_admin: 1,
  owner: 2,
  admin: 3,
  manager: 4,
  reception: 5,
  professional: 6,
  customer: 7,
  user: 8,
};

export function rolePath(role: AppRole | null | undefined): string {
  switch (role) {
    case "super_admin":
      return "/platform";
    case "owner":
    case "admin":
    case "manager":
    case "reception":
      return "/admin";
    case "professional":
      return "/professional";
    case "customer":
    case "user":
    default:
      return "/app";
  }
}

export function useRoles() {
  const { user, loading: authLoading } = useAuth();
  const [roles, setRoles] = useState<AppRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setRoles([]);
      setError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    getMyRoles()
      .then(({ roles: effectiveRoles }) => {
        if (!active) return;
        setRoles(effectiveRoles as AppRole[]);
        setError(null);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause : new Error("Falha ao verificar permissões."));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, authLoading, attempt]);

  const primary =
    roles.length === 0
      ? null
      : [...roles].sort((a, b) => (PRIORITY[a] ?? 99) - (PRIORITY[b] ?? 99))[0];

  return {
    roles,
    primary,
    loading: authLoading || loading,
    error,
    retry,
    has: (r: AppRole) => roles.includes(r),
  };
}
