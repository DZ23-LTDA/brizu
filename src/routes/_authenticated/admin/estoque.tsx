import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Package, Plus, ArrowDown, ArrowUp, AlertTriangle, Loader2, Pencil, X } from "lucide-react";
import { toast } from "sonner";

import { useActiveShop } from "@/hooks/use-active-shop";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  listInventoryItems,
  recordStockMovement,
  upsertInventoryItem,
} from "@/lib/loja/inventory-core.functions";
import { VendasSemEstoque } from "@/components/estoque/vendas-sem-estoque";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/estoque")({
  head: () => ({ meta: [{ title: "Estoque & Produtos — Brizu" }] }),
  component: EstoquePage,
});

type Product = {
  id: string;
  name: string;
  sku: string | null;
  price_cents: number;
  cost_cents: number;
  stock_qty: number;
  min_stock: number;
  unit: string;
  active: boolean;
};

const fmt = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Mesmo teto de `upsertInventoryItem` (preço e custo até R$ 1.000.000,00). */
const MAX_PRECO_ESTOQUE_CENTAVOS = 100_000_000;

/** Quantidade (estoque mínimo), não dinheiro: dinheiro usa `reaisParaCentavos`. */
function parsePtNumber(value: string): number {
  const compact = value.trim().replace(/\s/g, "");
  const normalized = compact.includes(",") ? compact.replace(/\./g, "").replace(",", ".") : compact;
  return Number(normalized);
}

