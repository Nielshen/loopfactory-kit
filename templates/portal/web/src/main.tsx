import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isMockUser, MockConsole } from './demo';
import { applyTheme, storedTheme } from './lib/theme';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html needs <div id="root">');

applyTheme(storedTheme());

// Mock data only: `?als=jonas` opens it as another sample account. Replace MockConsole with
// <SourceProvider source={…}><Console /></SourceProvider> on a source over the platform APIs.
const als = new URLSearchParams(window.location.search).get('als');
createRoot(root).render(
  <StrictMode>
    <MockConsole user={isMockUser(als) ? als : 'mara'} />
  </StrictMode>,
);
