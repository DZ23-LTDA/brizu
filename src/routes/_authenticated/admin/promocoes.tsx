import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";

export const Route = createFileRoute("/_authenticated/admin/promocoes")({
  component: PromocoesPage,
});

function PromocoesPage() {
  return (
    <SimpleCrud
      title="Notícias / Promoções"
      description="Anúncios visíveis no app cliente e no site público."
      table="shop_news"
      fields={[
        { name: "title", label: "Título", type: "text", required: true },
        { name: "body", label: "Conteúdo", type: "textarea" },
        { name: "image_url", label: "Imagem (URL)", type: "url" },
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
  );
}
