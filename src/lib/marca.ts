/**
 * Marca do produto: Brizu by DZ23.
 *
 * Fonte única de nome, domínio e cores. A identidade é a do protótipo aprovado
 * (projects/brizu-prototipo: css/brizu.css, icons/, manifest.webmanifest).
 *
 * Domínio: o endereço principal é https://brizu.com.br (sem www). O servidor
 * redireciona www.brizu.com.br para ele (src/server.ts). Os domínios antigos
 * (dz23barber.com.br, dz23beleza.com.br) saem de operação e, no máximo, ganham
 * redirecionamento 301 para cá — isso é feito no proxy, não neste app.
 */
export const MARCA = {
  nome: "Brizu",
  nomeCompleto: "Brizu by DZ23",
  slogan: "Beleza, estética e bem-estar perto de você",
  dominio: "brizu.com.br",
  origem: "https://brizu.com.br",
  hostWww: "www.brizu.com.br",
  emailContato: "contato@brizu.com.br",
  /** WhatsApp do atendimento (canal real da DZ23, informado pelo dono em 2026-11-23). */
  whatsappSuporte: "5561981003000",
  whatsappSuporteExibicao: "+55 61 98100-3000",
  /** Identificador do app de celular (Android e iOS). */
  appId: "br.com.brizu.app",
  cores: {
    marinho: "#141B2D",
    coral: "#FF6B57",
    coralEscuro: "#E2503D",
    creme: "#F7F4EF",
  },
} as const;

/**
 * Empresa responsável (controladora dos dados, LGPD art. 5º, VI).
 * Fonte: comprovante de inscrição no CNPJ emitido em 14/11/2026 (situação ATIVA).
 */
export const EMPRESA = {
  razaoSocial: "LEANDRO MARCOS PRADO LTDA",
  nomeFantasia: "DZ23",
  cnpj: "64.339.333/0001-22",
  endereco: "Quadra 71, Conjunto B, Lote 28, Parque da Barragem Setor 09",
  cidadeUf: "Águas Lindas de Goiás — GO",
  cep: "72925-009",
} as const;
