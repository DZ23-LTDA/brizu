/**
 * TOTP obrigatório no CONTROL PLANE (adm.dz23.com.br).
 *
 * Requisito do §3.2 do Goal: "domínio separado, login próprio, TOTP obrigatório".
 * Não existia nada: `auth.mfa_factors` estava com 0 linhas.
 *
 * POR QUE AQUI E NÃO UM CRIPTO PRÓPRIO
 * O Supabase Auth já implementa TOTP (RFC 6238) de ponta a ponta: enrola o fator,
 * devolve o QR, valida o código, emite `aal2` no JWT e persiste em auth.mfa_factors.
 * Reimplementar isso seria mais código, mais risco e uma tabela a mais para
 * proteger. Aqui só se usa o que já existe.
 *
 * O QUE ESTE COMPONENTE FAZ
 * Envolve o layout do control plane e não deixa nada renderizar enquanto a
 * sessão não estiver em `aal2`:
 *
 *   - ainda não tem fator  -> tela de CADASTRO (QR + segredo para digitar)
 *   - já tem fator          -> tela de VERIFICAÇÃO (código de 6 dígitos)
 *   - já está em aal2       -> libera
 *
 * LIMITE DECLARADO
 * Isto é um gate de CLIENTE. Ele impede o uso da interface, não o acesso direto à
 * API. A trava dura é RLS com `auth.jwt()->>'aal' = 'aal2'` nas políticas do
 * control plane — isso é migration em produção e exige autorização própria
 * (está no backlog como REQ-TOTP-05, não aplicado aqui).
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2, ShieldCheck, AlertTriangle, Copy, Check } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";

type Estado =
  | { fase: "carregando" }
  | { fase: "liberado" }
  /*
   * CONVITE: aal1, sem fator, e o cadastro ainda NÃO começou.
   *
   * Existe porque o enroll deixou de ser automático. Antes, a fase "cadastro"
   * disparava um `useEffect` que criava o fator — ou seja, ABRIR a tela do
   * control plane já gravava um fator `unverified` no banco. Aconteceu duas
   * vezes durante a auditoria, e o Gate 0.5 do ADENDO-CLAUDE-91-100 proíbe:
   * "criação só por ação explícita" e "sem useEffect que cadastre fator ao
   * abrir a tela".
   */
  | { fase: "convite" }
  | { fase: "confirmar" }
  | { fase: "cadastro"; qr: string; segredo: string; factorId: string }
  | { fase: "verificar"; factorId: string }
  | { fase: "erro"; mensagem: string };

/** O segredo da liberação vai no nome, e o banco o tira antes de gravar. Conta sem segundo fator não recebe segredo. */
const cadastrarAplicativo = (segredo?: string) =>
  supabase.auth.mfa.enroll({
    factorType: "totp",
    ...(segredo && { friendlyName: `Aplicativo #${segredo}` }),
  });

