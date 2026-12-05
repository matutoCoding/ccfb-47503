/** 哈希路由：#/slopes | #/guns | #/weather | #/sim | #/analysis | #/plan */
export type Route = 'slopes' | 'guns' | 'weather' | 'sim' | 'analysis' | 'plan';

const ROUTES: Route[] = ['slopes', 'guns', 'weather', 'sim', 'analysis', 'plan'];

export function currentRoute(): Route {
  const r = location.hash.replace(/^#\//, '') as Route;
  return ROUTES.includes(r) ? r : 'slopes';
}

export function navigate(r: Route): void {
  location.hash = `#/${r}`;
}

export function onRouteChange(fn: (r: Route) => void): () => void {
  const handler = (): void => fn(currentRoute());
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}
