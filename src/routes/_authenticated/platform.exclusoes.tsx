/**
 * Plataforma: pedidos de exclusão de conta pendentes (prazo de 15 dias).
 * Roteiro: docs/lojas/exclusao-de-conta-runbook.md.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  DIAS_PARA_ALERTA,
  platformAvisosNaoEntregues,
  platformCancelarPedidoDeExclusao,
  platformConcluirPedidoDeExclusao,
  platformListarPedidosDeExclusao,
  type PedidoDeExclusao,
  type ResultadoAcao,
} from "@/lib/plataforma/platform-exclusoes.functions";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatDateBR } from "@/lib/comum/format";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import {
  avisoDeCancelamento,
  COMO_DESTRAVAR,
  horariosFuturos,
  podeConcluir,
  type OQueSegura,
} from "@/lib/plataforma/o-que-segura-a-saida";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/exclusoes")({
  component: PlatformExclusoesPage,
});

type Acao = "concluir" | "cancelar";

function OQueFalta({ segura: s }: { segura: OQueSegura }) {
  if (s.horarios === 0) return null;
  if (s.presos.length === 0)
    return (
      <p className="w-full text-sm text-muted-foreground">
        {s.vencido
          ? `${horariosFuturos(s.horarios)} com esta pessoa. Concluir cancela, ${s.horarios === 1 ? "avisa o cliente" : "avisa os clientes"} e devolve o que foi pago pelo app.`
          : `${horariosFuturos(s.horarios)} com esta pessoa. O estabelecimento tem até ${formatDateBR(s.prazo, "America/Sao_Paulo")} (horário de Brasília) para remanejar.`}
      </p>
    );
  return (
    <div className="w-full space-y-1 text-sm">
      <p className="font-medium">Pagamento que não volta sozinho ao cliente:</p>
      <ul className="list-disc space-y-1 pl-5">
        {s.presos.map((p) => (
          <li key={p.pagamentoId}>
            {p.loja}, {p.inicio}, {formatarReais(p.valorCents)}: {COMO_DESTRAVAR[p.motivo]}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Para destravar, peça à gestão do estabelecimento para passar o horário a outro profissional,
        ou cancelá-lo pela agenda e acertar o valor com o cliente. Depois, volte aqui e conclua.
        {podeConcluir(s) &&
          " Se o estabelecimento não responder, você pode concluir: o valor fica pendente para ele devolver."}
      </p>
    </div>
  );
}

function PlatformExclusoesPage() {
  const listar = useServerFn(platformListarPedidosDeExclusao);
  const concluir = useServerFn(platformConcluirPedidoDeExclusao);
  const cancelar = useServerFn(platformCancelarPedidoDeExclusao);
  const lerFalhas = useServerFn(platformAvisosNaoEntregues);
  // null: ainda não lido; "erro": não dá para afirmar que os avisos chegaram
  const [falhas, setFalhas] = useState<Awaited<ReturnType<typeof lerFalhas>> | "erro" | null>(null);
  const [pedidos, setPedidos] = useState<PedidoDeExclusao[] | null>(null);
  const [emAndamento, setEmAndamento] = useState<string | null>(null);
  // erro de leitura é diferente de fila vazia: o prazo de 15 dias continua correndo
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      setPedidos(await listar());
      setErroLeitura(null);
    } catch (e) {
      setErroLeitura(mensagemDeErroParaTela(e, "Não foi possível carregar os pedidos."));
    }
  }, [listar]);

  const carregarFalhas = useCallback(async () => {
    try {
      setFalhas(await lerFalhas());
    } catch {
      setFalhas("erro");
    }
  }, [lerFalhas]);

  useEffect(() => {
    void carregar();
    void carregarFalhas();
  }, [carregar, carregarFalhas]);

  async function agir(acao: Acao, { id, email, segura }: PedidoDeExclusao) {
    let referencia = "";
    let confirmacao = "";
    if (acao === "concluir") {
      // apaga a conta de vez: confirmação forte, digitando o e-mail da conta
      const esperado = (email ?? "EXCLUIR").trim().toLowerCase();
      confirmacao =
        window
          .prompt(
            `Concluir APAGA a conta definitivamente (equipe, papéis, perfil e sessões saem junto). ${avisoDeCancelamento(segura)}Para confirmar, digite ${email ? "o e-mail da conta" : "EXCLUIR"}:`,
          )
          ?.trim()
          .toLowerCase() ?? "";
      if (confirmacao !== esperado) {
        toast.error("Conclusão não feita: a confirmação não confere.");
        return;
      }
    }
    if (acao === "cancelar") {
      // a desistência precisa ser por escrito: a referência fica no pedido
      referencia =
        window
          .prompt(
            "Cancelar o pedido de exclusão. Informe a referência da desistência por escrito (e-mail, protocolo):",
          )
          ?.trim() ?? "";
      if (referencia.length < 3) {
        toast.error("Cancelamento não feito: informe a referência da desistência (3+ caracteres).");
        return;
      }
    }
    setEmAndamento(`${acao}:${id}`);
    try {
      const r: ResultadoAcao =
        acao === "cancelar"
          ? await cancelar({ data: { id, referencia } })
          : await concluir({
              data: { id, confirmacao, cancelarHorarios: segura.horarios > 0 },
            });
      if (r.mudou) toast.success(acao === "cancelar" ? "Pedido cancelado." : "Pedido concluído.");
      else toast.info(`Nada mudou: o pedido já está "${r.status}".`);
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      setEmAndamento(null);
      await Promise.all([carregar(), carregarFalhas()]);
    }
  }

  const botao = (
    acao: Acao,
    p: PedidoDeExclusao,
    rotulo: string,
    variant: "outline" | "ghost" | "destructive",
  ) => (
    <Button
      size="sm"
      variant={variant}
      disabled={emAndamento !== null || (acao === "concluir" && !podeConcluir(p.segura))}
      onClick={() => agir(acao, p)}
    >
      {emAndamento === `${acao}:${p.id}` && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
      {rotulo}
    </Button>
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Exclusões de conta</h1>
        <p className="text-sm text-muted-foreground">
          Pedidos pendentes (prazo de 15 dias; a conta segue ativa no prazo). Siga o roteiro em
          docs/lojas/exclusao-de-conta-runbook.md: cancele a assinatura no Stripe, resolva o
          estabelecimento e as concessões e então use Concluir. Ele recusa se ainda houver
          estabelecimento, assinatura não encerrada ou concessão; equipe, papéis e perfil saem junto
          com a conta.
        </p>
      </div>

      {falhas === "erro" ? (
        <p className="text-sm text-destructive" role="alert">
          Não foi possível conferir se os avisos por e-mail foram entregues.
        </p>
      ) : falhas && falhas.concluidas > 0 ? (
        <p className="text-sm text-destructive" role="alert">
          Exclusões concluídas nos últimos 30 dias sem o e-mail de confirmação entregue:{" "}
          {falhas.concluidas}.
        </p>
      ) : null}

      {erroLeitura ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">{erroLeitura}</p>
          <Button size="sm" variant="outline" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : pedidos === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : pedidos.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">Nenhum pedido pendente.</Card>
      ) : (
        <div className="space-y-2">
          {pedidos.map((p) => (
            <Card key={p.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.email ?? "(sem e-mail)"}</div>
                <div className="text-xs text-muted-foreground">
                  conta {p.user_id} · {p.tipo} · pedido há {p.idade_dias} dia(s)
                </div>
                {falhas !== null && falhas !== "erro" && falhas.pedidos.includes(p.id) && (
                  <div className="text-xs text-destructive">
                    O aviso por e-mail não foi entregue.
                  </div>
                )}
              </div>
              {p.atrasado && (
                <Badge variant="destructive">
                  {p.idade_dias >= 15 ? "Prazo vencido" : `Atrasado (${DIAS_PARA_ALERTA}+ dias)`}
                </Badge>
              )}
              {botao("cancelar", p, "Cancelar pedido", "ghost")}
              {botao("concluir", p, "Concluir (apaga a conta)", "destructive")}
              <OQueFalta segura={p.segura} />
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
