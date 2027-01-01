import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/equipamentos")({
  component: EquipamentosPage,
});

function EquipamentosPage() {
  return (
    <SimpleCrud
      title="Equipamentos"
      description="Controle de máquinas, cadeiras, macas e ferramentas da empresa."
      table="equipment"
      ocultaAoSuporte
      fields={[
        { name: "name", label: "Equipamento", type: "text", required: true },
        { name: "brand", label: "Marca / Modelo", type: "text" },
        { name: "serial_number", label: "Nº de série", type: "text" },
        { name: "purchase_date", label: "Data de compra", type: "text", placeholder: "AAAA-MM-DD" },
        {
          name: "status",
          label: "Status",
          type: "select",
          options: [
            { value: "ok", label: "OK" },
            { value: "maintenance", label: "Em manutenção" },
            { value: "broken", label: "Quebrado" },
            { value: "retired", label: "Aposentado" },
          ],
        },
        { name: "notes", label: "Observações", type: "textarea" },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Equipamento" },
        { key: "brand", label: "Marca" },
        { key: "serial_number", label: "Série" },
        { key: "status", label: "Status" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
