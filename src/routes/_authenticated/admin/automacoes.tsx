import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  Loader2,
  Zap,
  MessageCircle,
  Calendar,
  Cake,
  Gift,
  UserPlus,
  Mail,
  AlertTriangle,
  Bell,
  Star,
  Sparkles,
  Ban,
  CheckCircle2,
  ArrowRight,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useActiveShop } from "@/hooks/use-active-shop";

export const Route = createFileRoute("/_authenticated/admin/automacoes")({
  head: () => ({
    meta: [{ title: "Automações | Brizu" }, { name: "robots", content: "noindex" }],
  }),
  component: AutomacoesPage,
});

/*
 * POR QUE ESTA PÁGINA NÃO TEM MAIS INTERRUPTORES
 * ----------------------------------------------
 * Até aqui a tela exibia 7 switches gravando na tabela `automations`. Auditoria
 * do repositório (2026-08): NENHUM código de servidor lê `automations` — nem os
 * hooks de cron em src/routes/api/public/hooks/, nem nenhuma função .server.ts.
 * A coluna jsonb `shops.automations` também não é lida por ninguém. Ou seja: os
 * interruptores gravavam uma linha no banco e não mudavam comportamento algum,
 * e o cabeçalho ainda anunciava "N de 7 automações ativas".
 *
 * Um interruptor que não liga nada é pior que a ausência dele: o dono da loja
 * acredita que a recuperação de clientes está rodando e não está. Então a tela
 * passou a mostrar a verdade em três blocos:
 *   1) o que de fato roda hoje (cron real, identificado);
 *   2) o que existe mas é disparo manual (campanhas);
 *   3) o que ainda não tem executor — listado, desabilitado e com o motivo dito
 *      em texto visível, não em comentário.
 *
 * Quando um executor de verdade for escrito para algum item do bloco 3, ele
 * volta a ter controle — aí sim ligado ao que o servidor lê.
 */

type ExecutorItem = {
  key: string;
  title: string;
  desc: string;
  /** O que executa de fato, com nome do job/arquivo — verificável. */
  executor: string;
  icon: typeof Zap;
};

/** Bloco 1 — rotinas que realmente rodam, disparadas por pg_cron. */
const RODANDO_HOJE: ExecutorItem[] = [
  {
    key: "confirmation_reminders",
    title: "Confirmação e lembretes de horário",
    desc: "Confirmação do agendamento e lembretes 24h e ~2h antes, por WhatsApp.",
    executor: "Cron barber-reminders-job (a cada 15 min) → /api/public/hooks/barber-reminders.",
    icon: Bell,
  },
  {
    key: "review_requests",
    title: "Pedido de avaliação",
    desc: "Pede avaliação ao cliente 2h depois do atendimento concluído, uma única vez.",
    executor: "Cron review-requests-job (de hora em hora) → /api/public/hooks/review-requests.",
    icon: Star,
  },
  {
    key: "sofia_suggestions",
    title: "Sugestões diárias da Sofia",
    desc: "Cria sugestões de campanha (clientes dormentes, em risco, agenda vazia). Só sugere: nenhuma mensagem sai sem alguém disparar.",
    executor: "Cron sofia-auto-insights-job (1x/dia) → grava em sofia_actions.",
    icon: Sparkles,
  },
];

/** Bloco 3 — sem executor no servidor. Sem interruptor, com motivo à vista. */
const SEM_EXECUTOR: ExecutorItem[] = [
  {
    key: "recovery",
    title: "Recuperação de clientes",
    desc: "Mensagens WhatsApp para clientes sem retorno há 30/60/90 dias.",
    executor:
      "Não há rotina que envie essas mensagens. O que existe é a sugestão diária da Sofia (acima), que precisa virar campanha manual.",
    icon: AlertTriangle,
  },
  {
    key: "rebooking",
    title: "Auto Rebooking",
    desc: "Convidar o cliente a reagendar com base na frequência média de visitas.",
    executor: "Não há rotina que calcule a frequência e convide o cliente.",
    icon: Calendar,
  },
  {
    key: "birthday",
    title: "Aniversariantes",
    desc: "Envio automático de cupom no dia do aniversário.",
    executor:
      "O banco já sabe quem faz aniversário hoje (view birthday_clients_today), mas nenhuma rotina lê essa view nem envia cupom.",
    icon: Cake,
  },
  {
    key: "loyalty_summary",
    title: "Resumo de Fidelidade",
    desc: "Após cada atendimento, enviar pontos atuais e próximo benefício.",
    executor:
      "Não há rotina pós-atendimento que envie saldo. O saldo só aparece quando alguém consulta a fidelidade do cliente.",
    icon: Gift,
  },
  {
    key: "lead_nurturing",
    title: "Lead Nurturing",
    desc: "Acompanhar leads do marketplace até a conversão.",
    executor: "Não há rotina que acompanhe leads. Nada é enviado automaticamente.",
    icon: UserPlus,
  },
  {
    key: "weekly_report",
    title: "Relatório Semanal",
    desc: "Resumo executivo de faturamento, ocupação e crescimento toda semana.",
    executor: "Não há rotina semanal que gere nem envie esse resumo.",
    icon: Mail,
  },
];

function AutomacoesPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const [loading, setLoading] = useState(true);
  const [healthScore, setHealthScore] = useState<number | null>(null);
  // a leitura do índice falhou (diferente de "a loja ainda não tem índice")
  const [indiceFalhou, setIndiceFalhou] = useState(false);
  // loja de onde veio o índice: na troca, o da anterior não aparece na nova
  const [lojaDoIndice, setLojaDoIndice] = useState<string | null>(null);

  useEffect(() => {
    if (!shop?.id) return;
    let cancelado = false;
    (async () => {
      setLoading(true);
      // A view business_health_score é calculada no banco sobre dados reais da
      // loja. A tabela `automations` não é mais lida aqui: ninguém a executa.
      let indice: number | null = null;
      let falhou = false;
      try {
        const { data: health, error } = (await supabase
          .from("business_health_score")
          .select("health_score")
          .eq("shop_id", shop.id)
          .maybeSingle()) as unknown as {
          data: { health_score: number } | null;
          error: unknown;
        };
        falhou = !!error;
        indice = health?.health_score ?? null;
      } catch {
        // falha de rede/timeout: mostra a tela sem o índice, nunca spinner eterno
        indice = null;
        falhou = true;
      }
      if (cancelado) return;
      setHealthScore(indice);
      setIndiceFalhou(falhou);
      setLojaDoIndice(shop.id);
      setLoading(false);
    })();
    return () => {
      cancelado = true;
    };
  }, [shop?.id]);

  if (loading || !shop || lojaDoIndice !== shop.id) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  // Os envios automáticos dependem do WhatsApp conectado — sem instância
  // conectada o cron roda, tenta enviar e desiste. Dizer isso aqui evita o
  // diagnóstico errado ("a automação está desligada").
  const whatsappConectado = shop?.whatsapp_status === "connected";

  return (
    <div className="space-y-6 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Zap className="h-6 w-6 text-primary" /> Central de Automações
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Esta tela não liga nem desliga automações. Ela mostra o que o sistema executa hoje, o
            que depende de disparo manual e o que ainda não existe.
          </p>
        </div>
        {indiceFalhou && (
          <p role="status" className="text-xs text-muted-foreground max-w-[220px]">
            Não foi possível ler o Business Health agora. Recarregue a página para tentar de novo.
          </p>
        )}
        {healthScore !== null && (
          <Card className="px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="text-xs text-muted-foreground">Business Health</div>
              <div className="text-2xl font-bold">
                {healthScore}
                <span className="text-sm text-muted-foreground">/100</span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-1 max-w-[220px]">
              Índice interno com fórmula fixa do sistema, sobre receita 30d, atendimentos,
              avaliações e clientes ativos 90d.
            </p>
          </Card>
        )}
      </header>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-status-sucesso-fg" />
          <h2 className="font-semibold">Rodando hoje</h2>
          <Badge variant="secondary" className="text-xs">
            sempre ativo
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          São rotinas agendadas no servidor, iguais para toda a plataforma. Não há liga/desliga por
          loja: o executor não lê nenhuma configuração desta tela.
        </p>
        {!whatsappConectado && (
          <Card className="p-3 text-xs border-status-aviso/40 bg-status-aviso/10">
            O WhatsApp desta loja não está conectado. As rotinas abaixo continuam rodando, mas
            nenhuma mensagem sai enquanto a conexão não for feita em{" "}
            <Link to="/admin/whatsapp" className="text-primary underline">
              WhatsApp
            </Link>
            .
          </Card>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          {RODANDO_HOJE.map((item) => {
            const Icon = item.icon;
            return (
              <Card key={item.key} className="p-5">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-md flex items-center justify-center shrink-0 bg-primary/15 text-primary">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold">{item.title}</h3>
                      <Badge variant="default" className="text-xs shrink-0">
                        Ativa
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">{item.desc}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      <span className="font-medium">Executor:</span> {item.executor}
                    </p>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <MessageCircle className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Disponível sob demanda</h2>
        </div>
        <Card className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-xl">
              <h3 className="font-semibold">Campanhas manuais por WhatsApp</h3>
              <p className="text-xs text-muted-foreground mt-1">
                Segmenta a base e dispara a mensagem em lote. O envio começa quando você manda
                começar. Não existe interruptor porque não existe disparo automático.
              </p>
              <p className="text-xs text-muted-foreground mt-2">
                <span className="font-medium">Executor:</span> processamento em lote no servidor
                (campaigns.server.ts) via Evolution API.
              </p>
            </div>
            <Button asChild size="sm">
              <Link to="/admin/mensagens">
                Abrir campanhas <ArrowRight className="h-4 w-4 ml-1" />
              </Link>
            </Button>
          </div>
        </Card>
      </section>

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Ban className="h-4 w-4 text-muted-foreground" />
          <h2 className="font-semibold">Ainda não disponível</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          Estes recursos estão previstos, mas não há nada no servidor que os execute. Por isso não
          têm interruptor: ligar não mudaria nada.
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {SEM_EXECUTOR.map((item) => {
            const Icon = item.icon;
            return (
              <Card key={item.key} className="p-5 opacity-90 border-dashed">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-md flex items-center justify-center shrink-0 bg-muted text-muted-foreground">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-muted-foreground">{item.title}</h3>
                      <Badge variant="outline" className="text-xs shrink-0">
                        Sem executor
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">{item.desc}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      <span className="font-medium">Por que está desabilitado:</span>{" "}
                      {item.executor}
                    </p>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
}
