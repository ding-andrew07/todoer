interface AgentData {
  platform: string;
  getHighEntropyValues(hints: string[]): Promise<{ model?: string }>;
}

/** "Pixel 9", or else "Android phone", "Windows computer": how the server's list calls this device. */
export async function deviceName(): Promise<string> {
  const { userAgent } = navigator;
  const data = (navigator as { userAgentData?: AgentData }).userAgentData;
  const model = await data?.getHighEntropyValues(['model']).then((values) => values.model, () => undefined);
  if (model) return model.slice(0, 100);
  if (/Android/.test(userAgent)) return 'Android phone';
  if (/iPhone|iPad/.test(userAgent)) return 'iPhone or iPad';
  const system = /Windows/.test(userAgent) ? 'Windows ' : /Mac OS/.test(userAgent) ? 'Mac ' : /Linux/.test(userAgent) ? 'Linux ' : '';
  return `${system}computer`;
}
