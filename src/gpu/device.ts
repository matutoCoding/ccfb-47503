/** WebGPU 设备初始化与能力探测 */
export async function initWebGPU(): Promise<{ adapter: GPUAdapter; device: GPUDevice } | null> {
  if (!('gpu' in navigator) || !navigator.gpu) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    return { adapter, device };
  } catch (err) {
    console.warn('WebGPU 初始化失败', err);
    return null;
  }
}

export function gpuInfo(adapter: GPUAdapter): string {
  const info = adapter.info;
  const parts = [info.vendor, info.architecture, info.description].filter(Boolean);
  return parts.join(' · ') || '未知 GPU';
}
