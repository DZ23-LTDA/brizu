import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Eye, CalendarCheck, TrendingUp, Loader2 } from "lucide-react";
import { logger } from "@/lib/infra/logger";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useActiveShop } from "@/hooks/use-active-shop";
import { LogoMarca } from "@/components/logo-marca";
import { SeletorDePeriodo, type Periodo } from "@/components/admin/seletor-de-periodo";
import { DestaqueDaLoja } from "@/components/admin/destaque-da-loja";
import { relogioDaLoja } from "@/lib/shop-clock";
import { contarEventos } from "@/lib/loja/leituras-do-crescimento";

const TIPOS = [
  "shop_view",
  "whatsapp_click",
  "book_click",
  "booking_completed",
  "search",
  "city_view",
] as const;
type Contagens = Record<(typeof TIPOS)[number], number>;
const ZERADAS: Contagens = {
  shop_view: 0,
  whatsapp_click: 0,
  book_click: 0,
  booking_completed: 0,
  search: 0,
  city_view: 0,
};

export const Route = createFileRoute("/_authenticated/admin/marketplace")({
  head: () => ({
    meta: [{ title: "Marketplace Analytics | Brizu" }, { name: "robots", content: "noindex" }],
  }),
  component: MarketplaceAnalyticsPage,
});

function MarketplaceAnalyticsPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const [period, setPeriod] = useState<Periodo>(30);
  const [contados, setContados] = useState<Contagens>(ZERADAS);
  const [loading, setLoading] = useState(true);

  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    // na troca de loja, limpa na hora e descarta a resposta atrasada da anterior
    setContados(ZERADAS);
    setErro(null);
    if (!shop?.id) {
      setLoading(false);
      return;
    }
    let cancelado = false;
    setLoading(true);
    const days = period;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    (async () => {
      // A coluna é `event_type`. Era `event`, e o `as never` no `.from()`
      // desligava a checagem de tipo do Supabase — então o erro
      // `column "event" does not exist` nunca aparecia em lugar nenhum: o
      // `data` vinha null, o `?? []` transformava em lista vazia e o painel
      // mostrava zero em todos os KPIs, como se a loja não tivesse visita.
      // contagem no banco, por tipo: somar uma lista lida cortava em 1.000 eventos sem aviso
      try {
        const contagens = await Promise.all(
          TIPOS.map((tipo) => contarEventos(shop.id, since, tipo)),
        );
        if (cancelado) return;
        setContados(Object.fromEntries(TIPOS.map((tipo, i) => [tipo, contagens[i]])) as Contagens);
      } catch (e) {
        if (cancelado) return;
        // Falha de leitura é ERRO, não "nenhuma visita".
        logger.error("[marketplace] falha ao ler analytics", e);
        setErro("Não foi possível carregar as métricas.");
      }
      setLoading(false);
    })();
    return () => {
      cancelado = true;
    };
  }, [shop?.id, period]);

  const kpis = useMemo(
    () => ({
      ...contados,
      total: TIPOS.reduce((soma, tipo) => soma + contados[tipo], 0),
      conversionRate:
        contados.shop_view > 0 ? (contados.booking_completed / contados.shop_view) * 100 : 0,
    }),
    [contados],
  );

  return (
    <div className="space-y-6 p-4 md:p-6">
      <header className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold">Marketplace Analytics</h1>
          <p className="text-sm text-muted-foreground">
            Métricas de visibilidade e conversão do seu estabelecimento no marketplace.
          </p>
        </div>
        <SeletorDePeriodo valor={period} onMudar={setPeriod} />
      </header>

      {shop?.id ? (
        <DestaqueDaLoja key={shop.id} shopId={shop.id} fuso={relogioDaLoja(shop)} />
      ) : null}

      {erro ? (
        /* Falha de leitura tem de APARECER. Antes o erro virava lista vazia e a
           tela mostrava zero em todos os KPIs — indistinguível de uma loja que
           realmente não teve visita nenhuma. */
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-center">
          <p className="text-sm font-medium text-destructive">{erro}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Os números abaixo não representam o período. Tente novamente.
          </p>
        </div>
      ) : loading ? (
        <div className="grid place-items-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi icon={<Eye className="h-5 w-5" />} label="Visualizações" value={kpis.shop_view} />
            <Kpi
              icon={<LogoMarca marca="whatsapp" className="h-5 w-5" />}
              label="Cliques WhatsApp"
              value={kpis.whatsapp_click}
            />
            <Kpi
              icon={<CalendarCheck className="h-5 w-5 text-status-aviso-fg" />}
              label="Cliques Agendar"
              value={kpis.book_click}
            />
            <Kpi
              icon={<TrendingUp className="h-5 w-5 text-primary" />}
              label="Conversões"
              value={kpis.booking_completed}
              subtitle={`${kpis.conversionRate.toFixed(1)}% taxa`}
            />
          </div>

          <Tabs defaultValue="resumo">
            <TabsList>
              <TabsTrigger value="resumo">Resumo</TabsTrigger>
              <TabsTrigger value="buscas">Buscas ({kpis.search})</TabsTrigger>
            </TabsList>
            <TabsContent value="resumo">
              <Card className="p-5 text-sm space-y-2">
                <p className="text-muted-foreground">
                  Últimos {period} dias, {kpis.total} eventos totais.
                </p>
                <ul className="space-y-1">
                  <li>
                    Visualizações: <b>{kpis.shop_view}</b>
                  </li>
                  <li>
                    Cliques WhatsApp: <b>{kpis.whatsapp_click}</b>
                  </li>
                  <li>
                    Cliques Agendar: <b>{kpis.book_click}</b>
                  </li>
                  <li>
                    Agendamentos concluídos: <b>{kpis.booking_completed}</b>
                  </li>
                  <li>
                    Buscas com seu estabelecimento: <b>{kpis.search}</b>
                  </li>
                </ul>
              </Card>
            </TabsContent>
            <TabsContent value="buscas">
              <Card className="p-5 text-sm text-muted-foreground">
                {kpis.search} eventos de busca relacionados à sua cidade/UF nos últimos {period}{" "}
                dias.
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

function Kpi({
  icon,
  label,
  value,
  subtitle,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  subtitle?: string;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-2 text-2xl font-bold">{value.toLocaleString("pt-BR")}</div>
      {subtitle && <div className="text-xs text-muted-foreground mt-1">{subtitle}</div>}
    </Card>
  );
}
