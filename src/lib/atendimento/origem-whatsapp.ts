/**
 * A pessoa chegou pelo WhatsApp? Vale o `?via=whatsapp` que o Brizu põe nos
 * links das mensagens, ou o endereço de origem quando o navegador o informa.
 */
// cada um vale por ele e pelos subdomínios (web.whatsapp.com, l.wl.co…)
const DOMINIOS = ["whatsapp.com", "wa.me", "wl.co"];

export function veioDoWhatsApp(busca: string, referrer: string): boolean {
  if (new URLSearchParams(busca).get("via") === "whatsapp") return true;
  try {
    const host = new URL(referrer).hostname;
    return DOMINIOS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false; // sem referrer
  }
}
