import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Tooltip, Cell } from "recharts";

/**
 * Gráfico de distribuição de notas, isolado num módulo próprio DE PROPÓSITO.
 *
 * O `routeTree.gen.ts` importa TODAS as rotas estaticamente, então qualquer
 * `import` de nível de módulo numa tela de painel entra no grafo da ENTRADA — e
 * a home pública ganhava `modulepreload` de `vendor-charts`. Medido no ensaio:
 * 380 KiB de recharts/d3 baixados por quem só abriu a página inicial de
 * marketing.
 *
 * Mantendo o recharts atrás de um `lazy()`, o pedaço só é buscado quando a tela
 * que usa gráfico é aberta.
 */
export default function GraficoDistribuicaoNps({
  distribuicao,
  corDaBarra,
}: {
  distribuicao: Array<{ score: number; count: number }>;
  corDaBarra: (score: number) => string;
}) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={distribuicao}>
        <XAxis dataKey="score" stroke="hsl(var(--muted-foreground))" fontSize={12} />
        <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} allowDecimals={false} />
        <Tooltip
          contentStyle={{
            background: "hsl(var(--card))",
            border: "1px solid hsl(var(--border))",
            borderRadius: 6,
            fontSize: 12,
          }}
        />
        <Bar dataKey="count" radius={[4, 4, 0, 0]}>
          {distribuicao.map((d) => (
            <Cell key={d.score} fill={corDaBarra(d.score)} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
