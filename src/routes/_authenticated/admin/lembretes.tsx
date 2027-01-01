import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { rotulo, CANAL } from "@/lib/comum/rotulos";
import { AVISO_OFERTA_POR_CAMPANHAS } from "@/lib/lembretes-aviso";

export const Route = createFileRoute("/_authenticated/admin/lembretes")({
  component: LembretesPage,
});

// quem edita: a gestão (o mesmo que is_shop_manager no banco). Lista de quem PODE,
// não de quem não pode: um papel novo ou inesperado cai em só leitura.
const PAPEIS_QUE_EDITAM = new Set(["owner", "admin", "manager"]);

const DESCRICAO = `Mensagens enviadas automaticamente pelo WhatsApp antes do agendamento. Use {cliente}, {data}, {hora} e {empresa}. ${AVISO_OFERTA_POR_CAMPANHAS}`;

function LembretesPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const { contexts } = useUserContexts();
  // a recepção lê os lembretes e só a gestão edita (decisão de 02/12; a RLS da
  // migração 20261124002710 é a mesma regra). Enquanto o papel não chega, a tela
  // fica só leitura: nunca oferece a edição a um papel que o banco recusa. (A loja
  // em modo de leitura segue a regra das outras telas: o banco recusa a gravação e
  // a mensagem diz que a conta está em modo de leitura.)
  const papelNaLoja = shop?.id
    ? contexts.find((c) => c.kind === "admin" && c.shopId === shop.id)?.role
    : undefined;
  const soLeitura = !papelNaLoja || !PAPEIS_QUE_EDITAM.has(papelNaLoja);
  return (
    <SimpleCrud
      title="Lembretes"
      description={
        papelNaLoja && soLeitura
          ? `${DESCRICAO} Só a gestão do estabelecimento cria e altera os lembretes.`
          : DESCRICAO
      }
      table="appointment_reminders"
      readOnly={soLeitura}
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
        { key: "channel", label: "Canal", render: (v) => rotulo(CANAL, v as string) },
        { key: "offset_minutes", label: "Antec. (min)" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
