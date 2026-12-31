import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertShopMember, assertShopOwner } from "@/lib/conta/auth-api.server";
import {
  BANCO_QUE_CONFERE,
  type Conferencia,
  FUNCOES_QUE_CONFEREM,
} from "../setup/conferencias-aprovadas";
import { criarLeitor, lerPortas, type Porta } from "../setup/portas-do-servidor";

/*
 * R64, item 12: toda porta do servidor (server function ou rota) confere quem está pedindo. A varredura é
 * pela árvore do TypeScript e segue as chamadas entre arquivos; o que ela não vê está em
 * tests/setup/portas-do-servidor.ts.
 *
 * As listas abaixo SÓ DIMINUEM: porta nova confere, e exceção que sobrou também reprova. Antes de pôr uma
 * linha aqui, leia a porta inteira; sem bom motivo é achado, não exceção.
 */

const LIB = "src/lib/";
const API = "src/routes/api/";
const comPasta = (pasta: string, lista: Record<string, string>) =>
  Object.fromEntries(Object.entries(lista).map(([id, motivo]) => [pasta + id, motivo]));

/** Server functions que qualquer visitante chama. */
const FUNCAO_SEM_SESSAO = comPasta(LIB, {
  "lgpd/pedido-sem-conta.functions.ts#enviarCodigoDeExclusao":
    "quem não tem conta pede o código; robô e limite por telefone e IP, e nada volta do cadastro",
  "lgpd/pedido-sem-conta.functions.ts#pedirExclusaoPeloTelefone":
    "o código enviado ao celular é a credencial; limite, e resposta igual com ou sem cadastro",
  "agenda-v2.functions.ts#checkInByToken": "o token do atendimento é a credencial; limite por IP",
  "agenda-v2.functions.ts#cancelByToken": "o token do atendimento é a credencial; limite por IP",
  "agenda/expediente/dias-fechados.functions.ts#buscarEstadoDiasFechados":
    "dias fechados que a página de agendamento mostra",
  "availability.functions.ts#getPublicAvailability":
    "horários livres da página de agendamento; limite por IP",
  "atendimento/prova-do-numero.functions.ts#situacaoDaProva":
    "o segredo do pedido é a credencial; limite por IP",
  "conta/auth-otp.functions.ts#sendWhatsAppOtp": "é o login; limite por telefone e por IP",
  "conta/auth-otp.functions.ts#verifyWhatsAppOtp": "é o login; tentativas contadas no banco",
  "conta/auth-otp.functions.ts#confirmarEntradaPorEmail":
    "é o login; o código do e-mail é a credencial; tentativas contadas no banco e limite por IP",
  "conta/auth-otp.functions.ts#comecarContaVazia":
    "é o login; o pedido só existe para quem acertou o código do WhatsApp; limite por IP",
  "conta/passkeys.functions.ts#beginPasskeyAuthentication": "é o login; limite por IP",
  "conta/passkeys.functions.ts#finishPasskeyAuthentication":
    "é o login; só passa com a assinatura da passkey",
  // resgate: quem pede perdeu a entrada. Nenhuma diz se a conta existe
  "conta/resgate.functions.ts#pedirResgate":
    "só abre o pedido, que a plataforma analisa; limite por IP e por caixa",
  "conta/resgate.functions.ts#confirmarPedidoDeResgate":
    "o código enviado ao e-mail novo é a credencial; limite por IP",
  "conta/resgate.functions.ts#cancelarResgatePeloAviso":
    "o link assinado do aviso é a credencial; limite por IP",
  "conta/resgate.functions.ts#concluirResgate":
    "o link do pedido liberado é a credencial; limite por IP",
  // a sessão existe, mas ainda deve o segundo fator (requireSessaoNaEntrada)
  "conta/segundo-fator.functions.ts#situacaoDaEntrada":
    "é a entrada: diz qual fator falta, com o e-mail mascarado",
  "conta/segundo-fator.functions.ts#pedirCodigoDoSegundoFator":
    "é a entrada: o código vai para o e-mail da conta; limite por conta",
  "conta/segundo-fator.functions.ts#entrarComCodigoDoEmail":
    "é a entrada: o código recebido é a credencial; limite por conta",
  "conta/segundo-fator.functions.ts#entrarComCodigoDeRecuperacao":
    "é a entrada: o código de recuperação é a credencial; limite por conta",
  "conta/segundo-fator.functions.ts#minhaSaidaDoFator":
    "é a entrada: diz se a conta pode entrar sem o aplicativo, e o pedido dela",
  "conta/segundo-fator.functions.ts#pedirCodigoDaSaida":
    "é a entrada: o código vai para o e-mail da conta; limite por conta",
  "conta/segundo-fator.functions.ts#sairSemOAplicativo":
    "é a entrada: o código do e-mail é a credencial, e o banco conta a espera de 7 dias",
  "conta/senha-vazada.functions.ts#finaisDeSenhaVazada":
    "ainda não há conta; chegam só 5 caracteres do hash; limite por IP",
  "conta/turnstile.functions.ts#obterConfigTurnstile": "só a chave pública do desafio",
  "conteudo/newsletter.functions.ts#inscreverNaNewsletter":
    "inscrição do visitante; limite por IP e nada volta",
  "conteudo/novidades.functions.ts#listarNovidades": "novidades publicadas",
  "loja/abrir-retorno.functions.ts#abrirRetorno":
    "o código do convite de retorno é a credencial; limite por IP",
  "loja/barber-catalog.server.ts#searchBarberCatalog": "busca da vitrine",
  "loja/barber-catalog.server.ts#getBarberCatalogProfile": "página pública do estabelecimento",
  "loja/barber-catalog.server.ts#getIdentidadeDaLojaPublicada": "nome e marca da página pública",
  "loja/barber-catalog.server.ts#getVitrineDaLoja": "página pública do estabelecimento",
  "loja/barber-catalog.server.ts#getBarberClaimProfile": "nome e situação do perfil a reivindicar",
  "loja/catalogo-perto.functions.ts#buscarCatalogoPerto": "busca da vitrine por perto",
  "loja/comunicado-ao-cliente.functions.ts#lerAvisoAoCliente":
    "aviso de parada que a plataforma marcou para o cliente ver; limite por IP",
  "loja/convite-de-equipe.functions.ts#abrirConviteDeEquipe":
    "o token do convite é a credencial; o e-mail sai mascarado",
  "loja/noticias.functions.ts#getNoticiasDaLoja":
    "notícias vigentes da página pública; a RLS só entrega as de perfil publicado",
  "loja/politica-publica.functions.ts#lerPoliticaPublica":
    "política de cancelamento que a vitrine mostra",
  "loja/shop-claim.functions.ts#inspectShopClaimInvite": "o token do convite é a credencial",
  "loja/tem-horario.functions.ts#consultarTemHorario": "rótulo da vitrine, só sim ou não",
  "marketplace/cidades-do-catalogo.functions.ts#buscarSugestoesDeCidade":
    "nomes de cidade com perfil publicado",
  "marketplace/denuncia.functions.ts#denunciarPerfil":
    "denúncia do visitante; robô e limite por IP antes de gravar",
  "marketplace/denuncia.functions.ts#perfilIndisponivel":
    "só diz sim ou não sobre um perfil público escondido",
  "marketplace/escolha-de-cidade.functions.ts#carregarEscolhaDeCidade":
    "nomes de cidade com perfil publicado",
  "marketplace/indicacao.functions.ts#indicarSalao": "indicação do visitante; limite por IP",
  "marketplace/marketplace.functions.ts#listMarketplaceShops": "lista da vitrine",
  "marketplace/marketplace.functions.ts#getMarketplaceShopProfile":
    "página pública do estabelecimento",
  "marketplace/remocao.functions.ts#pedirRemocaoDoCatalogo":
    "direito de quem não tem conta; limite por IP e só pré-cadastro sai",
  "marketplace/remocao.functions.ts#perfilParaRemocao":
    "nome de perfil público ainda não reivindicado",
});

