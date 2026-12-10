export function readConfig(config = {}) {
  const orbitMode = config.orbitMode ?? "balanced";
  if (orbitMode !== "balanced" && orbitMode !== "quiet" && orbitMode !== "fast") {
    throw new Error("Invalid orbit mode");
  }
  return { orbitMode };
}