function EstoquePage() {
  const { shop, loading } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();
  const listFn = useServerFn(listInventoryItems);
  const [editing, setEditing] = useState<Product | null>(null);
  const [creating, setCreating] = useState(false);
  const [moveFor, setMoveFor] = useState<Product | null>(null);
  // trocou de loja: fecha editar/movimentar, que apontam para o produto da anterior
  const [lojaDosDialogos, setLojaDosDialogos] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDosDialogos) {
    setLojaDosDialogos(shop?.id ?? null);
    setEditing(null);
    setMoveFor(null);
    setCreating(false);
  }

  const {
    data: products = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    enabled: !!shop?.id,
    queryKey: ["products", shop?.id],
    queryFn: async () =>
      ((await listFn({ data: { shopId: shop!.id, includeInactive: true } })).items ??
        []) as Product[],
  });

  if (loading) {
    return (
      <div className="p-8 flex justify-center">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (!shop) return <div className="p-8 text-muted-foreground">Nenhuma empresa vinculada.</div>;

  const lowStock = products.filter((p) => p.active && p.stock_qty <= p.min_stock);

  return (
    <div className="container max-w-6xl py-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <Package className="h-5 w-5" /> Estoque & Produtos
          </h1>
          <p className="text-sm text-muted-foreground">
            Catálogo, custos e movimentações de estoque.
          </p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4 mr-1" /> Novo produto
        </Button>
      </div>

      {lowStock.length > 0 && (
        <Card className="p-3 border-status-aviso/30 bg-status-aviso/5 flex items-center gap-2 text-sm">
          <AlertTriangle className="h-4 w-4 text-status-aviso-fg" />
          <span>{lowStock.length} produto(s) abaixo do estoque mínimo.</span>
        </Card>
      )}

      <VendasSemEstoque shopId={shop.id} fuso={relogioDaLoja(shop)} />

      <Card className="overflow-hidden">
        {isLoading ? (
          <div className="p-8 flex justify-center">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : isError ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm text-destructive">Não foi possível carregar o estoque agora.</p>
            <Button variant="outline" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : products.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Nenhum produto cadastrado.
          </div>
        ) : (
          <div className="divide-y">
            {products.map((p) => {
              const low = p.active && p.stock_qty <= p.min_stock;
              return (
                <div key={p.id} className="flex flex-wrap items-center gap-3 p-3 hover:bg-muted/30">
                  <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium [overflow-wrap:anywhere]">{p.name}</span>
                      {!p.active && <Badge variant="secondary">Inativo</Badge>}
                      {low && <Badge variant="destructive">Baixo</Badge>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {p.sku ? `SKU ${p.sku}, ` : ""}
                      Venda {fmt(p.price_cents)}, Custo {fmt(p.cost_cents)}
                    </div>
                  </div>
                  <div className="flex-1 sm:flex-none sm:text-right">
                    <div className="font-medium">
                      {p.stock_qty} {p.unit}
                    </div>
                    <div className="text-xs text-muted-foreground">mín. {p.min_stock}</div>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setMoveFor(p)}
                      title="Movimentar estoque"
                      aria-label={`Movimentar estoque de ${p.name}`}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setEditing(p)}
                      aria-label={`Editar ${p.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {(creating || editing) && (
        <ProductDialog
          product={editing}
          shopId={shop.id}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
          onSaved={() => qc.invalidateQueries({ queryKey: ["products", shop.id] })}
        />
      )}

      {moveFor && (
        <MovementDialog
          product={moveFor}
          shopId={shop.id}
          onClose={() => setMoveFor(null)}
          onSaved={() => qc.invalidateQueries({ queryKey: ["products", shop.id] })}
        />
      )}
    </div>
  );
}

function ProductDialog({
  product,
  shopId,
  onClose,
  onSaved,
}: {
  product: Product | null;
  shopId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(product?.name ?? "");
  const [sku, setSku] = useState(product?.sku ?? "");
  const [unit, setUnit] = useState(product?.unit ?? "un");
  const [price, setPrice] = useState(product ? centavosParaTexto(product.price_cents) : "");
  const [cost, setCost] = useState(product ? centavosParaTexto(product.cost_cents) : "");
  const [minStock, setMinStock] = useState(product ? String(product.min_stock) : "0");
  const [active, setActive] = useState(product?.active ?? true);
  const saveFn = useServerFn(upsertInventoryItem);
  const saveMutation = useMutation({
    mutationFn: () => {
      // dinheiro só com inteiros: "1.234" é mil reais, "1,234" é ambíguo e não grava.
      // Preço de venda vazio não vira produto de graça; custo vazio é "sem custo" (0).
      const precoLido = centavosDoCampo(price);
      if (precoLido === null) {
        throw new Error("Informe o preço de venda (0,00 se o produto não é vendido).");
      }
      const priceCents = precoLido;
      const costCents = centavosDoCampo(cost) ?? 0;
      const minStockValue = parsePtNumber(minStock || "0");
      if (!Number.isFinite(priceCents) || !Number.isFinite(costCents)) {
        throw new Error(`Preço e custo: ${AVISO_FORMATO_REAIS}`);
      }
      if (priceCents < 0 || costCents < 0) {
        throw new Error("Preço e custo não podem ser negativos.");
      }
      if (priceCents > MAX_PRECO_ESTOQUE_CENTAVOS || costCents > MAX_PRECO_ESTOQUE_CENTAVOS) {
        throw new Error(
          `Preço e custo: no máximo R$ ${centavosParaTexto(MAX_PRECO_ESTOQUE_CENTAVOS)}.`,
        );
      }
      if (!Number.isFinite(minStockValue) || minStockValue < 0) {
        throw new Error("O estoque mínimo deve ser um número positivo.");
      }
      return saveFn({
        data: {
          shopId,
          id: product?.id,
          name: name.trim(),
          sku: sku.trim() || null,
          unit: unit as "un" | "ml" | "l" | "g" | "kg" | "cx" | "pct" | "fr",
          priceCents,
          costCents,
          minStock: minStockValue,
          active,
        },
      });
    },
  });

  async function save() {
    if (!name.trim()) return toast.error("Nome obrigatório");
    try {
      const result = await saveMutation.mutateAsync();
      if (!result.ok) return toast.error("Produto não encontrado nesta empresa.");
      toast.success(product ? "Produto atualizado" : "Produto criado com estoque inicial zero");
      onSaved();
      onClose();
    } catch (error) {
      toast.error(mensagemDeErroParaTela(error, "Não foi possível salvar o produto."));
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{product ? "Editar produto" : "Novo produto"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="produto-nome">Nome</Label>
            <Input id="produto-nome" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="produto-sku">SKU</Label>
              <Input id="produto-sku" value={sku} onChange={(e) => setSku(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="produto-unidade">Unidade</Label>
              <Select value={unit} onValueChange={setUnit}>
                <SelectTrigger id="produto-unidade">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="un">Unidade</SelectItem>
                  <SelectItem value="ml">Mililitro</SelectItem>
                  <SelectItem value="l">Litro</SelectItem>
                  <SelectItem value="g">Grama</SelectItem>
                  <SelectItem value="kg">Quilograma</SelectItem>
                  <SelectItem value="cx">Caixa</SelectItem>
                  <SelectItem value="pct">Pacote</SelectItem>
                  <SelectItem value="fr">Frasco</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="estoque-preco">Preço de venda</Label>
              <CampoDeReais
                id="estoque-preco"
                value={price}
                onValueChange={setPrice}
                maxCentavos={MAX_PRECO_ESTOQUE_CENTAVOS}
              />
            </div>
            <div>
              <Label htmlFor="estoque-custo">Custo</Label>
              <CampoDeReais
                id="estoque-custo"
                value={cost}
                onValueChange={setCost}
                maxCentavos={MAX_PRECO_ESTOQUE_CENTAVOS}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2">
            <div>
              <Label htmlFor="estoque-estoque-minimo">Estoque mínimo</Label>
              <Input
                id="estoque-estoque-minimo"
                value={minStock}
                onChange={(e) => setMinStock(e.target.value)}
                inputMode="decimal"
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {product
              ? "O saldo atual só pode ser alterado por uma movimentação auditada."
              : "O produto será criado com saldo zero. Depois, registre a entrada inicial."}
          </p>
          <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Produto ativo
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <X className="h-4 w-4 mr-1" /> Cancelar
          </Button>
          <Button onClick={save} disabled={saveMutation.isPending}>
            {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MovementDialog({
  product,
  shopId,
  onClose,
  onSaved,
}: {
  product: Product;
  shopId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"in" | "out" | "adjust">("in");
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const movementFn = useServerFn(recordStockMovement);

  function changeMovement(update: () => void) {
    update();
    setIdempotencyKey(crypto.randomUUID());
  }

  async function save() {
    const quantity = parsePtNumber(qty);
    if (!Number.isFinite(quantity) || (kind === "adjust" ? quantity < 0 : quantity <= 0)) {
      return toast.error(
        kind === "adjust"
          ? "Informe um novo saldo igual ou maior que zero."
          : "Informe uma quantidade maior que zero.",
      );
    }
    setSaving(true);
    try {
      const result = await movementFn({
        data: {
          shopId,
          productId: product.id,
          kind,
          quantity,
          reason: reason.trim() || undefined,
          idempotencyKey,
        },
      });
      if (!result.ok) {
        const messages: Record<string, string> = {
          INSUFFICIENT_STOCK: "Estoque insuficiente para esta saída.",
          INVALID_MOVEMENT: "A movimentação informada é inválida.",
          NO_STOCK_CHANGE: "O novo saldo é igual ao saldo atual.",
          IDEMPOTENCY_CONFLICT:
            "Esta tentativa mudou depois de ser processada. Revise e tente novamente.",
          NOT_FOUND: "Produto não encontrado nesta empresa.",
        };
        return toast.error(messages[result.code] ?? "Não foi possível registrar a movimentação.");
      }
      toast.success(`Movimentação registrada. Novo saldo: ${result.newBalance} ${product.unit}`);
      onSaved();
      onClose();
    } catch {
      toast.error("Não foi possível registrar a movimentação agora.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Movimentar: {product.name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="text-sm text-muted-foreground">
            Estoque atual:{" "}
            <span className="font-medium text-foreground">
              {product.stock_qty} {product.unit}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="movimento-tipo">Tipo</Label>
              <Select
                value={kind}
                onValueChange={(value) => changeMovement(() => setKind(value as typeof kind))}
              >
                <SelectTrigger id="movimento-tipo">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in">
                    <span className="flex items-center gap-2">
                      <ArrowUp className="h-3 w-3" /> Entrada
                    </span>
                  </SelectItem>
                  <SelectItem value="out">
                    <span className="flex items-center gap-2">
                      <ArrowDown className="h-3 w-3" /> Saída
                    </span>
                  </SelectItem>
                  <SelectItem value="adjust">Definir saldo</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="movimento-quantidade">Quantidade</Label>
              <Input
                id="movimento-quantidade"
                value={qty}
                onChange={(event) => changeMovement(() => setQty(event.target.value))}
                inputMode="decimal"
              />
              {kind === "adjust" && (
                <p className="text-xs text-muted-foreground mt-1">
                  Informe o saldo final desejado, inclusive zero.
                </p>
              )}
            </div>
          </div>
          <div>
            <Label htmlFor="estoque-motivo-opcional">Motivo (opcional)</Label>
            <Input
              id="estoque-motivo-opcional"
              value={reason}
              onChange={(event) => changeMovement(() => setReason(event.target.value))}
              placeholder="Compra, perda, inventário…"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
