/**
 * Resgate de conta (migração 20261124003445): os textos, os links e a rotina de um minuto.
 * Dois links, os dois no # do endereço, que o navegador não manda ao servidor nem a outros sites:
 *  - "não fui eu": assinado para uma pessoa e um resgate, sem nada guardado;
 *  - o de criar a senha: sorteado aqui, guardado só como resumo, e enviado só ao e-mail novo.
 */
import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendText } from "@/lib/atendimento/evolution.server";
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { limpo, montarTexto, type TextoDeAviso } from "@/lib/avisos/texto-de-aviso";
import { dataCurta } from "@/lib/clientes/data-curta";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";
import { PUBLIC_APP_URL } from "@/lib/infra/public-url";
import { sendPushToUser } from "@/lib/infra/push.server";
import { diaNaLoja, FUSO_PLATAFORMA, horarioNaLoja } from "@/lib/shop-clock";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const assinatura = (resgate: string, quem: string) =>
  resumoDoCodigo(`cancelar-resgate:${resgate}`, quem);

const caminhoDeCancelar = async (
  resgate: string,
  quem: string,
): Promise<`/auth/cancelar-resgate#${string}`> =>
  `/auth/cancelar-resgate#${resgate}.${quem}.${await assinatura(resgate, quem)}`;

export async function linkDeCancelar(resgate: string, quem: string): Promise<string> {
  return `${PUBLIC_APP_URL}${await caminhoDeCancelar(resgate, quem)}`;
}

/** Quem é, se a assinatura confere. Compara o resumo do resumo: o tempo da resposta não conta quantas letras bateram. */
export async function lerTokenDeCancelar(
  token: string,
): Promise<{ resgate: string; quem: string } | null> {
  const [resgate = "", quem = "", veio = "", ...sobra] = token.split(".");
  if (sobra.length > 0 || !UUID.test(resgate) || !UUID.test(quem)) return null;
  const [a, b] = await Promise.all([
    resumoDoCodigo(veio, "comparar"),
    resumoDoCodigo(await assinatura(resgate, quem), "comparar"),
  ]);
  return a === b ? { resgate, quem } : null;
}

export const resumoDoLink = (token: string) => resumoDoCodigo(token, "link-do-resgate");

function novoLink(): string {
  const sorteio = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(sorteio, (b) => b.toString(16).padStart(2, "0")).join("");
}

const dia = (quando: string) => dataCurta(diaNaLoja(quando, FUSO_PLATAFORMA), FUSO_PLATAFORMA);

const EmEspera = z.object({
  resgate: z.string(),
  para: z.string(),
  papel: z.enum(["email", "socia", "plataforma"]),
  libera_em: z.string(),
  falta_segunda: z.boolean().optional(),
  conta: z.string().nullable(),
});
const Concluido = z.object({
  papel: z.enum(["socia", "plataforma"]),
  trava_ate: z.string(),
  conta: z.string().nullable(),
});

const TRAVAS =
  "Até lá, o estabelecimento não troca a conta de recebimento, não exporta clientes e não muda de dona nem de sócia. Agenda, comandas e caixa seguem normais.";

