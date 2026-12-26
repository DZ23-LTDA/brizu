/**
 * "Faturas de assinaturas anteriores": quem deixou de ser a dona de um estabelecimento baixa as próprias faturas. Só
 * aparece para quem tem alguma; para todas as outras pessoas, nada muda na tela.
 */
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { faturasAnteriores } from "@/lib/financeiro/billing/faturas-anteriores.functions";

const dia = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ });
const reais = (centavos: number) =>
  (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function CartaoFaturasAnteriores() {
  const ler = useServerFn(faturasAnteriores);
  // o link do PDF vence: a lista é lida de novo a cada visita
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["faturas-anteriores"],
    queryFn: () => ler(),
    gcTime: 0,
    retry: 1,
  });
  if (!data) return null;
  if (data.faturas.length === 0 && !data.falhou && !data.comOSuporte && !data.incompleta)
    return null;
  return (
    <Card className="so-web space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Faturas de assinaturas anteriores</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          As que você pagou em estabelecimentos que já não são seus.
        </p>
      </div>
      {data.falhou && (
        <div role="alert" className="space-y-3 text-sm">
          <p>Não conseguimos buscar suas faturas agora.</p>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {isFetching && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Tentar de novo
          </Button>
        </div>
      )}
      {data.faturas.length > 0 && (
        <ul className="divide-y">
          {data.faturas.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>
                {dia(f.quando)} · {reais(f.valorCentavos)}
              </span>
              {f.pdf && (
                <Button asChild variant="ghost" className="min-h-11">
                  <a
                    href={f.pdf}
                    rel="noopener noreferrer"
                    aria-label={`Baixar a fatura de ${dia(f.quando)}`}
                  >
                    <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                    PDF
                  </a>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.incompleta && (
        <p className="text-xs text-muted-foreground">
          Há faturas mais antigas que não aparecem aqui. Para recebê-las, fale com o suporte do
          Brizu.
        </p>
      )}
      {data.comOSuporte && (
        <p className="text-xs text-muted-foreground">
          Algumas faturas estão num cadastro que também tem dados de outra pessoa. Para recebê-las,
          fale com o suporte do Brizu.
        </p>
      )}
    </Card>
  );
}
