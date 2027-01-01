/**
 * Nomes que NENHUMA empresa pode usar como link (slug).
 *
 * O endereço público de cada empresa é https://brizu.com.br/<slug> (rota
 * src/routes/$slug.tsx). Páginas fixas do site e pastas de arquivos ganham da
 * rota dinâmica, então uma empresa com slug "planos" ou "login" teria um link que
 * nunca abre a página dela. A lista abaixo cobre todas as rotas de primeiro nível e
 * as pastas de public/ (um teste confere), mais alguns nomes guardados para o futuro.
 *
 * O banco aplica a mesma lista (constraint shops_slug_nao_reservado, migração
 * 20261124000600_brizu_link_curto, atualizada pela migração mais recente que
 * recria a constraint); um teste confere que as duas são iguais.
 */
/** Formato do endereço de uma empresa (/<slug>): letras minúsculas, números e hífens, até 160. */
export const FORMATO_DO_SLUG = /^[a-z0-9-]{1,160}$/;

export const SLUGS_RESERVADOS = [
  // rotas do site
  "admin",
  "agendar",
  "agendamento",
  "ajuda",
  "api",
  "app",
  "ativar",
  "auth",
  "b",
  "barbearia",
  "blog",
  "buscar",
  "checkin",
  "checkout",
  "comecar",
  "configurar",
  "conta",
  "contato",
  "escolher-contexto",
  "esteticas",
  "excluir-conta",
  "faq",
  "funcionalidades",
  "horario",
  "index",
  "lembretes",
  "lgpd",
  "login",
  "planos",
  "platform",
  "politica",
  "privacidade",
  "professional",
  "reivindicar",
  "remover",
  "reset-password",
  "saloes",
  "sem-acesso",
  "sitemap",
  "sobre",
  "sou-cliente",
  "termos",
  "webhook",
  // pastas e arquivos de public/
  "assets",
  "brand",
  "defaults",
  "favicon",
  "fonts",
  "google015c84f9acd7245e",
  "images",
  "llms",
  "llms-full",
  "manifest",
  "manifest-admin",
  "manifest-app",
  "manifest-site",
  "marketing",
  "navigation-handler",
  "push-handler",
  "robots",
  "screenshots",
  "sw",
  "template-marketplace-import",
  "textures",
  "well-known",
  // guardados para o futuro
  "brizu",
  "cadastro",
  "cliente",
  "dz23",
  "empresa",
  "entrar",
  "painel",
  "sofia",
  "status",
  "suporte",
  "www",
] as const;

const RESERVADOS = new Set<string>(SLUGS_RESERVADOS);

export function slugReservado(slug: string | null | undefined): boolean {
  return !!slug && RESERVADOS.has(slug.trim().toLowerCase());
}
