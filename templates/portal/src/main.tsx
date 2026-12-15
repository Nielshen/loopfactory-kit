import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isMockUser, MockConsole } from './demo';
import { httpLoginApi } from './login/http';
import { Login } from './login/login';
import { applyTheme, storedTheme } from './lib/theme';
import { SignedInConsole } from './signed-in';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html needs <div id="root">');

applyTheme(storedTheme());

const params = new URLSearchParams(window.location.search);

// `/login` is where Zitadel sends the browser to sign in (the client's
// login base URI). With VITE_SIGN_IN=zitadel the console needs a Zitadel
// session (server/, see README); otherwise it runs on the mock alone, and
// `?als=jonas` opens it as another sample account.
function app() {
  if (window.location.pathname === '/login') return <Login api={httpLoginApi} params={params} />;
  if (import.meta.env.VITE_SIGN_IN === 'zitadel') return <SignedInConsole />;
  const als = params.get('als');
  return <MockConsole user={isMockUser(als) ? als : 'mara'} />;
}

createRoot(root).render(<StrictMode>{app()}</StrictMode>);
