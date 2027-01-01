/**
 * Plataforma: pedidos de remoção de estabelecimento não reivindicado do
 * catálogo (G4, migração 20261124002200). O perfil já sai da vitrine no pedido;
 * aqui a equipe acompanha e resolve: manter fora (fecha o pedido) ou restaurar
 * (devolve à vitrine, com motivo por escrito). Contato e motivo do pedido não
 * aparecem (ficam só no banco e saem em 6 meses).
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  platformListarPedidosDeRemocao,
  platformResolverPedidoDeRemocao,
  type PaginaDePedidosDeRemocao,
  type PedidoDeRemocao,
} from "@/lib/marketplace/remocao.functions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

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
type Filtro = "abertos" | "resolvidos";

const FILTROS: Array<{ valor: Filtro; rotulo: string }> = [
  { valor: "abertos", rotulo: "Aguardando a equipe" },
  { valor: "resolvidos", rotulo: "Resolvidos" },
];

function PlatformRemocoesPage() {
  const listar = useServerFn(platformListarPedidosDeRemocao);
  const resolver = useServerFn(platformResolverPedidoDeRemocao);
  const [filtro, setFiltro] = useState<Filtro>("abertos");
  const [pedidos, setPedidos] = useState<PedidoDeRemocao[] | null>(null);
  const [proxima, setProxima] = useState<PaginaDePedidosDeRemocao["proxima"]>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [erroMais, setErroMais] = useState<string | null>(null);
  const [emAndamento, setEmAndamento] = useState<string | null>(null);
  // erro de leitura é diferente de fila vazia
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  // resposta de um filtro antigo (troca rápida de aba) não sobrescreve a atual
  const leitura = useRef(0);
  // filtro em vigor agora, para quem terminou depois de uma troca de aba
  const filtroAtual = useRef<Filtro>(filtro);
  filtroAtual.current = filtro;
  // decisão e "carregar mais" nunca ao mesmo tempo: uma página lida antes da
  // decisão não volta a mostrar o pedido que acabou de sair da fila
  const ocupado = emAndamento !== null || carregandoMais;

  const carregar = useCallback(async () => {
    const minha = ++leitura.current;
    setErroMais(null);
    try {
      const r = await listar({ data: { filtro, depoisDe: null } });
      if (minha !== leitura.current) return;
      setPedidos(r.pedidos);
      setProxima(r.proxima);
      setErroLeitura(null);
    } catch (e) {
      if (minha !== leitura.current) return;
      setErroLeitura(mensagemDeErroParaTela(e, "Não foi possível carregar os pedidos."));
    }
  }, [listar, filtro]);

  useEffect(() => {
    // aba nova começa limpa: nem a lista nem o erro da aba anterior ficam na tela
    setPedidos(null);
    setProxima(null);
    setErroLeitura(null);
    void carregar();
  }, [carregar]);

  async function carregarMais() {
    if (!proxima) return;
    const minha = leitura.current;
    setCarregandoMais(true);
    setErroMais(null);
    try {
      const r = await listar({ data: { filtro, depoisDe: proxima } });
      if (minha !== leitura.current) return;
      setPedidos((atuais) => [...(atuais ?? []), ...r.pedidos]);
      setProxima(r.proxima);
    } catch (e) {
      if (minha !== leitura.current) return;
      setErroMais(mensagemDeErroParaTela(e, "Não foi possível carregar mais pedidos."));
    } finally {
      setCarregandoMais(false);
    }
  }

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
    const filtroDaAcao = filtro;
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
      // trocou de aba enquanto a decisão saía: a aba nova já carregou a própria
      // lista, e nada desta decisão mexe nela
      if (filtroAtual.current !== filtroDaAcao) return;
      if (filtroDaAcao === "abertos") {
        // resolvido sai da fila sem recarregar: quem já carregou várias páginas
        // não volta para o começo a cada decisão
        setPedidos((atuais) => atuais?.filter((x) => x.id !== p.id) ?? null);
      } else {
        await carregar();
      }
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      if (filtroAtual.current === filtroDaAcao) await carregar();
    } finally {
      setEmAndamento(null);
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

      <div role="group" aria-label="Filtrar pedidos" className="flex flex-wrap gap-2">
        {FILTROS.map((f) => (
          <Button
            key={f.valor}
            size="sm"
            variant={filtro === f.valor ? "default" : "outline"}
            aria-pressed={filtro === f.valor}
            // decisão ou página em andamento: a aba fica parada até a resposta
            disabled={ocupado}
            onClick={() => setFiltro(f.valor)}
          >
            {f.rotulo}
          </Button>
        ))}
      </div>

      {erroLeitura ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">{erroLeitura}</p>
          <Button size="sm" variant="outline" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : pedidos === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : pedidos.length === 0 && !proxima ? (
        <Card className="p-6 text-sm text-muted-foreground">
          {filtro === "abertos"
            ? "Nenhum pedido aguardando a equipe."
            : "Nenhum pedido resolvido ainda."}
        </Card>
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
                    disabled={ocupado}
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
                    disabled={ocupado}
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

      {/* a fila esvaziada por decisões ainda pode ter páginas: o botão continua */}
      {pedidos && (pedidos.length > 0 || proxima) && !erroLeitura ? (
        <div className="space-y-2">
          {erroMais ? (
            <p role="alert" className="text-sm text-destructive">
              {erroMais}
            </p>
          ) : null}
          {proxima ? (
            <Button
              size="sm"
              variant="outline"
              disabled={ocupado}
              onClick={() => void carregarMais()}
            >
              {carregandoMais ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              Carregar mais
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">Fim da lista.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
