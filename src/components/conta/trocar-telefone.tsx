/**
 * "Trocar telefone" em /app/perfil (F23 passo 2, fatia 3: R101, R102, R109).
 *
 * Dois passos curtos: o número novo, depois o código que chega por SMS nesse
 * número. Nada muda antes do código certo (R102): o Auth só troca o telefone
 * da conta no `verifyOtp`, e o banco leva o número novo às fichas na mesma
 * transação (20261124002420). As regras e as frases ficam em
 * `src/lib/conta/trocar-telefone.ts`.
 */
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { AcessosDoSuporte } from "@/components/conta/acessos-do-suporte";
import { supabase } from "@/integrations/supabase/client";
import { soDigitos } from "@/lib/comum/phone";
import { COMO_CONFIRMAR } from "@/lib/conta/pedido-do-numero";
import {
  codigoDigitado,
  telefoneLegivel,
  conferirNumeroNovo,
  ESPERA_PARA_REENVIAR_S,
  MENSAGEM_CODIGO_VAZIO,
  MENSAGEM_NUMERO_JA_NA_CONTA,
  MENSAGEM_SEM_REDE,
  MENSAGEM_VINCULO_SEM_CODIGO,
  mensagemAoConfirmar,
  mensagemAoPedirCodigo,
  podeJaTerSaido,
  segundosParaReenviar,
  semRede,
  TAMANHO_DO_CODIGO,
  type ErroDoAuth,
} from "@/lib/conta/trocar-telefone";
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";
import { esperarAparelhoNaSessaoNova } from "@/lib/conta/reconhecer-aparelho";
import { numeroServeParaTroca } from "@/lib/conta/trocar-telefone.functions";
import { MENSAGEM_SMS_INDISPONIVEL } from "@/lib/sms/mensagens";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/*
 * "vincular" (R031): a conta sem telefone (entrou pelo e-mail) confirma o
 * número que usa nas lojas. O caminho no Auth é o mesmo da troca (o banco
 * prova o número e liga as fichas dele na confirmação); mudam só os textos.
 */
const TEXTOS = {
  trocar: {
    botao: "Trocar telefone",
    titulo: "Trocar telefone",
    descricao:
      "Digite o número novo com DDD. Vamos mandar um código por SMS para ele; o telefone só muda depois do código.",
    rotulo: "Número novo",
  },
  vincular: {
    botao: "Vincular meus cadastros",
    titulo: "Vincular cadastros dos estabelecimentos",
    descricao:
      "Digite o telefone que você usa nos estabelecimentos, com DDD. Vamos mandar um código por SMS para ele; os cadastros com esse número só são ligados à sua conta depois do código.",
    rotulo: "Seu telefone",
  },
  // na página de agendamento: quem quer ser avisado de vaga precisa do número provado
  confirmar: {
    botao: "Confirmar meu telefone",
    titulo: "Confirmar telefone",
    descricao: "Digite o seu telefone com DDD. Vamos mandar um código por SMS para ele.",
    rotulo: "Seu telefone",
  },
} as const;

type Props = {
  /** "trocar" (padrão), "vincular" (conta sem telefone, R031) ou "confirmar" (aviso de vaga). */
  modo?: keyof typeof TEXTOS;
  /** Números que a pessoa já tem (o da ficha e o da conta): o novo precisa ser outro. */
  atuais: ReadonlyArray<string | null | undefined>;
  /** Chamado depois do código certo, com o número novo na forma da ficha (DDD + número). */
  onTrocado: (nacional: string) => void | Promise<void>;
  /** Chamado ao abrir o diálogo (a página tira o aviso da troca anterior). */
  onAbrir?: () => void;
};

type Destino = { nacional: string; paraOAuth: string };

