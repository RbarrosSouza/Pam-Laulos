import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ArrowRight, CheckCircle2, Download, FileUp, Languages, Loader2, RotateCcw, Send } from 'lucide-react'
import { callDocumentService } from '@/hooks/useExamDocuments'
import { loadPdfJs, translateSeamatyFile, type TranslatedReport } from '@/lib/seamaty-translation/browser'
import './seamaty-uploader.css'

type Stage =
  | { kind: 'idle' }
  | { kind: 'translating'; name: string }
  | { kind: 'ready'; report: TranslatedReport }
  | { kind: 'sending'; report: TranslatedReport }
  | { kind: 'sent'; report: TranslatedReport; documentId: string; duplicate: boolean }
  | { kind: 'error'; message: string }

function isPdf(file: File) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

function PdfPreview({ bytes }: { bytes: Uint8Array }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    const target = host.current
    if (!target) return
    target.replaceChildren()
    void (async () => {
      const pdfjs = await loadPdfJs()
      const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise
      try {
        for (let n = 1; n <= doc.numPages && !cancelled; n++) {
          const page = await doc.getPage(n)
          const base = page.getViewport({ scale: 1 })
          const ratio = window.devicePixelRatio || 1
          const scale = Math.min(2, (target.clientWidth || base.width) / base.width) * ratio
          const viewport = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width
          canvas.height = viewport.height
          canvas.className = 'seamaty-page'
          canvas.setAttribute('role', 'img')
          canvas.setAttribute('aria-label', `Página ${n} de ${doc.numPages}`)
          if (cancelled) break
          target.append(canvas)
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
        }
      } finally {
        await doc.destroy()
      }
    })().catch(() => { if (!cancelled) target.textContent = 'Prévia indisponível' })
    return () => { cancelled = true }
  }, [bytes])
  return <div ref={host} className="seamaty-preview" />
}

const STEPS = ['Escolher', 'Conferir', 'Enviar'] as const