/** Rotas fora de /api que qualquer visitante abre. */
const PAGINA_PUBLICA = {
  "src/routes/[.]well-known/indexnow[.]txt.ts#GET":
    "chave que o IndexNow manda publicar neste endereço",
  "src/routes/blog/rss[.]xml.ts#GET": "textos publicados do blog",
  "src/routes/lembretes.sair.$token.ts#GET": "só mostra a página; não lê nada",
  "src/routes/lembretes.sair.$token.ts#POST": "o token do link é a credencial e só desliga o aviso",
  "src/routes/llms-full[.]txt.ts#GET": "texto público do site",
  "src/routes/sitemap[.]xml.ts#GET": "endereços públicos do site",
};

/** Rotas fora de /api/public que não conferem a sessão nem um segredo. */
const ROTA_SEM_SESSAO = {
  ...PAGINA_PUBLICA,
  ...comPasta(API, {
    "push/register-token.ts#POST": "desligada: responde 503 sem ler nada",
  }),
};

/** Rotas fora de /api/public que não conferem loja nem papel. */
const ROTA_SEM_LOJA = {
  ...PAGINA_PUBLICA,
  ...comPasta(API, {
    "billing/plans.ts#GET": "tabela de planos, igual para todos",
    "push/register-token.ts#POST": "desligada: responde 503 sem ler nada",
    "push/register-token.ts#DELETE": "só desativa o aparelho da própria pessoa",
    "notas/$notaId/arquivo.ts#POST":
      "brizu_nota_baixar confere, com a sessão, a equipe da nota ou o titular dela",
  }),
};

/** Métodos em arquivo de webhook ou rotina que não conferem segredo nem assinatura. */
const ROTINA_SEM_SEGREDO = comPasta(API, {
  "public/evolution-webhook/$instanceId.ts#GET": "só diz que está no ar; não lê nada",
  "public/hooks/review-requests.ts#GET": "responde 405",
});

/** Leem antes para saber de que loja se trata, ou só conferem num dos caminhos (o teste cobra que confiram). */
const CONFERE_DEPOIS_DE_LER: Record<string, string> = {
  ...comPasta(LIB, {
    "availability.functions.ts#getRescheduleAvailability":
      "o atendimento é lido com a sessão; trocar de profissional confere a equipe",
    "financeiro/consumption.functions.ts#setAppointmentStatusServer":
      "a devolução só roda com `devolver`, o mesmo caso em que confere a dona antes",
    "google/google-calendar.functions.ts#syncAppointmentToGoogle":
      "o cliente do atendimento passa pela ficha dele; os outros, pela equipe",
    "infra/push.functions.ts#subscribePushFn":
      "sem loja, grava só o aparelho de quem está na sessão",
    "financeiro/billing/cobrancas-do-plano.functions.ts#cobrancasDoPlano":
      "lê só as assinaturas da conta da sessão; sem nenhuma, confere a dona",
    "barber-notifications.functions.ts#sendPostServiceSurvey": "a loja vem do atendimento",
    "financeiro/revenue-charges.functions.ts#setupClientPaymentMethod": "a loja vem da ficha",
    "financeiro/revenue-charges.functions.ts#attachClientPaymentMethod": "a loja vem da ficha",
    "financeiro/revenue-charges.functions.ts#chargeNoShowEvent": "a loja vem da falta",
    "financeiro/revenue-charges.functions.ts#conferirFaltaNaStripe": "a loja vem da falta",
    "financeiro/revenue-protection.functions.ts#previaDaFalta":
      "o profissional vem do atendimento, já filtrado pela loja",
    "financeiro/revenue-protection.functions.ts#recordNoShow":
      "o profissional vem do atendimento, já filtrado pela loja",
    "financeiro/revenue-protection.functions.ts#applyCancellationPolicy":
      "o profissional vem do atendimento, já filtrado pela loja",
    "sofia/sofia-action-review.functions.ts#updateSofiaActionRecommendationStatus":
      "a loja vem da recomendação",
  }),
  ...comPasta(API, {
    "google-calendar/invites/$inviteId.ts#DELETE": "o profissional vem do convite",
    "payments/$paymentId.ts#GET": "a loja vem do pagamento",
    "payments/$paymentId/refund.ts#POST": "a loja vem do pagamento",
    "public/evolution-webhook/$instanceId.ts#POST": "o segredo é um por loja",
    "public/meta-webhook.ts#POST": "o segredo é o da loja dona do número",
    "public/nota-avisada/$referencia.ts#POST": "o segredo é um por loja",
  }),
};

