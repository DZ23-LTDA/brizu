import { Loader2 } from "lucide-react";

import { SemanaSoLeitura } from "@/components/admin/semana-so-leitura";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { useHorariosDaEquipe } from "@/hooks/use-horarios-da-equipe";
import { semanaDoProfissional } from "@/lib/agenda/expediente/horario-do-profissional";

/** O horário de quem atende, para a própria pessoa: só leitura. Quem também é da gestão recebe a equipe toda. */
export function MeuHorario({ shopId }: { shopId: string | null }) {
  const { lidos, falhou, recarregar } = useHorariosDaEquipe(shopId);
  const eu = lidos?.equipe.find((p) => p.eu);
  // sem cadastro ativo de quem atende não há horário a mostrar
  if (lidos && !eu) return null;
  const proprio = eu?.dias ? semanaDoProfissional(eu.dias) : null;
  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Meu horário</h2>
        {eu && (
          <p className="text-sm text-muted-foreground">
            {proprio
              ? "Seu horário próprio. Só dá para reservar o que também cabe no horário do estabelecimento. Quem muda é a gestão."
              : "Você atende no horário do estabelecimento. Quem muda é a gestão."}
          </p>
        )}
      </div>
      {falhou ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar o seu horário."
          onTentar={() => void recarregar()}
        />
      ) : !lidos ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
        </p>
      ) : (
        <SemanaSoLeitura
          dias={proprio ?? lidos.daLoja}
          fechado={proprio ? "Não trabalha" : "Fechado"}
          rotulo="Meu horário por dia"
        />
      )}
    </Card>
  );
}
