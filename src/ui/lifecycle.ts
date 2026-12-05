/**
 * 页面生命周期清理注册表。
 * 页面渲染时注册需要在路由切走时释放的资源（全局事件监听、RAF、定时器、粒子引擎等），
 * 路由切换时由 main 统一调用 disposePage()。
 */
const cleanups: Array<() => void> = [];

export function onDispose(fn: () => void): void {
  cleanups.push(fn);
}

export function disposePage(): void {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try {
      fn?.();
    } catch (err) {
      console.warn('页面清理异常', err);
    }
  }
}
