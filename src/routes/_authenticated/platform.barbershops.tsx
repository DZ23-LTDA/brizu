import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Table } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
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
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { ExternalLink, Store, MoreVertical, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  platformListShopsEnriched,
  platformToggleMarketplace,
  platformChangeShopOwner,
  platformDeleteShop,
} from "@/lib/plataforma/platform-centers.functions";
import {
  platformSuspendShop,
  platformReactivateShop,
  platformChangeShopPlan,
  platformImpersonateShopOwner,
} from "@/lib/plataforma/platform-shops.functions";
import { PedirMotivo, type PedidoDeMotivo } from "@/components/platform/pedir-motivo";
import {
  explicacaoDaOcultacao,
  explicacaoDaSuspensao,
} from "@/components/platform/avisos-das-medidas";
import { PLANOS_ANTIGOS, TIERS } from "@/lib/financeiro/billing/catalog";
import { rotulo, PLANO, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisarFeito } from "@/lib/plataforma/avisar-feito";

export const Route = createFileRoute("/_authenticated/platform/barbershops")({
  component: BarbershopsPage,
});

type Shop = {
  id: string;
  name: string;
  slug: string;
  cnpj: string | null;
  city: string | null;
  state: string | null;
  plan: string | null;
  plan_status: string | null;
  owner_id: string | null;
  marketplace_visible: boolean;
  suspensa_em: string | null;
  oculta_em: string | null;
  created_at: string;
  owner_email: string | null;
  owner_last_sign_in: string | null;
  professionals_count: number;
  clients_count: number;
  appointments_count: number;
  revenue_cents: number;
};

/** os planos que podem estar gravados, para filtrar; só os de TIERS são vendidos e podem ser dados */
const PLANS = ["free", ...TIERS, ...Object.keys(PLANOS_ANTIGOS)];
const STATUSES = ["active", "trialing", "past_due", "canceled"];

function BarbershopsPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(platformListShopsEnriched);
  const toggleMpFn = useServerFn(platformToggleMarketplace);
  const changeOwnerFn = useServerFn(platformChangeShopOwner);
  const deleteFn = useServerFn(platformDeleteShop);
  const suspendFn = useServerFn(platformSuspendShop);
  const reactivateFn = useServerFn(platformReactivateShop);
  const changePlanFn = useServerFn(platformChangeShopPlan);
  const imperFn = useServerFn(platformImpersonateShopOwner);

  const [filters, setFilters] = useState({ search: "", plan: "", status: "", city: "", state: "" });
  const queryKey = useMemo(() => ["platform-shops", filters], [filters]);
  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryKey,
    queryFn: () =>
      listFn({
        data: {
          search: filters.search || undefined,
          plan: filters.plan || undefined,
          status: filters.status || undefined,
          city: filters.city || undefined,
          state: filters.state || undefined,
        },
      }),
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ["platform-shops"] });

  const shops = (data?.items ?? []) as Shop[];

  const mTog = useMutation({
    mutationFn: (p: { shop_id: string; visible: boolean; reason?: string }) =>
      toggleMpFn({ data: p }),
    onSuccess: () => {
      toast.success("Vitrine de empresas atualizada");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const mSus = useMutation({
    mutationFn: (p: { shop_id: string; reason: string }) => suspendFn({ data: p }),
    onSuccess: () => {
      toast.success("Estabelecimento suspenso");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const mRea = useMutation({
    mutationFn: (id: string) => reactivateFn({ data: { shop_id: id } }),
    onSuccess: () => {
      toast.success("Suspensão desfeita");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [planDlg, setPlanDlg] = useState<Shop | null>(null);
  const [newPlan, setNewPlan] = useState<(typeof TIERS)[number]>("pro");
  const [planReason, setPlanReason] = useState("");
  const [pedido, setPedido] = useState<PedidoDeMotivo | null>(null);
  const mPlan = useMutation({
    mutationFn: (p: { shop_id: string; new_plan: (typeof TIERS)[number]; reason: string }) =>
      changePlanFn({ data: p }),
    onSuccess: () => {
      toast.success("Plano alterado");
      setPlanDlg(null);
      setPlanReason("");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [ownerDlg, setOwnerDlg] = useState<Shop | null>(null);
  const [ownerForm, setOwnerForm] = useState({ new_owner_id: "", reason: "" });
  const mOwner = useMutation({
    mutationFn: (p: { shop_id: string; new_owner_id: string; reason: string }) =>
      changeOwnerFn({ data: p }),
    onSuccess: (r) => {
      avisarFeito("Dono do estabelecimento trocado", r.registrado);
      setOwnerDlg(null);
      setOwnerForm({ new_owner_id: "", reason: "" });
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [delDlg, setDelDlg] = useState<Shop | null>(null);
  const [delReason, setDelReason] = useState("");
  const mDel = useMutation({
    mutationFn: (p: { shop_id: string; reason: string }) => deleteFn({ data: p }),
    onSuccess: () => {
      toast.success("Estabelecimento excluído");
      setDelDlg(null);
      setDelReason("");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [imperDlg, setImperDlg] = useState<Shop | null>(null);
  const [imperReason, setImperReason] = useState("");
  const mImp = useMutation({
    mutationFn: (p: { shop_id: string; reason: string }) => imperFn({ data: p }),
    onSuccess: (r) => {
      setImperDlg(null);
      setImperReason("");
      if (r.action_link) {
        navigator.clipboard.writeText(r.action_link).catch(() => {});
        toast.success(`Link gerado para ${r.email} (copiado)`);
        window.open(r.action_link, "_blank", "noopener,noreferrer");
      }
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const fmt = (cents: number) =>
    (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Store className="w-6 h-6" /> Empresas
          </h1>
          <p className="text-sm text-muted-foreground">
            Painel completo: suspender, trocar plano, marketplace e owner.
          </p>
        </div>
        <Badge variant="secondary">{shops.length} lojas</Badge>
      </div>

      {/* Filtros */}
      <Card className="p-3 grid grid-cols-2 md:grid-cols-5 gap-2">
        <Input
          placeholder="Buscar (nome, slug, CNPJ)"
          value={filters.search}
          onChange={(e) => setFilters({ ...filters, search: e.target.value })}
        />
        <Select
          value={filters.plan || "all"}
          onValueChange={(v) => setFilters({ ...filters, plan: v === "all" ? "" : v })}
        >
          <SelectTrigger aria-label="Filtrar por plano">
            <SelectValue placeholder="Plano" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos planos</SelectItem>
            {PLANS.map((p) => (
              <SelectItem key={p} value={p}>
                {rotulo(PLANO, p)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filters.status || "all"}
          onValueChange={(v) => setFilters({ ...filters, status: v === "all" ? "" : v })}
        >
          <SelectTrigger aria-label="Filtrar por situação">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos status</SelectItem>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {rotulo(SITUACAO_DO_PLANO, s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          placeholder="Cidade"
          value={filters.city}
          onChange={(e) => setFilters({ ...filters, city: e.target.value })}
        />
        <Input
          placeholder="UF"
          maxLength={2}
          value={filters.state}
          onChange={(e) => setFilters({ ...filters, state: e.target.value.toUpperCase() })}
        />
      </Card>

      {error && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}

      {isLoading ? (
        <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>
      ) : !data ? null : !shops.length ? (
        <Card className="p-6 text-sm text-muted-foreground">Nenhuma loja encontrada.</Card>
      ) : (
        <Card>
          {/* região que rola nomeada e alcançável pelo teclado (WCAG 2.1.1); a 1ª coluna (a loja) fica
              fixa à esquerda ao rolar, para o nome nunca sair da vista */}
          <Table rotuloDaRolagem="Lojas da plataforma">
            <thead className="bg-muted text-xs">
              <tr className="text-left">
                <th className="sticky left-0 z-[1] border-r border-border bg-muted p-2">
                  Nome / CNPJ
                </th>
                <th className="p-2">Local</th>
                <th className="p-2">Plano</th>
                <th className="p-2">Dono</th>
                <th className="p-2 text-right">Prof.</th>
                <th className="p-2 text-right">Clientes</th>
                <th className="p-2 text-right">Agend.</th>
                <th className="p-2 text-right">Receita</th>
                <th className="p-2">Vitrine</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {shops.map((s) => (
                <tr key={s.id} className="group border-t border-border hover:bg-muted/20">
                  <td className="sticky left-0 z-[1] border-r border-border bg-background p-2 group-hover:bg-[color-mix(in_oklab,var(--color-muted)_20%,var(--color-background))]">
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs text-muted-foreground">
                      /{s.slug} {s.cnpj ? `· ${s.cnpj}` : ""}
                    </div>
                  </td>
                  <td className="p-2 text-xs">
                    {[s.city, s.state].filter(Boolean).join("/") || "—"}
                  </td>
                  <td className="p-2">
                    <Badge variant="outline">{rotulo(PLANO, s.plan ?? "free")}</Badge>
                    <div className="text-xs text-muted-foreground mt-1">
                      {rotulo(SITUACAO_DO_PLANO, s.plan_status)}
                    </div>
                    {s.suspensa_em && <Badge variant="destructive">Suspenso</Badge>}
                  </td>
                  <td className="p-2 text-xs">
                    <div className="truncate max-w-[160px]">{s.owner_email ?? "—"}</div>
                    <div className="text-muted-foreground">
                      {s.owner_last_sign_in
                        ? `login ${new Date(s.owner_last_sign_in).toLocaleDateString("pt-BR")}`
                        : "nunca logou"}
                    </div>
                  </td>
                  <td className="p-2 text-right">{s.professionals_count}</td>
                  <td className="p-2 text-right">{s.clients_count}</td>
                  <td className="p-2 text-right">{s.appointments_count}</td>
                  <td className="p-2 text-right font-medium">{fmt(s.revenue_cents)}</td>
                  <td className="p-2">
                    {/* a chave é um botão, elemento rotulável: o rótulo dá a área de 44 px e o clique
                        nele aciona a chave uma vez só */}
                    <label className="inline-flex cursor-pointer items-center justify-center any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11">
                      <Switch
                        aria-label={`Permitir ${s.name} na vitrine`}
                        checked={!s.oculta_em}
                        onCheckedChange={(v) =>
                          v
                            ? mTog.mutate({ shop_id: s.id, visible: true })
                            : setPedido({
                                titulo: `Ocultar da vitrine: ${s.name}`,
                                explicacao: explicacaoDaOcultacao,
                                acao: "Ocultar",
                                confirmar: (reason) =>
                                  mTog.mutate({ shop_id: s.id, visible: false, reason }),
                              })
                        }
                      />
                    </label>
                    <div className="text-xs text-muted-foreground">
                      {s.oculta_em
                        ? "Oculto pela plataforma"
                        : s.marketplace_visible
                          ? "Na vitrine"
                          : "Fora da vitrine"}
                    </div>
                  </td>
                  <td className="p-2">
                    <div className="flex items-center gap-1">
                      <Button
                        asChild
                        size="icon"
                        variant="ghost"
                        title="Página pública"
                        aria-label={`Abrir a página pública de ${s.name}`}
                      >
                        <Link to="/$slug" params={{ slug: s.slug }}>
                          <ExternalLink className="w-4 h-4" aria-hidden="true" />
                        </Link>
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="icon" variant="ghost" aria-label={`Ações de ${s.name}`}>
                            <MoreVertical className="w-4 h-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {s.suspensa_em ? (
                            <DropdownMenuItem onClick={() => mRea.mutate(s.id)}>
                              Desfazer suspensão
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onClick={() =>
                                setPedido({
                                  titulo: `Suspender: ${s.name}`,
                                  explicacao: explicacaoDaSuspensao,
                                  acao: "Suspender",
                                  destrutiva: true,
                                  confirmar: (reason) => mSus.mutate({ shop_id: s.id, reason }),
                                })
                              }
                              className="text-destructive"
                            >
                              Suspender…
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onClick={() => {
                              setNewPlan(TIERS.find((t) => t === s.plan) ?? "pro");
                              setPlanDlg(s);
                            }}
                          >
                            Trocar plano…
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setOwnerDlg(s)}>
                            Alterar proprietário…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={() => setImperDlg(s)}>
                            Abrir contexto owner…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onClick={() => setDelDlg(s)}
                            className="text-destructive"
                          >
                            <Trash2 className="w-3 h-3 mr-1" /> Excluir…
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      <PedirMotivo pedido={pedido} fechar={() => setPedido(null)} />

      {/* Change plan */}
      <Dialog open={!!planDlg} onOpenChange={(o) => !o && setPlanDlg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Trocar plano: {planDlg?.name}</DialogTitle>
          </DialogHeader>
          <Label htmlFor="trocar-plano">Novo plano</Label>
          <Select value={newPlan} onValueChange={(v) => setNewPlan(v as typeof newPlan)}>
            <SelectTrigger id="trocar-plano">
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
          <Label htmlFor="trocar-plano-motivo">Motivo (obrigatório)</Label>
          <Input
            id="trocar-plano-motivo"
            value={planReason}
            maxLength={500}
            onChange={(e) => setPlanReason(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Fica registrado como concessão sem prazo. Para desfazer, revogue em Cobrança.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPlanDlg(null)}>
              Cancelar
            </Button>
            <Button
              disabled={mPlan.isPending || planReason.trim().length < 3}
              onClick={() =>
                planDlg &&
                mPlan.mutate({
                  shop_id: planDlg.id,
                  new_plan: newPlan,
                  reason: planReason.trim(),
                })
              }
            >
              Aplicar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change owner */}
      <Dialog open={!!ownerDlg} onOpenChange={(o) => !o && setOwnerDlg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Alterar proprietário — {ownerDlg?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="owner-uuid">UUID do novo owner (auth user id)</Label>
            <Input
              id="owner-uuid"
              value={ownerForm.new_owner_id}
              onChange={(e) => setOwnerForm({ ...ownerForm, new_owner_id: e.target.value })}
              placeholder="00000000-0000-0000-0000-000000000000"
            />
            <Label htmlFor="owner-motivo">Motivo</Label>
            <Input
              id="owner-motivo"
              value={ownerForm.reason}
              onChange={(e) => setOwnerForm({ ...ownerForm, reason: e.target.value })}
              placeholder="Ex: transferência solicitada por ticket #123"
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOwnerDlg(null)}>
              Cancelar
            </Button>
            <Button
              disabled={
                mOwner.isPending ||
                ownerForm.reason.length < 3 ||
                ownerForm.new_owner_id.length < 30
              }
              onClick={() =>
                ownerDlg &&
                mOwner.mutate({
                  shop_id: ownerDlg.id,
                  new_owner_id: ownerForm.new_owner_id,
                  reason: ownerForm.reason,
                })
              }
            >
              Transferir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Impersonate */}
      <Dialog open={!!imperDlg} onOpenChange={(o) => !o && setImperDlg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Entrar como owner — {imperDlg?.name}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Magic link auditado. Registrado em platform_audit_log.
          </p>
          <Label htmlFor="imper-motivo">Motivo (obrigatório)</Label>
          <Input
            id="imper-motivo"
            value={imperReason}
            onChange={(e) => setImperReason(e.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setImperDlg(null)}>
              Cancelar
            </Button>
            <Button
              disabled={mImp.isPending || imperReason.trim().length < 3}
              onClick={() =>
                imperDlg && mImp.mutate({ shop_id: imperDlg.id, reason: imperReason.trim() })
              }
            >
              Gerar link
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete */}
      <Dialog open={!!delDlg} onOpenChange={(o) => !o && setDelDlg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir empresa — {delDlg?.name}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-destructive">
            Esta ação remove a loja e dados relacionados (cascade). Não pode ser desfeita.
          </p>
          <Label htmlFor="excluir-motivo">Motivo (obrigatório)</Label>
          <Input
            id="excluir-motivo"
            value={delReason}
            onChange={(e) => setDelReason(e.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDelDlg(null)}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              disabled={mDel.isPending || delReason.trim().length < 3}
              onClick={() =>
                delDlg && mDel.mutate({ shop_id: delDlg.id, reason: delReason.trim() })
              }
            >
              Excluir definitivamente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
