import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Conferencia } from "@/components/plataforma/resgates/conferencia";
import {
  chamar,
  conferenciaCompleta,
  NADA_CONFERIDO,
} from "@/components/plataforma/resgates/dados";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type Guardada = {
  id: string;
  nome: string;
  telefone_final: string | null;
  ultimo_uso: string | null;
  tem_email: boolean;
  fichas: number;
};

const CAMPOS = [
  { nome: "telefone", rotulo: "Telefone inteiro, com DDD", tipo: "tel" },
  { nome: "nome", rotulo: "Ou o nome da pessoa", tipo: "text" },
  { nome: "estabelecimento", rotulo: "e o do estabelecimento", tipo: "text" },
] as const;

/** Conta de cliente guardada porque o número ficou parado (20261124003378): a plataforma procura e devolve. */
export function ContasGuardadas({ lista }: { lista: string[] }) {
  const [busca, setBusca] = useState({ telefone: "", nome: "", estabelecimento: "" });
  const [achadas, setAchadas] = useState<Guardada[] | null>(null);
  const [escolhida, setEscolhida] = useState<Guardada | null>(null);
  const [conferido, setConferido] = useState(NADA_CONFERIDO);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function procurar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    setEscolhida(null);
    setConferido(NADA_CONFERIDO);
    setAchadas(null);
    try {
      setAchadas(
        await chamar<Guardada[]>(
          supabase.rpc("brizu_buscar_conta_guardada", {
            _telefone: busca.telefone,
            _nome: busca.nome,
            _estabelecimento: busca.estabelecimento,
          }),
        ),
      );
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha));
    } finally {
      setOcupado(false);
    }
  }

  async function devolver() {
    await chamar(
      supabase.rpc("brizu_devolver_conta_pela_plataforma", {
        _conta: escolhida!.id,
        _conferido: conferido.itens,
        _motivo: conferido.motivo,
      }),
    );
    toast.success("Conta devolvida. A pessoa entra com o e-mail da conta.");
    setAchadas(null);
    setEscolhida(null);
    setConferido(NADA_CONFERIDO);
  }

  return (
    <section className="space-y-3" aria-labelledby="contas-guardadas">
      <div>
        <h2 id="contas-guardadas" className="text-lg font-semibold">
          Conta guardada por número parado
        </h2>
        <p className="text-sm text-muted-foreground">
          Para a cliente que ficou mais de 90 dias sem usar o número e entrou numa conta vazia. Cada
          busca fica registrada.
        </p>
      </div>
      <Card className="space-y-4 p-4 sm:p-5">
        <form className="grid items-end gap-3 sm:grid-cols-4" onSubmit={procurar}>
          {CAMPOS.map((c) => (
            <div key={c.nome} className="grid gap-1.5">
              <Label htmlFor={`guardada-${c.nome}`}>{c.rotulo}</Label>
              <Input
                id={`guardada-${c.nome}`}
                type={c.tipo}
                autoComplete="off"
                className="h-11"
                maxLength={120}
                value={busca[c.nome]}
                onChange={(e) => setBusca((b) => ({ ...b, [c.nome]: e.target.value }))}
              />
            </div>
          ))}
          <Button type="submit" variant="outline" className="min-h-11" disabled={ocupado}>
            {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Procurar
          </Button>
        </form>
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        {achadas?.length === 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            Nenhuma conta guardada com esses dados.
          </p>
        )}
        {achadas && achadas.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Qual é a conta</legend>
            {achadas.map((a) => (
              <label
                key={a.id}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border p-3 text-sm has-[:checked]:border-primary"
              >
                <input
                  type="radio"
                  name="conta-guardada"
                  className="h-4 w-4 accent-primary"
                  checked={escolhida?.id === a.id}
                  onChange={() => {
                    // a conferência é de uma pessoa: não passa para outra
                    setEscolhida(a);
                    setConferido(NADA_CONFERIDO);
                  }}
                />
                <span>
                  {a.nome}, telefone com final {a.telefone_final ?? "desconhecido"}, último uso em{" "}
                  {a.ultimo_uso ?? "data desconhecida"},{" "}
                  {a.fichas === 1 ? "1 ficha" : `${a.fichas} fichas`}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {escolhida && !escolhida.tem_email && (
          <p className="text-sm">
            Esta conta só tinha o número, e ele não volta. Peça à pessoa que toque em “Perdi o
            acesso ao meu e-mail” na tela de entrada e escreva o telefone antigo. O pedido aparece
            no alto desta página, sem espera.
          </p>
        )}
        {escolhida?.tem_email && (
          <>
            <Conferencia lista={lista} valor={conferido} onMudar={setConferido} />
            <Button
              className="min-h-11"
              disabled={!conferenciaCompleta(lista, conferido)}
              onClick={() => setConfirmando(true)}
            >
              Devolver a conta
            </Button>
          </>
        )}
      </Card>
      <ConfirmarAcao
        aberto={confirmando}
        onFechar={() => setConfirmando(false)}
        titulo={`Devolver a conta de ${escolhida?.nome ?? ""}?`}
        descricao="As fichas voltam para a conta, e a pessoa entra com o e-mail que já está nela. O número de WhatsApp não volta: ela confirma de novo no perfil."
        rotuloConfirmar="Devolver"
        destrutiva={false}
        onConfirmar={devolver}
      />
    </section>
  );
}
