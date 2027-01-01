import { MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { linkDeAtraso } from "@/lib/horario/avisar-atraso";

/** Relógio que se renova a cada minuto: tela aberta na virada do dia também acerta o botão. */
function useAgora(): Date {
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setAgora(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return agora;
}

/** Botão "Avisar que vou atrasar"; não aparece fora do dia do horário nem sem WhatsApp da loja. */
export function AvisarAtraso({
  telefone,
  inicio,
  fuso,
  variant = "outline",
}: {
  telefone: string | null | undefined;
  inicio: string;
  fuso: string;
  variant?: "outline" | "secondary";
}) {
  const agora = useAgora();
  const link = linkDeAtraso({ telefone, inicio, fuso, agora });
  if (!link) return null;
  return (
    <Button asChild variant={variant}>
      <a href={link} target="_blank" rel="noopener noreferrer">
        <MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />
        Avisar que vou atrasar
        <span className="sr-only"> (abre o WhatsApp em nova aba)</span>
      </a>
    </Button>
  );
}
