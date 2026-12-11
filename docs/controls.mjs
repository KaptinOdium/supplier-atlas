// In-page navigation leaves shared report and DUNS links intact.
const workspace = document.getElementById('workspaceMain');
const toggle = document.getElementById('showPassword');
const password = document.getElementById('loginPassword');

function showPassword(visible) {
  password.type = visible ? 'text' : 'password';
  toggle.setAttribute('aria-pressed', String(visible));
  toggle.title = visible ? 'Hide password' : 'Show password';
}

toggle.addEventListener('click', () => showPassword(password.type === 'password'));
document.getElementById('loginForm').addEventListener('submit', () => showPassword(false));
window.addEventListener('pagehide', () => showPassword(false));

for (const button of document.querySelectorAll('[data-jump]')) {
  const section = document.getElementById(button.dataset.jump);
  button.addEventListener('click', () => {
    if (workspace.hidden) return;
    if (section instanceof HTMLDetailsElement) section.open = true;
    const target = section.querySelector('summary, h1, h2');
    if (target) {
      if (target.tagName !== 'SUMMARY') target.tabIndex = -1;
      target.focus({preventScroll: true});
    }
    section.scrollIntoView({block: 'start'});
  });
}
