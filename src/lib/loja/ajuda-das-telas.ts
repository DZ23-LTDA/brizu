import { TOLERANCIA_DA_FALTA_MIN } from "@/lib/agenda/tolerancia-da-falta";

/**
 * Ajuda curta de cada tela do painel e da área do profissional (item 1.281), para quem tem pouca prática: para que serve, o
 * primeiro passo e o que acontece depois. Uma entrada por rota; a tela sem texto faz o teste cair.
 * Não cita função que dependa do plano ou do papel: o que cada um pode fazer é da própria tela.
 */
export const AJUDA_DAS_TELAS: Readonly<Record<string, readonly [string, string, string]>> = {
  "/professional": [
    "Mostra quantos atendimentos você tem e a sua comissão do mês.",
    "Comece olhando quantos atendimentos você tem hoje.",
    "Para ver os horários, abra a Agenda.",
  ],
  "/professional/agenda": [
    "Mostra os seus horários dos próximos 14 dias.",
    "No horário marcado, confirme ou conclua o atendimento.",
    `O botão de falta aparece ${TOLERANCIA_DA_FALTA_MIN} minutos depois do horário marcado.`,
  ],
  "/professional/comissoes": [
    "Mostra o que você tem a receber e o que já foi pago.",
    "Veja primeiro o valor pendente.",
    "As gorjetas aparecem no fim da tela.",
  ],
  "/professional/perfil": [
    "Aqui ficam a sua foto, o seu nome e o seu telefone.",
    "Depois de mudar o nome ou o telefone, toque em Salvar.",
    "Também dá para ligar o Google Calendar aos seus horários.",
  ],
  "/admin": [
    "Aqui você vê como está o dia e o que precisa de atenção.",
    "Comece pelos avisos do topo, se houver.",
    "Depois, use o menu para abrir a tela que quiser.",
  ],
  "/admin/hoje": [
    "Mostra os atendimentos de hoje, um por um.",
    "Quando o cliente chegar, marque a chegada no horário dele.",
    "Para marcar um horário novo, abra a Agenda.",
  ],
  "/admin/agenda": [
    "É o calendário dos horários marcados.",
    "Para marcar, escolha o dia, o profissional e o horário.",
    "Abra um horário marcado para ver os detalhes.",
  ],
  "/admin/clientes": [
    "Reúne a ficha de cada cliente.",
    "Procure pelo nome ou pelo telefone antes de criar uma ficha nova.",
    "Na ficha você vê o histórico de atendimentos.",
  ],
  "/admin/grupos": [
    "Guarda os grupos de clientes, como VIP ou aniversariantes do mês.",
    "Crie um grupo com um nome fácil de reconhecer.",
    "Deixe ativo o grupo que estiver em uso.",
  ],
  "/admin/profissionais": [
    "Mostra quem atende.",
    "Cadastre cada pessoa e marque os serviços que ela faz.",
    "Sem serviço marcado, ela não aparece no agendamento online.",
  ],
  "/admin/servicos": [
    "É a lista do que você oferece, com duração e preço.",
    "Cadastre um serviço por vez.",
    "Ligue cada serviço a quem o faz, para o cliente conseguir marcar.",
  ],
  "/admin/pacotes": [
    "São combos de serviços com preço fechado e validade.",
    "Crie o pacote escolhendo os serviços e o preço.",
    "A venda é registrada em Pacotes vendidos.",
  ],
  "/admin/pacotes-vendidos": [
    "Mostra os pacotes que os clientes compraram.",
    "Escolha o cliente e o pacote para registrar uma venda.",
    "Acompanhe quantas sessões ainda faltam usar.",
  ],
  "/admin/tipos": [
    "Organiza serviços e produtos por categoria.",
    "Crie a categoria com um nome, uma cor e um ícone.",
    "Use a categoria no cadastro do serviço ou do produto.",
  ],
  "/admin/estoque": [
    "Controla os produtos e a quantidade de cada um.",
    "Cadastre o produto e a quantidade que você tem hoje.",
    "A venda na comanda não baixa o estoque: registre a saída aqui.",
  ],
  "/admin/fornecedores": [
    "Guarda os contatos de quem vende para você.",
    "Cadastre o nome e o contato do fornecedor.",
    "Consulte aqui na hora de repor o estoque.",
  ],
  "/admin/equipamentos": [
    "Registra máquinas, cadeiras e ferramentas do estabelecimento.",
    "Cadastre cada equipamento.",
    "Atualize quando algo quebrar ou sair de uso.",
  ],
  "/admin/marketplace": [
    "Mostra quantas pessoas viram o seu estabelecimento na busca do Brizu.",
    "Escolha o período que quer olhar.",
    "Fotos e dados completos ajudam o cliente a escolher; o seu destaque patrocinado também aparece aqui.",
  ],
  "/admin/comandas": [
    "É a conta de cada atendimento.",
    "Abra uma comanda e lance os serviços e produtos.",
    "Feche a comanda escolhendo como o cliente pagou.",
  ],
  "/admin/caixa": [
    "Acompanha o dinheiro da gaveta.",
    "Abra o caixa informando quanto há no começo.",
    "No fim do dia, conte o dinheiro e feche.",
  ],
  "/admin/fila": [
    "Guarda quem quer um horário que está ocupado.",
    "Anote o cliente e quando ele pode vir.",
    "Quando abrir uma vaga, avise quem está esperando.",
  ],
  "/admin/funcionamento": [
    "Define os dias e horários em que você atende.",
    "Marque os dias abertos e o horário de cada um.",
    "Salve: o agendamento online só oferece esses horários.",
  ],
  "/admin/horarios-da-equipe": [
    "Mostra em que dias e horas cada profissional atende.",
    "Desligue “Usa o horário do estabelecimento” de quem tem horário próprio.",
    "Mude os dias e as horas e salve. Nenhum atendimento marcado é cancelado.",
  ],
  "/admin/automacoes": [
    "Mostra o que o sistema faz sozinho por você.",
    "Veja o que já funciona e o que ainda não está disponível.",
    "O convite de retorno você liga e desliga aqui.",
  ],
  "/admin/financeiro": [
    "Registra o dinheiro que entra e o que sai.",
    "O que é pago nas comandas já entra sozinho.",
    "Lance aqui só o que ficou de fora, como aluguel e contas.",
  ],
  "/admin/financeiro/cartoes": [
    "Soma o que foi recebido em cada forma de pagamento.",
    "Escolha o período.",
    "Os valores vêm das comandas fechadas.",
  ],
  "/admin/financeiro/recebimentos": [
    "Lista os pagamentos feitos pelos clientes.",
    "Use a busca ou o período para achar um pagamento.",
    "Você pode exportar a lista.",
  ],
  "/admin/comissoes": [
    "Mostra quanto cada profissional tem a receber.",
    "Escolha o período e o profissional.",
    "Depois de pagar, marque como pago.",
  ],
  "/admin/metas": [
    "Define quanto cada profissional quer atender no mês.",
    "Combine a meta e registre aqui.",
    "Acompanhe o andamento ao longo do mês.",
  ],
  "/admin/protecao": [
    "Cuida de cancelamentos e faltas.",
    "Defina com quantas horas de antecedência o cliente pode cancelar.",
    "Essa regra vale para os próximos agendamentos.",
  ],
  "/admin/fidelidade": [
    "Premia o cliente que volta.",
    "Crie uma recompensa e quantos pontos ela custa.",
    "Quando o cliente juntar os pontos, registre o resgate.",
  ],
  "/admin/clubes": [
    "Cadastra os planos do seu clube, com preço e período.",
    "Crie o plano e depois escolha os serviços que ele cobre.",
    "Desative o plano que não for mais vender.",
  ],
  "/admin/cupons": [
    "Cria códigos de desconto.",
    "Escolha o código, o valor e a validade.",
    "O desconto é aplicado no fechamento da comanda.",
  ],
  "/admin/promocoes": [
    "Guarda os avisos e novidades do estabelecimento.",
    "Escreva o título e o conteúdo.",
    "Você pode escolher a data de publicação.",
  ],
  "/admin/mensagens": [
    "Envia uma mesma mensagem para vários clientes.",
    "Escreva a mensagem e confira quem vai receber.",
    "Envie só o que o cliente espera receber de você.",
  ],
  "/admin/lembretes": [
    "Define as mensagens enviadas pelo WhatsApp antes do horário marcado.",
    "Veja quais lembretes estão ligados e quanto tempo antes saem.",
    "Se um cliente não recebeu, confira o telefone na ficha.",
  ],
  "/admin/satisfacao": [
    "Mostra as notas e os comentários dos clientes.",
    "Leia os comentários mais recentes.",
    "Use o que leu para melhorar o atendimento.",
  ],
  "/admin/pedidos-lgpd": [
    "Reúne os pedidos para apagar ou corrigir dados de clientes.",
    "Abra o pedido e veja o que a pessoa quer.",
    "Responda dentro do prazo. Dado apagado não volta.",
  ],
  "/admin/relatorios": [
    "Resume o movimento do período.",
    "Escolha a data inicial e a final.",
    "Veja agendamentos, receita e os serviços mais feitos.",
  ],
  "/admin/growth": [
    "Sugere onde o seu movimento pode melhorar.",
    "Veja os sinais calculados com os seus dados.",
    "Comece pelo que for mais fácil de fazer.",
  ],
  "/admin/atendimento": [
    "Reúne as conversas com os clientes.",
    "Escolha uma conversa na lista.",
    "Responda por aqui e acompanhe o que já foi dito.",
  ],
  "/admin/sofia-impacto": [
    "Mostra o resultado do trabalho da assistente Sofia.",
    "Escolha o período.",
    "Os números aparecem conforme ela atende.",
  ],
  "/admin/nota-fiscal": [
    "Guarda a chave do sistema que emite a sua nota fiscal de serviço.",
    "Comece por Preciso emitir nota? e responda às perguntas.",
    "A chave é do emissor que você contratou; o código do serviço quem informa é o seu contador.",
  ],
  "/admin/nota-fiscal/notas": [
    "Mostra as comandas fechadas do mês e como está a nota de cada uma.",
    "Escolha o mês e veja primeiro o que precisa de atenção.",
    "Se a nota saiu direto no emissor, marque Já resolvi fora do Brizu.",
  ],
  "/admin/configuracoes": [
    "Guarda os dados do estabelecimento.",
    "Confira nome, telefone e endereço.",
    "Essas informações aparecem na sua página pública.",
  ],
  "/admin/configuracoes/integracoes": [
    "Liga o Brizu a outros serviços.",
    "Escolha o serviço e siga os passos da tela.",
    "Você pode desligar quando quiser.",
  ],
  "/admin/configuracoes/recebimentos": [
    "Configura a conta que recebe os pagamentos online.",
    "Siga o cadastro pedido pela empresa de pagamentos.",
    "O pagamento online só funciona depois da aprovação.",
  ],
  "/admin/whatsapp": [
    "Conecta o WhatsApp do estabelecimento.",
    "Escolha como conectar e siga os passos.",
    "Depois, envie uma mensagem de teste.",
  ],
  "/admin/whatsapp-templates": [
    "Guarda mensagens prontas e respostas automáticas.",
    "Crie um modelo com um nome fácil de achar.",
    "Use o modelo na hora de responder.",
  ],
  "/admin/galeria": [
    "Guarda as fotos do estabelecimento e o endereço no mapa.",
    "Envie fotos do seu espaço e do seu trabalho.",
    "O endereço no mapa é usado para calcular a distância até o cliente.",
  ],
  "/admin/acessos": [
    "Controla quem entra no painel.",
    "Convide a pessoa pelo e-mail e escolha o papel dela.",
    "Ela só entra na equipe depois de aceitar.",
  ],
  "/admin/assinaturas": [
    "Mostra o seu plano do Brizu e as cobranças.",
    "Confira o plano e a próxima cobrança.",
    "Mude de plano ou de forma de pagamento aqui.",
  ],
  "/admin/preferencias": [
    "Define os avisos que você recebe.",
    "Ligue só o que for útil para você.",
    "A escolha vale para a sua conta, não para a equipe.",
  ],
};

/** O texto da tela pelo endereço (com ou sem barra no fim); tela sem texto: nada aparece. */
export function ajudaDaTela(pathname: string): readonly [string, string, string] | null {
  const caminho = pathname.replace(/\/+$/, "");
  return Object.hasOwn(AJUDA_DAS_TELAS, caminho) ? AJUDA_DAS_TELAS[caminho] : null;
}