export function MfaGate({ children }: { children: React.ReactNode }) {
  const [estado, setEstado] = useState<Estado>({ fase: "carregando" });

  const decidir = useCallback(async () => {
    const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aalError) {
      setEstado({
        fase: "erro",
        mensagem: mensagemDeErroParaTela(aalError, "Não foi possível conferir o segundo fator."),
      });
      return;
    }
    // aal2 já alcançado: não há o que exigir.
    if (aal && aal.currentLevel === "aal2") {
      setEstado({ fase: "liberado" });
      return;
    }
    // A sessão PRECISA de aal2 e existe fator cadastrado -> pedir o código.
    if (aal && aal.nextLevel === "aal2") {
      const { data: fatores } = await supabase.auth.mfa.listFactors();
      /*
       * Só um fator VERIFIED pede código.
       *
       * O fallback `?? fatores?.totp?.[0]` escolhia o primeiro fator mesmo
       * `unverified` — e um fator pendente não tem o `secret` relível por
       * `listFactors`. Mandá-lo para "verificar" trancava o super admin do
       * lado de fora: a tela pedia um código de um fator que nunca foi
       * confirmado e cujo segredo não pode ser recuperado.
       *
       * Sem fator verified, o estado correto é "convite": nada é gravado, e o
       * caminho de recuperação (`iniciarCadastro` -> "already exists" ->
       * unenroll do pendente -> enroll novo) assume a partir dali.
       *
       * Regressão: tests/dom/mfa-gate-fator-pendente.test.tsx
       */
      const totp = (fatores?.totp ?? []).find((f) => f.status === "verified");
      if (totp) {
        setEstado({ fase: "verificar", factorId: totp.id });
        return;
      }
    }
    /*
     * aal1 e nenhum fator: primeiro acesso do super admin.
     *
     * Aqui era `fase: "cadastro"`, e a fase de cadastro disparava o enroll num
     * `useEffect` — ou seja, ABRIR a tela já criava o fator. Agora é um convite:
     * nada é gravado até a pessoa clicar em "Ativar o segundo fator".
     */
    setEstado({ fase: "convite" });
  }, []);

  useEffect(() => {
    void decidir();
  }, [decidir]);

  /*
   * O cadastro NÃO começa sozinho — só por clique.
   *
   * Era um `useEffect` que disparava assim que a fase virava "cadastro", isto é,
   * abrir a tela já criava o fator. Aconteceu duas vezes durante a auditoria, e
   * o Gate 0.5 do ADENDO-CLAUDE-91-100 proíbe: "criação só por ação explícita",
   * "sem useEffect que cadastre fator ao abrir a tela".
   *
   * O retry de "already exists" continua igual: o fator pendente não tem o
   * `secret` relível por `listFactors`, então o caminho é remover o pendente e
   * enrolar de novo.
   */
  const iniciarCadastro = useCallback(async () => {
    setEstado({ fase: "carregando" });
    // quem já usa o código por e-mail prova que é ele antes de trocar pelo aplicativo
    const liberacao = await liberarCredencial("aplicativo");
    if (liberacao.situacao !== "pode") {
      setEstado(
        liberacao.situacao === "confirmar"
          ? { fase: "confirmar" }
          : { fase: "erro", mensagem: avisoDaLiberacao(liberacao.situacao) },
      );
      return;
    }
    const { data, error } = await cadastrarAplicativo(liberacao.segredo);

    if (error) {
      if (/already exists/i.test(error.message ?? "")) {
        const { data: fatores } = await supabase.auth.mfa.listFactors();
        const pendentes = (fatores?.all ?? fatores?.totp ?? []).filter(
          (f) => (f as { status?: string }).status !== "verified",
        );
        for (const f of pendentes) {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
        // a liberação vale uma vez: a segunda tentativa leva a dela
        const outra = await liberarCredencial("aplicativo");
        if (outra.situacao !== "pode") {
          setEstado({ fase: "erro", mensagem: avisoDaLiberacao(outra.situacao) });
          return;
        }
        const { data: novo, error: erroNovo } = await cadastrarAplicativo(outra.segredo);
        if (erroNovo || !novo) {
          setEstado({
            fase: "erro",
            mensagem: mensagemDeErroParaTela(
              erroNovo,
              "Não foi possível reiniciar o cadastro do segundo fator.",
            ),
          });
          return;
        }
        setEstado({
          fase: "cadastro",
          qr: novo.totp.qr_code,
          segredo: novo.totp.secret,
          factorId: novo.id,
        });
        return;
      }
      setEstado({
        fase: "erro",
        mensagem: mensagemDeErroParaTela(error, "Não foi possível iniciar o cadastro."),
      });
      return;
    }

    if (!data) {
      setEstado({ fase: "erro", mensagem: "Não foi possível iniciar o cadastro." });
      return;
    }
    setEstado({
      fase: "cadastro",
      qr: data.totp.qr_code,
      segredo: data.totp.secret,
      factorId: data.id,
    });
  }, []);

  if (estado.fase === "carregando") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (estado.fase === "liberado") return <>{children}</>;

  if (estado.fase === "confirmar") {
    return (
      <ConfirmarSegundoFator
        aberto
        onDesistir={() => setEstado({ fase: "convite" })}
        onPronto={() => void iniciarCadastro()}
      />
    );
  }

  /*
   * CONVITE — nada foi criado ainda.
   *
   * Esta é a única porta para o enroll. Existe porque o cadastro passou a
   * exigir clique (Gate 0.5), e por isso precisa dizer o que vai acontecer
   * ANTES de acontecer: o próximo passo grava um fator no banco.
   */
  if (estado.fase === "convite") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Card className="w-full max-w-md p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-gold-ink" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold">Ligue o segundo fator</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Além da senha, o Brizu pede um código de 6 números do seu aplicativo autenticador
            (Google Authenticator, 1Password, Authy).
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Nada foi cadastrado ainda. Ao continuar, o sistema cria o fator e mostra o QR e a chave
            para você guardar.
          </p>
          <Button className="mt-5 w-full" onClick={() => void iniciarCadastro()}>
            Ativar o segundo fator
          </Button>
        </Card>
      </div>
    );
  }

  if (estado.fase === "erro") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="max-w-md p-8 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-3 text-xl font-bold">Não foi possível verificar o segundo fator</h1>
          <p className="mt-2 text-sm text-muted-foreground">{estado.mensagem}</p>
          <Button className="mt-5 w-full" onClick={() => void decidir()}>
            Tentar novamente
          </Button>
        </Card>
      </div>
    );
  }

  return estado.fase === "cadastro" ? (
    <TelaCadastro estado={estado} onVerificado={() => setEstado({ fase: "liberado" })} />
  ) : (
    <TelaVerificacao
      factorId={estado.factorId}
      onVerificado={() => setEstado({ fase: "liberado" })}
    />
  );
}

