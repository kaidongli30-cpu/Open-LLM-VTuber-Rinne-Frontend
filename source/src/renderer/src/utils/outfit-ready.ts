export function outfitReady(profile: { ready?: boolean }): boolean {
  return profile.ready !== false;
}

export function outfitVisible(profile: { profile_id: string; ready?: boolean }): boolean {
  return profile.profile_id !== 'live2d' || outfitReady(profile);
}
