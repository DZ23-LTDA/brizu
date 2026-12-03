import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/cupons")({
  component: CuponsPage,
});

function CuponsPage() {
  return (
    <SimpleCrud
      title="Cupons de Desconto"
      description="Códigos promocionais aplicáveis em comandas e no booking."
      table="coupons"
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
        { key: "kind", label: "Tipo" },
        { key: "value", label: "Valor" },
        { key: "used_count", label: "Usados" },
        { key: "max_uses", label: "Máx." },
        { key: "expires_at", label: "Expira" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
