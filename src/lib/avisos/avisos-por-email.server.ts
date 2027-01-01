/**
 * Avisos de segurança por e-mail (migração 20261124003433). O banco enfileira na mesma transação do fato; esta rotina
 * envia. A mensagem é montada uma vez e gravada antes de chamar o provedor: resposta incerta repete o MESMO corpo com a
 * mesma chave, e a pessoa não recebe dois. Nenhum dado pessoal vai para o log.
 */
import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { limpo, montarTexto, type TextoDeAviso } from "@/lib/avisos/texto-de-aviso";
import { montarAvisoDeResgate } from "@/lib/conta/resgate.server";
import { sendEmail } from "@/lib/email/send.server";
import { PUBLIC_APP_URL } from "@/lib/infra/public-url";
import { logger } from "@/lib/infra/logger";
import { diaNaLoja, FUSO_PLATAFORMA, horarioNaLoja } from "@/lib/shop-clock";
import { dataCurta } from "@/lib/clientes/data-curta";
import { quandoLibera } from "@/lib/conta/pedido-do-numero";
import { nomeSugeridoDoAparelho } from "@/lib/conta/passkeys-tela";

const POR_VEZ = 10;
/** Teto da rodada: o que sobrar volta quando a reserva vencer. */
const TEMPO_DA_RODADA_MS = 20_000;

const Mensagem = z.object({
  to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
});
type Mensagem = z.infer<typeof Mensagem>;

const Item = z.object({
  id: z.string(),
  tipo: z.string(),
  dados: z.unknown(),
  mensagem: Mensagem.nullable(),
  destino: z.string().nullable(),
});

const ClientesExportados = z.object({
  estabelecimento: z.string(),
  fuso: z.string(),
  quando: z.string(),
  quantidade: z.number().int(),
  com_arquivados: z.boolean(),
  quem: z.string().nullable(),
  pela_dona: z.boolean().optional(),
});

// leitura de contato acima do teto de aviso (20261124003661): como a exportação, mas sem "com_arquivados"
const ClientesLidosEmMassa = z.object({
  estabelecimento: z.string(),
  fuso: z.string(),
  quando: z.string(),
  quantidade: z.number().int(),
  quem: z.string().nullable(),
  pela_dona: z.boolean().optional(),
});

const EntradaNova = z.object({
  quando: z.string(),
  navegador: z.string().nullish(),
  ultimo_do_dia: z.boolean().optional(),
});

const SE_NAO_FOI_VOCE =
  "Se não foi você, toque em “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, todos os outros aparelhos. Depois, em Perfil, confira o telefone e as chaves de acesso.";

function avisoDeEntradaNova(dados: unknown): TextoDeAviso | null {
  const lido = EntradaNova.safeParse(dados);
  if (!lido.success) return null;
  const { quando, navegador, ultimo_do_dia } = lido.data;
  // sem estabelecimento no fato: a hora vai no relógio de Brasília, e o texto diz isso
  // só o tipo do aparelho, de uma lista nossa: o texto que o navegador manda não entra no e-mail
  const aparelho = navegador?.startsWith("Mozilla/") ? nomeSugeridoDoAparelho(navegador) : null;
  const qual = aparelho && aparelho !== "Meu aparelho" ? ` O navegador informou: ${aparelho}.` : "";
  const dia = dataCurta(diaNaLoja(quando, FUSO_PLATAFORMA), FUSO_PLATAFORMA);
  return montarTexto(
    "Entrada na sua conta por um aparelho novo",
    [
      `Alguém entrou na sua conta do Brizu em ${dia} às ${horarioNaLoja(quando, FUSO_PLATAFORMA)} (horário de Brasília), por um aparelho ou navegador que ainda não conhecíamos.${qual}`,
      "Se foi você, não precisa fazer nada.",
      SE_NAO_FOI_VOCE,
      ...(ultimo_do_dia
        ? [
            "Este é o quinto aviso em 24 horas: por um tempo, outras entradas podem não ter e-mail. Se você não reconhece alguma entrada, crie a senha nova agora.",
          ]
        : []),
    ],
    `${PUBLIC_APP_URL}/login`,
    "Abrir a tela de entrada",
  );
}

