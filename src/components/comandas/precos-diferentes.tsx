import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";

/** Tamanho da página de brizu_precos_diferentes: página cheia quer dizer que pode haver mais. */
const POR_PAGINA = 100;

const FILTROS = [
  { tipo: null, nome: "Todos" },
  { tipo: "preco", nome: "Preço mudado" },
  { tipo: "avulso", nome: "Item avulso" },
] as const;

/**
 * Para a gestão: itens cobrados com preço diferente do cadastro e itens avulsos, com quem incluiu, do mais novo ao
 * mais antigo. O registro é do banco (migração 20261124003372), e só dona, admin e gerente leem.
 */
export function PrecosDiferentes({
  shopId,
  fuso,
  acesso,
}: {
  shopId: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
}) {
  const [aberto, setAberto] = useState(false);
  const [tipo, setTipo] = useState<(typeof FILTROS)[number]["tipo"]>(null);
  const lista = useInfiniteQuery({
    enabled: aberto,
    queryKey: ["precos-diferentes", shopId, acesso, tipo],
    // cada abertura relê: a lista muda a cada item incluído no balcão
    staleTime: 0,
    initialPageParam: null as null | { quando: string; item_id: string },
    queryFn: async ({ pageParam }) => {
      const { data, error } = await supabase.rpc("brizu_precos_diferentes", {
        _shop_id: shopId,
        ...(tipo ? { _tipo: tipo } : {}),
        ...(pageParam ? { _antes_de: pageParam.quando, _antes_id: pageParam.item_id } : {}),
      });
      if (error) throw error;
      return data;
    },
    getNextPageParam: (pagina) => (pagina.length === POR_PAGINA ? pagina.at(-1)! : undefined),
  });
  const itens = lista.data?.pages.flat();

  return (
    <>
      <Button variant="outline" onClick={() => setAberto(true)}>
        Fora do cadastro
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Preços fora do cadastro</DialogTitle>
            <DialogDescription>
              Itens cobrados com preço diferente do cadastro e itens avulsos, do mais novo ao mais
              antigo.
            </DialogDescription>
          </DialogHeader>
          <div role="group" aria-label="Mostrar" className="flex flex-wrap gap-2">
            {FILTROS.map((f) => (
              <Button
                key={f.nome}
                size="sm"
                variant={f.tipo === tipo ? "default" : "outline"}
                aria-pressed={f.tipo === tipo}
                onClick={() => setTipo(f.tipo)}
              >
                {f.nome}
              </Button>
            ))}
          </div>
          {lista.isError && !itens ? (
            <AvisoDeErro
              mensagem="Não foi possível carregar a lista."
              onTentar={() => void lista.refetch()}
              tentando={lista.isFetching}
            />
          ) : !itens ? (
            <div role="status" aria-label="Carregando" className="flex justify-center p-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : itens.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">Nenhum item fora do cadastro.</p>
          ) : (
            <ul className="max-h-[60vh] divide-y overflow-y-auto">
              {itens.map((i) => (
                <li key={i.item_id} className="flex items-start justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium [overflow-wrap:anywhere]">
                      {i.quantidade > 1 ? `${i.quantidade}× ` : ""}
                      {i.item}
                    </p>
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {i.quem ?? "Pessoa sem nome no cadastro"}, {formatDateBR(i.quando, fuso)} às{" "}
                      {formatTimeBR(i.quando, fuso)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-medium">{formatCents(i.cobrado_cents)}</p>
                    <p className="text-xs text-muted-foreground">
                      {i.cadastro_cents === null
                        ? "Item avulso"
                        : `Cadastro: ${formatCents(i.cadastro_cents)}`}
                    </p>
                  </div>
                </li>
              ))}
              {lista.isError ? (
                <li className="py-3">
                  <AvisoDeErro
                    mensagem="Não foi possível carregar a lista."
                    onTentar={() => void lista.fetchNextPage()}
                    tentando={lista.isFetching}
                  />
                </li>
              ) : lista.hasNextPage ? (
                <li className="py-3 text-center">
                  <Button
                    variant="outline"
                    disabled={lista.isFetching}
                    onClick={() => void lista.fetchNextPage()}
                  >
                    Mostrar mais
                  </Button>
                </li>
              ) : null}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
