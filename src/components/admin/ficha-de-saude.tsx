/**
 * Aba "Saúde" da ficha do cliente. O banco decide quem lê e quem grava (`brizu_ficha_*`); a tela só mostra o
 * que veio. O que se digita fica só na memória desta tela: nada vai para armazenamento do navegador, endereço
 * da página ou registro de erro.
 */
import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { textoDaRecusaDaFicha, type FichaLida } from "@/lib/clientes/ficha-saude";
import {
  chaveDoCampo,
  type FormularioDeSaude,
  formularioDeSaude,
  nomesDosAlertas,
  respostasDoFormulario,
} from "@/lib/clientes/ficha-saude-formulario";
import { gravarFichaDeSaude, lerFichaDeSaude } from "@/lib/clientes/ficha-saude-rpc";
import { textoDoRamo } from "@/lib/loja/ramos";
import { useOnline } from "@/lib/comum/conexao";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  type BlocoDaFicha,
  blocosDaEmpresa,
  type CampoDaFicha,
  validarRespostas,
} from "@/lib/loja/ficha-blocos";
import { diaNaLoja, horarioNaLoja } from "@/lib/shop-clock";

export const AVISO_DA_SAUDE = "Informação de saúde. Use só para o atendimento.";
const SEM_INTERNET =
  "Sem internet. O que você escreveu continua aqui: salve de novo quando voltar.";

const NOMES_DAS_ESCOLHAS: Record<string, string> = { nao_sei: "Não sei" };

function quando(instante: string, fuso: string): string {
  const [ano, mes, dia] = diaNaLoja(instante, fuso).split("-");
  return `${dia}/${mes}/${ano} às ${horarioNaLoja(instante, fuso)}`;
}

