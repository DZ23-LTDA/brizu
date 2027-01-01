import { useInfiniteQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { fraseDaMudanca, quemFez, type CursorDoHistorico } from "@/lib/loja/historico-da-equipe";
import { historicoDaEquipe } from "@/lib/loja/historico-da-equipe.functions";
import { relogioDaLoja } from "@/lib/shop-clock";

type Props = {
  shop: { id: string; owner_id: string; timezone: string };
  membros: { user_id: string; role: string }[];
};

/** Quem entrou, saiu ou mudou de papel. Só para a dona e as sócias; o banco confere de novo. */
export function HistoricoDaEquipe({ shop, membros }: Props) {
  const { user } = useAuth();
  const podeVer =
    !!user &&
    (shop.owner_id === user.id || membros.some((m) => m.user_id === user.id && m.role === "owner"));
  const ler = useServerFn(historicoDaEquipe);
  // a equipe faz parte da chave: mudou alguém, o histórico é lido de novo
  const equipe = membros.map((m) => `${m.user_id}:${m.role}`).join();
  const historico = useInfiniteQuery({
    queryKey: ["historico-da-equipe", shop.id, user?.id, equipe],
    enabled: podeVer,
    initialPageParam: null as CursorDoHistorico | null,
    queryFn: ({ pageParam }) => ler({ data: { shopId: shop.id, cursor: pageParam } }),
    getNextPageParam: (pagina) => pagina?.proximo ?? null,
  });
  const paginas = historico.data?.pages;
  if (!podeVer || paginas?.includes(null)) return null;

  const fuso = relogioDaLoja(shop);
  const itens = paginas?.flatMap((p) => p?.itens ?? []) ?? [];
  const comecou = paginas?.[0]?.comecou_em;
  const desde = comecou ? `O histórico começa em ${formatDateBR(comecou, fuso)}.` : null;

  return (
    <Card>
      <div className="border-b border-border p-4">
        <h2 className="font-semibold">Histórico da equipe</h2>
        <p className="text-sm text-muted-foreground">Quem entrou, saiu ou mudou de papel.</p>
      </div>
      {historico.isPending ? (
        <p role="status" className="p-8 text-center text-sm text-muted-foreground">
          Carregando...
        </p>
      ) : itens.length > 0 ? (
        <ul className="divide-y divide-border">
          {itens.map((m) => (
            <li key={m.id} className="p-4">
              <div className="break-words text-sm font-medium">{fraseDaMudanca(m)}</div>
              <div className="break-words text-xs text-muted-foreground">
                {quemFez(m)}, em {formatDateBR(m.quando, fuso)} às {formatTimeBR(m.quando, fuso)}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        !historico.isError && (
          <p className="p-8 text-center text-sm text-muted-foreground">
            Nenhuma mudança registrada ainda.{" "}
            {desde ?? "As mudanças passam a aparecer aqui a partir de agora."}
          </p>
        )
      )}
      {historico.isError ? (
        <AvisoDeErro
          className="m-4"
          mensagem="Não foi possível carregar o histórico da equipe."
          tentando={historico.isFetching}
          onTentar={() =>
            void (historico.isFetchNextPageError ? historico.fetchNextPage() : historico.refetch())
          }
        />
      ) : historico.hasNextPage ? (
        <div className="border-t border-border p-4">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full"
            disabled={historico.isFetchingNextPage}
            onClick={() => void historico.fetchNextPage()}
          >
            {historico.isFetchingNextPage ? "Carregando…" : "Ver mais"}
          </Button>
        </div>
      ) : (
        itens.length > 0 &&
        desde && <p className="border-t border-border p-4 text-xs text-muted-foreground">{desde}</p>
      )}
    </Card>
  );
}
