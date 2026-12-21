import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
export const getTheme = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
export function setTheme(t: Theme | 'system') {
  if (t === 'system') { localStorage.removeItem('metrick.theme'); t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  else localStorage.setItem('metrick.theme', t);
  document.documentElement.dataset.theme = t;
  window.dispatchEvent(new CustomEvent('metrick:theme'));
}
export function useTheme(): Theme {
  const [t, setT] = useState(getTheme());
  useEffect(() => {
    const f = () => setT(getTheme());
    window.addEventListener('metrick:theme', f);
    return () => window.removeEventListener('metrick:theme', f);
  }, []);
  return t;
}
