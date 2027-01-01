import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertTriangle, Loader2, PackageOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { useUserContexts } from "@/hooks/use-contexts";
import { chaveDeVinculos, useServicosSemProfissional } from "@/hooks/use-servicos-sem-profissional";
import { Card } from "@/components/ui/card";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AjudaDaComissao } from "@/components/comissoes/ajuda-da-comissao";
import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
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
import { textoDoPreco } from "@/lib/agenda/valor-do-servico";
import type { Service } from "@/integrations/supabase/types-helpers";
import { listInventoryItems } from "@/lib/loja/inventory-core.functions";
import {
  listConsumptionTemplates,
  replaceConsumptionTemplates,
} from "@/lib/financeiro/consumption.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { syncProfessionalServices } from "@/lib/loja/professionals-core.functions";
import { lerSituacaoDeVinculos } from "@/lib/loja/ler-vinculos-de-servicos";
import {
  exemploDeServicos,
  sugestoesParaRamos,
  type ServicoSugerido,
} from "@/lib/loja/servicos-sugeridos";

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
  // a sugestão tocada na lista vazia: só preenche o formulário, nada é gravado antes de "Salvar"
  const [sugestao, setSugestao] = useState<ServicoSugerido | null>(null);
  const [consumptionService, setConsumptionService] = useState<Service | null>(null);
  const [vinculando, setVinculando] = useState<Service | null>(null);
  const [open, setOpen] = useState(false);
  // serviços ativos e visíveis que nenhum profissional ativo atende (somem do agendamento e da Sofia)
  // o serviço cuja desativação está perguntando (ConfirmarAcao, no lugar do confirm() do navegador)
  const [aDesativar, setADesativar] = useState<Service | null>(null);
  const clienteDaPagina = useQueryClient();
  // serviço criado, editado ou desativado muda quem está "sem ninguém": o aviso se refaz na hora
  const refazerAvisos = () => {
    void clienteDaPagina.invalidateQueries({
      queryKey: chaveDeVinculos(shop?.id),
    });
    void clienteDaPagina.invalidateQueries({
      queryKey: ["shop-readiness", shop?.id],
    });
  };
  const vinculos = useServicosSemProfissional(canManageInventory ? (shop?.id ?? null) : null);
  const idsSoltos = new Set(vinculos.soltos.map((x) => x.id));

  // trocou de loja: fecha edição e consumo abertos, que apontam para a anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setOpen(false);
    setEditing(null);
    setSugestao(null);
    setConsumptionService(null);
    setVinculando(null);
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
    // o prazo de retorno não vem na lista: sem ele, salvar um serviço apagaria o prazo, então a falha dele também é aviso
    const [lista, prazos] = await Promise.all([
      supabase.rpc("list_services_inventory_admin", { _shop_id: shop.id }),
      supabase.from("services").select("id, return_after_days").eq("shop_id", shop.id),
    ]).catch((e: unknown) => {
      const falha = { data: null, error: { message: e instanceof Error ? e.message : "rede" } };
      return [falha, falha] as const;
    });
    const error = lista.error ?? prazos.error;
    if (!carga.vale()) return;
    // lista que não carregou não é "nenhum serviço" (PLANO-BRIZU 2.3b)
    setErroLista(error ? shop.id : null);
    const prazoDe = new Map((prazos.data ?? []).map((p) => [p.id, p.return_after_days]));
    carga.gravar(
      error
        ? []
        : ((lista.data ?? []) as unknown as Service[]).map((s) => ({
            ...s,
            return_after_days: prazoDe.get(s.id) ?? null,
          })),
    );
    setLoading(false);
  }, [canManageInventory, shop, iniciar, emVigor]);
  useEffect(() => {
    void load();
  }, [load]);

  async function desativar(servico: Service) {
    if (!shop) return;
    const { error } = await supabase
      .from("services")
      .update({ active: false })
      .eq("id", servico.id)
      .eq("shop_id", shop.id);
    if (error) throw error;
    toast.success("Serviço desativado");
    refazerAvisos();
    load();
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
            if (!o) {
              setEditing(null);
              setSugestao(null);
            }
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
              ramos={shop?.ramos}
              initial={editing}
              sugestao={sugestao}
              onSaved={() => {
                setOpen(false);
                setEditing(null);
                setSugestao(null);
                refazerAvisos();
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
        <SemServicos
          sugestoes={canEditServices ? sugestoesParaRamos(shop?.ramos ?? []) : []}
          onEscolher={(s) => {
            setSugestao(s);
            setOpen(true);
          }}
        />
      ) : (
        <>
          {vinculos.carregando && (
            <p role="status" className="text-xs text-muted-foreground">
              Conferindo quais serviços têm quem atenda…
            </p>
          )}
          {vinculos.erro && (
            <AvisoDeErro
              mensagem="Não foi possível conferir quais serviços estão sem ninguém para atender."
              onTentar={vinculos.refazer}
              tentando={vinculos.refazendo}
            />
          )}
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
                      {s.category ?? "Geral"}, {s.duration_minutes} min,{" "}
                      {textoDoPreco(s.price, s.preco_tipo)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {canEditServices &&
                        (s.commission_pct == null
                          ? "Comissão do profissional, "
                          : `Comissão ${s.commission_pct}%, `)}
                      {s.active ? "Ativo" : "Inativo"}, {s.public_visible ? "Público" : "Privado"}
                    </div>
                    {s.return_after_days ? (
                      <div className="text-xs text-muted-foreground">
                        Retorno em {s.return_after_days}{" "}
                        {s.return_after_days === 1 ? "dia" : "dias"}
                      </div>
                    ) : null}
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
                          onClick={() => setADesativar(s)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {!vinculos.erro && idsSoltos.has(s.id) && (
                  <div
                    data-testid="servico-sem-ninguem"
                    className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-aviso/40 bg-status-aviso/5 px-3 py-2 text-sm"
                  >
                    <span className="flex items-center gap-2">
                      <AlertTriangle
                        className="h-4 w-4 shrink-0 text-status-aviso-fg"
                        aria-hidden="true"
                      />
                      Ninguém atende este serviço. Ele não aparece no agendamento.
                    </span>
                    {canEditServices ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="min-h-11 sm:min-h-8"
                        aria-label={`Vincular profissional a ${s.name}`}
                        onClick={() => setVinculando(s)}
                      >
                        Vincular profissional
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Peça a quem administra o estabelecimento para vincular.
                      </span>
                    )}
                  </div>
                )}
              </Card>
            ))}
          </div>
        </>
      )}

      <Dialog
        open={Boolean(vinculando)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setVinculando(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Quem atende {vinculando?.name}</DialogTitle>
          </DialogHeader>
          {vinculando && shop && (
            <VincularProfissionais
              shopId={shop.id}
              servico={vinculando}
              onClose={() => setVinculando(null)}
            />
          )}
        </DialogContent>
      </Dialog>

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
      <ConfirmarAcao
        aberto={aDesativar !== null}
        onFechar={() => setADesativar(null)}
        titulo={`Desativar ${aDesativar?.name ?? "o serviço"}?`}
        descricao="O serviço deixa de aparecer no agendamento. O histórico será preservado."
        rotuloConfirmar="Desativar serviço"
        onConfirmar={() => desativar(aDesativar!)}
      />
    </div>
  );
}

