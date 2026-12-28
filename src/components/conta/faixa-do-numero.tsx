import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { supabase } from "@/integrations/supabase/client";
import { quandoLibera } from "@/lib/conta/pedido-do-numero";
import { segredoSePuder } from "@/lib/conta/reconhecer-aparelho";
import { logger } from "@/lib/infra/logger";

type Situacao = {
  sem_porta: boolean;
  numero_saiu: boolean;
  pedido: {
    pedido_em: string;
    libera_em: string;
    meu: boolean;
    posso_responder: boolean;
  } | null;
};

const consultar = () =>
  supabase.rpc("brizu_situacao_do_numero", { _segredo: segredoSePuder() ?? "" });

export const CAIXA =
  "m-3 flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm";

export function NaoFuiEu(props: {
  aberto: boolean;
  onFechar: () => void;
  onConfirmar: () => Promise<void>;
}) {
  return (
    <ConfirmarAcao
      {...props}
      titulo="Tirar o número da conta?"
      descricao="Se não foi você, alguém está com o seu número. Ele sai da conta na hora, e os outros aparelhos também. As chaves de acesso e o segundo fator criados desde que o outro aparelho chegou podem cair; os de antes ficam. Este aparelho continua dentro: ponha um e-mail e uma senha em seguida, porque o WhatsApp não abre mais esta conta."
      rotuloConfirmar="Tirar o número"
      rotuloCancelar="Voltar"
    />
  );
}

/**
 * Número que pode ter mudado de dono (20261124003447): avisa quem perdeu o telefone da conta, e pergunta ao aparelho mais
 * antigo se foi a pessoa quem pediu para pôr e-mail.
 */
export function FaixaDoNumero({ userId }: { userId: string }) {
  const [situacao, setSituacao] = useState<Situacao | null>(null);
  const [negando, setNegando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let ativo = true;
    setSituacao(null);
    consultar().then(({ data, error }) => {
      if (error) logger.warn("[conta] situação do número não consultada", error);
      else if (ativo) setSituacao(data as unknown as Situacao | null);
    });
    return () => {
      ativo = false;
    };
  }, [userId]);

  async function responder(fuiEu: boolean) {
    if (!situacao?.pedido) return;
    const { data, error } = await supabase.rpc("brizu_responder_pedido_do_numero", {
      _segredo: segredoSePuder() ?? "",
      _pedido_em: situacao.pedido.pedido_em,
      _fui_eu: fuiEu,
    });
    if (error) throw error;
    if (data === "mudou") {
      const atual = await consultar();
      if (atual.error) throw atual.error;
      setSituacao(atual.data as unknown as Situacao | null);
      toast.warning("Chegou outro pedido no lugar deste. Leia de novo antes de responder.");
      return;
    }
    if (data === "numero_solto") {
      setSituacao({ sem_porta: true, numero_saiu: true, pedido: null });
      toast.success("O número saiu da conta, e os outros aparelhos também.");
      return;
    }
    setSituacao((s) => s && { ...s, pedido: null });
    if (data === "liberado") toast.success("Liberado. Volte ao outro aparelho e continue.");
    else toast.info("Este pedido já tinha terminado.");
  }

  async function fuiEu() {
    if (ocupado) return;
    setOcupado(true);
    try {
      await responder(true);
    } catch {
      toast.error("Não foi possível agora. Tente de novo.");
    } finally {
      setOcupado(false);
    }
  }

  if (!situacao) return null;
  const { pedido } = situacao;

  return (
    <>
      {situacao.sem_porta ? (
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
      ) : (
        situacao.numero_saiu && (
          <div role="status" className={CAIXA}>
            <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-60">
              O seu WhatsApp saiu da conta porque outra pessoa entrou com ele. Seus horários
              continuam marcados, mas sem telefone você não recebe lembrete.
            </p>
            <Button asChild variant="outline" className="min-h-11">
              <Link to="/app/perfil">Pôr o telefone</Link>
            </Button>
          </div>
        )
      )}
      {pedido && !pedido.meu && (
        <div role="alert" className={CAIXA}>
          <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
          <p className="min-w-0 flex-1 basis-60">
            Pediram em outro aparelho para pôr um e-mail na sua conta. Sem resposta, o pedido libera
            em {quandoLibera(pedido.libera_em)}.
            {!pedido.posso_responder && " Só um aparelho mais antigo que o do pedido responde."}
          </p>
          {pedido.posso_responder && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="min-h-11"
                disabled={ocupado}
                onClick={() => void fuiEu()}
              >
                Fui eu
              </Button>
              <Button
                variant="destructive"
                className="min-h-11"
                disabled={ocupado}
                onClick={() => setNegando(true)}
              >
                Não fui eu
              </Button>
            </div>
          )}
        </div>
      )}
      <NaoFuiEu
        aberto={negando}
        onFechar={() => setNegando(false)}
        onConfirmar={() => responder(false)}
      />
    </>
  );
}
