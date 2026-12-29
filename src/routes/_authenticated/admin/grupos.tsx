import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/grupos")({
  component: GruposPage,
});

function GruposPage() {
  return (
    <SimpleCrud
      title="Grupos de clientes"
      description="Crie segmentações (VIP, inativos, aniversariantes do mês) para campanhas."
      table="client_groups"
      ocultaAoSuporte
      fields={[
        { name: "name", label: "Nome do grupo", type: "text", required: true },
        { name: "description", label: "Descrição", type: "textarea" },
        { name: "color", label: "Cor (hex)", type: "text", placeholder: "#10b981" },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Grupo" },
        { key: "description", label: "Descrição" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
