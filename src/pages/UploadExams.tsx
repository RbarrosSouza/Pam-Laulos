import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Stethoscope } from 'lucide-react'
import { SeamatyUploader } from '@/components/seamaty/SeamatyUploader'
import '@/components/layout/app-frame.css'
import './upload-exams.css'

// Página própria (link fixo) para a equipe enviar laudos da Seamaty.
export function UploadExams() {
  useEffect(() => {
    const previous = document.title
    document.title = 'Upload de exames · Pam Laudos'
    return () => { document.title = previous }
  }, [])

  return (
    <div className="upload-exams">
      <header className="upload-exams-bar">
        <Link to="/" className="app-brand upload-exams-brand" aria-label="Pam Laudos — início">
          <span className="app-brand-symbol"><Stethoscope size={21} strokeWidth={1.65} aria-hidden="true" /></span>
          <span>Pam Laudos</span>
        </Link>
        <Link to="/novos-exames" className="upload-exams-link">
          <span>Exames</span><ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </header>
      <main className="upload-exams-main">
        <div className="upload-exams-hero">
          <h1>Upload de exames</h1>
          <p>Laudo da Seamaty traduzido e enviado ao grupo</p>
        </div>
        <SeamatyUploader showSteps />
      </main>
    </div>
  )
}
