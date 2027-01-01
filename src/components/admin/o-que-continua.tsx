import { CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useForaDoAr } from "@/lib/loja/fora-do-ar";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

/** O que a regra do banco deixa passar com o plano vencido (migrações 20261124003389 e 20261124003397). */
const continuaSemPlano = (doRamo: TextoDoRamo) => [
  doRamo("Ver tudo: agenda, clientes, histórico e relatórios"),
  "Atender, remarcar e cancelar os horários já marcados",
  doRamo("Devolver valores aos clientes e movimentar o caixa"),
  "Tirar pessoas da equipe",
  "Exportar os seus dados",
  "A página do estabelecimento no ar, sem agendamento online",
];

/** Suspenso ou oculto pela plataforma não segue esta lista: só aparece quando se sabe que não é o caso. */
export function OQueContinua({ shopId, emTeste }: { shopId: string; emTeste: boolean }) {
  const doRamo = useTextoDoRamo();
  if (useForaDoAr(shopId) !== null) return null;
  return (
    <Card id="o-que-continua" className="scroll-mt-20">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">
          {emTeste
            ? "O que continua funcionando quando o teste acabar"
            : "O que continua funcionando sem um plano"}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2 text-sm">
          {continuaSemPlano(doRamo).map((item) => (
            <li key={item} className="flex items-start gap-2">
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-status-sucesso-fg"
                aria-hidden="true"
              />
              {item}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
