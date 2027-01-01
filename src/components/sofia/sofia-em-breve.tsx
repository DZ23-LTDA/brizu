import { Bot } from "lucide-react";

import { Card } from "@/components/ui/card";

/** O que as telas internas da Sofia mostram até o I1 fechar (sofia-telas-internas.ts). */
export function SofiaEmBreve() {
  return (
    <Card className="mx-auto max-w-xl p-8 text-center">
      <Bot className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-xl font-bold">Sofia no WhatsApp: em breve</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Esta tela ainda não está liberada. Assim que a Sofia começar a atender pelo WhatsApp da sua
        empresa, o impacto e as conversas aparecem aqui.
      </p>
    </Card>
  );
}