function TelaCadastro({
  estado,
  onVerificado,
}: {
  estado: Extract<Estado, { fase: "cadastro" }>;
  onVerificado: () => void;
}) {
  const [codigo, setCodigo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [copiado, setCopiado] = useState(false);

  async function confirmar() {
    if (!estado.factorId) return;
    setEnviando(true);
    try {
      const { data: desafio, error: erroDesafio } = await supabase.auth.mfa.challenge({
        factorId: estado.factorId,
      });
      if (erroDesafio || !desafio) throw new Error(erroDesafio?.message ?? "Falha no desafio.");
      const { error } = await supabase.auth.mfa.verify({
        factorId: estado.factorId,
        challengeId: desafio.id,
        code: codigo.replace(/\D/g, ""),
      });
      // o erro original guarda o código do Supabase Auth (rate limit etc.)
      if (error) throw error;
      onVerificado();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível verificar o código. Tente de novo."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md p-8">
        <ShieldCheck className="h-9 w-9 text-gold-ink" />
        <h1 className="mt-3 text-xl font-bold">Ative o segundo fator</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Escaneie o código com o Google Authenticator, 1Password, Authy ou equivalente e digite os
          6 números que ele mostrar.
        </p>

        {estado.qr ? (
          <img
            src={estado.qr}
            alt="QR code para cadastrar o autenticador"
            width={200}
            height={200}
            className="mx-auto mt-4 rounded-lg bg-white p-2"
          />
        ) : (
          <div className="mt-4 flex h-[200px] items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}

        {estado.segredo && (
          <div className="mt-3">
            <p className="text-xs font-bold text-muted-foreground">
              Não consegue escanear? Digite este código
            </p>
            <div className="mt-1 flex items-center gap-2">
              <code className="flex-1 select-all break-all rounded border border-border bg-surface px-2 py-1 font-mono text-xs">
                {estado.segredo}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(estado.segredo);
                  setCopiado(true);
                }}
                aria-label="Copiar o código do autenticador"
              >
                {copiado ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              </Button>
            </div>
          </div>
        )}

        <div className="mt-5 space-y-2">
          <Label htmlFor="mfa-codigo-cadastro">Código do aplicativo</Label>
          <Input
            id="mfa-codigo-cadastro"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            placeholder="000000"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
          />
        </div>

        <Button
          className="mt-4 w-full"
          onClick={() => void confirmar()}
          disabled={enviando || codigo.replace(/\D/g, "").length !== 6 || !estado.factorId}
        >
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : "Ativar e entrar"}
        </Button>
      </Card>
    </div>
  );
}

function TelaVerificacao({
  factorId,
  onVerificado,
}: {
  factorId: string;
  onVerificado: () => void;
}) {
  const [codigo, setCodigo] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function confirmar() {
    setEnviando(true);
    try {
      const { data: desafio, error: erroDesafio } = await supabase.auth.mfa.challenge({ factorId });
      if (erroDesafio || !desafio) throw new Error(erroDesafio?.message ?? "Falha no desafio.");
      const { error } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: desafio.id,
        code: codigo.replace(/\D/g, ""),
      });
      // o erro original guarda o código do Supabase Auth (rate limit etc.)
      if (error) throw error;
      onVerificado();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível verificar o código. Tente de novo."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md p-8 text-center">
        <ShieldCheck className="mx-auto h-9 w-9 text-gold-ink" aria-hidden="true" />
        <h1 className="mt-3 text-xl font-bold">Código de verificação</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Abra o aplicativo autenticador e digite o código de 6 dígitos do Brizu.
        </p>
        <div className="mt-5 space-y-2 text-left">
          <Label htmlFor="mfa-codigo">Código</Label>
          <Input
            id="mfa-codigo"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            placeholder="000000"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
          />
        </div>
        <Button
          className="mt-4 w-full"
          onClick={() => void confirmar()}
          disabled={enviando || codigo.replace(/\D/g, "").length !== 6}
        >
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verificar"}
        </Button>
      </Card>
    </div>
  );
}
