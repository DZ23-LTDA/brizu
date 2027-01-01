/**
 * Páginas da saída dos lembretes por e-mail (R62, F2 da 3275). HTML puro, sem JavaScript, para abrir em
 * qualquer leitor de e-mail e navegador. O texto é fixo: nenhum dado da pessoa nem do token entra nele
 * (o token não é refletido na resposta).
 */

export const CABECALHOS_DA_SAIDA = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // o token está na URL: nada de referer para outro site
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
} as const;

function pagina(
  titulo: string,
  corpo: string,
  status: number,
  extras: Record<string, string> = {},
): Response {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${titulo} | Brizu</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;background:#f6f5f8;color:#1d1b22;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
main{max-width:440px;width:100%;background:#fff;border-radius:16px;padding:28px;box-shadow:0 4px 24px #0000000f}
h1{font-size:1.25rem;margin:0 0 12px}p{line-height:1.5;color:#4a4652;margin:0 0 16px}
button{width:100%;padding:14px;border:0;border-radius:10px;background:#6d28d9;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid #1d1b22;outline-offset:2px}
@media (prefers-color-scheme:dark){body{background:#141217;color:#f1eff5}main{background:#1f1c24}p{color:#c9c4d3}button{background:#8b5cf6}}
</style></head><body><main>${corpo}</main></body></html>`;
  return new Response(html, { status, headers: { ...CABECALHOS_DA_SAIDA, ...extras } });
}

/** O que a pessoa vê ao abrir o link: só explica e oferece o botão; abrir não muda nada. */
export function paginaDeConfirmacao(): Response {
  return pagina(
    "Lembretes por e-mail",
    `<h1>Parar de receber lembretes por e-mail?</h1>
<p>Ao confirmar, o Brizu deixa de enviar a você lembretes de agendamento por e-mail. Você continua podendo receber por WhatsApp. Seus agendamentos não são cancelados.</p>
<form method="post"><button type="submit">Parar de receber por e-mail</button></form>`,
    200,
  );
}

/** A mesma resposta para token que existe e que não existe. */
export function paginaDePronto(): Response {
  return pagina(
    "Pronto",
    `<h1>Pronto</h1>
<p>Você não vai mais receber lembretes de agendamento por e-mail. Seus agendamentos continuam como estavam.</p>`,
    200,
  );
}

export function paginaDeTenteDeNovo(): Response {
  return pagina(
    "Tente de novo",
    `<h1>Não foi possível agora</h1>
<p>Tente o mesmo link daqui a pouco.</p>`,
    503,
  );
}

/** Limite por IP estourado (o botão do e-mail chega de IPs compartilhados): a pessoa pode repetir depois. */
export function paginaDeMuitosPedidos(segundos?: number): Response {
  return pagina(
    "Tente de novo",
    `<h1>Muitos pedidos agora</h1>
<p>Tente o mesmo link daqui a pouco.</p>`,
    429,
    segundos ? { "retry-after": String(Math.ceil(segundos)) } : {},
  );
}

/** Link cortado (formato errado): o formato não diz se o token existe, e a pessoa não pode achar que saiu. */
export function paginaDeLinkIncompleto(): Response {
  return pagina(
    "Link incompleto",
    `<h1>Este link está incompleto</h1>
<p>Abra o e-mail e toque no link de novo.</p>`,
    400,
  );
}
