import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  diaDoPrazo,
  lerSituacaoDosTermos,
  type LojaSemAceite,
  type SituacaoDosTermos,
} from "@/lib/conta/prazo-dos-termos";

function situacao(l: LojaSemAceite): string {
  if (!l.prazo) return "Sem prazo: esta versão não para a venda online.";
  const dia = diaDoPrazo(l.prazo, l.fuso);
  if (!l.vende_online) return `Não vende online. O prazo é ${dia}.`;
  return Date.parse(l.prazo) <= Date.now()
    ? `A venda online parou em ${dia}.`
    : `A venda online para em ${dia}.`;
}

/** Os estabelecimentos cuja dona ainda não aceitou a versão exigida (20261124003533). Só leitura: ninguém aceita por ela. */
export function QuemFaltaAceitar() {
  const [lido, setLido] = useState<SituacaoDosTermos | null>(null);
  const [lojas, setLojas] = useState<LojaSemAceite[]>([]);
  const [pagina, setPagina] = useState(0);
  const [lendo, setLendo] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const ler = useCallback(async (qual: number) => {
    setLendo(true);
    try {
      const s = await lerSituacaoDosTermos(qual);
      setLido(s);
      // quem aceitou entre uma página e outra muda a ordem: nenhum estabelecimento aparece duas vezes
      setLojas((antes) => {
        const base = qual === 0 ? [] : antes;
        return [...base, ...s.estabelecimentos.filter((l) => !base.some((b) => b.id === l.id))];
      });
      setPagina(qual);
      setErro(null);
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha, "Não foi possível carregar quem falta aceitar."));
    } finally {
      setLendo(false);
    }
  }, []);

  useEffect(() => {
    void ler(0);
  }, [ler]);

  const temMais = lido !== null && lido.estabelecimentos.length > 0 && lojas.length < lido.faltam;

  return (
    <section className="space-y-3" aria-labelledby="quem-falta-aceitar">
      <h2 id="quem-falta-aceitar" className="text-lg font-semibold">
        Quem falta aceitar
      </h2>
      {erro && (
        <AvisoDeErro
          mensagem={erro}
          onTentar={() => void ler(lido ? pagina + 1 : 0)}
          tentando={lendo}
        />
      )}
      {!lido && !erro && <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />}
      {lido && lido.faltam === 0 && (
        <p className="text-sm">Todas as donas já aceitaram a versão {lido.exigida}.</p>
      )}
      {lido && lido.faltam > 0 && (
        <>
          <p className="text-sm text-muted-foreground">
            {lido.faltam === 1
              ? "1 estabelecimento ainda não aceitou"
              : `${lido.faltam.toLocaleString("pt-BR")} estabelecimentos ainda não aceitaram`}{" "}
            a versão {lido.exigida}.
            {lido.paradas > 0 && ` Com a venda online parada: ${lido.paradas}.`} Só a dona aceita,
            entrando na conta dela.
          </p>
          <ul className="space-y-2">
            {lojas.map((l) => (
              <li key={l.id}>
                <Card className="grid gap-1 p-4 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-semibold">{l.nome}</span>
                    <Badge variant="outline">
                      {l.ultima_aceita ? `Aceitou a versão ${l.ultima_aceita}` : "Nunca aceitou"}
                    </Badge>
                  </div>
                  <p>{situacao(l)}</p>
                </Card>
              </li>
            ))}
          </ul>
          {temMais && !erro && (
            <Button
              variant="outline"
              className="min-h-11"
              disabled={lendo}
              onClick={() => void ler(pagina + 1)}
            >
              {lendo && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Ver mais
            </Button>
          )}
        </>
      )}
    </section>
  );
}
