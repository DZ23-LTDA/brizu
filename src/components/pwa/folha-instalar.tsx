import { useState, type ReactNode } from "react";
import { Check, MoreVertical, Plus, Share } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { logger } from "@/lib/infra/logger";
import { instalarApp, usePwaInstall } from "@/lib/infra/pwa-install";

/** No iPhone os passos descritos são os do Safari; nos outros navegadores só se manda abrir nele. */
const foraDoSafari = () =>
  /CriOS|FxiOS|EdgiOS|OPiOS|Instagram|FBAN|FBAV|WhatsApp/.test(navigator.userAgent);

const PASSOS: Array<{ titulo: string; texto: string; icone: ReactNode }> = [
  {
    titulo: "Toque em Compartilhar",
    texto: "Na barra de baixo do Safari.",
    icone: <Share className="h-8 w-8" />,
  },
  {
    titulo: "Escolha “Adicionar à Tela de Início”",
    texto: "Role a lista para baixo, se não aparecer.",
    icone: <Plus className="h-8 w-8" />,
  },
  {
    titulo: "Toque em “Adicionar”",
    texto: "Fica no canto de cima, à direita.",
    icone: <Check className="h-8 w-8" />,
  },
];

const BOTAO = "min-h-12 w-full rounded-xl text-base";

/**
 * Folha de instalação do Brizu: botão nativo onde o navegador oferece, três passos no iPhone
 * e o caminho pelo menu nos demais.
 */
export function FolhaInstalar({ aberta, onFechar }: { aberta: boolean; onFechar: () => void }) {
  const estado = usePwaInstall();
  // -1 é o convite; de 0 a 2, os passos do iPhone
  const [passo, setPasso] = useState(-1);

  const fechar = () => {
    setPasso(-1);
    onFechar();
  };
  // aceito ou recusado no diálogo do navegador, a folha sai
  async function instalar() {
    try {
      await instalarApp();
    } catch (err) {
      logger.warn("[pwa] o navegador não abriu o pedido de instalação", err);
    } finally {
      fechar();
    }
  }

  const atual = passo >= 0 ? PASSOS[passo] : null;

  return (
    <Sheet open={aberta} onOpenChange={(abrir) => !abrir && fechar()}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-md overflow-y-auto rounded-t-3xl pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
      >
        {atual ? (
          <>
            <div
              role="img"
              aria-label={`Passo ${passo + 1} de ${PASSOS.length}`}
              className="mr-10 flex gap-1.5"
            >
              {PASSOS.map((p, n) => (
                <span
                  key={p.titulo}
                  className={`h-1 flex-1 rounded-full ${n <= passo ? "bg-primary" : "bg-border"}`}
                />
              ))}
            </div>
            <SheetTitle className="mt-4" aria-live="polite">
              {atual.titulo}
            </SheetTitle>
            <SheetDescription className="mt-1">{atual.texto}</SheetDescription>
            <div
              aria-hidden="true"
              className="my-4 flex justify-center rounded-2xl border border-dashed border-border py-6"
            >
              {atual.icone}
            </div>
            <Button
              className={BOTAO}
              onClick={() => (passo < PASSOS.length - 1 ? setPasso(passo + 1) : fechar())}
            >
              {passo < PASSOS.length - 1 ? "Já toquei, próximo" : "Pronto"}
            </Button>
          </>
        ) : (
          <>
            <div className="mr-10 flex items-center gap-3">
              <img src="/brand/icon-192.png" alt="" width={52} height={52} className="rounded-xl" />
              <SheetTitle>Coloque o Brizu na tela do celular</SheetTitle>
            </div>
            <SheetDescription className="sr-only">Como instalar o Brizu</SheetDescription>
            <ul className="my-4 space-y-2 text-sm">
              {[
                "Abre em tela cheia, sem a barra do navegador",
                "Um toque para ver ou marcar horários",
                "Instala direto pelo navegador",
              ].map((vantagem) => (
                <li key={vantagem} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                  {vantagem}
                </li>
              ))}
            </ul>
            {estado === "ios" && foraDoSafari() ? (
              <p className="mb-3 text-sm">
                Para instalar no iPhone, abra esta página no <strong>Safari</strong>.
              </p>
            ) : estado === "manual" ? (
              <p className="mb-3 text-sm">
                Abra o menu do navegador{" "}
                <MoreVertical className="inline h-4 w-4 align-text-bottom" aria-hidden="true" /> e
                toque em <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.
              </p>
            ) : (
              <Button
                className={BOTAO}
                onClick={() => (estado === "ios" ? setPasso(0) : void instalar())}
              >
                {estado === "ios" ? "Mostrar como instalar" : "Instalar"}
              </Button>
            )}
          </>
        )}
        <Button variant="ghost" className={`${BOTAO} mt-1 text-muted-foreground`} onClick={fechar}>
          Agora não
        </Button>
      </SheetContent>
    </Sheet>
  );
}
