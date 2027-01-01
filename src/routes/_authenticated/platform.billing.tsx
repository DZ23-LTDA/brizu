import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  listCasosDoTesteGratis,
  listOverrides,
  listShopsForBilling,
  createOverride,
  revokeOverride,
  billingDashboard,
  cobrancasDeQuemSaiu,
  listPlanosDesfeitos,
} from "@/lib/plataforma/billing-override.functions";

export const Route = createFileRoute("/_authenticated/platform/billing")({
  component: BillingPage,
});

const MOTIVO_DO_CASO: Record<string, string> = {
  sem_teste: "Criado sem teste: a mesma conta ou o mesmo e-mail já usou",
  documento: "Teste encurtado para 3 dias: CNPJ ou CPF já usado em outro teste",
  telefone: "Teste liberado, mas o telefone já foi usado em outro: vale conferir",
};

const MOTIVO_DO_DESFEITO: Record<string, string> = {
  estorno_total: "Pagamento do cartão devolvido por inteiro",
  contestacao_aberta: "Contestação aberta no banco emissor",
  contestacao_perdida: "Contestação perdida",
  pix_estornado: "Pix devolvido por inteiro",
  perda_de_periodo_anterior: "Contestação perdida de um período anterior",
  pix_divergente: "Pix que não confere com a Woovi",
  contestacao_revertida: "Contestação revertida depois do cancelamento",
  contestacao_anterior: "Assinatura nova ligada a uma contestação perdida",
  devolucao_falhou: "Devolução de mensalidade que falhou",
  pix_devolvido_em_parte: "Pix devolvido em parte na Woovi",
};