/** Usam a chave de serviço sem conferir loja nem papel: o que as protege está no motivo. */
const CHAVE_SEM_LOJA_NEM_PAPEL: Record<string, string> = {
  ...comPasta(LIB, {
    // R66: o servidor passa ao banco o id da sessão, e cada função confere antes de responder
    "fiscal/emissor.functions.ts#verEmissorDeNota":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#gravarChaveDoEmissor":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#testarChaveDoEmissor":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#removerChaveDoEmissor":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#gravarServicoNaNota":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#verRespostaSobreNota":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/emissor.functions.ts#responderSobreNota":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/nota.functions.ts#verNotaDaComanda":
      "a rotina do banco confere is_shop_staff com o id da sessão",
    "fiscal/nota.functions.ts#pedirNotaDaComanda":
      "a rotina do banco confere is_shop_staff com o id da sessão",
    "fiscal/nota.functions.ts#cancelarNota":
      "a rotina do banco confere brizu_dona_da_loja com o id da sessão",
    "fiscal/notas-do-mes.functions.ts#verNotasDoMes":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/notas-do-mes.functions.ts#resolverForaDoBrizu":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/notas-do-mes.functions.ts#desfazerResolvidaFora":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "fiscal/notas-do-mes.functions.ts#gravarDiaDoContador":
      "a rotina do banco confere is_shop_owner com o id da sessão",
    "ausencia.functions.ts#naoVouHoje":
      "a rotina brizu_nao_vou_hoje autoriza com a sessão antes; o servidor só avisa a equipe",
    "ausencia.functions.ts#pedirFolga":
      "a rotina brizu_pedir_folga autoriza com a sessão antes; o servidor só avisa a equipe",
    // só a própria pessoa: o id é o da sessão
    "conta/foto-de-perfil.functions.ts#enviarFotoDePerfil": "só a foto de quem está na sessão",
    "conta/foto-de-perfil.functions.ts#removerFotoDePerfil": "só a foto de quem está na sessão",
    "conta/passkeys.functions.ts#pedirCodigoDaPasskey": "só a conta da sessão; login recente",
    "conta/passkeys.functions.ts#beginPasskeyRegistration": "só a conta da sessão; login recente",
    "conta/passkeys.functions.ts#finishPasskeyRegistration": "só a conta da sessão; login recente",
    "conta/passkeys.functions.ts#listMyPasskeys": "filtra pela conta da sessão",
    "conta/passkeys.functions.ts#deleteMyPasskey": "filtra pela conta da sessão; login recente",
    "conta/trocar-telefone.functions.ts#numeroServeParaTroca":
      "só a conta da sessão; limite por conta e por IP, contado no banco",
    "conta/conta-nova.functions.ts#pedirCodigoDaContaNova":
      "só a conta e a sessão de quem chama; o número vem do banco, que decide se pode",
    "conta/conta-nova.functions.ts#comecarContaNova":
      "só a conta e a sessão de quem chama; o banco decide, e o código do WhatsApp é a credencial",
    "conta/segundo-fator.functions.ts#situacaoDaEntrada": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#faltaSenhaNova": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#minhaSaidaDoFator": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#pedirCodigoDaSaida":
      "só a conta da sessão; o código vai para o e-mail dela; limite por conta",
    "conta/segundo-fator.functions.ts#sairSemOAplicativo":
      "só a conta da sessão; o servidor confere o código do e-mail, e o banco a espera de 7 dias",
    "conta/segundo-fator.functions.ts#cancelarSaidaDoFator":
      "só a conta da sessão; com aplicativo recente o banco exige o e-mail conferido",
    "conta/segundo-fator.functions.ts#pedirCodigoDoSegundoFator": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#entrarComCodigoDoEmail": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#entrarComCodigoDeRecuperacao": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#desligarFatorPerdido":
      "só a conta da sessão; o banco exige um código de recuperação usado nela há pouco",
    "conta/segundo-fator.functions.ts#meuSegundoFator": "só a conta da sessão",
    "conta/segundo-fator.functions.ts#ligarCodigoPorEmail": "só a conta da sessão; login recente",
    "conta/segundo-fator.functions.ts#desligarCodigoPorEmail":
      "só a conta da sessão; login recente; o banco exige a conferência nova do fator",
    "conta/segundo-fator.functions.ts#gerarMeusCodigosDeRecuperacao":
      "só a conta da sessão; login recente",
    "conta/email-da-conta.functions.ts#pedirEmailDaConta":
      "só a conta da sessão; login recente; o código vai para a caixa do e-mail pedido",
    "conta/email-da-conta.functions.ts#confirmarEmailDaConta":
      "só a conta da sessão; login recente; o código ou o link recebido na caixa é a credencial",
    "financeiro/billing/faturas-anteriores.functions.ts#faturasAnteriores":
      "só as assinaturas que a conta da sessão contratou",
    "google/google-calendar.functions.ts#getMyCalendarStatus":
      "a ficha de profissional é achada pela sessão",
    "google/google-calendar.functions.ts#disconnectMyCalendar":
      "a ficha de profissional é achada pela sessão",
    "infra/push.functions.ts#unsubscribePushFn":
      "só com as chaves daquela inscrição, que ficam no aparelho",
    "lgpd/exportacao.functions.ts#baixarMeusDados": "exporta a conta da sessão",
    "lgpd/pedidos.functions.ts#meusPedidosLgpd": "pedidos da conta da sessão",
    "plataforma/exclusao-de-conta.functions.ts#excluirMinhaConta":
      "só a conta da sessão; login recente",
    "plataforma/exclusao-de-conta.functions.ts#meuPedidoDeExclusao":
      "só o pedido aberto da conta da sessão",
    "plataforma/exclusao-de-conta.functions.ts#desistirDaExclusao":
      "só cancela o pedido pendente da conta da sessão",
    "plataforma/suporte-na-conta.functions.ts#suportesDaMinhaConta":
      "acessos à conta da sessão, ou ao estabelecimento dela",
    "plataforma/ficha-do-suporte.functions.ts#fichasDaMinhaConta":
      "só dos estabelecimentos de que a conta da sessão é responsável, dito pelo banco",

    // resgate: não há sessão, e quem confere é a função do banco, pelo resumo do código ou do link
    "conta/resgate.functions.ts#pedirResgate": "só abre o pedido, que a plataforma analisa",
    "conta/resgate.functions.ts#confirmarPedidoDeResgate":
      "o banco exige o código enviado ao e-mail novo",
    "conta/resgate.functions.ts#cancelarResgatePeloAviso":
      "a assinatura do link diz qual pedido e quem foi avisado",
    "conta/resgate.functions.ts#concluirResgate":
      "o banco exige o link de um pedido liberado e no prazo, e diz qual é a conta",

    // quem confere é a função do banco, com o id da sessão
    "plataforma/suporte-na-conta.functions.ts#encerrarSuporteDaMinhaConta":
      "o banco exige que o acesso seja à conta da pessoa ou ao estabelecimento dela",
    "plataforma/suporte-na-conta.functions.ts#sairDoSuporte":
      "o acesso é o desta sessão, dito pelo banco",
    "agenda-v2.functions.ts#createRecurringAppointments":
      "brizu_criar_recorrencia confere com a sessão; a chave só marca a oportunidade depois",
    "lgpd/pedidos.functions.ts#pedirExclusaoNaLoja": "o banco exige que a ficha seja da pessoa",
    "lgpd/pedidos.functions.ts#cancelarPedidoLgpd": "o banco exige que o pedido seja da pessoa",
    "lgpd/pedidos.functions.ts#listarPedidosLgpdDaLoja": "o banco exige a gestão da loja",
    "lgpd/pedidos.functions.ts#recusarPedidoLgpd": "o banco exige a gestão da loja do pedido",
    "lgpd/pedidos.functions.ts#anonimizarFichaLgpd": "o banco exige a gestão da loja do pedido",
    "lgpd/pedidos.functions.ts#registrarPedidoNoBalcao": "o banco exige a gestão da loja da ficha",
    "lgpd/pedidos.functions.ts#abrirCorrecaoLgpd": "o banco exige a gestão da loja do pedido",
    "lgpd/pedidos.functions.ts#atenderCorrecaoLgpd": "o banco exige a gestão da loja do pedido",
    "lgpd/pedido-sem-conta.functions.ts#enviarCodigoDeExclusao":
      "quem não tem conta: robô e limite antes; nada do cadastro volta",
    "lgpd/pedido-sem-conta.functions.ts#pedirExclusaoPeloTelefone":
      "o código é conferido antes de gravar; a função do banco não conta nada ao servidor",
    "loja/historico-da-equipe.functions.ts#historicoDaEquipe": "o banco exige a dona ou a sócia",
    "sofia/sofia-acao-agenda.functions.ts#confirmarAcaoSofia":
      "a conversa e a prévia são da pessoa; a agenda muda com a sessão dela",
    "sofia/sofia-acao-agenda.functions.ts#cancelarAcaoSofiaFn":
      "o banco exige que a prévia seja da pessoa, da loja e da conversa",
    "sofia/sofia-envio-whatsapp.functions.ts#confirmarEnvioWhatsappSofia":
      "o banco exige que a prévia seja da pessoa, da loja e da conversa",
    "sofia/sofia-envio-whatsapp.functions.ts#cancelarEnvioWhatsappSofia":
      "o banco exige que a prévia seja da pessoa, da loja e da conversa",

    // lê e grava com a sessão da pessoa; a chave de serviço só manda o aviso, depois de o banco aceitar
    "agenda-v2.functions.ts#checkInPelaEquipe":
      "o banco confere quem registra a chegada; o aviso só sai com ela aceita, para o profissional daquele horário",

    // o convite ou o código é a credencial
    "agenda-v2.functions.ts#checkInByToken": "o token do atendimento é a credencial",
    "agenda-v2.functions.ts#cancelByToken": "o token do atendimento é a credencial",
    "conta/auth-otp.functions.ts#sendWhatsAppOtp": "é o login: ainda não há quem conferir",
    "conta/auth-otp.functions.ts#verifyWhatsAppOtp": "é o login: o código enviado é a credencial",
    "conta/auth-otp.functions.ts#confirmarEntradaPorEmail":
      "é o login: o banco exige o código do e-mail e só abre a conta que ainda é do número",
    "conta/auth-otp.functions.ts#comecarContaVazia":
      "é o login: o banco exige o pedido no prazo, uma vez, e recusa conta com papel",
    "conta/passkeys.functions.ts#beginPasskeyAuthentication":
      "é o login: ainda não há quem conferir",
    "conta/passkeys.functions.ts#finishPasskeyAuthentication":
      "é o login: a assinatura da passkey é a credencial",
    "atendimento/prova-do-numero.functions.ts#situacaoDaProva":
      "o banco exige o segredo do pedido e só devolve a situação dele",
    "atendimento/prova-do-numero.functions.ts#confirmacaoDoNumero":
      "o banco exige a gestão para ler e a dona para mudar, com a sessão, antes da chave",
    "loja/abrir-retorno.functions.ts#abrirRetorno":
      "o banco exige o código do convite e só devolve o serviço público",
    "loja/convite-de-equipe.functions.ts#abrirConviteDeEquipe": "o token do convite é a credencial",
    "loja/convite-de-equipe.functions.ts#aceitarConviteDeEquipe":
      "o banco exige o token e o e-mail convidado, confirmado",
    "loja/shop-claim.functions.ts#inspectShopClaimInvite": "o token do convite é a credencial",
    "loja/shop-claim.functions.ts#claimShopAsAuthedUser": "o token do convite é a credencial",
    "plataforma/pre-registration.server.ts#claimPreRegistration":
      "o token do convite é a credencial",

    // o que o visitante já vê, ou manda, pela vitrine
    "agenda/expediente/dias-fechados.functions.ts#buscarEstadoDiasFechados":
      "só os dias da semana em que a loja não abre",
    "availability.functions.ts#getPublicAvailability": "só horários livres",
    "conteudo/newsletter.functions.ts#inscreverNaNewsletter": "só inscreve; nada volta",
    "lgpd/prazos.functions.ts#prazoDosRegistrosTecnicos": "um número igual para todos",
    "loja/barber-catalog.server.ts#searchBarberCatalog": "só assina a imagem de perfil publicado",
    "loja/barber-catalog.server.ts#getBarberCatalogProfile":
      "só assina a imagem de perfil publicado",
    "loja/barber-catalog.server.ts#requestBarberProfileClaim":
      "só pede análise de perfil publicado, em nome da sessão",
    "loja/catalogo-perto.functions.ts#buscarCatalogoPerto": "só perfil publicado, sem a coordenada",
    "loja/comunicado-ao-cliente.functions.ts#lerAvisoAoCliente":
      "só o aviso marcado para o cliente ver e o fuso da página pública",
    "loja/politica-publica.functions.ts#lerPoliticaPublica": "só estabelecimento da vitrine",
    "loja/tem-horario.functions.ts#consultarTemHorario": "só sim ou não, de loja da vitrine",
    "marketplace/cidades-do-catalogo.functions.ts#buscarSugestoesDeCidade":
      "só nomes de cidade com perfil publicado",
    "marketplace/denuncia.functions.ts#denunciarPerfil":
      "denúncia do visitante; robô e limite por IP antes, e o banco só guarda a denúncia",
    "marketplace/indicacao.functions.ts#indicarSalao":
      "limite por IP antes; volta só o motivo da recusa",
    "marketplace/marketplace.functions.ts#listMarketplaceShops":
      "só assina a imagem de estabelecimento da vitrine",
    "marketplace/marketplace.functions.ts#getMarketplaceShopProfile":
      "só assina a imagem de estabelecimento da vitrine",
    "marketplace/remocao.functions.ts#pedirRemocaoDoCatalogo":
      "direito de quem não tem conta; perfil reivindicado não sai",
  }),
  ...comPasta(API, {
    "public/agendamento-pagamento.ts#GET": "só preço que a vitrine já mostra",
    "public/agendamento-pagamento.ts#POST": "o token assinado do agendamento é a credencial",
    "public/blog/$slug.ts#POST": "só conta a visita de um texto publicado",
    "public/booking.ts#POST": "é o agendamento do visitante; captcha e limite por IP",
    "public/google-calendar/invite.ts#POST": "o token do convite é a credencial",
    "public/horario.ts#POST": "o token do link é a credencial",
    "public/marketplace-event.ts#POST": "só conta a visita; nada volta",
    "public/passo-do-site.ts#POST": "só soma uma passagem sem dizer de quem; nada volta",
    "public/pre-registration/$token.ts#GET": "o token do convite é a credencial",
    "push/register-token.ts#DELETE": "só desativa o aparelho da própria pessoa",
  }),
  "src/routes/lembretes.sair.$token.ts#POST": "o token do link é a credencial e só desliga o aviso",
};

