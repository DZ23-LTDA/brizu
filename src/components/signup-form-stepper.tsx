import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { motion, AnimatePresence } from "framer-motion";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { signupSchema, type SignupInput } from "@/lib/validation";
import { useHydrated } from "@/hooks/use-hydrated";

export function SignupFormStepper({
  onSubmit,
  submitting,
}: {
  onSubmit: (data: SignupInput) => void;
  submitting: boolean;
}) {
  const hydrated = useHydrated();
  const [step, setStep] = useState(1);

  const {
    register,
    handleSubmit,
    trigger,
    formState: { errors },
  } = useForm<SignupInput>({
    resolver: zodResolver(signupSchema),
    mode: "onChange",
  });

  const next = async () => {
    const isValid = await trigger(
      step === 1 ? ["shopName", "phone"] : ["contactName", "email", "password"],
    );
    if (isValid) setStep(2);
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      <Progress
        value={step === 1 ? 50 : 100}
        aria-label="Progresso do cadastro"
        className="h-1 mb-6"
      />
      <AnimatePresence mode="wait">
        {!hydrated ? null : step === 1 ? (
          <motion.div
            key="step1"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="space-y-4">
              <div>
                <Label htmlFor="shopName" className="text-foreground font-bold">
                  Nome da empresa
                </Label>
                <Input
                  id="shopName"
                  {...register("shopName")}
                  placeholder="Minha Empresa"
                  className="bg-background border-border text-foreground placeholder:text-muted-foreground/60 focus:ring-gold"
                />
                {errors.shopName && (
                  <p className="text-xs text-red-700 dark:text-red-400">
                    {errors.shopName.message}
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="phone" className="text-foreground font-bold">
                  Seu WhatsApp
                </Label>
                <Input
                  id="phone"
                  {...register("phone")}
                  placeholder="(00) 90000-0000"
                  className="bg-background border-border text-foreground placeholder:text-muted-foreground/60 focus:ring-gold"
                />
                {errors.phone && (
                  <p className="text-xs text-red-700 dark:text-red-400">{errors.phone.message}</p>
                )}
              </div>
            </div>
            <Button
              type="button"
              onClick={next}
              className="w-full mt-6 bg-gold text-[#141B2D] hover:bg-gold/90 font-black uppercase tracking-widest shadow-lg shadow-gold/20"
            >
              Próximo Passo
            </Button>
          </motion.div>
        ) : (
          <motion.div
            key="step2"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="space-y-4">
              <div>
                <Label htmlFor="contactName">Seu Nome</Label>
                <Input id="contactName" {...register("contactName")} placeholder="Seu nome" />
              </div>
              <div>
                <Label htmlFor="email">E-mail</Label>
                <Input id="email" {...register("email")} type="email" placeholder="seu@email.com" />
              </div>
              <div>
                <Label htmlFor="password">Senha</Label>
                <Input
                  id="password"
                  {...register("password")}
                  type="password"
                  placeholder="••••••••"
                />
              </div>
            </div>
            <Button
              type="submit"
              disabled={submitting}
              className="w-full mt-6 bg-gold text-gold-foreground font-black uppercase"
            >
              {submitting ? "Criando..." : "Criar Conta Grátis"}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </form>
  );
}
