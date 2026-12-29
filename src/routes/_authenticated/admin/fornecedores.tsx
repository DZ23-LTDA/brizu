import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/fornecedores")({
  component: FornecedoresPage,
});

function FornecedoresPage() {
  return (
    <SimpleCrud
      title="Fornecedores"
      description="Cadastro de fornecedores de produtos e insumos."
      table="suppliers"
      ocultaAoSuporte
      allowDelete={false}
      fields={[
        { name: "name", label: "Nome / Empresa", type: "text", required: true },
        { name: "contact_name", label: "Contato", type: "text" },
        { name: "phone", label: "Telefone", type: "text" },
        { name: "email", label: "E-mail", type: "text" },
        { name: "document", label: "CNPJ / CPF", type: "text" },
        { name: "notes", label: "Observações", type: "textarea" },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Nome" },
        { key: "contact_name", label: "Contato" },
        { key: "phone", label: "Telefone" },
        { key: "document", label: "Documento" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
