import { useId, useState } from "react";
import { Plus, X } from "lucide-react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { formatCents } from "@/lib/comum/format";
import { acharProdutos, quantidade, type ProdutoAVenda } from "@/lib/loja/venda-de-produto";

const MAXIMO_NA_LISTA = 6;
const MAXIMO_POR_ITEM = 999;

export type ProdutoEscolhido = { produto: ProdutoAVenda; precoCents: number; quantos: number };

/** Escolhe um produto do estoque para a comanda. O estoque aparece ao lado e nunca impede a venda. */
export function AdicionarProduto({
  produtos,
  onAdicionar,
}: {
  produtos: ProdutoAVenda[];
  /** false = não entrou (o aviso já foi dado): a escolha fica na tela */
  onAdicionar: (escolhido: ProdutoEscolhido) => Promise<boolean>;
}) {
  const id = useId();
  const [busca, setBusca] = useState("");
  const [produto, setProduto] = useState<ProdutoAVenda | null>(null);
  const [preco, setPreco] = useState("");
  const [quantos, setQuantos] = useState("1");
  const [erro, setErro] = useState<string | null>(null);
  const [gravando, setGravando] = useState(false);

  const achados = acharProdutos(produtos, busca);

  function limpar() {
    setBusca("");
    setProduto(null);
    setPreco("");
    setQuantos("1");
    setErro(null);
  }

  async function adicionar() {
    if (!produto) return;
    const precoCents = centavosDoCampo(preco);
    if (precoCents === null || precoCents <= 0) return setErro("Informe um preço maior que zero.");
    if (Number.isNaN(precoCents)) return setErro(AVISO_FORMATO_REAIS);
    const n = Number(quantos);
    if (!Number.isInteger(n) || n < 1 || n > MAXIMO_POR_ITEM) {
      return setErro(`A quantidade vai de 1 a ${MAXIMO_POR_ITEM}, sem vírgula.`);
    }
    setErro(null);
    setGravando(true);
    try {
      if (await onAdicionar({ produto, precoCents, quantos: n })) limpar();
    } finally {
      setGravando(false);
    }
  }

  if (!produto) {
    return (
      <div className="space-y-2">
        <Input
          aria-label="Buscar produto do estoque"
          placeholder="Adicionar produto do estoque…"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
        {busca.trim() ? (
          <div className="rounded-md border border-border">
            {achados.length ? (
              <ul className="divide-y divide-border">
                {achados.slice(0, MAXIMO_NA_LISTA).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted"
                      onClick={() => {
                        setProduto(p);
                        setPreco(centavosParaTexto(p.price_cents));
                      }}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                      <span className="shrink-0 text-sm text-muted-foreground">
                        {formatCents(p.price_cents)}, {quantidade(p.stock_qty, p.unit)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 py-2 text-sm text-muted-foreground">
                Nenhum produto à venda com esse nome.
              </p>
            )}
            {achados.length > MAXIMO_NA_LISTA ? (
              <p className="border-t border-border px-3 py-2 text-sm text-muted-foreground">
                Mais {achados.length - MAXIMO_NA_LISTA}. Continue digitando.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const falta = Number(quantos) > produto.stock_qty;
  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{produto.name}</p>
        <Button variant="ghost" size="icon" aria-label="Escolher outro produto" onClick={limpar}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-[120px_140px_auto] md:items-end">
        <div>
          <label htmlFor={`${id}-quantos`} className="text-xs text-muted-foreground">
            Quantidade
          </label>
          <Input
            id={`${id}-quantos`}
            inputMode="numeric"
            value={quantos}
            onChange={(e) => setQuantos(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor={`${id}-preco`} className="text-xs text-muted-foreground">
            Preço de cada um (R$)
          </label>
          <CampoDeReais id={`${id}-preco`} value={preco} onValueChange={setPreco} />
        </div>
        <Button
          className="col-span-2 md:col-span-1"
          disabled={gravando}
          onClick={() => void adicionar()}
        >
          <Plus className="mr-1 h-4 w-4" /> Adicionar
        </Button>
      </div>
      <p className={falta ? "text-sm text-status-aviso-fg" : "text-sm text-muted-foreground"}>
        No estoque: {quantidade(produto.stock_qty, produto.unit)}.
        {falta ? " Dá para vender assim mesmo: a gestão recebe a diferença para conferir." : null}
      </p>
      {erro ? (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      ) : null}
    </div>
  );
}
