// Hash 路由
export type RouteId = 'runs' | 'guns' | 'weather' | 'sim' | 'analysis' | 'plan';

export interface RouteDef {
  id: RouteId;
  label: string;
  icon: string;
  desc: string;
}

export const ROUTES: RouteDef[] = [
  { id: 'runs', label: '雪道', icon: '⛰', desc: '导入/查看雪道等高线与坡度分布' },
  { id: 'guns', label: '造雪机', icon: '💠', desc: '维护造雪机类型参数与布设位置' },
  { id: 'weather', label: '气象', icon: '🌡', desc: '气温、湿度、风随时间变化' },
  { id: 'sim', label: '造雪仿真', icon: '❄', desc: 'WebGPU 雪粒飘落与逐小时积雪累积' },
  { id: 'analysis', label: '积雪分析', icon: '📊', desc: '厚度不达标区域识别与覆盖率统计' },
  { id: 'plan', label: '作业计划', icon: '📋', desc: '夜间造雪作业计划编排与导出' },
];

export function currentRoute(): RouteId {
  const id = location.hash.replace('#/', '') as RouteId;
  return ROUTES.some((r) => r.id === id) ? id : 'runs';
}

export function navigate(id: RouteId): void {
  location.hash = `#/${id}`;
}
