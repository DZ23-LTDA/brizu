import { useEffect, useState, type ComponentType } from "react";
import { useRouterState } from "@tanstack/react-router";

import { iniciarCapturaInstalacao } from "@/lib/infra/pwa-install";
import { escolherManifesto } from "@/lib/infra/manifesto-da-loja";
import { sincronizarManifesto } from "@/lib/infra/pwa-manifest";

/** Quanto esperar, no máximo, por um momento ocioso depois da hidratação. */
export const PRAZO_DOS_ENFEITES_MS = 3000;

type Enfeites = {
  PwaShell?: ComponentType;
  AvisoNovaVersao?: ComponentType;
  FloatingWhatsApp?: ComponentType;
};

/**
 * O que o site mostra por cima da página e que não pinta nada no primeiro
 * quadro: o convite para instalar o app (e o registro do service worker), o
 * aviso de versão nova e o botão do WhatsApp, que já aparecem só depois de um
 * efeito ou de um tempo. Montados num momento ocioso depois da hidratação,
 * ficam fora do JS de entrada (dimensão 5, G0 F2).
 *
 * Fica de fora, montado como sempre no __root: o aviso de cookies e a leitura
 * do consentimento (LGPD), o aviso sem conexão (região role="status", que
 * precisa existir antes de o conteúdo mudar) e a ponte do app nativo.
 *
 * - O pedido de instalação (beforeinstallprompt) continua capturado logo
 *   depois da hidratação, aqui, sem esperar o pedaço: quem o perde não tem
 *   como pedi-lo de novo.
 * - O registro do service worker e o ouvinte de troca de versão
 *   (controllerchange) também começam logo depois da hidratação, como antes
 *   no PwaShell (pwa-register já vinha por import dinâmico): uma versão nova
 *   que assume a aba antes do momento ocioso não passa sem aviso. registerPwa
 *   é idempotente; o PwaShell chamá-lo de novo depois não muda nada.
 * - O manifesto da tela (o da área: site, painel, app; ou o da loja, R086)
 *   troca aqui, a cada rota, logo depois da hidratação: quem instala pelo
 *   menu do navegador antes do momento ocioso não recebe o manifesto do site
 *   no /admin, no /app ou na página da loja.
 * - O aviso de versão nova confere, ao montar, se ela já chegou; não perde o
 *   evento que veio antes.
 * - Cada um baixa sozinho: se um pedaço não baixar (versão trocada, rede
 *   ruim), só ele falta, e os outros montam (o registro do service worker
 *   não depende do botão do WhatsApp). Nunca vira tela de erro.
 */
export function EnfeitesSobDemanda() {
  const [enfeites, setEnfeites] = useState<Enfeites>({});
  // R086: na página da loja o manifesto é o dela; /admin e /app sempre o da área
  const area = useRouterState({
    select: (s) => escolherManifesto(s.location.pathname, s.matches).area,
  });
  const hrefDoManifesto = useRouterState({
    select: (s) => escolherManifesto(s.location.pathname, s.matches).href,
  });

  useEffect(() => {
    sincronizarManifesto(area, hrefDoManifesto);
  }, [area, hrefDoManifesto]);

  useEffect(() => {
    iniciarCapturaInstalacao();
    void import("@/lib/infra/pwa-register").then((m) => m.registerPwa()).catch(() => undefined);
    let vivo = true;
    const guardar = <K extends keyof Enfeites>(nome: K, componente: Enfeites[K]) => {
      if (vivo) setEnfeites((atuais) => ({ ...atuais, [nome]: componente }));
    };
    const montar = () => {
      void import("@/components/pwa/PwaShell")
        .then((m) => guardar("PwaShell", m.PwaShell))
        .catch(() => undefined);
      void import("@/components/pwa/AvisoNovaVersao")
        .then((m) => guardar("AvisoNovaVersao", m.AvisoNovaVersao))
        .catch(() => undefined);
      void import("@/components/public/FloatingWhatsApp")
        .then((m) => guardar("FloatingWhatsApp", m.FloatingWhatsApp))
        .catch(() => undefined);
    };
    // Safari não tem requestIdleCallback: lá vale o prazo
    const temOcioso = typeof window.requestIdleCallback === "function";
    const ocioso = temOcioso
      ? window.requestIdleCallback(montar, { timeout: PRAZO_DOS_ENFEITES_MS })
      : window.setTimeout(montar, PRAZO_DOS_ENFEITES_MS);
    return () => {
      vivo = false;
      if (temOcioso) window.cancelIdleCallback(ocioso);
      else window.clearTimeout(ocioso);
    };
  }, []);

  const { PwaShell, AvisoNovaVersao, FloatingWhatsApp } = enfeites;
  return (
    <>
      {PwaShell ? <PwaShell /> : null}
      {AvisoNovaVersao ? <AvisoNovaVersao /> : null}
      {FloatingWhatsApp ? <FloatingWhatsApp /> : null}
    </>
  );
}
