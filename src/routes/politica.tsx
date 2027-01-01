import { MARCA } from "@/lib/infra/marca";
import { createFileRoute } from "@tanstack/react-router";
import { ControladorDados } from "@/components/public/controlador-dados";
import { PublicLayout } from "@/components/public/public-layout";
import {
  RETENCAO_CONTATO_DENUNCIA_DIAS,
  RETENCAO_DENUNCIA_MESES,
} from "@/lib/marketplace/denuncia";
import { PRAZO_RESPOSTA_REMOCAO_DIAS } from "@/lib/marketplace/remocao";
import { prazoEmPalavras, prazosAgrupados } from "@/lib/lgpd/prazos-da-sofia";
import { seoMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/politica")({
  head: () =>
    seoMeta({
      title: "Política de Privacidade — Brizu",
      description:
        "Como o Brizu coleta, usa e protege seus dados pessoais: o que guardamos, por quanto tempo, com quem compartilhamos e como exercer seus direitos pela LGPD.",
      path: "/politica",
    }),
  component: PolicyPage,
});

/** "a", "a e b", "a, b e c". */
function juntarComE(partes: string[]): string {
  return partes.length <= 1
    ? (partes[0] ?? "")
    : `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}`;
}

function PolicyPage() {
  return (
    <PublicLayout
      title="Política de Privacidade"
      subtitle="Última atualização: 1º de janeiro de 2027."
    >
      <div className="texto-de-leitura">
        <ControladorDados />
        <h2>1. Dados que coletamos</h2>
        <p>
          Coletamos dados de cadastro (nome, e-mail, telefone), dados operacionais (agendamentos,
          serviços, profissionais) e dados de uso para melhorar o produto.
        </p>

        <h2>2. Finalidade</h2>
        <p>
          Utilizamos seus dados para prestar o serviço, enviar comunicações operacionais,
          faturamento e atendimento.
        </p>

        <h2>3. Compartilhamento</h2>
        <p>
          Não vendemos seus dados. Compartilhamos apenas com sub-processadores essenciais
          (hospedagem, pagamentos, mensageria) sob acordos de confidencialidade.
        </p>

        <h2>4. Segurança</h2>
        <p>
          Adotamos criptografia em trânsito e em repouso, RLS no banco, backups diários e controle
          de acesso por perfil.
        </p>

        <h2>5. Direitos do titular</h2>
        <p>
          Conforme a LGPD, você pode solicitar acesso, correção, portabilidade ou exclusão dos seus
          dados a qualquer momento pelo e-mail {MARCA.emailContato}.
        </p>
        <p>
          Acesso e portabilidade também são imediatos: no seu perfil (Perfil &gt; Seus dados), o
          botão “Baixar meus dados” gera um arquivo JSON com sua conta, seus cadastros nas lojas,
          agendamentos, consentimentos, pagamentos, canais de aviso, anamnese, fichas técnicas,
          fotos (as de antes e depois guardadas no Brizu vêm com link para baixar, válido por 24
          horas), conversas de WhatsApp com as lojas e as análises automáticas da assistente Sofia
          sobre você. Notas internas das lojas e dados de outras pessoas não entram. Os arquivos de
          mídia das conversas (fotos, áudios e documentos) e as mensagens mais antigas de conversas
          muito longas não entram no arquivo: peça-os à loja, pelo contato que o arquivo traz.
        </p>
        <p>
          Estabelecimento que aparece no Brizu sem ter sido cadastrado pelo dono (perfil ainda não
          reivindicado) mostra só nome, endereço comercial e ramo. Qualquer pessoa pode pedir a
          remoção pelo link “Remover este estabelecimento”, no próprio perfil, sem criar conta: o
          perfil sai da vitrine na hora. Se o estabelecimento já tiver assumido o perfil, o pedido
          vai para a equipe do Brizu, que responde em até {PRAZO_RESPOSTA_REMOCAO_DIAS} dias.
        </p>

        <p>
          Qualquer pessoa pode denunciar um perfil público pelo link “Denunciar este perfil”, sem
          criar conta. O estabelecimento não fica sabendo quem denunciou. A denúncia é guardada por
          até {RETENCAO_DENUNCIA_MESES} meses depois de encerrada; o contato de quem denunciou, só
          com autorização, por até {RETENCAO_CONTATO_DENUNCIA_DIAS} dias depois de encerrada (ou{" "}
          {RETENCAO_DENUNCIA_MESES} meses após o envio, se não for encerrada).
        </p>

        <h2>6. Retenção</h2>
        <p>
          Seus dados de cadastro e de agendamento ficam guardados pelo tempo necessário para prestar
          o serviço e cumprir as obrigações legais.
        </p>
        <p>
          A Sofia, a assistente que atende pelo WhatsApp das lojas, guarda algumas informações por
          prazos fixos. Passado o prazo, elas são apagadas automaticamente, todos os dias:
        </p>
        <ul>
          {prazosAgrupados().map((grupo) => (
            <li key={grupo.dias} data-prazo-dias={grupo.dias}>
              <strong>{prazoEmPalavras(grupo.dias)}:</strong>{" "}
              {juntarComE(grupo.itens.map((i) => i.paraOCliente))}.
            </li>
          ))}
        </ul>
        <p>
          Você não precisa esperar esses prazos. Em “Excluir minha conta”, no seu perfil, a sua
          conta no Brizu é apagada na hora. Para apagar o que uma loja guarda sobre você, peça no
          perfil, em “Seus dados nas lojas”: o pedido mostra a data até quando a loja tem de apagar
          ou explicar o que precisa manter por lei. O que a lei manda guardar depois disso fica só
          pelo prazo que o seu perfil mostra.
        </p>

        <h2>7. Cookies</h2>
        <p>
          Usamos cookies essenciais, necessários para o site funcionar (por exemplo, manter você
          conectado e lembrar suas escolhas). Eles não podem ser desligados.
        </p>
        <p>
          Cookies de análise só são usados nas páginas institucionais do site (início, planos,
          funcionalidades, blog, busca, ajuda e páginas legais), e só se você clicar em
          &quot;Aceitar&quot; no aviso de cookies. Nesse caso carregamos o Google Tag Manager, que
          pode ativar o Google Analytics para medir de forma agregada como o site é usado (páginas
          visitadas, origem do acesso, tipo de aparelho). Eles nunca rodam no painel da loja, na
          área do cliente, no agendamento, em convites, na troca de senha nem no pagamento, e não os
          usamos para publicidade. Se você escolher &quot;Só os essenciais&quot;, nenhum script de
          análise é carregado, e se tinha aceitado antes apagamos os cookies de análise. Sua escolha
          vale por 12 meses e pode ser mudada a qualquer momento em &quot;Preferências de
          cookies&quot;, no rodapé do site.
        </p>

        <p>
          No agendamento, contamos quantas vezes cada passo foi alcançado, por empresa e por dia,
          para quem cuida da empresa saber onde as pessoas desistem. Essa contagem não usa cookie e
          não identifica ninguém: não guardamos IP, navegador nem dado pessoal junto dela. O IP é
          usado só de forma embaralhada e temporária, para barrar abuso.
        </p>
        <p>
          No site, também contamos, por dia, quantas vezes a parte para negócios da página inicial e
          a página de planos foram vistas, quantas vezes o cadastro de empresa foi começado e,
          quando a visita vem de um link nosso, de qual rede social ou buscador ela veio. Essa
          contagem não usa cookie, não guarda nada no seu aparelho e não identifica ninguém. O IP é
          usado só de forma embaralhada e temporária, para barrar abuso. Os totais são apagados
          depois de 13 meses.
        </p>

        <h2 id="google">8. Integração com o Google (Agenda e Contatos)</h2>
        <p>
          A integração com o Google é opcional e só é ativada quando o dono da loja ou o
          profissional clica em &quot;Conectar com Google&quot; e autoriza na tela do próprio
          Google. Pedimos somente estas permissões:
        </p>
        <ul>
          <li>
            <strong>Identificação (openid e e-mail):</strong> para saber qual conta Google foi
            conectada e mostrá-la no painel.
          </li>
          <li>
            <strong>Eventos da Agenda (calendar.events):</strong> para criar, atualizar e apagar na
            sua Agenda do Google os horários marcados no Brizu, e para ler os eventos da agenda
            escolhida e não oferecer aos clientes horários em que você já está ocupado.
          </li>
          <li>
            <strong>Contatos (contacts):</strong> para salvar nos seus Contatos do Google os
            clientes da sua loja (nome, telefone e e-mail) e mantê-los atualizados. Lemos a lista de
            contatos apenas para encontrar os contatos que o próprio Brizu criou (identificados por
            uma marca do Brizu) e não duplicá-los. Os seus outros contatos não são copiados nem
            guardados pelo Brizu.
          </li>
        </ul>
        <p>
          <strong>O que guardamos:</strong> as chaves de acesso fornecidas pelo Google, sempre
          criptografadas; o e-mail da conta conectada; os identificadores dos eventos e contatos
          criados pelo Brizu; e os períodos ocupados da agenda, usados só para calcular a
          disponibilidade.
        </p>
        <p>
          <strong>O que não fazemos:</strong> não vendemos, não alugamos e não compartilhamos dados
          do Google com terceiros; não usamos esses dados para publicidade; não os usamos para
          treinar modelos de inteligência artificial; e nenhuma pessoa da nossa equipe os lê, salvo
          com sua autorização para suporte, por exigência legal ou para investigar abuso e
          segurança.
        </p>
        <p>
          <strong>Como desconectar:</strong> no painel do Brizu, em Profissionais, no quadro Google
          Agenda, clique em Desconectar. O Brizu revoga o acesso junto ao Google e, com a
          confirmação do Google, apaga as chaves e os períodos ocupados guardados. Se o Google não
          confirmar naquele momento, nada é apagado e o painel avisa para tentar de novo. Você
          também pode remover o acesso a qualquer momento em{" "}
          <a href="https://myaccount.google.com/permissions" rel="noopener noreferrer">
            myaccount.google.com/permissions
          </a>
          .
        </p>
        <p>
          O uso e a transferência, para qualquer outro aplicativo, das informações recebidas das
          APIs do Google pelo Brizu seguem a{" "}
          <a
            href="https://developers.google.com/terms/api-services-user-data-policy"
            rel="noopener noreferrer"
          >
            Política de Dados do Usuário dos Serviços de API do Google
          </a>
          , incluindo os requisitos de Uso Limitado.
        </p>

        <h2>9. Contato</h2>
        <p>Encarregado pelo Tratamento de Dados (DPO): {MARCA.emailContato}.</p>
      </div>
    </PublicLayout>
  );
}