const SaidaDoFator = z.discriminatedUnion("passo", [
  z.object({ passo: z.literal("pedida"), libera_em: z.string() }),
  z.object({ passo: z.literal("cancelada") }),
  z.object({ passo: z.literal("concluida") }),
]);

/** Cada passo de quem pediu para entrar sem o aplicativo autenticador (20261124003538). */
function avisoDaSaidaDoFator(dados: unknown): TextoDeAviso | null {
  const lido = SaidaDoFator.safeParse(dados);
  if (!lido.success) return null;
  if (lido.data.passo === "cancelada") {
    return montarTexto(
      "O pedido para entrar sem o aplicativo foi cancelado",
      [
        "O pedido para entrar na sua conta do Brizu sem o aplicativo autenticador foi cancelado. Nada mudou na conta.",
        "Se foi você, troque agora a senha da conta e a deste e-mail: quem pediu sabia as duas.",
        "Se não foi você quem cancelou, fale com o Brizu: outra pessoa pode estar usando a sua conta.",
      ],
      `${PUBLIC_APP_URL}/contato`,
      "Falar com o Brizu",
    );
  }
  if (lido.data.passo === "concluida") {
    return montarTexto(
      "O aplicativo autenticador saiu da sua conta",
      [
        "A espera de 7 dias terminou, e a sua conta do Brizu abriu sem o aplicativo autenticador. A senha antiga não vale mais, e os outros aparelhos saíram.",
        "Se foi você, crie uma senha nova na tela que abriu, ligue um aplicativo novo em Perfil e guarde os códigos de recuperação.",
        "Se não foi você, fale com o Brizu agora.",
      ],
      `${PUBLIC_APP_URL}/contato`,
      "Falar com o Brizu",
    );
  }
  return montarTexto(
    "Pedido para entrar na sua conta sem o aplicativo autenticador",
    [
      `Alguém confirmou este e-mail e pediu para entrar na sua conta do Brizu sem o aplicativo. O pedido libera em ${quandoLibera(lido.data.libera_em)}.`,
      "Se foi você, volte depois dessa data, entre com a sua senha e toque em “Perdi o aplicativo e os códigos”. Você tem 7 dias.",
      "Se não foi você, entre na conta e toque em “Cancelar o pedido”, no aviso do alto da tela. Depois troque a senha da conta e a deste e-mail: quem pediu sabe as duas.",
      "Enquanto o pedido estiver aberto, a conta não troca de e-mail, senha nem telefone.",
    ],
    `${PUBLIC_APP_URL}/login`,
    "Entrar na conta",
  );
}

const PrazoDosTermos = z.object({
  estabelecimento: z.string(),
  fuso: z.string(),
  prazo: z.string(),
});

/** 20261124003533: 7 dias antes e no dia em que a venda online para por falta do aceite. */
function avisoDoPrazoDosTermos(parou: boolean, dados: unknown): TextoDeAviso | null {
  const lido = PrazoDosTermos.safeParse(dados);
  if (!lido.success) return null;
  const { estabelecimento, fuso, prazo } = lido.data;
  const nome = limpo(estabelecimento);
  const dia = dataCurta(diaNaLoja(prazo, fuso), fuso);
  const segue =
    "Seus clientes continuam marcando horário e pagam no local. Agenda, comandas, devoluções e os seus dados não mudam.";
  return montarTexto(
    parou ? "A venda online parou" : `A venda online para em ${dia}`,
    parou
      ? [
          `A venda online de ${nome} parou em ${dia}, porque falta o seu aceite dos Termos de Uso do Brizu.`,
          segue,
          "Para voltar a vender, entre na sua conta, leia os termos e aceite no aviso do alto da tela. A venda volta na hora.",
        ]
      : [
          `Os Termos de Uso do Brizu mudaram, e falta o seu aceite. Sem ele, a venda online de ${nome} para em ${dia}.`,
          "Para não parar, entre na sua conta, leia os termos e aceite no aviso do alto da tela. Só você pode aceitar pelo estabelecimento.",
          `Se a venda parar: ${segue.charAt(0).toLowerCase()}${segue.slice(1)}`,
        ],
    `${PUBLIC_APP_URL}/login`,
    "Entrar e ler os termos",
  );
}

