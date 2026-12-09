/**
 * Plataforma: pedidos de remoção de estabelecimento não reivindicado do
 * catálogo (G4, migração 20261124002200). O perfil já sai da vitrine no pedido;
 * aqui a equipe acompanha e resolve: manter fora (fecha o pedido) ou restaurar
 * (devolve à vitrine, com motivo por escrito). Contato e motivo do pedido não
 * aparecem (ficam só no banco e saem em 6 meses).
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  platformListarPedidosDeRemocao,
  platformResolverPedidoDeRemocao,
  type PedidoDeRemocao,
} from "@/lib/marketplace/remocao.functions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export const Route = createFileRoute("/_authenticated/platform/remocoes-do-catalogo")({
  component: PlatformRemocoesPage,
});

const DATA = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

const STATUS: Record<string, string> = {
  removido_da_vitrine: "Fora da vitrine (aberto)",
  registrado_para_equipe: "Perfil reivindicado: só registro (aberto)",
  mantido_fora: "Mantido fora",
  restaurado: "Restaurado",
  arquivado: "Arquivado",
  superado_por_reivindicacao: "Superado: o estabelecimento reivindicou",
};

/** O que cada estado permite: manter (fechar) e restaurar (voltar à vitrine). */
const PODE_MANTER = new Set(["removido_da_vitrine", "registrado_para_equipe"]);
const PODE_RESTAURAR = new Set(["removido_da_vitrine", "mantido_fora"]);

type Decisao = "manter" | "restaurar";

function PlatformRemocoesPage() {
  const listar = useServerFn(platformListarPedidosDeRemocao);
  const resolver = useServerFn(platformResolverPedidoDeRemocao);
  const [pedidos, setPedidos] = useState<PedidoDeRemocao[] | null>(null);
  const [emAndamento, setEmAndamento] = useState<string | null>(null);
  // erro de leitura é diferente de fila vazia
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      setPedidos(await listar());
      setErroLeitura(null);
    } catch (e) {
      setErroLeitura((e as Error).message || "Não foi possível carregar os pedidos.");
    }
  }, [listar]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function agir(decisao: Decisao, p: PedidoDeRemocao) {
    let motivo: string | null = null;
    if (decisao === "restaurar") {
      // devolver à vitrine contraria o pedido do titular: exige o porquê
      motivo =
        window
          .prompt(
            `Restaurar ${p.slug} devolve o perfil à vitrine. Escreva o motivo (ex.: pedido feito por quem não é o titular, confirmado com o estabelecimento):`,
          )
          ?.trim() ?? "";
      if (motivo.length < 3) {
        toast.error("Restauração não feita: escreva o motivo (3 caracteres ou mais).");
        return;
      }
    }
    setEmAndamento(`${decisao}:${p.id}`);
    try {
      const r = await resolver({ data: { id: p.id, decisao, motivo } });
      toast.success(
        r.status === "restaurado"
          ? "Perfil restaurado."
          : r.status === "arquivado"
            ? "Registro arquivado."
            : "Pedido concluído: perfil fora.",
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setEmAndamento(null);
      await carregar();
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Remoções do catálogo</h1>
        <p className="text-sm text-muted-foreground">
          Pedidos de remoção de estabelecimentos que ninguém reivindicou. O perfil sai da vitrine,
          da busca e do sitemap no momento do pedido. Manter fora fecha o pedido; restaurar devolve
          o perfil à vitrine e exige o motivo por escrito.
        </p>
      </div>

      {erroLeitura ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">
            Não foi possível carregar os pedidos: {erroLeitura}
          </p>
          <Button size="sm" variant="outline" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : pedidos === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : pedidos.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">Nenhum pedido de remoção.</Card>
      ) : (
        <ul className="space-y-2">
          {pedidos.map((p) => (
            <li key={p.id}>
              <Card className="flex flex-wrap items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{p.slug}</div>
                  <div className="text-xs text-muted-foreground">
                    {[p.cidade, p.uf].filter(Boolean).join(", ") || "cidade não informada"}; pedido
                    em {DATA.format(new Date(p.created_at))}
                    {p.tem_contato ? ", com contato autorizado" : ", sem contato"}
                    {p.resolvido_em
                      ? `; resolvido em ${DATA.format(new Date(p.resolvido_em))}`
                      : ""}
                  </div>
                </div>
                <Badge variant="secondary">{STATUS[p.status] ?? p.status}</Badge>
                {PODE_MANTER.has(p.status) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={emAndamento !== null}
                    onClick={() => void agir("manter", p)}
                  >
                    {emAndamento === `manter:${p.id}` ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    {p.status === "registrado_para_equipe" ? "Arquivar" : "Manter fora"}
                  </Button>
                ) : null}
                {PODE_RESTAURAR.has(p.status) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={emAndamento !== null}
                    onClick={() => void agir("restaurar", p)}
                  >
                    {emAndamento === `restaurar:${p.id}` ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    Restaurar
                  </Button>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
