import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, ArrowUpCircle, ArrowDownCircle, Lock, Unlock } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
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
import { formatMoney } from "@/lib/comum/format";
import {
  AVISO_FECHADO_SEM_VALORES,
  lerRespostaDoFechamento,
} from "@/lib/financeiro/fechamento-de-caixa";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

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
  notes: string | null;
};

type Movement = {
  id: string;
  session_id: string;
  kind: "sangria" | "suprimento";
  amount_cents: number;
  reason: string | null;
  created_at: string;
};

type DadosDoCaixa = { sessions: Session[]; movements: Record<string, Movement[]> };
const SEM_CAIXA: DadosDoCaixa = { sessions: [], movements: {} };

function CaixaPage() {
  const { user } = useAuth();
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const [loading, setLoading] = useState(true);
  // sessões e movimentos presos à loja que os carregou (troca de loja não mostra
  // nem deixa mexer no caixa da anterior)
  const {
    dados: { sessions, movements },
    iniciar,
    emVigor,
  } = useDadosDaLoja<DadosDoCaixa>(shop?.id ?? null, SEM_CAIXA);
  const [openDialog, setOpenDialog] = useState(false);
  const [movDialog, setMovDialog] = useState<{ sessionId: string } | null>(null);
  const [closeDialog, setCloseDialog] = useState<Session | null>(null);
  // loja cuja leitura das sessões falhou: estado do caixa DESCONHECIDO
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const leituraFalhou = erroLeitura !== null && erroLeitura === (shop?.id ?? null);

  // trocou de loja: fecha abrir/lançar/fechar caixa, que apontam para a anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setOpenDialog(false);
    setMovDialog(null);
    setCloseDialog(null);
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
    try {
      const { data: ss, error: se } = await supabase
        .from("cash_register_sessions")
        .select("*")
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
          .select("*")
          .in("session_id", ids)
          .order("created_at", { ascending: false });
        if (!carga.vale()) return;
        // sem os movimentos, o saldo estimado e o esperado sairiam errados
        if (me || !Array.isArray(ms)) return falhou();
        (ms as Movement[]).forEach((m) => {
          (grouped[m.session_id] ||= []).push(m);
        });
      }
      carga.gravar({ sessions: list, movements: grouped });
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

  const openSession = sessions.find((s) => s.status === "open");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Sessões de caixa</h1>
          <p className="text-sm text-muted-foreground">
            Abertura, sangrias, suprimentos e fechamento do caixa.
          </p>
        </div>

        {/* só com a lista confirmada: sem saber se há caixa aberto, não oferece abrir outro */}
        {!loading && !lendoLoja && !leituraFalhou && !openSession && (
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
      ) : sessions.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhuma sessão registrada ainda.
        </Card>
      ) : (
        <div className="space-y-4">
          {sessions.map((s) => {
            const ms = movements[s.id] ?? [];
            const suprimentos = ms
              .filter((m) => m.kind === "suprimento")
              .reduce((a, b) => a + b.amount_cents, 0);
            const sangrias = ms
              .filter((m) => m.kind === "sangria")
              .reduce((a, b) => a + b.amount_cents, 0);
            const saldoEstimado = s.opening_amount_cents + suprimentos - sangrias;

            return (
              <Card key={s.id} className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Badge variant={s.status === "open" ? "default" : "secondary"}>
                      {s.status === "open" ? "Aberta" : "Fechada"}
                    </Badge>
                    <span className="text-sm text-muted-foreground">
                      {new Date(s.opened_at).toLocaleString("pt-BR")}
                      {s.closed_at ? ` até ${new Date(s.closed_at).toLocaleString("pt-BR")}` : ""}
                    </span>
                  </div>
                  {s.status === "open" && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setMovDialog({ sessionId: s.id })}
                      >
                        <Plus className="h-4 w-4 mr-1" />
                        Movimentação
                      </Button>
                      <Button size="sm" onClick={() => setCloseDialog(s)}>
                        <Lock className="h-4 w-4 mr-1" />
                        Fechar caixa
                      </Button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
                  <Metric label="Abertura" value={s.opening_amount_cents} />
                  <Metric label="Suprimentos" value={suprimentos} positive />
                  <Metric label="Sangrias" value={-sangrias} />
                  {/* só no histórico: no caixa aberto entregaria o esperado antes da contagem */}
                  {s.status === "closed" && (
                    <>
                      <Metric label="Saldo estimado" value={saldoEstimado} bold />
                      <Metric label="Diferença" value={s.difference_cents ?? 0} bold />
                    </>
                  )}
                </div>

                {ms.length > 0 && (
                  <div className="border-t border-border pt-2 space-y-1">
                    <div className="text-xs font-medium text-muted-foreground mb-1">
                      Movimentações
                    </div>
                    {ms.map((m) => (
                      <div key={m.id} className="flex items-center justify-between text-sm py-1">
                        <div className="flex items-center gap-2 min-w-0">
                          {m.kind === "suprimento" ? (
                            <ArrowUpCircle className="h-4 w-4 text-status-sucesso-fg shrink-0" />
                          ) : (
                            <ArrowDownCircle className="h-4 w-4 text-destructive shrink-0" />
                          )}
                          <span className="capitalize">{m.kind}</span>
                          {m.reason && (
                            <span className="text-muted-foreground truncate">{m.reason}</span>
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

                {s.notes && (
                  <p className="text-xs text-muted-foreground border-t border-border pt-2">
                    {s.notes}
                  </p>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {shop && user && (
        <OpenSessionDialog
          open={openDialog}
          onOpenChange={setOpenDialog}
          shopId={shop.id}
          userId={user.id}
          onSaved={reload}
        />
      )}
      {movDialog && shop && user && (
        <MovementDialog
          sessionId={movDialog.sessionId}
          shopId={shop.id}
          userId={user.id}
          onClose={() => setMovDialog(null)}
          onSaved={reload}
        />
      )}
      {closeDialog && shop && (
        <CloseSessionDialog
          key={closeDialog.id}
          session={closeDialog}
          shopId={shop.id}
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
  value: number;
  bold?: boolean;
  positive?: boolean;
}) {
  const color =
    value < 0 ? "text-destructive" : positive ? "text-status-sucesso-fg" : "text-foreground";
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`${bold ? "font-semibold" : ""} ${color}`}>{formatMoney(value / 100)}</div>
    </div>
  );
}

function OpenSessionDialog({
  open,
  onOpenChange,
  shopId,
  userId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  shopId: string;
  userId: string;
  onSaved: () => void;
}) {
  // começa VAZIO: abrir sem digitar não grava R$ 0,00 (caixa sem troco é "0,00", escrito)
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // vazio não vira R$ 0,00 adivinhado (caixa vazio é "0,00", escrito) e o ambíguo não grava
  const aberturaCents = centavosDoCampo(amount);
  const aberturaValida = aberturaCents !== null && Number.isFinite(aberturaCents);

  async function submit() {
    if (!aberturaValida) {
      toast.error(
        aberturaCents === null
          ? "Informe o valor de abertura (0,00 se o caixa abre vazio)."
          : AVISO_FORMATO_REAIS,
      );
      return;
    }
    setSaving(true);
    const cents = aberturaCents;
    const { error } = await supabase.from("cash_register_sessions").insert({
      shop_id: shopId,
      opened_by: userId,
      opening_amount_cents: cents,
      notes: notes || null,
      status: "open",
    });
    setSaving(false);
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      return;
    }
    toast.success("Caixa aberto");
    setAmount("");
    setNotes("");
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Abrir caixa</DialogTitle>
          <DialogDescription>Informe o valor inicial em caixa.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="caixa-abertura">Valor de abertura (R$)</Label>
            <CampoDeReais
              id="caixa-abertura"
              value={amount}
              onValueChange={setAmount}
              dicaQuandoVazio="Digite o valor em caixa (0,00 se abre sem troco)."
            />
          </div>
          <div>
            <Label htmlFor="caixa-abertura-obs">Observações</Label>
            <Textarea
              id="caixa-abertura-obs"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={saving || !aberturaValida}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Abrir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MovementDialog({
  sessionId,
  shopId,
  userId,
  onClose,
  onSaved,
}: {
  sessionId: string;
  shopId: string;
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"sangria" | "suprimento">("sangria");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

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
    setSaving(true);
    const { error } = await supabase.from("cash_movements").insert({
      shop_id: shopId,
      session_id: sessionId,
      kind,
      amount_cents: cents,
      reason: reason || null,
      created_by: userId,
    } as never);
    setSaving(false);
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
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

/** Quanto se espera pela leitura dos lançamentos antes de seguir sem ela. */
const PRAZO_DA_PREVIA_MS = 8_000;

function CloseSessionDialog({
  session,
  shopId,
  onClose,
  onSaved,
}: {
  session: Session;
  shopId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  // O esperado mostrado é uma prévia lida só desta sessão (a lista da tela junta
  // até 50 sessões e pode vir cortada), no mesmo critério do banco: abertura +
  // entradas/saídas em dinheiro + suprimentos − sangrias. Quem fecha e grava o
  // esperado de verdade é a RPC dz23_close_cash_session, numa transação com a
  // sessão travada: um movimento lançado em outra aba entra no cálculo dela.
  // só existe depois de lido inteiro: uma conta parcial (sem as vendas em dinheiro) enganaria
  const [esperado, setEsperado] = useState<number | null>(null);
  // contagem às cegas: o campo vem vazio; "Conferir" trava o valor contado e só então
  // o esperado e a diferença aparecem
  const [closingAmount, setClosingAmount] = useState("");
  const [conferido, setConferido] = useState(false);
  const [notes, setNotes] = useState(session.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [previa, setPrevia] = useState<"lendo" | "ok" | "falhou">("lendo");

  const closingCents = centavosDoCampo(closingAmount);
  const fechamentoValido =
    closingCents !== null && Number.isFinite(closingCents) && closingCents >= 0;
  // com a prévia ainda lendo, não há o que mostrar: "Conferir" espera
  const podeConferir = fechamentoValido && previa !== "lendo";
  const difference =
    conferido && fechamentoValido && esperado !== null ? closingCents - esperado : null;

  useEffect(() => {
    let cancelado = false;
    // leitura que trava não pode prender o fechamento: passado o prazo, segue sem o
    // esperado e com a ressalva (quem calcula o valor gravado é o banco)
    const prazo = setTimeout(() => {
      if (!cancelado) setPrevia((atual) => (atual === "lendo" ? "falhou" : atual));
    }, PRAZO_DA_PREVIA_MS);
    const ler = async () => {
      const [movs, entradas] = await Promise.all([
        supabase
          .from("cash_movements")
          .select("kind, amount_cents")
          .eq("session_id", session.id)
          .eq("shop_id", shopId),
        supabase
          .from("finance_entries")
          .select("kind, amount_cents")
          .eq("cash_session_id", session.id)
          .eq("shop_id", shopId)
          .eq("payment_method", "cash"),
      ]);
      if (cancelado) return;
      if (movs.error || entradas.error) {
        setPrevia("falhou");
        return;
      }
      const valor =
        session.opening_amount_cents +
        (entradas.data ?? []).reduce(
          (s, e) =>
            s + (e.kind === "income" ? e.amount_cents : e.kind === "expense" ? -e.amount_cents : 0),
          0,
        ) +
        (movs.data ?? []).reduce(
          (s, m) =>
            s +
            (m.kind === "suprimento" ? m.amount_cents : m.kind === "sangria" ? -m.amount_cents : 0),
          0,
        );
      setEsperado(valor);
      setPrevia("ok");
    };
    void ler()
      // falha de rede (promessa rejeitada) é o mesmo "não deu para conferir"
      .catch(() => {
        if (!cancelado) setPrevia("falhou");
      })
      .finally(() => clearTimeout(prazo));
    return () => {
      cancelado = true;
      clearTimeout(prazo);
    };
  }, [session.id, shopId, session.opening_amount_cents]);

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
        _session_id: session.id,
        _closing_amount_cents: closingCents,
        _notes: notes.trim() || undefined,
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
              ? fechamentoValido && previa === "lendo"
                ? "Conferindo os lançamentos…"
                : "Conte o dinheiro do caixa, digite o valor e toque em Conferir."
              : esperado !== null
                ? `Esperado em caixa: ${formatMoney(esperado / 100)}`
                : "Não foi possível conferir o esperado agora. O banco calcula no fechamento e mostra a diferença em seguida."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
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
            <Label htmlFor="caixa-fechamento-obs">Observações</Label>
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
                setClosingAmount("");
                setConferido(false);
              }}
            >
              Contar de novo
            </Button>
          ) : (
            <Button variant="secondary" disabled={!podeConferir} onClick={() => setConferido(true)}>
              Conferir
            </Button>
          )}
          <Button onClick={submit} disabled={saving || !conferido}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Fechar caixa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
