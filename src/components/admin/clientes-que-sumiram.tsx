import { useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BellOff, Copy, MessageCircle } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { EsqueletoDeClientes } from "@/components/admin/esqueleto-de-clientes";
import {
  criterio,
  lerClientesQueSumiram,
  mensagemDeRetorno,
  naoChamarMais,
  ultimoAtendimento,
  type ClienteQueSumiu,
  type CursorDeSumidos,
} from "@/lib/clientes/clientes-que-sumiram";
import { formatPhone } from "@/lib/comum/format";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

async function copiar(mensagem: string) {
  try {
    await navigator.clipboard.writeText(mensagem);
    toast.success("Mensagem copiada.");
  } catch {
    toast.error("Não foi possível copiar. Selecione o texto e copie.");
  }
}

type PaginaDeSumidos = Awaited<ReturnType<typeof lerClientesQueSumiram>>;

/** Lista de quem passou do ciclo de volta. Só montar para quem gerencia a loja. */
export function ClientesQueSumiram({ loja }: { loja: { id: string; name: string; slug: string } }) {
  const doRamo = useTextoDoRamo();
  const lista = useInfiniteQuery({
    queryKey: ["clientes-sumidos", loja.id],
    initialPageParam: null as CursorDeSumidos | null,
    queryFn: ({ pageParam }) => lerClientesQueSumiram(loja.id, pageParam),
    getNextPageParam: (pagina) => pagina?.proximo ?? undefined,
  });
  const clientes = lista.data?.pages.flatMap((p) => p?.clientes ?? []) ?? [];
  const qc = useQueryClient();
  const [aConfirmar, setAConfirmar] = useState<ClienteQueSumiu | null>(null);
  // otimista: a pessoa sai da lista na hora e volta se a gravação falhar
  const saida = useMutation({
    mutationFn: (c: ClienteQueSumiu) => naoChamarMais(loja.id, c.client_id),
    onMutate: async (c) => {
      const queryKey = ["clientes-sumidos", loja.id];
      // a leitura em andamento traria a pessoa de volta
      await qc.cancelQueries({ queryKey });
      // só o lugar desta pessoa: restaurar a lista inteira traria de volta quem saiu depois
      const paginas = qc.getQueryData<InfiniteData<PaginaDeSumidos>>(queryKey)?.pages ?? [];
      const pagina = paginas.findIndex((p) => p?.clientes.some((x) => x.client_id === c.client_id));
      const posicao = paginas[pagina]?.clientes.findIndex((x) => x.client_id === c.client_id) ?? 0;
      qc.setQueryData<InfiniteData<PaginaDeSumidos>>(
        queryKey,
        (dados) =>
          dados && {
            ...dados,
            pages: dados.pages.map(
              (p) => p && { ...p, clientes: p.clientes.filter((x) => x.client_id !== c.client_id) },
            ),
          },
      );
      return { pagina, posicao };
    },
    onSuccess: (_, c) => toast.success(`${c.nome} não será mais chamado.`),
    onError: async (_erro, c, contexto) => {
      // cancelar uma releitura depois desfaria a devolução: cancela antes de mexer
      await qc.cancelQueries({ queryKey: ["clientes-sumidos", loja.id] });
      qc.setQueryData<InfiniteData<PaginaDeSumidos>>(["clientes-sumidos", loja.id], (dados) => {
        if (!dados || !contexto) return dados;
        const jaVoltou = dados.pages.some((p) =>
          p?.clientes.some((x) => x.client_id === c.client_id),
        );
        if (jaVoltou) return dados;
        return {
          ...dados,
          pages: dados.pages.map(
            (p, i) =>
              p &&
              (i === contexto.pagina
                ? {
                    ...p,
                    clientes: [
                      ...p.clientes.slice(0, contexto.posicao),
                      c,
                      ...p.clientes.slice(contexto.posicao),
                    ],
                  }
                : p),
          ),
        };
      });
      toast.error("Não foi possível registrar o pedido. Tente de novo.");
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["clientes-sumidos", loja.id] }),
  });

  if (lista.isPending) {
    return <EsqueletoDeClientes rotulo={doRamo("Carregando clientes que sumiram")} />;
  }
  if (!lista.data) {
    return (
      <div role="alert" className="py-12 text-center text-sm text-muted-foreground">
        <p>{doRamo("Não foi possível carregar os clientes que sumiram.")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void lista.refetch()}
        >
          Tentar de novo
        </Button>
      </div>
    );
  }
  // com mais páginas, a lista vazia segue oferecendo "Carregar mais"
  if (clientes.length === 0 && !lista.hasNextPage) {
    return (
      <div className="mx-auto max-w-md py-12 text-center text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Ninguém passou do tempo de voltar.</p>
        <p className="mt-1">
          Aparece aqui quem está há mais tempo sem vir do que costuma e não tem horário marcado. O
          cálculo usa os atendimentos concluídos na agenda.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Quem veio há menos tempo aparece primeiro. Nada é enviado sozinho: a equipe copia a mensagem
        e envia quando quiser. Se a pessoa responder só SAIR (ou PARAR), o pedido é registrado
        sozinho. Se pedir de outro jeito, toque em “Não chamar mais”.
      </p>
      <ul className="grid gap-2">
        {clientes.map((c) => {
          const mensagem = mensagemDeRetorno(c, loja);
          const atendimento = ultimoAtendimento(c);
          return (
            <li
              key={c.client_id}
              className="grid gap-3 rounded-xl border border-border bg-card p-4 md:grid-cols-2 md:gap-6"
            >
              <div className="min-w-0">
                <h2 className="break-words font-medium">{c.nome}</h2>
                <p className="text-xs text-muted-foreground">{formatPhone(c.telefone)}</p>
                <p className="mt-2 text-sm">
                  Última visita há {c.dias_desde_ultima} dias
                  {atendimento ? `: ${atendimento}` : ""}.
                </p>
                <p className="text-xs text-muted-foreground">{criterio(c)}</p>
              </div>
              <div className="min-w-0 space-y-2">
                <p className="whitespace-pre-line break-words rounded-md bg-muted px-3 py-2 text-sm">
                  {mensagem}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    aria-label={`Copiar mensagem para ${c.nome}`}
                    onClick={() => void copiar(mensagem)}
                  >
                    <Copy className="mr-1 h-4 w-4" aria-hidden="true" />
                    Copiar mensagem
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Não chamar mais ${c.nome}`}
                    disabled={saida.isPending}
                    onClick={() => setAConfirmar(c)}
                  >
                    <BellOff className="mr-1 h-4 w-4" aria-hidden="true" />
                    Não chamar mais
                  </Button>
                  {c.conversa_id && (
                    <Button asChild size="sm" variant="outline">
                      <Link
                        to="/admin/atendimento"
                        search={{ conversation: c.conversa_id }}
                        aria-label={`Abrir no Atendimento a conversa de ${c.nome}`}
                      >
                        <MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />
                        Abrir no Atendimento
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {lista.isFetchNextPageError && (
        <p role="alert" className="text-center text-sm text-destructive">
          {doRamo("Não foi possível carregar mais clientes.")}
        </p>
      )}
      {lista.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            onClick={() => void lista.fetchNextPage()}
            disabled={lista.isFetchingNextPage}
          >
            {lista.isFetchingNextPage
              ? "Carregando…"
              : lista.isFetchNextPageError
                ? "Tentar de novo"
                : "Carregar mais"}
          </Button>
        </div>
      )}

      <AlertDialog open={!!aConfirmar} onOpenChange={(aberto) => !aberto && setAConfirmar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Não chamar mais {aConfirmar?.nome}?</AlertDialogTitle>
            <AlertDialogDescription>
              A pessoa sai desta lista e das campanhas de marketing do estabelecimento. Fica
              registrado quem marcou e quando. Os horários e o cadastro continuam como estão.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => aConfirmar && saida.mutate(aConfirmar)}>
              Não chamar mais
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
