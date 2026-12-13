import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Console } from './console';
import { createMockSource } from './data/mock';
import { SourceProvider } from './data/source';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html needs <div id="root">');

// Mock data only. Replace createMockSource() with a source on NATS, Flux or the platform APIs.
createRoot(root).render(
  <StrictMode>
    <SourceProvider source={createMockSource()}>
      <Console />
    </SourceProvider>
  </StrictMode>,
);
