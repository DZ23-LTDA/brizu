import { formatBusyRange } from "@/components/agenda/google-busy-format";
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { GoogleBusyBlock as GoogleBusyBlockData } from "@/lib/contracts/google-calendar.contract";

/**
 * PRIVACIDADE: compromissos pessoais vindos do Google Agenda aparecem apenas
 * como "Indisponível / Agenda pessoal". Título, descrição, local e
 * participantes NUNCA são exibidos, mesmo que cheguem por engano.
 */
export const GOOGLE_BUSY_TITLE = "Indisponível";
export const GOOGLE_BUSY_SUBTITLE = "Agenda pessoal";

export interface GoogleBusyBlockProps {
  block: GoogleBusyBlockData;
  className?: string;
}

export function GoogleBusyBlock({ block, className }: GoogleBusyBlockProps) {
  const range = formatBusyRange(block.start, block.end);
  return (
    <div
      role="group"
      aria-label={`${range} indisponível, agenda pessoal`}
      className={cn(
        "rounded-md border border-dashed border-muted-foreground/30 bg-muted/40 px-3 py-2",
        className,
      )}
    >
      <div className="text-xs font-medium tabular-nums text-muted-foreground">{range}</div>
      <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Lock aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
        {GOOGLE_BUSY_TITLE}
      </div>
      <div className="text-xs text-muted-foreground">{GOOGLE_BUSY_SUBTITLE}</div>
    </div>
  );
}