/** Os avisos que andam pela fila de e-mail. Sem dado de quem pediu. */
export async function montarAvisoDeResgate(
  tipo: string,
  dados: unknown,
): Promise<TextoDeAviso | null> {
  if (tipo === "resgate.em_espera") {
    const lido = EmEspera.safeParse(dados);
    if (!lido.success) return null;
    const { resgate, para, papel, libera_em } = lido.data;
    const conta = limpo(lido.data.conta ?? "") || "uma pessoa sem nome no perfil";
    const quando = dia(libera_em);
    const link = await linkDeCancelar(resgate, para);
    if (papel === "email") {
      return montarTexto(
        "Pediram para recuperar a sua conta",
        [
          `Alguém disse ao Brizu que perdeu o acesso a este e-mail e pediu para colocar outro na sua conta. O pedido foi conferido e termina em ${quando}.`,
          "Se foi você, não precisa fazer nada.",
          "Se não foi você, cancele agora: o pedido para na hora.",
          TRAVAS,
        ],
        link,
        "Não fui eu",
      );
    }
    if (papel === "socia") {
      return montarTexto(
        "Recuperação de conta no seu estabelecimento",
        [
          `A conta de ${conta} está sendo recuperada, com outro e-mail. O pedido foi conferido pelo Brizu e termina em ${quando}.`,
          "Fale com a pessoa. Se ela não pediu, cancele agora: o pedido para na hora.",
          TRAVAS,
        ],
        link,
        "Cancelar o pedido",
      );
    }
    return montarTexto(
      "Um resgate de conta foi aprovado",
      [
        `O resgate da conta de ${conta} foi aprovado na plataforma e termina em ${quando}.`,
        ...(lido.data.falta_segunda
          ? [
              `Outra pessoa da super administração pode confirmar em ${PUBLIC_APP_URL}/platform/resgates. Com a confirmação, a espera fica menor.`,
            ]
          : []),
        "Este e-mail vai a toda a super administração, também a quem aprovou. Se não foi alguém da equipe, cancele e troque a senha da conta da plataforma.",
      ],
      link,
      "Cancelar o resgate",
    );
  }
  if (tipo === "resgate.cancelado") {
    return montarTexto(
      "Um resgate de conta foi cancelado",
      [
        "Quem recebeu o aviso disse que não pediu. Confira o caso antes de aprovar outro: pode ser um golpe, ou alguém que tomou o e-mail antigo.",
      ],
      `${PUBLIC_APP_URL}/platform/resgates`,
      "Abrir os resgates",
    );
  }
  if (tipo === "resgate.concluido") {
    const lido = Concluido.safeParse(dados);
    if (!lido.success) return null;
    const { papel, trava_ate } = lido.data;
    const conta = limpo(lido.data.conta ?? "") || "uma pessoa sem nome no perfil";
    const ate = `${dia(trava_ate)} às ${horarioNaLoja(trava_ate, FUSO_PLATAFORMA)} (horário de Brasília)`;
    return montarTexto(
      "Recuperação de conta concluída",
      [
        `A conta de ${conta} agora usa outro e-mail e outra senha. Os aparelhos e as chaves de antes saíram dela.`,
        `A conta de recebimento e a exportação de clientes seguem travadas até ${ate}.`,
        papel === "socia"
          ? "Se você não reconhece essa mudança, fale com o Brizu antes desse prazo."
          : "Se a sócia ou a dona disser que não reconhece, aja antes desse prazo.",
      ],
      papel === "socia" ? `${PUBLIC_APP_URL}/login` : `${PUBLIC_APP_URL}/platform/resgates`,
      papel === "socia" ? "Abrir o Brizu" : "Abrir os resgates",
    );
  }
  return null;
}

export function montarCodigoDoPedido(codigo: string, link: string) {
  return montarTexto(
    "Seu código do Brizu",
    [
      `Use este código para confirmar que este e-mail é seu: ${codigo}`,
      "O código vale por 15 minutos. Se ele vencer, toque em “Continuar por aqui”: o botão vale por 24 horas e serve uma vez.",
      "Se não foi você, ignore. O pedido só anda com o código ou o botão deste e-mail: não passe nenhum dos dois a ninguém.",
    ],
    link,
    "Continuar por aqui",
  );
}

function montarLinkDeConcluir(token: string) {
  return montarTexto(
    "Crie a senha nova da sua conta",
    [
      "O prazo de espera terminou. Abra o link e crie uma senha: este e-mail passa a ser o da sua conta.",
      "O link vale por 24 horas e serve uma vez. Se vencer, peça outro ao Brizu.",
      "Ninguém do Brizu vê este link nem pede a sua senha.",
    ],
    `${PUBLIC_APP_URL}/auth/concluir-resgate#${token}`,
    "Criar a senha",
  );
}

