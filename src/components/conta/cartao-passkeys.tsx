/**
 * Minhas passkeys (R111): ver as passkeys da conta, remover qualquer uma (com
 * confirmação) e cadastrar a deste aparelho. Regras no servidor:
 * src/lib/conta/passkeys.functions.ts (só as da própria conta, login recente para
 * cadastrar, limites). Remover a última é permitido, com aviso de como entrar
 * depois (decisão do G0-R111).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePasskey, usePasskeySupport } from "@/hooks/use-passkey";
import {
  deleteMyPasskey,
  listMyPasskeys,
  pedirCodigoDaPasskey,
  type MinhaPasskey,
} from "@/lib/conta/passkeys.functions";
import {
  avisoDeRemocao,
  dataCurta,
  mascararEmail,
  mensagemDoErroDoNavegador,
  nomeSugeridoDoAparelho,
} from "@/lib/conta/passkeys-tela";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type Estado =
  | { fase: "carregando" }
  | { fase: "erro"; mensagem: string }
  | { fase: "pronto"; passkeys: MinhaPasskey[] };

export function CartaoPasskeys() {
  const listar = useServerFn(listMyPasskeys);
  const remover = useServerFn(deleteMyPasskey);
  const pedirCodigo = useServerFn(pedirCodigoDaPasskey);
  const { register } = usePasskey();
  const { supported } = usePasskeySupport();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const tituloId = useId();

  const [estado, setEstado] = useState<Estado>({ fase: "carregando" });
  const [aRemover, setARemover] = useState<MinhaPasskey | null>(null);
  const [removendo, setRemovendo] = useState(false);
  const [cadastroAberto, setCadastroAberto] = useState(false);
  const [nome, setNome] = useState("");
  const [cadastrando, setCadastrando] = useState(false);
  const [erroCadastro, setErroCadastro] = useState<string | null>(null);
  const [reautenticar, setReautenticar] = useState(false);
  const [reautenticarRemocao, setReautenticarRemocao] = useState(false);
  const [etapa, setEtapa] = useState<"nome" | "codigo">("nome");
  const [codigo, setCodigo] = useState("");
  const campoCodigo = useRef<HTMLInputElement>(null);

  // ao chegar no passo do código, o foco vai para o campo (teclado e leitor de tela)
  useEffect(() => {
    if (etapa === "codigo" && cadastroAberto) campoCodigo.current?.focus();
  }, [etapa, cadastroAberto]);

  const carregar = useCallback(async () => {
    setEstado({ fase: "carregando" });
    try {
      setEstado({ fase: "pronto", passkeys: await listar() });
    } catch (e) {
      setEstado({
        fase: "erro",
        mensagem: mensagemDeErroParaTela(e, "Não conseguimos carregar suas passkeys."),
      });
    }
  }, [listar]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const passkeys = estado.fase === "pronto" ? estado.passkeys : [];
  const email = user?.email ?? null;

  async function confirmarRemocao() {
    if (!aRemover) return;
    setRemovendo(true);
    try {
      const r = await remover({ data: { id: aRemover.id } });
      if (r.resultado === "reautenticar") {
        setReautenticarRemocao(true);
        return;
      }
      if (r.resultado === "erro") {
        toast.error(r.mensagem);
        return;
      }
      toast.success(
        r.resultado === "removida" ? "Passkey removida." : "Essa passkey já tinha sido removida.",
      );
      setARemover(null);
      await carregar();
    } catch {
      toast.error("Não conseguimos remover agora. Tente de novo.");
    } finally {
      setRemovendo(false);
    }
  }

  function abrirCadastro() {
    setNome(nomeSugeridoDoAparelho(typeof navigator === "undefined" ? "" : navigator.userAgent));
    setCodigo("");
    setEtapa("nome");
    setErroCadastro(null);
    setReautenticar(false);
    setCadastroAberto(true);
  }

  /** 1º passo: o servidor pede ao GoTrue o código no e-mail da conta. */
  async function enviarCodigo(e?: React.FormEvent) {
    e?.preventDefault();
    if (!nome.trim()) {
      setErroCadastro("Dê um nome para reconhecer este aparelho na lista.");
      return;
    }
    setCadastrando(true);
    setErroCadastro(null);
    try {
      const r = await pedirCodigo();
      if (r.resultado === "reautenticar") {
        setReautenticar(true);
        return;
      }
      if (r.resultado !== "enviado") {
        setErroCadastro(r.mensagem);
        return;
      }
      setCodigo("");
      setEtapa("codigo");
    } catch {
      setErroCadastro("Não conseguimos enviar o código agora. Tente de novo.");
    } finally {
      setCadastrando(false);
    }
  }

  /** 2º passo: o código e a cerimônia do aparelho. */
  async function cadastrar(e: React.FormEvent) {
    e.preventDefault();
    const digitado = codigo.replace(/\s/g, "");
    if (!/^\d{6,10}$/.test(digitado)) {
      setErroCadastro("Digite o código de números que chegou no seu e-mail.");
      return;
    }
    setCadastrando(true);
    setErroCadastro(null);
    try {
      const r = await register(nome.trim(), digitado);
      if (r.resultado === "reautenticar") {
        setReautenticar(true);
        return;
      }
      if (r.resultado === "erro" || r.resultado === "codigo_invalido") {
        setErroCadastro(r.mensagem);
        return;
      }
      toast.success("Passkey cadastrada neste aparelho.");
      setCadastroAberto(false);
      await carregar();
    } catch (err) {
      // o código já foi gasto na conferência: para tentar de novo, é preciso outro
      setCodigo("");
      setErroCadastro(mensagemDoErroDoNavegador(err));
    } finally {
      setCadastrando(false);
    }
  }

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" });
    void navigate({ to: "/login", search: { redirect: pathname } });
  }

  return (
    <Card className="space-y-4 p-5" aria-labelledby={tituloId}>
      <div className="flex items-start gap-3">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <h2 id={tituloId} className="font-semibold">
            Passkeys
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Entre com a biometria ou o bloqueio de tela do aparelho, sem senha. Perdeu um aparelho?
            Remova a passkey dele aqui.
          </p>
        </div>
      </div>

      {estado.fase === "carregando" && (
        <p
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Carregando suas passkeys…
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

      {estado.fase === "pronto" && passkeys.length === 0 && (
        <p className="text-sm text-muted-foreground">Você ainda não tem nenhuma passkey.</p>
      )}

      {estado.fase === "pronto" && passkeys.length > 0 && (
        <ul className="divide-y rounded-md border" aria-label="Suas passkeys">
          {passkeys.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-medium">{p.nome ?? "Aparelho sem nome"}</p>
                <p className="text-xs text-muted-foreground">
                  Criada em {dataCurta(p.criadaEm)}
                  {" · "}
                  {p.ultimoUsoEm ? `Último uso em ${dataCurta(p.ultimoUsoEm)}` : "Nunca usada"}
                </p>
              </div>
              <Button
                variant="outline"
                className="min-h-11 text-destructive"
                onClick={() => setARemover(p)}
                aria-label={`Remover a passkey ${p.nome ?? "sem nome"}`}
              >
                <Trash2 className="mr-2 h-4 w-4" aria-hidden />
                Remover
              </Button>
            </li>
          ))}
        </ul>
      )}

      {estado.fase === "pronto" &&
        (!email ? (
          <p className="text-xs text-muted-foreground">
            Para cadastrar uma passkey, sua conta precisa de um e-mail.
          </p>
        ) : supported ? (
          <Button variant="secondary" className="min-h-11" onClick={abrirCadastro}>
            <Plus className="mr-2 h-4 w-4" aria-hidden />
            Adicionar passkey neste aparelho
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Este navegador não permite cadastrar passkey. Você ainda pode ver e remover as suas.
          </p>
        ))}

      <AlertDialog
        open={aRemover !== null}
        onOpenChange={(aberto) => {
          if (!aberto && !removendo) {
            setARemover(null);
            setReautenticarRemocao(false);
          }
        }}
      >
        <AlertDialogContent>
          {reautenticarRemocao ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Confirme que é você</AlertDialogTitle>
                <AlertDialogDescription>
                  Por segurança, remover uma passkey pede um login recente. Entre de novo e repita a
                  remoção.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="min-h-11">Cancelar</AlertDialogCancel>
                <AlertDialogAction
                  className="min-h-11"
                  onClick={(e) => {
                    e.preventDefault();
                    void entrarDeNovo();
                  }}
                >
                  Entrar de novo
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Remover a passkey {aRemover?.nome ?? "sem nome"}?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {avisoDeRemocao(passkeys.length === 1, email)}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={removendo} className="min-h-11">
                  Cancelar
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={removendo}
                  className="min-h-11 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  onClick={(e) => {
                    e.preventDefault();
                    void confirmarRemocao();
                  }}
                >
                  {removendo && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                  Remover
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={cadastroAberto}
        onOpenChange={(aberto) => {
          if (!cadastrando) setCadastroAberto(aberto);
        }}
      >
        <DialogContent>
          {reautenticar ? (
            <>
              <DialogHeader>
                <DialogTitle>Confirme que é você</DialogTitle>
                <DialogDescription>
                  Por segurança, cadastrar uma passkey pede um login recente. Entre de novo e repita
                  o cadastro.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button className="min-h-11" onClick={() => void entrarDeNovo()}>
                  Entrar de novo
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form
              onSubmit={(e) => void (etapa === "nome" ? enviarCodigo(e) : cadastrar(e))}
              noValidate
            >
              <DialogHeader>
                <DialogTitle>Adicionar passkey neste aparelho</DialogTitle>
                <DialogDescription>
                  {etapa === "nome"
                    ? "Dê um nome para reconhecer este aparelho na lista. Por segurança, vamos mandar um código para o seu e-mail."
                    : `Enviamos um código para ${email ? mascararEmail(email) : "o seu e-mail"}. Digite-o abaixo; depois, o aparelho pede a biometria ou o bloqueio de tela.`}
                </DialogDescription>
              </DialogHeader>
              <div className="my-4 grid gap-1.5">
                {etapa === "nome" ? (
                  <>
                    <Label htmlFor="passkey-nome">Nome do aparelho</Label>
                    <Input
                      id="passkey-nome"
                      value={nome}
                      maxLength={60}
                      autoComplete="off"
                      onChange={(e) => setNome(e.target.value)}
                      aria-invalid={erroCadastro ? true : undefined}
                      aria-describedby={erroCadastro ? "passkey-erro" : undefined}
                    />
                  </>
                ) : (
                  <>
                    <Label htmlFor="passkey-codigo">Código do e-mail</Label>
                    <Input
                      id="passkey-codigo"
                      ref={campoCodigo}
                      value={codigo}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={10}
                      onChange={(e) => setCodigo(e.target.value)}
                      aria-invalid={erroCadastro ? true : undefined}
                      aria-describedby={erroCadastro ? "passkey-erro" : undefined}
                    />
                  </>
                )}
                {erroCadastro && (
                  <p id="passkey-erro" role="alert" className="text-sm text-destructive">
                    {erroCadastro}
                  </p>
                )}
              </div>
              <DialogFooter className="gap-2">
                {etapa === "codigo" && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11"
                    disabled={cadastrando}
                    onClick={() => void enviarCodigo()}
                  >
                    Reenviar código
                  </Button>
                )}
                <Button type="submit" className="min-h-11" disabled={cadastrando}>
                  {cadastrando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                  {etapa === "nome" ? "Enviar código" : "Cadastrar passkey"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
