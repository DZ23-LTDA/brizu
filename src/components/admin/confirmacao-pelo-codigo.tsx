import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  confirmarPeloCodigo,
  marcarTitular,
  titularDaFicha,
} from "@/lib/clientes/titular-da-ficha";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

const CODIGO_ERRADO = "Código errado ou vencido. Peça para a pessoa mostrar outro.";
const MUITAS = "Muitas tentativas. Espere dez minutos e tente de novo.";
const FALHA = "Não deu para gravar. Confira a conexão e tente de novo.";
const FEITO = {
  aberta: "Pronto. A pessoa já vê este cadastro no aparelho dela.",
  passada: "Pronto. O cadastro e o telefone agora são da conta nova.",
  passada_sem_telefone:
    "Pronto, o cadastro é da conta nova. O telefone antigo não recebe mais avisos: atualize o telefone aqui.",
};

/**
 * A pessoa trocou de aparelho ou perdeu o chip, e está na frente da gerência (20261124003497). Só aparece para quem pode confirmar.
 */
export function ConfirmacaoPeloCodigo({ fichaId }: { fichaId: string }) {
  const id = useId();
  const qc = useQueryClient();
  const chave = ["titular-da-ficha", fichaId];
  const titular = useQuery({ queryKey: chave, queryFn: () => titularDaFicha(fichaId) });
  const [codigo, setCodigo] = useState("");
  const [passando, setPassando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState("");
  if (titular.isError)
    return (
      <div role="alert" className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm">
        <p>Não conseguimos conferir de quem é este cadastro.</p>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={titular.isFetching}
          onClick={() => void titular.refetch()}
        >
          {titular.isFetching ? "Conferindo…" : "Tentar de novo"}
        </Button>
      </div>
    );
  if (!titular.data) return null;
  const { aparelhos } = titular.data;

  async function gravar(passar: boolean) {
    const r = await confirmarPeloCodigo(fichaId, codigo, passar);
    if (r === "codigo_invalido") throw new ErroComMensagemPronta(CODIGO_ERRADO);
    if (r === "muitas_tentativas") throw new ErroComMensagemPronta(MUITAS);
    if (r === "outra_conta") return setPassando(true);
    setAviso(FEITO[r]);
    setCodigo("");
    await qc.invalidateQueries({ queryKey: chave });
  }

  async function agir(acao: () => Promise<unknown>) {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    setAviso("");
    try {
      await acao();
    } catch (e) {
      setErro(e instanceof ErroComMensagemPronta ? e.message : FALHA);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section
      aria-labelledby={`${id}-titulo`}
      className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm"
    >
      <h3 id={`${id}-titulo`} className="font-semibold">
        Aparelho novo ou número novo
      </h3>
      <p className="text-muted-foreground">
        A pessoa não vê os horários antigos? Confira um documento e digite o código que ela mostra
        no Perfil do Brizu. Não aceite código por mensagem ou telefone.
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void agir(() => gravar(false));
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-codigo`}>Código da pessoa</Label>
          <Input
            id={`${id}-codigo`}
            className="min-h-11 w-40 uppercase"
            autoComplete="off"
            autoCapitalize="characters"
            maxLength={8}
            required
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
          />
        </div>
        <Button type="submit" className="min-h-11" disabled={ocupado || !codigo.trim()}>
          Conferi e é a pessoa
        </Button>
      </form>
      <p role="status">{aviso}</p>
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
      {aparelhos > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-muted-foreground">
            Cadastro aberto em {aparelhos} {aparelhos === 1 ? "aparelho novo" : "aparelhos novos"}.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={ocupado}
            onClick={() =>
              void agir(async () => qc.setQueryData(chave, await marcarTitular(fichaId, false)))
            }
          >
            Fechar de novo
          </Button>
        </div>
      )}
      <ConfirmarAcao
        aberto={passando}
        onFechar={() => setPassando(false)}
        titulo="Este cadastro agora é desta pessoa?"
        descricao="O código é de outra conta do Brizu. Se a pessoa perdeu o número antigo e você conferiu o documento, o cadastro inteiro (horários, pontos e pacotes) passa para a conta nova, e a antiga deixa de vê-lo. A conta antiga é avisada, e o seu nome fica no registro."
        rotuloConfirmar="Passar o cadastro"
        rotuloCancelar="Voltar"
        onConfirmar={() => gravar(true)}
        mensagemDoErro={(e) => (e instanceof ErroComMensagemPronta ? e.message : FALHA)}
      />
    </section>
  );
}
