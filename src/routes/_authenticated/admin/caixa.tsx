import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, ArrowUpCircle, ArrowDownCircle, Lock, Unlock } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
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
import { formatMoney } from "@/lib/format";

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

function CaixaPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [movements, setMovements] = useState<Record<string, Movement[]>>({});
  const [openDialog, setOpenDialog] = useState(false);
  const [movDialog, setMovDialog] = useState<{ sessionId: string } | null>(null);
  const [closeDialog, setCloseDialog] = useState<Session | null>(null);

  const reload = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    const { data: ss, error: se } = await supabase
      .from("cash_register_sessions")
      .select("*")
      .eq("shop_id", shop.id)
      .order("opened_at", { ascending: false })
      .limit(50);
    if (se) toast.error(se.message);
    const list = (ss ?? []) as Session[];
    setSessions(list);

    if (list.length > 0) {
      const ids = list.map((s) => s.id);
      const { data: ms } = await supabase
        .from("cash_movements" as never)
        .select("*")
        .in("session_id", ids)
        .order("created_at", { ascending: false });
      const grouped: Record<string, Movement[]> = {};
      ((ms ?? []) as Movement[]).forEach((m) => {
        (grouped[m.session_id] ||= []).push(m);
      });
      setMovements(grouped);
    } else {
      setMovements({});
    }
    setLoading(false);
  }, [shop]);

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

        {!openSession && (
          <Button onClick={() => setOpenDialog(true)}>
            <Unlock className="h-4 w-4 mr-2" />
            Abrir caixa
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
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
                      {s.closed_at ? ` → ${new Date(s.closed_at).toLocaleString("pt-BR")}` : ""}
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
                  <Metric label="Saldo estimado" value={saldoEstimado} bold />
                  {s.status === "closed" && (
                    <Metric label="Diferença" value={s.difference_cents ?? 0} bold />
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
                            <ArrowUpCircle className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                          ) : (
                            <ArrowDownCircle className="h-4 w-4 text-destructive shrink-0" />
                          )}
                          <span className="capitalize">{m.kind}</span>
                          {m.reason && (
                            <span className="text-muted-foreground truncate">· {m.reason}</span>
                          )}
                        </div>
                        <span
                          className={
                            m.kind === "suprimento"
                              ? "text-emerald-700 dark:text-emerald-400 font-medium"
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
      {closeDialog && (
        <CloseSessionDialog
          session={closeDialog}
          expectedCents={
            closeDialog.opening_amount_cents +
            (movements[closeDialog.id] ?? [])
              .filter((m) => m.kind === "suprimento")
              .reduce((a, b) => a + b.amount_cents, 0) -
            (movements[closeDialog.id] ?? [])
              .filter((m) => m.kind === "sangria")
              .reduce((a, b) => a + b.amount_cents, 0)
          }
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
    value < 0
      ? "text-destructive"
      : positive
        ? "text-emerald-700 dark:text-emerald-400"
        : "text-foreground";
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
  const [amount, setAmount] = useState("0");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    const cents = Math.round(parseFloat(amount.replace(",", ".") || "0") * 100);
    const { error } = await supabase.from("cash_register_sessions").insert({
      shop_id: shopId,
      opened_by: userId,
      opening_amount_cents: cents,
      notes: notes || null,
      status: "open",
    });
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Caixa aberto");
    setAmount("0");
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
            <Label>Valor de abertura (R$)</Label>
            <Input
              type="number"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div>
            <Label>Observações</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={saving}>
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

  async function submit() {
    const cents = Math.round(parseFloat(amount.replace(",", ".") || "0") * 100);
    if (cents <= 0) {
      toast.error("Valor inválido");
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("cash_movements" as never).insert({
      shop_id: shopId,
      session_id: sessionId,
      kind,
      amount_cents: cents,
      reason: reason || null,
      created_by: userId,
    } as never);
    setSaving(false);
    if (error) {
      toast.error(error.message);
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
            <Label>Tipo</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as never)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sangria">Sangria (saída)</SelectItem>
                <SelectItem value="suprimento">Suprimento (entrada)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Valor (R$)</Label>
            <Input
              type="number"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <Label>Motivo</Label>
            <Input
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
          <Button onClick={submit} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CloseSessionDialog({
  session,
  expectedCents,
  onClose,
  onSaved,
}: {
  session: Session;
  expectedCents: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [closingAmount, setClosingAmount] = useState((expectedCents / 100).toFixed(2));
  const [notes, setNotes] = useState(session.notes ?? "");
  const [saving, setSaving] = useState(false);

  const closingCents = Math.round(parseFloat(closingAmount.replace(",", ".") || "0") * 100);
  const difference = closingCents - expectedCents;

  async function submit() {
    setSaving(true);
    const { error } = await supabase
      .from("cash_register_sessions")
      .update({
        status: "closed",
        closed_at: new Date().toISOString(),
        closing_amount_cents: closingCents,
        expected_amount_cents: expectedCents,
        difference_cents: difference,
        notes: notes || null,
      })
      .eq("id", session.id);
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Caixa fechado");
    onClose();
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fechar caixa</DialogTitle>
          <DialogDescription>
            Esperado em caixa: {formatMoney(expectedCents / 100)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Valor conferido (R$)</Label>
            <Input
              type="number"
              step="0.01"
              value={closingAmount}
              onChange={(e) => setClosingAmount(e.target.value)}
              autoFocus
            />
          </div>
          <div className="text-sm">
            Diferença:{" "}
            <span
              className={
                difference < 0
                  ? "text-destructive font-medium"
                  : difference > 0
                    ? "text-emerald-700 dark:text-emerald-400 font-medium"
                    : "font-medium"
              }
            >
              {formatMoney(difference / 100)}
            </span>
          </div>
          <div>
            <Label>Observações</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Fechar caixa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