/** Portas públicas que podem gravar e não passam pelo limite de chamadas antes de usar o banco. */
const PUBLICA_SEM_LIMITE = comPasta("src/", {
  "routes/api/public/nota-avisada/$referencia.ts#POST":
    "antes da assinatura só lê, por um UUID aleatório; depois dela, só adianta a conferência das notas da loja",
  "routes/api/push/register-token.ts#POST": "desligada: responde 503 sem ler nada",
  "lib/atendimento/prova-do-numero.functions.ts#situacaoDaProva":
    "só lê, por um segredo de 32 bytes; o limite só sai quando o proxy não informa o endereço",
  "lib/availability.functions.ts#getPublicAvailability":
    "só lê; o limite corre junto com a primeira leitura e barra a parte cara",
  "lib/loja/convite-de-equipe.functions.ts#abrirConviteDeEquipe":
    "só lê, por um token de 24 bytes aleatórios, que não se adivinha",
  "lib/loja/shop-claim.functions.ts#inspectShopClaimInvite":
    "só lê, por um token de 24 bytes aleatórios, que não se adivinha",
  "lib/loja/tem-horario.functions.ts#consultarTemHorario":
    "só lê; o limite é passado como função e tem teste próprio",
  "lib/marketplace/cidades-do-catalogo.functions.ts#buscarSugestoesDeCidade":
    "só lê; o limite é passado como função e tem teste próprio",
  "lib/marketplace/escolha-de-cidade.functions.ts#carregarEscolhaDeCidade":
    "só lê a lista de cidades guardada em memória",
});

