import { AppMark, type CreateAction, TunakoBar, useIsAdmin } from '@tunako/react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { Admin } from './admin';
import { Dashboard } from './dashboard';
import { Detail } from './detail';
import { type Config, useGet, useSign } from './lib';
import { InternalSigning } from './signing';
import { Wizard } from './wizard';

function Header({ admin, canSend }: { admin: boolean; canSend: boolean }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const view = params.get('view');
  const home = pathname === '/';
  const tabs = [
    { to: '/?view=to-sign', label: 'À signer', on: home && view === 'to-sign' },
    {
      to: '/',
      label: 'Mes demandes',
      on: (home && (!view || view === 'pending' || view === 'failed')) || pathname.startsWith('/requests'),
    },
    { to: '/?view=completed', label: 'Terminées', on: home && view === 'completed' },
    { to: '/?view=drafts', label: 'Brouillons', on: home && view === 'drafts' },
  ];
  const inWizard = pathname.startsWith('/new');
  return (
    <div className="sg-appbar">
      <Link to="/" className="sg-appbar__name">
        <AppMark app="sign" size={28} />
        Sign
      </Link>
      <nav aria-label="Sign">
        {tabs.map((t) => (
          <Link key={t.label} to={t.to} aria-current={t.on ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
        {admin && (
          <Link to="/admin" aria-current={pathname.startsWith('/admin') ? 'page' : undefined}>
            Administration
          </Link>
        )}
      </nav>
      {inWizard ? (
        <button type="button" className="tk-btn sg-appbar__new" onClick={() => nav('/?view=drafts')}>
          ✕ Quitter
        </button>
      ) : (
        canSend && (
          <button type="button" className="tk-btn tk-btn--primary sg-appbar__new" onClick={() => nav('/new')}>
            + Nouvelle demande
          </button>
        )
      )}
    </div>
  );
}

/** `/r/<urn>` is where the cards of this app point. */
function Reference() {
  const { '*': rest } = useParams();
  const id = (rest ?? '').split(':').slice(5).join(':');
  return <Navigate to={id ? `/requests/${id}` : '/'} replace />;
}

const PATHS = { profile: '/account/profile' };

function Bar() {
  const nav = useNavigate();
  const create: CreateAction[] = [
    { app: 'sign', label: 'Demande de signature', onSelect: () => nav('/new') },
  ];
  return <TunakoBar create={create} paths={PATHS} />;
}

export function App() {
  const sign = useSign();
  const cfg = useGet<Config>('/api/config');
  const admin = useIsAdmin(async () => {
    try {
      await sign.send('GET', '/api/admin/settings');
      return true;
    } catch {
      return false;
    }
  });
  return (
    <BrowserRouter>
      <div className="tk-page sg-shell">
        <Bar />
        <Header admin={admin} canSend={cfg.data?.canSend ?? false} />
        <main className="sg-main" id="main">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/new" element={<Wizard />} />
            <Route path="/new/:id" element={<Wizard />} />
            <Route path="/requests/:id" element={<Detail />} />
            <Route path="/requests/:id/sign" element={<InternalSigning />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="/r/*" element={<Reference />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
