import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/theme.css';
import App from './App';

if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);

// Chrome's install prompt, kept so the ribbon's "Install app" button can show it.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); (window as unknown as { __cwInstall?: Event }).__cwInstall = e; window.dispatchEvent(new Event('cw-installable')); });

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
