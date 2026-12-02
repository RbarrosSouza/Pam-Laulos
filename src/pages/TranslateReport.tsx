import { Link } from 'react-router-dom'
import { ExternalLink } from 'lucide-react'
import { SeamatyUploader } from '@/components/seamaty/SeamatyUploader'

export function TranslateReport() {
  return (
    <section className="mx-auto w-full max-w-[860px]" aria-labelledby="translate-report-title">
      <header className="mb-4 flex items-center justify-between gap-4 border-b border-[hsl(var(--border))] pb-2">
        <div>
          <h1 id="translate-report-title" className="text-xl font-bold tracking-tight">Traduzir laudo</h1>
          <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">Seamaty · hemograma e bioquímica</p>
        </div>
        <Link to="/upload-exames" className="inline-flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]">
          <ExternalLink size={13} aria-hidden="true" />Página própria
        </Link>
      </header>
      <SeamatyUploader />
    </section>
  )
}
