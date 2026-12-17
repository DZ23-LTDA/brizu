import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, PackageOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { useUserContexts } from "@/hooks/use-contexts";
import { Card } from "@/components/ui/card";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { serviceSchema, type ServiceInput } from "@/lib/comum/validation";
import { formatMoney } from "@/lib/comum/format";
import type { Service } from "@/integrations/supabase/types-helpers";
import { listInventoryItems } from "@/lib/loja/inventory-core.functions";
import {
  listConsumptionTemplates,
  replaceConsumptionTemplates,
} from "@/lib/financeiro/consumption.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/admin/servicos")({
  component: ServicesPage,
});

const SEM_SERVICOS: Service[] = [];

function ServicesPage() {
  const { contexts, loading: carregandoPapel } = useUserContexts();
  const { shop, loading: carregandoLoja } = useActiveShop({ kind: "admin" });
  // o papel é o da pessoa NA LOJA resolvida (não o do contexto ativo, que pode
  // ser de outra loja ou nem existir quando a loja é resolvida por ser a única)
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shop?.id)?.role;
  const canEditServices = papel === "owner" || papel === "admin";
  const canManageInventory = canEditServices || papel === "manager";
  // serviços presos à loja que os carregou (troca de loja não mostra nem edita os da anterior)
  const {
    dados: rows,
    iniciar,
    emVigor,
  } = useDadosDaLoja<Service[]>(shop?.id ?? null, SEM_SERVICOS);
  const [loading, setLoading] = useState(true);
  // loja cuja lista não carregou (vale só para a loja em vigor)
  const [erroLista, setErroLista] = useState<string | null>(null);
  const listaFalhou = erroLista !== null && erroLista === (shop?.id ?? null);
  const [editing, setEditing] = useState<Service | null>(null);
  const [consumptionService, setConsumptionService] = useState<Service | null>(null);
  const [open, setOpen] = useState(false);

  // trocou de loja: fecha edição e consumo abertos, que apontam para a anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setOpen(false);
    setEditing(null);
    setConsumptionService(null);
  }

  const load = useCallback(async () => {
    if (!shop || !canManageInventory) {
      setLoading(false);
      return;
    }
    // um load() antigo (de antes da troca) não toca em nada
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setLoading(true);
    // falha de rede (promessa rejeitada) também vira o aviso, nunca spinner eterno
    const { data, error } = await Promise.resolve(
      supabase.rpc("list_services_inventory_admin", { _shop_id: shop.id }),
    ).catch((e: unknown) => ({
      data: null,
      error: { message: e instanceof Error ? e.message : "falha de rede" },
    }));
    if (!carga.vale()) return;
    // lista que não carregou não é "nenhum serviço" (PLANO-BRIZU 2.3b)
    setErroLista(error ? shop.id : null);
    carga.gravar((data ?? []) as unknown as Service[]);
    setLoading(false);
  }, [canManageInventory, shop, iniciar, emVigor]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(id: string) {
    if (!shop || !confirm("Desativar este serviço? O histórico será preservado.")) return;
    const { error } = await supabase
      .from("services")
      .update({ active: false })
      .eq("id", id)
      .eq("shop_id", shop.id);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else {
      toast.success("Serviço desativado");
      load();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Serviços</h1>
          <p className="text-sm text-muted-foreground">
            Cadastre os serviços que sua empresa oferece.
          </p>
        </div>
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setEditing(null);
          }}
        >
          {canEditServices && (
            <DialogTrigger asChild>
              <Button onClick={() => setEditing(null)}>
                <Plus className="h-4 w-4 mr-1" /> Novo
              </Button>
            </DialogTrigger>
          )}
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editing ? "Editar serviço" : "Novo serviço"}</DialogTitle>
            </DialogHeader>
            <ServiceForm
              shopId={shop?.id ?? null}
              initial={editing}
              onSaved={() => {
                setOpen(false);
                setEditing(null);
                load();
              }}
            />
          </DialogContent>
        </Dialog>
      </div>

      {/* papel ainda carregando: espera, não diz "sem permissão" à dona */}
      {carregandoPapel || carregandoLoja || (canManageInventory && loading) ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : !canManageInventory ? (
        <Card className="p-8 text-center text-sm text-muted-foreground" role="status">
          Seu perfil não possui permissão para gerenciar serviços ou fichas técnicas.
        </Card>
      ) : listaFalhou ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar os serviços."
          onTentar={() => void load()}
        />
      ) : rows.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhum serviço cadastrado.
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {rows.map((s) => (
            <Card
              key={s.id}
              className="p-4 bg-card/50 backdrop-blur-sm hover:border-gold/30 transition-[color,background-color,border-color,box-shadow,opacity,transform] group"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                  <div className="font-medium">{s.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {s.category ?? "Geral"}, {s.duration_minutes} min, {formatMoney(s.price)}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {canEditServices && `Comissão ${s.commission_pct ?? 0}%, `}
                    {s.active ? "Ativo" : "Inativo"}, {s.public_visible ? "Público" : "Privado"}
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="hover:text-gold-ink"
                    title="Configurar consumo de insumos"
                    aria-label={`Configurar consumo de insumos de ${s.name}`}
                    onClick={() => setConsumptionService(s)}
                  >
                    <PackageOpen className="h-4 w-4" />
                  </Button>
                  {canEditServices && (
                    <>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="hover:text-gold-ink"
                        aria-label={`Editar ${s.name}`}
                        onClick={() => {
                          setEditing(s);
                          setOpen(true);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Desativar ${s.name}`}
                        disabled={!s.active}
                        onClick={() => remove(s.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog
        open={Boolean(consumptionService)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setConsumptionService(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Ficha técnica de {consumptionService?.name}</DialogTitle>
          </DialogHeader>
          {consumptionService && (
            <ConsumptionTemplateForm
              shopId={shop?.id ?? null}
              serviceId={consumptionService.id}
              onSaved={() => setConsumptionService(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

type InventoryOption = {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  stock_qty: number;
};

function ConsumptionTemplateForm({
  shopId,
  serviceId,
  onSaved,
}: {
  shopId: string | null;
  serviceId: string;
  onSaved: () => void;
}) {
  const inventoryFn = useServerFn(listInventoryItems);
  const templatesFn = useServerFn(listConsumptionTemplates);
  const replaceFn = useServerFn(replaceConsumptionTemplates);
  const [items, setItems] = useState<InventoryOption[]>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [inventory, templates] = await Promise.all([
        inventoryFn({ data: { shopId } }),
        templatesFn({ data: { shopId, serviceId } }),
      ]);
      setItems(inventory.items as InventoryOption[]);
      const next: Record<string, string> = {};
      for (const template of templates.templates) {
        next[template.product_id] = String(template.expected_quantity);
      }
      setQuantities(next);
    } catch (error) {
      setLoadError(
        error instanceof Error && error.message.includes("forbidden")
          ? "Seu perfil não possui permissão para gerenciar estoque."
          : "Não foi possível carregar a ficha técnica.",
      );
    } finally {
      setLoading(false);
    }
  }, [inventoryFn, serviceId, shopId, templatesFn]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!shopId) return;
    const selected = Object.entries(quantities)
      .filter(([, value]) => value.trim() !== "")
      .map(([productId, value]) => ({ productId, expectedQuantity: Number(value) }));
    if (
      selected.some((item) => !Number.isFinite(item.expectedQuantity) || item.expectedQuantity <= 0)
    ) {
      toast.error("Informe somente quantidades maiores que zero.");
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      const result = await replaceFn({ data: { shopId, serviceId, items: selected } });
      if (!result.ok) {
        toast.error("A ficha contém produto inválido ou de outra empresa.");
        return;
      }
      toast.success(
        selected.length === 0
          ? "Ficha técnica removida."
          : `Ficha técnica salva com ${result.count} insumo(s).`,
      );
      saved = true;
    } catch (error) {
      toast.error(
        error instanceof Error && error.message.includes("forbidden")
          ? "Seu perfil não possui permissão para gerenciar estoque."
          : mensagemDeErroParaTela(error, "Não foi possível salvar a ficha técnica."),
      );
    } finally {
      if (!saved) setSaving(false);
    }
    if (saved) onSaved();
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando insumos
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="space-y-3" role="alert">
        <p className="text-sm text-destructive">{loadError}</p>
        <Button type="button" variant="outline" onClick={() => void load()}>
          Tentar novamente
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Informe o consumo esperado por atendimento. A baixa ocorrerá somente quando o serviço for
        concluído e será feita em uma única transação.
      </p>
      {items.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">
          Cadastre produtos no Estoque antes de montar a ficha técnica.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_10rem] sm:items-end"
            >
              <div className="min-w-0">
                <Label htmlFor={`consumption-${item.id}`}>{item.name}</Label>
                <p className="text-xs text-muted-foreground">
                  {item.sku ? `SKU ${item.sku}, ` : ""}Estoque {Number(item.stock_qty)} {item.unit}
                </p>
              </div>
              <div className="grid gap-1">
                <Label htmlFor={`consumption-${item.id}`} className="text-xs">
                  Quantidade ({item.unit})
                </Label>
                <Input
                  id={`consumption-${item.id}`}
                  type="number"
                  min="0.001"
                  max="1000000"
                  step="0.001"
                  inputMode="decimal"
                  placeholder="Não utilizar"
                  value={quantities[item.id] ?? ""}
                  onChange={(event) =>
                    setQuantities((current) => ({ ...current, [item.id]: event.target.value }))
                  }
                />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onSaved} disabled={saving}>
          Cancelar
        </Button>
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Salvar ficha técnica
        </Button>
      </div>
    </div>
  );
}

function ServiceForm({
  shopId,
  initial,
  onSaved,
}: {
  shopId: string | null;
  initial: Service | null;
  onSaved: () => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ServiceInput>({
    resolver: zodResolver(serviceSchema),
    defaultValues: {
      name: initial?.name ?? "",
      category: initial?.category ?? "",
      price: initial?.price ?? 0,
      duration_minutes: initial?.duration_minutes ?? 30,
      commission_pct: initial?.commission_pct ?? 0,
      active: initial?.active ?? true,
      public_visible: initial?.public_visible ?? true,
    },
  });

  async function onSubmit(values: ServiceInput) {
    if (!shopId) return;
    const payload = {
      shop_id: shopId,
      name: values.name,
      category: values.category || null,
      price: values.price,
      duration_minutes: values.duration_minutes,
      commission_pct: values.commission_pct ?? 0,
      active: values.active,
      public_visible: values.public_visible,
    };
    if (initial) {
      // só edita serviço da loja do formulário (o payload leva shop_id: sem o
      // filtro, um serviço de outra loja da mesma dona mudaria de loja)
      const { error } = await supabase
        .from("services")
        .update(payload)
        .eq("id", initial.id)
        .eq("shop_id", shopId);
      if (error) {
        toast.error(mensagemDeErroParaTela(error));
        return;
      }
      toast.success("Salvo");
      onSaved();
      return;
    }

    /*
     * SERVIÇO NOVO PRECISA NASCER VINCULADO AOS PROFISSIONAIS.
     *
     * `shop_ready_for_bookings` exige o vínculo em `professional_services` —
     * sem ele o diagnóstico devolve `no_bookable_service_professional`, a loja
     * não entra na projeção pública e o link `/agendar/<slug>` fica indisponível.
     *
     * Medido em produção (GOAL-NEXT-01 · REQ-N05): três lojas tinham serviço
     * ativo, profissional ativo e horário aberto — e `professional_services` com
     * **zero** linhas. O dono cadastrava tudo, via a tela dizer "Salvo", e a
     * loja continuava não-agendável. Nada em tela dizia o que faltava.
     *
     * Antes esta linha era só `.insert(payload)`. Agora ela devolve o id e
     * vincula o serviço a todos os profissionais ATIVOS da loja — que é o que o
     * dono espera de "serviço disponível". O vínculo é sempre editável depois,
     * na tela de profissionais, onde o seletor já existe.
     *
     * A falha ao vincular NÃO esconde o sucesso da criação: o serviço já existe.
     * O aviso é separado e diz o que fazer.
     */
    const { data: criado, error } = await supabase
      .from("services")
      .insert(payload)
      .select("id")
      .maybeSingle();
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      return;
    }

    const { data: ativos, error: erroAtivos } = await supabase
      .from("professionals")
      .select("id")
      .eq("shop_id", shopId)
      .eq("active", true);

    if (erroAtivos) {
      toast.warning(
        "Serviço salvo, mas não consegui vincular aos profissionais. Abra Profissionais.",
      );
    } else if (criado?.id && (ativos ?? []).length > 0) {
      const vinculos = (ativos ?? []).map((p) => ({
        shop_id: shopId,
        service_id: criado.id,
        professional_id: (p as { id: string }).id,
      }));
      const { error: erroVinculo } = await supabase
        .from("professional_services")
        .upsert(vinculos, { onConflict: "professional_id,service_id", ignoreDuplicates: true });
      if (erroVinculo) {
        toast.warning(
          "Serviço salvo, mas não foi possível vinculá-lo aos profissionais. Abra Profissionais e marque este serviço.",
        );
      } else {
        toast.success(
          vinculos.length === 1
            ? "Serviço salvo e vinculado ao profissional ativo."
            : `Serviço salvo e vinculado aos ${vinculos.length} profissionais ativos.`,
        );
      }
    } else if (criado?.id) {
      // Sem profissional ativo ainda: o serviço existe e o vínculo virá quando houver.
      toast.success("Serviço salvo. Cadastre um profissional para ele ficar agendável.");
    } else {
      toast.success("Salvo");
    }

    onSaved();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="service-name">Nome</Label>
        <Input id="service-name" {...register("name")} />
        {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="service-category">Categoria</Label>
        <Input
          id="service-category"
          {...register("category")}
          placeholder="Corte, Barba, Combo..."
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="service-price">Preço (R$)</Label>
          <Input
            id="service-price"
            type="number"
            step="0.01"
            {...register("price", { valueAsNumber: true })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="service-duration">Duração (min)</Label>
          <Input
            id="service-duration"
            type="number"
            step="5"
            {...register("duration_minutes", { valueAsNumber: true })}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="service-commission">Comissão (%)</Label>
        <Input
          id="service-commission"
          type="number"
          step="1"
          {...register("commission_pct", { valueAsNumber: true })}
        />
      </div>
      <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11">
        <input type="checkbox" {...register("active")} />
        Ativo
      </label>
      <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11">
        <input type="checkbox" {...register("public_visible")} />
        Visível para agendamento público
      </label>
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
        Salvar
      </Button>
    </form>
  );
}
