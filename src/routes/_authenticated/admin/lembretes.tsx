import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/lembretes")({
  component: LembretesPage,
});

function LembretesPage() {
  return (
    <SimpleCrud
      title="Lembretes"
      description="Templates enviados automaticamente pelo WhatsApp antes do agendamento. Use {cliente}, {data}, {hora} e {barbearia}."
      table="appointment_reminders"
      fields={[
        { name: "name", label: "Nome", type: "text", required: true },
        {
          name: "channel",
          label: "Canal",
          type: "select",
          options: [{ value: "whatsapp", label: "WhatsApp" }],
        },
        { name: "offset_minutes", label: "Antecedência (min)", type: "number", required: true },
        {
          name: "template",
          label: "Mensagem (use {cliente}, {hora})",
          type: "textarea",
          required: true,
        },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Nome" },
        { key: "channel", label: "Canal" },
        { key: "offset_minutes", label: "Antec. (min)" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