function Campo({
  bloco,
  campo,
  valor,
  onMudar,
}: {
  bloco: BlocoDaFicha;
  campo: CampoDaFicha;
  valor: string;
  onMudar: (chave: string, valor: string) => void;
}) {
  const id = useId();
  const chave = chaveDoCampo(bloco, campo);
  if (campo.tipo === "sim_nao") {
    return (
      <fieldset className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <legend className="float-left text-sm">{campo.rotulo}</legend>
        <div className="flex gap-4">
          {[
            ["sim", "Sim"],
            ["nao", "Não"],
          ].map(([v, nome]) => (
            <label key={v} className="flex min-h-11 min-w-11 items-center gap-2 text-sm">
              <input
                type="radio"
                name={id}
                className="h-4 w-4 accent-primary"
                checked={valor === v}
                onChange={() => onMudar(chave, v!)}
              />
              {nome}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{campo.rotulo}</Label>
      {campo.tipo === "escolha" ? (
        <select
          id={id}
          value={valor}
          onChange={(e) => onMudar(chave, e.target.value)}
          className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <option value="">Não respondido</option>
          {campo.opcoes.map((o) => (
            <option key={o} value={o}>
              {NOMES_DAS_ESCOLHAS[o] ?? o}
            </option>
          ))}
        </select>
      ) : campo.tipo === "lista" ? (
        <>
          <Textarea
            id={id}
            rows={2}
            value={valor}
            aria-describedby={`${id}-ajuda`}
            onChange={(e) => onMudar(chave, e.target.value)}
          />
          <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
            Um item por linha.
          </p>
        </>
      ) : campo.max > 120 ? (
        <Textarea
          id={id}
          rows={3}
          maxLength={campo.max}
          value={valor}
          onChange={(e) => onMudar(chave, e.target.value)}
        />
      ) : (
        <Input
          id={id}
          maxLength={campo.max}
          value={valor}
          autoComplete="off"
          onChange={(e) => onMudar(chave, e.target.value)}
        />
      )}
    </div>
  );
}

function Alertas({ texto }: { texto: string }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm font-medium">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
      <span>Atenção: {texto}</span>
    </p>
  );
}

export function FichaDeSaude({
  clientId,
  ramos,
  fuso,
  onPendente,
}: {
  clientId: string;
  ramos: readonly unknown[];
  fuso: string;
  /** há texto digitado e não salvo (quem fecha a tela pergunta antes) */
  onPendente: (pendente: boolean) => void;
}) {
  const online = useOnline();
  const doRamo = textoDoRamo(ramos);
  const blocos = blocosDaEmpresa(ramos);
  // `base` é a versão que deu origem ao que está na tela
  const [rascunho, setRascunho] = useState<{ base: string | null; form: FormularioDeSaude } | null>(
    null,
  );
  const [alterado, setAlterado] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [haMaisNova, setHaMaisNova] = useState(false);
  const [antiga, setAntiga] = useState<string | null>(null);
  const [trocar, setTrocar] = useState(false);

  const consulta = useQuery({
    queryKey: ["ficha-de-saude", clientId],
    queryFn: () => lerFichaDeSaude(clientId),
    staleTime: 0,
    gcTime: 0,
  });
  const versaoAntiga = useQuery({
    queryKey: ["ficha-de-saude", clientId, antiga],
    enabled: antiga !== null,
    queryFn: () => lerFichaDeSaude(clientId, antiga as string),
    gcTime: 0,
  });

  const lida: FichaLida | undefined = consulta.data;
  const conteudo = lida?.tipo === "conteudo" ? lida : null;
  const vigente = conteudo?.ficha ?? null;

  // o formulário nasce da ficha lida e de cada versão nova enquanto ninguém mexeu nele
  if (conteudo && (rascunho === null || (!alterado && rascunho.base !== (vigente?.id ?? null)))) {
    setRascunho({
      base: vigente?.id ?? null,
      form: formularioDeSaude(blocos, vigente?.respostas ?? null),
    });
  }
  const versaoMudou =
    haMaisNova || (alterado && rascunho !== null && rascunho.base !== (vigente?.id ?? null));

  useEffect(() => {
    onPendente(alterado);
    return () => onPendente(false);
  }, [alterado, onPendente]);

  const saida = useBlocker({
    shouldBlockFn: () => alterado,
    enableBeforeUnload: () => alterado,
    withResolver: true,
  });

  function mudar(chave: string, valor: string) {
    setRascunho((r) => r && { ...r, form: { ...r.form, [chave]: valor } });
    setAlterado(true);
  }

  async function salvar(porCima = false) {
    if (!rascunho || salvando) return;
    const conferido = validarRespostas(ramos, respostasDoFormulario(blocos, rascunho.form));
    if (!conferido.ok) {
      setErro(textoDaRecusaDaFicha(conferido.erro));
      return;
    }
    if (!online) {
      setErro(SEM_INTERNET);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      if (!porCima) {
        const agora = await lerFichaDeSaude(clientId);
        if (agora.tipo === "conteudo" && (agora.ficha?.id ?? null) !== rascunho.base) {
          setHaMaisNova(true);
          return;
        }
      }
      const r = await gravarFichaDeSaude(clientId, conferido.respostas);
      if (!r.ok) {
        setErro(textoDaRecusaDaFicha(r.codigo));
        return;
      }
      toast.success("Ficha de saúde salva.");
      setAlterado(false);
      setHaMaisNova(false);
      setRascunho(null);
      await consulta.refetch();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, "Não deu para salvar a ficha. Tente de novo."));
    } finally {
      setSalvando(false);
    }
  }

  async function verAVersaoNova() {
    setAlterado(false);
    setHaMaisNova(false);
    setRascunho(null);
    setErro(null);
    await consulta.refetch();
  }

  if (consulta.isPending) {
    return online ? (
      <div
        className="flex justify-center p-8"
        role="status"
        aria-label="Carregando a ficha de saúde"
      >
        <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Sem internet. A ficha abre quando a conexão voltar.
      </p>
    );
  }
  if (!lida) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p className="text-destructive">Não deu para carregar a ficha de saúde.</p>
        <Button type="button" variant="outline" onClick={() => void consulta.refetch()}>
          Tentar de novo
        </Button>
      </div>
    );
  }
  if (lida.tipo === "recusada") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {textoDaRecusaDaFicha(lida.codigo)}
      </p>
    );
  }
  if (lida.tipo === "so_sinal") {
    return lida.temAlerta ? (
      <Alertas texto="há alerta de saúde. Chame o profissional antes de atender." />
    ) : (
      <p className="text-sm text-muted-foreground">Nenhum alerta de saúde.</p>
    );
  }

  const gravavel = lida.podeGravar;
  // alerta que esta tela ainda não sabe nomear continua sendo avisado
  const alertas = vigente?.alertas.length
    ? nomesDosAlertas(vigente.alertas) || "há alerta de saúde nesta ficha."
    : "";
  // o banco só aceita os blocos que a loja tem hoje: a versão nova não leva os outros
  const temRespostaDeOutraArea = Object.keys(vigente?.respostas?.blocos ?? {}).some(
    (id) => !blocos.some((b) => b.id === id),
  );
  const vendoAntiga = versaoAntiga.data?.tipo === "conteudo" ? versaoAntiga.data.ficha : null;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{AVISO_DA_SAUDE}</p>
      {alertas && <Alertas texto={alertas} />}
      {vigente && (
        <p className="text-xs text-muted-foreground">
          Atualizada em {quando(vigente.preenchidaEm, fuso)}
          {vigente.origem === "cliente" ? doRamo(", pelo cliente") : ""}.
        </p>
      )}
      {vigente?.legado && (
        <div className="rounded-md border border-border p-3 text-sm">
          <p className="font-medium">Ficha antiga, de antes do formulário atual</p>
          <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-muted-foreground">
            {Object.entries((vigente.respostasLegadas ?? {}) as Record<string, unknown>)
              .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
              .join("\n")}
          </pre>
        </div>
      )}
      {!vigente && !gravavel && (
        <p className="text-sm text-muted-foreground">Nenhuma ficha ainda.</p>
      )}
      {temRespostaDeOutraArea && (
        <p className="rounded-md border border-border p-3 text-sm">
          Esta ficha tem respostas de um serviço que o estabelecimento não oferece mais. Elas ficam
          guardadas nesta versão e não entram em uma versão nova.
        </p>
      )}
      {!gravavel && (
        <p className="text-sm text-muted-foreground">Seu acesso permite só ler esta ficha.</p>
      )}

      {rascunho && (gravavel || (vigente && !vigente.legado)) && (
        <form
          noValidate
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void salvar();
          }}
        >
          <fieldset disabled={!gravavel || salvando} className="space-y-3">
            {blocos.map((bloco) => (
              <details
                key={bloco.id}
                open={bloco.id === "saude"}
                className="rounded-md border border-border"
              >
                <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {bloco.titulo}
                </summary>
                <div className="space-y-4 px-3 pb-4 pt-1">
                  {bloco.campos.map((campo) => (
                    <Campo
                      key={campo.id}
                      bloco={bloco}
                      campo={campo}
                      valor={rascunho.form[chaveDoCampo(bloco, campo)] ?? ""}
                      onMudar={mudar}
                    />
                  ))}
                </div>
              </details>
            ))}
          </fieldset>

          {versaoMudou && (
            <div
              role="alert"
              className="space-y-2 rounded-md border border-destructive p-3 text-sm"
            >
              <p>
                Outra pessoa salvou uma versão mais nova desta ficha. O que você escreveu continua
                aqui.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => setTrocar(true)}>
                  Ver a versão nova
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={salvando}
                  onClick={() => void salvar(true)}
                >
                  Salvar a minha mesmo assim
                </Button>
              </div>
            </div>
          )}
          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
          {gravavel && (
            <div className="sticky bottom-0 bg-background py-2">
              <Button
                type="submit"
                className="w-full"
                disabled={salvando || versaoMudou || !alterado}
              >
                {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Salvar nova versão
              </Button>
            </div>
          )}
        </form>
      )}

      {lida.versoes.length > 1 && (
        <details className="rounded-md border border-border">
          <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Versões anteriores
          </summary>
          <ul className="divide-y divide-border px-3">
            {lida.versoes.slice(1).map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-expanded={antiga === v.id}
                  className="flex min-h-11 w-full items-center text-left text-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setAntiga((a) => (a === v.id ? null : v.id))}
                >
                  {quando(v.preenchidaEm, fuso)}
                  {v.origem === "cliente" ? doRamo(", pelo cliente") : ""}
                </button>
                {antiga === v.id && (
                  <p role="status" className="pb-2 text-sm text-muted-foreground">
                    {versaoAntiga.isError || (versaoAntiga.data && !vendoAntiga)
                      ? "Não deu para abrir esta versão."
                      : !vendoAntiga
                        ? "Abrindo…"
                        : `Alertas: ${nomesDosAlertas(vendoAntiga.alertas) || "nenhum"}.`}
                  </p>
                )}
                {antiga === v.id && vendoAntiga?.respostas && (
                  <ul className="pb-3 text-sm">
                    {blocos.flatMap((b) =>
                      b.campos.flatMap((c) => {
                        const texto = formularioDeSaude(blocos, vendoAntiga.respostas)[
                          chaveDoCampo(b, c)
                        ];
                        return texto
                          ? [
                              <li key={chaveDoCampo(b, c)}>
                                {c.rotulo}:{" "}
                                {texto === "nao" ? "Não" : texto === "sim" ? "Sim" : texto}
                              </li>,
                            ]
                          : [];
                      }),
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {lida.versoesTemMais && (
            <p className="px-3 pb-3 text-xs text-muted-foreground">
              Aqui aparecem as versões mais recentes.
            </p>
          )}
        </details>
      )}

      <ConfirmarAcao
        aberto={trocar}
        onFechar={() => setTrocar(false)}
        titulo="Trocar pela versão nova?"
        descricao="O que você escreveu nesta ficha será perdido."
        rotuloConfirmar="Trocar"
        rotuloCancelar="Continuar editando"
        onConfirmar={verAVersaoNova}
      />
      <ConfirmarAcao
        aberto={saida.status === "blocked"}
        onFechar={() => saida.reset?.()}
        titulo="Sair sem salvar a ficha de saúde?"
        descricao="O que você escreveu nesta ficha será perdido."
        rotuloConfirmar="Sair sem salvar"
        rotuloCancelar="Continuar editando"
        onConfirmar={() => saida.proceed?.()}
      />
    </div>
  );
}
