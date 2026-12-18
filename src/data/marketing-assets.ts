/**
 * MARKETING ASSETS & MOCKUPS (FASE 4 - HARDENED)
 * Este arquivo centraliza todas as URLs de imagens públicas, mockups de UI e vídeos.
 * REGRAS:
 * 1. Apenas imagens masculinas/barbearia (proibido salão feminino).
 * 2. Sem duplicidade de src.
 * 3. URLs validadas para retorno 200.
 */

/**
 * PESO DAS IMAGENS — medido no ensaio, com o app rodando.
 *
 * A home baixava 1.629 KiB só de imagem, dos quais 1.115 KiB numa única foto:
 * todas as URLs pediam `w=2000`/`w=2070` independentemente do tamanho em que
 * são exibidas. Passaram a pedir largura compatível com o uso e `fm=webp`.
 *
 * RISCO REGISTRADO, NÃO RESOLVIDO AQUI: estas são fotos de banco de imagens
 * servidas por hotlink do Unsplash — sem SLA, sem cópia local e sem licença
 * versionada no repositório. Se o Unsplash mudar a política ou a foto sair do
 * ar, a página quebra visualmente em produção. A solução é hospedar as imagens
 * escolhidas, com a licença registrada — decisão de produto, não de código.
 */
export const MARKETING_IMAGES = {
  // Hero & General Barbershop (Premium Curation)
  HERO_BG: "/marketing/brizu/planos-hero.webp",
  HERO_BG_320: "/marketing/brizu/planos-hero-320.webp",
  HERO_BG_960: "/marketing/brizu/planos-hero-960.webp",
  BARBER_CUTTING: "/marketing/brizu/contato.webp",
  BARBER_TOOLS: "/marketing/photo-1503951914875-452162b0f3f1.webp",
  INTERIOR_DARK: "/marketing/barber-interior-768.webp",
  FADE_HAIRCUT: "/marketing/photo-1593702295094-272a902aaad7.webp",
  RAZOR_SHAVE: "/marketing/barber-tools-480.webp",
  CHAIR_CLOSEUP: "/marketing/barber-chair-640.webp",
  BEARD_TRIM: "/marketing/photo-1600948836101-f9ffda59d250.webp",
  FLATLAY_TOOLS: "/marketing/photo-1621605815841-aa88986b2444.webp",
  CLIENT_PAYING: "/marketing/photo-1556742049-0cfed4f6a45d.webp",

  // UI Mockups (Capturas Reais DZ23 Barber)
  MOCKUP_AGENDA: "/images/product/agenda.jpg",
  MOCKUP_AGENDA_LIGHT: "/images/product/agenda-light.jpg",
  MOCKUP_CAIXA: "/images/product/caixa.jpg",
  MOCKUP_CAIXA_LIGHT: "/images/product/caixa-light.jpg",
  MOCKUP_COMISSOES: "/images/product/comissoes.jpg",
  MOCKUP_COMISSOES_LIGHT: "/images/product/comissoes-light.jpg",
  MOCKUP_APP_CLIENTE: "/images/product/cliente.jpg",
  MOCKUP_APP_CLIENTE_LIGHT: "/images/product/cliente-light.jpg",
  MOCKUP_WHATSAPP: "/marketing/photo-1551434678-e076c223a692.webp",
  MOCKUP_SOFIA: "/marketing/photo-1675271591211-126ad94e495d.webp",
  MOCKUP_CRM: "/marketing/photo-1552664730-d307ca884978.webp",
};
