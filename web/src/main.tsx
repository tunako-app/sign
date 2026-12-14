import '@tunako/ui/styles.css';
import '@tunako/react/styles.css';
import { TunakoApp } from '@tunako/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { PublicApp } from './public';
import './sign.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing');
// The signing page of an outside person (`/s/<token>`) has no sign-in and no Tunako bar: it does not go through TunakoApp.
const isPublic = window.location.pathname.startsWith('/s/');
createRoot(root).render(
  <StrictMode>
    {isPublic ? (
      <PublicApp />
    ) : (
      <TunakoApp>
        <App />
      </TunakoApp>
    )}
  </StrictMode>,
);
