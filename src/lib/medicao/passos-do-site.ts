/**
 * Contagem anônima do caminho da dona no site, até o cadastro (20261124003775).
 *
 * Conta passagens, não pessoas: sem cookie, sem identificador e sem guardar nada no aparelho (a marca de "já contei"
 * vive na memória da página). Só conta com VITE_MEDICAO_DO_SITE=true no build, o padrão do Dockerfile. A
 * seção 7 da /politica diz o que se conta: passo ou dado novo aqui pede texto novo lá, aprovado pela dona.
 */
import { agendarNoOcio, enviarSemEsperar } from "@/lib/infra/envio-no-ocio";

export const PASSOS_DO_SITE = ["negocios", "planos", "cadastro"] as const;
export type PassoDoSite = (typeof PASSOS_DO_SITE)[number];

/** As únicas origens (`utm_source`) que saem do navegador. Qualquer outra é descartada aqui e de novo no banco. */
export const ORIGENS = [
  "google",
  "instagram",
  "facebook",
  "whatsapp",
  "tiktok",
  "youtube",
] as const;
export type Origem = (typeof ORIGENS)[number];

export const medicaoDoSiteLigada = () => import.meta.env.VITE_MEDICAO_DO_SITE === "true";

const ENDERECO = "/api/public/passo-do-site";
const contados = new Set<PassoDoSite>();
let origem: Origem | undefined;

/** Guarda a origem na chegada: ao navegar dentro do site ela some do endereço. */
export function lembrarOrigem(): void {
  const escrita = new URLSearchParams(window.location.search).get("utm_source")?.toLowerCase();
  origem ??= ORIGENS.find((o) => o === escrita);
}

async function temSessao(): Promise<boolean> {
  const { supabase } = await import("@/integrations/supabase/client");
  return (await supabase.auth.getSession()).data.session !== null;
}

/** Cada passo vale uma vez por página carregada. Falha é engolida: a contagem nunca atrapalha a visita. */
export function contarPassoDoSite(passo: PassoDoSite): void {
  // no aplicativo os planos não aparecem, e quem o instalou já é cliente
  const noAplicativo = document.documentElement.hasAttribute("data-app-nativo");
  if (!medicaoDoSiteLigada() || noAplicativo || contados.has(passo)) return;
  contados.add(passo);
  lembrarOrigem();
  const corpo = JSON.stringify({ passo, origem });
  // no cadastro o próximo clique pode sair do site (Google, Apple): não dá para esperar o ócio. E ali ninguém tem sessão
  if (passo === "cadastro") {
    enviarSemEsperar(ENDERECO, corpo);
    return;
  }
  agendarNoOcio(() => {
    temSessao()
      .then((entrou) => entrou || enviarSemEsperar(ENDERECO, corpo))
      .catch(() => {});
  });
}
