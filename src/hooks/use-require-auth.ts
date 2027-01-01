import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { faltaSegundoFator } from "@/lib/conta/segundo-fator-na-entrada";

/**
 * Hook to ensure a user is authenticated.
 * Used at the component level within protected layouts.
 */
export function useRequireAuth() {
  const { user, session, loading } = useAuth();
  const token = session?.access_token;
  const contaId = user?.id;
  // a conta cuja entrada já foi conferida; a que deve o segundo fator nunca chega aqui: o cliente leva à tela do código
  const [conferida, setConferida] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && !user) {
      const currentPath = window.location.pathname + window.location.search;
      navigate({
        to: "/login",
        search: { redirect: currentPath },
      });
    }
  }, [user, loading, navigate]);

  useEffect(() => {
    if (!token || !contaId) return;
    let vivo = true;
    void faltaSegundoFator(supabase, token).then((falta) => {
      if (vivo && !falta) setConferida(contaId);
    });
    return () => {
      vivo = false;
    };
  }, [token, contaId]);

  return { user, loading: loading || (!!contaId && conferida !== contaId) };
}
