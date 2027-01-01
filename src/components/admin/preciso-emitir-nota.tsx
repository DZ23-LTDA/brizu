import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId } from "react";
import { toast } from "sonner";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { RECUSAS } from "@/lib/fiscal/emissor";
import { responderSobreNota, verRespostaSobreNota } from "@/lib/fiscal/emissor.functions";
import { SITUACOES_DA_NOTA, type SituacaoDaNota } from "@/lib/fiscal/nota";

/** O que a tela diz depois de cada resposta. Nunca afirma obrigação nem dispensa: quem sabe é o contador. */
const DEPOIS: Record<SituacaoDaNota, string> = {
  ja_emito: "Continue emitindo como hoje. O recibo da comanda não substitui a nota.",
  quero_emitir:
    "Combine com o contador o emissor, o certificado digital e o código do serviço. Depois cadastre a chave abaixo.",
  nao_sei:
    "O recibo da comanda continua funcionando, mas não substitui a nota. Quando souber, volte aqui e mude a resposta.",
};

/** "Preciso emitir nota?" e a pergunta do profissional parceiro, que decide se a comanda pode emitir. */
export function PrecisoEmitirNota({ shopId, fuso }: { shopId: string; fuso: string }) {
  const id = useId();
  const qc = useQueryClient();
  const ver = useServerFn(verRespostaSobreNota);
  const responder = useServerFn(responderSobreNota);
  const chave = ["nota-resposta", shopId];
  const leitura = useQuery({
    queryKey: chave,
    queryFn: () => ver({ data: { shopId } }),
    // a nota que está com o emissor sai em minutos: a tela mostra sem a pessoa recarregar
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.ok && d.parceiro && d.comOEmissor > 0 ? 30_000 : false;
    },
  });
  const envio = useMutation({
    mutationFn: (r: { situacao?: SituacaoDaNota; parceiro?: boolean }) =>
      responder({
        data: { shopId, situacao: r.situacao ?? null, parceiro: r.parceiro ?? null },
      }),
    onSuccess: (r) => {
      if (r.ok) toast.success("Resposta salva.");
      else toast.error(RECUSAS[r.porque]);
      return qc.invalidateQueries({ queryKey: chave });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (leitura.isError)
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar as perguntas sobre nota fiscal."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  if (!leitura.data?.ok) return null;
  const r = leitura.data;
  const opcao = (nome: string, marcada: boolean, texto: string, aoMarcar: () => void) => (
    <label key={texto} className="flex min-h-11 items-center gap-2 text-sm">
      <input
        type="radio"
        className="h-5 w-5"
        name={`${id}-${nome}`}
        checked={marcada}
        disabled={envio.isPending}
        onChange={aoMarcar}
      />
      {texto}
    </label>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Preciso emitir nota?</CardTitle>
        <CardDescription>
          A regra depende do seu cadastro e mudou para 2027. Confirme com o contador ou com o
          Sebrae.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Como está a nota no seu estabelecimento</legend>
          {(Object.keys(SITUACOES_DA_NOTA) as SituacaoDaNota[]).map((s) =>
            opcao("situacao", r.situacao === s, SITUACOES_DA_NOTA[s], () =>
              envio.mutate({ situacao: s }),
            ),
          )}
          {r.situacao ? <p className="text-sm">{DEPOIS[r.situacao]}</p> : null}
        </fieldset>
        {r.situacao === "nao_sei" ? (
          <div className="space-y-1 text-sm">
            <p className="font-medium">Pergunte ao contador ou ao Sebrae</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Com o meu cadastro, preciso emitir nota para pessoa física? E para empresa?</li>
              <li>O que muda para mim em 2027?</li>
              <li>Qual é o código dos meus serviços, e quem emite: eu ou o contador?</li>
            </ul>
          </div>
        ) : null}
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">
            Você trabalha com profissional parceiro (contrato da Lei 12.592)?
          </legend>
          {opcao("parceiro", r.parceiro === true, "Sim, tenho parceiro com contrato", () =>
            envio.mutate({ parceiro: true }),
          )}
          {opcao("parceiro", r.parceiro === false, "Não", () => envio.mutate({ parceiro: false }))}
        </fieldset>
        {r.parceiro || r.faltaParceiro ? (
          <div role="status" className="space-y-2 rounded-md border p-4 text-sm">
            <p className="font-medium">A nota pela comanda está travada</p>
            {r.parceiro ? (
              <>
                <p>
                  Por quê: a nota pelo Brizu sai com o valor inteiro, sem separar a parte do
                  profissional parceiro, e pode sair errada.
                </p>
                <p>
                  O que falta: o Brizu ainda não faz essa separação. Não depende de você, e a chave
                  do emissor não muda isso.
                </p>
                <p>
                  Enquanto isso, emita direto no emissor. Se você não trabalha mais com parceiro,
                  mude a resposta para Não.
                </p>
                {r.comOEmissor > 0 ? (
                  <p>
                    {r.comOEmissor === 1
                      ? "Uma nota já estava a caminho do emissor e ainda pode sair. "
                      : `${r.comOEmissor} notas já estavam a caminho do emissor e ainda podem sair. `}
                    Não dá mais para segurar. Se sair, ela aparece aqui.
                  </p>
                ) : null}
                {r.sairamDepois.length > 0 ? (
                  <div>
                    <p>
                      Saiu durante a sua resposta, sem separar a parte do parceiro. Confira com o
                      contador; se for preciso, a dona ou a sócia cancela na comanda.
                    </p>
                    <ul>
                      {r.sairamDepois.map((n) => (
                        <li key={n.comandaId}>
                          <Link
                            to="/admin/comandas"
                            search={{ comanda: n.comandaId }}
                            className="inline-flex min-h-11 items-center underline"
                          >
                            Abrir a comanda da nota de {formatDateTimeLocal(n.emitidaEm, fuso)}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {r.temEmitida ? (
                  <p>
                    As notas que já tinham saído não mudam com esta resposta. Confira com o contador
                    se elas precisam de correção.
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <p>
                  Por quê: sua equipe tem mais de um profissional, e a nota muda quando algum deles
                  é parceiro.
                </p>
                <p>O que falta: responder à pergunta acima. Com Não, a trava sai.</p>
              </>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
