import { formatCents } from "@/lib/format";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2, Package, Plus, CheckCircle2, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  listShopPackages,
  listClientPackages,
  purchaseClientPackage,
  consumePackageSession,
  cancelClientPackage,
} from "@/lib/packages.functions";

export const Route = createFileRoute("/_authenticated/admin/pacotes-vendidos")({
  component: PacotesVendidosPage,
});

type Pkg = {
  id: string;
  name: string;
  price_cents: number;
  validity_days: number | null;
  total_sessions: number;
};
type Client = { id: string; name: string };
type Sold = {
  id: string;
  client_id: string;
  total_sessions: number;
  sessions_used: number;
  purchased_at: string;
  expires_at: string | null;
  status: string;
  price_paid_cents: number;
  service_packages: { name: string } | null;
  clients: { name: string } | null;
};

const money = (c: number) => formatCents(c);

function PacotesVendidosPage() {
  const { user } = useAuth();
  const { active } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, active?.shopId);
  const list = useServerFn(listClientPackages);
  const listPkgs = useServerFn(listShopPackages);
  const purchase = useServerFn(purchaseClientPackage);
  const consume = useServerFn(consumePackageSession);
  const cancel = useServerFn(cancelClientPackage);

  const [sold, setSold] = useState<Sold[]>([]);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ clientId: "", packageId: "", priceReais: "" });
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    const [s, p, c] = await Promise.all([
      list({ data: { shopId: shop.id } }),
      listPkgs({ data: { shopId: shop.id } }),
      supabase.from("clients").select("id,name").eq("shop_id", shop.id).order("name"),
    ]);
    setSold(s as Sold[]);
    setPackages(p as Pkg[]);
    setClients((c.data ?? []) as Client[]);
    setLoading(false);
  }, [shop, list, listPkgs]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const selectedPkg = useMemo(
    () => packages.find((p) => p.id === form.packageId),
    [packages, form.packageId],
  );

  async function handlePurchase() {
    if (!shop || !form.clientId || !form.packageId) {
      toast.error("Selecione cliente e pacote");
      return;
    }
    setSaving(true);
    try {
      const priceCents = form.priceReais
        ? Math.round(parseFloat(form.priceReais.replace(",", ".")) * 100)
        : undefined;
      await purchase({
        data: {
          shopId: shop.id,
          clientId: form.clientId,
          packageId: form.packageId,
          pricePaidCents: priceCents,
        },
      });
      toast.success("Pacote vendido");
      setOpen(false);
      setForm({ clientId: "", packageId: "", priceReais: "" });
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro");
    } finally {
      setSaving(false);
    }
  }

  async function handleConsume(id: string) {
    try {
      const r = await consume({ data: { clientPackageId: id } });
      toast.success(`Sessão usada — ${r.sessionsLeft} restantes`);
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro");
    }
  }

  async function handleCancel(id: string) {
    if (!confirm("Cancelar este pacote?")) return;
    try {
      await cancel({ data: { clientPackageId: id } });
      toast.success("Pacote cancelado");
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro");
    }
  }

  return (
    <div className="container mx-auto px-4 py-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Package className="h-6 w-6 text-primary" /> Pacotes Vendidos
          </h1>
          <p className="text-muted-foreground text-sm">
            Registre vendas de pacotes e consuma sessões dos clientes.
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="h-4 w-4 mr-2" />
              Vender pacote
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Registrar venda de pacote</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Cliente</Label>
                <Select
                  value={form.clientId}
                  onValueChange={(v) => setForm((f) => ({ ...f, clientId: v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione" />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Pacote</Label>
                <Select
                  value={form.packageId}
                  onValueChange={(v) => setForm((f) => ({ ...f, packageId: v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione" />
                  </SelectTrigger>
                  <SelectContent>
                    {packages.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} — {p.total_sessions} sessões — {money(p.price_cents)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>
                  Preço pago (R$){" "}
                  <span className="text-xs text-muted-foreground">
                    deixe vazio para usar{" "}
                    {selectedPkg ? money(selectedPkg.price_cents) : "o padrão"}
                  </span>
                </Label>
                <Input
                  value={form.priceReais}
                  onChange={(e) => setForm((f) => ({ ...f, priceReais: e.target.value }))}
                  placeholder="Ex: 200,00"
                  inputMode="decimal"
                />
              </div>
            </div>
            <DialogFooter>
              <Button onClick={handlePurchase} disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Confirmar venda
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : sold.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">Nenhum pacote vendido ainda.</Card>
      ) : (
        <div className="grid gap-3">
          {sold.map((s) => {
            const left = s.total_sessions - s.sessions_used;
            const active = s.status === "active";
            return (
              <Card key={s.id} className="p-4 flex flex-wrap items-center gap-3 justify-between">
                <div className="space-y-1">
                  <div className="font-medium">{s.service_packages?.name ?? "Pacote"}</div>
                  <div className="text-sm text-muted-foreground">
                    Cliente: {s.clients?.name ?? "-"} · Comprado em{" "}
                    {new Date(s.purchased_at).toLocaleDateString("pt-BR")}
                    {s.expires_at &&
                      ` · Vence ${new Date(s.expires_at).toLocaleDateString("pt-BR")}`}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={active ? "default" : "secondary"}>
                    {s.sessions_used}/{s.total_sessions} usadas
                  </Badge>
                  <Badge variant="outline">{s.status}</Badge>
                  {active && left > 0 && (
                    <Button size="sm" variant="outline" onClick={() => handleConsume(s.id)}>
                      <CheckCircle2 className="h-4 w-4 mr-1" /> Usar sessão
                    </Button>
                  )}
                  {active && (
                    <Button size="sm" variant="ghost" onClick={() => handleCancel(s.id)}>
                      <XCircle className="h-4 w-4 mr-1" /> Cancelar
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
