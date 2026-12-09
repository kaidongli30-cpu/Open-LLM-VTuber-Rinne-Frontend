export function isCurrentRendererRevision(playerRevision: number, currentRevision: number): boolean {
  return playerRevision === currentRevision;
}

export function shouldMountRenderer(
  mode: "live2d" | "rinne" | "rinne-spirit",
  playerRevision: number,
  currentRevision: number,
): boolean {
  return mode === "live2d" || isCurrentRendererRevision(playerRevision, currentRevision);
}
