import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUserContexts } from "@/hooks/use-contexts";
import {
  cadastrarDominio,
  lerDominios,
  removerDominio,
  type DominioDaLoja,
} from "@/lib/loja/dominio-proprio";
import { conferirDominioDaLoja } from "@/lib/loja/dominio-proprio.functions";
import { donaDaLoja } from "@/lib/loja/gerencia-da-loja";
import type { Conferencia } from "@/lib/loja/dominio-proprio.server";
import { nomeDoRegistro, valorDoRegistro } from "@/lib/loja/registro-do-dominio";

const RESPOSTAS: Record<Conferencia, string> = {
  conferida: "Posse conferida.",
  sem_registro: "O registro ainda não apareceu. O DNS pode levar algumas horas.",
  valor_errado: "O registro existe, mas com outro valor. Copie o valor abaixo e tente de novo.",
  nao_consultado: "Não conseguimos consultar o DNS agora. Tente de novo.",
  nao_encontrado: "Esse domínio não está mais na lista. Atualize a tela.",
  codigo_vencido: "O código venceu. Adicione o mesmo domínio de novo para gerar outro.",
  sem_plano: "O domínio próprio não faz parte do seu plano.",
  muitas_tentativas: "Muitas conferências seguidas. Espere um pouco e tente de novo.",
};

const ESTADOS: Record<DominioDaLoja["estado"], string> = {
  aguardando: "aguardando",
  ativo: "ativo",
  problema: "com problema",
};

function Dominio({
  shopId,
  item,
  podeMudar,
  onMudou,
}: {
  shopId: string;
  item: DominioDaLoja;
  podeMudar: boolean;
  onMudou: () => void;
}) {
  const conferir = useMutation({
    mutationFn: () => conferirDominioDaLoja({ data: { shopId, id: item.id } }),
    onSuccess: onMudou,
  });
  const remover = useMutation({
    mutationFn: () => removerDominio(shopId, item.id),
    onSuccess: onMudou,
  });
  const erro = conferir.error ?? remover.error;

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-all font-medium">{item.dominio}</span>
        <Badge variant={item.estado === "problema" ? "destructive" : "outline"}>
          {ESTADOS[item.estado]}
        </Badge>
      </div>
      {item.estado === "problema" && (
        <p className="text-sm">
          O endereço parou de responder. Confira se o registro TXT abaixo continua no seu DNS, se o
          seu plano está em dia e se a sua página está publicada.
        </p>
      )}
      {item.estado === "ativo" && (
        <p className="text-sm text-muted-foreground">
          Mantenha o registro TXT no seu DNS: ele é conferido todo dia.
        </p>
      )}
      {item.vencido && (
        <p className="text-sm">
          O código venceu. Adicione o mesmo domínio de novo para gerar outro.
        </p>
      )}
      {item.estado !== "ativo" && !item.vencido && (
        <div className="space-y-2 text-sm">
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Entre no site onde você comprou o domínio e abra a parte de DNS.</li>
            <li>Crie um registro novo do tipo TXT com o nome e o valor abaixo.</li>
            <li>Salve, espere um pouco e toque em Conferir. Pode levar algumas horas.</li>
            <li>Não apague o registro depois: ele é conferido todo dia.</li>
          </ol>
          <dl className="grid gap-1">
            <dt className="text-muted-foreground">Nome (alguns sites pedem só _brizu)</dt>
            <dd className="break-all font-mono">{nomeDoRegistro(item.dominio)}</dd>
            <dt className="text-muted-foreground">Valor</dt>
            <dd className="break-all font-mono">{valorDoRegistro(item.codigo)}</dd>
          </dl>
        </div>
      )}
      {conferir.data && (
        <p role="status" className="text-sm">
          {RESPOSTAS[conferir.data]}
        </p>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro.message}
        </p>
      )}
      {podeMudar && (
        <div className="flex flex-wrap gap-2">
          {item.estado !== "ativo" && !item.vencido && (
            <Button
              size="sm"
              onClick={() => conferir.mutate()}
              disabled={conferir.isPending}
              aria-label={`Conferir ${item.dominio}`}
            >
              {conferir.isPending ? "Conferindo…" : "Conferir"}
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                disabled={remover.isPending}
                aria-label={`Remover ${item.dominio}`}
              >
                Remover
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remover {item.dominio}?</AlertDialogTitle>
                <AlertDialogDescription>
                  O domínio deixa de apontar para a sua página. Para usá-lo de novo, é preciso
                  conferir outra vez.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Voltar</AlertDialogCancel>
                <AlertDialogAction onClick={() => remover.mutate()}>
                  Remover domínio
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </li>
  );
}

/** Domínio próprio da vitrine (PLANO-BRIZU 1.232): só a dona vê; o banco recusa os demais. */
export function DominioProprio({ shopId }: { shopId: string }) {
  const { contexts } = useUserContexts();
  return donaDaLoja(contexts, shopId) ? <DominiosDaDona shopId={shopId} /> : null;
}

function DominiosDaDona({ shopId }: { shopId: string }) {
  const [novo, setNovo] = useState("");
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["dominios", shopId],
    queryFn: () => lerDominios(shopId),
  });
  const cadastrar = useMutation({
    mutationFn: () => cadastrarDominio(shopId, novo),
    onSuccess: () => {
      setNovo("");
      void refetch();
    },
  });

  return (
    <Card className="space-y-4 p-6">
      <h2 className="font-semibold">Seu próprio domínio</h2>
      <p className="text-sm text-muted-foreground">
        Quem digitar o seu endereço vai para a sua página no Brizu, onde se agenda e paga. O
        endereço só passa a funcionar depois que o Brizu ativar o apontamento dele no servidor.
      </p>
      {isError && !data ? (
        <AvisoDeErro
          mensagem="Não foi possível ler os seus domínios."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : !data ? (
        <div className="flex items-center gap-2 text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
        </div>
      ) : (
        <>
          {data.dominios.length > 0 && (
            <ul className="space-y-3">
              {data.dominios.map((item) => (
                <Dominio
                  key={item.id}
                  shopId={shopId}
                  item={item}
                  podeMudar={data.pode_mudar}
                  onMudou={() => void refetch()}
                />
              ))}
            </ul>
          )}
          {!data.pode_mudar ? (
            <p className="text-sm">Só a dona principal cadastra ou remove domínios.</p>
          ) : !data.no_plano ? (
            <p className="text-sm">O domínio próprio não faz parte do seu plano.</p>
          ) : (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (novo.trim()) cadastrar.mutate();
              }}
            >
              <div className="grid min-w-56 flex-1 gap-1.5">
                <Label htmlFor="dominio-novo">Seu domínio</Label>
                <Input
                  id="dominio-novo"
                  value={novo}
                  onChange={(e) => setNovo(e.target.value)}
                  placeholder="suaempresa.com.br"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  maxLength={253}
                />
              </div>
              <Button type="submit" disabled={cadastrar.isPending || !novo.trim()}>
                Adicionar domínio
              </Button>
              {cadastrar.error && (
                <p role="alert" className="w-full text-sm text-destructive">
                  {cadastrar.error.message}
                </p>
              )}
            </form>
          )}
        </>
      )}
    </Card>
  );
}
