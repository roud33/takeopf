// Petit accès par identifiant / mot de passe avant de charger l'app.
// Site statique : c'est une simple barrière (le contenu reste téléchargeable par qui connaît les adresses),
// pas une vraie sécurité. Seule l'empreinte SHA-256 de « identifiant:mot de passe » est dans le code.
const HASH = '04b15fdd82999eb97483c55e3013258ea53141ac6f9e3ffd9daab019b081ccee';
const KEY = 'takeopf-auth';

const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');
const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

async function start() {
  if (saved() === HASH) { import('./main.js'); return; }
  const gate = document.getElementById('gate');
  gate.hidden = false;
  document.getElementById('loader').classList.add('done');
  const form = gate.querySelector('form'), err = gate.querySelector('.err');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const h = await sha(`${form.login.value.trim().toLowerCase()}:${form.pass.value}`);
    if (h !== HASH) { err.hidden = false; form.pass.value = ''; form.pass.focus(); return; }
    try { localStorage.setItem(KEY, h); } catch { /* navigation privée : on redemandera */ }
    gate.hidden = true;
    document.getElementById('loader').classList.remove('done');
    import('./main.js');
  });
  form.login.focus();
}
start();
