import {
  forwardRef,
  useState,
  useEffect,
  useRef,
  useImperativeHandle,
  type ComponentProps,
} from "react";
import { Eye, EyeOff, AlertTriangle, Check, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { SENHA_NOVA_MINIMA } from "@/lib/conta/senha-nova";
import { cn } from "@/lib/utils";

type Strength = "weak" | "medium" | "strong";

function scorePassword(pw: string): {
  score: Strength;
  checks: { len: boolean; upper: boolean; num: boolean; sym: boolean };
} {
  const checks = {
    len: pw.length >= SENHA_NOVA_MINIMA,
    upper: /[A-Z]/.test(pw) && /[a-z]/.test(pw),
    num: /\d/.test(pw),
    sym: /[^A-Za-z0-9]/.test(pw),
  };
  const passed = Object.values(checks).filter(Boolean).length;
  const score: Strength = passed >= 4 ? "strong" : passed >= 2 ? "medium" : "weak";
  return { score, checks };
}

interface PasswordInputProps extends Omit<ComponentProps<typeof Input>, "type"> {
  /** Show password-strength meter (only useful for new passwords). */
  showStrength?: boolean;
  /** Internal class for the wrapping div. */
  wrapperClassName?: string;
}

/**
 * Campo de senha premium do DZ23 (compartilhado por Barber e Beleza):
 *  - alternância Mostrar/Ocultar senha, alcançável por teclado e anunciada por
 *    leitor de tela (`aria-label` + `aria-pressed`);
 *  - aviso de Caps Lock com `aria-live`;
 *  - medidor de força opcional para senhas novas.
 *
 * A11Y-001: o botão tinha `tabIndex={-1}`, o que o tornava inalcançável por
 * teclado — quem não usa mouse não conseguia revelar a senha digitada.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput(
    {
      showStrength = false,
      wrapperClassName,
      className,
      onChange,
      onKeyDown,
      onKeyUp,
      onBlur,
      ...rest
    },
    ref,
  ) {
    const [visible, setVisible] = useState(false);
    const [capsOn, setCapsOn] = useState(false);
    const [value, setValue] = useState<string>(
      typeof rest.defaultValue === "string" ? rest.defaultValue : "",
    );
    const inner = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => inner.current as HTMLInputElement);

    useEffect(() => {
      function detect(e: KeyboardEvent) {
        if (typeof e.getModifierState === "function") setCapsOn(e.getModifierState("CapsLock"));
      }
      window.addEventListener("keydown", detect);
      window.addEventListener("keyup", detect);
      return () => {
        window.removeEventListener("keydown", detect);
        window.removeEventListener("keyup", detect);
      };
    }, []);

    const { score, checks } = scorePassword(value);
    const barColor =
      score === "strong"
        ? "bg-status-sucesso"
        : score === "medium"
          ? "bg-status-aviso"
          : "bg-destructive";
    const barWidth =
      score === "strong" ? "w-full" : score === "medium" ? "w-2/3" : value ? "w-1/3" : "w-0";

    return (
      <div className={cn("space-y-1.5", wrapperClassName)}>
        <div className="relative">
          <Input
            ref={inner}
            type={visible ? "text" : "password"}
            // em tela de toque o botão do olho tem 44 px: o texto para antes dele
            className={cn("pr-10 any-pointer-coarse:pr-12", className)}
            onChange={(e) => {
              setValue(e.target.value);
              onChange?.(e);
            }}
            onKeyDown={(e) => {
              if (typeof e.getModifierState === "function")
                setCapsOn(e.getModifierState("CapsLock"));
              onKeyDown?.(e);
            }}
            onKeyUp={(e) => {
              if (typeof e.getModifierState === "function")
                setCapsOn(e.getModifierState("CapsLock"));
              onKeyUp?.(e);
            }}
            onBlur={(e) => {
              setCapsOn(false);
              onBlur?.(e);
            }}
            {...rest}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            className={cn(
              "absolute right-1.5 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
              // em tela de toque, botão de verdade com 44 px (sem área invisível
              // sobre o campo, que roubaria o toque de quem edita o texto)
              "any-pointer-coarse:right-0 any-pointer-coarse:h-11 any-pointer-coarse:w-11",
            )}
            aria-label={visible ? "Ocultar senha" : "Mostrar senha"}
            aria-pressed={visible}
            data-testid="toggle-password-visibility"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>

        {capsOn && (
          <p
            role="status"
            aria-live="polite"
            data-testid="caps-lock-warning"
            className="flex items-center gap-1.5 text-xs font-medium text-status-aviso-fg"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            Caps Lock está ativado
          </p>
        )}

        {showStrength && value.length > 0 && (
          <div className="space-y-1.5" data-testid="password-strength">
            <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={cn(
                  "h-full transition-[color,background-color,border-color,box-shadow,opacity,transform]",
                  barColor,
                  barWidth,
                )}
              />
            </div>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {[
                ["len", `${SENHA_NOVA_MINIMA}+ caracteres`],
                ["upper", "Maiúscula e minúscula"],
                ["num", "Número"],
                ["sym", "Símbolo"],
              ].map(([k, label]) => {
                const ok = checks[k as keyof typeof checks];
                return (
                  <li
                    key={k}
                    className={cn("flex items-center gap-1", ok && "text-status-sucesso-fg")}
                  >
                    {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                    {label}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    );
  },
);
