import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Icon, Spinner, Wordmark } from './components/ui';
import Home from './pages/Home';
import { checkFavoriteAlerts } from './lib/alerts';

const Compare = lazy(() => import('./pages/Compare'));
const MapPage = lazy(() => import('./pages/MapPage'));
const Transit = lazy(() => import('./pages/Transit'));
const RouteDetail = lazy(() => import('./pages/RouteDetail'));
const StopDetail = lazy(() => import('./pages/StopDetail'));
const Indicators = lazy(() => import('./pages/Indicators'));
const Routines = lazy(() => import('./pages/Routines'));
const Settings = lazy(() => import('./pages/Settings'));
const About = lazy(() => import('./pages/About'));
const Admin = lazy(() => import('./admin/Admin'));

const NAV = [
  { to: '/comparar', label: 'Comparar', icon: Icon.compare },
  { to: '/mapa', label: 'Mapa', icon: Icon.map },
  { to: '/transporte', label: 'Transporte', icon: Icon.bus },
  { to: '/indicadores', label: 'Indicadores', icon: Icon.chart },
  { to: '/rotinas', label: 'Rotinas', icon: Icon.star },
];

export default function App() {
  const loc = useLocation();
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    addEventListener('online', on); addEventListener('offline', off);
    return () => { removeEventListener('online', on); removeEventListener('offline', off); };
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);
  useEffect(() => {
    checkFavoriteAlerts();
    const v = () => document.visibilityState === 'visible' && checkFavoriteAlerts();
    document.addEventListener('visibilitychange', v);
    return () => document.removeEventListener('visibilitychange', v);
  }, []);
  const fullBleed = ['/comparar', '/mapa'].includes(loc.pathname) || loc.pathname.startsWith('/admin');
  const isAdmin = loc.pathname.startsWith('/admin');
  return (
    <div className="app">
      <a href="#conteudo" className="skip">Pular para o conteúdo</a>
      <header className="header">
        <Link to="/" className="brand" aria-label="MetriCK, página inicial">
          <picture><source srcSet="/brand/metrick-emblema-160.webp" type="image/webp" /><img src="/brand/metrick-emblema.png" alt="" width={40} height={40} /></picture>
          <Wordmark />
        </Link>
        {isAdmin && <span className="small" style={{ color: '#aebac7' }}>Administração</span>}
        <nav className="nav" aria-label="Principal">
          {NAV.map((n) => <NavLink key={n.to} to={n.to}>{n.label}</NavLink>)}
          <NavLink to="/configuracoes">Configurações</NavLink>
          <NavLink to="/sobre">Sobre</NavLink>
        </nav>
        <Link to="/configuracoes" className="menu-btn btn small ghost" style={{ color: '#f4f5f6' }} aria-label="Configurações">Ajustes</Link>
      </header>
      {!online && <div className="offline-banner" role="status">Sem conexão. Você vê dados salvos neste dispositivo; novos cálculos exigem internet.</div>}
      <main id="conteudo">
        <Suspense fallback={<div className="page"><Spinner /></div>}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/comparar" element={<Compare />} />
            <Route path="/mapa" element={<MapPage />} />
            <Route path="/transporte" element={<Transit />} />
            <Route path="/transporte/linha/:id" element={<RouteDetail />} />
            <Route path="/transporte/parada/:id" element={<StopDetail />} />
            <Route path="/indicadores" element={<Indicators />} />
            <Route path="/rotinas" element={<Routines />} />
            <Route path="/configuracoes" element={<Settings />} />
            <Route path="/sobre" element={<About />} />
            <Route path="/admin/*" element={<Admin />} />
            <Route path="*" element={<div className="page"><h1>Página não encontrada</h1><Link to="/">Voltar ao início</Link></div>} />
          </Routes>
        </Suspense>
      </main>
      {!fullBleed && (
        <footer className="footer">
          <p><Wordmark /> · Inteligência em cada trajeto · produto da Conscious Knowledge</p>
          <p>Dados: ARTESP, EMTU, ANP, IBGE e colaboradores do OpenStreetMap (ODbL). Mapa base OpenFreeMap. <Link to="/sobre">Fontes, licenças e limites</Link></p>
        </footer>
      )}
      {!isAdmin && (
        <nav className="bottom-nav" aria-label="Navegação inferior">
          <NavLink to="/" end>{Icon.home}<span>Início</span></NavLink>
          {NAV.map((n) => <NavLink key={n.to} to={n.to}>{n.icon}<span>{n.label}</span></NavLink>)}
        </nav>
      )}
    </div>
  );
}
