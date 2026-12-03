/**
 * Telefone num lugar só (correção 6 do diagnóstico de desemaranho).
 *
 * Cada função abaixo é UMA das regras que já existiam espalhadas pelo código,
 * com o mesmo comportamento de antes (o teste de equivalência
 * `tests/unit/phone-equivalencia.test.ts` compara cada uma com a versão
 * antiga). Mudanças de comportamento decididas depois ficam marcadas na
 * própria função (login por WhatsApp e gancho de avaliações, 2026-12-02).
 */

/** Só os dígitos (nulo ou vazio vira ""). */
export function soDigitos(valor: string | null | undefined): string {
  return (valor ?? "").replace(/\D/g, "");
}

/**
 * DDI 55 pelo TAMANHO (lista de espera e pedido de avaliação): menos de 10
 * dígitos é inválido (null); 10 ou 11 dígitos ganham o 55; 12 ou mais ficam
 * como vieram (já teriam o DDI). Contrato string estrito, como antes: nulo
 * lança TypeError (quem chama passa `?? ""` ou só chama com telefone).
 */
export function comDdi55PeloTamanho(valor: string): string | null {
  const digitos = valor.replace(/\D/g, "");
  if (digitos.length < 10) return null;
  return digitos.length <= 11 ? `55${digitos}` : digitos;
}

/**
 * Envio de mensagem de avaliação (gancho de cron e resposta da avaliação na
 * tela): só número brasileiro válido, isto é, 55 + DDD + 8 ou 9 dígitos (12
 * ou 13 dígitos começando com 55) depois do 55 pelo tamanho. O resto
 * (estrangeiro, malformado, curto): null, e quem chama pula o envio.
 */
export function telefoneEnvioBR(valor: string): string | null {
  const comDdi = comDdi55PeloTamanho(valor);
  return comDdi && /^55\d{10,11}$/.test(comDdi) ? comDdi : null;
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
