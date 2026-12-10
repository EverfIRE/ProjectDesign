export function formatEngineName(name) {
  const engineLabel = name.trim();
  return engineLabel ? `Engine: ${engineLabel}` : "Engine: unnamed";
}
