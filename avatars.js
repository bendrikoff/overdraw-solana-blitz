export const avatars = Object.freeze({
  fox: 'Fox',
  velvet: 'Velvet',
  rook: 'Rook',
  jester: 'Jester',
  brass: 'Brass',
  sage: 'Sage'
});

export const defaultAvatar = 'fox';
export const isAvatar = id => typeof id === 'string' && Object.hasOwn(avatars, id);
export const avatarSessionDays = 7;

export function avatarMessage(host, wallet, nonce, id) {
  return [host + ' | Overdraw avatar', 'Use ' + avatars[id] + ' as my player avatar.',
    'Allow this browser to change my avatar for ' + avatarSessionDays + ' days.',
    'Wallet: ' + wallet, 'Challenge: ' + nonce].join('\n');
}

export function paintAvatar(image, id) {
  const avatar = isAvatar(id) ? id : defaultAvatar;
  if (image.dataset.avatar !== avatar) {
    image.src = '/assets/avatars/' + avatar + '.webp';
    image.dataset.avatar = avatar;
    image.title = avatars[avatar];
  }
}
