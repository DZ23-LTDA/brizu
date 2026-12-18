/**
 * Telefone num lugar só (correção 6 do diagnóstico de desemaranho).
 *
 * Cada função abaixo é UMA das regras que já existiam espalhadas pelo código,
 * com o mesmo comportamento de antes (o teste de equivalência
 * `tests/unit/phone-equivalencia.test.ts` compara cada uma com a versão
 * antiga). Mudanças de comportamento decididas depois ficam marcadas na
 * própria função (login por WhatsApp e gancho de avaliações, 2026-12-02).
 */

/**
 * Forma canônica do telefone da ficha (F23, migração 20261124002390): DDD +
 * número, 10 ou 11 dígitos, sem 55 nem "+". Espelho de
 * private.brizu_cadastro_fone_nacional + private.brizu_fone_nacional_valido:
 * tira o que não é dígito, tira o 55 quando sobram 10 ou 11, põe o nono dígito
 * no celular antigo que chega sem ele (10 dígitos, o 3º de 6 a 9; R49) e só
 * aceita número do Brasil (DDD sem zero; celular 9 + 8 dígitos; fixo 2 a 5 + 7).
 * Celular antigo sem o nono dígito (8 dígitos depois do DDD começando em 6 a 9)
 * ganha o 9; fixo começa em 2 a 5. O rádio (SME, prefixo 7) foi absorvido pelo
 * celular (SMP) e também ganhou o 9: DD7xxxxxxx é celular sem o 9 (R49).
 * "+" com DDI que não é o 55 é estrangeiro, nunca DDD ("+7 999 123 4567" não é
 * DDD 79). Fora do padrão: null. A lista de casos é a mesma do banco
 * (tests/fixtures/telefones-canonicos.json).
 */
export function telefoneNacional(valor: string | null | undefined): string | null {
  const digitos = soDigitos(valor);
  if ((valor ?? "").trim().startsWith("+") && !digitos.startsWith("55")) return null;
  const semDdi = /^55\d{10,11}$/.test(digitos) ? digitos.slice(2) : digitos;
  const nacional = semDdi.replace(/^([1-9]{2})([6-9]\d{7})$/, "$19$2");
  return /^[1-9]{2}(9\d{8}|[2-5]\d{7})$/.test(nacional) ? nacional : null;
}

/** Mensagem para quem digita um telefone fora do padrão (decisão Q1 da F23). */
export const MENSAGEM_TELEFONE_INVALIDO = "Use um telefone do Brasil com DDD.";

/**
 * Destino do WhatsApp a partir do telefone da ficha, a regra ÚNICA de todo
 * envio para cliente (F23, migração 20261124002390): a ficha guarda a forma
 * nacional e o envio põe o 55. Só número do Brasil válido recebe mensagem;
 * ficha fora do padrão (estrangeira com "+", sem dígito, malformada) devolve
 * null e quem chama PULA o envio e registra o motivo, nunca "conserta" o
 * número (decisão do orquestrador, 2026-12-10: "+7 999 123 4567" com um 55
 * na frente iria para um brasileiro de DDD 79).
 */
export function paraEnvioWhatsApp(valor: string | null | undefined): string | null {
  const nacional = telefoneNacional(valor);
  return nacional ? `55${nacional}` : null;
}

/** Motivo registrado quando um envio é pulado por telefone fora do padrão. */
export const MOTIVO_TELEFONE_FORA_DO_PADRAO = "telefone_fora_do_padrao";

/** Só os dígitos (nulo ou vazio vira ""). */
export function soDigitos(valor: string | null | undefined): string {
  return (valor ?? "").replace(/\D/g, "");
}

/**
 * Telefone mascarado para registro e tela (nunca o número inteiro): DDI e DDD
 * à mostra, o resto escondido menos os 4 últimos. "5561987654321" vira
 * "+55 61 •••••-4321"; "556133334444" vira "+55 61 ••••-4444". Fora do
 * formato 55 + DDD + 8 ou 9 dígitos, só os 4 últimos: "••••-1234".
 */
export function mascararTelefone(valor: string | null | undefined): string {
  const bruto = soDigitos(valor);
  if (!bruto) return "";
  // nacional (DDD + 8 ou 9 dígitos) sem o DDI e sem "+": mostra como brasileiro
  const nacional = !(valor ?? "").trim().startsWith("+") && bruto.length <= 11;
  const d = nacional && bruto.length >= 10 ? `55${bruto}` : bruto;
  const fim = d.slice(-4);
  if (/^55\d{10,11}$/.test(d)) {
    return `+55 ${d.slice(2, 4)} ${"•".repeat(d.length - 8)}-${fim}`;
  }
  return `••••-${fim}`;
}

/**
 * Tira o número do texto (mensagem de erro, por exemplo) antes de gravar.
 * Não depende do formato: junta cada trecho de dígitos separados por até 3
 * sinais que não são letra ("+55 (61) 98765-4321", "0055/61/98765/4321",
 * "061987654321", "x5561987654321@s.whatsapp.net"...) e, se os dígitos do
 * trecho contêm os 8 últimos do número, troca o trecho inteiro pela máscara.
 */
export function semTelefone(texto: string, telefone: string): string {
  const bruto = soDigitos(telefone);
  if (bruto.length < 8) return texto;
  const mascara = mascararTelefone(bruto);
  const finais = bruto.slice(-8);
  return texto.replace(/\d(?:[^\p{L}\d]{0,3}\d)*/gu, (trecho) =>
    soDigitos(trecho).includes(finais) ? mascara : trecho,
  );
}

/**
 * Telefone do login por WhatsApp, a MESMA regra na tela e no servidor
 * (decisão do orquestrador, 2026-12-02): DDI 55 pelo TAMANHO, como a lista de
 * espera e a avaliação: menos de 10 dígitos é recusado (null); 10 ou 11
 * dígitos ganham o 55 (inclusive o DDD 55, do RS, digitado sem DDI, que antes
 * ficava com 11 dígitos e era recusado); 12 ou mais começando com 55 ficam
 * como vieram. 12 ou mais que NÃO começam com 55 seguem a regra antiga do
 * login (55 na frente): o telefone é a identidade da conta
 * (wa_<telefone>@dz23.local), e quem já entrou assim não pode ficar sem
 * acesso. Nenhuma identidade que a regra antiga aceitava muda.
 */
export function telefoneLoginBR(valor: string | null | undefined): string | null {
  const digitos = (valor || "").replace(/\D/g, "");
  if (digitos.length < 10) return null;
  if (digitos.length <= 11) return `55${digitos}`;
  return digitos.startsWith("55") ? digitos : `55${digitos}`;
}

/**
 * Telefone para o contato do Google (formato +DDI…): com "+" digitado,
 * respeita o país; 12 ou mais dígitos começando com 55 viram +55…; 10 ou 11
 * dígitos com DDD brasileiro (dois dígitos de 1 a 9) ganham +55; o resto vai
 * como foi digitado (sem espaços nas pontas). Sem dígitos: null.
 */
export function paraContatoGoogle(valor: string | null | undefined): string | null {
  const bruto = (valor ?? "").trim();
  const digitos = soDigitos(bruto);
  if (!digitos) return null;
  if (bruto.startsWith("+")) return `+${digitos}`;
  if (digitos.length >= 12 && digitos.startsWith("55")) return `+${digitos}`;
  // DDD brasileiro: dois dígitos de 1 a 9 (11 a 99, sem zero).
  if ((digitos.length === 10 || digitos.length === 11) && /^[1-9][1-9]/.test(digitos)) {
    return `+55${digitos}`;
  }
  return bruto;
}
