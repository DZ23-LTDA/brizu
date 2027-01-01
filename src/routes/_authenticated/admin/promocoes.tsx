import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { SimpleCrud } from "@/components/admin/simple-crud";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { formatMoney } from "@/lib/comum/format";
import { rotulo, TIPO_DE_CUPOM } from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/admin/promocoes")({
  component: PromocoesPage,
});

// extract(dow): 0=domingo ... 6=sábado, avaliado no relógio da loja pelo banco
const DIAS_DA_SEMANA = [
  { value: "0", label: "Domingo", curto: "Dom" },
  { value: "1", label: "Segunda", curto: "Seg" },
  { value: "2", label: "Terça", curto: "Ter" },
  { value: "3", label: "Quarta", curto: "Qua" },
  { value: "4", label: "Quinta", curto: "Qui" },
  { value: "5", label: "Sexta", curto: "Sex" },
  { value: "6", label: "Sábado", curto: "Sáb" },
] as const;

function textoDosDias(valor: unknown): string {
  if (!Array.isArray(valor) || valor.length === 0) return "Todos os dias";
  const nums = valor.map((v) => String(v));
  return DIAS_DA_SEMANA.filter((d) => nums.includes(d.value))
    .map((d) => d.curto)
    .join(", ");
}

function textoDaData(valor: unknown): string {
  if (valor === null || valor === undefined || valor === "") return "—";
  const texto = String(valor).slice(0, 10);
  const [ano, mes, dia] = texto.split("-");
  if (!ano || !mes || !dia) return texto;
  return `${dia}/${mes}/${ano}`;
}

function PromocoesPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const shopId = shop?.id ?? null;
  const [aba, setAba] = useState("promocoes");

  // serviços ativos da loja: opções do multiselect e dos nomes nas colunas
  const { data: servicos = [] } = useQuery({
    queryKey: ["promocoes-servicos", shopId],
    enabled: !!shopId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("services")
        .select("id,name")
        .eq("shop_id", shopId as string)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return (data ?? []) as unknown as { id: string; name: string }[];
    },
  });

  const opcoesDeServico = servicos.map((s) => ({ value: s.id, label: s.name }));
  const nomePorServico = new Map(servicos.map((s) => [s.id, s.name]));
  const textoDosServicos = (valor: unknown): string => {
    if (!Array.isArray(valor) || valor.length === 0) return "Todos os serviços";
    const nomes = valor.map((id) => nomePorServico.get(String(id)) ?? "serviço removido");
    return nomes.join(", ");
  };

  return (
    <Tabs value={aba} onValueChange={setAba}>
      <TabsList>
        <TabsTrigger value="promocoes">Promoções</TabsTrigger>
        <TabsTrigger value="noticias">Notícias</TabsTrigger>
      </TabsList>

      <TabsContent value="promocoes" className="mt-6">
        <SimpleCrud
          title="Promoções de desconto"
          description="Desconto nos serviços, dias e datas que você escolher. Promoção e cupom não se somam: vale o maior. A comissão da promoção é calculada sobre o valor com desconto."
          table="shop_promotions"
          // ninguém apaga pela sessão (RLS espelha coupons): desative em vez de apagar
          allowDelete={false}
          fields={[
            {
              name: "name",
              label: "Nome da promoção",
              type: "text",
              required: true,
              placeholder: "Segunda com desconto",
            },
            {
              name: "kind",
              label: "Tipo",
              type: "select",
              options: [
                { value: "percent", label: "Percentual (%)" },
                { value: "fixed", label: "Valor fixo (R$)" },
              ],
            },
            { name: "value", label: "Valor", type: "number", required: true },
            {
              name: "service_ids",
              label: "Serviços (vazio = todos)",
              type: "multiselect",
              options: opcoesDeServico,
            },
            {
              name: "weekdays",
              label: "Dias da semana (vazio = todos)",
              type: "multiselect",
              options: DIAS_DA_SEMANA.map((d) => ({ value: d.value, label: d.label })),
            },
            { name: "starts_on", label: "Começa em (opcional)", type: "date" },
            { name: "ends_on", label: "Termina em (opcional)", type: "date" },
            { name: "active", label: "Ativa", type: "boolean" },
          ]}
          columns={[
            { key: "name", label: "Nome" },
            { key: "kind", label: "Tipo", render: (v) => rotulo(TIPO_DE_CUPOM, v as string) },
            {
              key: "value",
              // valor fixo guardado em reais (o desconto multiplica por 100), não em centavos
              label: "Valor",
              render: (v, linha) => {
                if (v === null || v === undefined || v === "") return "Não informado";
                if (linha.kind === "fixed") return formatMoney(Number(v));
                return `${Number(v).toLocaleString("pt-BR")}%`;
              },
            },
            { key: "service_ids", label: "Serviços", render: (v) => textoDosServicos(v) },
            { key: "weekdays", label: "Dias", render: (v) => textoDosDias(v) },
            {
              key: "starts_on",
              label: "Janela",
              render: (_v, linha) => {
                const ini = textoDaData(linha.starts_on);
                const fim = textoDaData(linha.ends_on);
                if (ini === "—" && fim === "—") return "Sem limite";
                return `${ini} → ${fim}`;
              },
            },
            {
              key: "active",
              label: "Ativa",
              render: (v) =>
                v ? (
                  <Badge variant="outline">Ativa</Badge>
                ) : (
                  <Badge variant="secondary">Pausada</Badge>
                ),
            },
          ]}
        />
      </TabsContent>

      <TabsContent value="noticias" className="mt-6">
        <SimpleCrud
          title="Notícias / Avisos"
          description="Anúncios visíveis no aplicativo e no site público."
          table="shop_news"
          fields={[
            { name: "title", label: "Título", type: "text", required: true },
            { name: "body", label: "Conteúdo", type: "textarea" },
            { name: "published_at", label: "Publicar em", type: "datetime" },
            { name: "expires_at", label: "Expira em", type: "datetime" },
            { name: "active", label: "Ativo", type: "boolean" },
          ]}
          columns={[
            { key: "title", label: "Título" },
            { key: "published_at", label: "Publicação" },
            { key: "expires_at", label: "Expira" },
            { key: "active", label: "Ativo" },
          ]}
        />
      </TabsContent>
    </Tabs>
  );
}