/** Têm nome de conferência, mas não conferem quem pede. */
const NAO_CONFERE_QUEM_PEDE: Record<string, string> = {
  brizu_pode_encerrar: "diz se o plano ainda deixa concluir o que já existe",
  ...comPasta(LIB, {
    "agenda-v2.functions.ts#exigirPeriodo": "confere as datas pedidas",
    "conta/auth-api.server.ts#assertConfirmacao":
      "confere se a pessoa entrou há pouco, não o que ela pode",
    "conta/aparelho-a-confirmar.server.ts#exigirAparelhoProvado":
      "confere se o aparelho da sessão foi provado, não o que a pessoa pode",
    "atendimento/portao-do-envio.server.ts#exigirPortao": "confere se o cliente aceita a mensagem",
    "atendimento/whatsapp-media-reference.ts#assertSafeReference":
      "confere o formato do caminho do arquivo, não quem pede",
    "atendimento/whatsapp-media-content.ts#assertWhatsAppMediaContent":
      "confere o conteúdo do arquivo",
    "clientes/loyalty.functions.ts#exigirGestaoDaLoja":
      "só recusa; quem confere é a is_shop_manager que a porta passa a ela",
    "clientes/loyalty.functions.ts#exigirNivelQueFunciona": "confere o nível do prêmio",
    "loja/plano-em-dia.server.ts#exigirPlanoEmDia":
      "confere o plano do estabelecimento, não quem pede",
    "loja/plano-na-rota.server.ts#assertPlanoEmDia":
      "confere o plano do estabelecimento, não quem pede",
    "plataforma/platform-auth.server.ts#exigirFatorParaSuperAdmin":
      "confere o segundo fator de quem vai receber o papel, não de quem pede",
    "plataforma/rbac.functions.ts#assertRoleSourcesAvailable":
      "confere se a leitura dos papéis deu certo",
    "quest/booking-guard.server.ts#assertSlotAvailable": "confere se o horário está livre",
    "sofia/sofia-barber.functions.ts#assertAutoReplyPersistence": "confere se a gravação deu certo",
  }),
};

/**
 * Quantas portas a varredura achou em 26/12/2026. Só baixe junto com a remoção de uma porta: número menor
 * sem isso quer dizer que a varredura deixou de enxergar um formato novo.
 */
const MINIMO = { funcao: 254, rota: 108 };

const ehPublica = (p: Porta) => p.arquivo.startsWith(`${API}public/`);
const ehRotina = (p: Porta) =>
  /\/(hooks|cron|internal|diag|webhook)(\/|s?\.ts$)|-webhook\b/.test(p.arquivo) &&
  p.tipo === "rota";
const conferiu = (p: Porta, ...o: Conferencia[]) => o.some((x) => p.conferiu.has(x));

const REGRAS = {
  "server function sem sessão": {
    infringe: (p: Porta) => p.tipo === "funcao" && !p.sessaoNoMiddleware,
    excecoes: FUNCAO_SEM_SESSAO,
  },
  "rota fora de /public sem sessão": {
    infringe: (p: Porta) => p.tipo === "rota" && !ehPublica(p) && !conferiu(p, "sessao", "segredo"),
    excecoes: ROTA_SEM_SESSAO,
  },
  "rota com sessão que não confere a loja nem o papel": {
    infringe: (p: Porta) =>
      p.tipo === "rota" && !ehPublica(p) && !conferiu(p, "loja", "papel", "segredo"),
    excecoes: ROTA_SEM_LOJA,
  },
  "webhook ou rotina sem segredo nem assinatura": {
    infringe: (p: Porta) => ehRotina(p) && !conferiu(p, "segredo"),
    excecoes: ROTINA_SEM_SEGREDO,
  },
  "chave de serviço antes de conferir loja, papel ou segredo": {
    infringe: (p: Porta) => p.chaveSemConferencia !== null,
    excecoes: { ...CONFERE_DEPOIS_DE_LER, ...CHAVE_SEM_LOJA_NEM_PAPEL },
  },
  "porta pública que pode gravar sem limite de chamadas": {
    infringe: (p: Porta) =>
      p.escreve &&
      !p.sessaoNoMiddleware &&
      !conferiu(p, "sessao") &&
      (p.chaveSemLimite !== null || !conferiu(p, "limite", "segredo")),
    excecoes: PUBLICA_SEM_LIMITE,
  },
};
type Regra = keyof typeof REGRAS;

const infratoras = (regra: Regra, portas: Porta[]) =>
  portas.filter((p) => REGRAS[regra].infringe(p) && !(p.id in REGRAS[regra].excecoes));

const fontes = new Map(
  readdirSync("src", { recursive: true })
    .map((f) => join("src", String(f)).replaceAll("\\", "/"))
    .filter((f) => /(?<!\.d|\.gen)\.tsx?$/.test(f))
    .map((f) => [f, readFileSync(f, "utf8")] as const),
);
const leitor = criarLeitor(fontes);
const portas = leitor.ler();
const migracoes = readdirSync("supabase/migrations")
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join("supabase/migrations", f), "utf8"))
  .join("\n");

