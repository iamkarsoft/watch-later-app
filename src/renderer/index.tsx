import { createRoot } from 'react-dom/client'
import './style.css'
import { App } from './App.tsx'
import { Panel } from './Panel.tsx'
createRoot(document.getElementById('root')!).render(location.hash === '#panel' ? <Panel /> : <App />)
