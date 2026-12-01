import {useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import '@/components/intake/exam-conference.css'
import {callDocumentService} from '@/hooks/useExamDocuments'
import {useExamIntakeFailures} from '@/hooks/useExamIntakeFailures'
import {ExamFailuresView, type ExamFailure, type ExamFailuresCursor} from '@/components/intake/ExamFailuresView'

function isPdfFile(file: File): boolean {
  return file.size > 0 && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))
}

export function IntakeReceipts() {
  const queryClient = useQueryClient()
  const [cursors, setCursors] = useState<(ExamFailuresCursor | null)[]>([null])
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [uploadingRowKey, setUploadingRowKey] = useState<string | null>(null)
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({})
  const query = useExamIntakeFailures(cursors[cursors.length - 1], refreshVersion)
  const refresh = () => {
    setCursors([null])
    setRefreshVersion(v => v + 1)
  }

  const handleUploadPdf = async (row: ExamFailure, file: File) => {
    const rowKey = row.row_id || row.document_id || ''
    if (!rowKey || uploadingRowKey) return
    if (!isPdfFile(file)) {
      const msg = 'Selecione um arquivo PDF válido.'
      setUploadErrors(prev => ({ ...prev, [rowKey]: msg }))
      toast.error(msg)
      return
    }
    setUploadingRowKey(rowKey)
    setUploadErrors(prev => {
      const next = { ...prev }
      delete next[rowKey]
      return next
    })
    try {
      const payload = row.document_id ? { target_document_id: row.document_id } : {}
      const result = await callDocumentService('upload', payload, file)
      if (result?.duplicate) {
        toast.success('PDF já estava salvo no sistema. Pendência concluída.')
      } else {
        toast.success('PDF recebido. Processando laudo e envio ao grupo…')
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['exam-intake-exam-failures-v1'] }),
        queryClient.invalidateQueries({ queryKey: ['exam-documents'] }),
      ])
      refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Não foi possível enviar o PDF.'
      setUploadErrors(prev => ({ ...prev, [rowKey]: msg }))
      toast.error(msg)
    } finally {
      setUploadingRowKey(null)
    }
  }

  return <main className="exam-conference-page"><header><h1 className="text-2xl font-semibold tracking-tight">Conferência dos exames</h1></header><ExamFailuresView data={query.data} loading={query.isPending} error={query.isError} refreshing={query.isFetching} paused={query.fetchStatus === 'paused'} onRefresh={refresh} pageNumber={cursors.length} onPrevious={() => setCursors(items => items.slice(0, -1))} onNext={() => { const next = query.data?.next_cursor; if (next) setCursors(items => [...items, next]) }} onUploadPdf={handleUploadPdf} uploadingRowKey={uploadingRowKey} uploadErrors={uploadErrors} /></main>
}