export function TrocarTelefone({ modo = "trocar", atuais, onTrocado, onAbrir }: Props) {
  const textos = TEXTOS[modo];
  const [aberto, setAberto] = useState(false);
  const [etapa, setEtapa] = useState<"numero" | "codigo">("numero");
  const [numero, setNumero] = useState("");
  const [codigo, setCodigo] = useState("");
  const [destino, setDestino] = useState<Destino | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [espera, setEspera] = useState(0);
  // o número que espera o segundo fator para seguir
  const [confirmando, setConfirmando] = useState<Destino | null>(null);
  const campoCodigo = useRef<HTMLInputElement>(null);
  // um pedido por vez ao Auth, mesmo com clique duplo antes de a tela redesenhar
  const emVoo = useRef(false);
  const numeroServe = useServerFn(numeroServeParaTroca);

  // contagem visível até poder pedir outro SMS
  useEffect(() => {
    if (espera <= 0) return;
    const id = setTimeout(() => setEspera((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [espera]);

  useEffect(() => {
    if (aberto && etapa === "codigo") campoCodigo.current?.focus();
  }, [aberto, etapa]);

  function abrirOuFechar(abrir: boolean) {
    if (enviando) return;
    if (abrir) onAbrir?.();
    setAberto(abrir);
    if (!abrir) {
      setEtapa("numero");
      setNumero("");
      setCodigo("");
      setDestino(null);
      setErro(null);
    }
  }

  async function pedirCodigo(alvo: Destino) {
    if (emVoo.current) return;
    if (semRede()) {
      setErro(MENSAGEM_SEM_REDE);
      return;
    }
    emVoo.current = true;
    setEnviando(true);
    setErro(null);
    let usuario: { phone?: string; new_phone?: string } | null = null;
    let error: ErroDoAuth | null = null;
    try {
      // vale para este número, até a confirmação
      const { situacao } = await liberarCredencial("telefone", alvo.paraOAuth);
      if (situacao === "confirmar") {
        setConfirmando(alvo);
        return;
      }
      if (situacao !== "pode") {
        // o telefone da conta leva o de todas as fichas: só aparelho confirmado o troca (20261124003497)
        setErro(
          situacao === "aparelho"
            ? `Este aparelho ainda não foi confirmado. ${COMO_CONFIRMAR}`
            : avisoDaLiberacao(situacao),
        );
        return;
      }
      const numero = await numeroServe({ data: { fone: alvo.paraOAuth } });
      if (numero === "nao_serve") {
        error = { code: "phone_exists" };
      } else if (numero === "muitas_tentativas") {
        error = { code: "over_request_rate_limit" };
      } else {
        const resposta = await supabase.auth.updateUser({ phone: alvo.paraOAuth });
        usuario = resposta.data.user;
        error = resposta.error;
        // a vez deste número foi gasta por outro pedido igual, talvez de outra pessoa: o código dele é o que vale
        if (error && podeJaTerSaido(error)) {
          const { data } = await supabase.auth.getUser();
          if (soDigitos(data.user?.new_phone) === alvo.paraOAuth) {
            setDestino(alvo);
            setCodigo("");
            setEtapa("codigo");
            setEspera(segundosParaReenviar(error));
            return;
          }
        }
      }
    } catch {
      error = { message: "" }; // rede caiu: a frase de indisponível
    } finally {
      emVoo.current = false;
      setEnviando(false);
    }
    if (error) {
      setErro(mensagemAoPedirCodigo(error));
      if (error.status === 429) setEspera(segundosParaReenviar(error));
      return;
    }
    if (soDigitos(usuario?.new_phone) === alvo.paraOAuth) {
      setDestino(alvo);
      setCodigo("");
      setEtapa("codigo");
      setEspera(ESPERA_PARA_REENVIAR_S);
      return;
    }
    // o número já era o da conta (o Auth não manda SMS), ou o Auth está sem confirmação por SMS (só no ambiente local)
    if (soDigitos(usuario?.phone) === alvo.paraOAuth) {
      // sem código o banco não prova o número nem liga ficha: na vinculação,
      // nada de dizer que ligou (o resultado só vem depois do verifyOtp)
      if (modo !== "trocar") {
        setErro(modo === "vincular" ? MENSAGEM_VINCULO_SEM_CODIGO : MENSAGEM_NUMERO_JA_NA_CONTA);
        return;
      }
      await concluir(alvo);
      return;
    }
    setErro(MENSAGEM_SMS_INDISPONIVEL);
  }

  async function enviarNumero() {
    const conferido = conferirNumeroNovo(numero, atuais);
    if (!conferido.ok) {
      setErro(conferido.mensagem);
      return;
    }
    await pedirCodigo({ nacional: conferido.nacional, paraOAuth: conferido.paraOAuth });
  }

  async function confirmar() {
    if (!destino) return;
    const token = codigoDigitado(codigo);
    if (token.length !== TAMANHO_DO_CODIGO) {
      setErro(MENSAGEM_CODIGO_VAZIO);
      campoCodigo.current?.focus();
      return;
    }
    if (emVoo.current) return;
    if (semRede()) {
      setErro(MENSAGEM_SEM_REDE);
      campoCodigo.current?.focus();
      return;
    }
    emVoo.current = true;
    setEnviando(true);
    setErro(null);
    let error: ErroDoAuth | null = null;
    try {
      const resposta = await supabase.auth.verifyOtp({
        phone: destino.paraOAuth,
        token,
        type: "phone_change",
      });
      error = resposta.error;
      // o código certo abre outra sessão: a tela só relê o cadastro depois de o aparelho se apresentar nela
      if (resposta.data.session) {
        await esperarAparelhoNaSessaoNova(supabase, resposta.data.session.access_token);
      }
      // o número ganhou dono entre o SMS e o código: o Auth devolve um erro sem nome, e o banco diz qual é (20261124003513)
      if (error?.status === 500) {
        const numero = await numeroServe({ data: { fone: destino.paraOAuth } });
        if (numero === "nao_serve") error = { code: "phone_exists" };
      }
    } catch {
      error = { message: "" }; // rede caiu: "não conseguimos confirmar agora"
    } finally {
      emVoo.current = false;
      setEnviando(false);
    }
    if (error) {
      setErro(mensagemAoConfirmar(error));
      setCodigo("");
      campoCodigo.current?.focus();
      return;
    }
    await concluir(destino);
  }

  /** O telefone também entra na conta: quem estava dentro em outro aparelho sai. */
  async function sairDosOutrosAparelhos() {
    try {
      const { error } = await supabase.auth.signOut({ scope: "others" });
      if (!error) return;
    } catch {
      /* rede caiu: o mesmo aviso */
    }
    toast.warning("O telefone foi confirmado, mas não conseguimos sair dos outros aparelhos.", {
      id: "sair-dos-outros-aparelhos",
      duration: Infinity,
      action: { label: "Tentar de novo", onClick: () => void sairDosOutrosAparelhos() },
    });
  }

  async function concluir(alvo: Destino) {
    setAberto(false);
    setEtapa("numero");
    setNumero("");
    setCodigo("");
    setDestino(null);
    setErro(null);
    // sem esperar: o telefone já mudou, e uma rede ruim não pode segurar o número novo na tela
    void sairDosOutrosAparelhos();
    await onTrocado(alvo.nacional);
  }

  const idErro = `${modo}-telefone-erro`;
  const idNumero = `${modo}-telefone-numero`;
  const idCodigo = `${modo}-telefone-codigo`;

  return (
    <>
      <ConfirmarSegundoFator
        aberto={confirmando !== null}
        onDesistir={() => setConfirmando(null)}
        onPronto={() => {
          setConfirmando(null);
          if (confirmando) void pedirCodigo(confirmando);
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-fit"
        onClick={() => abrirOuFechar(true)}
      >
        {textos.botao}
      </Button>
      <Dialog open={aberto} onOpenChange={abrirOuFechar}>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (etapa === "numero" ? enviarNumero() : confirmar());
            }}
            noValidate
          >
            <DialogHeader>
              <DialogTitle>{textos.titulo}</DialogTitle>
              <DialogDescription>
                {etapa === "numero" || !destino
                  ? textos.descricao
                  : `Enviamos um código por SMS para ${telefoneLegivel(destino.nacional)}. Digite-o abaixo.`}
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 grid gap-1.5">
              {etapa === "numero" ? (
                <>
                  <Label htmlFor={idNumero}>{textos.rotulo}</Label>
                  <Input
                    id={idNumero}
                    value={numero}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel-national"
                    placeholder="(61) 98765-4321"
                    maxLength={20}
                    onChange={(e) => setNumero(e.target.value)}
                    aria-invalid={erro ? true : undefined}
                    aria-describedby={erro ? idErro : undefined}
                  />
                </>
              ) : (
                <>
                  <Label htmlFor={idCodigo}>Código do SMS</Label>
                  <Input
                    id={idCodigo}
                    ref={campoCodigo}
                    value={codigo}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={10}
                    onChange={(e) => setCodigo(e.target.value)}
                    aria-invalid={erro ? true : undefined}
                    aria-describedby={erro ? idErro : undefined}
                  />
                </>
              )}
              {erro && (
                <p id={idErro} role="alert" className="text-sm text-destructive">
                  {erro}
                </p>
              )}
              {/* com o suporte na conta, o Auth recusa a troca com um erro genérico: aqui está o motivo */}
              {erro === MENSAGEM_SMS_INDISPONIVEL && <AcessosDoSuporte soAberto />}
            </div>
            <DialogFooter className="gap-2">
              {etapa === "codigo" && destino && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11"
                    disabled={enviando}
                    onClick={() => {
                      setEtapa("numero");
                      setErro(null);
                    }}
                  >
                    Usar outro número
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11"
                    disabled={enviando || espera > 0}
                    onClick={() => void pedirCodigo(destino)}
                  >
                    {espera > 0 ? `Reenviar código em ${espera} s` : "Reenviar código"}
                  </Button>
                </>
              )}
              <Button
                type="submit"
                className="min-h-11"
                disabled={enviando || (etapa === "numero" && espera > 0)}
              >
                {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                {etapa === "numero"
                  ? espera > 0
                    ? `Enviar código em ${espera} s`
                    : "Enviar código"
                  : "Confirmar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