function fmtCents(c: number) {
  return (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function BillingPage() {
  const qc = useQueryClient();
  const dashFn = useServerFn(billingDashboard);
  const listFn = useServerFn(listOverrides);
  const shopsFn = useServerFn(listShopsForBilling);
  const createFn = useServerFn(createOverride);
  const revokeFn = useServerFn(revokeOverride);

  const { data: dash } = useQuery({ queryKey: ["billing-dash"], queryFn: () => dashFn() });
  const { data: overrides } = useQuery({
    queryKey: ["billing-overrides"],
    queryFn: () => listFn(),
  });
  const casosFn = useServerFn(listCasosDoTesteGratis);
  const casos = useQuery({ queryKey: ["billing-casos-do-teste"], queryFn: () => casosFn() });
  const presasFn = useServerFn(cobrancasDeQuemSaiu);
  const presas = useQuery({ queryKey: ["billing-quem-saiu"], queryFn: () => presasFn() });
  const desfeitosFn = useServerFn(listPlanosDesfeitos);
  const desfeitos = useQuery({
    queryKey: ["billing-planos-desfeitos"],
    queryFn: () => desfeitosFn(),
  });
  const { data: shops } = useQuery({ queryKey: ["billing-shops"], queryFn: () => shopsFn() });

  const create = useMutation({
    mutationFn: (data: OverrideForm) => createFn({ data }),
    onSuccess: () => {
      toast.success("Override aplicado");
      qc.invalidateQueries({ queryKey: ["billing-overrides"] });
      qc.invalidateQueries({ queryKey: ["billing-dash"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const revoke = useMutation({
    mutationFn: (p: { id: string; reason: string }) => revokeFn({ data: p }),
    onSuccess: () => {
      toast.success("Concessão revogada");
      qc.invalidateQueries({ queryKey: ["billing-overrides"] });
      qc.invalidateQueries({ queryKey: ["billing-dash"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [pedido, setPedido] = useState<PedidoDeMotivo | null>(null);
  const pedirRevogacao = (o: OverrideRow) =>
    setPedido({
      titulo: `Revogar concessão: ${o.shops?.name ?? "estabelecimento"}`,
      explicacao:
        "O estabelecimento volta ao que paga de fato: a assinatura ou o Pix vigente; sem nenhum dos dois, o plano gratuito.",
      acao: "Revogar",
      destrutiva: true,
      confirmar: (reason) => revoke.mutate({ id: o.id, reason }),
    });

  const stats = dash?.stats;

  const [preset, setPreset] = useState<Partial<OverrideForm> | null>(null);
  const [dlgOpen, setDlgOpen] = useState(false);
  const openPreset = (p: Partial<OverrideForm>) => {
    setPreset(p);
    setDlgOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold">Cobrança: ajuste manual</h1>
          <p className="text-sm text-muted-foreground">
            Gestão manual de assinaturas (super_admin)
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              openPreset({
                action: "grant",
                source: "manual",
                new_plan: "pro",
                reason: "Liberação manual",
              })
            }
          >
            Liberar acesso
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              openPreset({
                action: "lifetime",
                source: "lifetime",
                new_plan: "pro",
                reason: "Isenção vitalícia",
              })
            }
          >
            Isentar (vitalício)
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              openPreset({
                action: "courtesy",
                source: "partner",
                new_plan: "pro",
                amount_cents: 0,
                reason: "Desconto manual",
              })
            }
          >
            Desconto manual
          </Button>
          <NewOverrideDialog
            shops={shops?.items ?? []}
            onSubmit={(d) => create.mutate(d)}
            loading={create.isPending}
            open={dlgOpen}
            onOpenChange={setDlgOpen}
            preset={preset}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Stat label="Clientes Ativos" value={stats?.activeClients ?? "—"} />
        <Stat label="Trials" value={stats?.trials ?? "—"} />
        <Stat label="PIX" value={stats?.pix ?? "—"} />
        <Stat label="Stripe" value={stats?.stripe ?? "—"} />
        <Stat label="MRR" value={stats ? fmtCents(stats.mrrCents) : "—"} />
        <Stat label="Receita Manual" value={stats ? fmtCents(stats.manualRevenueCents) : "—"} />
        <Stat label="Receita Stripe" value={stats ? fmtCents(stats.stripeRevenueCents) : "—"} />
        <Stat label="Overrides Ativos" value={stats?.overrideShops ?? "—"} />
      </div>

      {presas.isError && (
        <Card role="alert" className="p-4 text-sm">
          Não foi possível conferir se quem deixou de ser a dona ainda é cobrada. Recarregue a
          página.
        </Card>
      )}
      {!!presas.data?.items.length && (
        <Card role="alert" className="p-4 space-y-3 border-destructive">
          <div>
            <h2 className="font-semibold">Cobrança de quem deixou de ser a dona</h2>
            <p className="text-sm text-muted-foreground">
              A Stripe não confirmou o encerramento. O sistema tenta de novo sozinho. Se não puder
              esperar, abra o código abaixo na Stripe, cancele a assinatura (ou expire a sessão) e
              anule a fatura em aberto: o aviso some na próxima conferência.
            </p>
          </div>
          <ul className="space-y-2 text-sm">
            {presas.data.items.map((p) => (
              <li key={p.referencia} className="break-words">
                <span className="font-medium">{p.loja ?? "Estabelecimento apagado"}</span>
                {" · "}
                <code>{p.referencia}</code>
                {p.ambiente === "sandbox" && " (teste)"}
                {` · ${p.tentativas} ${p.tentativas === 1 ? "tentativa" : "tentativas"} desde `}
                {new Date(p.criada_em).toLocaleString("pt-BR")}
                {p.ultimo_erro && ` · último erro: ${p.ultimo_erro}`}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {desfeitos.isError && (
        <Card role="alert" className="p-4 text-sm">
          Não foi possível conferir os pagamentos devolvidos ou contestados. Recarregue a página.
        </Card>
      )}
      {!!desfeitos.data?.items.length && (
        <Card className="p-4 space-y-3">
          <div>
            <h2 className="font-semibold">Pagamento do plano devolvido ou contestado</h2>
            <p className="text-sm text-muted-foreground">
              Quando é o período atual, o acesso cai na hora, e nenhum dado é apagado. Se a
              devolução foi uma cortesia, conceda um plano para o estabelecimento continuar. De
              período anterior, nada muda para o estabelecimento.
            </p>
          </div>
          <ul className="divide-y divide-border">
            {desfeitos.data.items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 text-sm">
                  <div className="font-medium">{d.loja ?? "Estabelecimento apagado"}</div>
                  <div>
                    {MOTIVO_DO_DESFEITO[d.motivo] ?? d.motivo}
                    {d.semPlano ? " · sem plano agora" : " · com plano agora"}
                  </div>
                  {d.detalhe && <div>{d.detalhe}</div>}
                  {d.cancelamentoPendente && (
                    <div role="alert" className="break-words text-destructive">
                      A Stripe não confirmou o cancelamento de <code>{d.assinatura}</code>, e o
                      cartão ainda pode ser cobrado. O sistema tenta de novo todo dia. Se não puder
                      esperar, cancele a assinatura na Stripe.
                      {d.erro && ` Último erro: ${d.erro}`}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {new Date(d.em).toLocaleString("pt-BR")}
                  </div>
                </div>
                {d.shopId && d.semPlano && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Conceder plano a ${d.loja}`}
                    onClick={() =>
                      openPreset({
                        shop_id: d.shopId!,
                        action: "courtesy",
                        source: "partner",
                        reason: "Cortesia depois de devolver o pagamento",
                      })
                    }
                  >
                    Conceder plano
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Tabs defaultValue="overrides">
        <TabsList>
          <TabsTrigger value="overrides">Overrides</TabsTrigger>
          <TabsTrigger value="audit">Auditoria</TabsTrigger>
          <TabsTrigger value="teste">Teste grátis</TabsTrigger>
          <TabsTrigger value="devolver">Devolver mensalidade</TabsTrigger>
        </TabsList>
        <TabsContent value="overrides">
          <Card className="p-4">
            <div className="space-y-2">
              {(overrides?.items ?? [])
                .filter((o) => o.active)
                .map((o) => (
                  <OverrideRow key={o.id} o={o} onRevoke={() => pedirRevogacao(o)} />
                ))}
              {!(overrides?.items ?? []).some((o) => o.active) && (
                <p className="text-sm text-muted-foreground text-center py-8">
                  Nenhum override ativo
                </p>
              )}
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="audit">
          <Card className="p-4">
            <div className="space-y-2">
              {(overrides?.items ?? []).map((o) => (
                <OverrideRow key={o.id} o={o} onRevoke={() => pedirRevogacao(o)} compact />
              ))}
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="teste">
          <Card className="p-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              O teste grátis vale uma vez por responsável. Quando a pessoa provar que houve engano,
              conceda um novo período.
            </p>
            {casos.isPending ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Carregando…</p>
            ) : casos.isError ? (
              <div role="alert" className="space-y-2 py-8 text-center text-sm">
                <p>Não foi possível carregar os casos.</p>
                <Button size="sm" variant="outline" onClick={() => casos.refetch()}>
                  Tentar de novo
                </Button>
              </div>
            ) : casos.data.items.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Nenhum caso para conferir
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {casos.data.items.map((c) => (
                  <li
                    key={`${c.id}-${c.motivo}`}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <div className="font-medium">{c.name}</div>
                      <div className="text-sm">{MOTIVO_DO_CASO[c.motivo] ?? c.motivo}</div>
                      <div className="text-xs text-muted-foreground">
                        {new Date(c.criado_em).toLocaleString("pt-BR")}
                        {c.trial_ends_at
                          ? ` · teste até ${new Date(c.trial_ends_at).toLocaleDateString("pt-BR")}`
                          : " · sem período de teste"}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Conceder teste a ${c.name}`}
                      onClick={() =>
                        openPreset({
                          shop_id: c.id,
                          action: "trial",
                          source: "trial",
                          reason: "Teste concedido após conferência",
                        })
                      }
                    >
                      Conceder teste
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabsContent>
        <TabsContent value="devolver">
          <DevolverMensalidade lojas={shops?.items ?? []} />
        </TabsContent>
      </Tabs>
      <PedirMotivo pedido={pedido} fechar={() => setPedido(null)} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-2xl font-bold mt-1">{value}</div>
    </Card>
  );
}

type OverrideRow = Awaited<ReturnType<typeof listOverrides>>["items"][number];

function OverrideRow({
  o,
  onRevoke,
  compact,
}: {
  o: OverrideRow;
  onRevoke: () => void;
  compact?: boolean;
}) {
  return (
    <div className="flex items-center justify-between border-b border-border last:border-0 py-2">
      <div className="flex-1">
        <div className="font-medium">{o.shops?.name ?? o.shop_id}</div>
        <div className="text-xs text-muted-foreground">
          {o.old_plan ?? "—"} → <span className="font-medium">{o.new_plan}</span> · {o.action}
          {o.reason ? ` · ${o.reason}` : ""}
        </div>
        <div className="text-xs text-muted-foreground">
          {new Date(o.granted_at).toLocaleString("pt-BR")}
          {o.expires_at
            ? ` · expira ${new Date(o.expires_at).toLocaleDateString("pt-BR")}`
            : " · vitalício"}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Badge variant="outline">{rotulo(ORIGEM_DO_ACESSO, o.source)}</Badge>
        {o.amount_cents > 0 && <Badge>{fmtCents(o.amount_cents)}</Badge>}
        <Badge variant={o.active ? "default" : "secondary"}>
          {o.active ? "ativo" : "revogado"}
        </Badge>
        {o.active && !compact && (
          <Button size="sm" variant="ghost" onClick={onRevoke}>
            Revogar
          </Button>
        )}
      </div>
    </div>
  );
}

import { DevolverMensalidade } from "@/components/platform/devolver-mensalidade";
import { PedirMotivo, type PedidoDeMotivo } from "@/components/platform/pedir-motivo";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import type { Source, Action } from "@/lib/plataforma/billing-override.functions";
import { rotulo, PLANO, ORIGEM_DO_ACESSO, ACAO_DE_COBRANCA } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
type OverrideForm = {
  shop_id: string;
  new_plan: (typeof TIERS)[number];
  source: Source;
  action: Action;
  reason: string;
  amount_cents: number;
  expires_at: string;
};

const DEFAULT_FORM: OverrideForm = {
  shop_id: "",
  new_plan: "pro",
  source: "manual",
  action: "grant",
  reason: "",
  amount_cents: 0,
  expires_at: "",
};

function NewOverrideDialog({
  shops,
  onSubmit,
  loading,
  open: openProp,
  onOpenChange,
  preset,
}: {
  shops: Array<{ id: string; name: string; plan: string | null }>;
  onSubmit: (d: OverrideForm) => void;
  loading: boolean;
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  preset?: Partial<OverrideForm> | null;
}) {
  const [openInternal, setOpenInternal] = useState(false);
  const open = openProp ?? openInternal;
  const setOpen = (o: boolean) => {
    if (onOpenChange) onOpenChange(o);
    else setOpenInternal(o);
  };

  const [form, setForm] = useState<OverrideForm>(DEFAULT_FORM);

  // Apply preset whenever it changes and dialog opens
  useEffect(() => {
    if (open && preset) setForm({ ...DEFAULT_FORM, ...preset });
  }, [open, preset]);

  const submit = () => {
    if (!form.shop_id) return toast.error("Selecione uma empresa");
    onSubmit({
      ...form,
      amount_cents: Number(form.amount_cents) || 0,
      expires_at: form.expires_at,
    });
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {openProp === undefined && (
        <DialogTrigger asChild>
          <Button>Novo Override</Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Novo Override de Assinatura</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Empresa</Label>
            <Select value={form.shop_id} onValueChange={(v) => setForm({ ...form, shop_id: v })}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {shops.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} ({rotulo(PLANO, s.plan)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Ação</Label>
              <Select
                value={form.action}
                onValueChange={(v) => setForm({ ...form, action: v as Action })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[
                    "grant",
                    "block",
                    "change_plan",
                    "trial",
                    "courtesy",
                    "lifetime",
                    "renew",
                    "cancel",
                  ].map((a) => (
                    <SelectItem key={a} value={a}>
                      {rotulo(ACAO_DE_COBRANCA, a)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Origem</Label>
              <Select
                value={form.source}
                onValueChange={(v) => setForm({ ...form, source: v as Source })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["stripe", "pix", "cash", "manual", "partner", "lifetime", "trial"].map((s) => (
                    <SelectItem key={s} value={s}>
                      {rotulo(ORIGEM_DO_ACESSO, s)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="concessao-plano">Novo plano</Label>
              <Select
                value={form.new_plan}
                onValueChange={(v) => setForm({ ...form, new_plan: v as OverrideForm["new_plan"] })}
              >
                <SelectTrigger id="concessao-plano">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIERS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {rotulo(PLANO, p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Valor (centavos)</Label>
              <Input
                type="number"
                value={form.amount_cents}
                onChange={(e) => setForm({ ...form, amount_cents: Number(e.target.value) })}
              />
            </div>
          </div>
          <div>
            <Label>Expira em (opcional — vazio = vitalício)</Label>
            <Input
              type="date"
              value={form.expires_at}
              onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
            />
          </div>
          <div>
            <Label>Motivo</Label>
            <Input
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              placeholder="Ex: Cortesia parceiro X"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={loading}>
            Aplicar Override
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
