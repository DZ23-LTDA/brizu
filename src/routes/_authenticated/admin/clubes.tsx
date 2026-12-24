import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { moneyCents } from "@/components/admin/simple-crud-format";

export const Route = createFileRoute("/_authenticated/admin/clubes")({
  component: ClubesPage,
});

function ClubesPage() {
  return (
    <SimpleCrud
      title="Clubes de Assinatura"
      description="Planos recorrentes com benefícios para clientes."
      table="subscription_plans"
      // ninguém apaga pela sessão (`authenticated` não tem DELETE em subscription_plans): desative em vez de apagar
      allowDelete={false}
      fields={[
        { name: "name", label: "Nome", type: "text", required: true },
        { name: "description", label: "Descrição", type: "textarea" },
        { name: "price_cents", label: "Preço (R$)", type: "money_cents", required: true },
        {
          name: "billing_cycle",
          label: "Ciclo",
          type: "select",
          options: [
            { value: "monthly", label: "Mensal" },
            { value: "quarterly", label: "Trimestral" },
            { value: "yearly", label: "Anual" },
          ],
        },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Nome" },
        { key: "price_cents", label: "Preço", render: (v) => moneyCents(v) },
        { key: "billing_cycle", label: "Ciclo" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
