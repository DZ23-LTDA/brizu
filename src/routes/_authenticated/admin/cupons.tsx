import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Badge } from "@/components/ui/badge";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatMoney } from "@/lib/comum/format";
import { rotulo, TIPO_DE_CUPOM } from "@/lib/comum/rotulos";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/cupons")({
  component: CuponsPage,
});

function CuponsPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  return (
    <SimpleCrud
      title="Cupons de Desconto"
      description="Códigos promocionais aplicáveis em comandas e no agendamento online."
      table="coupons"
      // ninguém apaga pela sessão (`authenticated` não tem DELETE em coupons): desative em vez de apagar
      allowDelete={false}
      fields={[
        { name: "code", label: "Código", type: "text", required: true, placeholder: "BRIZU10" },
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
        { name: "max_uses", label: "Usos máximos", type: "number" },
        { name: "expires_at", label: "Expira em", type: "datetime" },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "code", label: "Código" },
        { key: "kind", label: "Tipo", render: (v) => rotulo(TIPO_DE_CUPOM, v as string) },
        {
          key: "value",
          label: "Valor",
          // o valor fixo é guardado em reais (o desconto multiplica por 100), não em centavos
          render: (v, linha) => {
            if (v === null || v === undefined || v === "") return "Não informado";
            if (linha.kind === "fixed") return formatMoney(Number(v));
            const numero = Number(v).toLocaleString("pt-BR");
            return linha.kind === "percent" ? `${numero}%` : numero;
          },
        },
        { key: "used_count", label: "Usados" },
        {
          key: "max_uses",
          label: "Máx.",
          // cupom sem teto de usos é ilimitado: "Não informado" faria parecer um cadastro incompleto
          render: (v) =>
            v === null || v === undefined || v === ""
              ? "Sem limite"
              : Number(v).toLocaleString("pt-BR"),
        },
        {
          key: "expires_at",
          label: "Expira",
          // data e hora no relógio da loja, não no de quem abre a tela; cupom sem data não
          // vence, e o vencido se vê sem comparar datas de cabeça
          render: (v) => {
            if (v === null || v === undefined || v === "") return "Sem validade";
            const quando = new Date(String(v));
            if (Number.isNaN(quando.getTime())) return "Data inválida";
            return (
              <span className="inline-flex flex-wrap items-center gap-2">
                {formatDateTimeLocal(quando, relogioDaLoja(shop))}
                {quando.getTime() < Date.now() && <Badge variant="outline">Vencido</Badge>}
              </span>
            );
          },
        },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
