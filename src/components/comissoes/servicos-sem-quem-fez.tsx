import { useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Janela } from "@/components/comissoes/janela";
import { useAcao } from "@/components/comissoes/use-acao";
import { useLeitura } from "@/components/comissoes/use-leitura";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCents } from "@/lib/comum/format";
import {
  dizerQuemFez,
  lerProfissionais,
  lerServicosSemQuemFez,
  type ServicoSemQuemFez,
} from "@/lib/financeiro/quem-fez";

/** Em Comissões, para a dona e a sócia: serviço de comanda fechada que ficou sem dizer quem fez. */
export function ServicosSemQuemFez({ loja, onMudou }: { loja: string; onMudou: () => void }) {
  const { dados, falhou, reler } = useLeitura(
    lerServicosSemQuemFez,
    loja,
    "os serviços sem dizer quem fez",
  );
  const [aberto, setAberto] = useState<ServicoSemQuemFez | null>(null);
  if (falhou) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível ver os serviços sem dizer quem fez."
        onTentar={reler}
      />
    );
  }
  if (!dados || dados.total === 0) return null;
  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b px-5 py-3">
        <h2 className="text-sm font-medium">Serviços sem dizer quem fez</h2>
        <p className="text-xs text-muted-foreground">
          Incluídos em comandas fechadas nos últimos 90 dias. Sem isso, não geram comissão.
          {dados.total > dados.itens.length &&
            ` Mostrando os ${dados.itens.length} mais novos de ${dados.total}.`}
        </p>
      </div>
      <ul className="divide-y">
        {dados.itens.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
              <span className="font-medium">{s.nome}</span>, {formatCents(s.base_centavos)}, comanda
              #{s.comanda_id.slice(0, 8)} de {s.dia}
            </p>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Dizer quem fez ${s.nome}, comanda #${s.comanda_id.slice(0, 8)}`}
              onClick={() => setAberto(s)}
            >
              Dizer quem fez
            </Button>
          </li>
        ))}
      </ul>
      {aberto && (
        <JanelaDeQuemFez
          loja={loja}
          servico={aberto}
          onFechar={() => setAberto(null)}
          onDisse={() => {
            setAberto(null);
            reler();
            onMudou();
          }}
        />
      )}
    </Card>
  );
}

function JanelaDeQuemFez({
  loja,
  servico,
  onFechar,
  onDisse,
}: {
  loja: string;
  servico: ServicoSemQuemFez;
  onFechar: () => void;
  onDisse: () => void;
}) {
  const { dados: equipe, falhou, reler } = useLeitura(lerProfissionais, loja, "os profissionais");
  const [quem, setQuem] = useState("");
  const envio = useAcao(onDisse);
  return (
    <Janela
      titulo={`Quem fez ${servico.nome}?`}
      descricao={`Comanda de ${servico.dia}, ${formatCents(servico.base_centavos)}. A comissão nasce pendente, com o percentual cadastrado hoje. A comanda fechada não muda.`}
      erro={envio.erro}
      ocupado={envio.ocupado}
      onFechar={onFechar}
      acoes={
        <Button
          disabled={envio.ocupado || !quem}
          onClick={() =>
            void envio.rodar(async () => {
              await dizerQuemFez(servico.id, quem);
              return "Comissão criada.";
            })
          }
        >
          Criar comissão
        </Button>
      }
    >
      {falhou ? (
        <AvisoDeErro mensagem="Não foi possível ver os profissionais." onTentar={reler} />
      ) : (
        <div>
          <Label htmlFor="quem-fez-o-servico">Profissional</Label>
          <Select value={quem} onValueChange={setQuem} disabled={!equipe}>
            <SelectTrigger id="quem-fez-o-servico">
              <SelectValue placeholder={equipe ? "Escolha" : "Carregando…"} />
            </SelectTrigger>
            <SelectContent>
              {(equipe ?? [])
                .filter((p) => p.active)
                .map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </Janela>
  );
}
