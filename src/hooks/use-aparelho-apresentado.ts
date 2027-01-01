import { useEffect, useState } from "react";

import { supabase } from "@/integrations/supabase/client";
import { reconhecerAparelho } from "@/lib/conta/reconhecer-aparelho";

const PRAZO_MS = 3000;

/**
 * Espera o banco saber que aparelho é este antes de a primeira tela ler (20261124003479). Sem isso, quem entra de novo no próprio
 * aparelho veria a agenda vazia até recarregar. Só a primeira página de cada entrada espera, e no máximo 3 segundos.
 */
export function useAparelhoApresentado(userId: string | undefined): boolean {
  const [pronto, setPronto] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    let ativo = true;
    const liberar = () => {
      if (ativo) setPronto(userId);
    };
    const prazo = setTimeout(liberar, PRAZO_MS);
    supabase.auth
      .getSession()
      .then(({ data }) =>
        data.session ? reconhecerAparelho(supabase, data.session.access_token) : undefined,
      )
      .then(liberar, liberar);
    return () => {
      ativo = false;
      clearTimeout(prazo);
    };
  }, [userId]);

  return !!userId && pronto === userId;
}
