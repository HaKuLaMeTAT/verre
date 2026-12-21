import { cn } from "~/lib/utils";

export function VerreMark({ className }: { className?: string }) {
  return <img src="/favicon.svg" alt="" aria-hidden draggable={false} className={cn("shrink-0", className)} />;
}
