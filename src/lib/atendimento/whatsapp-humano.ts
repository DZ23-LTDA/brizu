import { MARCA } from "@/lib/infra/marca";

/**
 * Link para falar com uma PESSOA no WhatsApp do atendimento do Brizu (G6, item 5).
 * Mesmo número e mesmo formato de mensagem do botão flutuante (FloatingWhatsApp):
 * o número é o canal real informado pelo dono (MARCA.whatsappSuporte), e a
 * mensagem diz de que página a pessoa veio.
 */
export function linkWhatsappHumano(pagina: string): string {
  const mensagem = `Olá! Estou na página de ${pagina} do Brizu e quero falar com uma pessoa. [origem:BRIZU]`;
  return `https://wa.me/${MARCA.whatsappSuporte}?text=${encodeURIComponent(mensagem)}`;
}
