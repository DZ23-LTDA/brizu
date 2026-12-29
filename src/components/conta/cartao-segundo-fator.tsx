/**
 * Segundo fator da conta: ligar pelo aplicativo ou pelo e-mail, trocar, desligar, e os códigos de recuperação.
 * Quem não tem e-mail verdadeiro lê o que falta: não há para onde mandar o código, e o banco recusa (20261124003538).
 */
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { CodigosDeRecuperacao } from "@/components/conta/codigos-de-recuperacao";
import { useExigirSenhaNova } from "@/hooks/use-exigir-senha-nova";
import { LigarLoginExterno } from "@/components/conta/ligar-login-externo";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { AVISO_FATOR_SEM_EMAIL, temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { listMyPasskeys } from "@/lib/conta/passkeys.functions";
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";
import {
  desligarCodigoPorEmail,
  ligarCodigoPorEmail,
  meuSegundoFator,
  pedirCodigoDoSegundoFator,
  type SegundoFator,
} from "@/lib/conta/segundo-fator.functions";

type Estado =
  | { fase: "carregando" }
  | { fase: "erro"; mensagem: string }
  | {
      fase: "pronto";
      fator: SegundoFator;
      recusa: string | null;
      codigosRestantes: number;
      temChave: boolean;
    };

const TENTE = "Não foi possível agora. Tente de novo.";

export function CartaoSegundoFator() {
  const { user } = useAuth();
  if (!user) return null;
  if (temEmailVerdadeiro(user)) return <Cartao />;
  return (
    <Card id="segundo-fator" className="space-y-2 p-5" aria-labelledby="segundo-fator-titulo">
      <h2 id="segundo-fator-titulo" className="font-semibold">
        Segundo fator
      </h2>
      <p className="text-sm text-muted-foreground">{AVISO_FATOR_SEM_EMAIL}</p>
    </Card>
  );
}

function Cartao() {
  const ver = useServerFn(meuSegundoFator);
  const verChaves = useServerFn(listMyPasskeys);
  const pedir = useServerFn(pedirCodigoDoSegundoFator);
  const ligar = useServerFn(ligarCodigoPorEmail);
  const desligarEmail = useServerFn(desligarCodigoPorEmail);
  const exigirSenhaNova = useExigirSenhaNova();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const tituloId = useId();
  const codigoId = useId();

  const [estado, setEstado] = useState<Estado>({ fase: "carregando" });
  const [digitando, setDigitando] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<{ texto: string; entrarDeNovo?: boolean } | null>(null);
  const [desligando, setDesligando] = useState(false);
  const [confirmando, setConfirmando] = useState<SegundoFator | null>(null);

  const carregar = useCallback(async () => {
    try {
      // a lista de chaves só muda uma frase: sem ela, o cartão continua
      const [atual, chaves] = await Promise.all([ver(), verChaves().catch(() => [])]);
      setEstado({ fase: "pronto", ...atual, temChave: chaves.length > 0 });
    } catch (e) {
      setEstado({ fase: "erro", mensagem: mensagemDeErroParaTela(e, TENTE) });
    }
  }, [ver, verChaves]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function fazer(acao: () => Promise<{ mensagem: string; entrarDeNovo?: true } | void>) {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      const recusa = await acao();
      if (recusa) setErro({ texto: recusa.mensagem, entrarDeNovo: recusa.entrarDeNovo });
    } catch (e) {
      setErro({ texto: mensagemDeErroParaTela(e, TENTE) });
    } finally {
      setOcupado(false);
    }
  }

  const mandarCodigo = () =>
    fazer(async () => {
      const r = await pedir();
      if (!r.ok) return r;
      setCodigo("");
      setDigitando(true);
    });

  const ligarPeloEmail = (e: FormEvent) => {
    e.preventDefault();
    void fazer(async () => {
      const r = await ligar({ data: { codigo } });
      if (!r.ok) return r;
      setDigitando(false);
      toast.success("Segundo fator ligado. Agora gere os códigos de recuperação.");
      await carregar();
    });
  };

  const desligar = (fator: SegundoFator) =>
    fazer(async () => {
      if (fator === "email") {
        const r = await desligarEmail();
        if (!r.ok && r.confirmar) {
          setConfirmando(fator);
          return;
        }
        if (!r.ok) return r;
      } else {
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (error) throw error;
        for (const f of data.totp) {
          const { situacao } = await liberarCredencial("desligar_aplicativo", f.id);
          if (situacao === "confirmar") {
            setConfirmando(fator);
            return;
          }
          if (situacao !== "pode") return { mensagem: avisoDaLiberacao(situacao) };
          const saida = await supabase.auth.mfa.unenroll({ factorId: f.id });
          // sessão aberta com chave ou código de recuperação: o Auth só tira o aplicativo de quem digitou o código dele
          if (saida.error?.code === "insufficient_aal") {
            return {
              mensagem: "Para desligar, entre de novo com a senha e o código do aplicativo.",
              entrarDeNovo: true,
            };
          }
          if (saida.error) throw saida.error;
        }
      }
      toast.success("Segundo fator desligado.");
      if (await exigirSenhaNova()) return;
      await carregar();
    });

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    void navigate({ to: "/login", search: { redirect: pathname } });
  }

  return (
    <Card id="segundo-fator" className="space-y-4 p-5" aria-labelledby={tituloId}>
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id={tituloId} className="font-semibold">
            Segundo fator
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Um código além da senha. Quem descobrir a sua senha não entra sem ele.
          </p>
        </div>
      </div>

      {estado.fase === "carregando" && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Carregando…
        </p>
      )}
      {estado.fase === "erro" && (
        <div className="space-y-2" role="alert">
          <p className="text-sm text-destructive">{estado.mensagem}</p>
          <Button variant="outline" className="min-h-11" onClick={() => void carregar()}>
            Tentar de novo
          </Button>
        </div>
      )}

      {estado.fase === "pronto" && estado.fator === "nenhum" && estado.recusa && (
        <p className="text-sm">{estado.recusa}</p>
      )}

      {estado.fase === "pronto" && estado.fator === "nenhum" && !estado.recusa && !digitando && (
        <div className="space-y-3">
          {estado.temChave && (
            <p className="text-sm font-medium">
              A sua senha ainda abre a conta sozinha. Ligue a confirmação em duas etapas.
            </p>
          )}
          <p className="text-sm">
            Está desligado. Recomendamos ligar, principalmente se você administra um estabelecimento
            ou mexe com dinheiro.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild className="min-h-11">
              <Link to="/conta/segundo-fator">Usar aplicativo autenticador</Link>
            </Button>
            <Button
              variant="outline"
              className="min-h-11"
              disabled={ocupado}
              onClick={() => void mandarCodigo()}
            >
              {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Receber código por e-mail
            </Button>
          </div>
        </div>
      )}

      {estado.fase === "pronto" && estado.fator === "nenhum" && !estado.recusa && digitando && (
        <form className="space-y-3" onSubmit={ligarPeloEmail}>
          <p className="text-sm" role="status">
            Mandamos um código para o seu e-mail. Digite-o para ligar.
          </p>
          <div className="grid max-w-xs gap-1.5">
            <Label htmlFor={codigoId}>Código de 6 números</Label>
            <Input
              id={codigoId}
              value={codigo}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={ocupado || codigo.length !== 6}>
              {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Ligar
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="min-h-11"
              disabled={ocupado}
              onClick={() => {
                setErro(null);
                setDigitando(false);
              }}
            >
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {estado.fase === "pronto" && estado.fator !== "nenhum" && (
        <>
          <div className="space-y-3">
            <p className="text-sm">
              {estado.fator === "aplicativo"
                ? "Está ligado: você digita o código do aplicativo autenticador quando entra."
                : "Está ligado: mandamos um código para o seu e-mail quando você entra."}
            </p>
            <div className="flex flex-wrap gap-2">
              {estado.fator === "email" && (
                <Button asChild variant="outline" className="min-h-11">
                  <Link to="/conta/segundo-fator">Trocar pelo aplicativo</Link>
                </Button>
              )}
              <Button
                variant="outline"
                className="min-h-11 text-destructive"
                disabled={ocupado}
                onClick={() => setDesligando(true)}
              >
                Desligar
              </Button>
            </div>
          </div>
          <div className="border-t border-border pt-4">
            <CodigosDeRecuperacao
              restantes={estado.codigosRestantes}
              onMudou={() => void carregar()}
            />
          </div>
          <LigarLoginExterno />
        </>
      )}

      {erro && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-destructive">{erro.texto}</p>
          {erro.entrarDeNovo && (
            <Button variant="outline" className="min-h-11" onClick={() => void entrarDeNovo()}>
              Entrar de novo
            </Button>
          )}
        </div>
      )}

      <ConfirmarSegundoFator
        aberto={confirmando !== null}
        onDesistir={() => setConfirmando(null)}
        onPronto={() => {
          setConfirmando(null);
          if (confirmando) void desligar(confirmando);
        }}
      />
      <AlertDialog open={desligando} onOpenChange={setDesligando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desligar o segundo fator?</AlertDialogTitle>
            <AlertDialogDescription>
              Depois disso, quem tiver a sua senha entra na conta.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Manter ligado</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11 bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (estado.fase === "pronto") void desligar(estado.fator);
              }}
            >
              Desligar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
