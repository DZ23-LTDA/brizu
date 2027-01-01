import { useCallback, useEffect, useId, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { BloqueioDoNumero } from "@/components/admin/bloqueio-do-numero";
import { FaltasEHorariosDoNumero } from "@/components/admin/marcacao-da-ficha";
import { ConfirmacaoDoNumero } from "@/components/admin/confirmacao-do-numero";
import { ConfirmacaoPeloCodigo } from "@/components/admin/confirmacao-pelo-codigo";
import { emSuporte, OBSERVACAO_OCULTA } from "@/lib/conta/aba-do-suporte";
import { ConfirmacaoDoTitular } from "@/components/admin/confirmacao-do-titular";
import { FichaDeSaude } from "@/components/admin/ficha-de-saude";
import { PedidoNoBalcao } from "@/components/lgpd/pedido-no-balcao";
import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import {
  type ErrosDaFicha,
  type FichaCompleta,
  type FormularioDaFicha,
  LIMITE_DAS_OBSERVACOES,
  LIMITE_DO_EMAIL,
  LIMITE_DO_NOME,
  formularioDaFicha,
  juntarHistorico,
  lerFicha,
  lerHistorico,
  salvarFicha,
  validarFicha,
} from "@/lib/clientes/ficha-do-cliente";
import { useOnline } from "@/lib/comum/conexao";
import { formatPhone } from "@/lib/comum/format";
import { AVISO_SEM_CONEXAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { diaNaLoja, hojeNaLoja, horarioNaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

const MESES = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

export const AVISO_FICHA_SEM_INTERNET =
  "Sem internet. O que você escreveu continua aqui: salve de novo quando a conexão voltar.";
// passa pela palavra do ramo (numa clínica é "paciente"): o literal fica DENTRO de doRamo
export function avisoContatoNaoLido(doRamo: (texto: string) => string): string {
  return doRamo(
    "Não conseguimos carregar o telefone, o e-mail e o aniversário desta ficha agora. Entre de novo ou tente de novo antes de editar: salvar sem eles apagaria o e-mail e o aniversário do cliente.",
  );
}

export const AVISO_FICHA_ESPERA_INTERNET = "Sem internet. A ficha abre quando a conexão voltar.";

const FORMULARIO_VAZIO: FormularioDaFicha = {
  nome: "",
  email: "",
  dia: "",
  mes: "",
  ano: "",
  observacoes: "",
};

/** "dd/mm/aaaa às hh:mm" no relógio da loja (`fuso`) */
function quando(instante: string, fuso: string): string {
  const [ano, mes, dia] = diaNaLoja(instante, fuso).split("-");
  return `${dia}/${mes}/${ano} às ${horarioNaLoja(instante, fuso)}`;
}

/**
 * Ficha do cliente para a equipe: dados que ela edita (nome, e-mail,
 * aniversário, observações) e o histórico de atendimentos. Telefone e conta não
 * mudam por aqui.
 */
export function FichaDoClienteDialog({
  shopId,
  fuso,
  ramos,
  fichaId,
  gerencia = false,
  onOpenChange,
  onSalva,
}: {
  shopId: string;
  /** shops.timezone: o histórico fala o relógio da loja */
  fuso: string;
  /** shops.ramos: sem nenhum, a aba de saúde não aparece */
  ramos?: readonly unknown[] | null;
  /** a ficha aberta; `null` fecha */
  fichaId: string | null;
  /** gestão do estabelecimento: só ela registra o pedido para apagar os dados */
  gerencia?: boolean;
  onOpenChange: (aberto: boolean) => void;
  /** a ficha foi gravada (a agenda relê a grade) */
  onSalva?: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const avisoNaoLido = avisoContatoNaoLido(doRamo);
  const qc = useQueryClient();
  const id = useId();
  const online = useOnline();
  const [form, setForm] = useState<FormularioDaFicha>(FORMULARIO_VAZIO);
  // a ficha que deu origem ao formulário: a gravação confere ESTA versão, e não a que
  // uma releitura em segundo plano trouxe depois
  const [carregada, setCarregada] = useState<FichaCompleta | null>(null);
  const [erros, setErros] = useState<ErrosDaFicha>({});
  const [erroAoSalvar, setErroAoSalvar] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [aba, setAba] = useState("dados");
  const [saudePendente, setSaudePendente] = useState(false);
  const [perguntarSaida, setPerguntarSaida] = useState(false);
  const temSaude = (ramos?.length ?? 0) > 0;
  const abaVisivel = aba === "saude" && !temSaude ? "dados" : aba;
  // a ficha de saúde só é lida (e a leitura registrada) quando alguém abre a aba
  const [saudeAberta, setSaudeAberta] = useState<string | null>(null);
  if (abaVisivel === "saude" && saudeAberta !== fichaId) setSaudeAberta(fichaId);
  const marcarPendente = useCallback((p: boolean) => setSaudePendente(p), []);

  const ficha = useQuery({
    queryKey: ["ficha-do-cliente", shopId, fichaId],
    enabled: fichaId !== null,
    queryFn: () => lerFicha(supabase, shopId, fichaId as string),
    // a ficha aberta é a do banco agora: outra pessoa pode ter mexido nela
    staleTime: 0,
    gcTime: 0,
  });
  const historico = useInfiniteQuery({
    queryKey: ["ficha-do-cliente-historico", shopId, fichaId],
    enabled: fichaId !== null,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => lerHistorico(supabase, shopId, fichaId as string, pageParam),
    getNextPageParam: (ultima) => ultima.proximo,
  });

  const dados: FichaCompleta | null = ficha.data ?? null;
  // o formulário nasce da ficha lida, uma vez por abertura: recarregar em segundo
  // plano não apaga o que a pessoa está escrevendo. Exceção (lote 6): quando o contato
  // estava NÃO lido (campos desabilitados, nada digitado a perder) e o "Tentar de novo"
  // conseguiu lê-lo, re-semeia — senão o fieldset reabre por `dados` mas `carregada`/`form`
  // velhos deixavam o salvar travado e o contato em branco na tela.
  useEffect(() => {
    const contatoVoltou =
      carregada?.id === dados?.id && carregada?.contatoNaoLido && !dados?.contatoNaoLido;
    if (dados && (carregada?.id !== dados.id || contatoVoltou)) {
      setForm(formularioDaFicha(dados));
      setCarregada(dados);
      setErros({});
      setErroAoSalvar(null);
    }
  }, [dados, carregada]);

  function fechar(aberto: boolean, semPerguntar = false) {
    if (salvando) return;
    // texto de saúde digitado e não salvo não se perde por um clique fora ou Escape
    if (!aberto && saudePendente && !semPerguntar) {
      setPerguntarSaida(true);
      return;
    }
    if (!aberto) {
      setAba("dados");
      setSaudeAberta(null);
      setSaudePendente(false);
      setPerguntarSaida(false);
      setCarregada(null);
      setForm(FORMULARIO_VAZIO);
      setErros({});
      setErroAoSalvar(null);
    }
    onOpenChange(aberto);
  }

  function mudar<C extends keyof FormularioDaFicha>(campo: C, valor: string) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
  }

  async function salvar() {
    if (!carregada || salvando) return;
    // 3661/lote6: contato NÃO lido (a função de contato falhou ou o teto recusou). Gravar agora escreveria
    // e-mail e aniversário vazios por cima — bloqueia e pede para reler. "Sem contato" (leitura OK) grava normal.
    if (carregada.contatoNaoLido) {
      setErroAoSalvar(avisoNaoLido);
      return;
    }
    const anoAtual = Number(hojeNaLoja(new Date(), fuso).slice(0, 4));
    const conferido = validarFicha(form, anoAtual, carregada.temConta);
    if (!conferido.ok) {
      setErros(conferido.erros);
      setErroAoSalvar(null);
      return;
    }
    setErros({});
    if (!online) {
      setErroAoSalvar(AVISO_FICHA_SEM_INTERNET);
      return;
    }
    setSalvando(true);
    setErroAoSalvar(null);
    try {
      await salvarFicha(supabase, carregada, conferido.dados);
      toast.success("Ficha salva.");
      // prefixo da chave da lista de Clientes (o nome e o e-mail aparecem lá)
      void qc.invalidateQueries({ queryKey: ["clientes", shopId] });
      setCarregada(null);
      setForm(FORMULARIO_VAZIO);
      onSalva?.();
      onOpenChange(false);
    } catch (e) {
      const texto = mensagemDeErroParaTela(e, "Não deu para salvar a ficha. Tente de novo.");
      setErroAoSalvar(texto === AVISO_SEM_CONEXAO ? AVISO_FICHA_SEM_INTERNET : texto);
    } finally {
      setSalvando(false);
    }
  }

  const atendimentos = juntarHistorico(historico.data?.pages ?? []);
  const pronta = dados !== null && carregada?.id === dados.id;

  return (
    <Dialog open={fichaId !== null} onOpenChange={fechar}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{doRamo("Ficha do cliente")}</DialogTitle>
          <DialogDescription>
            {dados
              ? `${dados.name}, ${formatPhone(dados.phone)}`
              : doRamo("Dados e histórico do cliente.")}
          </DialogDescription>
        </DialogHeader>

        {ficha.isPending && fichaId !== null ? (
          // sem internet a leitura fica em espera: dizer isso, em vez de girar sem fim
          !online ? (
            <p role="status" className="text-sm text-muted-foreground">
              {AVISO_FICHA_ESPERA_INTERNET}
            </p>
          ) : (
            <div className="flex justify-center p-8" role="status" aria-label="Carregando a ficha">
              <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
            </div>
          )
        ) : ficha.isError || !dados ? (
          <div role="alert" className="space-y-3 text-sm">
            <p className="text-destructive">Não deu para carregar a ficha.</p>
            <Button type="button" variant="outline" onClick={() => void ficha.refetch()}>
              Tentar de novo
            </Button>
          </div>
        ) : (
          <Tabs value={abaVisivel} onValueChange={setAba}>
            <TabsList className={`grid w-full ${temSaude ? "grid-cols-3" : "grid-cols-2"}`}>
              <TabsTrigger value="dados">Dados</TabsTrigger>
              {temSaude && <TabsTrigger value="saude">Saúde</TabsTrigger>}
              <TabsTrigger value="historico">Histórico</TabsTrigger>
            </TabsList>

            <TabsContent value="dados">
              {dados.contatoNaoLido && (
                <div
                  role="alert"
                  className="mb-4 space-y-3 rounded-md border border-destructive/40 p-3 text-sm"
                >
                  <p className="text-destructive">{avisoNaoLido}</p>
                  <Button type="button" variant="outline" onClick={() => void ficha.refetch()}>
                    Tentar de novo
                  </Button>
                </div>
              )}
              <form
                noValidate
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void salvar();
                }}
              >
                <fieldset
                  disabled={!pronta || salvando || dados.contatoNaoLido}
                  className="space-y-4"
                >
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-nome`}>Nome</Label>
                    <Input
                      id={`${id}-nome`}
                      value={form.nome}
                      maxLength={LIMITE_DO_NOME}
                      autoComplete="off"
                      aria-invalid={erros.nome ? true : undefined}
                      aria-describedby={erros.nome ? `${id}-nome-erro` : undefined}
                      onChange={(e) => mudar("nome", e.target.value)}
                    />
                    {erros.nome && (
                      <p id={`${id}-nome-erro`} role="alert" className="text-sm text-destructive">
                        {erros.nome}
                      </p>
                    )}
                  </div>

                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-telefone`}>Telefone</Label>
                    <Input
                      id={`${id}-telefone`}
                      value={formatPhone(dados.phone)}
                      readOnly
                      aria-describedby={`${id}-telefone-ajuda`}
                      className="bg-muted"
                    />
                    <p id={`${id}-telefone-ajuda`} className="text-xs text-muted-foreground">
                      O telefone não muda por aqui.
                    </p>
                  </div>

                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-email`}>E-mail</Label>
                    <Input
                      id={`${id}-email`}
                      type="email"
                      inputMode="email"
                      autoComplete="off"
                      autoCapitalize="none"
                      value={form.email}
                      maxLength={LIMITE_DO_EMAIL}
                      readOnly={dados.temConta}
                      className={dados.temConta ? "bg-muted" : undefined}
                      aria-invalid={erros.email ? true : undefined}
                      aria-describedby={
                        erros.email
                          ? `${id}-email-erro`
                          : dados.temConta
                            ? `${id}-email-ajuda`
                            : undefined
                      }
                      onChange={(e) => mudar("email", e.target.value)}
                    />
                    {dados.temConta && (
                      <p id={`${id}-email-ajuda`} className="text-xs text-muted-foreground">
                        {doRamo(
                          "Este cliente tem conta no Brizu. O e-mail é o da conta e só ele troca.",
                        )}
                      </p>
                    )}
                    {erros.email && (
                      <p id={`${id}-email-erro`} role="alert" className="text-sm text-destructive">
                        {erros.email}
                      </p>
                    )}
                  </div>

                  <fieldset
                    className="grid gap-1.5"
                    aria-describedby={erros.aniversario ? `${id}-aniversario-erro` : undefined}
                  >
                    <legend className="text-sm font-medium leading-none mb-1.5">Aniversário</legend>
                    <div className="grid grid-cols-[4.5rem_1fr_6.5rem] gap-2">
                      <div className="grid gap-1">
                        <Label htmlFor={`${id}-dia`} className="text-xs text-muted-foreground">
                          Dia
                        </Label>
                        <Input
                          id={`${id}-dia`}
                          inputMode="numeric"
                          maxLength={2}
                          autoComplete="off"
                          value={form.dia}
                          aria-invalid={erros.aniversario ? true : undefined}
                          onChange={(e) => mudar("dia", e.target.value.replace(/\D/g, ""))}
                        />
                      </div>
                      <div className="grid gap-1">
                        <Label htmlFor={`${id}-mes`} className="text-xs text-muted-foreground">
                          Mês
                        </Label>
                        <select
                          id={`${id}-mes`}
                          value={form.mes}
                          aria-invalid={erros.aniversario ? true : undefined}
                          onChange={(e) => mudar("mes", e.target.value)}
                          className="h-9 any-pointer-coarse:h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          <option value="">Escolha</option>
                          {MESES.map((nome, i) => (
                            <option key={nome} value={String(i + 1)}>
                              {nome}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid gap-1">
                        <Label htmlFor={`${id}-ano`} className="text-xs text-muted-foreground">
                          Ano (opcional)
                        </Label>
                        <Input
                          id={`${id}-ano`}
                          inputMode="numeric"
                          maxLength={4}
                          autoComplete="off"
                          value={form.ano}
                          aria-invalid={erros.aniversario ? true : undefined}
                          onChange={(e) => mudar("ano", e.target.value.replace(/\D/g, ""))}
                        />
                      </div>
                    </div>
                    {erros.aniversario && (
                      <p
                        id={`${id}-aniversario-erro`}
                        role="alert"
                        className="text-sm text-destructive"
                      >
                        {erros.aniversario}
                      </p>
                    )}
                  </fieldset>

                  {emSuporte() ? (
                    <p className="text-sm text-muted-foreground">{OBSERVACAO_OCULTA}.</p>
                  ) : (
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${id}-observacoes`}>Observações</Label>
                      <Textarea
                        id={`${id}-observacoes`}
                        rows={4}
                        value={form.observacoes}
                        maxLength={LIMITE_DAS_OBSERVACOES}
                        placeholder="Preferências e combinados: o que a equipe precisa saber antes de atender."
                        aria-describedby={`${id}-observacoes-ajuda`}
                        onChange={(e) => mudar("observacoes", e.target.value)}
                      />
                      <p id={`${id}-observacoes-ajuda`} className="text-xs text-muted-foreground">
                        {doRamo(
                          "Não anote alergia nem condição de saúde aqui. Escreva com respeito: o cliente pode pedir acesso aos dados dele.",
                        )}{" "}
                        <span className="tabular-nums">
                          {form.observacoes.length} de {LIMITE_DAS_OBSERVACOES}
                        </span>
                      </p>
                    </div>
                  )}
                </fieldset>

                {!online && !erroAoSalvar && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {AVISO_FICHA_SEM_INTERNET}
                  </p>
                )}
                {erroAoSalvar && (
                  <p role="alert" className="text-sm text-destructive">
                    {erroAoSalvar}
                  </p>
                )}

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={salvando}
                    onClick={() => fechar(false)}
                  >
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={!pronta || salvando}>
                    {salvando && (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />
                    )}
                    Salvar
                  </Button>
                </DialogFooter>
              </form>
              <ConfirmacaoDoTitular fichaId={dados.id} fuso={fuso} />
              <ConfirmacaoPeloCodigo fichaId={dados.id} />
              <ConfirmacaoDoNumero fichaId={dados.id} />
              <FaltasEHorariosDoNumero key={dados.id} fichaId={dados.id} fuso={fuso} />
              <BloqueioDoNumero fichaId={dados.id} fuso={fuso} />
              {gerencia && <PedidoNoBalcao key={dados.id} fichaId={dados.id} />}
            </TabsContent>

            {temSaude && (
              // continua montada ao trocar de aba: o que se digitou não some
              <TabsContent value="saude" forceMount className="data-[state=inactive]:hidden">
                {saudeAberta === fichaId && (
                  <FichaDeSaude
                    key={dados.id}
                    clientId={dados.id}
                    ramos={ramos ?? []}
                    fuso={fuso}
                    onPendente={marcarPendente}
                  />
                )}
              </TabsContent>
            )}

            <TabsContent value="historico">
              {historico.isPending ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {online ? "Carregando o histórico…" : AVISO_FICHA_ESPERA_INTERNET}
                </p>
              ) : historico.isError && atendimentos.length === 0 ? (
                <div role="alert" className="space-y-3 text-sm">
                  <p className="text-destructive">Não deu para carregar o histórico.</p>
                  <Button type="button" variant="outline" onClick={() => void historico.refetch()}>
                    Tentar de novo
                  </Button>
                </div>
              ) : atendimentos.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum atendimento ainda.</p>
              ) : (
                <>
                  <ul className="divide-y divide-border text-sm">
                    {atendimentos.map((a) => (
                      <li key={a.id} className="py-2">
                        <div className="flex items-start justify-between gap-3">
                          <span className="font-medium">{a.servico ?? "Atendimento"}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {getStatusDef(toUiStatus(a.status, a.checked_in_at)).label}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {quando(a.starts_at, fuso)}
                          {a.profissional ? `, com ${a.profissional}` : ""}
                        </div>
                      </li>
                    ))}
                  </ul>
                  {historico.isFetchNextPageError && (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      Não deu para carregar o histórico.
                    </p>
                  )}
                  {historico.hasNextPage && (
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-3 w-full"
                      disabled={historico.isFetchingNextPage}
                      onClick={() => void historico.fetchNextPage()}
                    >
                      {historico.isFetchingNextPage ? "Carregando o histórico…" : "Ver mais"}
                    </Button>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
        )}
        <ConfirmarAcao
          aberto={perguntarSaida}
          onFechar={() => setPerguntarSaida(false)}
          titulo="Sair sem salvar a ficha de saúde?"
          descricao="O que você escreveu na aba Saúde será perdido."
          rotuloConfirmar="Sair sem salvar"
          rotuloCancelar="Continuar editando"
          onConfirmar={() => fechar(false, true)}
        />
      </DialogContent>
    </Dialog>
  );
}
