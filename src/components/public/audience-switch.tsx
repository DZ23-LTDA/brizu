import { Link, useRouterState } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";

/**
 * Faixa de público: lado do negócio × lado do cliente final.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-01): não presuma igualdade; ao copiar
 * para lá, compare antes. Os rótulos
 * vêm da vertical — "Sou Barbearia" no Barber, "Sou Salão ou Profissional" no
 * Beleza — então o mesmo componente serve os dois sem `if` de produto.
 *
 * MOBILE: a versão anterior do Barber usava `hidden md:block`, ou seja, a porta
 * de entrada do cliente final simplesmente não existia no celular — que é de
 * onde vem a maior parte de quem procura um horário. Aqui a faixa aparece em
 * todo tamanho de tela; o que muda é a densidade.
 */
export function AudienceSwitch({ className }: { className?: string }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const vertical = CURRENT_VERTICAL;
  const onClientSide = pathname.startsWith(vertical.clientRoute);

  return (
    <div
      /*
       * Em fluxo, NÃO fixa. Ela é renderizada como a primeira linha DENTRO do
       * header fixo de cada produto, do jeito que o Barber já fazia. Fixá-la
       * por conta própria a colocaria por cima do header, que também é
       * `fixed top-0`.
       */
      className={cn("w-full border-b border-border/40 bg-muted/40", className)}
    >
      <nav
        aria-label="Escolha o seu perfil"
        className="mx-auto flex max-w-7xl items-center justify-center gap-1 px-4 py-1.5"
      >
        <AudienceTab to="/" active={!onClientSide}>
          {vertical.businessAudienceLabel}
        </AudienceTab>
        <span aria-hidden="true" className="text-border">
          ·
        </span>
        <AudienceTab to={vertical.clientRoute} active={onClientSide}>
          {vertical.clientAudienceLabel}
        </AudienceTab>
      </nav>
    </div>
  );
}

function AudienceTab({
  to,
  active,
  children,
}: {
  to: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      to={to}
      preload="intent"
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-full px-3 py-1 text-xs font-bold transition-[color,opacity] active:opacity-70",
        // faixa fina de propósito: em tela de toque a área de toque é 44 px
        ALVO_TOQUE_RELATIVO,
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
        active ? "text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}
