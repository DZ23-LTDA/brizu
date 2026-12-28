import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { MARCA } from "@/lib/infra/marca";
import { MOTIVOS_DA_DENUNCIA, type MotivoDaDenuncia } from "@/lib/marketplace/denuncia";

type Aviso = {
  escondido: {
    motivo: MotivoDaDenuncia;
    o_que_corrigir: string;
    bloqueia_agendamento: boolean;
  } | null;
  correcoes: Array<{ motivo: MotivoDaDenuncia; o_que_corrigir: string; pedido_em: string }>;
};

/**
 * 1.206: o que a plataforma escreveu sobre o perfil público. O banco só responde para dona, sócia,
 * administração e gerência, e nunca diz quem denunciou.
 */
export function AvisoDoPerfil({ shopId }: { shopId: string }) {
  const [aviso, setAviso] = useState<Aviso | null>(null);
  useEffect(() => {
    let vivo = true;
    setAviso(null);
    void (async () => {
      const { data, error } = await supabase.rpc("brizu_aviso_do_perfil", { _shop_id: shopId });
      // sem resposta, o painel segue sem o aviso: não trava o trabalho do dia
      if (vivo && !error) setAviso(data as unknown as Aviso | null);
    })().catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [shopId]);

  if (!aviso || (!aviso.escondido && aviso.correcoes.length === 0)) return null;
  const { escondido, correcoes } = aviso;
  return (
    <div
      role="status"
      className={`mb-4 flex min-w-0 items-start gap-3 rounded-lg border p-4 text-sm ${
        escondido
          ? "border-destructive/50 bg-destructive/10"
          : "border-status-aviso/50 bg-status-aviso/10"
      }`}
    >
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <p className="font-semibold">
          {escondido
            ? "Seu perfil público está escondido pela equipe do Brizu"
            : "A equipe do Brizu pediu uma correção no seu perfil público"}
        </p>
        {escondido ? (
          <>
            <p>
              {MOTIVOS_DA_DENUNCIA[escondido.motivo]}. O que corrigir: {escondido.o_que_corrigir}
            </p>
            <p className="text-muted-foreground">
              {escondido.bloqueia_agendamento
                ? "O site não recebe agendamento novo. O que já está marcado continua."
                : "Quem tem o link de agendamento continua marcando."}
            </p>
          </>
        ) : null}
        {correcoes.map((c) => (
          <p key={c.pedido_em}>
            {MOTIVOS_DA_DENUNCIA[c.motivo]}: {c.o_que_corrigir}
          </p>
        ))}
        <p className="text-muted-foreground">
          Depois de corrigir, avise em{" "}
          <a className="underline" href={`mailto:${MARCA.emailContato}`}>
            {MARCA.emailContato}
          </a>
          .
        </p>
      </div>
    </div>
  );
}
