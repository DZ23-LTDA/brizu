import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney } from "@/lib/comum/format";
import { numeroDoComprovante } from "@/lib/comum/numero-do-comprovante";
import {
  escolherPagamento,
  repasseDasDevolucoes,
  saldoEstornavel,
  type DevolucaoDoPagamento,
  type LinhaDePagamento,
} from "@/lib/financeiro/pagamento-agendamento";
import { paymentsClient } from "@/lib/financeiro/payments-api";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/*
 * B11.4 — status do pagamento online no agendamento (painel da loja).
 * Lê customer_payments do agendamento; a RLS só deixa a dona e a sócia verem, então
 * para a equipe o selo simplesmente não aparece. Pix gerado e não compensado
 * aparece como "aguardando", nunca como pago.
 *
 * Estorno (B11.5): o dono devolve o saldo pago pela rota /api/payments/:id/refund,
 * que confere de novo o dono e o saldo no servidor. A chave do pedido é criada ao
 * abrir a confirmação e reusada em repetições do mesmo pedido.
 */
type Linha = LinhaDePagamento & {
  id: string;
  refunded_cents: number | null;
  customer_payment_refunds?: DevolucaoDoPagamento[];
};

/** Status de pagamento que gera comprovante para o cliente. */
const COM_COMPROVANTE = new Set(["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "CHARGEBACK"]);

const ROTULO: Record<string, { texto: string; tom: "ok" | "espera" | "alerta" | "neutro" }> = {
  PAID: { texto: "Pago online", tom: "ok" },
  PARTIALLY_REFUNDED: { texto: "Pago, estornado em parte", tom: "alerta" },
  REFUNDED: { texto: "Estornado", tom: "alerta" },
  CHARGEBACK: { texto: "Pagamento contestado", tom: "alerta" },
  PROCESSING: { texto: "Pix aguardando confirmação", tom: "espera" },
  PENDING: { texto: "Aguardando pagamento online", tom: "espera" },
  FAILED: { texto: "Pagamento não concluído", tom: "neutro" },
  EXPIRED: { texto: "Pagamento não concluído", tom: "neutro" },
  CANCELLED: { texto: "Pagamento não concluído", tom: "neutro" },
};

const CLASSE: Record<"ok" | "espera" | "alerta" | "neutro", string> = {
  ok: "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20",
  espera: "text-foreground",
  alerta: "border-destructive/40 text-destructive",
  neutro: "text-muted-foreground",
};

const MENSAGEM_DO_ERRO: Record<string, string> = {
  payment_not_refundable: "Este pagamento não pode mais ser estornado.",
  refund_provider_not_supported: "Este pagamento não é da Stripe; devolva por fora.",
  idempotency_key_reused: "Já existe um pedido de estorno diferente em andamento.",
  refund_transfer_pending:
    "Uma devolução deste pagamento falhou, e o valor ainda está com o Brizu. Espere ele voltar para a sua conta.",
};

export function PagamentoDoAgendamento({
  appointmentId,
  pagamentoId,
  situacao,
  aoEstornar,
}: {
  appointmentId: string;
  /** Só este pagamento (o aviso de devolução que falhou); sem ele, o que vale para o atendimento. */
  pagamentoId?: string;
  /** A do atendimento. Na falta, a cobrança já calculada não aumenta, e quem devolve lê isso antes. */
  situacao?: string | null;
  aoEstornar?: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [linha, setLinha] = useState<Linha | null>(null);
  // o cliente vê todos os pagamentos recebidos: a loja também tem os números de todos
  const [numeros, setNumeros] = useState<string[]>([]);
  const [rodada, setRodada] = useState(0);
  const [confirmando, setConfirmando] = useState(false);
  const [chave, setChave] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [pedidoPendente, setPedidoPendente] = useState(false);

  // agendamento mostrado agora: resposta que chegar depois de trocar é descartada
  const atual = useRef(appointmentId);
  atual.current = appointmentId;

  // outro agendamento: nada do anterior vale aqui (pagamento exibido, chave,
  // pendência, diálogo) — sem isso o botão estornaria o pagamento antigo
  useEffect(() => {
    setLinha(null);
    setNumeros([]);
    setChave(null);
    setPedidoPendente(false);
    setConfirmando(false);
    setEnviando(false);
  }, [appointmentId]);

  // estorno pendente na Stripe: relê a cada 5 s por até 2 min; depois volta o
  // botão (o servidor não devolve além do saldo, e a mesma chave é reusada)
  useEffect(() => {
    if (!pedidoPendente) return;
    let voltas = 0;
    const t = setInterval(() => {
      voltas += 1;
      if (voltas > 24) {
        // sem confirmação em 2 min: o pedido terminou de algum jeito (falhou ou
        // atrasou); o botão volta com chave nova — o servidor não passa do saldo
        setPedidoPendente(false);
        setChave(null);
        clearInterval(t);
        return;
      }
      setRodada((n) => n + 1);
    }, 5000);
    return () => clearInterval(t);
  }, [pedidoPendente]);

  useEffect(() => {
    let vivo = true;
    void supabase
      .from("customer_payments")
      .select(
        "id, status, amount_cents, refunded_cents, method, created_at, customer_payment_refunds(status, origem, amount_cents, repasse_cents, repasse_refeito_em, stripe_refund_id)",
      )
      .eq(pagamentoId ? "id" : "appointment_id", pagamentoId ?? appointmentId)
      // o mesmo conjunto que o cliente vê (só a cobrança online da Stripe)
      .eq("provider", "STRIPE")
      .then(({ data, error }) => {
        if (!vivo || error) return;
        const linhas = (data ?? []) as Linha[];
        const nova = escolherPagamento(linhas);
        setLinha(nova);
        setNumeros(
          linhas
            .filter((l) => Boolean(l.id) && COM_COMPROVANTE.has(l.status))
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
            .map((l) => numeroDoComprovante(l.id)),
        );
        // a confirmação da Stripe chegou: estorno concluído, chave nova da próxima vez
        if (nova && saldoEstornavel(nova) === 0) {
          setPedidoPendente(false);
          setChave(null);
        }
      });
    return () => {
      vivo = false;
    };
  }, [appointmentId, pagamentoId, rodada]);

  // a MESMA chave em toda repetição deste pedido (resposta perdida, erro de rede):
  // só um estorno confirmado libera uma chave nova
  const abrirConfirmacao = useCallback(() => {
    setChave((atual) => atual ?? `estorno-${crypto.randomUUID()}`);
    setConfirmando(true);
  }, []);

  async function estornar() {
    if (!linha || !chave) return;
    const alvo = appointmentId;
    setEnviando(true);
    try {
      const r = await paymentsClient.requestRefund(linha.id, undefined, chave);
      if (atual.current !== alvo) return;
      toast.success(
        r.status === "REFUNDED"
          ? doRamo("Estorno feito. O valor volta para o cliente pelo mesmo meio de pagamento.")
          : "Estorno pedido. A confirmação da Stripe chega em instantes.",
      );
      // nos dois casos o botão some até a releitura mostrar o saldo atualizado
      setPedidoPendente(true);
      setConfirmando(false);
      aoEstornar?.();
      setRodada((n) => n + 1);
    } catch (e) {
      if (atual.current !== alvo) return;
      const codigo = e instanceof Error ? e.message : "";
      toast.error(MENSAGEM_DO_ERRO[codigo] ?? "Não foi possível estornar agora. Tente de novo.");
      // o estorno pode ter saído mesmo com erro na resposta: relê; a chave fica
      setConfirmando(false);
      setRodada((n) => n + 1);
    } finally {
      setEnviando(false);
    }
  }

  if (!linha) return null;
  const rotulo = ROTULO[linha.status] ?? { texto: "Pagamento online", tom: "neutro" as const };
  const repasse = repasseDasDevolucoes(linha.customer_payment_refunds ?? []);
  // com o repasse a refazer, um estorno novo tiraria do estabelecimento um valor que não está com ele
  const saldo = repasse.aRefazer > 0 ? 0 : saldoEstornavel(linha);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Badge variant="outline" className={CLASSE[rotulo.tom]}>
        {rotulo.texto}
      </Badge>
      <span className="text-muted-foreground">
        {formatMoney(linha.amount_cents / 100)}
        {linha.method === "PIX" ? " · Pix" : linha.method === "CARD" ? " · cartão" : ""}
        {(linha.refunded_cents ?? 0) > 0
          ? ` · estornado ${formatMoney((linha.refunded_cents ?? 0) / 100)}`
          : ""}
      </span>
      {numeros.length > 0 && (
        <span className="text-muted-foreground tabular-nums">
          {numeros.length === 1 ? "Comprovante" : "Comprovantes"} {numeros.join(", ")}
        </span>
      )}
      {pedidoPendente && saldo > 0 && (
        <span className="text-muted-foreground">Estorno em processamento</span>
      )}
      {linha.status === "CHARGEBACK" && (
        <span className="text-muted-foreground">
          Não é possível estornar um pagamento contestado: quem decide é o banco.
        </span>
      )}
      {repasse.peloBrizu > 0 && (
        <span className="text-muted-foreground">
          O Brizu devolveu {formatMoney(repasse.peloBrizu / 100)} {doRamo("ao cliente")}
          {repasse.saiuDoEstabelecimento > 0
            ? `. Saiu ${formatMoney(repasse.saiuDoEstabelecimento / 100)} do seu Financeiro.`
            : " com dinheiro próprio. Nada saiu do seu Financeiro."}
        </span>
      )}
      {repasse.aRefazer > 0 && (
        <span className="text-muted-foreground">
          A devolução falhou, e o valor está com o Brizu, que vai mandá-lo de volta para a sua
          conta.
        </span>
      )}
      {saldo > 0 && !pedidoPendente && (
        <Button type="button" variant="outline" size="sm" onClick={abrirConfirmacao}>
          Estornar
        </Button>
      )}
      <AlertDialog
        open={confirmando}
        onOpenChange={(aberto) => !enviando && setConfirmando(aberto)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Estornar {formatMoney(saldo / 100)}?</AlertDialogTitle>
            <AlertDialogDescription>
              {doRamo(
                "O valor volta para o cliente pelo mesmo meio de pagamento. O estorno não pode ser desfeito e o agendamento não é cancelado automaticamente.",
              )}
              {situacao === "no_show"
                ? doRamo(
                    " O cliente faltou: se houver cobrança da falta, ela continua com o valor já calculado e não aumenta com esta devolução.",
                  )
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enviando}>Voltar</AlertDialogCancel>
            <AlertDialogAction
              disabled={enviando}
              onClick={(ev) => {
                ev.preventDefault();
                void estornar();
              }}
            >
              {enviando ? "Estornando…" : "Estornar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
