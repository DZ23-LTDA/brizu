/**
 * Links de contato direto da página pública da loja (perfil Vitrine): WhatsApp,
 * ligação e rota no mapa. Só a partir de dados publicados do perfil.
 */
export type ContatoDaLoja = {
  whatsapp: string | null;
  telefone: string | null;
  rota: string | null;
};

type PerfilContato = {
  name?: string | null;
  phone?: string | null;
  address?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

/**
 * Só dígitos; aceita número brasileiro com DDD (10 ou 11) ou já com 55.
 * Ignora ramal ("ramal 2", "r. 2") e o zero de tronco ("061 …").
 */
export function telefoneBrasileiro(valor: string | null | undefined): string | null {
  const semRamal = (valor ?? "").split(/\b(?:ramal|r\.)/i)[0] ?? "";
  const bruto = semRamal.replace(/\D/g, "");
  // 0800, 0300, 0500, 0900 (com ou sem +55): número de serviço, não DDD com
  // zero de tronco
  if (/^(?:55)?0[3589]00/.test(bruto)) return null;
  const digitos = bruto.replace(/^0(?=\d{10,11}$)/, "");
  if (/^55\d{10,11}$/.test(digitos)) return digitos;
  if (/^\d{10,11}$/.test(digitos)) return `55${digitos}`;
  return null;
}

function coordenada(valor: number | null | undefined, limite: number): number | null {
  return typeof valor === "number" && Number.isFinite(valor) && Math.abs(valor) <= limite
    ? valor
    : null;
}

/**
 * O primeiro dos números que é celular (DDD + 9 + 8 dígitos), pronto para o wa.me; null se nenhum
 * serve. A ordem dos argumentos é a preferência: WhatsApp de contato antes do telefone.
 */
export function numeroDoWhatsApp(...numeros: Array<string | null | undefined>): string | null {
  for (const valor of numeros) {
    const numero = telefoneBrasileiro(valor);
    if (numero && /^55\d{2}9\d{8}$/.test(numero)) return numero;
  }
  return null;
}

/** "Rua, bairro, cidade, UF", só com o que a loja preencheu. */
export function enderecoEscrito(perfil: PerfilContato): string {
  return [perfil.address, perfil.neighborhood, perfil.city, perfil.state]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

export function contatosDaLoja(perfil: PerfilContato): ContatoDaLoja {
  const numero = telefoneBrasileiro(perfil.phone);
  // WhatsApp só para celular (DDD + 9 + 8 dígitos)
  const celular = numeroDoWhatsApp(perfil.phone);
  const mensagem = encodeURIComponent(
    `Olá! Vi ${perfil.name ? `o ${perfil.name}` : "vocês"} no Brizu e quero marcar um horário.`,
  );
  const lat = coordenada(perfil.latitude, 90);
  const lng = coordenada(perfil.longitude, 180);
  // (0,0) é valor vazio de cadastro, não endereço: cai no endereço escrito
  const temCoordenada = lat !== null && lng !== null && !(lat === 0 && lng === 0);
  const endereco = enderecoEscrito(perfil);
  const destino = temCoordenada ? `${lat},${lng}` : endereco;
  return {
    whatsapp: celular ? `https://wa.me/${celular}?text=${mensagem}` : null,
    telefone: numero ? `tel:+${numero}` : null,
    rota: destino
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destino)}`
      : null,
  };
}
