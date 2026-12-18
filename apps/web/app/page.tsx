import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-start justify-center gap-6 px-6">
      <p className="text-sm font-semibold uppercase tracking-widest text-primary">ClickThrough</p>
      <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
        Turn any video into a conversation.
      </h1>
      <p className="text-lg text-muted-foreground">
        Add questions, buttons, forms and branching paths on top of your videos, share a link, and
        see exactly what each viewer watched, answered and clicked.
      </p>
      <div className="flex gap-3">
        <Link href="/signup" className={buttonVariants({ size: 'lg' })}>
          Start free trial
        </Link>
        <Link href="/login" className={buttonVariants({ size: 'lg', variant: 'outline' })}>
          Sign in
        </Link>
      </div>
    </main>
  );
}
