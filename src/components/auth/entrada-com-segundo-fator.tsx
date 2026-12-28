/**
 * A segunda etapa da entrada: código do aplicativo, código do e-mail, chave de acesso ou código de recuperação.
 * Usar um código de recuperação não desliga nada; a pergunta "Perdeu o aparelho?" é que oferece desligar.
 * Com onDesistir, a pessoa já entrou e confirma de novo antes de uma mudança: abre num diálogo, na mesma sessão. Sem chave de acesso
 * ali, porque ela abre outra sessão, que pode ser de outra conta.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Moldura, MolduraNoDialogo } from "@/components/auth/moldura";
import { SaidaSemAplicativo } from "@/components/auth/saida-sem-aplicativo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePasskey, usePasskeySupport } from "@/hooks/use-passkey";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { mascararEmail } from "@/lib/conta/passkeys-tela";
import {
  desligarFatorPerdido,
  entrarComCodigoDeRecuperacao,
  entrarComCodigoDoEmail,
  meuSegundoFator,
  pedirCodigoDoSegundoFator,
  situacaoDaEntrada,
} from "@/lib/conta/segundo-fator.functions";

type Fase =
  | { nome: "carregando" }
  | { nome: "erro"; mensagem: string }
  | { nome: "aplicativo" }
  | { nome: "email"; email: string }
  | { nome: "recuperacao"; antes: "aplicativo" | "email"; email: string }
  | { nome: "sem-nada" }
  | { nome: "perdeu"; restantes: number };

const TENTE = "Não foi possível agora. Tente de novo.";

export function EntradaComSegundoFator({
  onPronto,
  onDesistir,
}: {
  onPronto: () => void;
  onDesistir?: () => void;
}) {
  const confirmando = Boolean(onDesistir);
  const Caixa = confirmando ? MolduraNoDialogo : Moldura;
  const verSituacao = useServerFn(situacaoDaEntrada);
  const verMeuFator = useServerFn(meuSegundoFator);
  const pedirCodigo = useServerFn(pedirCodigoDoSegundoFator);
  const entrarPeloEmail = useServerFn(entrarComCodigoDoEmail);
  const recuperar = useServerFn(entrarComCodigoDeRecuperacao);
  const desligar = useServerFn(desligarFatorPerdido);
  const { signIn } = usePasskey();
  const { supported } = usePasskeySupport();

  const [fase, setFase] = useState<Fase>({ nome: "carregando" });
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const campo = useRef<HTMLInputElement>(null);
  const pronto = useRef(onPronto);
  pronto.current = onPronto;

  /** Uma ação por vez; toda falha vira frase na tela. */
  const fazer = useCallback(async (acao: () => Promise<string | void>) => {
    setOcupado(true);
    setErro(null);
    try {
      const recusa = await acao();
      if (recusa) setErro(recusa);
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, TENTE));
    } finally {
      setOcupado(false);
    }
  }, []);

  const enviarCodigo = useCallback(
    () =>
      fazer(async () => {
        const r = await pedirCodigo();
        return r.ok ? undefined : r.mensagem;
      }),
    [fazer, pedirCodigo],
  );

  const carregar = useCallback(async () => {
    setFase({ nome: "carregando" });
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) return pronto.current();
      const s = await verSituacao();
      if (!s.falta && !confirmando) return pronto.current();
      const fator = s.falta ? s.fator : (await verMeuFator()).fator;
      if (fator === "nenhum") return pronto.current();
      if (fator === "email") {
        const email = s.falta ? s.email : mascararEmail(data.session.user?.email ?? "");
        setFase({ nome: "email", email });
        await enviarCodigo();
      } else {
        setFase({ nome: "aplicativo" });
      }
    } catch (e) {
      setFase({ nome: "erro", mensagem: mensagemDeErroParaTela(e, TENTE) });
    }
  }, [verSituacao, verMeuFator, enviarCodigo, confirmando]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // cada etapa começa com o campo pronto para digitar. Antes de aparecer: depois, apagaria o que já foi digitado
  useLayoutEffect(() => {
    setCodigo("");
    setErro(null);
    campo.current?.focus();
  }, [fase.nome]);

  async function conferirAplicativo() {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw error;
    const fator = data.totp.find((f) => f.status === "verified");
    if (!fator) return "Não achamos o seu aplicativo. Use um código de recuperação.";
    const r = await supabase.auth.mfa.challengeAndVerify({ factorId: fator.id, code: codigo });
    if (r.error) throw r.error;
    onPronto();
  }

  function confirmar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    void fazer(async () => {
      if (fase.nome === "aplicativo") return conferirAplicativo();
      if (fase.nome === "email") {
        const r = await entrarPeloEmail({ data: { codigo } });
        if (!r.ok) return r.mensagem;
        onPronto();
        return;
      }
      const r = await recuperar({ data: { codigo } });
      if (!r.ok) return r.mensagem;
      if (confirmando) onPronto();
      else setFase({ nome: "perdeu", restantes: r.restantes });
    });
  }

  const usarChave = () =>
    fazer(async () => {
      try {
        await signIn();
      } catch (e) {
        const nome = (e as { name?: unknown })?.name;
        if (nome === "NotAllowedError" || nome === "AbortError") return;
        throw e;
      }
      onPronto();
    });

  async function sair() {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    window.location.replace("/login");
  }

  if (fase.nome === "carregando" && confirmando) {
    return <Caixa titulo="Confirme que é você" texto="Conferindo a sua entrada…" />;
  }

  if (fase.nome === "carregando") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background" role="status">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">Conferindo a sua entrada</span>
      </main>
    );
  }

  if (fase.nome === "erro") {
    return (
      <Caixa titulo="Não foi possível conferir a entrada" texto={fase.mensagem}>
        <div className="flex flex-col gap-2">
          <Button className="min-h-11" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
          <Button
            variant="ghost"
            className="min-h-11"
            onClick={() => (onDesistir ? onDesistir() : void sair())}
          >
            {confirmando ? "Cancelar" : "Sair"}
          </Button>
        </div>
      </Caixa>
    );
  }

  if (fase.nome === "sem-nada") {
    return (
      <SaidaSemAplicativo onEntrou={onPronto} onVoltar={() => setFase({ nome: "aplicativo" })} />
    );
  }

  if (fase.nome === "perdeu") {
    return (
      <Caixa
        titulo="Perdeu o aparelho?"
        texto="Se perdeu, desligue o segundo fator agora. Os outros aparelhos saem da conta, e você cadastra um novo no seu perfil."
      >
        <p className="text-sm">
          {fase.restantes === 0
            ? "Este foi o seu último código de recuperação. Gere outros no seu perfil."
            : fase.restantes === 1
              ? "Você ainda tem 1 código de recuperação."
              : `Você ainda tem ${fase.restantes} códigos de recuperação.`}
        </p>
        <div className="flex flex-col gap-2">
          <Button
            variant="destructive"
            className="min-h-11"
            disabled={ocupado}
            onClick={() =>
              void fazer(async () => {
                const r = await desligar();
                if (!r.ok) return r.mensagem;
                toast.success("Segundo fator desligado. Cadastre um novo no seu perfil.");
                onPronto();
              })
            }
          >
            {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Perdi, desligar o segundo fator
          </Button>
          <Button variant="outline" className="min-h-11" disabled={ocupado} onClick={onPronto}>
            Não perdi, só entrar
          </Button>
        </div>
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
      </Caixa>
    );
  }

  const recuperando = fase.nome === "recuperacao";
  const minimo = recuperando ? 12 : 6;
  return (
    <Caixa
      titulo={recuperando ? "Use um código de recuperação" : "Confirme que é você"}
      texto={
        recuperando
          ? "É um dos dez códigos que você guardou quando ligou o segundo fator. Cada um vale uma vez."
          : fase.nome === "email"
            ? `Mandamos um código de 6 números para ${fase.email}. Ele vale por 10 minutos.`
            : "Abra o aplicativo autenticador e digite o código de 6 números do Brizu."
      }
    >
      <form className="space-y-4" onSubmit={confirmar} noValidate>
        <div className="grid gap-1.5">
          <Label htmlFor="segundo-fator-codigo">
            {recuperando ? "Código de recuperação" : "Código"}
          </Label>
          <Input
            id="segundo-fator-codigo"
            ref={campo}
            value={codigo}
            onChange={(e) =>
              setCodigo(
                recuperando
                  ? e.target.value.toUpperCase()
                  : e.target.value.replace(/\D/g, "").slice(0, 6),
              )
            }
            inputMode={recuperando ? "text" : "numeric"}
            autoComplete={recuperando ? "off" : "one-time-code"}
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={recuperando ? 20 : 6}
            aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? "segundo-fator-erro" : undefined}
          />
          {erro && (
            <p id="segundo-fator-erro" role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
        </div>
        <Button
          type="submit"
          className="min-h-11 w-full"
          disabled={ocupado || codigo.replace(/[^0-9A-Z]/g, "").length < minimo}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {confirmando ? "Confirmar" : "Entrar"}
        </Button>
      </form>
      <div className="flex flex-col gap-1 border-t border-border pt-4">
        {fase.nome === "email" && (
          <Button
            variant="ghost"
            className="min-h-11 justify-start"
            disabled={ocupado}
            onClick={() => void enviarCodigo()}
          >
            Mandar outro código
          </Button>
        )}
        {supported && !recuperando && !confirmando && (
          <Button
            variant="ghost"
            className="min-h-11 justify-start"
            disabled={ocupado}
            onClick={() => void usarChave()}
          >
            <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
            Entrar com chave de acesso
          </Button>
        )}
        <Button
          variant="ghost"
          className="min-h-11 justify-start"
          disabled={ocupado}
          onClick={() => {
            if (fase.nome === "recuperacao") {
              setFase(
                fase.antes === "email"
                  ? { nome: "email", email: fase.email }
                  : { nome: "aplicativo" },
              );
            } else {
              setFase({
                nome: "recuperacao",
                antes: fase.nome,
                email: fase.nome === "email" ? fase.email : "",
              });
            }
          }}
        >
          {recuperando ? "Voltar" : "Usar um código de recuperação"}
        </Button>
        {/* entrar sem o aplicativo é da entrada; quem já está dentro só confirma */}
        {!confirmando &&
          (fase.nome === "aplicativo" || (recuperando && fase.antes === "aplicativo")) && (
            <Button
              variant="ghost"
              className="min-h-11 justify-start"
              disabled={ocupado}
              onClick={() => setFase({ nome: "sem-nada" })}
            >
              Perdi o aplicativo e os códigos
            </Button>
          )}
        <Button
          variant="ghost"
          className="min-h-11 justify-start"
          onClick={() => (onDesistir ? onDesistir() : void sair())}
        >
          {confirmando ? "Cancelar" : "Sair e entrar com outra conta"}
        </Button>
      </div>
    </Caixa>
  );
}
