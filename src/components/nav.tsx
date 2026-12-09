"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { BarChart3, Clapperboard, FileText, Film, FlaskConical, GitBranch, Home, Menu, Scissors, Settings, Swords, Trophy, X } from "lucide-react";

type NavLink = { href: string; label: string; icon: typeof Home; /** shown indented, under the link above it */ sub?: boolean };
const SECTIONS: { title?: string; links: NavLink[] }[] = [
  {
    links: [
      { href: "/", label: "Dashboard", icon: Home },
      { href: "/briefs", label: "Briefs", icon: FileText },
      { href: "/director", label: "Director pipeline", icon: Film },
      { href: "/editor", label: "Video editor", icon: Scissors, sub: true },
    ],
  },
  {
    // the original 12-stage pipeline, kept working (source snapshot: archive/legacy-pipeline-2026-12-01.zip)
    title: "Legacy pipeline (12 stages)",
    links: [
      { href: "/prompts", label: "Prompt Editor", icon: Clapperboard },
      { href: "/stage-benchmark", label: "Stage Benchmark", icon: FlaskConical },
      { href: "/pipeline", label: "Pipeline Builder", icon: GitBranch },
      { href: "/runs", label: "Runs", icon: BarChart3 },
      { href: "/compare", label: "Compare", icon: Swords },
      { href: "/leaderboard", label: "Leaderboard", icon: Trophy },
    ],
  },
  { links: [{ href: "/settings", label: "Settings", icon: Settings }] },
];

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-1" aria-label="Main">
      {SECTIONS.map((sec, si) => (
        <div key={si} className={si ? "mt-3 flex flex-col gap-1 border-t border-line pt-3" : "flex flex-col gap-1"}>
          {sec.title && <div className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">{sec.title}</div>}
      {sec.links.map(({ href, label, icon: Icon, sub }) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${sub ? "ml-5 py-1.5" : ""} ${active ? "bg-accent/15 text-accent" : "text-slate-300 hover:bg-panel2 hover:text-white"}`}
          >
            <Icon size={16} />
            {label}
          </Link>
        );
      })}
        </div>
      ))}
    </nav>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-screen lg:flex">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-line bg-[#0c0e13] p-4 lg:flex">
        <Brand />
        <div className="mt-6 flex-1 overflow-y-auto">
          <NavList />
        </div>
        <p className="mt-4 text-[11px] leading-snug text-slate-500">Humans are the only judges. Models check images against the script (pass/fail), but never score ads.</p>
      </aside>

      <header className="sticky top-0 z-40 flex items-center justify-between border-b border-line bg-[#0c0e13]/95 px-4 py-3 backdrop-blur lg:hidden">
        <Brand />
        <button className="btn btn-sm" onClick={() => setOpen(true)} aria-label="Open menu">
          <Menu size={16} />
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/70" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-0 h-full w-64 border-l border-line bg-[#0c0e13] p-4">
            <div className="mb-4 flex justify-end">
              <button className="btn btn-sm" onClick={() => setOpen(false)} aria-label="Close menu">
                <X size={16} />
              </button>
            </div>
            <NavList onNavigate={() => setOpen(false)} />
          </div>
        </div>
      )}

      <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <div className="mx-auto max-w-[1500px]">{children}</div>
      </main>
    </div>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-sm font-black text-black">AP</span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold text-white">AdPipe Bench</span>
        <span className="block text-[11px] text-muted">AI ad pipeline benchmark</span>
      </span>
    </Link>
  );
}