/**
 * Liga o serviço a profissionais ativos, pela mesma server function da tela de Profissionais
 * (syncProfessionalServices: a permissão é conferida no servidor), em modo de inclusão (`onlyAdd`): só inclui
 * este serviço em cada profissional marcado, sem trocar o conjunto dele, então o que outra sessão vinculou no
 * meio do caminho fica.
 */
function VincularProfissionais({
  shopId,
  servico,
  onClose,
}: {
  shopId: string;
  servico: Service;
  onClose: () => void;
}) {
  const sync = useServerFn(syncProfessionalServices);
  const cliente = useQueryClient();
  const [ativos, setAtivos] = useState<{ id: string; name: string }[] | null>(null);
  const [marcados, setMarcados] = useState<string[]>([]);
  const [falhouLeitura, setFalhouLeitura] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const ler = useCallback(async () => {
    setFalhouLeitura(false);
    setAtivos(null);
    try {
      const { profissionais } = await lerSituacaoDeVinculos(shopId);
      const lista = profissionais.filter((p) => p.active).map(({ id, name }) => ({ id, name }));
      setAtivos(lista);
      setMarcados(lista.map((p) => p.id));
    } catch {
      setFalhouLeitura(true);
    }
  }, [shopId]);
  useEffect(() => {
    void ler();
  }, [ler]);

  async function salvar() {
    if (marcados.length === 0) return;
    setSalvando(true);
    const falhas: string[] = [];
    for (const profissionalId of marcados) {
      try {
        // só inclui este serviço: o servidor não troca o conjunto do profissional (outra sessão pode ter vinculado algo)
        await sync({
          data: {
            professionalId: profissionalId,
            shopId,
            serviceIds: [servico.id],
            onlyAdd: true,
          },
        });
      } catch {
        falhas.push(profissionalId);
      }
    }
    await cliente.invalidateQueries({ queryKey: chaveDeVinculos(shopId) });
    await cliente.invalidateQueries({ queryKey: ["shop-readiness", shopId] });
    setSalvando(false);
    if (falhas.length === marcados.length) {
      toast.error("Não foi possível vincular. Seu perfil pode não permitir esta alteração.");
      return;
    }
    if (falhas.length > 0) {
      toast.warning("Vinculado a parte dos profissionais. Tente de novo para os demais.");
      return;
    }
    toast.success(`${servico.name} agora tem quem atenda.`);
    onClose();
  }

  if (falhouLeitura) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar os profissionais."
        onTentar={() => void ler()}
      />
    );
  }
  if (ativos === null) {
    return (
      <div className="flex justify-center p-8" role="status" aria-label="Carregando profissionais">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (ativos.length === 0) {
    return (
      <div className="space-y-3 text-sm">
        <p>
          Nenhum profissional ativo. Cadastre ou reative um profissional para este serviço aparecer.
        </p>
        <Button asChild variant="outline">
          <Link to="/admin/profissionais">Abrir Profissionais</Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm text-muted-foreground">
          Marque quem atende este serviço. Os profissionais ativos já vêm marcados, como no cadastro
          do serviço: desmarque quem não atende.
        </legend>
        {ativos.map((p) => (
          <label
            key={p.id}
            className="flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm"
          >
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={marcados.includes(p.id)}
              onChange={(e) =>
                setMarcados((cur) =>
                  e.target.checked ? [...cur, p.id] : cur.filter((id) => id !== p.id),
                )
              }
            />
            {p.name}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose} disabled={salvando}>
          Cancelar
        </Button>
        <Button
          type="button"
          onClick={() => void salvar()}
          disabled={salvando || marcados.length === 0}
        >
          {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Vincular
        </Button>
      </div>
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
      .map(([productId, value]) => ({
        productId,
        expectedQuantity: Number(value),
      }));
    if (
      selected.some((item) => !Number.isFinite(item.expectedQuantity) || item.expectedQuantity <= 0)
    ) {
      toast.error("Informe somente quantidades maiores que zero.");
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      const result = await replaceFn({
        data: { shopId, serviceId, items: selected },
      });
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
                    setQuantities((current) => ({
                      ...current,
                      [item.id]: event.target.value,
                    }))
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

function SemServicos({
  sugestoes,
  onEscolher,
}: {
  /** vazias para quem não pode cadastrar */
  sugestoes: readonly ServicoSugerido[];
  onEscolher: (s: ServicoSugerido) => void;
}) {
  return (
    <Card className="p-8 text-center text-sm text-muted-foreground">
      <p>Nenhum serviço cadastrado ainda.</p>
      {sugestoes.length > 0 && (
        <>
          <p className="mt-1">
            Toque em uma sugestão para preencher o nome e a duração. O preço é você quem define.
          </p>
          <ul className="mt-4 flex flex-wrap justify-center gap-2">
            {sugestoes.map((s) => (
              <li key={s.nome}>
                <Button
                  variant="outline"
                  className="h-auto min-h-11 whitespace-normal text-foreground"
                  onClick={() => onEscolher(s)}
                >
                  {s.nome} · {s.duracao} min
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function ServiceForm({
  shopId,
  ramos,
  initial,
  sugestao,
  onSaved,
}: {
  shopId: string | null;
  /** shops.ramos: de onde sai o exemplo da categoria */
  ramos: string[] | null | undefined;
  initial: Service | null;
  sugestao: ServicoSugerido | null;
  onSaved: () => void;
}) {
  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<ServiceInput>({
    resolver: zodResolver(serviceSchema),
    defaultValues: {
      name: initial?.name ?? sugestao?.nome ?? "",
      category: initial?.category ?? "",
      // vazio no serviço novo: o zero pronto virava serviço grátis para quem não reparasse
      price: initial?.price,
      preco_tipo: (initial?.preco_tipo ?? "fixo") as ServiceInput["preco_tipo"],
      duration_minutes: initial?.duration_minutes ?? sugestao?.duracao ?? 30,
      // vazio = o percentual do profissional; o zero pronto virava serviço sem comissão sem ninguém reparar
      commission_pct: initial?.commission_pct ?? undefined,
      return_after_days: initial?.return_after_days ?? null,
      active: initial?.active ?? true,
      public_visible: initial?.public_visible ?? true,
    },
  });
  const precoTipo = useWatch({ control, name: "preco_tipo" });
  const percentual = useWatch({ control, name: "commission_pct" });

  async function onSubmit(values: ServiceInput) {
    if (!shopId) return;
    const payload = {
      shop_id: shopId,
      name: values.name,
      category: values.category || null,
      // "a combinar" não tem valor (o banco também o zera)
      price: values.preco_tipo === "a_combinar" ? 0 : values.price,
      preco_tipo: values.preco_tipo,
      duration_minutes: values.duration_minutes,
      commission_pct: values.commission_pct ?? null,
      return_after_days: values.return_after_days ?? null,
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
      const { error: erroVinculo } = await supabase.from("professional_services").upsert(vinculos, {
        onConflict: "professional_id,service_id",
        ignoreDuplicates: true,
      });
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
          placeholder={exemploDeServicos(ramos)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="service-preco-tipo">Como o preço aparece</Label>
        <select
          id="service-preco-tipo"
          {...register("preco_tipo", {
            onChange: (e: { target: { value: string } }) => {
              if (e.target.value === "a_combinar") setValue("price", 0);
              // o zero de "A combinar" não fica para trás: viraria serviço grátis sem ninguém reparar
              else if (precoTipo === "a_combinar") setValue("price", Number.NaN);
            },
          })}
          aria-describedby={precoTipo === "fixo" ? undefined : "service-preco-tipo-ajuda"}
          className="h-10 rounded-md border border-input bg-background px-3 text-base any-pointer-coarse:min-h-11 md:text-sm"
        >
          <option value="fixo">Preço fixo</option>
          <option value="a_partir_de">A partir de</option>
          <option value="a_combinar">A combinar</option>
        </select>
        {precoTipo !== "fixo" && (
          <p id="service-preco-tipo-ajuda" className="text-xs text-muted-foreground">
            Ao concluir o atendimento, a equipe informa o valor final.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {precoTipo !== "a_combinar" && (
          <div className="grid gap-1.5">
            <Label htmlFor="service-price">
              {precoTipo === "a_partir_de" ? "A partir de (R$)" : "Preço (R$)"}
            </Label>
            <Input
              id="service-price"
              type="number"
              step="0.01"
              aria-invalid={Boolean(errors.price)}
              aria-describedby={errors.price ? "service-price-erro" : undefined}
              {...register("price", { valueAsNumber: true })}
            />
            {errors.price && (
              <p id="service-price-erro" role="alert" className="text-xs text-destructive">
                {errors.price.message}
              </p>
            )}
          </div>
        )}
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
          aria-describedby="service-commission-ajuda"
          {...register("commission_pct", {
            setValueAs: (v: unknown) => (v === "" || v == null ? undefined : Number(v)),
          })}
        />
        <p id="service-commission-ajuda" className="text-xs text-muted-foreground">
          <AjudaDaComissao loja={shopId} percentual={percentual} />
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="service-return">Retorno sugerido em (dias)</Label>
        <Input
          id="service-return"
          type="number"
          min="1"
          max="365"
          step="1"
          inputMode="numeric"
          placeholder="Sem retorno"
          aria-describedby={
            errors.return_after_days
              ? "service-return-erro service-return-ajuda"
              : "service-return-ajuda"
          }
          aria-invalid={errors.return_after_days ? true : undefined}
          {...register("return_after_days", {
            setValueAs: (v: unknown) => (v === "" || v === null ? null : Number(v)),
          })}
        />
        <p id="service-return-ajuda" className="text-xs text-muted-foreground">
          Em quantos dias a pessoa costuma voltar. A data aparece na agenda ao concluir. O convite
          por WhatsApp é ligado em Automações.
        </p>
        {errors.return_after_days && (
          <p id="service-return-erro" className="text-xs text-destructive">
            {errors.return_after_days.message}
          </p>
        )}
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
