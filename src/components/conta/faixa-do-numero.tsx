import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

type Situacao = { sem_porta: boolean; numero_saiu: boolean };

export const CAIXA =
  "m-3 flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm";

/**
 * Número que mudou de dono (20261124003447): avisa quem perdeu o telefone da conta.
 */
export function FaixaDoNumero({ userId }: { userId: string }) {
  const [situacao, setSituacao] = useState<Situacao | null>(null);

  useEffect(() => {
    let ativo = true;
    setSituacao(null);
    supabase.rpc("brizu_situacao_do_numero").then(({ data, error }) => {
      if (error) logger.warn("[conta] situação do número não consultada", error);
      else if (ativo) setSituacao(data as unknown as Situacao | null);
    });
    return () => {
      ativo = false;
    };
  }, [userId]);

  if (situacao?.sem_porta) {
    return (
      <div role="alert" className={CAIXA}>
        <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-60">
          Sua conta está sem número e sem e-mail. Se você sair deste aparelho, não consegue entrar
          de novo.
        </p>
        <Button asChild className="min-h-11">
          <Link to="/app/perfil" hash="email-da-conta">
            Pôr e-mail e senha
          </Link>
        </Button>
      </div>
    );
  }
  if (!situacao?.numero_saiu) return null;
  return (
    <div role="status" className={CAIXA}>
      <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-60">
        O seu WhatsApp saiu da conta porque outra pessoa entrou com ele. Seus horários continuam
        marcados, mas sem telefone você não recebe lembrete.
      </p>
      <Button asChild variant="outline" className="min-h-11">
        <Link to="/app/perfil">Pôr o telefone</Link>
      </Button>
    </div>
  );
}