describe("portas do servidor", () => {
  it.each(Object.keys(REGRAS) as Regra[])("nenhuma porta fora da lista: %s", (regra) => {
    expect(
      infratoras(regra, portas).map((p) => `${p.id} ${p.chaveSemConferencia ?? ""}`.trim()),
      "a porta não confere quem pede: corrija; só ponha na lista depois de ler e com o motivo",
    ).toEqual([]);
  });

  it.each(Object.keys(REGRAS) as Regra[])("nenhuma exceção sobrando: %s", (regra) => {
    const aindaInfringem = new Set(portas.filter(REGRAS[regra].infringe).map((p) => p.id));
    expect(
      Object.keys(REGRAS[regra].excecoes).filter((id) => !aindaInfringem.has(id)),
      "a porta já confere ou não existe mais: tire da lista",
    ).toEqual([]);
  });

  it("quem lê antes para saber a loja confere em seguida", () => {
    expect(
      portas
        .filter((p) => p.id in CONFERE_DEPOIS_DE_LER && !conferiu(p, "loja", "papel", "segredo"))
        .map((p) => p.id),
    ).toEqual([]);
    expect(
      Object.keys(CONFERE_DEPOIS_DE_LER).filter((id) => id in CHAVE_SEM_LOJA_NEM_PAPEL),
    ).toEqual([]);
  });

  it("conferência fora da lista aprovada reprova", () => {
    const desconhecidas = new Set(portas.flatMap((p) => [...p.desconhecidas]));
    expect(
      [...desconhecidas].filter((id) => !(id in NAO_CONFERE_QUEM_PEDE)).sort(),
      "se confere quem pede, ponha em conferencias-aprovadas.ts com a função do banco que a sustenta",
    ).toEqual([]);
    expect(Object.keys(NAO_CONFERE_QUEM_PEDE).filter((id) => !desconhecidas.has(id))).toEqual([]);
  });

  it("a chave de serviço só vira cliente nestes arquivos", () => {
    const criam = [...fontes]
      .filter(([, texto]) => /\bcreateClient\b/.test(texto) && /SERVICE_ROLE_KEY/.test(texto))
      .map(([arquivo]) => arquivo);
    expect(criam.sort()).toEqual([
      "src/integrations/supabase/client.server.ts",
      // só o Auth, para conferir o código da própria pessoa
      "src/lib/conta/passkeys-codigo.server.ts",
    ]);
  });

  it("toda conferência aprovada é usada e chega ao que a sustenta", () => {
    const usadas = new Set(portas.flatMap((p) => [...p.usou]));
    const aprovadas = { ...FUNCOES_QUE_CONFEREM, ...BANCO_QUE_CONFERE };
    expect(
      Object.keys(aprovadas).filter((id) => !usadas.has(id)),
      "tire da lista",
    ).toEqual([]);
    for (const [id, { banco = [], tabela = [], codigo = [] }] of Object.entries(
      FUNCOES_QUE_CONFEREM,
    ))
      expect([...leitor.alcance(id)], id).toEqual(
        expect.arrayContaining([banco, tabela, codigo].flat()),
      );
    const noBanco = Object.values(FUNCOES_QUE_CONFEREM).flatMap((f) => f.banco ?? []);
    expect(
      [...noBanco, ...Object.keys(BANCO_QUE_CONFERE)].filter(
        (f) => !new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${f}\\(`).test(migracoes),
      ),
      "a função não existe no banco",
    ).toEqual([]);
  });

  it("a varredura não encolheu", () => {
    const total = (tipo: Porta["tipo"]) => portas.filter((p) => p.tipo === tipo).length;
    expect(total("funcao")).toBeGreaterThanOrEqual(MINIMO.funcao);
    expect(total("rota")).toBeGreaterThanOrEqual(MINIMO.rota);
    expect(new Set(portas.map((p) => p.id)).size, "duas portas com o mesmo nome").toBe(
      portas.length,
    );
    // contagem à parte, pelo texto: arquivo que cria porta e não rendeu nenhuma é formato novo
    const comPorta = new Set(portas.map((p) => p.arquivo));
    const semPorta = [...fontes]
      .filter(
        ([f, texto]) =>
          f.startsWith(API) ||
          (f.startsWith("src/routes/") && /\bhandlers\b/.test(texto)) ||
          /^import [^;]*\bcreateServerFn\b/m.test(texto),
      )
      .map(([f]) => f)
      .filter((f) => !comPorta.has(f));
    expect(semPorta).toEqual([]);
  });

  it("tela e `loader` de página não são porta: do servidor, só chamam server functions já lidas", () => {
    const lidas = new Set(portas.map((p) => p.id));
    const comPorta = new Set(portas.map((p) => p.arquivo));
    const telas = [...fontes].filter(
      ([f]) => /^src\/(routes|components|hooks)\//.test(f) && !comPorta.has(f),
    );
    const foraDaRegra = telas.flatMap(([f, texto]) => {
      const nomes = [...texto.matchAll(/import \{([^}]*)\} from "@\/([^"]+\.server)"/g)].flatMap(
        ([, lista, alvo]) =>
          lista!
            .split(",")
            .map((n) => n.trim())
            .filter((n) => n && !n.startsWith("type "))
            .map((n) => `src/${alvo}.ts#${n.split(" as ")[0]}`),
      );
      const direto =
        /supabaseAdmin|import\("[^"]+\.server"\)|^import (?!type |\{)[^;]*\.server"/m.test(texto)
          ? [`${f}: direto`]
          : [];
      return [...nomes.filter((n) => !lidas.has(n)).map((n) => `${f}: ${n}`), ...direto];
    });
    expect(telas.length).toBeGreaterThan(100);
    expect(foraDaRegra).toEqual([]);
  });
});

/** As portas do arquivo depois de trocar um trecho do código de verdade. */
function quebrar(arquivo: string, trecho: string | RegExp, por: string): Porta[] {
  const antes = fontes.get(arquivo)!;
  const depois = antes.replace(trecho, por);
  expect(depois, `o trecho não está mais em ${arquivo}`).not.toBe(antes);
  return lerPortas(new Map(fontes).set(arquivo, depois), arquivo);
}

