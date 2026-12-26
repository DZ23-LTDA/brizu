import { AlertTriangle, MessageCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";
import { useForaDoAr } from "@/lib/loja/fora-do-ar";
import { AVISO_ESTABELECIMENTO_SUSPENSO } from "@/lib/loja/loja-somente-leitura";

/**
 * Estabelecimento suspenso ou oculto pela plataforma. Suspenso, o aviso toma o lugar do aviso do plano (children):
 * escolher um plano não desfaz a suspensão. Oculto, os dois aparecem.
 */
export function AvisoForaDoAr({
  shopId,
  falaComOSuporte = false,
  children,
}: {
  shopId?: string | null;
  /** a dona e a sócia tratam com a plataforma; o resto da equipe fala com a dona */
  falaComOSuporte?: boolean;
  children?: ReactNode;
}) {
  const situacao = useForaDoAr(shopId);
  if (!situacao) return children;

  const { suspensa } = situacao;
  const motivo = suspensa ? situacao.motivo_da_suspensao : situacao.motivo_da_ocultacao;
  return (
    <>
      <div
        role="status"
        className="mb-4 flex flex-col gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-4 md:flex-row md:items-center md:justify-between"
      >
        <div className="flex min-w-0 items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-semibold">
              {suspensa
                ? AVISO_ESTABELECIMENTO_SUSPENSO
                : "Este estabelecimento está oculto da vitrine pelo Brizu"}
            </p>
            {motivo && <p className="break-words">Motivo: {motivo}</p>}
            <p className="text-muted-foreground">
              {suspensa
                ? "O painel está em modo de leitura e o agendamento online está pausado. Os horários já marcados continuam valendo."
                : "O painel funciona normalmente, mas o agendamento online está pausado. Os horários já marcados continuam valendo."}
            </p>
          </div>
        </div>
        {falaComOSuporte ? (
          <Button asChild size="sm" className="shrink-0">
            <a
              href={linkWhatsappHumano(
                suspensa ? "estabelecimento suspenso" : "estabelecimento oculto da vitrine",
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              <MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />
              Falar com o suporte
            </a>
          </Button>
        ) : (
          <p className="text-sm font-medium">Fale com a dona do estabelecimento.</p>
        )}
      </div>
      {!suspensa && children}
    </>
  );
}
