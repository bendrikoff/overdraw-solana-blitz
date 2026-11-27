const artwork = {
  eye: new URL('./assets/skills/eye.png', import.meta.url).href,
  stake: new URL('./assets/skills/stake.png', import.meta.url).href,
  rewind: new URL('./assets/skills/rewind.png', import.meta.url).href,
  seal: new URL('./assets/skills/seal.png', import.meta.url).href,
};

export function abilityArtwork(id, small = false) {
  if (!Object.hasOwn(artwork, id)) return '';
  const className = small ? 'badge-symbol' : 'charm-art';
  return `<img class="${className}" src="${artwork[id]}" width="192" height="192" alt="" aria-hidden="true" draggable="false">`;
}