describe("a conferência tirada de propósito reprova", () => {
  it("requireConfirmacao só conta como sessão porque traz a sessão completa", () => {
    expect(fontes.get(`${LIB}conta/confirmacao.ts`)).toMatch(
      /requireConfirmacao = createMiddleware\([^)]*\)\s*\.middleware\(\[requireSupabaseAuth\]\)/,
    );
  });

  const casos: [Regra, string, string | RegExp, string, string][] = [
    [
      "server function sem sessão",
      `${LIB}lgpd/exportacao.functions.ts`,
      ".middleware([requireSupabaseAuth])",
      ".middleware([requireSessaoNaEntrada])",
      "baixarMeusDados",
    ],
    [
      "server function sem sessão",
      `${LIB}lgpd/exportacao.functions.ts`,
      ".middleware([requireSupabaseAuth])",
      "",
      "baixarMeusDados",
    ],
    [
      "rota fora de /public sem sessão",
      `${API}billing/plans.ts`,
      "await requireApiAuth(request);",
      "",
      "GET",
    ],
    [
      "rota com sessão que não confere a loja nem o papel",
      `${API}shops/$shopId/payments/index.ts`,
      "await assertShopOwner(ctx, params.shopId);",
      "",
      "GET",
    ],
    [
      "webhook ou rotina sem segredo nem assinatura",
      `${API}public/hooks/faxina-fotos.ts`,
      "conferirSegredoDoPedido(\n",
      "semConferir(\n",
      "POST",
    ],
    [
      "webhook ou rotina sem segredo nem assinatura",
      `${API}public/hooks/woovi-webhook.ts`,
      "!timingSafeEqualStr(bearer, expected)",
      "bearer !== expected",
      "POST",
    ],
    [
      "chave de serviço antes de conferir loja, papel ou segredo",
      `${LIB}lgpd/pedidos.functions.ts`,
      "await assertSuperAdmin(context);",
      "",
      "listarPedidosLgpdPlataforma",
    ],
    [
      "porta pública que pode gravar sem limite de chamadas",
      `${LIB}conteudo/newsletter.functions.ts`,
      /if \(!\(await checkRateLimit\(.*\n/,
      "",
      "inscreverNaNewsletter",
    ],
  ];

  it.each(casos)("%s (%s)", (regra, arquivo, trecho, por, porta) => {
    const id = `${arquivo}#${porta}`;
    expect(infratoras(regra, portas).map((p) => p.id)).not.toContain(id);
    expect(infratoras(regra, quebrar(arquivo, trecho, por)).map((p) => p.id)).toContain(id);
  });

  it("a conferência que deixa de perguntar ao banco não se sustenta", () => {
    const [arquivo] = Object.keys(FUNCOES_QUE_CONFEREM)
      .find((id) => id.endsWith("#assertDonaDaLoja"))!
      .split("#");
    const semBanco = fontes.get(arquivo)!.replace('rpc("brizu_dona_da_loja"', 'rpc("outra_coisa"');
    const alcance = (texto: string) =>
      criarLeitor(new Map(fontes).set(arquivo, texto)).alcance(`${arquivo}#assertDonaDaLoja`);
    expect(alcance(fontes.get(arquivo)!)).toContain("brizu_dona_da_loja");
    expect(alcance(semBanco)).not.toContain("brizu_dona_da_loja");
  });

  it("quem lê antes e deixa de conferir também é visto", () => {
    const arquivo = `${API}payments/$paymentId.ts`;
    const [porta] = quebrar(arquivo, "await assertShopOwner(ctx, found.shopId);", "");
    expect(conferiu(porta, "loja", "papel", "segredo")).toBe(false);
  });
});

describe("o leitor segue o código na ordem", () => {
  const ler = (corpo: string, resto = "") => {
    const [porta] = lerPortas(
      new Map([
        [
          "src/lib/a.functions.ts",
          `import { createServerFn } from "@tanstack/react-start";
           import { supabaseAdmin } from "@/integrations/supabase/client.server";
           import { apagarTudo } from "@/lib/b.server";
           import { assertShopOwner } from "@/lib/conta/auth-api.server";
           import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
           ${resto}
           export const f = createServerFn({ method: "POST" }).handler(async ({ context }) => { ${corpo} });`,
        ],
        [
          "src/lib/b.server.ts",
          `export async function apagarTudo() {
             const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
             await supabaseAdmin.from("x").delete();
           }`,
        ],
        ["src/lib/conta/auth-api.server.ts", "export async function assertShopOwner() {}"],
        [
          "src/lib/plataforma/platform-auth.server.ts",
          "export async function assertSuperAdmin() {}",
        ],
      ]),
    );
    return porta;
  };
  const entrega = "async function loadAdmin() { return supabaseAdmin; }";

  it.each([
    ["conferência depois do uso", 'await supabaseAdmin.from("x"); await assertShopOwner(context);'],
    ["uso dentro de outro arquivo", "await apagarTudo();"],
    [
      "import inteiro",
      'const b = await import("@/lib/b.server"); await b.apagarTudo(); await assertShopOwner(context);',
    ],
    ["função entregue como valor", "await executar({ fazer: apagarTudo });"],
    ["variável que recebeu a chave", 'const admin = await loadAdmin(); await admin.from("x");'],
    ["chave usada sem variável", '(await loadAdmin()).from("x");'],
    [
      "resposta da conferência jogada fora",
      'await context.supabase.rpc("is_shop_owner", {}); await supabaseAdmin.from("x");',
    ],
    [
      "conferência escrita e nunca chamada",
      'const conferir = () => assertShopOwner(context); await supabaseAdmin.from("x");',
    ],
    [
      "conferência só num lado do if",
      'if (a) await assertShopOwner(context); await supabaseAdmin.from("x");',
    ],
    [
      "recusa com && que deixa um caso passar",
      'if (a && !(await assertShopOwner(context))) return; await supabaseAdmin.from("x");',
    ],
    [
      "conferência só à direita do &&",
      'a && (await assertShopOwner(context)); await supabaseAdmin.from("x");',
    ],
    [
      "conferência só num caso do switch",
      'switch (a) { case 1: await assertShopOwner(context); break; default: } await supabaseAdmin.from("x");',
    ],
    [
      "recusa engolida pelo catch",
      'try { await assertShopOwner(context); } catch { avisar(); } await supabaseAdmin.from("x");',
    ],
    [
      "conferência dentro de laço",
      'for (const i of a) await assertShopOwner(context); await supabaseAdmin.from("x");',
    ],
    [
      "função que volta antes de conferir",
      'const ver = async () => { if (a) return; await assertShopOwner(context); }; await ver(); await supabaseAdmin.from("x");',
    ],
    ["chave com outro nome", 'const db = supabaseAdmin; await db.from("x");'],
    ["chave guardada no contexto da API", 'await context.admin.from("x");'],
    ["import com then", 'await import("@/lib/b.server").then((b) => b.apagarTudo());'],
  ])("acusa: %s", (_nome, corpo) => {
    expect(ler(corpo, entrega).chaveSemConferencia).not.toBeNull();
  });

  it.each([
    ["conferência antes", 'await assertShopOwner(context); await supabaseAdmin.from("x");'],
    [
      "conferência antes, uso em outro arquivo",
      "await assertShopOwner(context); await apagarTudo();",
    ],
    [
      "resposta da conferência guardada",
      'const { data } = await context.supabase.rpc("is_shop_owner", {}); if (data) await supabaseAdmin.from("x");',
    ],
    [
      "chave recebida e só usada depois",
      'const admin = await loadAdmin(); await assertShopOwner(context); await admin.from("x");',
    ],
    [
      "conferência nos dois lados do if",
      'if (a) await assertShopOwner(context); else await assertSuperAdmin(context); await supabaseAdmin.from("x");',
    ],
    [
      "recusa com ||",
      'if (!a || !(await assertShopOwner(context))) return; await supabaseAdmin.from("x");',
    ],
    [
      "função que devolve false quando a conferência falha",
      'const pode = async () => { try { await assertShopOwner(context); return true; } catch { return false; } }; if (!(await pode())) return; await supabaseAdmin.from("x");',
    ],
    [
      "quem não conferiu saiu antes",
      'if (a) await assertShopOwner(context); else throw new Error("não"); await supabaseAdmin.from("x");',
    ],
  ])("aceita: %s", (_nome, corpo) => {
    expect(ler(corpo, entrega).chaveSemConferencia).toBeNull();
  });

  it.each([
    [
      "conferência aprovada, mas escrita em outro lugar",
      "await assertShopMember(context);",
      "async function assertShopMember() {}",
      "src/lib/a.functions.ts#assertShopMember",
    ],
    [
      "conferência que não está escrita em src",
      "await exigirGerente(context);",
      "",
      "src/lib/a.functions.ts#exigirGerente",
    ],
    [
      "função do banco fora da lista",
      'const { data } = await context.supabase.rpc("is_shop_boss", {});',
      "",
      "is_shop_boss",
    ],
  ])("não conta e é apontada: %s", (_nome, corpo, resto, id) => {
    const porta = ler(`${corpo} await supabaseAdmin.from("x");`, resto);
    expect([...porta.desconhecidas]).toEqual([id]);
    expect(porta.chaveSemConferencia).not.toBeNull();
  });

  it("conferência nova que pergunta ao banco pela lista aprovada conta", () => {
    const porta = ler(
      'await exigirGerente(context); await supabaseAdmin.from("x");',
      `async function exigirGerente(c) {
         const { data } = await c.supabase.rpc("is_shop_manager", {});
         if (!data) throw new Error("não");
       }`,
    );
    expect([...porta.desconhecidas]).toEqual([]);
    expect(porta.chaveSemConferencia).toBeNull();
  });

  it.each([
    ['{ method: "GET" }', false],
    ["", false],
    ["{ method: 'POST' }", true],
    ["OPCOES", true],
  ])("createServerFn(%s) pode gravar: %s", (opcoes, grava) => {
    const texto = `import { createServerFn } from "@tanstack/react-start";
      export const f = createServerFn(${opcoes}).handler(async () => 1);`;
    expect(lerPortas(new Map([["src/lib/a.functions.ts", texto]]))[0].escreve).toBe(grava);
  });

  it("resposta do banco guardada e nunca lida não confere", () => {
    const porta = ler(
      `const { data: pode } = await context.supabase.rpc("is_shop_manager", {});
       await supabaseAdmin.from("x");`,
    );
    expect(porta.chaveSemConferencia).not.toBeNull();
  });

  it("olhar só o erro da conferência, e não a resposta, não confere", () => {
    const porta = ler(
      `const { data: pode, error } = await context.supabase.rpc("is_shop_manager", {});
       if (error) throw error;
       await supabaseAdmin.from("x");`,
    );
    expect(porta.chaveSemConferencia).not.toBeNull();
  });

  it.each([
    [
      "outra leitura com o mesmo nome de campo",
      "const { data: loja } = await buscar(); usar(loja);",
    ],
    ["resposta com um campo de mesmo nome", "return { data: null };"],
    ["outra variável, num bloco de dentro", "{ const { data } = await buscar(); usar(data); }"],
  ])("resposta ignorada, com o nome aparecendo por outro motivo (%s), não confere", (_n, resto) => {
    const porta = ler(
      `const { data } = await context.supabase.rpc("is_shop_manager", {});
       await supabaseAdmin.from("x");
       ${resto}`,
    );
    expect(porta.chaveSemConferencia).not.toBeNull();
  });

  it("conferência num `if` dentro do `try` não vale só porque há outra no `finally`", () => {
    const porta = ler(
      `try { if (context.a) { await assertSuperAdmin(context); } } finally { await limpar(); }
       await supabaseAdmin.from("x");`,
      "async function limpar() {}",
    );
    expect(porta.chaveSemConferencia).not.toBeNull();
  });

  it("server function criada dentro de outra função reprova", () => {
    const texto = `import { createServerFn } from "@tanstack/react-start";
      export const registrar = (fazer) =>
        createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(fazer);`;
    const lidas = lerPortas(new Map([["src/lib/a.functions.ts", texto]]));
    expect(infratoras("server function sem sessão", lidas)).toHaveLength(1);
  });

  it("rota fora de /api também confere quem pede", () => {
    const texto = `export const Route = criar({ server: { "handlers": { GET: async (ctx) => {
      await assertShopOwner(ctx, ctx.query.shopId); } } } });`;
    const lidas = lerPortas(new Map([["src/routes/relatorios.ts", texto]]));
    expect(infratoras("rota fora de /public sem sessão", lidas)).toHaveLength(1);
  });

  it("rota com `handlers` que não dá para ler reprova", () => {
    const [porta] = lerPortas(
      new Map([
        [`${API}x.ts`, "export const Route = criar({ server: { handlers: montar(tudo) } });"],
      ]),
    );
    expect(infratoras("rota fora de /public sem sessão", [porta])).toHaveLength(1);
  });
});

// assertDonaDaLoja está em payments-authz e as da plataforma em platform-admin-boundary e platform-auth-mfa
describe("a conferência aprovada recusa quando o banco não diz sim", () => {
  const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const pedir = (conferir: typeof assertShopOwner, resposta: { data: unknown; error: unknown }) =>
    conferir(
      { userId: "u-1", supabase: { rpc: async () => resposta } } as unknown as Parameters<
        typeof assertShopOwner
      >[0],
      LOJA,
    );

  it.each([
    ["assertShopMember", assertShopMember],
    ["assertShopOwner", assertShopOwner],
  ])("%s", async (_nome, conferir) => {
    await expect(pedir(conferir, { data: true, error: null })).resolves.toBeUndefined();
    for (const resposta of [
      { data: false, error: null },
      { data: null, error: null },
      { data: true, error: { message: "x" } },
    ])
      await expect(pedir(conferir, resposta)).rejects.toMatchObject({ status: 403 });
  });
});
