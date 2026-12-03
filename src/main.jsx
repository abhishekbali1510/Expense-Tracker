import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './index.css';

// Remove the Apps Script response cache created by older service-worker versions
// (it held sheet data and could serve stale copies). Safe to delete once all devices updated.
if (typeof caches !== 'undefined') {
  caches.delete('gas-api-cache').catch(() => {});
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
