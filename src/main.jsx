import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import CardBuilder from './builder/CardBuilder.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <CardBuilder />
  </StrictMode>,
)
