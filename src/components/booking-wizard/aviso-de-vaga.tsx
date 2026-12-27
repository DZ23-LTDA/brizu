import { lazy, Suspense, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { PedidoDeAviso } from "@/lib/cliente/fila-de-espera";
import { logger } from "@/lib/infra/logger";
import { useSessaoDoAgendar } from "./sessao-do-agendar";
import { enderecoDoLogin } from "./tentativa";

// só desce para quem precisa confirmar o número
const TrocarTelefone = lazy(() =>
  import("@/components/conta/trocar-telefone").then((m) => ({ default: m.TrocarTelefone })),
);

const nada = () => {};
const FALHA = "Não foi possível entrar na lista agora. Tente de novo.";

/**
 * No dia sem horário: "me avise se abrir vaga" (20261124003590). Só quem entrou na conta com o telefone confirmado; quem não
 * entrou volta para este mesmo dia, serviço e profissional (o rascunho do agendamento guarda as escolhas).
 */
export function AvisoDeVaga({ pedido, slug }: { pedido: PedidoDeAviso; slug: string }) {
  const { shopId, dia, servicoId, profissionalId } = pedido;
  const { authResolved, authedUser } = useSessaoDoAgendar(nada);
  // nulo: ainda não se sabe, ou a leitura falhou. Nos dois casos nada é prometido
  const [disponivel, setDisponivel] = useState<boolean | null>(null);
  const [estado, setEstado] = useState<"livre" | "enviando" | "na_lista" | "confirmar">("livre");
  const [erro, setErro] = useState("");

  useEffect(() => {
    let cancelado = false;
    setDisponivel(null);
    import("@/lib/cliente/fila-de-espera")
      .then((m) => m.filaDisponivel(shopId))
      .then((sim) => {
        if (!cancelado) setDisponivel(sim);
      })
      .catch((e) => logger.warn("[agendar] não deu para saber se há aviso de vaga", e));
    return () => {
      cancelado = true;
    };
  }, [shopId]);

  useEffect(() => {
    setEstado("livre");
    setErro("");
  }, [shopId, dia, servicoId, profissionalId]);

  if (disponivel === null || !authResolved) return null;
  if (!disponivel) {
    return (
      <p className="text-sm text-muted-foreground">
        Este estabelecimento não avisa por aqui quando abre vaga. Fale direto com ele.
      </p>
    );
  }

  async function entrar() {
    setEstado("enviando");
    setErro("");
    try {
      const { entrarNaFila } = await import("@/lib/cliente/fila-de-espera");
      const r = await entrarNaFila(pedido);
      if (r.tipo === "recusado") {
        setErro(r.mensagem);
        setEstado("livre");
      } else setEstado(r.tipo === "na_lista" ? "na_lista" : "confirmar");
    } catch (e) {
      logger.warn("[agendar] pedido de aviso de vaga falhou", e);
      setErro(FALHA);
      setEstado("livre");
    }
  }

  return (
    <section
      aria-labelledby="aviso-de-vaga"
      className="space-y-3 rounded-md border border-border p-4"
    >
      <h3 id="aviso-de-vaga" className="font-medium">
        Quer ser avisado se abrir vaga neste dia?
      </h3>
      <p className="text-sm text-muted-foreground">
        O aviso chega pelo WhatsApp do telefone confirmado na sua conta. A vaga é de quem reservar
        primeiro.
      </p>
      {estado === "na_lista" ? (
        <p role="status" className="text-sm font-medium">
          Pronto, você está na lista deste dia. Para sair, abra Minha conta, em Próximos
          agendamentos.
        </p>
      ) : !authedUser ? (
        <>
          <Button asChild variant="outline">
            <a href={enderecoDoLogin(slug)}>Entrar para receber o aviso</a>
          </Button>
          <p className="text-xs text-muted-foreground">
            Depois de entrar, você volta para este mesmo dia.
          </p>
        </>
      ) : estado === "confirmar" ? (
        <div className="space-y-2">
          <p role="status" className="text-sm">
            Falta confirmar o seu telefone, para o aviso chegar a você. Mandamos um código por SMS,
            e você continua nesta página.
          </p>
          <Suspense fallback={<Loader2 className="h-4 w-4 animate-spin" aria-label="Carregando" />}>
            <TrocarTelefone modo="confirmar" atuais={[]} onTrocado={entrar} />
          </Suspense>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={estado === "enviando"}
          onClick={() => void entrar()}
        >
          {estado === "enviando" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Me avise se abrir vaga
        </Button>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </section>
  );
}
