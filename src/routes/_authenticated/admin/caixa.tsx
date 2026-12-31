import { createFileRoute } from "@tanstack/react-router";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  Plus,
  ArrowUpCircle,
  ArrowDownCircle,
  Lock,
  Unlock,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { GorjetasNoCaixa } from "@/components/gorjetas/gorjetas-no-caixa";
import { AdiantamentosNoCaixa } from "@/components/adiantamentos/adiantamentos-no-caixa";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatMoney } from "@/lib/comum/format";
import {
  AVISO_FECHADO_SEM_VALORES,
  lerRespostaDoFechamento,
} from "@/lib/financeiro/fechamento-de-caixa";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { contarCaixa, esperadoDaResposta, movimentarCaixa } from "@/lib/financeiro/caixa-acoes";
import { AbrirOCaixa } from "@/components/caixa/abrir-o-caixa";
import { ConferirOCaixa } from "@/components/caixa/conferir-o-caixa";
import { FecharSemConferir } from "@/components/caixa/fechar-sem-conferir";
import { PassarOTurno } from "@/components/caixa/passar-o-turno";
import { SomaDoDia, TurnoDaSessao } from "@/components/caixa/turno-da-sessao";
import { emSuporte, MOTIVO_OCULTO, OBSERVACAO_OCULTA } from "@/lib/conta/aba-do-suporte";
import { lerTurnosDoCaixa, nomeOu, type TurnosDoCaixa } from "@/lib/financeiro/turnos-do-caixa";
import { CampoDeReais } from "@/components/campo-de-reais";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  avisoDeMudancaDaPrevia,
  rotuloDaPrevia,
  tipoDaFalhaDaPrevia,
  type FalhaDaPrevia,
} from "@/lib/financeiro/previa-do-caixa";
import { useChaveDoPedido } from "@/lib/financeiro/chave-do-pedido";
import { lancarDespesaDoCaixa } from "@/lib/financeiro/lancamentos";
import { SimOuNao } from "@/components/financeiro/sim-ou-nao";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/caixa")({
  component: CaixaPage,
});

type Session = {
  id: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
  opening_amount_cents: number;
  closing_amount_cents: number | null;
  expected_amount_cents: number | null;
  difference_cents: number | null;
  aguarda_conferencia: boolean;
};
// a observação e o motivo da sangria ficam de fora: as tabelas não os entregam (20261124003574), eles vêm nos turnos
const COLUNAS_DA_SESSAO =
  "id, status, opened_at, closed_at, opening_amount_cents, closing_amount_cents, expected_amount_cents, difference_cents, aguarda_conferencia";

type Movement = {
  id: string;
  session_id: string;
  kind: "sangria" | "suprimento";
  amount_cents: number;
  created_at: string;
};
const COLUNAS_DO_MOVIMENTO = "id, session_id, kind, amount_cents, created_at";

const SEM_TURNOS: TurnosDoCaixa = { gestao: false, turnos: [], dias: [] };
type DadosDoCaixa = {
  sessions: Session[];
  movements: Record<string, Movement[]>;
  /** nulo: a leitura dos turnos falhou */
  turnos: TurnosDoCaixa | null;
};
const SEM_CAIXA: DadosDoCaixa = { sessions: [], movements: {}, turnos: SEM_TURNOS };

function CaixaPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const [loading, setLoading] = useState(true);
  // sessões e movimentos presos à loja que os carregou (troca de loja não mostra
  // nem deixa mexer no caixa da anterior)
  const {
    dados: { sessions, movements, turnos: turnosLidos },
    iniciar,
    emVigor,
  } = useDadosDaLoja<DadosDoCaixa>(shop?.id ?? null, SEM_CAIXA);
  const [openDialog, setOpenDialog] = useState(false);
  const [movDialog, setMovDialog] = useState<{ sessionId: string } | null>(null);
  const [closeDialog, setCloseDialog] = useState<string | null>(null);
  const [avisoDialog, setAvisoDialog] = useState<string | null>(null);
  const [passarDialog, setPassarDialog] = useState<string | null>(null);
  const [conferirDialog, setConferirDialog] = useState<string | null>(null);
  // loja cuja leitura das sessões falhou: estado do caixa DESCONHECIDO
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const leituraFalhou = erroLeitura !== null && erroLeitura === (shop?.id ?? null);

  // trocou de loja: fecha abrir/lançar/fechar/passar/conferir caixa, que apontam para a anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setOpenDialog(false);
    setMovDialog(null);
    setCloseDialog(null);
    setAvisoDialog(null);
    setPassarDialog(null);
    setConferirDialog(null);
  }

  const reload = useCallback(async () => {
    if (!shop) {
      setLoading(false);
      return;
    }
    // um reload() antigo (de antes da troca) não toca em nada
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setLoading(true);
    // Leitura que falha NÃO vira "nenhuma sessão": a tela mostraria "Abrir
    // caixa" com um caixa aberto, justamente depois de uma resposta perdida no
    // fechamento (PLANO-BRIZU 2.3i). Falhou: nada é gravado, a lista dá lugar
    // a um aviso (sem ações, sem "Abrir caixa") que pede para tentar de novo.
    const falhou = () => {
      setErroLeitura(shop.id);
      setLoading(false);
    };
    // sem os turnos a tela perde os nomes e o "Passar o turno", mas abre, movimenta e fecha o caixa
    const pedidoDosTurnos = lerTurnosDoCaixa(shop.id).catch(() => null);
    try {
      const { data: ss, error: se } = await supabase
        .from("cash_register_sessions")
        .select(COLUNAS_DA_SESSAO)
        .eq("shop_id", shop.id)
        .order("opened_at", { ascending: false })
        .limit(50);
      if (!carga.vale()) return;
      // sem erro mas sem lista (nula ou de outro formato) também é leitura que
      // não confirmou nada: nunca vira "nenhuma sessão"
      if (se || !Array.isArray(ss)) return falhou();
      const list = ss as Session[];
      const grouped: Record<string, Movement[]> = {};

      if (list.length > 0) {
        const ids = list.map((s) => s.id);
        const { data: ms, error: me } = await supabase
          .from("cash_movements")
          .select(COLUNAS_DO_MOVIMENTO)
          .in("session_id", ids)
          .order("created_at", { ascending: false });
        if (!carga.vale()) return;
        // sem os movimentos, o saldo estimado e o esperado sairiam errados
        if (me || !Array.isArray(ms)) return falhou();
        (ms as Movement[]).forEach((m) => {
          (grouped[m.session_id] ||= []).push(m);
        });
      }
      const lidos = await pedidoDosTurnos;
      if (!carga.vale()) return;
      // o caixa recebido e não conferido só aparece nos turnos: sem eles e sem caixa aberto na lista, não dá para saber
      if (!lidos && !list.some((s) => s.status === "open")) return falhou();
      carga.gravar({ sessions: list, movements: grouped, turnos: lidos });
      setErroLeitura(null);
      setLoading(false);
    } catch {
      // falha de rede (promessa rejeitada): o mesmo estado desconhecido
      if (carga.vale()) falhou();
    }
  }, [shop, iniciar, emVigor]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const turnos = turnosLidos ?? SEM_TURNOS;
  const openSession = sessions.find((s) => s.status === "open");
  const turnoDe = new Map(turnos.turnos.map((turno) => [turno.id, turno]));
  // recebi e ainda não contei: o cartão desse caixa traria o valor de quem passou
  const aConferir = turnos.turnos.find((turno) => turno.meu && turno.aguarda && turno.aberto);
  const visiveis = sessions.filter((s) => s.id !== aConferir?.id);

  const turnoDoAviso = avisoDialog ? turnoDe.get(avisoDialog) : undefined;
  const turnoDoFechamento = closeDialog ? turnoDe.get(closeDialog) : undefined;
  const pedirFechamento = (id: string) =>
    turnoDe.get(id)?.aguarda ? setAvisoDialog(id) : setCloseDialog(id);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Abrir e fechar caixa</h1>
          <p className="text-sm text-muted-foreground">
            Abertura, sangrias, suprimentos e fechamento do caixa.
            {emSuporte() ? ` ${OBSERVACAO_OCULTA}.` : ""}
          </p>
        </div>

        {/* só com a lista confirmada: sem saber se há caixa aberto, não oferece abrir outro */}
        {!loading && !lendoLoja && !leituraFalhou && !openSession && !aConferir && (
          <Button onClick={() => setOpenDialog(true)}>
            <Unlock className="h-4 w-4 mr-2" />
            Abrir caixa
          </Button>
        )}
      </div>

      {loading || lendoLoja ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : leituraFalhou ? (
        <AvisoDeErro
          mensagem="Não foi possível conferir as sessões de caixa. Tente de novo antes de abrir, lançar ou fechar o caixa."
          onTentar={() => void reload()}
        />
      ) : sessions.length === 0 && !aConferir ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhuma sessão registrada ainda.
        </Card>
      ) : (
        <div className="space-y-4">
          {!turnosLidos && !emSuporte() && (
            <AvisoDeErro
              mensagem="Não foi possível carregar os motivos e as observações. Tente de novo."
              onTentar={() => void reload()}
            />
          )}
          {aConferir && (
            <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
              <p className="text-sm">
                {nomeOu(aConferir.passado_por)} passou o caixa para você. Conte o dinheiro para
                conferir.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  className="min-h-11"
                  onClick={() => pedirFechamento(aConferir.id)}
                >
                  <Lock className="h-4 w-4 mr-1" />
                  Fechar caixa
                </Button>
                <Button className="min-h-11" onClick={() => setConferirDialog(aConferir.id)}>
                  Conferir o caixa
                </Button>
              </div>
            </Card>
          )}
          {visiveis.map((s, i) => {
            const ms = movements[s.id] ?? [];
            const suprimentos = ms
              .filter((m) => m.kind === "suprimento")
              .reduce((a, b) => a + b.amount_cents, 0);
            const sangrias = ms
              .filter((m) => m.kind === "sangria")
              .reduce((a, b) => a + b.amount_cents, 0);
            const turno = turnoDe.get(s.id);
            const anterior = i > 0 ? turnoDe.get(visiveis[i - 1]!.id) : undefined;
            const dia =
              turno && turno.dia !== anterior?.dia
                ? turnos.dias.find((d) => d.dia === turno.dia)
                : undefined;

            return (
              <Fragment key={s.id}>
                {dia && <SomaDoDia dia={dia} />}
                <Card className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Badge variant={s.status === "open" ? "default" : "secondary"}>
                        {s.status === "open" ? "Aberta" : "Fechada"}
                      </Badge>
                      <span className="text-sm text-muted-foreground">
                        {formatDateTimeLocal(s.opened_at, relogioDaLoja(shop))}
                        {s.closed_at
                          ? ` até ${formatDateTimeLocal(s.closed_at, relogioDaLoja(shop))}`
                          : ""}
                      </span>
                    </div>
                    {s.status === "open" && (
                      <div className="flex flex-wrap gap-2">
                        {turno?.aguarda && turnos.gestao && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setConferirDialog(s.id)}
                          >
                            Conferir o caixa
                          </Button>
                        )}
                        {turno && turno.pode_receber.length > 0 && (
                          <Button size="sm" variant="outline" onClick={() => setPassarDialog(s.id)}>
                            Passar o turno
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setMovDialog({ sessionId: s.id })}
                        >
                          <Plus className="h-4 w-4 mr-1" />
                          Movimentação
                        </Button>
                        <Button size="sm" onClick={() => pedirFechamento(s.id)}>
                          <Lock className="h-4 w-4 mr-1" />
                          Fechar caixa
                        </Button>
                      </div>
                    )}
                  </div>

                  {turno && <TurnoDaSessao turno={turno} />}

                  <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-sm">
                    {/* o valor de quem passou: numa tela dividida, quem ainda vai contar o leria */}
                    <Metric
                      label="Abertura"
                      value={
                        s.status === "open" && s.aguarda_conferencia ? null : s.opening_amount_cents
                      }
                    />
                    <Metric label="Suprimentos" value={suprimentos} positive />
                    <Metric label="Sangrias" value={-sangrias} />
                    {/* só no histórico: no caixa aberto entregaria o esperado antes da contagem */}
                    {s.status === "closed" && (
                      <>
                        <Metric label="Esperado" value={s.expected_amount_cents} />
                        <Metric label="Contado" value={s.closing_amount_cents} />
                        <Metric label="Diferença" value={s.difference_cents} bold />
                      </>
                    )}
                  </div>

                  {ms.length > 0 && (
                    <div className="border-t border-border pt-2 space-y-1">
                      <div className="text-xs font-medium text-muted-foreground mb-1">
                        Movimentações
                      </div>
                      {emSuporte() && (
                        <p className="text-xs text-muted-foreground">{MOTIVO_OCULTO}</p>
                      )}
                      {ms.map((m) => (
                        <div key={m.id} className="flex items-center justify-between text-sm py-1">
                          <div className="flex items-center gap-2 min-w-0">
                            {m.kind === "suprimento" ? (
                              <ArrowUpCircle className="h-4 w-4 text-status-sucesso-fg shrink-0" />
                            ) : (
                              <ArrowDownCircle className="h-4 w-4 text-destructive shrink-0" />
                            )}
                            <span className="capitalize">{m.kind}</span>
                            {turno?.motivos?.[m.id] && (
                              <span className="text-muted-foreground truncate">
                                {turno.motivos[m.id]}
                              </span>
                            )}
                          </div>
                          <span
                            className={
                              m.kind === "suprimento"
                                ? "text-status-sucesso-fg font-medium"
                                : "text-destructive font-medium"
                            }
                          >
                            {m.kind === "suprimento" ? "+" : "−"}
                            {formatMoney(m.amount_cents / 100)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {turno?.observacao && (
                    <p className="text-xs text-muted-foreground border-t border-border pt-2">
                      {turno.observacao}
                    </p>
                  )}
                </Card>
              </Fragment>
            );
          })}
        </div>
      )}

      {shop && (
        <AbrirOCaixa
          open={openDialog}
          onOpenChange={setOpenDialog}
          shopId={shop.id}
          onSaved={reload}
        />
      )}
      {movDialog && (
        <MovementDialog
          sessionId={movDialog.sessionId}
          onClose={() => setMovDialog(null)}
          onSaved={reload}
        />
      )}
      {passarDialog && (
        <PassarOTurno
          key={passarDialog}
          sessaoId={passarDialog}
          pessoas={turnoDe.get(passarDialog)?.pode_receber ?? []}
          onFechar={() => setPassarDialog(null)}
          onMudou={() => void reload()}
        />
      )}
      {conferirDialog && (
        <ConferirOCaixa
          key={conferirDialog}
          sessaoId={conferirDialog}
          onFechar={() => setConferirDialog(null)}
          onMudou={() => void reload()}
        />
      )}
      {avisoDialog && turnoDoAviso && (
        <FecharSemConferir
          turno={turnoDoAviso}
          podeConferir={turnoDoAviso.meu || turnos.gestao}
          onVoltar={() => setAvisoDialog(null)}
          onConferir={() => {
            setConferirDialog(avisoDialog);
            setAvisoDialog(null);
          }}
          onSeguir={() => {
            setCloseDialog(avisoDialog);
            setAvisoDialog(null);
          }}
        />
      )}
      {closeDialog && shop && (
        <CloseSessionDialog
          key={closeDialog}
          sessionId={closeDialog}
          observacao={turnoDoFechamento?.observacao ?? null}
          semPrevia={!!turnoDoFechamento?.meu && turnoDoFechamento.aguarda}
          fuso={shop.timezone}
          onClose={() => setCloseDialog(null)}
          onSaved={reload}
        />
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  bold,
  positive,
}: {
  label: string;
  /** nulo: o banco não guardou esse valor (nunca "R$ 0,00" no lugar) */
  value: number | null;
  bold?: boolean;
  positive?: boolean;
}) {
  const color =
    (value ?? 0) < 0 ? "text-destructive" : positive ? "text-status-sucesso-fg" : "text-foreground";
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`${bold ? "font-semibold" : ""} ${color}`}>
        {value === null ? "—" : formatMoney(value / 100)}
      </div>
    </div>
  );
}

function MovementDialog({
  sessionId,
  onClose,
  onSaved,
}: {
  sessionId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"sangria" | "suprimento">("sangria");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [despesa, setDespesa] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const { chaveDe } = useChaveDoPedido();

  const movimentoCents = centavosDoCampo(amount);
  const movimentoValido =
    movimentoCents !== null && Number.isFinite(movimentoCents) && movimentoCents > 0;

  async function submit() {
    if (!movimentoValido) {
      toast.error(
        movimentoCents !== null && Number.isNaN(movimentoCents)
          ? AVISO_FORMATO_REAIS
          : "Informe um valor maior que zero.",
      );
      return;
    }
    const cents = movimentoCents;
    if (kind === "sangria" && despesa === null) {
      toast.error("Diga se este dinheiro pagou uma despesa.");
      return;
    }
    if (kind === "sangria" && despesa) {
      const pago = reason.trim();
      if (!pago) {
        toast.error("Escreva o que foi pago.");
        return;
      }
      setSaving(true);
      const d = await lancarDespesaDoCaixa(sessionId, cents, pago, chaveDe([cents, pago]));
      setSaving(false);
      if (!d.ok) {
        // sem resposta, a janela fica: repetir com a mesma chave não tira duas vezes
        toast.error(d.mensagem);
        if (d.incerto) onSaved();
        return;
      }
      toast.success("Retirada registrada e lançada como despesa");
      onClose();
      onSaved();
      return;
    }
    setSaving(true);
    // a mesma chave num clique duplo ou num retry: o banco não lança duas vezes (chave-do-pedido.ts)
    const r = await movimentarCaixa(sessionId, kind, cents, reason, chaveDe([kind, cents, reason]));
    setSaving(false);
    if (!r.ok) {
      toast.error(r.mensagem);
      if (!r.atualizar) return;
      onClose();
      onSaved();
      return;
    }
    toast.success("Movimentação registrada");
    onClose();
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova movimentação</DialogTitle>
          <DialogDescription>
            Sangria retira dinheiro do caixa. Suprimento adiciona.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="caixa-movimento-tipo">Tipo</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as never)}>
              <SelectTrigger id="caixa-movimento-tipo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sangria">Sangria (saída)</SelectItem>
                <SelectItem value="suprimento">Suprimento (entrada)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="caixa-movimento-valor">Valor (R$)</Label>
            <CampoDeReais
              id="caixa-movimento-valor"
              value={amount}
              onValueChange={setAmount}
              dicaQuandoVazio="Digite um valor maior que zero."
              autoFocus
            />
          </div>
          <div>
            <Label htmlFor="caixa-movimento-motivo">Motivo</Label>
            <Input
              id="caixa-movimento-motivo"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex: troco, pagamento fornecedor..."
            />
          </div>
          {kind === "sangria" && (
            <SimOuNao
              pergunta="Este dinheiro pagou uma despesa?"
              dica="Se sim, ela já entra em Entradas e saídas. Não lance de novo."
              valor={despesa}
              onEscolher={setDespesa}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={saving || !movimentoValido}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Quanto se espera pela prévia do servidor antes de seguir sem ela. */
const PRAZO_DA_PREVIA_MS = 8_000;

/** Uma conta da prévia, com a hora em que foi pedida (para dizer de quando é). */
type ContaDaPrevia = { centavos: number; consultadoEm: Date };

function CloseSessionDialog({
  sessionId,
  observacao,
  semPrevia,
  fuso,
  onClose,
  onSaved,
}: {
  sessionId: string;
  observacao: string | null;
  /** quem recebeu e não conferiu fecha sem ver o esperado antes: o banco recusa a contagem dela */
  semPrevia: boolean;
  fuso: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  // O esperado mostrado vem do SERVIDOR, e só em resposta à contagem (brizu_contar_caixa, que a
  // registra, migração 20261124003539), pela MESMA conta que o fechamento grava
  // (private.brizu_esperado_do_caixa): abertura + entradas/saídas em dinheiro + suprimentos − sangrias.
  // Antes a tela somava no navegador e, como os lançamentos financeiros só são lidos pela dona,
  // para admin, gerente e recepção a prévia saía sem as vendas em dinheiro (R59 item 14). Quem
  // fecha e grava o esperado de verdade continua sendo dz23_close_cash_session, numa transação
  // com a sessão travada: um movimento lançado em outra aba entra no cálculo dela.
  // só existe depois de lido: sem a resposta do servidor não há esperado (nunca uma conta parcial).
  // A conta envelhece se entrar movimento depois: a tela diz de quando ela é ("consultado às
  // HH:MM", no fuso da loja), deixa buscar de novo ("Atualizar") e avisa quando o número mudou.
  // "anterior" só existe quando a conta nova deu outro número (aviso "o esperado mudou")
  const [contas, setContas] = useState<{
    atual: ContaDaPrevia | null;
    anterior: ContaDaPrevia | null;
  }>({ atual: null, anterior: null });
  const conta = contas.atual;
  const contaAnterior = contas.anterior;
  const esperado = conta?.centavos ?? null;
  // contagem às cegas: o campo vem vazio; "Conferir" trava o valor contado e só então
  // o esperado e a diferença aparecem
  const [closingAmount, setClosingAmount] = useState("");
  const [conferido, setConferido] = useState(false);
  const [notes, setNotes] = useState(observacao ?? "");
  const [saving, setSaving] = useState(false);
  // "atualizando": uma conta foi pedida (se já havia outra na tela, ela fica, com a hora dela)
  const [previa, setPrevia] = useState<"parada" | "atualizando" | "ok" | FalhaDaPrevia>("parada");
  // só a resposta do último pedido vale (um "Atualizar" lento não sobrescreve um mais novo)
  const pedidoAtual = useRef(0);

  const closingCents = centavosDoCampo(closingAmount);
  const fechamentoValido =
    closingCents !== null && Number.isFinite(closingCents) && closingCents >= 0;
  // a primeira resposta ainda não veio: fechar agora esconderia a diferença de quem acabou de contar
  const esperandoAPrimeira = previa === "atualizando" && !conta;
  const difference =
    conferido && fechamentoValido && esperado !== null ? closingCents - esperado : null;

  async function lerPrevia() {
    if (!fechamentoValido) return;
    const pedido = ++pedidoAtual.current;
    const vale = () => pedido === pedidoAtual.current;
    // a hora do pedido: a conta do servidor é feita depois dela, então nunca parece mais nova
    const consultadoEm = new Date();
    setPrevia("atualizando");
    // leitura que trava não pode prender o fechamento: passado o prazo, segue sem a conta nova
    // (a anterior, se houver, fica com a hora dela) e com a ressalva
    // (se a resposta deste pedido chegar depois do prazo, ela ainda vale e preenche a conta)
    const prazo = setTimeout(() => {
      if (vale()) setPrevia((atual) => (atual === "atualizando" ? "falhou" : atual));
    }, PRAZO_DA_PREVIA_MS);
    try {
      const { data, error } = await contarCaixa(sessionId, closingCents);
      if (!vale()) return;
      if (error) {
        setPrevia(tipoDaFalhaDaPrevia(error));
        return;
      }
      // recusa (caixa já fechado) ou resposta fora do esperado: não há conta
      const centavos = esperadoDaResposta(data);
      if (centavos === null) {
        setPrevia("falhou");
        return;
      }
      const nova: ContaDaPrevia = { centavos, consultadoEm };
      // "anterior" é a última conta com OUTRO número: atualizar de novo e receber o mesmo valor
      // não apaga o aviso de que ele mudou
      setContas(({ atual, anterior }) => ({
        atual: nova,
        anterior: atual && atual.centavos !== nova.centavos ? atual : anterior,
      }));
      setPrevia("ok");
    } catch (e) {
      // falha de rede (promessa rejeitada): sem conexão ou "não deu para conferir"
      if (vale()) setPrevia(tipoDaFalhaDaPrevia(e));
    } finally {
      clearTimeout(prazo);
    }
  }

  useEffect(
    () => () => {
      // fechar o diálogo descarta a resposta que ainda vier
      pedidoAtual.current += 1;
    },
    [],
  );

  async function submit() {
    if (!fechamentoValido) {
      toast.error(closingCents === null ? "Informe o valor conferido." : AVISO_FORMATO_REAIS);
      return;
    }
    setSaving(true);
    let data: unknown;
    let error: { message: string } | null;
    try {
      ({ data, error } = await supabase.rpc("dz23_close_cash_session", {
        _session_id: sessionId,
        _closing_amount_cents: closingCents,
        // sem texto, o banco guarda a que já existe: vazia só quando a pessoa apagou a que estava aqui
        _notes: notes.trim() || (observacao ? "" : undefined),
      }));
    } catch (e) {
      error = { message: e instanceof Error ? e.message : "falha de rede" };
    }
    setSaving(false);
    if (error) {
      // A resposta pode ter se perdido DEPOIS de o banco fechar o caixa: relê a
      // lista antes de deixar fechar de novo (PLANO-BRIZU 2.3i). Se o caixa
      // continuar aberto, ele volta à lista e pode ser fechado normalmente.
      const motivo = mensagemDeErroParaTela(error, "Não foi possível fechar o caixa.");
      toast.error(
        `${/[.!?]$/.test(motivo) ? motivo : `${motivo}.`} A lista será relida: confira se o caixa já foi fechado antes de tentar de novo.`,
      );
      onClose();
      onSaved();
      return;
    }
    // leitura única da resposta, a mesma do Financeiro (src/lib/financeiro/fechamento-de-caixa.ts)
    const r = lerRespostaDoFechamento(data);
    if (r.tipo === "recusado") {
      // observação longa: o operador corrige o texto no próprio diálogo
      if (r.motivo === "notes_too_long") {
        toast.error(r.mensagem);
        return;
      }
      // já fechado, não encontrado ou resposta que não deu para ler: o estado
      // do caixa é incerto -> relê a lista em vez de deixar tentar de novo
      toast.error(`${r.mensagem} A lista será relida.`);
      onClose();
      onSaved();
      return;
    }
    if (r.tipo === "fechado_sem_valores") {
      // fechado de verdade, mas sem os valores: nunca "diferença R$ 0,00"
      toast.warning(AVISO_FECHADO_SEM_VALORES);
    } else if (r.expectedCents !== esperado) {
      // O banco é a fonte: se entrou movimento depois da prévia, o valor dele vale.
      toast.success(
        `Caixa fechado. Esperado conferido no fechamento: ${formatMoney(r.expectedCents / 100)} (diferença ${formatMoney(r.differenceCents / 100)}).`,
      );
    } else {
      toast.success("Caixa fechado");
    }
    onClose();
    onSaved();
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fechar caixa</DialogTitle>
          <DialogDescription>
            {!conferido
              ? "Conte o dinheiro do caixa, digite o valor e toque em Conferir."
              : "Valor contado travado. Confira o esperado e a diferença antes de fechar."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {/* A região existe desde o início (vazia na contagem às cegas) para o leitor de tela
              anunciar a troca do valor sem tirar o foco de onde a pessoa está. */}
          <div aria-live="polite" aria-atomic="true" className="space-y-1 text-sm">
            {conferido && (
              <>
                {conta ? (
                  <p className="font-medium">
                    {rotuloDaPrevia(conta.centavos, conta.consultadoEm, fuso)}
                    {previa === "atualizando" ? " (atualizando…)" : ""}
                  </p>
                ) : null}
                {semPrevia ? (
                  <p>O banco calcula no fechamento e mostra a diferença em seguida.</p>
                ) : null}
                {!conta && previa === "atualizando" ? <p>Conferindo o esperado…</p> : null}
                {conta ? (
                  <div key={conta.consultadoEm.getTime()}>
                    <GorjetasNoCaixa sessao={sessionId} />
                    <AdiantamentosNoCaixa sessao={sessionId} />
                  </div>
                ) : null}
                {/* fica enquanto houver conta anterior: uma atualização que falha depois não
                    apaga o registro de que o número mudou desde a contagem */}
                {conta && contaAnterior ? (
                  <p className="text-status-aviso-fg">
                    {avisoDeMudancaDaPrevia(
                      contaAnterior.centavos,
                      contaAnterior.consultadoEm,
                      fuso,
                    )}
                  </p>
                ) : null}
                {previa === "sem_permissao" ? (
                  <p>
                    {conta
                      ? "Você não tem permissão para atualizar o esperado deste caixa; o valor acima é o da hora indicada. O banco calcula no fechamento e mostra a diferença em seguida."
                      : "Você não tem permissão para ver o esperado deste caixa. O banco calcula no fechamento e mostra a diferença em seguida."}
                  </p>
                ) : null}
                {previa === "offline" ? (
                  <p>
                    {conta
                      ? "Sem conexão: o esperado acima não foi atualizado."
                      : "Sem conexão: não foi possível conferir o esperado agora. O banco calcula no fechamento e mostra a diferença em seguida."}
                  </p>
                ) : null}
                {previa === "falhou" ? (
                  <p>
                    {conta
                      ? "Não foi possível atualizar o esperado agora; o valor acima é o da hora indicada."
                      : "Não foi possível conferir o esperado agora. O banco calcula no fechamento e mostra a diferença em seguida."}
                  </p>
                ) : null}
              </>
            )}
          </div>
          {/* sem permissão e sem valor: não há o que atualizar. Com valor, o botão fica (como
              aria-disabled), para o foco não cair para fora se ele estava nele */}
          {conferido && !semPrevia && !(previa === "sem_permissao" && !conta) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 min-w-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
              // o nome acessível contém o texto visível (WCAG 2.5.3), para comando de voz
              aria-label={
                conta && (previa === "ok" || previa === "atualizando" || previa === "sem_permissao")
                  ? "Atualizar o esperado em caixa"
                  : "Tentar de novo: atualizar o esperado em caixa"
              }
              // aria-disabled, e não disabled: desabilitar o botão em foco joga o foco para fora
              aria-disabled={previa === "atualizando" || previa === "sem_permissao" || saving}
              onClick={() => {
                if (previa !== "atualizando" && previa !== "sem_permissao" && !saving)
                  void lerPrevia();
              }}
            >
              <RefreshCw
                className={previa === "atualizando" ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                aria-hidden="true"
              />
              {conta && (previa === "ok" || previa === "atualizando" || previa === "sem_permissao")
                ? "Atualizar"
                : "Tentar de novo"}
            </Button>
          ) : null}
          <div>
            <Label htmlFor="caixa-fechamento-valor">Valor conferido (R$)</Label>
            <CampoDeReais
              id="caixa-fechamento-valor"
              value={closingAmount}
              dicaQuandoVazio="Digite o valor contado no caixa."
              onValueChange={setClosingAmount}
              readOnly={conferido}
              autoFocus
            />
          </div>
          <div className="text-sm">
            Diferença:{" "}
            <span
              className={
                difference === null
                  ? "font-medium"
                  : difference < 0
                    ? "text-destructive font-medium"
                    : difference > 0
                      ? "text-status-sucesso-fg font-medium"
                      : "font-medium"
              }
            >
              {difference === null ? "—" : formatMoney(difference / 100)}
            </span>
          </div>
          <div>
            <Label htmlFor="caixa-fechamento-obs">
              {difference ? "Quer explicar a diferença?" : "Observações"}
            </Label>
            <Textarea
              id="caixa-fechamento-obs"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          {conferido ? (
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                pedidoAtual.current += 1;
                setPrevia("parada");
                setContas({ atual: null, anterior: null });
                setClosingAmount("");
                setConferido(false);
              }}
            >
              Contar de novo
            </Button>
          ) : (
            <Button
              variant="secondary"
              disabled={!fechamentoValido}
              onClick={() => {
                setConferido(true);
                if (!semPrevia) void lerPrevia();
              }}
            >
              Conferir
            </Button>
          )}
          <Button onClick={submit} disabled={saving || !conferido || esperandoAPrimeira}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Fechar caixa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
