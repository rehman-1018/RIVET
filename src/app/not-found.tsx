import Link from 'next/link';
import { ArrowLeft, Compass, LayoutDashboard, Search } from 'lucide-react';
import { Wordmark } from '@/components/Logo';

export default function NotFoundPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-12 text-ink">
      <div className="panel w-full max-w-lg border-t-2 border-t-cobalt p-7 sm:p-9">
        <div className="flex items-center justify-between gap-3">
          <Link href="/dashboard" aria-label="RIVET Home">
            <Wordmark adaptive />
          </Link>
          <span className="rounded-full border border-cobalt/35 bg-cobalt/10 px-3 py-1 font-mono text-[11px] font-bold text-cobalttext">
            404
          </span>
        </div>

        <h1 className="mt-6 text-[24px] font-extrabold tracking-tight text-ink sm:text-[28px]">
          Page not found
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-slate">
          The page or store link you requested does not exist, may have expired, or was moved.
          Use one of the verified destinations below to continue.
        </p>

        <div className="mt-6 grid gap-2.5 sm:grid-cols-2">
          <Link href="/dashboard" className="btn justify-center">
            <LayoutDashboard className="h-4 w-4" aria-hidden />
            Command Center
          </Link>
          <Link href="/portal/track" className="btn-ghost justify-center">
            <Search className="h-4 w-4" aria-hidden />
            Track Feedback ID
          </Link>
          <Link href="/portal" className="btn-ghost justify-center">
            <Compass className="h-4 w-4" aria-hidden />
            Customer Portal
          </Link>
          <Link href="/login" className="btn-ghost justify-center">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Sign In
          </Link>
        </div>
      </div>
    </main>
  );
}