/** Um texto por tipo de aviso. Tipo desconhecido ou dado incompleto: null, e o aviso é encerrado com o motivo. */
export function montarAviso(tipo: string, dados: unknown): TextoDeAviso | null {
  if (tipo === "conta.entrada_nova") return avisoDeEntradaNova(dados);
  if (tipo === "termos.venda_vai_parar") return avisoDoPrazoDosTermos(false, dados);
  if (tipo === "termos.venda_parou") return avisoDoPrazoDosTermos(true, dados);
  if (tipo === "conta.guardada_devolvida") {
    return montarTexto(
      "Sua conta do Brizu voltou",
      [
        "A sua conta estava guardada porque o número ficou muito tempo sem uso. O Brizu conferiu quem é você e devolveu a conta, com o que havia nela.",
        "Se não foi você quem pediu, fale com o Brizu.",
      ],
      `${PUBLIC_APP_URL}/contato`,
      "Falar com o Brizu",
    );
  }
  if (tipo === "conta.saida_do_fator") return avisoDaSaidaDoFator(dados);
  if (tipo === "conta.numero_saiu") {
    const oQueFez =
      (dados as { motivo?: unknown } | null)?.motivo === "comecou_conta_nova"
        ? "começou uma conta nova com ele"
        : "disse que este e-mail não é dele";
    return montarTexto(
      "O seu WhatsApp saiu da sua conta do Brizu",
      [
        `Alguém entrou com o código do número que estava na sua conta e ${oQueFez}. Por isso tiramos o número. A conta continua sua, com tudo o que havia nela, e abre com este e-mail.`,
        "Os estabelecimentos não mandam mais lembrete a esse número até confirmarem o seu telefone. Os seus horários continuam marcados.",
        "Se o número ainda é seu, entre e ponha o telefone de novo no Perfil. Se você esqueceu a senha, toque em “Esqueci minha senha”.",
      ],
      `${PUBLIC_APP_URL}/login`,
      "Entrar com o e-mail",
    );
  }
  if (tipo === "clientes.leitura_em_massa") {
    const lidoMassa = ClientesLidosEmMassa.safeParse(dados);
    if (!lidoMassa.success) return null;
    const m = lidoMassa.data;
    const quem = limpo(m.quem ?? "") || "Uma pessoa sem nome no perfil";
    const quantos = `${m.quantidade.toLocaleString("pt-BR")} ${m.quantidade === 1 ? "contato" : "contatos"}`;
    const dia = dataCurta(diaNaLoja(m.quando, m.fuso), m.fuso);
    const fato = `de ${limpo(m.estabelecimento)} em ${dia} às ${horarioNaLoja(m.quando, m.fuso)}: ${quantos} no dia.`;
    if (m.pela_dona) {
      return montarTexto(
        "Muitos contatos de clientes foram lidos pela sua conta",
        [
          `A sua conta leu muitos contatos de clientes ${fato}`,
          "Conta a busca, a lista e a exportação do dia juntas. Se foi você, não precisa fazer nada.",
          SE_NAO_FOI_VOCE,
        ],
        `${PUBLIC_APP_URL}/login`,
        "Abrir a tela de entrada",
      );
    }
    return montarTexto(
      "Muitos contatos de clientes foram lidos",
      [
        `${quem} leu muitos contatos de clientes ${fato}`,
        "Se vocês combinaram, não precisa fazer nada. Se não, confira quem é da equipe e fale com a pessoa.",
      ],
      `${PUBLIC_APP_URL}/escolher-contexto?tela=clientes`,
      "Ver a lista de clientes",
    );
  }
  if (tipo !== "clientes.exportados") return null;
  const lido = ClientesExportados.safeParse(dados);
  if (!lido.success) return null;
  const d = lido.data;
  const quem = limpo(d.quem ?? "") || "Uma pessoa sem nome no perfil";
  const quantos = `${d.quantidade.toLocaleString("pt-BR")} ${d.quantidade === 1 ? "cliente" : "clientes"}`;
  const dia = dataCurta(diaNaLoja(d.quando, d.fuso), d.fuso);
  const fato = `de ${limpo(d.estabelecimento)} em ${dia} às ${horarioNaLoja(d.quando, d.fuso)}: ${quantos}${d.com_arquivados ? ", com os arquivados" : ""}.`;
  if (d.pela_dona) {
    return montarTexto(
      "A lista de clientes foi baixada pela sua conta",
      [
        `A sua conta baixou a lista de clientes ${fato}`,
        "Se foi você, não precisa fazer nada.",
        SE_NAO_FOI_VOCE,
      ],
      `${PUBLIC_APP_URL}/login`,
      "Abrir a tela de entrada",
    );
  }
  return montarTexto(
    "A lista de clientes foi exportada",
    [
      `${quem} baixou a lista de clientes ${fato}`,
      "Se vocês combinaram, não precisa fazer nada. Se não, confira quem é da equipe e fale com a pessoa.",
    ],
    // o aviso não guarda o estabelecimento: quem tem mais de um escolhe e segue para a tela
    `${PUBLIC_APP_URL}/escolher-contexto?tela=clientes`,
    "Ver as últimas exportações",
  );
}