function Steps({ current }: { current: number }) {
  return (
    <ol className="seamaty-steps" aria-label="Etapas">
      {STEPS.map((label, i) => (
        <li key={label} className={i < current ? 'is-done' : i === current ? 'is-current' : undefined} aria-current={i === current ? 'step' : undefined}>
          <span className="seamaty-step-dot" aria-hidden="true">{i < current ? <CheckCircle2 size={14} /> : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  )
}

export function SeamatyUploader({ showSteps = false }: { showSteps?: boolean }) {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' })
  const [dragging, setDragging] = useState(false)
  const [showUnknown, setShowUnknown] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    if (!isPdf(file)) { setStage({ kind: 'error', message: 'Selecione um arquivo PDF.' }); return }
    setStage({ kind: 'translating', name: file.name })
    try {
      setStage({ kind: 'ready', report: await translateSeamatyFile(file) })
    } catch (err) {
      setStage({ kind: 'error', message: err instanceof Error ? err.message : 'Não foi possível traduzir o PDF.' })
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  const reset = () => { setStage({ kind: 'idle' }); setShowUnknown(false) }

  const download = (report: TranslatedReport) => {
    const url = URL.createObjectURL(report.file)
    const a = document.createElement('a')
    a.href = url
    a.download = report.file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const send = async (report: TranslatedReport) => {
    setStage({ kind: 'sending', report })
    try {
      const result = await callDocumentService('upload', { exam_candidate: true }, report.file)
      setStage({ kind: 'sent', report, documentId: String(result?.document_id || ''), duplicate: Boolean(result?.duplicate) })
      void queryClient.invalidateQueries({ queryKey: ['exam-documents'] })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Não foi possível enviar o laudo.'
      toast.error(message)
      setStage({ kind: 'ready', report })
    }
  }

  const report = 'report' in stage ? stage.report : null
  const unknown = report ? [...new Set(report.plan.unknown.map(u => u.label))] : []
  const busy = stage.kind === 'translating' || stage.kind === 'sending'
  const step = stage.kind === 'sent' ? 3 : report ? (stage.kind === 'sending' ? 2 : 1) : 0

  return (
    <div className="seamaty-uploader">
      {showSteps && <Steps current={step} />}

      {stage.kind === 'sent' ? (
        <div className="seamaty-done" role="status">
          <span className="seamaty-done-icon" aria-hidden="true"><CheckCircle2 size={30} /></span>
          <h2>{stage.duplicate ? 'Já estava no Pam Laudos' : 'Laudo enviado'}</h2>
          <p>{stage.duplicate ? 'Este arquivo já tinha sido recebido antes.' : 'O card e o aviso no grupo seguem o fluxo normal.'}</p>
          <p className="seamaty-done-file">{stage.report.file.name}</p>
          <div className="seamaty-actions is-center">
            {stage.documentId && (
              <Link className="seamaty-ghost" to={`/novos-exames/${stage.documentId}`}>
                <span>Abrir ficha</span><ArrowRight size={14} aria-hidden="true" />
              </Link>
            )}
            <button type="button" className="seamaty-primary" onClick={reset}>
              <RotateCcw size={14} aria-hidden="true" /><span>Enviar outro</span>
            </button>
          </div>
        </div>
      ) : !report ? (
        <label
          className={`seamaty-drop${dragging ? ' is-dragging' : ''}${busy ? ' is-busy' : ''}`}
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); void handleFile(e.dataTransfer.files[0]) }}
        >
          <input ref={input} type="file" accept="application/pdf,.pdf" disabled={busy}
            onChange={e => void handleFile(e.target.files?.[0])} aria-label="Selecionar PDF do laudo" />
          <span className="seamaty-drop-icon" aria-hidden="true">
            {stage.kind === 'translating' ? <Loader2 size={26} className="animate-spin" /> : <FileUp size={26} />}
          </span>
          {stage.kind === 'translating'
            ? <><strong>Traduzindo…</strong><span>{stage.name}</span></>
            : <><strong>PDF do laudo Seamaty</strong><span>Arraste aqui ou toque para escolher</span></>}
        </label>
      ) : (
        <>
          <div className="seamaty-summary">
            <span className="seamaty-file" title={report.file.name}><Languages size={15} aria-hidden="true" />{report.file.name}</span>
            <span className="seamaty-meta">
              <span className="seamaty-count">{report.plan.ops.length} {report.plan.ops.length === 1 ? 'termo traduzido' : 'termos traduzidos'}</span>
              {unknown.length > 0 && (
                <button type="button" className="seamaty-chip" aria-expanded={showUnknown} onClick={() => setShowUnknown(v => !v)}>
                  <AlertTriangle size={12} aria-hidden="true" />{unknown.length} em inglês
                </button>
              )}
            </span>
          </div>
          {unknown.length > 0 && showUnknown && (
            <p className="seamaty-note" role="status">Mantidos como no original: {unknown.join(', ')}</p>
          )}
          <div className="seamaty-actions">
            <button type="button" className="seamaty-ghost" onClick={reset} disabled={busy}>
              <RotateCcw size={14} aria-hidden="true" /><span>Trocar</span>
            </button>
            <button type="button" className="seamaty-ghost" onClick={() => download(report)} disabled={busy}>
              <Download size={14} aria-hidden="true" /><span>Baixar</span>
            </button>
            <button type="button" className="seamaty-primary" onClick={() => void send(report)} disabled={busy}>
              {stage.kind === 'sending'
                ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" /><span>Enviando…</span></>
                : <><Send size={14} aria-hidden="true" /><span>Enviar ao Pam Laudos</span></>}
            </button>
          </div>
          <PdfPreview bytes={report.bytes} />
        </>
      )}

      {stage.kind === 'error' && (
        <p className="seamaty-alert is-error" role="alert"><AlertTriangle size={15} aria-hidden="true" />{stage.message}</p>
      )}
    </div>
  )
}
