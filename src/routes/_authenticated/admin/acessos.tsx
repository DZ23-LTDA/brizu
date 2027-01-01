import { formatDateBR } from "@/lib/comum/format";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import {
  cancelarConvite,
  convitesDaEquipe,
  inviteShopMember,
} from "@/lib/loja/shop-access.functions";
import { AVISO_CONVITE_ANTERIOR_VALE } from "@/lib/loja/acesso-do-profissional";
import { AVISO_ESTABELECIMENTO_SUSPENSO } from "@/lib/loja/loja-somente-leitura";
import { contatosDosMembros } from "@/lib/loja/membros-da-loja.functions";
import {
  apresentarMembro,
  pessoaIdentificavel,
  type MotivoSemLeitura,
  type PessoaDoAcesso,
} from "@/lib/loja/membros-de-acesso";
import { ROLE_LABEL } from "@/hooks/use-contexts";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { HistoricoDaEquipe } from "@/components/admin/historico-da-equipe";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/acessos")({
  component: AcessosPage,
});

type Member = {
  id: string;
  user_id: string;
  role: string;
  created_at: string;
  /** null: o servidor não deixou ler (sem permissão) ou falhou */
  pessoa?: PessoaDoAcesso | null;
  motivoSemLeitura?: MotivoSemLeitura;
};

type Convite = { id: string; email: string; papel: string; expira_em: string };

/** `convites` null: a leitura falhou (a tela diz, em vez de parecer que não há nenhum) */
type Equipe = { membros: Member[]; convites: Convite[] | null };

const EQUIPE_VAZIA: Equipe = { membros: [], convites: [] };

const ROLES = ["owner", "admin", "manager", "reception", "professional"] as const;

function AcessosPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  // membros presos à loja que os carregou: na troca de loja os da anterior
  // somem na hora e uma resposta atrasada não volta
  const {
    dados: { membros: members, convites },
    iniciar,
    emVigor,
  } = useDadosDaLoja<Equipe>(shop?.id ?? null, EQUIPE_VAZIA);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("professional");
  const [busy, setBusy] = useState(false);
  // a pessoa cuja remoção está perguntando (ConfirmarAcao, no lugar do confirm() do navegador)
  const [aRemover, setARemover] = useState<Member | null>(null);
  const [aCancelar, setACancelar] = useState<Convite | null>(null);

  // numa ref: a função da lista não entra nas dependências do carregamento (não recarrega a cada render)
  const fnContatos = useServerFn(contatosDosMembros);
  const lerContatos = useRef(fnContatos);
  lerContatos.current = fnContatos;
  const fnConvites = useServerFn(convitesDaEquipe);
  const lerConvites = useRef(fnConvites);
  lerConvites.current = fnConvites;
  const load = useCallback(async () => {
    if (!shop) {
      setLoading(false);
      return;
    }
    // um load() antigo (de antes da troca) não toca em nada
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setLoading(true);
    const { data: mem, error } = await supabase
      .from("shop_members")
      .select("id, user_id, role, created_at")
      .eq("shop_id", shop.id)
      .order("created_at", { ascending: true });
    if (!carga.vale()) return;
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      carga.gravar(EQUIPE_VAZIA);
      setLoading(false);
      return;
    }
    const rows = (mem ?? []) as Array<Omit<Member, "pessoa" | "motivoSemLeitura">>;
    // nome e contato dos outros membros só o servidor lê (profiles é leitura própria); falhou = sem nome,
    // dito na tela, nunca um nome inventado
    let pessoas: Record<string, PessoaDoAcesso> = {};
    // sem permissão (resposta do servidor) é uma coisa; rede, 5xx, sessão vencida ou pessoa que o servidor não
    // conseguiu ler é outra: a tela não confunde as duas
    let motivo: MotivoSemLeitura = "falhou";
    try {
      const r = await lerContatos.current({ data: { shopId: shop.id } });
      pessoas = r?.pessoas ?? {};
      if (r?.permitido === false) motivo = "sem-permissao";
    } catch {
      pessoas = {};
    }
    let pendentes: Convite[] | null = null;
    try {
      pendentes = await lerConvites.current({ data: { shopId: shop.id } });
    } catch {
      // a tela diz que não leu
    }
    if (!carga.vale()) return;
    carga.gravar({
      membros: rows.map((r) => ({
        ...r,
        pessoa: pessoas[r.user_id] ?? null,
        motivoSemLeitura: motivo,
      })),
      convites: pendentes,
    });
    setLoading(false);
  }, [shop, iniciar, emVigor]);
  useEffect(() => {
    load();
  }, [load]);

  const runInvite = useServerFn(inviteShopMember);
  const runCancelar = useServerFn(cancelarConvite);

  async function invite() {
    if (!shop || !email) return;
    if (role === "owner") {
      toast.error("Não é possível conceder o papel de Proprietário por aqui.");
      return;
    }
    setBusy(true);
    try {
      const r = await runInvite({
        data: {
          shopId: shop.id,
          email: email.trim(),
          role: role as "admin" | "manager" | "reception" | "professional",
        },
      });
      if (r.status === "already_member") {
        toast.info("Esta pessoa já tem acesso à empresa. O papel dela não foi alterado.");
      } else if (r.status === "suspended") {
        toast.error(AVISO_ESTABELECIMENTO_SUSPENSO);
        return;
      } else if (r.status === "previous_kept") {
        // o endereço fica no campo, para tentar de novo
        toast.error(AVISO_CONVITE_ANTERIOR_VALE);
        return;
      } else {
        toast.success("Convite enviado. A pessoa entra na equipe quando aceitar.");
      }
      setEmail("");
      await load();
    } catch (e) {
      toast.error(
        (e as Error).message?.includes("forbidden")
          ? "Apenas o dono do estabelecimento pode conceder acesso."
          : mensagemDeErroParaTela(e, "Não foi possível enviar o convite."),
      );
    } finally {
      setBusy(false);
    }
  }

  /** O texto da pergunta de remover: QUEM e o papel; sem nome lido, diz que não dá para identificar. */
  function perguntaDeRemover(m: Member): { titulo: string; descricao: string } {
    const apresentado = apresentarMembro(m.pessoa, m.motivoSemLeitura);
    const papel = ROLE_LABEL[m.role] ?? m.role;
    return pessoaIdentificavel(m.pessoa)
      ? {
          titulo: `Remover o acesso de ${apresentado.titulo}?`,
          descricao: `${apresentado.titulo} (${papel}) deixa de entrar no painel da empresa.`,
        }
      : {
          titulo: "Remover o acesso desta pessoa?",
          descricao: `Não foi possível identificar esta pessoa (${papel}, adicionada em ${formatDateBR(m.created_at, relogioDaLoja(shop))}). Ela deixa de entrar no painel da empresa.`,
        };
  }

  async function removerMembro(m: Member) {
    if (!shop) return;
    // só na loja em que a pessoa está agora (o id pode ser de uma lista antiga)
    const { data: apagados, error } = await supabase
      .from("shop_members")
      .delete()
      .eq("id", m.id)
      .eq("shop_id", shop.id)
      .select("id");
    if (error) throw error;
    if ((apagados ?? []).length === 0) {
      // o banco só deixa o dono da empresa apagar (ou a pessoa já saiu): zero linhas não é sucesso
      await load();
      throw new ErroComMensagemPronta(
        "Nada foi removido. Só o dono da empresa remove acessos, ou a pessoa já tinha sido removida.",
      );
    }
    toast.success("Acesso removido.");
    await load();
  }

  async function cancelar(c: Convite) {
    if (!shop) return;
    const r = await runCancelar({ data: { shopId: shop.id, conviteId: c.id } });
    await load();
    // aceito enquanto a pergunta estava aberta: a pessoa já é membro, e "cancelado" seria mentira
    if (!r.cancelado) {
      throw new ErroComMensagemPronta(
        "Este convite não está mais pendente. Se a pessoa já aceitou, ela aparece em Membros.",
      );
    }
    toast.success("Convite cancelado.");
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Acessos</h1>
        <p className="text-sm text-muted-foreground">
          Gerencie quem pode entrar no painel da sua empresa.
        </p>
      </div>

      <Card className="p-5">
        <div className="grid gap-3 md:grid-cols-[1fr_180px_auto] md:items-end">
          <div className="grid gap-1.5">
            <Label htmlFor="acesso-email">E-mail da pessoa</Label>
            <Input
              id="acesso-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@exemplo.com"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="acesso-funcao">Função</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger id="acesso-funcao">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.filter((r) => r !== "owner").map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABEL[r] ?? r}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={invite} disabled={busy || !email}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <UserPlus className="h-4 w-4 mr-2" />
            )}
            Convidar
          </Button>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          A pessoa recebe um convite por e-mail e só entra na equipe quando aceitar. Até lá, você vê
          aqui apenas o e-mail que digitou.
        </p>
      </Card>

      {convites === null ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar os convites pendentes."
          onTentar={() => void load()}
          tentando={loading}
        />
      ) : convites.length > 0 ? (
        <Card>
          <h2 className="border-b border-border p-4 font-semibold">Convites pendentes</h2>
          <ul className="divide-y divide-border">
            {convites.map((c) => {
              const prazo = new Date(c.expira_em);
              return (
                <li key={c.id} className="flex items-center gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="break-all text-sm font-medium">{c.email}</div>
                    <div className="text-xs text-muted-foreground">
                      {prazo > new Date()
                        ? `Vale até ${formatDateBR(prazo, relogioDaLoja(shop))}`
                        : "Venceu sem resposta. Para tentar de novo, convide outra vez."}
                    </div>
                  </div>
                  <Badge variant="secondary">{ROLE_LABEL[c.papel] ?? c.papel}</Badge>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Cancelar o convite de ${c.email}`}
                    onClick={() => setACancelar(c)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      <Card>
        <div className="border-b border-border p-4 font-semibold">Membros</div>
        {loading || lendoLoja ? (
          <div className="p-8 text-center text-sm text-muted-foreground">Carregando...</div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Nenhum membro adicional ainda.
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {members.map((m) => {
              const quem = apresentarMembro(m.pessoa, m.motivoSemLeitura);
              return (
                <li key={m.id} className="flex items-center gap-3 p-4">
                  <div
                    aria-hidden="true"
                    className="grid h-9 w-9 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground"
                  >
                    {quem.iniciais}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{quem.titulo}</div>
                    <div className="truncate text-xs text-muted-foreground">{quem.contato}</div>
                    <div className="text-xs text-muted-foreground">
                      Adicionado em {formatDateBR(m.created_at, relogioDaLoja(shop))}
                    </div>
                  </div>
                  <Badge variant="secondary">{ROLE_LABEL[m.role] ?? m.role}</Badge>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remover o acesso de ${quem.titulo}`}
                    onClick={() => setARemover(m)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {shop && !loading && <HistoricoDaEquipe shop={shop} membros={members} />}
      <ConfirmarAcao
        aberto={aRemover !== null}
        onFechar={() => setARemover(null)}
        titulo={aRemover ? perguntaDeRemover(aRemover).titulo : "Remover o acesso?"}
        descricao={aRemover ? perguntaDeRemover(aRemover).descricao : ""}
        rotuloConfirmar="Remover acesso"
        onConfirmar={() => removerMembro(aRemover!)}
      />
      <ConfirmarAcao
        aberto={aCancelar !== null}
        onFechar={() => setACancelar(null)}
        titulo={`Cancelar o convite de ${aCancelar?.email ?? ""}?`}
        descricao="O link que a pessoa recebeu deixa de valer."
        rotuloConfirmar="Cancelar convite"
        onConfirmar={() => cancelar(aCancelar!)}
      />
    </div>
  );
}
