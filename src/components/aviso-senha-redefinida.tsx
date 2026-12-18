import { useEffect, useState } from "react";
import { KeyRound, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";

// Quem entrou por código/link numa conta que tinha senha perde a senha na mesma
// hora (mitigação do pré-sequestro, migração 20261124002130). O aviso vale até
// a pessoa fechá-lo ou criar outra senha: LER não marca nada (uma leitura
// dupla, como no StrictMode, não consome o aviso); fechar marca como visto.
// Erro na consulta: nada aparece (o aviso não bloqueia a área logada).
export function AvisoSenhaRedefinida({ userId }: { userId: string }) {
  const [mostrar, setMostrar] = useState(false);

  useEffect(() => {
    let ativo = true;
    supabase.rpc("aviso_senha_redefinida").then(({ data, error }) => {
      if (!ativo) return;
      if (error) {
        logger.warn("[conta] aviso de senha redefinida não consultado", error);
        return;
      }
      setMostrar(data === true);
    });
    return () => {
      ativo = false;
    };
  }, [userId]);

  function fechar() {
    setMostrar(false);
    supabase.rpc("aviso_senha_redefinida", { _marcar_visto: true }).then(({ error }) => {
      // sem a marca, o aviso só volta no próximo acesso; não incomoda agora
      if (error) logger.warn("[conta] aviso de senha redefinida não marcado como visto", error);
    });
  }

  if (!mostrar) return null;
  return (
    <div
      role="status"
      className="m-3 flex items-start gap-3 rounded-md border border-border bg-muted p-3 text-sm text-foreground"
    >
      <KeyRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="flex-1">
        Por segurança, sua senha foi redefinida; crie uma nova em Minha conta.{" "}
        <a href="/reset-password" className="font-medium underline underline-offset-2">
          Criar nova senha
        </a>{" "}
        {/* a conta criada por código também tinha uma senha (aleatória, do
            Auth): quem nunca usou senha não precisa fazer nada */}
        Se você sempre entrou por código, não precisa fazer nada.
      </p>
      <button
        type="button"
        onClick={fechar}
        className="rounded p-1 hover:bg-background"
        aria-label="Fechar aviso"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
