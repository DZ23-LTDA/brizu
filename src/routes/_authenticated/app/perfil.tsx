import { MinhasConfirmacoes } from "@/components/app/minhas-confirmacoes";
import { CartaoAvisosEOfertas } from "@/components/conta/cartao-avisos-e-ofertas";
import { CartaoInstalarApp } from "@/components/pwa/convite-instalar";
import { CartaoAvisosNoCelular } from "@/components/conta/cartao-avisos-no-celular";
import { CartaoBaixarMeusDados } from "@/components/conta/cartao-baixar-meus-dados";
import { CartaoDadosNasLojas } from "@/components/conta/cartao-dados-nas-lojas";
import { CartaoDoAparelho } from "@/components/conta/cartao-do-aparelho";
import { CartaoEmailDaConta } from "@/components/conta/cartao-email-da-conta";
import { CartaoAcessosDoSuporte } from "@/components/conta/cartao-acessos-do-suporte";
import { CartaoExcluirConta } from "@/components/conta/cartao-excluir-conta";
import { CartaoLembretes } from "@/components/conta/cartao-lembretes";
import { CartaoFaturasAnteriores } from "@/components/conta/cartao-faturas-anteriores";
import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";
import { CartaoSegundoFator } from "@/components/conta/cartao-segundo-fator";
import { TrocarTelefone } from "@/components/conta/trocar-telefone";
import { FotoDePerfil } from "@/components/perfil/foto-de-perfil";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { avisoDepoisDaTroca, avisoDepoisDeVincular } from "@/lib/conta/trocar-telefone";
import { soDigitos } from "@/lib/comum/phone";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { fichasDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";

export const Route = createFileRoute("/_authenticated/app/perfil")({
  component: ProfilePage,
});

type ClientRow = { id: string; name: string; phone: string };

function ProfilePage() {
  const { user } = useAuth();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [clientId, setClientId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [avisoTroca, setAvisoTroca] = useState("");
  const [avisoVinculo, setAvisoVinculo] = useState("");
  const [erroAoCarregar, setErroAoCarregar] = useState(false);
  // há cadastro ligado que a conta ainda não lê (3336): não é o mesmo que não ter cadastro
  const [aConferir, setAConferir] = useState(false);
  // pelo id: o Auth renova a sessão (e troca o objeto do usuário) sem recarregar a página
  const userId = user?.id;

  /*
   * silencioso (depois da troca de telefone): sem o indicador de carregando e
   * sem tocar no nome, que a pessoa pode estar editando.
   */
  const load = useCallback(
    async (silencioso = false): Promise<ClientRow | null> => {
      if (!userId) return null;
      if (!silencioso) setLoading(true);
      // 3661: o próprio contato vem pela função (o GRANT de coluna vale também para a leitura da própria pessoa);
      // a função traz as fichas da conta, mais recentes primeiro — a primeira é a ficha a mostrar.
      const { data: fichas, error } = (await supabase.rpc("brizu_meu_contato")) as unknown as {
        data: Array<{ id: string; name: string; phone: string }> | null;
        error: { message: string } | null;
      };
      const data = fichas?.[0] ?? null;
      if (error) {
        // falha de leitura não é "sem cadastro": nada do que está na tela muda
        setLoading(false);
        if (!silencioso) setErroAoCarregar(true);
        return null;
      }
      setErroAoCarregar(false);
      const c = data as ClientRow | null;
      if (c) {
        setClientId(c.id);
        if (!silencioso) setName(c.name);
        setPhone(c.phone);
      } else {
        // releitura vazia não apaga o que estava na tela: o banco pode ainda não ter reconhecido o aparelho na sessão nova
        if (!silencioso) setClientId(null);
        const { fichas } = await fichasDeClienteDoUsuario(userId);
        setAConferir(fichas.some((f) => !f.aberta));
      }
      setLoading(false);
      return c;
    },
    [userId],
  );

  /*
   * Depois do código certo (F23 passo 2, R111): mostra o número da ficha como
   * ficou e confere TODAS as fichas da conta (uma loja pode ter ficado com o
   * número antigo por conflito, R104). Regras em avisoDepoisDaTroca.
   */
  async function telefoneTrocado(nacional: string) {
    let fichas: { phone: string | null }[] | null = null;
    try {
      // sem a ficha recarregada, o campo ainda mostra o número antigo: não afirma nada
      const ficha = await load(true);
      if (ficha && userId) {
        const { data, error } = (await supabase.rpc("brizu_meu_contato")) as unknown as {
          data: { phone: string | null }[] | null;
          error: { message: string } | null;
        };
        if (!error) fichas = data ?? [];
      }
    } catch {
      fichas = null; // rede caiu: "não conseguimos conferir"
    }
    setAvisoTroca(avisoDepoisDaTroca(fichas, nacional));
  }

  /*
   * Depois do código certo no "Vincular" (R031): o banco provou o número e
   * ligou as fichas dele na mesma transação. Relê a ficha (sem apagar um nome
   * que a pessoa esteja digitando) e conta as fichas da conta com o número.
   */
  async function cadastrosVinculados(nacional: string) {
    let fichas: { phone: string | null }[] | null = null;
    let fechada = false;
    try {
      const ficha = await load(true);
      if (ficha) setName((atual) => atual || ficha.name);
      if (userId) {
        const { data, error } = (await supabase.rpc("brizu_meu_contato")) as unknown as {
          data: { phone: string | null }[] | null;
          error: { message: string } | null;
        };
        if (!error) fichas = data ?? [];
        const minhas = await fichasDeClienteDoUsuario(userId);
        fechada = minhas.fichas.some((f) => !f.aberta);
      }
    } catch {
      fichas = null; // rede caiu: "não conseguimos conferir"
    }
    setAvisoVinculo(avisoDepoisDeVincular(fichas, nacional, fechada));
  }

  // conta sem telefone (entrou pelo e-mail): o caminho para ligar as fichas
  const contaSemTelefone = !!user && soDigitos(user.phone) === "";

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!clientId) return;
    setSaving(true);
    /*
     * Só o nome. O telefone só muda pelo "Trocar telefone", com o código do SMS
     * no número novo: trocar sem confirmar mantinha a conta ligada e mandava as
     * mensagens da loja para quem tivesse aquele número (F23, risco R4).
     */
    const { error } = await supabase.from("clients").update({ name }).eq("id", clientId);
    setSaving(false);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else toast.success("Perfil atualizado");
  }

  if (loading)
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );

  return (
    <div className="space-y-4 max-w-md">
      {/* primeiro título da tela: quem usa leitor de tela sabe onde está */}
      <h1 className="text-2xl font-bold">Perfil</h1>
      {user && (
        <Card className="p-5 space-y-3">
          <h2 className="font-semibold">Foto de perfil (opcional)</h2>
          <FotoDePerfil tipo="cliente" userId={user.id} nome={name || null} />
        </Card>
      )}

      {erroAoCarregar ? (
        <Card className="p-6 space-y-3 text-sm" role="alert">
          <p>Não conseguimos carregar seu cadastro agora.</p>
          <Button variant="outline" className="min-h-11" onClick={() => void load()}>
            Tentar de novo
          </Button>
        </Card>
      ) : clientId ? (
        <Card className="p-6 space-y-4">
          <h2 className="font-semibold">Dados da conta</h2>
          <div className="grid gap-1.5">
            <Label htmlFor="perfil-nome">Nome</Label>
            <Input id="perfil-nome" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="perfil-telefone">Telefone</Label>
            <Input
              id="perfil-telefone"
              value={phone}
              readOnly
              aria-describedby="perfil-telefone-ajuda"
              className="bg-muted text-muted-foreground"
            />
            <p id="perfil-telefone-ajuda" className="text-xs text-muted-foreground">
              Para trocar, confirme o número novo com o código que vamos mandar por SMS.
            </p>
            <TrocarTelefone
              atuais={[phone, user?.phone]}
              onTrocado={telefoneTrocado}
              onAbrir={() => {
                setAvisoTroca("");
                setAvisoVinculo("");
              }}
            />
          </div>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Salvar
          </Button>
        </Card>
      ) : (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          {aConferir
            ? "Seu cadastro aparece aqui depois que o estabelecimento confirmar que é seu."
            : "Nenhum cadastro de cliente vinculado à sua conta ainda."}
        </Card>
      )}

      {/*
       * Uma região de aviso só, sempre na página (o leitor de tela anuncia
       * quando o texto muda): o resultado da troca de telefone ou da
       * vinculação. Fica fora dos cartões porque o da vinculação some quando a
       * conta ganha telefone e o da ficha aparece quando a ficha é ligada.
       */}
      <p id="perfil-aviso" role="status" className="text-sm">
        {avisoTroca || avisoVinculo}
      </p>

      {/*
       * R031: a conta sem telefone liga as fichas das lojas confirmando o
       * número com o código do SMS (a ligação sem código fechou no R4,
       * 20261124002250).
       */}
      {contaSemTelefone && !erroAoCarregar && (
        <Card className="p-6 space-y-3">
          <h2 className="font-semibold">Cadastros nos estabelecimentos</h2>
          <p className="text-sm text-muted-foreground">
            Já foi atendido em algum estabelecimento com o seu telefone? Confirme o número com o
            código que vamos mandar por SMS e os seus cadastros passam a aparecer aqui.
          </p>
          <TrocarTelefone
            modo="vincular"
            atuais={[user?.phone]}
            onTrocado={cadastrosVinculados}
            onAbrir={() => {
              setAvisoVinculo("");
              setAvisoTroca("");
            }}
          />
        </Card>
      )}
      {user && <CartaoDoAparelho userId={user.id} />}
      <CartaoEmailDaConta />
      <CartaoAvisosEOfertas />
      <CartaoLembretes />
      <CartaoInstalarApp />
      <CartaoAvisosNoCelular />
      <CartaoSegundoFator />
      <CartaoPasskeys />
      <MinhasConfirmacoes />
      <CartaoBaixarMeusDados />
      <CartaoDadosNasLojas />
      <CartaoFaturasAnteriores />
      <CartaoAcessosDoSuporte />
      <CartaoExcluirConta />
    </div>
  );
}
