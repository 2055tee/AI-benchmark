"use client";
import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { VENDOR_LABEL, type Vendor } from "@/config/models";

export const VENDOR_COLOR: Record<Vendor, string> = { openai: "#10a37f", anthropic: "#d97757", gemini: "#4285f4", bytedance: "#e6466e" };

export function VendorChip({ vendor, small }: { vendor: Vendor; small?: boolean }) {
  const c = VENDOR_COLOR[vendor];
  return (
    <span className={`chip ${small ? "!px-1.5 !py-0 !text-[11px]" : ""}`} style={{ borderColor: c + "66", color: c, background: c + "14" }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {VENDOR_LABEL[vendor]}
    </span>
  );
}

export function NAChip({ title }: { title?: string }) {
  return (
    <span title={title ?? "Not production-fit: this vendor has no model for this stage"} className="chip border-line bg-panel2 text-slate-500 line-through-none">
      N/A — not production-fit
    </span>
  );
}

const STATUS_STYLE: Record<string, string> = {
  pending: "border-line text-slate-400 bg-panel2",
  running: "border-sky-700 text-sky-300 bg-sky-950/50 animate-pulse",
  success: "border-emerald-800 text-emerald-300 bg-emerald-950/40",
  reused: "border-violet-800 text-violet-300 bg-violet-950/40",
  failed: "border-red-800 text-red-300 bg-red-950/40",
  refused: "border-orange-800 text-orange-300 bg-orange-950/40",
  blocked: "border-line text-slate-400 bg-[#14161d]",
  cancelled: "border-line text-slate-500 bg-panel2",
  completed: "border-emerald-800 text-emerald-300 bg-emerald-950/40",
  planned: "border-line text-slate-400 bg-panel2",
  aborted_budget: "border-red-800 text-red-300 bg-red-950/40",
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={`chip ${STATUS_STYLE[status] ?? STATUS_STYLE.pending}`}>{status === "aborted_budget" ? "budget abort" : status}</span>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Skeleton({ className = "h-24" }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

export function LoadingBlock({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-16" />
      ))}
    </div>
  );
}

export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 border-red-900/70 p-4 text-sm text-red-300">
      <span>Something went wrong: {message}</span>
      {retry && (
        <button className="btn btn-sm" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-2 px-6 py-12 text-center">
      <div className="text-base font-medium text-white">{title}</div>
      {body && <div className="max-w-md text-sm text-muted">{body}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Drawer({ open, onClose, title, children, width = "max-w-xl" }: { open: boolean; onClose: () => void; title: string; children: ReactNode; width?: string }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className={`relative flex h-full w-full ${width} flex-col border-l border-line bg-panel shadow-2xl`}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="card relative max-h-[90vh] w-full max-w-2xl overflow-y-auto p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">{title}</h2>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="card p-4">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-white">{value}</div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad"; children: ReactNode }) {
  const t = tone === "warn" ? "border-amber-800/70 bg-amber-950/30 text-amber-200" : tone === "bad" ? "border-red-900/70 bg-red-950/30 text-red-300" : "border-line bg-panel2/60 text-slate-300";
  return <div className={`rounded-lg border px-3 py-2 text-sm ${t}`}>{children}</div>;
}
