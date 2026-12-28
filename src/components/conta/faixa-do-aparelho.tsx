import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ShieldAlert, Smartphone } from "lucide-react";
import { toast } from "sonner";

import { CAIXA } from "@/components/conta/faixa-do-numero";
import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { supabase } from "@/integrations/supabase/client";
import { lerMeuAparelho, type MeuAparelho } from "@/lib/conta/meu-aparelho";
import { COMO_CONFIRMAR, quandoLibera } from "@/lib/conta/pedido-do-numero";
import { logger } from "@/lib/infra/logger";

const FECHADA = "brizu:aparelho-a-confirmar-lido";

const jaLeu = (userId: string) => {
  try {
    return localStorage.getItem(FECHADA) === userId;
  } catch {
    return false;
  }
};

/**
 * Conta só de WhatsApp em mais de um aparelho (20261124003497). O novo lê por que não vê o que é de antes; o que a conta já conhecia
 * diz se o novo é da pessoa.
 */
export function FaixaDoAparelho({ userId }: { userId: string }) {
  const [situacao, setSituacao] = useState<MeuAparelho | null>(null);
  const [fechada, setFechada] = useState(true);
  const [negando, setNegando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let ativo = true;
    setSituacao(null);
    setFechada(jaLeu(userId));
    lerMeuAparelho().then(
      (s) => ativo && setSituacao(s),
      (e: unknown) => logger.warn("[conta] situação do aparelho não consultada", e),
    );
    return () => {
      ativo = false;
    };
  }, [userId]);

  const novo = situacao?.novos[0];

  async function responder(fuiEu: boolean) {
    if (!novo) return;
    const { data, error } = await supabase.rpc("brizu_responder_aparelho", {
      _aparelho: novo.id,
      _fui_eu: fuiEu,
    });
    if (error) throw error;
    if (data === "numero_solto") {
      toast.success("O número saiu da conta, e os outros aparelhos também.");
      // a faixa do número passa a pedir e-mail e senha: a conta ficou sem porta
      window.location.assign("/app/perfil");
      return;
    }
    setSituacao((s) => s && { ...s, novos: s.novos.filter((n) => n.id !== novo.id) });
    if (data === "confirmado") {
      toast.success("Confirmado. No outro aparelho, abra o Brizu de novo para ver tudo.");
    } else toast.info("Este aparelho já não espera resposta.");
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

  function fechar() {
    setFechada(true);
    try {
      localStorage.setItem(FECHADA, userId);
    } catch {
      // armazenamento bloqueado: a faixa volta na próxima página
    }
  }

  if (situacao?.a_confirmar && !fechada) {
    return (
      <div
        role="status"
        className="m-3 flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm"
      >
        <Smartphone className="h-5 w-5 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-60">
          Confirmamos que é você antes de mostrar o que já existia na conta. {COMO_CONFIRMAR} Marcar
          horário funciona normalmente.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/app/perfil" hash="codigo-do-aparelho">
              Ver o código
            </Link>
          </Button>
          <Button variant="ghost" className="min-h-11" onClick={fechar}>
            Entendi
          </Button>
        </div>
      </div>
    );
  }
  if (!novo) return null;

  return (
    <>
      <div role="alert" className={CAIXA}>
        <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-60">
          Um aparelho novo entrou na sua conta em {quandoLibera(novo.desde)}. Foi você? Até a sua
          resposta, ele não vê o que já existia.
        </p>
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
      </div>
      <ConfirmarAcao
        aberto={negando}
        onFechar={() => setNegando(false)}
        onConfirmar={() => responder(false)}
        titulo="Tirar o número da conta?"
        descricao="Se não foi você, alguém está com o seu número. Ele sai da conta na hora, e os outros aparelhos também. As chaves de acesso e o segundo fator criados desde que o outro aparelho chegou podem cair; os de antes ficam. Este aparelho continua dentro: ponha um e-mail e uma senha em seguida, porque o WhatsApp não abre mais esta conta."
        rotuloConfirmar="Tirar o número"
        rotuloCancelar="Voltar"
      />
    </>
  );
}
