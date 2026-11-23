import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/tipos")({
  component: TiposPage,
});

function TiposPage() {
  return (
    <SimpleCrud
      title="Tipos / Categorias"
      description="Categorize serviços e produtos com cor e ícone."
      table="service_categories"
      orderBy={{ column: "sort_order", ascending: true }}
      fields={[
        { name: "name", label: "Nome", type: "text", required: true },
        { name: "color", label: "Cor (hex)", type: "text", placeholder: "#3b82f6" },
        { name: "icon", label: "Ícone (lucide)", type: "text", placeholder: "scissors" },
        { name: "sort_order", label: "Ordem", type: "number" },
      ]}
      columns={[
        { key: "name", label: "Nome" },
        {
          key: "color",
          label: "Cor",
          render: (v) =>
            v ? (
              <span className="inline-flex items-center gap-2">
                <span className="h-4 w-4 rounded" style={{ background: String(v) }} />
                {String(v)}
              </span>
            ) : (
              "—"
            ),
        },
        { key: "icon", label: "Ícone" },
        { key: "sort_order", label: "Ordem" },
      ]}
    />
  );
}
