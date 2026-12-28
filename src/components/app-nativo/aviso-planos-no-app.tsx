/** No iPhone não se cita o site; no Android ele é citado, sem link nem endereço clicável. */
export function FraseDoPlanoNoApp() {
  return (
    <>
      <span className="so-iphone">
        Não é possível contratar nem mudar de plano pelo aplicativo.
      </span>
      <span className="so-android">
        Para escolher um plano, acesse o site do Brizu pelo navegador.
      </span>
    </>
  );
}

/**
 * Aparece só dentro do app nativo (classe .so-app, src/styles.css), onde a
 * compra de planos não é oferecida (regra das lojas — src/lib/infra/app-nativo.ts).
 * Texto neutro: sem link nem convite para pagar fora do app (Apple 3.1.1).
 */
export function AvisoPlanosNoApp({ className = "" }: { className?: string }) {
  return (
    <div
      role="note"
      className={`so-app rounded-lg border border-border bg-muted/40 p-6 text-center text-sm text-muted-foreground ${className}`}
    >
      <FraseDoPlanoNoApp />
    </div>
  );
}
