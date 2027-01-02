"use client";
import { useFormStatus } from "react-dom";

export function SubmitButton({ children, busy, className, disabled }: {
  children: React.ReactNode; busy: string; className?: string; disabled?: boolean;
}) {
  const { pending } = useFormStatus();
  return <button className={className} disabled={disabled || pending}>{pending ? busy : children}</button>;
}
