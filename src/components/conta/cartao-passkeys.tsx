/**
 * Chaves de acesso da conta (R111): ver, remover com confirmação e criar. Regras no servidor:
 * src/lib/conta/passkeys.functions.ts (só as da própria conta, entrada recente, limites). A única porta da conta não sai:
 * quem recusa é o banco (20261124003414).
 */
import { useCallback, useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { CadastrarChave } from "@/components/conta/cadastrar-chave";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePasskeySupport } from "@/hooks/use-passkey";
import { deleteMyPasskey, listMyPasskeys, type MinhaPasskey } from "@/lib/conta/passkeys.functions";
import { avisoDeRemocao, dataCurta, tipoDaChave } from "@/lib/conta/passkeys-tela";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type Estado =
  | { fase: "carregando" }
  | { fase: "erro"; mensagem: string }
  | { fase: "pronto"; passkeys: MinhaPasskey[] };

export function CartaoPasskeys() {
  const listar = useServerFn(listMyPasskeys);
  const remover = useServerFn(deleteMyPasskey);
  const { supported } = usePasskeySupport();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const tituloId = useId();

  const [estado, setEstado] = useState<Estado>({ fase: "carregando" });
  const [aRemover, setARemover] = useState<MinhaPasskey | null>(null);
  const [removendo, setRemovendo] = useState(false);
  const [cadastroAberto, setCadastroAberto] = useState(false);
  const [reautenticarRemocao, setReautenticarRemocao] = useState(false);
  const [confirmando, setConfirmando] = useState(false);

  const carregar = useCallback(async () => {
    setEstado({ fase: "carregando" });
    try {
      setEstado({ fase: "pronto", passkeys: await listar() });
    } catch (e) {
      setEstado({
        fase: "erro",
        mensagem: mensagemDeErroParaTela(e, "Não conseguimos carregar suas chaves de acesso."),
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
      if (r.resultado === "confirmar") {
        setConfirmando(true);
        return;
      }
      if (r.resultado === "ultimo_meio") {
        toast.error(
          "Esta chave é o único jeito de entrar na sua conta. Crie uma senha ou outra chave antes de remover.",
          { duration: 12_000 },
        );
        setARemover(null);
        return;
      }
      if (r.resultado === "erro") {
        toast.error(r.mensagem);
        return;
      }
      toast.success(
        r.resultado === "removida"
          ? "Chave de acesso removida."
          : "Essa chave já tinha sido removida.",
      );
      setARemover(null);
      await carregar();
    } catch {
      toast.error("Não conseguimos remover agora. Tente de novo.");
    } finally {
      setRemovendo(false);
    }
  }

  async function entrarDeNovo() {
    await supabase.auth.signOut({ scope: "local" });
    void navigate({ to: "/login", search: { redirect: pathname } });
  }

  return (
    <Card id="chaves-de-acesso" className="space-y-4 p-5" aria-labelledby={tituloId}>
      <div className="flex items-start gap-3">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <h2 id={tituloId} className="font-semibold">
            Chaves de acesso
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Entre com a digital, o rosto ou o PIN do aparelho, sem senha. Crie uma no celular e
            outra no computador: se perder um, entra pelo outro.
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
          Carregando suas chaves…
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
        <p className="text-sm text-muted-foreground">Você ainda não tem nenhuma chave de acesso.</p>
      )}

      {estado.fase === "pronto" && passkeys.length > 0 && (
        <ul className="divide-y rounded-md border" aria-label="Suas chaves de acesso">
          {passkeys.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-medium">{p.nome ?? "Aparelho sem nome"}</p>
                <p className="text-xs text-muted-foreground">
                  {tipoDaChave(p.transportes)}. Criada em {dataCurta(p.criadaEm)}.{" "}
                  {p.ultimoUsoEm ? `Último uso em ${dataCurta(p.ultimoUsoEm)}.` : "Nunca usada."}
                </p>
              </div>
              <Button
                variant="outline"
                className="min-h-11 text-destructive"
                onClick={() => setARemover(p)}
                aria-label={`Remover a chave de acesso ${p.nome ?? "sem nome"}`}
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
            Para criar uma chave de acesso, sua conta precisa de um e-mail.
          </p>
        ) : supported ? (
          <Button variant="secondary" className="min-h-11" onClick={() => setCadastroAberto(true)}>
            <Plus className="mr-2 h-4 w-4" aria-hidden />
            Adicionar nova chave de acesso
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Este navegador não cria chaves de acesso. Você ainda pode ver e remover as suas.
          </p>
        ))}

      {estado.fase === "pronto" && supported && (
        <p className="text-sm text-muted-foreground">
          Não crie chave em computador compartilhado, como o da recepção: quem desbloqueia o
          computador entra na sua conta.
        </p>
      )}

      <AlertDialog
        open={aRemover !== null && !confirmando}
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
                  Por segurança, remover uma chave de acesso pede uma entrada recente. Entre de novo
                  e repita a remoção.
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
                  Remover a chave de acesso {aRemover?.nome ?? "sem nome"}?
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

      <ConfirmarSegundoFator
        aberto={confirmando}
        onDesistir={() => {
          setConfirmando(false);
          setARemover(null);
        }}
        onPronto={() => {
          setConfirmando(false);
          void confirmarRemocao();
        }}
      />

      <CadastrarChave
        aberto={cadastroAberto}
        onAberto={setCadastroAberto}
        email={email}
        onCadastrada={() => void carregar()}
      />
    </Card>
  );
}
