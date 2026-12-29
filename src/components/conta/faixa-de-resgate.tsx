import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { supabase } from "@/integrations/supabase/client";
import { formatQuando } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

type EmAndamento = { id: string; minha: boolean; conta: string | null; libera_em: string };

/**
 * Recuperação de conta em andamento (20261124003445): da própria conta, ou de alguém do estabelecimento em que a pessoa
 * manda. É o aviso que chega a quem ainda está logado, e o lugar de cancelar sem procurar e-mail.
 */
export function FaixaDeResgate({ userId }: { userId: string }) {
  const [pedidos, setPedidos] = useState<EmAndamento[]>([]);
  const [aCancelar, setACancelar] = useState<EmAndamento | null>(null);

  useEffect(() => {
    let ativo = true;
    setPedidos([]);
    supabase.rpc("brizu_resgates_para_mim").then(({ data, error }) => {
      if (error) logger.warn("[conta] recuperações em andamento não consultadas", error);
      else if (ativo && Array.isArray(data)) setPedidos(data as unknown as EmAndamento[]);
    });
    return () => {
      ativo = false;
    };
  }, [userId]);

  async function cancelar(id: string) {
    const { data, error } = await supabase.rpc("brizu_cancelar_resgate_da_conta", { _id: id });
    if (error) throw error;
    setPedidos((p) => p.filter((x) => x.id !== id));
    if (data) toast.success("Pedido cancelado. O Brizu foi avisado.");
    else toast.info("Este pedido já tinha terminado.");
  }

  const quem = (p: EmAndamento) => p.conta ?? "uma pessoa da equipe";
  return (
    <>
      {pedidos.map((p) => (
        <div
          key={p.id}
          role="alert"
          className="m-3 flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
          <p className="min-w-0 flex-1 basis-60">
            {p.minha
              ? "Pediram para trocar o e-mail e a senha da sua conta."
              : `A conta de ${quem(p)} está sendo recuperada, com outro e-mail.`}{" "}
            O pedido termina em {formatQuando(p.libera_em, FUSO_PLATAFORMA)} (horário de Brasília).
            {p.minha
              ? " Até lá, a senha, o e-mail, o telefone e as chaves de acesso não mudam."
              : " Até lá, a conta de recebimento e a exportação de cadastros ficam travadas."}
          </p>
          <Button variant="destructive" className="min-h-11" onClick={() => setACancelar(p)}>
            {p.minha ? "Não fui eu" : "Cancelar o pedido"}
          </Button>
        </div>
      ))}
      <ConfirmarAcao
        aberto={aCancelar !== null}
        onFechar={() => setACancelar(null)}
        titulo="Cancelar a recuperação da conta?"
        descricao={
          aCancelar?.minha
            ? "O pedido para na hora, e a sua conta continua com o e-mail e a senha de hoje."
            : `O pedido para na hora, e a conta de ${aCancelar ? quem(aCancelar) : ""} continua como está. Fale com a pessoa antes: se ela perdeu mesmo o e-mail, vai ter de recomeçar.`
        }
        rotuloConfirmar="Cancelar o pedido"
        rotuloCancelar="Voltar"
        onConfirmar={() => cancelar(aCancelar!.id)}
      />
    </>
  );
}