async function registrar(
  id: string,
  resultado: "tentando" | "enviado" | "desistido",
  extra: { mensagem?: Mensagem; motivo?: string } = {},
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_registrar_envio_do_aviso", {
    _id: id,
    _resultado: resultado,
    _mensagem: extra.mensagem,
    _motivo: extra.motivo,
  });
  if (error) throw new Error("security_notice_record_failed");
  return data === true;
}

/** Vale tentar de novo: configuração, limite, pedido em andamento, erro do provedor ou rede. */
const repete = (status: number | undefined) =>
  status === undefined || status >= 500 || [401, 403, 409, 429].includes(status);

async function enviarUm(item: z.infer<typeof Item>): Promise<"enviado" | "desistido" | "depois"> {
  let mensagem = item.mensagem;
  if (!mensagem) {
    const texto = item.destino
      ? (montarAviso(item.tipo, item.dados) ?? (await montarAvisoDeResgate(item.tipo, item.dados)))
      : null;
    if (!item.destino || !texto) {
      await registrar(item.id, "desistido", {
        motivo: item.destino ? "sem_texto" : "sem_destinatario",
      });
      return "desistido";
    }
    mensagem = { to: item.destino, ...texto };
  }
  if (!(await registrar(item.id, "tentando", { mensagem }))) return "desistido";
  const r = await sendEmail({
    ...mensagem,
    semResposta: true,
    chaveDeIdempotencia: `aviso/${item.id}`,
    tags: [{ name: "tipo", value: "aviso_de_seguranca" }],
  });
  if (r.ok) {
    await registrar(item.id, "enviado");
    return "enviado";
  }
  if (r.semEnvio || repete(r.status)) return "depois";
  await registrar(item.id, "desistido", { motivo: `recusado_${r.status}` });
  return "desistido";
}

export async function enviarAvisosPendentes() {
  // põe na fila os do prazo dos termos e tira os que perderam o sentido. Se falhar, só os dos termos esperam a próxima rodada
  const termos = await supabaseAdmin.rpc("brizu_avisar_prazo_dos_termos");
  if (termos.error)
    logger.error("[avisos] prazo dos termos não conferido", { codigo: termos.error.code });
  const { data, error } = await supabaseAdmin.rpc("brizu_avisos_a_enviar", { _limite: POR_VEZ });
  if (error || !Array.isArray(data)) throw new Error("security_notice_queue_read_failed");
  const resumo = { enviados: 0, desistidos: 0, depois: 0 };
  const limite = Date.now() + TEMPO_DA_RODADA_MS;
  for (const bruto of data) {
    if (Date.now() >= limite) {
      resumo.depois++;
      continue;
    }
    try {
      const item = Item.parse(bruto);
      const semConferir = termos.error && item.tipo.startsWith("termos.");
      const r = semConferir ? "depois" : await enviarUm(item);
      if (r === "enviado") resumo.enviados++;
      else if (r === "desistido") resumo.desistidos++;
      else resumo.depois++;
    } catch (erro) {
      // um item com problema não segura os outros; volta quando a reserva vencer
      logger.error("[avisos] item falhou", { erro: (erro as Error).name });
      resumo.depois++;
    }
  }
  return resumo;
}
