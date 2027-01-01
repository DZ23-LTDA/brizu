import { EM_ABERTO, FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { formatCents } from "@/lib/comum/format";
import { lerMinhasComissoes } from "@/lib/financeiro/comissoes";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useActiveShop } from "@/hooks/use-active-shop";
import { ContextSwitcher } from "@/components/context-switcher";
import { MinhaMetaNoPainel } from "@/components/metas/minha-meta-no-painel";
import { hojeNaLoja, instanteNaLoja, rotuloDia, somarDias } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/professional/")({
  component: ProDashboard,
});

type Stats = {
  upcoming: number;
  comissaoDoMesCentavos: number;
  /** `null`: o banco ainda não informa, e o cartão não aparece */
  comissaoDeHojeCentavos: number | null;
  rating: number | null;
  todayCount: number;
};

function ProDashboard() {
  // loja do contexto de profissional ativo, ou a única possível (nunca a "primeira")
  const {
    shop,
    shopId: lojaResolvida,
    precisaEscolher,
    loading: lojaCarregando,
  } = useActiveShop({ kind: "professional" });
  // terminou sem loja resolvida e sem escolha pendente: não há loja de profissional (não fica
  // "carregando"). Usa a loja RESOLVIDA, não a carregada: logo após uma troca válida o
  // objeto da loja nova ainda não chegou, e isso não é "sem loja".
  const semLoja = !lojaCarregando && !lojaResolvida && !precisaEscolher;
  // loja de onde vieram os dados na tela: na troca A→B os da A não aparecem
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  const carregado = !!shop?.id && lojaDosDados === shop.id;
  const [stats, setStats] = useState<Stats>({
    upcoming: 0,
    comissaoDoMesCentavos: 0,
    comissaoDeHojeCentavos: null,
    rating: null,
    todayCount: 0,
  });
  const [loading, setLoading] = useState(true);
  // loja cuja última carga falhou (rede caiu, consulta recusada): a tela mostra o erro com
  // "Tentar de novo" em vez de ficar presa em "…" ou exibir zeros que não são verdade
  const [lojaComFalha, setLojaComFalha] = useState<string | null>(null);
  const falhou = !!shop?.id && lojaComFalha === shop.id;
  const [tentativa, setTentativa] = useState(0);
  // troca de loja: a carga nova começa já neste render (nenhum quadro com dado da carga
  // anterior antes de o efeito rodar)
  const [lojaDaTela, setLojaDaTela] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaTela) {
    setLojaDaTela(shop?.id ?? null);
    setLoading(true);
    setLojaComFalha(null);
  }

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    const fuso = shop.timezone;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLojaComFalha(null);
      try {
        // localizar profissional ligado ao user
        const { data: pros, error: erroPros } = await supabase.rpc("my_professional_records");
        if (erroPros) throw erroPros;
        const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === loja) ?? null;
        const profId = (prof as { id?: string } | null)?.id;
        if (!profId) {
          if (!cancelled) {
            setStats({
              upcoming: 0,
              comissaoDoMesCentavos: 0,
              comissaoDeHojeCentavos: null,
              rating: null,
              todayCount: 0,
            });
            setLojaDosDados(loja);
            setLoading(false);
          }
          return;
        }

        const now = new Date();
        // "hoje" é o do calendário da loja
        const hoje = hojeNaLoja(now, fuso);
        const meiaNoite = (dia: string) => instanteNaLoja(dia, "00:00", fuso).toISOString();
        const todayStart = meiaNoite(hoje);
        const todayEnd = meiaNoite(somarDias(hoje, 1));

        const [proximos, deHoje, comissoes] = await Promise.all([
          supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("professional_id", profId)
            .gte("starts_at", now.toISOString())
            .in("status", [...EM_ABERTO]),
          supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("professional_id", profId)
            .gte("starts_at", todayStart)
            .lt("starts_at", todayEnd)
            // o que ainda vai atender ou já atendeu: cancelado e falta não entram
            .not("status", "in", FILTRO_LIBERA_HORARIO),
          // o mesmo número da tela Minhas comissões e da Sofia (lança se a leitura falhar)
          lerMinhasComissoes(loja),
        ]);
        // consulta recusada não vira "0": é falha, e o número na tela seria mentira
        const erro = proximos.error ?? deHoje.error;
        if (erro) throw erro;

        if (cancelled) return;
        setStats({
          upcoming: proximos.count ?? 0,
          comissaoDoMesCentavos: comissoes.mes_centavos,
          comissaoDeHojeCentavos: comissoes.hoje_centavos ?? null,
          rating: null,
          todayCount: deHoje.count ?? 0,
        });
        setLojaDosDados(loja);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        logger.error("Painel do profissional: falha ao carregar", resumoDoErro(e));
        setLojaComFalha(loja);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop?.id, shop?.timezone, tentativa]);

  // valor de um card: "—" na falha, "…" enquanto carrega, o número quando é da loja em vigor
  const valor = (pronto: () => string) => (falhou ? "—" : loading || !carregado ? "…" : pronto());
  const pronto = carregado && !loading && !falhou;
  const cards: Array<{ label: string; value: string; ajuda?: string }> = [
    { label: "Hoje", value: valor(() => String(stats.todayCount)) },
    { label: "Próximos atendimentos", value: valor(() => String(stats.upcoming)) },
    ...(pronto && stats.comissaoDeHojeCentavos === null
      ? []
      : [
          {
            label: "Comissão de hoje",
            value: valor(() => formatCents(stats.comissaoDeHojeCentavos ?? 0)),
            ajuda:
              pronto && stats.comissaoDeHojeCentavos === 0
                ? "Aparece aqui quando você conclui um atendimento com comissão."
                : undefined,
          },
        ]),
    {
      label: "Comissão do mês",
      value: valor(() => formatCents(stats.comissaoDoMesCentavos)),
    },
    {
      label: "Data",
      value: shop
        ? rotuloDia(hojeNaLoja(new Date(), shop.timezone), { day: "2-digit", month: "short" })
        : "…",
    },
  ];

  return (
    <div className="space-y-6">
      {precisaEscolher && (
        // você atende em mais de uma loja e nenhuma está escolhida: a tela não adivinha
        <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span role="status">
            Você atende em mais de um estabelecimento. Escolha qual para continuar:
          </span>
          <ContextSwitcher compact />
        </Card>
      )}
      {semLoja && (
        <Card role="status" className="p-4 text-sm">
          Nenhum estabelecimento encontrado para o seu perfil de profissional.
        </Card>
      )}
      <h1 className="text-2xl font-bold">Meu painel</h1>
      {falhou && (
        <Card role="alert" className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span>Não foi possível carregar o seu painel. Confira a conexão.</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              // o alerta (e o botão) somem já: duplo clique não dispara duas cargas
              setLojaComFalha(null);
              setLoading(true);
              setTentativa((t) => t + 1);
            }}
          >
            Tentar de novo
          </Button>
        </Card>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((s) => (
          <Card key={s.label} className="p-5">
            <div className="text-sm text-muted-foreground">{s.label}</div>
            <div className="mt-2 text-2xl font-bold">{s.value}</div>
            {s.ajuda && <p className="mt-1 text-xs text-muted-foreground">{s.ajuda}</p>}
          </Card>
        ))}
      </div>
      {shop && <MinhaMetaNoPainel key={shop.id} loja={shop.id} />}
    </div>
  );
}