/** Ao e-mail que saiu da conta. Sem link: não há mais nada a cancelar. */
async function avisarEmailQueSaiu(resgate: string, para: string): Promise<boolean> {
  const r = await sendEmail({
    to: para,
    ...montarTexto(
      "Este e-mail saiu da sua conta do Brizu",
      [
        "A recuperação da conta terminou: ela agora usa outro e-mail e outra senha.",
        "Se não foi você, fale com o Brizu agora. A conta de recebimento e a exportação de clientes ficam travadas por 72 horas.",
      ],
      `${PUBLIC_APP_URL}/contato`,
      "Falar com o Brizu",
    ),
    semResposta: true,
    chaveDeIdempotencia: `resgate-fim/${resgate}`,
    tags: [{ name: "tipo", value: "aviso_de_seguranca" }],
  });
  return r.ok;
}

const Tarefas = z.object({
  mensagens: z.array(
    z.object({
      id: z.string(),
      canal: z.enum(["telefone", "aparelhos", "email_saiu"]),
      resgate: z.string(),
      conta: z.string(),
      telefone: z.string().nullable(),
      email: z.string().nullable(),
      libera_em: z.string(),
    }),
  ),
  links: z.array(z.object({ id: z.string(), para: z.string() })),
});

async function enviarMensagem(m: z.infer<typeof Tarefas>["mensagens"][number]): Promise<boolean> {
  if (m.canal === "email_saiu") return m.email ? avisarEmailQueSaiu(m.resgate, m.email) : false;
  const caminho = await caminhoDeCancelar(m.resgate, m.conta);
  const texto = `Pediram para recuperar a sua conta do Brizu com outro e-mail. O pedido termina em ${dia(m.libera_em)}. Se foi você, não precisa fazer nada. Se não foi, cancele.`;
  if (m.canal === "aparelhos") {
    const r = await sendPushToUser(m.conta, {
      title: "Pediram para recuperar a sua conta",
      body: texto,
      url: caminho,
    });
    return r.sent > 0;
  }
  const instancia = lerAmbiente("OTP_WA_INSTANCE");
  // pela instância de uma loja, a equipe leria o link
  if (!m.telefone || !instancia || pareceInstanciaDeLoja(instancia)) return false;
  await sendText(instancia, m.telefone, `${texto}\n\nNão fui eu: ${PUBLIC_APP_URL}${caminho}`);
  return true;
}

/** Chamada a cada minuto por /api/cron/outbox-process: prazos, avisos por WhatsApp e aparelho, e o link do fim. */
export async function cuidarDosResgates() {
  const { data, error } = await supabaseAdmin.rpc("brizu_tarefas_do_resgate");
  if (error) throw new Error("account_rescue_tasks_failed");
  const { mensagens, links } = Tarefas.parse(data);
  const resumo = { mensagens: 0, links: 0, falhas: 0 };

  for (const m of mensagens) {
    // o que falha volta até o limite de cada canal; depois, a tela da plataforma mostra
    const saiu = await enviarMensagem(m).catch((e: unknown) => {
      logger.error("[resgate] aviso falhou", { canal: m.canal, erro: (e as Error).name });
      return false;
    });
    const { error: erro } = await supabaseAdmin.rpc("brizu_registrar_mensagem_do_resgate", {
      _id: m.id,
      _enviada: saiu,
    });
    if (erro) logger.error("[resgate] registro do aviso falhou", { codigo: erro.code });
    if (saiu) resumo.mensagens++;
    else resumo.falhas++;
  }

  for (const l of links) {
    const token = novoLink();
    const resumoDoToken = await resumoDoLink(token);
    const gravado = await supabaseAdmin.rpc("brizu_gravar_link_do_resgate", {
      _id: l.id,
      _link_hash: resumoDoToken,
    });
    const r =
      gravado.data === true
        ? await sendEmail({
            to: l.para,
            ...montarLinkDeConcluir(token),
            semResposta: true,
            tags: [{ name: "tipo", value: "aviso_de_seguranca" }],
          })
        : null;
    if (r?.ok) {
      const { error: erro } = await supabaseAdmin.rpc("brizu_link_do_resgate_enviado", {
        _id: l.id,
        _link_hash: resumoDoToken,
      });
      if (erro) logger.error("[resgate] registro do link falhou", { codigo: erro.code });
      resumo.links++;
    } else {
      logger.error("[resgate] link não enviado", { status: r?.status, gravou: gravado.data });
      resumo.falhas++;
    }
  }
  return resumo;
}
