/*
 * Troca do manifesto e do ícone da tela (site, painel, app do estabelecimento
 * ou a página de uma loja, R086). Saiu do PwaShell para rodar logo depois da
 * hidratação, sem esperar o momento ocioso em que o PwaShell monta (dimensão
 * 5, G0 F2): quem instala pelo menu do navegador no /admin, no /app ou na
 * página da loja nos primeiros segundos recebe o manifesto certo, e não o do
 * site, que vem no head do servidor. Qual manifesto vale para a tela é
 * escolhido em manifesto-da-loja.ts (escolherManifesto).
 */

import type { AreaDoPwa } from "@/lib/infra/manifesto-da-loja";

const ICONS = {
  admin: "/brand/apple-touch-icon.png",
  app: "/brand/apple-touch-icon.png",
  site: "/brand/apple-touch-icon.png",
} as const;

export function sincronizarManifesto(area: AreaDoPwa, href: string): void {
  if (typeof document === "undefined") return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "manifest";
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
  }
  if (!link.crossOrigin) link.crossOrigin = "anonymous";
  if (link.getAttribute("href") === href) return;
  link.href = href;

  let apple = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (!apple) {
    apple = document.createElement("link");
    apple.rel = "apple-touch-icon";
    document.head.appendChild(apple);
  }
  apple.href = ICONS[area];

  let cap = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-capable"]');
  if (!cap) {
    cap = document.createElement("meta");
    cap.name = "apple-mobile-web-app-capable";
    cap.content = "yes";
    document.head.appendChild(cap);
  }
}
