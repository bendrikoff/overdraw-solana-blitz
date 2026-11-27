const settings = document.getElementById('settings-dialog');
const opener = document.querySelector('.settings-toggle');

opener.addEventListener('click', () => settings.showModal());

// These controls open the rules or the next match's setup through app.js.
for (const [id, event] of [['rules', 'click'], ['restart', 'click']]) {
  document.getElementById(id).addEventListener(event, () => settings.close(), { capture: true });
}

settings.addEventListener('keydown', event => event.stopPropagation());
